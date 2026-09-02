import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { strictTypeErrors } from "./typecheck.js";

export interface PublishOptions {
  npm: boolean;
  pypi: boolean;
  live: boolean;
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
}

export interface WheelInspectorRuntime {
  command: string;
  args: string[];
}

export type PublishCommandRunner = (command: string[], cwd: string) => { ok: boolean; detail: string };

/** Publishing is irreversible, so the gate fails closed: a kit that does not
 *  strict-compile, carries a stale failure report, or still wears the
 *  placeholder version never reaches a registry. */
export function publishGate(dir: string): string[] {
  const problems: string[] = [];
  for (const file of ["package.json", "sdk.ts", "cli.ts", "mcp.ts", "sdk.py", "sdk/__init__.py", "sdk/py.typed", "pyproject.toml"]) {
    if (!existsSync(join(dir, file))) problems.push(`${file} is missing; run lockstep generate first`);
  }
  if (problems.length) return problems;
  if (readFileSync(join(dir, "sdk.py"), "utf8") !== readFileSync(join(dir, "sdk", "__init__.py"), "utf8")) {
    problems.push("sdk.py and sdk/__init__.py differ: regenerate before publishing");
  }
  const pyproject = readFileSync(join(dir, "pyproject.toml"), "utf8");
  if (!/^packages = \["sdk"\]$/m.test(pyproject) || !/^sdk = \["py\.typed"\]$/m.test(pyproject)) {
    problems.push("pyproject.toml does not package sdk/__init__.py and sdk/py.typed: regenerate before publishing");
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
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: string; version?: string };
  if (!pkg.name) problems.push("package.json has no name");
  if (!pkg.version || pkg.version === "0.0.0") {
    problems.push("package.json version is 0.0.0: set publish.version in lockstep.yaml or regenerate from a semver spec");
  }
  const pyVersion = /version = "([^"]+)"/.exec(readFileSync(join(dir, "pyproject.toml"), "utf8"))?.[1];
  if (pyVersion === "0.0.0") problems.push("pyproject.toml version is 0.0.0: regenerate the kit");
  if (pyVersion && pkg.version && pyVersion !== pkg.version) {
    problems.push(`package.json says ${pkg.version} but pyproject.toml says ${pyVersion}: regenerate the kit`);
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
  const script = [
    "import hashlib, json, sys, zipfile",
    "with zipfile.ZipFile(sys.argv[1]) as wheel:",
    "    names = wheel.namelist()",
    "    sdk = wheel.read('sdk/__init__.py') if 'sdk/__init__.py' in names else b''",
    "print(json.dumps({'names': names, 'sdk_sha256': hashlib.sha256(sdk).hexdigest()}))",
  ].join("\n");
  const result = spawnSync(runtime.command, [...runtime.args, "-c", script, wheelPath], { encoding: "utf8" });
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
  for (const required of ["sdk/__init__.py", "sdk/py.typed"]) {
    if (!names.includes(required)) problems.push(`${wheelPath} is missing ${required}`);
  }
  if (names.includes("sdk.py")) problems.push(`${wheelPath} still contains the obsolete top-level sdk.py module`);
  if (existsSync(join(dir, "webhooks.py")) && !names.includes("webhooks.py")) {
    problems.push(`${wheelPath} is missing webhooks.py`);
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

/** Prepare and (with live) run the registry uploads. Dry-run is the default:
 *  npm gets --dry-run, and pypi builds the artifacts without uploading. Auth is
 *  whatever the user's own npm and twine already hold; lockstep never sees it. */
export function runPublish(
  dir: string,
  options: PublishOptions,
  run: PublishCommandRunner = runStep,
): PublishReport {
  const problems = publishGate(dir);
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
      command: ["npm", "publish", "--dry-run"],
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
      command: ["python3", "-m", "build", "--wheel"],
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
  let verifiedWheel: string | undefined;
  for (const target of targets) {
    if (target.registry === "pypi") {
      // python3 -m build never cleans dist/. A stale artifact from an earlier
      // version must not be confused with the wheel this run verifies.
      rmSync(join(dir, "dist"), { recursive: true, force: true });
      rmSync(join(dir, "build"), { recursive: true, force: true });
      for (const entry of readdirSync(dir)) {
        if (entry.endsWith(".egg-info")) rmSync(join(dir, entry), { recursive: true, force: true });
      }
    }
    const result = run(target.command, dir);
    target.ran = true;
    target.ok = result.ok;
    target.detail = result.detail;
    lines.push(`${target.ok ? "ok" : "FAILED"}  ${target.registry} ${target.name}@${target.version}  (${target.command.join(" ")})`);
    if (!target.ok) lines.push(`  ${target.detail}`);
    if (target.registry === "pypi" && target.ok) {
      const wheels = readdirSync(join(dir, "dist")).filter((name) => name.endsWith(".whl"));
      const wheelProblems = wheels.length === 1
        ? verifyPythonWheel(dir, join(dir, "dist", wheels[0] ?? ""))
        : [`expected one wheel in dist, found ${wheels.length}`];
      if (wheelProblems.length) {
        target.ok = false;
        target.detail = wheelProblems.join("; ");
        lines.push("FAILED  pypi wheel verification");
        for (const problem of wheelProblems) lines.push(`  ${problem}`);
      } else {
        verifiedWheel = wheels[0];
        target.detail = `verified dist/${wheels[0]}`;
        lines.push(`ok  pypi wheel verification  (dist/${wheels[0]})`);
      }
    }
  }
  if (targets.some((target) => !target.ok)) {
    lines.push("upload skipped: every requested artifact must pass preparation first.");
    return { ok: false, live: options.live, targets, lines };
  }
  if (!options.live) {
    lines.push("dry run complete. Re-run with --live to upload.");
    return { ok: true, live: false, targets, lines };
  }
  let uploadFailed = false;
  for (const target of targets) {
    if (uploadFailed) {
      target.ok = false;
      target.detail = "upload skipped after an earlier registry failure";
      lines.push(`SKIPPED  ${target.registry} upload  (${target.detail})`);
      continue;
    }
    const command = target.registry === "npm"
      ? ["npm", "publish"]
      : verifiedWheel
        ? ["python3", "-m", "twine", "upload", join("dist", verifiedWheel)]
        : [];
    if (!command.length) {
      target.ok = false;
      target.detail = "verified PyPI wheel is missing";
      lines.push(`FAILED  ${target.registry} upload  (${target.detail})`);
      uploadFailed = true;
      continue;
    }
    const upload = run(command, dir);
    target.ok = upload.ok;
    target.detail = upload.detail;
    lines.push(`${upload.ok ? "ok" : "FAILED"}  ${target.registry} upload  (${command.join(" ")})`);
    if (!upload.ok) {
      lines.push(`  ${upload.detail}`);
      uploadFailed = true;
    }
  }
  const ok = targets.every((target) => target.ok);
  return { ok, live: options.live, targets, lines };
}

export function formatPublish(report: PublishReport): string {
  return `${report.lines.join("\n")}\n`;
}
