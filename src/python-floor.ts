import { spawn, spawnSync, type ChildProcess, type SpawnOptions, type SpawnSyncOptions, type SpawnSyncReturns } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";

export const DEFAULT_PYTHON_FLOOR = "3.9";
export const PYTHON_CEILING = "3.13";

export interface PythonFloor {
  text: string;
  minor: number;
}

const SAFE_ISOLATED_PYTHON_ENV = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "TZ",
  "CI",
  "NO_COLOR",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "UV_CACHE_DIR",
  "UV_PYTHON_INSTALL_DIR",
  "UV_PYTHON_PREFERENCE",
  "SystemRoot",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
] as const;

export function isolatedPythonEnv(options: { pythonPath?: string; token?: string } = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of SAFE_ISOLATED_PYTHON_ENV) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return {
    ...env,
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONNOUSERSITE: "1",
    PYTHONPATH: options.pythonPath ?? "",
    LOCKSTEP_CLIENT_TOKEN: options.token ?? "",
  };
}

export function parsePythonFloor(raw?: string | number): PythonFloor {
  const text = raw === undefined || raw === "" ? DEFAULT_PYTHON_FLOOR : String(raw).trim();
  const match = /^3(?:\.(1[0-4]|[0-9]))?$/.exec(text);
  if (!match) throw new Error(`python.floor must be 3.9-3.14, got ${JSON.stringify(text)}`);
  const minor = text === "3" ? 9 : Number(text.slice(2));
  if (minor < 9) throw new Error(`python.floor must be at least 3.9, got ${text}`);
  return { text: `3.${minor}`, minor };
}

export function usesPep604(floor: PythonFloor): boolean {
  return floor.minor >= 10;
}

export function pyOptional(inner: string, pep604: boolean): string {
  if (inner.startsWith("Optional[") && inner.endsWith("]")) return inner;
  if (inner.endsWith(" | None")) {
    return pep604 ? inner : `Optional[${inner.slice(0, -7)}]`;
  }
  return pep604 ? `${inner} | None` : `Optional[${inner}]`;
}

export function pyUnion(parts: string[], pep604: boolean): string {
  const clean = parts.filter(Boolean);
  if (!clean.length) return "object";
  if (clean.length === 1) return clean[0] ?? "object";
  return pep604 ? clean.join(" | ") : `Union[${clean.join(", ")}]`;
}

export function pythonRequires(floor: PythonFloor): string {
  return `>=${floor.text}`;
}

export function pythonArgv(
  floor: PythonFloor | string = DEFAULT_PYTHON_FLOOR,
  withRuntimeDependencies = true,
): { command: string; args: string[] } {
  const parsed = typeof floor === "string" ? parsePythonFloor(floor) : floor;
  return {
    command: "uv",
    args: [
      "run",
      ...(!withRuntimeDependencies ? ["--no-project"] : []),
      "--python",
      parsed.text,
      ...(withRuntimeDependencies ? ["--with", "typing-extensions", "--with", "httpx", "--with", "pydantic>=2.11,<2.14"] : []),
      "python",
      // -I implies -E, so PYTHONDONTWRITEBYTECODE is ignored. -B keeps the attributed tree unchanged.
      ...(!withRuntimeDependencies ? ["-I", "-S", "-B"] : []),
    ],
  };
}

export const PYTHON_IMPORT_PROBE = [
  "import importlib.util, sys, typing",
  "path = sys.argv[1]",
  "spec = importlib.util.spec_from_file_location('lockstep_generated_sdk', path)",
  "if spec is None or spec.loader is None:",
  "    raise SystemExit('cannot load')",
  "mod = importlib.util.module_from_spec(spec)",
  "sys.modules['lockstep_generated_sdk'] = mod",
  "spec.loader.exec_module(mod)",
  "for name in dir(mod):",
  "    if name.startswith('_'):",
  "        continue",
  "    obj = getattr(mod, name)",
  "    if isinstance(obj, type) and getattr(obj, '__annotations__', None):",
  "        typing.get_type_hints(obj)",
  "print('ok')",
].join("\n");

export function pythonImportArgs(sdkPath: string): string[] {
  return ["-c", PYTHON_IMPORT_PROBE, sdkPath];
}

/** Whether `name` resolves to an executable file on a PATH value, the way
 * child_process.spawn looks it up. */
export function commandOnPath(name: string, pathValue: string | undefined): boolean {
  const extensions = process.platform === "win32" ? ["", ...(process.env.PATHEXT ?? ".EXE").split(";")] : [""];
  for (const dir of (pathValue ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const extension of extensions) {
      const candidate = join(dir, `${name}${extension}`);
      try {
        if (!statSync(candidate).isFile()) continue;
        accessSync(candidate, constants.X_OK);
        return true;
      } catch {
        // not here
      }
    }
  }
  return false;
}

export const UV_MISSING =
  "uv is not on PATH. Lockstep runs Python SDKs through uv: install it (https://docs.astral.sh/uv/getting-started/installation/), or in GitHub Actions add astral-sh/setup-uv before this step.";

/** Fail with one clear line before spawning uv, instead of an unhandled
 * `spawn uv ENOENT` from the child process. spawn looks commands up on the
 * child's PATH when env is given, and on /usr/bin:/bin when that env has none. */
export function requireUv(env?: NodeJS.ProcessEnv): void {
  const pathValue = env ? env.PATH ?? "/usr/bin:/bin" : process.env.PATH;
  if (!commandOnPath("uv", pathValue)) throw new Error(UV_MISSING);
}

export function spawnPython(
  scriptArgs: string[],
  options: SpawnOptions & { floor?: PythonFloor | string; withRuntimeDependencies?: boolean } = {},
): ChildProcess {
  const { floor, withRuntimeDependencies = true, ...spawnOpts } = options;
  const { command, args } = pythonArgv(floor, withRuntimeDependencies);
  requireUv(spawnOpts.env);
  return spawn(command, [...args, ...scriptArgs], { stdio: ["pipe", "pipe", "pipe"], ...spawnOpts });
}

export function spawnSyncPython(
  scriptArgs: string[],
  options: SpawnSyncOptions & { floor?: PythonFloor | string; withRuntimeDependencies?: boolean } = {},
): SpawnSyncReturns<string | Buffer> {
  const { floor, withRuntimeDependencies = true, ...spawnOpts } = options;
  const { command, args } = pythonArgv(floor, withRuntimeDependencies);
  return spawnSync(command, [...args, ...scriptArgs], spawnOpts);
}
