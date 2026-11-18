// Tools bench provisions for itself, so a row that is defined "when the prerequisites are installed"
// is judged on every machine instead of coming back unknown. Today: the Python release prerequisites
// (the build module at the version the release pins, plus twine for the PyPI check) in one venv made
// with uv inside the bench cache. Nothing is installed globally; a machine without uv still gets the
// old behavior (the row says the prerequisite is missing).
import { existsSync, rmSync } from "node:fs";
import { delimiter, join } from "node:path";
import { runProcess } from "./proc.js";

/** The release pins build 1.3.0 (src/artifact-toolchain.ts ARTIFACT_PYTHON_BUILD_VERSION, ci.yml .quality-venv). */
export const PYTHON_BUILD_VERSION = "1.3.0";
export const TWINE_VERSION = "6.2.0";
/** The interpreter line CI uses for .quality-venv. */
const PYTHON_FOR_VENV = "3.9";
const PROBE = "from importlib.metadata import version; print(version('build'), version('twine'))";

export interface PythonToolchain {
  /** Put this first on PATH: python3 there has build and twine at the pinned versions. */
  bin: string;
  /** PATH with bin in front of the given one. */
  path(base?: string): string;
  /** "build 1.3.0, twine 6.2.0 from <venv>" */
  describe: string;
}

function binOf(venv: string): string {
  return join(venv, process.platform === "win32" ? "Scripts" : "bin");
}

async function versions(python: string): Promise<string | undefined> {
  const probe = await runProcess(python, ["-c", PROBE], { timeoutMs: 30_000 });
  return probe.exit === 0 ? probe.stdout.trim() : undefined;
}

const pending = new Map<string, Promise<PythonToolchain | { missing: string }>>();

/**
 * The venv under <cacheDir>/toolchain, made once per cache (offline first, from uv's own cache), or the
 * reason it could not be made. Concurrent callers in one bench process share one provisioning.
 */
export function pythonReleaseToolchain(cacheDir: string): Promise<PythonToolchain | { missing: string }> {
  let made = pending.get(cacheDir);
  if (!made) {
    made = provision(cacheDir);
    pending.set(cacheDir, made);
  }
  return made;
}

async function provision(cacheDir: string): Promise<PythonToolchain | { missing: string }> {
  const venv = join(cacheDir, "toolchain", `python-build${PYTHON_BUILD_VERSION}-twine${TWINE_VERSION}`);
  const python = join(binOf(venv), process.platform === "win32" ? "python.exe" : "python3");
  const want = `${PYTHON_BUILD_VERSION} ${TWINE_VERSION}`;
  const ready = (): PythonToolchain => ({
    bin: binOf(venv),
    path: (base = process.env.PATH ?? "") => `${binOf(venv)}${delimiter}${base}`,
    describe: `build ${PYTHON_BUILD_VERSION}, twine ${TWINE_VERSION} from ${venv}`,
  });
  if (existsSync(python) && (await versions(python)) === want) return ready();
  if ((await runProcess("uv", ["--version"], { timeoutMs: 20_000 })).exit !== 0) return { missing: "uv is not on PATH, so bench cannot make the Python release toolchain" };
  rmSync(venv, { recursive: true, force: true });
  const made = await runProcess("uv", ["venv", "--quiet", "--python", PYTHON_FOR_VENV, venv], { timeoutMs: 300_000 });
  if (made.exit !== 0) return { missing: `uv venv failed: ${(made.stderr || made.stdout).trim().split("\n").pop() ?? ""}` };
  const packages = [`build==${PYTHON_BUILD_VERSION}`, `twine==${TWINE_VERSION}`];
  let installed = await runProcess("uv", ["pip", "install", "--quiet", "--offline", "--python", python, ...packages], { timeoutMs: 300_000 });
  if (installed.exit !== 0) installed = await runProcess("uv", ["pip", "install", "--quiet", "--python", python, ...packages], { timeoutMs: 300_000 });
  if (installed.exit !== 0 || (await versions(python)) !== want) {
    rmSync(venv, { recursive: true, force: true });
    return { missing: `uv pip install ${packages.join(" ")} failed: ${(installed.stderr || installed.stdout).trim().split("\n").pop() ?? ""}` };
  }
  return ready();
}
