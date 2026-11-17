import { describe, expect, it } from "vitest";
import { type TargetState, combine, renderCheckOutput, runConclusionToCheck } from "../src/status.js";

type RunState = Extract<TargetState, { state: "run" }>;

const run = (repo: string, status: string, conclusion: string | null): RunState => ({
  repo,
  workflow: "lockstep.yml",
  state: "run",
  runId: 1,
  status,
  conclusion,
  htmlUrl: `https://github.com/${repo}/actions/runs/1`,
});

describe("combined status", () => {
  it("is success only when every run succeeded", () => {
    expect(combine([run("acme/a", "completed", "success"), run("acme/b", "completed", "success")])).toEqual({ status: "completed", conclusion: "success", done: 2, total: 2 });
  });

  it("fails when any run failed", () => {
    expect(combine([run("acme/a", "completed", "success"), run("acme/b", "completed", "failure")])).toMatchObject({ status: "completed", conclusion: "failure" });
  });

  it("stays in progress while a run is still going, even after another failed", () => {
    expect(combine([run("acme/a", "completed", "failure"), run("acme/b", "in_progress", null)])).toEqual({ status: "in_progress", done: 1, total: 2 });
  });

  it("fails on a target that could not be dispatched", () => {
    expect(combine([run("acme/a", "completed", "success"), { repo: "acme/b", workflow: "x.yml", state: "error", message: "404" }])).toMatchObject({ conclusion: "failure" });
  });

  // GitHub branch protection passes success, skipped, and neutral, so a run
  // the App could not observe must end on a conclusion that blocks a
  // required check, and must outrank a cancelled run.
  it("will not let a run it could not observe pass a required check", () => {
    const untracked = { repo: "acme/b", workflow: "x.yml", state: "untracked" as const, htmlUrl: null };
    expect(combine([run("acme/a", "completed", "success"), untracked])).toMatchObject({ status: "completed", conclusion: "action_required" });
    expect(combine([run("acme/a", "completed", "cancelled"), untracked])).toMatchObject({ conclusion: "action_required" });
  });

  it("ranks failure over timed out over cancelled", () => {
    expect(combine([run("acme/a", "completed", "cancelled"), run("acme/b", "completed", "timed_out")])).toMatchObject({ conclusion: "timed_out" });
    expect(combine([run("acme/a", "completed", "timed_out"), run("acme/b", "completed", "startup_failure")])).toMatchObject({ conclusion: "failure" });
  });

  it("fails closed on a conclusion GitHub might add later", () => {
    expect(runConclusionToCheck("brand_new_value")).toBe("failure");
    expect(runConclusionToCheck(null)).toBe("failure");
    expect(runConclusionToCheck("skipped")).toBe("neutral");
  });
});

describe("check output", () => {
  it("lists each target with a link, escapes table cells, and drops non-https links", () => {
    const targets: TargetState[] = [
      run("acme/sdk-typescript", "completed", "success"),
      { repo: "acme/docs", workflow: "docs.yml", state: "error", message: "422 Unexpected inputs | provided" },
      { ...run("acme/sdk-python", "queued", null), htmlUrl: "javascript:alert(1)" },
    ];
    const output = renderCheckOutput("spec_push", targets, combine(targets));
    expect(output.title).toBe("2 of 3 Lockstep workflows finished");
    expect(output.summary).toContain("| acme/sdk-typescript | lockstep.yml | success | [run](https://github.com/acme/sdk-typescript/actions/runs/1) |");
    expect(output.summary).toContain("could not dispatch: 422 Unexpected inputs \\| provided");
    expect(output.summary).not.toContain("javascript:");
  });
});
