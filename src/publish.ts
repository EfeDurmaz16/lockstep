import { spawnSync } from "node:child_process";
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

/** Publishing is irreversible, so the gate fails closed: a kit that does not
 *  strict-compile, carries a stale failure report, or still wears the
 *  placeholder version never reaches a registry. */
export function publishGate(dir: string): string[] {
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
export function runPublish(dir: string, options: PublishOptions): PublishReport {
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
      command: ["npm", "publish", ...(options.live ? [] : ["--dry-run"])],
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
      command: ["python3", "-m", "build"],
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
  for (const target of targets) {
    if (target.registry === "pypi") {
      // python3 -m build never cleans dist/, and twine expands dist/* itself: a
      // stale artifact from an earlier version would ship. Wipe before building.
      rmSync(join(dir, "dist"), { recursive: true, force: true });
      for (const entry of readdirSync(dir)) {
        if (entry.endsWith(".egg-info")) rmSync(join(dir, entry), { recursive: true, force: true });
      }
    }
    const result = runStep(target.command, dir);
    target.ran = true;
    target.ok = result.ok;
    target.detail = result.detail;
    lines.push(`${target.ok ? "ok" : "FAILED"}  ${target.registry} ${target.name}@${target.version}  (${target.command.join(" ")})`);
    if (!target.ok) lines.push(`  ${target.detail}`);
    if (target.registry === "pypi" && target.ok && options.live) {
      const upload = runStep(["python3", "-m", "twine", "upload", "dist/*"], dir);
      target.ok = upload.ok;
      target.detail = upload.detail;
      lines.push(`${upload.ok ? "ok" : "FAILED"}  pypi upload  (python3 -m twine upload dist/*)`);
      if (!upload.ok) lines.push(`  ${upload.detail}`);
    }
  }
  const ok = targets.every((target) => target.ok);
  if (ok && !options.live) lines.push("dry run complete. Re-run with --live to upload.");
  return { ok, live: options.live, targets, lines };
}

export function formatPublish(report: PublishReport): string {
  return `${report.lines.join("\n")}\n`;
}
