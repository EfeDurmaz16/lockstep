/**
 * The tools a command needs from the machine, found through RuntimeContext.spawn (design-pr8 2.12). One
 * place names each tool, how its version is read and the one command that installs it, so `doctor`,
 * `publish` and any later command print the same line for the same missing tool:
 * "<tool> is needed to <why>. Install it with: <install>".
 */
import type { RuntimeContext } from "../runtime/context.js";
import { ARTIFACT_PYTHON_BUILD_VERSION } from "../artifact-toolchain.js";

export type ToolName = "node" | "python" | "uv" | "go" | "git" | "npm" | "pyright" | "oasdiff" | "build" | "twine" | "venv";

export interface ToolNeed {
  tool: ToolName;
  /** Lowest version that works, "major.minor" or "major.minor.patch". */
  min?: string;
  /** What the command does with it, completing "<tool> is needed to ...". */
  why: string;
  /** One command that installs it on this platform. */
  install: string;
}

export interface ToolFound {
  tool: ToolName;
  path?: string;
  version?: string;
  ok: boolean;
  problem?: string;
}

/** The program a person types for each tool, and how its version is asked. A Python module is asked through python3. */
const PROBES: Record<ToolName, { program: string; args: readonly string[]; label: string }> = {
  node: { program: "node", args: ["--version"], label: "node" },
  python: { program: "python3", args: ["--version"], label: "python3" },
  uv: { program: "uv", args: ["--version"], label: "uv" },
  go: { program: "go", args: ["version"], label: "go" },
  git: { program: "git", args: ["--version"], label: "git" },
  npm: { program: "npm", args: ["--version"], label: "npm" },
  pyright: { program: "pyright", args: ["--version"], label: "pyright" },
  oasdiff: { program: "oasdiff", args: ["--version"], label: "oasdiff" },
  build: { program: "python3", args: ["-c", "from importlib.metadata import version; print(version('build'))"], label: "the Python build module" },
  twine: { program: "python3", args: ["-c", "from importlib.metadata import version; print(version('twine'))"], label: "twine" },
  venv: { program: "python3", args: ["-c", "import venv, ensurepip; print('present')"], label: "the Python venv module" },
};

export type Platform = "darwin" | "linux" | "win32" | "other";

export function hostPlatform(): Platform {
  return process.platform === "darwin" || process.platform === "linux" || process.platform === "win32" ? process.platform : "other";
}

/** The install command for each tool, per platform. Package managers a fresh machine has (brew, apt, winget) or pip. */
export function installCommand(tool: ToolName, platform: Platform = hostPlatform()): string {
  const by = (darwin: string, linux: string, win32: string): string => (platform === "darwin" ? darwin : platform === "win32" ? win32 : linux);
  switch (tool) {
    case "node": return by("brew install node", "sudo apt-get install nodejs npm", "winget install OpenJS.NodeJS");
    case "npm": return by("brew install node", "sudo apt-get install npm", "winget install OpenJS.NodeJS");
    case "python": return by("brew install python3", "sudo apt-get install python3 python3-venv", "winget install Python.Python.3.13");
    case "venv": return by("brew install python3", "sudo apt-get install python3-venv", "winget install Python.Python.3.13");
    case "uv": return by("brew install uv", "python3 -m pip install uv", "winget install astral-sh.uv");
    case "go": return by("brew install go", "sudo apt-get install golang-go", "winget install GoLang.Go");
    case "git": return by("brew install git", "sudo apt-get install git", "winget install Git.Git");
    case "pyright": return "npm install pyright";
    case "build": return `python3 -m pip install build==${ARTIFACT_PYTHON_BUILD_VERSION}`;
    case "twine": return "python3 -m pip install twine";
    case "oasdiff": return "lockstep diff downloads the pinned oasdiff on first use; run it once online, or set LOCKSTEP_OASDIFF";
  }
}

/** A need with the platform's install command filled in. */
export function need(tool: ToolName, why: string, min?: string): ToolNeed {
  return { tool, why, install: installCommand(tool), ...(min ? { min } : {}) };
}

function firstVersion(text: string): string | undefined {
  return /(\d+)\.(\d+)(?:\.(\d+))?/.exec(text)?.[0];
}

