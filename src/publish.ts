import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { formatArtifactProof, runArtifactProof, type ArtifactCommandRunner, type ArtifactProofReport } from "./artifact-proof.js";
import { ARTIFACT_NODE_VERSION, ARTIFACT_NPM_VERSION } from "./artifact-toolchain.js";
import { probePublishPrerequisites, toolchainMode, type ToolchainMode, type ToolchainProbe } from "./toolchain.js";
import { declaredPythonPackages } from "./package-artifacts.js";
import { requireLivePublishIdentity, type PublishConfig } from "./project.js";
import { strictTypeErrors } from "./typecheck.js";

export interface PublishOptions {
  npm: boolean;
  pypi: boolean;
  live: boolean;
  identity?: PublishConfig;
  previousManifestPath?: string;
  initialRelease?: boolean;
  /** Test seam for the artifact proof's subprocesses. */
  proofRunner?: ArtifactCommandRunner;
  /** Test seam for the prerequisite and toolchain probes. Defaults to the
   * proof runner when one is given, else the real machine. */
  toolchainProbe?: ToolchainProbe;
  /** Defaults to process.version. */
  nodeVersion?: string;
}

export interface PublishTarget {
  registry: "npm" | "pypi";
  name: string;
  version: string;
  command: string[];
  ran: boolean;
  ok: boolean;
  detail: string;
}

export interface PublishReport {
  ok: boolean;
  live: boolean;
  targets: PublishTarget[];
  lines: string[];
  proof?: ArtifactProofReport;
  /** pinned when the archives are byte-reproducible; absent when refused before the proof. */
  toolchain?: ToolchainMode;
}

export function provedPublishCommand(
  registry: "npm" | "pypi",
  releaseDir: string,
  artifacts: NonNullable<ArtifactProofReport["artifacts"]>,
  options: Pick<PublishOptions, "live" | "identity">,
): string[] {
  if (registry === "npm") {
    return [
      "npm",
      "publish",
      join(releaseDir, artifacts.npmTarball),
      ...(options.identity?.npm?.access ? ["--access", options.identity.npm.access] : []),
      ...(options.live ? [] : ["--dry-run"]),
    ];
  }
  return [
    "python3",
    "-m",
    "twine",
    options.live ? "upload" : "check",
    join(releaseDir, artifacts.pythonWheel),
    join(releaseDir, artifacts.pythonSdist),
  ];
}

export interface WheelInspectorRuntime {
  command: string;
  args: string[];
}

export type PublishCommandRunner = (command: string[], cwd: string) => { ok: boolean; detail: string };

/** The package root pyproject.toml declares for the wheel (src/<import>), or
 *  undefined when the metadata packages nothing. */
function declaredPackageRoot(pyproject: string): string | undefined {
  return declaredPythonPackages(pyproject).packages[0];
}

/** Publishing is irreversible, so the gate fails closed: a kit that does not
 *  strict-compile, carries a stale failure report, or still wears the
 *  placeholder version never reaches a registry. */
