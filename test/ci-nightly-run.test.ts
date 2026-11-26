import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarborServer } from "../examples/harbor/server.js";
import { loadAuditConfig } from "../src/audit.js";
import { renderRepositoryWorkflowExample } from "../src/ci-workflow.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { renderAuditProjectCi, renderAuditRegressionCi } from "../src/regression.js";
import { writeGenerated } from "../src/write.js";
import { runWorkflowJob, type JobResult } from "./helpers/workflow-runner.js";

/**
 * The nightly jobs, executed. A nightly job holds the API token and runs while
 * nobody watches, so it must never go green when nothing was checked: not when
 * a tool is missing (uv), not when the token is rejected, not when the audit
 * had no clients or scenarios to run. Every case runs under `env -i` like the
 * pull-request tests in ci-action-run.test.ts.
 */

const ROOT = resolve(".");
const CLI = join(ROOT, "dist/src/cli.js");
const HARBOR = resolve("examples/harbor/openapi.yaml");
const HARBOR_TEXT = readFileSync(HARBOR, "utf8");
const dirs: string[] = [];
let server: Awaited<ReturnType<typeof startHarborServer>>;

beforeAll(async () => {
  server = await startHarborServer(0);
});
afterAll(async () => {
  await server.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

const PUBLISHED_TS = [
  "  - id: published-ts",
  "    label: Published TypeScript 0.1.0",
  "    language: ts",
  "    path: ./clients/typescript/sdk.ts",
  "    className: HarborClient",
  "    kind: published",
  '    version: "0.1.0"',
  "    provenance:",
  "      ecosystem: local",
  "      artifact: ./clients/typescript",
];
const PUBLISHED_PY_FIXED = [
  "  - id: published-py",
  "    label: Published Python 0.1.1",
  "    language: py",
  "    path: ./clients/python-fixed/sdk.py",
  "    className: HarborClient",
  "    kind: published",
  '    version: "0.1.1"',
  "    provenance:",
  "      ecosystem: local",
  "      artifact: ./clients/python-fixed",
];

/** A customer repository holding a copy of the Harbor audit inputs. */
function auditRepo(clients: string[][]): string {
  const dir = scratch("lockstep-ci-audit-");
  cpSync(HARBOR, join(dir, "openapi.yaml"));
  cpSync(resolve("examples/harbor/scenarios"), join(dir, "scenarios"), { recursive: true });
  cpSync(resolve("examples/harbor/clients"), join(dir, "clients"), { recursive: true });
  writeFileSync(join(dir, "lockstep.yaml"), [
    "name: Harbor",
    "mode: live",
    "includeGenerated: true",
    "api:",
    "  spec: ./openapi.yaml",
    "  tokenEnv: LOCKSTEP_TOKEN",
    "scenarios: ./scenarios/harbor.yaml",
    "clients:",
    ...clients.flat(),
    "",
  ].join("\n"));
  return dir;
}

function step(result: JobResult, pattern: RegExp): JobResult["steps"][number] {
  const found = result.steps.find((entry) => pattern.test(entry.name));
  if (!found) throw new Error(`no step ${pattern}: ${result.steps.map((entry) => entry.name).join(", ")}`);
  return found;
}

function transcript(result: JobResult): string {
  return result.steps.map((entry) => `--- ${entry.name} [${entry.status}${entry.exitCode === undefined ? "" : ` ${entry.exitCode}`}]\n${entry.output}`).join("\n");
}

function nightly(workflow: string, job: string, workspace: string, secrets: Record<string, string>): Promise<JobResult> {
  return runWorkflowJob({ workflow, job, workspace, actionPath: ROOT, event: "schedule", secrets, timeoutMs: 300_000 });
}

describe("nightly jobs on a clean runner", () => {
  it("runs the audit folder's nightly audit with uv on PATH (experiments/ci/lockstep.yml shape)", async () => {
    const repo = auditRepo([PUBLISHED_TS, PUBLISHED_PY_FIXED]);
    const workflow = renderAuditProjectCi(loadAuditConfig(join(repo, "lockstep.yaml")));
    const result = await nightly(workflow, "nightly", repo, { LOCKSTEP_TOKEN: server.token, LOCKSTEP_BASE_URL: server.url });
    expect(result.ok, transcript(result)).toBe(true);
    const audit = step(result, /^Compare published SDKs/);
    expect(audit.output).not.toContain("ENOENT");
    expect(audit.output).toContain("Harbor: 0 findings, 13 scenarios, mode live");
  }, 300_000);

  it("runs the default regression plan's live-http job when only the generated client is Python", async () => {
    // No published Python client, so the plan has no pythonVersion. The
    // generated Python SDK still runs through uv.
    const repo = auditRepo([PUBLISHED_TS]);
    const workflow = renderAuditRegressionCi(loadAuditConfig(join(repo, "lockstep.yaml")));
    const result = await nightly(workflow, "live-http", repo, { LOCKSTEP_TOKEN: server.token, LOCKSTEP_BASE_URL: server.url });
    expect(result.ok, transcript(result)).toBe(true);
    expect(step(result, /^Compare published SDK with/).output).toContain("Harbor: 0 findings, 13 scenarios, mode live");
  }, 300_000);

  it("fails nightly trust when the API rejects the token, instead of passing on 401s", async () => {
    const kit = scratch("lockstep-ci-kit-");
    writeGenerated(kit, generateSurfaces(parseOpenApi(HARBOR, HARBOR_TEXT), { specText: HARBOR_TEXT, sanitizeIds: true }).files);
    const workflow = readFileSync(join(kit, "ci/lockstep.yml"), "utf8");
    // A kit's nightly job reads the kit's own variables (cold-start/CS-06: no LOCKSTEP_ name in a kit).
    const result = await nightly(workflow, "nightly", kit, { HARBOR_API_KEY: "expired-or-wrong", HARBOR_BASE_URL: server.url });
    expect(result.ok).toBe(false);
    const trust = step(result, /^Compare the spec with the live API/);
    expect(trust.exitCode).toBe(1);
    expect(trust.output).toMatch(/refused \(401\/403\)/);
  }, 120_000);

  it("never goes green in examples/github on an audit that ran no scenarios", async () => {
    const repo = scratch("lockstep-ci-repo-");
    writeFileSync(join(repo, "openapi.yaml"), HARBOR_TEXT);
    writeFileSync(join(repo, "lockstep.yaml"), "api:\n  spec: ./openapi.yaml\ngenerate:\n  out: generated\n");
    const result = await nightly(renderRepositoryWorkflowExample(), "nightly", repo, { LOCKSTEP_TOKEN: server.token, LOCKSTEP_BASE_URL: server.url });
    const emptyGreen = result.steps.filter((entry) => entry.status === "success" && /\b0 scenarios\b/.test(entry.output));
    expect(emptyGreen.map((entry) => entry.name), transcript(result)).toEqual([]);
    expect(result.ok, transcript(result)).toBe(true);
    expect(step(result, /^Compare the spec with the live API/).output).toContain("LOCKSTEP TRUST");
  }, 120_000);
});

/** env -i with node, and nothing else from this machine, on PATH. */
function runWithNodeOnly(args: string[], cwd: string, env: Record<string, string>): Promise<{ code: number; output: string }> {
  const bin = scratch("lockstep-node-only-");
  mkdirSync(join(bin, "bin"));
  symlinkSync(realpathSync(process.execPath), join(bin, "bin", "node"));
  const vars = { PATH: `${join(bin, "bin")}:/usr/bin:/bin`, HOME: bin, ...env };
  return new Promise((resolvePromise) => {
    const child = spawn("/usr/bin/env", ["-i", ...Object.entries(vars).map(([key, value]) => `${key}=${value}`), "node", CLI, ...args], { cwd });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (code) => resolvePromise({ code: code ?? 1, output }));
  });
}

describe("audit and trust say plainly when they checked nothing", () => {
  it("turns a missing uv into one clear error line, not an unhandled spawn error", async () => {
    const repo = auditRepo([PUBLISHED_TS, PUBLISHED_PY_FIXED]);
    const result = await runWithNodeOnly(
      ["audit", "--out", join(repo, "out"), "--base-url", server.url],
      repo,
      { LOCKSTEP_TOKEN: server.token },
    );
    // A missing prerequisite is a setup problem: the #89 exit table says cannot judge, exit 2.
    expect(result.code).toBe(2);
    expect(result.output).not.toContain("Unhandled 'error' event");
    expect(result.output).toContain("uv is not on PATH");
    expect(result.output).toContain("astral-sh/setup-uv");
  }, 120_000);

  it("fails audit --require-live when the project declares no clients or scenarios", async () => {
    const repo = scratch("lockstep-ci-empty-");
    writeFileSync(join(repo, "openapi.yaml"), HARBOR_TEXT);
    writeFileSync(join(repo, "lockstep.yaml"), "api:\n  spec: ./openapi.yaml\ngenerate:\n  out: generated\n");
    const uv = dirname(process.env.PATH?.split(":").map((dir) => join(dir, "uv")).find((path) => {
      try {
        return realpathSync(path) !== "";
      } catch {
        return false;
      }
    }) ?? "/nonexistent/uv");
    const result = await runWithNodeOnly(
      ["audit", "--require-live", "--out", join(repo, "out"), "--base-url", server.url],
      repo,
      { LOCKSTEP_TOKEN: server.token, PATH: `${dirname(realpathSync(process.execPath))}:${uv}:/usr/bin:/bin` },
    );
    expect(result.code, result.output).toBe(1);
    expect(result.output).toMatch(/checked nothing/);
  }, 120_000);
});
