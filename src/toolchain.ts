import { spawnSync } from "node:child_process";
import { ARTIFACT_NODE_VERSION, ARTIFACT_NPM_VERSION, ARTIFACT_PYTHON_BUILD_VERSION } from "./artifact-toolchain.js";

/** One tool a command needs before it starts. */
export interface ToolRequirement {
  tool: string;
  /** What the command needs, in words a person can act on. */
  needs: string;
  /** What this machine has, or undefined when the tool is absent. */
  found?: string;
  ok: boolean;
  /** One command or step that fixes it. */
  fix: string;
}

export interface ToolchainReport {
  ok: boolean;
  requirements: ToolRequirement[];
}

export interface ToolchainProbeResult {
  status: number;
  stdout: string;
  stderr: string;
}

/** Test seam: run one probe command and return its output. */
export type ToolchainProbe = (command: string, args: string[]) => ToolchainProbeResult;

export interface ToolchainProbeOptions {
  probe?: ToolchainProbe;
  /** Defaults to process.version. */
  nodeVersion?: string;
}

/** Oldest Node a stranger may run Lockstep on. package.json engines says the same. */
export const MINIMUM_NODE_MAJOR = 22;

const defaultProbe: ToolchainProbe = (command, args) => {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 30_000 });
  return {
    status: result.error ? 127 : (result.status ?? 1),
    stdout: result.stdout ?? "",
    stderr: result.error ? result.error.message : (result.stderr ?? ""),
  };
};

function firstVersion(text: string): string | undefined {
  return /\d+\.\d+\.\d+/.exec(text)?.[0];
}

function nodeMajor(version: string): number {
  return Number(/^v?(\d+)\./.exec(version)?.[1] ?? Number.NaN);
}

function npmVersion(probe: ToolchainProbe): string | undefined {
  const result = probe("npm", ["--version"]);
  return result.status === 0 ? firstVersion(result.stdout) : undefined;
}

function pythonModule(probe: ToolchainProbe, module: string, versionScript?: string): { present: boolean; version?: string } {
  const script = versionScript ?? `import ${module}`;
  const result = probe("python3", ["-c", script]);
  if (result.status !== 0) return { present: false };
  return { present: true, version: firstVersion(result.stdout) };
}

function python3(probe: ToolchainProbe): string | undefined {
  const result = probe("python3", ["--version"]);
  return result.status === 0 ? (firstVersion(`${result.stdout} ${result.stderr}`) ?? "unknown version") : undefined;
}

const PYTHON_BUILD_VERSION = "from importlib.metadata import version; print(version('build'))";
const TWINE_VERSION = "from importlib.metadata import version; print(version('twine'))";

/** The pinned toolchain that makes release archives byte-reproducible. Release
 * CI and `pnpm test:release` need exactly these versions. */
export function probeReleaseToolchain(options: ToolchainProbeOptions = {}): ToolchainReport {
  const probe = options.probe ?? defaultProbe;
  const node = (options.nodeVersion ?? process.version).replace(/^v/, "");
  const npm = npmVersion(probe);
  const build = pythonModule(probe, "build", PYTHON_BUILD_VERSION);
  const requirements: ToolRequirement[] = [
    {
      tool: "node",
      needs: `Node ${ARTIFACT_NODE_VERSION} exactly`,
      found: node,
      ok: node === ARTIFACT_NODE_VERSION,
      fix: `nvm install ${ARTIFACT_NODE_VERSION} && nvm use ${ARTIFACT_NODE_VERSION}`,
    },
    {
      tool: "npm",
      needs: `npm ${ARTIFACT_NPM_VERSION} exactly`,
      found: npm,
      ok: npm === ARTIFACT_NPM_VERSION,
      fix: `npm install --global npm@${ARTIFACT_NPM_VERSION}`,
    },
    {
      tool: "python build",
      needs: `python3 with build ${ARTIFACT_PYTHON_BUILD_VERSION}`,
      found: build.present ? (build.version ?? "unknown version") : undefined,
      ok: build.version === ARTIFACT_PYTHON_BUILD_VERSION,
      fix: `python3 -m pip install build==${ARTIFACT_PYTHON_BUILD_VERSION}`,
    },
  ];
  return { ok: requirements.every((row) => row.ok), requirements };
}

export interface PublishPrerequisiteOptions extends ToolchainProbeOptions {
  /** twine is needed only when a PyPI target is in the run. */
  pypi: boolean;
}

/** What `lockstep publish` needs before it builds anything, on any Node the
 * install docs promise. The pinned release toolchain is not required for a dry
 * run; see `publishToolchainMode`. */
export function probePublishPrerequisites(options: PublishPrerequisiteOptions): ToolchainReport {
  const probe = options.probe ?? defaultProbe;
  const node = (options.nodeVersion ?? process.version).replace(/^v/, "");
  const npm = npmVersion(probe);
  const python = python3(probe);
  const requirements: ToolRequirement[] = [
    {
      tool: "node",
      needs: `Node ${MINIMUM_NODE_MAJOR} or newer`,
      found: node,
      ok: nodeMajor(node) >= MINIMUM_NODE_MAJOR,
      fix: `nvm install ${MINIMUM_NODE_MAJOR}`,
    },
    {
      tool: "npm",
      needs: "npm on PATH",
      found: npm,
      ok: npm !== undefined,
      fix: "install Node from nodejs.org, which ships npm",
    },
    {
      tool: "python3",
      needs: "python3 on PATH",
      found: python,
      ok: python !== undefined,
      fix: "install Python 3.9 or newer",
    },
  ];
  if (python !== undefined) {
    const build = pythonModule(probe, "build", PYTHON_BUILD_VERSION);
    requirements.push({
      tool: "python build",
      needs: "the Python build module",
      found: build.present ? (build.version ?? "unknown version") : undefined,
      ok: build.present,
      fix: `python3 -m pip install build==${ARTIFACT_PYTHON_BUILD_VERSION}`,
    });
    const venv = pythonModule(probe, "venv");
    requirements.push({
      tool: "python venv",
      needs: "the Python venv module",
      found: venv.present ? "present" : undefined,
      ok: venv.present,
      fix: "install your platform's python3-venv package",
    });
    if (options.pypi) {
      const twine = pythonModule(probe, "twine", TWINE_VERSION);
      requirements.push({
        tool: "twine",
        needs: "twine for the PyPI check",
        found: twine.present ? (twine.version ?? "unknown version") : undefined,
        ok: twine.present,
        fix: "python3 -m pip install twine",
      });
    }
  }
  return { ok: requirements.every((row) => row.ok), requirements };
}

/** Pinned when this machine reproduces release bytes exactly; local otherwise.
 * A local toolchain proves archive contents, never archive bytes. */
export type ToolchainMode = "pinned" | "local";

export function toolchainMode(options: ToolchainProbeOptions = {}): ToolchainMode {
  const probe = options.probe ?? defaultProbe;
  const node = (options.nodeVersion ?? process.version).replace(/^v/, "");
  return node === ARTIFACT_NODE_VERSION && npmVersion(probe) === ARTIFACT_NPM_VERSION ? "pinned" : "local";
}

/** One message naming every missing tool and its fix, so a person installs
 * everything in one pass instead of meeting the gaps one failure at a time. */
export function formatToolchain(report: ToolchainReport, heading: string): string {
  if (report.ok) return "";
  const missing = report.requirements.filter((row) => !row.ok);
  const lines = [heading];
  for (const row of missing) {
    lines.push(`  - ${row.needs}; found ${row.found ?? "nothing"}. Fix: ${row.fix}`);
  }
  return `${lines.join("\n")}\n`;
}