export function publishGate(dir: string, identity?: PublishConfig): string[] {
  const problems: string[] = [];
  for (const file of ["package.json", "sdk.ts", "cli.ts", "mcp.ts", "sdk.py", "pyproject.toml"]) {
    if (!existsSync(join(dir, file))) problems.push(`${file} is missing; run lockstep generate first`);
  }
  if (problems.length) return problems;
  const pyproject = readFileSync(join(dir, "pyproject.toml"), "utf8");
  const packageRoot = declaredPackageRoot(pyproject);
  if (!packageRoot) {
    problems.push("pyproject.toml does not package a Python import package: regenerate before publishing");
    return problems;
  }
  for (const file of [`${packageRoot}/__init__.py`, `${packageRoot}/py.typed`]) {
    if (!existsSync(join(dir, file))) problems.push(`${file} is missing; run lockstep generate first`);
  }
  if (problems.length) return problems;
  if (readFileSync(join(dir, "sdk.py"), "utf8") !== readFileSync(join(dir, packageRoot, "__init__.py"), "utf8")) {
    problems.push(`sdk.py and ${packageRoot}/__init__.py differ: regenerate before publishing`);
  }
  if (existsSync(join(dir, "COMPILE.md"))) {
    problems.push("COMPILE.md is present: the last generate did not strict-compile");
  }
  const errors = strictTypeErrors(dir, ["sdk.ts", "cli.ts", "mcp.ts"].filter((name) => existsSync(join(dir, name))));
  if (errors === undefined) {
    problems.push("node ambient types did not resolve, so the kit could not be typechecked");
  } else if (errors.length) {
    problems.push(`the kit does not strict-compile: ${errors.length} errors (first: ${errors[0]?.message})`);
  }
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: string; version?: string; repository?: unknown };
  if (!pkg.name) problems.push("package.json has no name");
  if (!pkg.version || pkg.version === "0.0.0") {
    problems.push("package.json version is 0.0.0: set publish.version in lockstep.yaml or regenerate from a semver spec");
  }
  const pyVersion = /version = "([^"]+)"/.exec(pyproject)?.[1];
  if (pyVersion === "0.0.0") problems.push("pyproject.toml version is 0.0.0: regenerate the kit");
  if (pyVersion && pkg.version && pyVersion !== pkg.version) {
    problems.push(`package.json says ${pkg.version} but pyproject.toml says ${pyVersion}: regenerate the kit`);
  }
  if (identity?.version && pkg.version !== identity.version) {
    problems.push(`package.json says ${pkg.version ?? "no version"} but publish.version says ${identity.version}: regenerate the kit`);
  }
  if (identity?.version && pyVersion !== identity.version) {
    problems.push(`pyproject.toml says ${pyVersion ?? "no version"} but publish.version says ${identity.version}: regenerate the kit`);
  }
  if (identity?.npm?.name && pkg.name !== identity.npm.name) {
    problems.push(`package.json name ${pkg.name ?? "is missing"} but publish.npm.name says ${identity.npm.name}: regenerate the kit`);
  }
  if (identity?.pypi?.distribution) {
    const pyName = /name = "([^"]+)"/.exec(pyproject)?.[1];
    if (pyName !== identity.pypi.distribution) {
      problems.push(`pyproject.toml name ${pyName ?? "is missing"} but publish.pypi.distribution says ${identity.pypi.distribution}: regenerate the kit`);
    }
  }
  return problems;
}

/** Inspect the artifact that twine will receive, not only the source tree that
 * produced it. The client bytes and PEP 561 marker must survive the build. */
export function verifyPythonWheel(
  dir: string,
  wheelPath: string,
  runtime: WheelInspectorRuntime = { command: "python3", args: [] },
): string[] {
  const packageRoot = existsSync(join(dir, "pyproject.toml"))
    ? declaredPackageRoot(readFileSync(join(dir, "pyproject.toml"), "utf8"))
    : undefined;
  if (!packageRoot) return ["pyproject.toml does not package a Python import package"];
  // Hatchling installs src/<import> as <import>: the parent directory stays behind.
  const importName = basename(packageRoot);
  const script = [
    "import hashlib, json, sys, zipfile",
    "with zipfile.ZipFile(sys.argv[1]) as wheel:",
    "    names = wheel.namelist()",
    "    sdk = wheel.read(sys.argv[2]) if sys.argv[2] in names else b''",
    "print(json.dumps({'names': names, 'sdk_sha256': hashlib.sha256(sdk).hexdigest()}))",
  ].join("\n");
  const result = spawnSync(runtime.command, [...runtime.args, "-c", script, wheelPath, `${importName}/__init__.py`], { encoding: "utf8" });
  if (result.status !== 0) {
    const output = `${result.stderr ?? ""}${result.stdout ?? ""}`.trim();
    return [
      `could not inspect ${wheelPath}: ${output || result.error?.message || `${runtime.command} exited ${result.status}`}`,
    ];
  }
  let data: { names?: unknown; sdk_sha256?: unknown };
  try {
    data = JSON.parse(result.stdout) as typeof data;
  } catch {
    return [`could not inspect ${wheelPath}: unreadable wheel inventory`];
  }
  const names = Array.isArray(data.names) ? data.names.filter((name): name is string => typeof name === "string") : [];
  const problems: string[] = [];
  for (const required of [`${importName}/__init__.py`, `${importName}/py.typed`]) {
    if (!names.includes(required)) problems.push(`${wheelPath} is missing ${required}`);
  }
  if (names.includes("sdk.py")) problems.push(`${wheelPath} still contains the obsolete top-level sdk.py module`);
  if (existsSync(join(dir, "webhooks.py")) && !names.includes(`${importName}/webhooks.py`)) {
    problems.push(`${wheelPath} is missing ${importName}/webhooks.py`);
  }
  const sourceHash = createHash("sha256").update(readFileSync(join(dir, "sdk.py"))).digest("hex");
  if (data.sdk_sha256 !== sourceHash) {
    problems.push(`${wheelPath} does not contain the verified sdk.py bytes`);
  }
  return problems;
}

