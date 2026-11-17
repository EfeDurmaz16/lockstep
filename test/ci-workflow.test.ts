import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { loadAuditConfig, type AuditConfig } from "../src/audit.js";
import {
  ACTION_PINS,
  defaultLockstepActionPin,
  isLockstepActionPin,
  renderAuditWorkflowBlocked,
  renderRepositoryWorkflowExample,
  renderReleaseWorkflow,
} from "../src/ci-workflow.js";
import { auditWorkflowPlan, renderAuditProjectCi, renderAuditRegressionCi } from "../src/regression.js";
import { generateSurfaces } from "../src/generate.js";
import { parseOpenApi } from "../src/parse.js";

const HARBOR = resolve("examples/harbor/openapi.yaml");

type Step = { uses?: string; run?: string; env?: Record<string, string>; if?: string; shell?: string };
type Job = { permissions?: Record<string, string>; steps: Step[]; if?: string };
type Workflow = { on: Record<string, unknown>; permissions: Record<string, string>; jobs: Record<string, Job> };

function rendered(): Record<string, string> {
  const harbor = parseOpenApi(HARBOR, readFileSync(HARBOR, "utf8"));
  const kit = generateSurfaces(harbor, { specText: readFileSync(HARBOR, "utf8") }).files["ci/lockstep.yml"] ?? "";
  const releasing = renderReleaseWorkflow({
    publish: {
      version: "1.2.3",
      repository: "https://github.com/acme/sdk",
      npm: { name: "@acme/api", access: "public", bin: "acme" },
      pypi: { distribution: "acme-api", import: "acme_api" },
    },
    auth: true,
  });
  const audit: AuditConfig = { name: "Widgets", mode: "live", spec: HARBOR, tokenEnv: "WIDGETS_TOKEN", clients: [] };
  return {
    "kit ci/lockstep.yml": kit,
    "kit with registry jobs": releasing,
    "examples/github/lockstep.yml": renderRepositoryWorkflowExample(),
    "audit folder, not live": renderAuditProjectCi(loadAuditConfig(resolve("examples/harbor/lockstep.yaml"))),
    "audit folder, live, no regressionCi": renderAuditRegressionCi(audit),
    "audit folder, malformed regressionCi": renderAuditWorkflowBlocked("installCommand must perform a supported frozen install"),
  };
}

const ACTION_YML = readFileSync(resolve("action.yml"), "utf8");