/** -1, 0 or 1 by numeric major.minor.patch; a missing part is 0. */
export function compareVersions(a: string, b: string): number {
  const parts = (value: string): number[] => value.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const left = parts(a);
  const right = parts(b);
  for (let index = 0; index < 3; index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

/** Each need, looked up on the PATH Lockstep gives its children and asked for its version. Tools are asked in parallel. */
export async function findTools(runtime: RuntimeContext, needs: readonly ToolNeed[]): Promise<ToolFound[]> {
  return Promise.all(needs.map(async (item): Promise<ToolFound> => {
    const probe = PROBES[item.tool];
    const path = runtime.spawn.which(probe.program);
    if (!path) return { tool: item.tool, ok: false, problem: `${probe.program} is not on PATH` };
    let result;
    try {
      result = await runtime.spawn.run(probe.program, probe.args, { cwd: runtime.cwd, timeoutMs: 30_000, outputCapBytes: 64 * 1024 });
    } catch (error) {
      return { tool: item.tool, path, ok: false, problem: error instanceof Error ? error.message : String(error) };
    }
    if (result.exit !== 0) {
      const said = `${result.stderr}${result.stdout}`.trim().split("\n").pop() ?? "";
      return { tool: item.tool, path, ok: false, problem: `${probe.label} is not usable${said ? `: ${said.slice(0, 160)}` : ` (exit ${result.exit})`}` };
    }
    const version = firstVersion(`${result.stdout} ${result.stderr}`);
    if (item.min && version && compareVersions(version, item.min) < 0) {
      return { tool: item.tool, path, version, ok: false, problem: `${probe.label} ${version} is older than ${item.min}` };
    }
    return { tool: item.tool, path, ...(version ? { version } : {}), ok: true };
  }));
}

/** A Python module is asked through python3: when python3 itself is missing, only python3 gets a line. */
const MODULE_OF: Partial<Record<ToolName, ToolName>> = { build: "python", twine: "python", venv: "python" };

/** True when the need was not really asked: it is a module of an interpreter that is missing and also needed. */
export function coveredByInterpreter(item: ToolNeed, found: readonly ToolFound[], needs: readonly ToolNeed[]): boolean {
  const parent = MODULE_OF[item.tool];
  const absent = (tool: ToolName): boolean => {
    const row = found.find((entry) => entry.tool === tool);
    return row !== undefined && !row.ok && row.path === undefined;
  };
  return parent !== undefined && absent(item.tool) && needs.some((other) => other.tool === parent) && absent(parent);
}

/** "<tool> is needed to <why>. Install it with: <install>", with the minimum and what was found when the version is old. */
export function toolLine(item: ToolNeed, row?: ToolFound): string {
  const label = PROBES[item.tool].label;
  const old = row?.version && item.min ? ` (${item.min} or newer, found ${row.version})` : item.min ? ` (${item.min} or newer)` : "";
  return `${label}${old} is needed to ${item.why}. Install it with: ${item.install}`;
}

/**
 * One line per missing or unusable tool. A module whose interpreter is missing is not listed on its own; the
 * interpreter's line covers it.
 */
export function missingToolLines(found: readonly ToolFound[], needs: readonly ToolNeed[]): string[] {
  return needs
    .filter((item) => !found.find((entry) => entry.tool === item.tool)?.ok && !coveredByInterpreter(item, found, needs))
    .map((item) => toolLine(item, found.find((entry) => entry.tool === item.tool)));
}

/** What `lockstep publish` needs before it builds anything. The proof builds both packages, so Python is always needed; twine only for PyPI. */
export function publishNeeds(options: { npm: boolean; pypi: boolean }): ToolNeed[] {
  const needs: ToolNeed[] = [need("npm", "pack and check the npm package")];
  // The Python package is built and proved in every run (the artifact proof covers both packages); twine only for PyPI.
  needs.push(need("python", "build and install the Python package", "3.9"));
  needs.push(need("build", "build the Python wheel and sdist"));
  needs.push(need("venv", "install the wheel into a fresh environment for the proof"));
  if (options.pypi) needs.push(need("twine", "check the Python package for PyPI"));
  return needs;
}