function runStep(command: string[], cwd: string): { ok: boolean; detail: string } {
  const [bin, ...args] = command;
  if (!bin) return { ok: false, detail: "empty command" };
  const probe = spawnSync(bin, ["--version"], { stdio: "ignore" });
  if (probe.error) return { ok: false, detail: `${bin} is not installed` };
  const result = spawnSync(bin, args, { cwd, encoding: "utf8" });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  if (result.status !== 0) {
    if (/No module named build/.test(output)) return { ok: false, detail: "the build module is missing: pip install build" };
    if (/No module named twine/.test(output)) return { ok: false, detail: "twine is missing: pip install twine" };
    return { ok: false, detail: output.split("\n").slice(-3).join(" ") || `${bin} exited ${result.status}` };
  }
  return { ok: true, detail: output.split("\n").at(-1) ?? "ok" };
}

/** Prove immutable registry artifacts, then target those exact bytes. Dry-run
 * uses npm publish --dry-run and twine check; live mode uploads the same paths.
 * Auth is whatever the user's own npm and twine already hold; lockstep never
 * sees it. A registry failure stops the later registries so a half-published
 * release is visible instead of silently widened. */
export function runPublish(
  dir: string,
  options: PublishOptions,
  run: PublishCommandRunner = runStep,
): PublishReport {
  const problems = [
    ...publishGate(dir, options.identity),
    ...(options.live ? requireLivePublishIdentity(options.identity, options) : []),
  ];
  const probe: ToolchainProbe | undefined = options.toolchainProbe
    ?? (options.proofRunner
      ? (command, args) => options.proofRunner!(command, args, { cwd: dir, env: process.env })
      : undefined);
  // Every missing tool is named here, before anything is built, so a person
  // installs all of them in one pass.
  const prerequisites = probePublishPrerequisites({ pypi: options.pypi, ...(probe ? { probe } : {}), ...(options.nodeVersion ? { nodeVersion: options.nodeVersion } : {}) });
  for (const row of prerequisites.requirements.filter((requirement) => !requirement.ok)) {
    problems.push(`${row.needs}; found ${row.found ?? "nothing"}. Fix: ${row.fix}`);
  }
  const mode = toolchainMode({ ...(probe ? { probe } : {}), ...(options.nodeVersion ? { nodeVersion: options.nodeVersion } : {}) });
  if (options.live && mode !== "pinned") {
    problems.push(
      `a live upload needs Node ${ARTIFACT_NODE_VERSION} and npm ${ARTIFACT_NPM_VERSION} so the uploaded bytes are reproducible; `
        + "this machine has another toolchain. A dry run works here.",
    );
  }
  const pkg = existsSync(join(dir, "package.json"))
    ? (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: string; version?: string })
    : {};
  const pyName = existsSync(join(dir, "pyproject.toml"))
    ? /name = "([^"]+)"/.exec(readFileSync(join(dir, "pyproject.toml"), "utf8"))?.[1]
    : undefined;
  const targets: PublishTarget[] = [];
  if (options.npm) {
    targets.push({
      registry: "npm",
      name: pkg.name ?? "?",
      version: pkg.version ?? "?",
      command: [],
      ran: false,
      ok: false,
      detail: "",
    });
  }
  if (options.pypi) {
    targets.push({
      registry: "pypi",
      name: pyName ?? "?",
      version: (existsSync(join(dir, "pyproject.toml")) ? /version = "([^"]+)"/.exec(readFileSync(join(dir, "pyproject.toml"), "utf8"))?.[1] : undefined) ?? pkg.version ?? "?",
      command: [],
      ran: false,
      ok: false,
      detail: "",
    });
  }
  const lines: string[] = [];
  if (problems.length) {
    lines.push("publish refused:");
    for (const problem of problems) lines.push(`  - ${problem}`);
    return { ok: false, live: options.live, targets, lines };
  }
  // On a local toolchain the archives are proved in a temp directory, never
  // in the kit's immutable release/ folder: a later pinned run must be free
  // to write the reproducible bytes there.
  const localRelease = mode === "local" ? mkdtempSync(join(tmpdir(), "lockstep-local-release-")) : undefined;
  try {
    return publishProved(dir, options, run, { targets, lines, mode, localRelease });
  } finally {
    if (localRelease) rmSync(localRelease, { recursive: true, force: true });
  }
}