describe("one workflow renderer", () => {
  const workflows = rendered();

  it("pins every action to a full commit SHA, in every rendered workflow and in action.yml", () => {
    for (const [label, text] of [...Object.entries(workflows), ["action.yml", ACTION_YML] as const]) {
      const uses = text.match(/^\s*(?:-\s+)?uses:\s+.*$/gm) ?? [];
      for (const line of uses) {
        expect(line, label).toMatch(/uses:\s+[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}\s+#\s+(?:v\d+\.\d+\.\d+|lockstep-action)$/);
      }
    }
    for (const pin of Object.values(ACTION_PINS)) expect(pin).toMatch(/@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
    expect(isLockstepActionPin(defaultLockstepActionPin())).toBe(true);
  });

  it("never expands an expression inside a run script", () => {
    // ${{ }} inside run is the script-injection shape; values reach scripts through env.
    for (const [label, text] of [...Object.entries(workflows), ["action.yml", ACTION_YML] as const]) {
      const doc = parse(text) as { jobs?: Record<string, Job>; runs?: { steps: Step[] } };
      const steps = [...Object.values(doc.jobs ?? {}).flatMap((job) => job.steps), ...(doc.runs?.steps ?? [])];
      for (const step of steps) expect(step.run ?? "", label).not.toContain("${{");
    }
  });

  it("grants contents: read by default and id-token only to the two publish jobs", () => {
    for (const [label, text] of Object.entries(workflows)) {
      const doc = parse(text) as Workflow;
      expect(doc.permissions, label).toEqual({ contents: "read" });
      for (const [id, job] of Object.entries(doc.jobs)) {
        expect(job.permissions, `${label} ${id}`).toBeDefined();
        const writes = Object.entries(job.permissions ?? {}).filter(([, value]) => value === "write").map(([key]) => key);
        expect(writes, `${label} ${id}`).toEqual(id === "npm-publish" || id === "pypi-publish" ? ["id-token"] : []);
      }
    }
  });

  it("reads secrets only in scheduled jobs, never on pull requests", () => {
    for (const [label, text] of Object.entries(workflows)) {
      const doc = parse(text) as Workflow;
      for (const [id, job] of Object.entries(doc.jobs)) {
        const usesSecrets = JSON.stringify(job.steps).includes("secrets.");
        if (!usesSecrets) continue;
        const scheduledOnly = job.if?.includes("github.event_name == 'schedule'") || !("pull_request" in doc.on);
        expect(scheduledOnly, `${label} ${id}`).toBe(true);
      }
    }
  });

  it("installs Lockstep before any step calls it", () => {
    for (const [label, text] of Object.entries(workflows)) {
      const doc = parse(text) as Workflow;
      for (const [id, job] of Object.entries(doc.jobs)) {
        const first = job.steps.findIndex((step) => /(^|\s)lockstep\s/.test(step.run ?? ""));
        if (first === -1) continue;
        const install = job.steps.findIndex((step) => /\/lockstep@[0-9a-f]{40}$/.test(step.uses ?? ""));
        expect(install, `${label} ${id}`).toBeGreaterThanOrEqual(0);
        expect(install, `${label} ${id}`).toBeLessThan(first);
      }
    }
  });

  it("runs verify and check on pull requests and trust nightly in the kit workflow", () => {
    const doc = parse(workflows["kit ci/lockstep.yml"]!) as Workflow & { jobs: Record<string, Job & { steps: Array<Step & { with?: Record<string, string> }> }> };
    expect(Object.keys(doc.on)).toEqual(["pull_request", "push", "schedule", "workflow_dispatch"]);
    expect(doc.jobs.verify?.steps[1]?.with).toEqual({ verify: "true", check: "true" });
    expect(doc.jobs.verify?.if).toBe("github.event_name != 'schedule'");
    // A manual dispatch runs verify and nightly, never the release build: the
    // build's release-authority step has no previous ref outside a push or PR.
    expect(doc.jobs.build).toMatchObject({ needs: "verify", if: "github.event_name == 'pull_request' || github.event_name == 'push'" });
    expect(doc.jobs.nightly?.steps.at(-1)?.run).toContain("lockstep trust");
  });

  it("fills the audit workflow from lockstep.yaml instead of a stub that exits 1", () => {
    const audit: AuditConfig = { name: "Widgets", mode: "live", spec: HARBOR, tokenEnv: "WIDGETS_TOKEN", clients: [] };
    const plan = auditWorkflowPlan(audit);
    expect(plan).toMatchObject({ install: { kind: "action" }, tokenEnv: "WIDGETS_TOKEN", tokenSecret: "LOCKSTEP_TOKEN", trust: true });
    const text = workflows["audit folder, live, no regressionCi"]!;
    expect(text).not.toContain("exit 1");
    expect(text).toContain('lockstep audit --config "$LOCKSTEP_CONFIG"');
    expect(text).toContain("WIDGETS_TOKEN: ${{ secrets.LOCKSTEP_TOKEN }}");
    // trust reads LOCKSTEP_TOKEN, so a custom tokenEnv also maps the secret there.
    expect(text).toMatch(/lockstep trust[\s\S]*/);
    const doc = parse(text) as Workflow;
    const trust = doc.jobs["live-http"]!.steps.find((step) => step.run?.includes("lockstep trust"));
    expect(trust?.env).toMatchObject({ LOCKSTEP_TOKEN: "${{ secrets.LOCKSTEP_TOKEN }}", WIDGETS_TOKEN: "${{ secrets.LOCKSTEP_TOKEN }}" });
  });

  it("refuses a published Python audit whose clients disagree on the runtime", () => {
    const audit = {
      name: "Widgets",
      mode: "live",
      spec: HARBOR,
      clients: [
        { id: "a", kind: "published", language: "py", pythonRuntime: "3.9" },
        { id: "b", kind: "published", language: "py", pythonRuntime: "3.12" },
      ],
    } as unknown as AuditConfig;
    expect(() => auditWorkflowPlan(audit)).toThrow(/different pythonRuntime values/);
  });
});
