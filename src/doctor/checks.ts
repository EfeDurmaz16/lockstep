/**
 * `lockstep doctor`: is this machine ready, and was the kit here made by a generator this machine can
 * reproduce (design-pr8 2.12). Every check is a row with a status and, when it is not ok, the one command
 * that fixes it. Nothing is written; --online adds read-only GETs to the registries and GitHub.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { cachedBinaryPath, currentPlatform, OASDIFF_ENV } from "../change/wire/engine.js";
import { describeGenerator, generatorRef, sameOutput, type GeneratorRef } from "../generator-identity.js";
import { ARTIFACT_MANIFEST_FILE, readArtifactManifest } from "../kit/manifest.js";
import { treeOfDir } from "../kit/tree.js";
import type { RuntimeContext } from "../runtime/context.js";
import { MINIMUM_NODE_MAJOR } from "../toolchain.js";
import { coveredByInterpreter, findTools, need, toolLine, type ToolNeed } from "./toolchain.js";

export interface DoctorCheck {
  id: string;
  title: string;
  status: "ok" | "warn" | "fail" | "skipped";
  detail: string;
  fix?: string;
}

export interface DoctorReport {
  schema: "lockstep.doctor/1";
  version: string;
  generator: GeneratorRef;
  checks: DoctorCheck[];
  ok: boolean;
}

/** Tools every command path needs: a missing one fails the run. */
export const REQUIRED_TOOLS: readonly ToolNeed[] = [
  need("npm", "typecheck and pack the TypeScript SDK"),
  need("git", "read the base spec for diff, bump and pr-check"),
  need("python", "check the Python SDK", "3.9"),
  need("uv", "run the Python SDK in lockstep check"),
];

/** Tools one gate needs: a missing one is a warning, and the gate says so when it runs. */
export const OPTIONAL_TOOLS: readonly ToolNeed[] = [
  need("go", "run the Go gate (gofmt, vet, build, test) in lockstep generate"),
  need("build", "build the Python package in lockstep publish"),
];

function nodeCheck(): DoctorCheck {
  const version = process.version.replace(/^v/, "");
  const major = Number(version.split(".")[0]);
  return major >= MINIMUM_NODE_MAJOR
    ? { id: "tool.node", title: "Node", status: "ok", detail: `node ${version}` }
    : { id: "tool.node", title: "Node", status: "fail", detail: `node ${version} is older than ${MINIMUM_NODE_MAJOR}`, fix: need("node", "run Lockstep").install };
}

async function toolChecks(runtime: RuntimeContext): Promise<DoctorCheck[]> {
  const needs = [...REQUIRED_TOOLS, ...OPTIONAL_TOOLS];
  const found = await findTools(runtime, needs);
  return needs.map((item): DoctorCheck => {
    const row = found.find((entry) => entry.tool === item.tool);
    const id = `tool.${item.tool}`;
    if (row?.ok) return { id, title: item.tool, status: "ok", detail: `${row.version ?? "present"}${row.path ? ` at ${row.path}` : ""}` };
    if (coveredByInterpreter(item, found, needs)) return { id, title: item.tool, status: "skipped", detail: "not asked: python3 is missing" };
    const line = toolLine(item, row);
    return { id, title: item.tool, status: REQUIRED_TOOLS.includes(item) ? "fail" : "warn", detail: line, fix: item.install };
  });
}

function oasdiffCheck(runtime: RuntimeContext): DoctorCheck {
  const id = "tool.oasdiff";
  if (runtime.env.get(OASDIFF_ENV)) return { id, title: "oasdiff", status: "ok", detail: `${OASDIFF_ENV} names the binary diff uses` };
  const platform = currentPlatform();
  if (platform === "unsupported") return { id, title: "oasdiff", status: "warn", detail: "no pinned oasdiff build for this platform: diff and pr-check run the native differ with reduced coverage (exit 3)" };
  const path = cachedBinaryPath(runtime, platform);
  return existsSync(path)
    ? { id, title: "oasdiff", status: "ok", detail: `pinned binary cached at ${path}` }
    : { id, title: "oasdiff", status: "warn", detail: "the pinned oasdiff is not cached yet: the first lockstep diff downloads it, or runs the native differ when offline", fix: "lockstep diff <base> <head> once while online" };
}

