import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { startHarborServer } from "../examples/harbor/server.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { writeGenerated } from "../src/write.js";
import { renderRepositoryWorkflowExample } from "../src/ci-workflow.js";
import { runClean, runWorkflowJob, type JobResult } from "./helpers/workflow-runner.js";

/**
 * These tests execute the rendered workflows, not their text. Each step runs
 * under `env -i` with only the system PATH plus what earlier steps appended to
 * $GITHUB_PATH, the way a hosted runner starts. The Lockstep action runs from
 * this checkout, which stands in for the pinned `EfeDurmaz16/lockstep@<sha>`.
 * The checkout must be built (dist/), as the action's install step would do.
 */

const ROOT = resolve(".");
const HARBOR = resolve("examples/harbor/openapi.yaml");
const HARBOR_TEXT = readFileSync(HARBOR, "utf8");
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function harborKit(): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-ci-kit-"));
  dirs.push(dir);
  writeGenerated(dir, generateSurfaces(parseOpenApi(HARBOR, HARBOR_TEXT), { specText: HARBOR_TEXT, sanitizeIds: true }).files);
  return dir;
}

function step(result: JobResult, name: string): JobResult["steps"][number] {
  const found = result.steps.find((entry) => entry.name === name);
  if (!found) throw new Error(`no step ${name}: ${result.steps.map((entry) => entry.name).join(", ")}`);
  return found;
}

function transcript(result: JobResult): string {
  return result.steps.map((entry) => `--- ${entry.name} [${entry.status}${entry.exitCode === undefined ? "" : ` ${entry.exitCode}`}]\n${entry.output}`).join("\n");
}

