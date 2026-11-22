#!/usr/bin/env node
// Runs one command with the pinned release Python first on PATH.
//
// The release suite and `quality-pass` build each kit's Python package with
// `python3 -m build` and need build at the version in src/artifact-toolchain.ts.
// CI installs it into .quality-venv and puts that on PATH (ci.yml). A developer
// machine usually has a python3 without it (macOS ships one), and then
// `pnpm test:all` stopped in its global setup and `pnpm quality:check` failed
// every cold proof. This script does what CI does, once, with uv: a venv under
// node_modules/.cache that holds exactly that build version. Nothing global is
// installed.
//
// When python3 on PATH already has the pinned build, the command runs unchanged.
// LOCKSTEP_RELEASE_PYTHON=off runs it unchanged as well (to see what a plain
// machine gets). Without uv the command runs unchanged and the release proofs
// name what to install, as before.
//
// Usage: node scripts/release-python.mjs <command> [args...]
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { constants } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pinned = /ARTIFACT_PYTHON_BUILD_VERSION\s*=\s*"([^"]+)"/.exec(
  readFileSync(join(root, "src", "artifact-toolchain.ts"), "utf8"),
)?.[1];
if (!pinned) {
  console.error("release-python: cannot read ARTIFACT_PYTHON_BUILD_VERSION from src/artifact-toolchain.ts");
  process.exit(2);
}
// The same interpreter line CI uses for .quality-venv.
const PYTHON_FOR_VENV = "3.9";
const BUILD_VERSION = "from importlib.metadata import version; print(version('build'))";

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error("usage: node scripts/release-python.mjs <command> [args...]");
  process.exit(2);
}

function buildVersion(python, env) {
  const result = spawnSync(python, ["-c", BUILD_VERSION], { encoding: "utf8", env, timeout: 30_000 });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

function binDir(venv) {
  return join(venv, process.platform === "win32" ? "Scripts" : "bin");
}

function venvPython(venv) {
  return join(binDir(venv), process.platform === "win32" ? "python.exe" : "python3");
}

function uv(argv) {
  return spawnSync("uv", argv, { encoding: "utf8", timeout: 300_000 });
}

/** The venv path, or undefined with the reason when it cannot be made. */
function provision() {
  const base = process.env.LOCKSTEP_TOOLCHAIN_DIR ?? join(root, "node_modules", ".cache", "lockstep-toolchain");
  const venv = join(base, `python-build-${pinned}`);
  if (existsSync(venv) && buildVersion(venvPython(venv), process.env) === pinned) return { venv };
  if (uv(["--version"]).status !== 0) return { reason: "uv is not on PATH" };
  rmSync(venv, { recursive: true, force: true });
  const made = uv(["venv", "--quiet", "--python", PYTHON_FOR_VENV, venv]);
  if (made.status !== 0) return { reason: `uv venv failed: ${(made.stderr || made.stdout).trim().split("\n").pop()}` };
  const install = (offline) => uv(["pip", "install", "--quiet", ...(offline ? ["--offline"] : []), "--python", venvPython(venv), `build==${pinned}`]);
  // The uv cache usually has it already; go to the index only when it does not.
  let installed = install(true);
  if (installed.status !== 0) installed = install(false);
  if (installed.status !== 0 || buildVersion(venvPython(venv), process.env) !== pinned) {
    rmSync(venv, { recursive: true, force: true });
    return { reason: `uv pip install build==${pinned} failed: ${(installed.stderr || installed.stdout).trim().split("\n").pop()}` };
  }
  return { venv };
}

let env = process.env;
const onPath = buildVersion("python3", env);
if (onPath !== pinned && process.env.LOCKSTEP_RELEASE_PYTHON !== "off") {
  const result = provision();
  if (result.venv) {
    env = { ...process.env, PATH: `${binDir(result.venv)}${delimiter}${process.env.PATH ?? ""}` };
    console.error(`release-python: python3 on PATH has ${onPath ? `build ${onPath}` : "no build module"}; using build ${pinned} from ${result.venv}`);
  } else {
    console.error(`release-python: python3 on PATH has ${onPath ? `build ${onPath}` : "no build module"} and ${result.reason}; running with PATH unchanged`);
  }
}

const child = spawn(command, args, { stdio: "inherit", env, shell: process.platform === "win32" });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
child.on("error", (error) => {
  console.error(`release-python: cannot start ${command}: ${error.message}`);
  process.exit(127);
});
child.on("exit", (code, signal) => {
  process.exit(signal ? 128 + (constants.signals[signal] ?? 1) : (code ?? 1));
});
