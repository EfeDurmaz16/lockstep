import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { formatArtifactProof, runArtifactProof, type ArtifactProofReport } from "./artifact-proof.js";
import { requireLivePublishIdentity, type PublishConfig } from "./project.js";
import { strictTypeErrors } from "./typecheck.js";

export interface PublishOptions {
  npm: boolean;
  pypi: boolean;
  live: boolean;
  identity?: PublishConfig;
  previousManifestPath?: string;
  initialRelease?: boolean;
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

/** Publishing is irreversible, so the gate fails closed: a kit that does not
 *  strict-compile, carries a stale failure report, or still wears the
 *  placeholder version never reaches a registry. */
export function publishGate(dir: string, identity?: PublishConfig): string[] {
  const problems: string[] = [];
  for (const file of ["package.json", "sdk.ts", "cli.ts", "mcp.ts", "sdk.py", "pyproject.toml"]) {
    if (!existsSync(join(dir, file))) problems.push(`${file} is missing; run lockstep generate first`);
  }
  if (problems.length) return problems;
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
  const pyVersion = /version = "([^"]+)"/.exec(readFileSync(join(dir, "pyproject.toml"), "utf8"))?.[1];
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
    const pyName = /name = "([^"]+)"/.exec(readFileSync(join(dir, "pyproject.toml"), "utf8"))?.[1];
    if (pyName !== identity.pypi.distribution) {
      problems.push(`pyproject.toml name ${pyName ?? "is missing"} but publish.pypi.distribution says ${identity.pypi.distribution}: regenerate the kit`);
    }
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
 * uses npm publish --dry-run and twine check; live mode uploads the same paths. */
export function runPublish(dir: string, options: PublishOptions): PublishReport {
  const problems = [
    ...publishGate(dir, options.identity),
    ...(options.live ? requireLivePublishIdentity(options.identity, options) : []),
  ];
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
  const proof = runArtifactProof(dir, {
    publish: options.identity,
    previousManifestPath: options.previousManifestPath,
    initialRelease: options.initialRelease,
  });
  lines.push(formatArtifactProof(proof).trimEnd());
  if (!proof.ok) return { ok: false, live: options.live, targets, lines, proof };
  if (!proof.artifacts) {
    lines.push("publish refused: artifact proof did not materialize immutable release bytes");
    return { ok: false, live: options.live, targets, lines, proof };
  }
  const releaseDir = join(dir, "release");
  for (const target of targets) {
    target.command = provedPublishCommand(target.registry, releaseDir, proof.artifacts, options);
    const result = runStep(target.command, dir);
    target.ran = true;
    target.ok = result.ok;
    target.detail = result.detail;
    lines.push(`${target.ok ? "ok" : "FAILED"}  ${target.registry} ${target.name}@${target.version}  (${target.command.join(" ")})`);
    if (!target.ok) lines.push(`  ${target.detail}`);
  }
  const ok = targets.every((target) => target.ok);
  if (ok && !options.live) lines.push("dry run complete. Re-run with --live to upload.");
  return { ok, live: options.live, targets, lines, proof };
}

export function formatPublish(report: PublishReport): string {
  return `${report.lines.join("\n")}\n`;
}