describe("rendered workflows on a clean runner", () => {
  it("has no lockstep on a clean PATH, so the tests below would see exit 127 (audit E1)", async () => {
    const kit = harborKit();
    const result = await runClean("lockstep verify", kit);
    expect(result.code).toBe(127);
    expect(result.output).toContain("command not found");
  });

  it("installs Lockstep, verifies, and checks a pristine generated kit (audit E1)", async () => {
    const kit = harborKit();
    const workflow = readFileSync(join(kit, "ci/lockstep.yml"), "utf8");
    const result = await runWorkflowJob({ workflow, job: "verify", workspace: kit, actionPath: ROOT });
    expect(result.ok, transcript(result)).toBe(true);
    expect(step(result, "Install Lockstep").output).toContain("Installed Lockstep");
    expect(step(result, "lockstep verify").status).toBe("success");
    expect(step(result, "lockstep check").status).toBe("success");
    expect(result.summary).toContain("### Lockstep verify: in sync");
    const report = result.uploads.find((upload) => upload.name === "lockstep-report");
    expect(report).toBeDefined();
    expect(JSON.parse(readFileSync(join(report!.path, "verify.json"), "utf8"))).toMatchObject({ ok: true });
    expect(readFileSync(join(report!.path, "check.txt"), "utf8").length).toBeGreaterThan(0);
  }, 180_000);

  it("fails the same job on a spec edit without regeneration, and still runs check (audit E3)", async () => {
    const kit = harborKit();
    const workflow = readFileSync(join(kit, "ci/lockstep.yml"), "utf8");
    writeFileSync(
      join(kit, "openapi.yaml"),
      HARBOR_TEXT.replace("      required: [email, name]\n", "      required: [email, name, tax_id]\n")
        .replace("        phone: { type: string, nullable: true }\n    Order:", "        phone: { type: string, nullable: true }\n        tax_id: { type: string }\n    Order:"),
    );
    const result = await runWorkflowJob({ workflow, job: "verify", workspace: kit, actionPath: ROOT });
    expect(result.ok).toBe(false);
    const verify = step(result, "lockstep verify");
    expect(verify.exitCode).toBe(1);
    // sdk.ts re-exports the module tree (D4); the customer model and resource files change with the spec.
    expect(verify.output).toMatch(/sdk\/models\/customers\.ts\s+stale\s+spec changed since generation/);
    expect(verify.output).toContain("::error title=lockstep verify::");
    expect(step(result, "lockstep check").status).not.toBe("skipped");
    // The integrated Harbor kit has more files than main's 42; the count is not the point here.
    expect(result.summary).toMatch(/### Lockstep verify: \d+ of \d+ files drifted/);
    // sdk.py re-exports the package (D4) and does not change with the spec; the package's type module does.
    expect(result.summary).toMatch(/\| `src\/harbor\/types\/[a-z_]+\.py` \| stale \|/);
  }, 180_000);

  it("fails the job on a verify or check input that is not exactly true or false, instead of skipping the gate", async () => {
    const kit = harborKit();
    const workflow = readFileSync(join(kit, "ci/lockstep.yml"), "utf8");
    for (const [from, to] of [['verify: "true"', 'verify: "yes"'], ['check: "true"', 'check: "True"']] as const) {
      const edited = workflow.replace(from, to);
      expect(edited).not.toBe(workflow);
      const result = await runWorkflowJob({ workflow: edited, job: "verify", workspace: kit, actionPath: ROOT });
      expect(result.ok, transcript(result)).toBe(false);
      expect(step(result, "Install Lockstep").output).toContain("must be exactly true or false");
    }
  }, 120_000);

  it("refuses the nightly job without the token secret when the API declares auth", async () => {
    const kit = harborKit();
    const workflow = readFileSync(join(kit, "ci/lockstep.yml"), "utf8");
    const result = await runWorkflowJob({ workflow, job: "nightly", workspace: kit, actionPath: ROOT, event: "schedule" });
    expect(result.ok).toBe(false);
    const require = step(result, "Require the API secrets");
    // A kit's nightly job names the kit's own credential variable (cold-start/CS-06).
    expect(require.output).toContain("set GitHub secret HARBOR_API_KEY");
    expect(step(result, "Compare the spec with the live API (GET only)").status).toBe("skipped");
  }, 60_000);

  it("runs nightly trust against a live API with the secret token", async () => {
    const kit = harborKit();
    const workflow = readFileSync(join(kit, "ci/lockstep.yml"), "utf8");
    const server = await startHarborServer(0);
    try {
      const result = await runWorkflowJob({
        workflow,
        job: "nightly",
        workspace: kit,
        actionPath: ROOT,
        event: "schedule",
        secrets: { HARBOR_API_KEY: server.token, HARBOR_BASE_URL: server.url },
      });
      expect(result.ok, transcript(result)).toBe(true);
      const trust = step(result, "Compare the spec with the live API (GET only)");
      expect(trust.output).toContain("LOCKSTEP TRUST");
      expect(trust.output).toContain(`base ${server.url}`);
      expect(trust.output).not.toContain(server.token);
    } finally {
      await server.close();
    }
  }, 120_000);

  it("gates a kit committed under generate.out in an API repository (examples/github)", async () => {
    const repo = mkdtempSync(join(tmpdir(), "lockstep-ci-repo-"));
    dirs.push(repo);
    writeFileSync(join(repo, "openapi.yaml"), HARBOR_TEXT);
    writeFileSync(join(repo, "lockstep.yaml"), "api:\n  spec: ./openapi.yaml\ngenerate:\n  out: generated\n");
    const generate = await runClean(`${JSON.stringify(process.execPath)} ${JSON.stringify(join(ROOT, "dist/src/cli.js"))} generate`, repo);
    expect(generate.code, generate.output).toBe(0);
    const workflow = renderRepositoryWorkflowExample().replace('check: "true"', 'check: "false"');
    const clean = await runWorkflowJob({ workflow, job: "verify", workspace: repo, actionPath: ROOT });
    expect(clean.ok, transcript(clean)).toBe(true);
    expect(step(clean, "lockstep verify").output).toContain("verify: kit generated matches openapi.yaml");

    writeFileSync(join(repo, "openapi.yaml"), HARBOR_TEXT.replace("title: Harbor", "title: Harbor Two"));
    const stale = await runWorkflowJob({ workflow, job: "verify", workspace: repo, actionPath: ROOT });
    expect(stale.ok).toBe(false);
    expect(step(stale, "lockstep verify").output).toContain("kit generated is out of sync with openapi.yaml");
  }, 120_000);
});
