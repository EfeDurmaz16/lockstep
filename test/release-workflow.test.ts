import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

interface Step { run?: string; uses?: string; if?: string; with?: Record<string, unknown> }
interface Job { if?: string; needs?: string; permissions?: Record<string, string>; steps: Step[]; environment?: string }
interface Workflow {
  on: Record<string, { inputs?: Record<string, { default?: unknown; type?: string }> }>;
  permissions: Record<string, string>;
  jobs: Record<string, Job>;
}

const TEXT = readFileSync(resolve(".github/workflows/release.yml"), "utf8");
const WORKFLOW = parse(TEXT) as Workflow;

describe("release workflow", () => {
  it("starts only by hand and defaults to a dry run", () => {
    expect(Object.keys(WORKFLOW.on)).toEqual(["workflow_dispatch"]);
    expect(WORKFLOW.on.workflow_dispatch?.inputs?.publish).toMatchObject({ type: "boolean", default: false });
  });

  it("publishes only when the manual input and the repository switch are both on", () => {
    const publish = WORKFLOW.jobs.publish!;
    expect(publish.needs).toBe("prove");
    expect(publish.if).toContain("inputs.publish");
    expect(publish.if).toContain("vars.NPM_TRUSTED_PUBLISHING == 'enabled'");
    expect(publish.if).toContain("&&");
  });

  it("grants the OIDC token to the publish job alone and reads no npm token", () => {
    expect(WORKFLOW.permissions).toEqual({ contents: "read" });
    expect(WORKFLOW.jobs.prove!.permissions).toBeUndefined();
    expect(WORKFLOW.jobs.publish!.permissions).toEqual({ contents: "read", "id-token": "write" });
    expect(TEXT).not.toMatch(/secrets\.|NODE_AUTH_TOKEN|NPM_TOKEN/);
  });

  it("proves on the documented Node 22 and publishes the bytes it proved", () => {
    const prove = WORKFLOW.jobs.prove!;
    expect(prove.steps.find((step) => step.uses?.startsWith("actions/setup-node"))?.with?.["node-version"]).toBe("22");
    expect(prove.steps.some((step) => step.run?.startsWith("pnpm release:dry-run --out"))).toBe(true);
    const publishRuns = WORKFLOW.jobs.publish!.steps.map((step) => step.run ?? "").join("\n");
    expect(publishRuns).toContain("sha256sum --check");
    expect(publishRuns.indexOf("sha256sum --check")).toBeLessThan(publishRuns.indexOf("npm stage publish"));
    expect(publishRuns).not.toMatch(/npm (stage )?publish(?![^\n]*--ignore-scripts)/);
  });

  it("hands npm the proved tarball itself in every publish mode, never a repack", () => {
    const publishRuns = WORKFLOW.jobs.publish!.steps.map((step) => step.run ?? "").join("\n");
    const publishLines = publishRuns.split("\n").filter((line) => /\bnpm (stage )?publish\b/.test(line));
    expect(publishLines.length).toBe(2);
    for (const line of publishLines) expect(line).toContain('"$RUNNER_TEMP/release/$TARBALL"');
    expect(publishRuns).not.toMatch(/\btar\s+-?[a-z]*x/);
  });

  it("publishes only from main", () => {
    expect(WORKFLOW.jobs.publish!.if).toContain("github.ref == 'refs/heads/main'");
  });

  it("pins every action to a commit sha", () => {
    const uses = Object.values(WORKFLOW.jobs).flatMap((job) => job.steps.map((step) => step.uses).filter((value): value is string => Boolean(value)));
    expect(uses.length).toBeGreaterThan(0);
    for (const value of uses) expect(value).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
  });

  it("never interpolates dispatch input into a shell script", () => {
    for (const job of Object.values(WORKFLOW.jobs)) {
      for (const step of job.steps) expect(step.run ?? "").not.toContain("${{");
    }
  });
});