/** The kit's recorded generator against the running one. */
function kitCheck(kitDir: string | undefined, running: GeneratorRef): DoctorCheck {
  const id = "kit.generator";
  if (!kitDir || !existsSync(join(kitDir, ARTIFACT_MANIFEST_FILE))) {
    return { id, title: "kit generator", status: "skipped", detail: `no ${ARTIFACT_MANIFEST_FILE} here; run doctor in a kit folder to compare its generator` };
  }
  const read = readArtifactManifest(treeOfDir(kitDir));
  if (!read.ok) return { id, title: "kit generator", status: "fail", detail: read.detail, fix: "lockstep generate" };
  const recorded = read.manifest.generator;
  if (read.from === 1) {
    return { id, title: "kit generator", status: "warn", detail: `the kit record is format 1 (${describeGenerator(recorded)}); verify reads it, CI cannot install its generator by tree`, fix: "lockstep generate (rewrites the record as format 2)" };
  }
  if (recorded.version === running.version && recorded.tree === running.tree) {
    return { id, title: "kit generator", status: "ok", detail: `the kit was made by this build: ${describeGenerator(running)}` };
  }
  if (sameOutput(recorded, running)) {
    return { id, title: "kit generator", status: "ok", detail: `the kit was made by ${describeGenerator(recorded)}; this is ${describeGenerator(running)}, which writes the same bytes (same contract and major.minor)` };
  }
  return {
    id,
    title: "kit generator",
    status: "warn",
    detail: `the kit was made by ${describeGenerator(recorded)}; this is ${describeGenerator(running)}. CI installs the recorded one; lockstep verify here reports generator-upgrade`,
    fix: "lockstep generate (moves the kit to this generator)",
  };
}

/** --online: a read-only GET to each service Lockstep talks to. A failure is a warning: the offline commands still work. */
async function onlineChecks(runtime: RuntimeContext): Promise<DoctorCheck[]> {
  const targets: Array<{ id: string; title: string; url: string }> = [
    { id: "net.npm", title: "npm registry", url: `${runtime.endpoints.npm}/lockstep` },
    { id: "net.pypi", title: "PyPI", url: `${runtime.endpoints.pypi}/simple/` },
    { id: "net.github", title: "GitHub API", url: `${runtime.endpoints.githubApi}/zen` },
  ];
  return Promise.all(targets.map(async ({ id, title, url }): Promise<DoctorCheck> => {
    try {
      const result = await runtime.http(url, { method: "GET", policy: { timeoutMs: 10_000, maxBodyBytes: 4 * 1024 * 1024 } });
      return result.status < 500
        ? { id, title, status: "ok", detail: `GET ${url}: HTTP ${result.status}` }
        : { id, title, status: "warn", detail: `GET ${url}: HTTP ${result.status}` };
    } catch (error) {
      return { id, title, status: "warn", detail: `GET ${url}: ${error instanceof Error ? error.message : String(error)}`, fix: "check the proxy or firewall; offline commands still work" };
    }
  }));
}

export async function runDoctor(runtime: RuntimeContext, options: { cwd: string; kitDir?: string; online?: boolean }): Promise<DoctorReport> {
  const running = generatorRef();
  const checks: DoctorCheck[] = [nodeCheck(), ...(await toolChecks(runtime)), oasdiffCheck(runtime), kitCheck(options.kitDir ?? options.cwd, running)];
  if (options.online) checks.push(...(await onlineChecks(runtime)));
  return { schema: "lockstep.doctor/1", version: running.version, generator: running, checks, ok: checks.every((check) => check.status !== "fail") };
}

const MARK: Record<DoctorCheck["status"], string> = { ok: "ok  ", warn: "WARN", fail: "FAIL", skipped: "--  " };

export function formatDoctor(report: DoctorReport): string {
  const lines = [`lockstep doctor: ${describeGenerator(report.generator)}`];
  for (const check of report.checks) {
    lines.push(`${MARK[check.status]}  ${check.title.padEnd(14)} ${check.detail}`);
    if (check.fix && check.status !== "ok") lines.push(`      fix: ${check.fix}`);
  }
  const failed = report.checks.filter((check) => check.status === "fail").length;
  const warned = report.checks.filter((check) => check.status === "warn").length;
  lines.push(failed ? `not ready: ${failed} check(s) failed${warned ? `, ${warned} warning(s)` : ""}` : `ready${warned ? ` (${warned} warning(s))` : ""}`);
  return `${lines.join("\n")}\n`;
}