function publishProved(
  dir: string,
  options: PublishOptions,
  run: PublishCommandRunner,
  state: { targets: PublishTarget[]; lines: string[]; mode: ToolchainMode; localRelease: string | undefined },
): PublishReport {
  const { targets, lines, mode, localRelease } = state;
  const proof = runArtifactProof(dir, {
    publish: options.identity,
    previousManifestPath: options.previousManifestPath,
    initialRelease: options.initialRelease,
    toolchain: mode,
    ...(options.nodeVersion ? { nodeVersion: options.nodeVersion } : {}),
    ...(localRelease ? { releaseDir: localRelease } : {}),
    ...(options.proofRunner ? { runner: options.proofRunner } : {}),
  });
  lines.push(formatArtifactProof(proof).trimEnd());
  if (!proof.ok) return { ok: false, live: options.live, targets, lines, proof, toolchain: mode };
  if (!proof.artifacts) {
    lines.push("publish refused: artifact proof did not materialize immutable release bytes");
    return { ok: false, live: options.live, targets, lines, proof, toolchain: mode };
  }
  const releaseDir = localRelease ?? join(dir, "release");
  let failed = false;
  for (const target of targets) {
    target.command = provedPublishCommand(target.registry, releaseDir, proof.artifacts, options);
    if (failed) {
      target.detail = "skipped after an earlier registry failure";
      lines.push(`SKIPPED  ${target.registry} ${target.name}@${target.version}  (${target.detail})`);
      continue;
    }
    const result = run(target.command, dir);
    target.ran = true;
    target.ok = result.ok;
    target.detail = result.detail;
    lines.push(`${target.ok ? "ok" : "FAILED"}  ${target.registry} ${target.name}@${target.version}  (${target.command.join(" ")})`);
    if (!target.ok) {
      lines.push(`  ${target.detail}`);
      failed = true;
    }
  }
  const ok = targets.every((target) => target.ok);
  if (mode === "local") {
    lines.push(
      `local toolchain: archive contents proved, bytes not reproducible. The archives were checked in a temp dir and release/ was not written. `
        + `A live upload needs Node ${ARTIFACT_NODE_VERSION} and npm ${ARTIFACT_NPM_VERSION}.`,
    );
  }
  if (ok && !options.live) lines.push("dry run complete. Re-run with --live to upload.");
  return { ok, live: options.live, targets, lines, proof, toolchain: mode };
}

export function formatPublish(report: PublishReport): string {
  return `${report.lines.join("\n")}\n`;
}
