// The self-test on Harbor: lies planted on real kit subjects (wirekit workers, real sockets, the
// stand-in), judged by the same judgeRun a check ends in. Toolchain test: needs a built dist, uv
// and go; a subject whose toolchain is missing is reported as skipped by the self-test itself.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { planCheck } from "../src/engine/plan.js";
import type { CheckOptions, CheckPlan } from "../src/engine/types.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/context.js";
import { LIES } from "../src/selftest/lies.js";
import { formatSelfTest, plantLies, runSelfTest, sampleCases, startHarness, type SelfTestHarness } from "../src/selftest/run.js";
import type { Lie, SelfTestReport } from "../src/selftest/types.js";

const HARBOR = resolve("examples/harbor/openapi.yaml");

const scratch = mkdtempSync(join(tmpdir(), "selftest-"));
let runtime: RuntimeContext;
let plan: CheckPlan;
let options: CheckOptions;
let report: SelfTestReport;

beforeAll(async () => {
  mkdirSync(join(scratch, "project"), { recursive: true });
  runtime = createRuntimeContext({ cwd: scratch, processEnv: process.env, cacheDir: join(scratch, "cache") });
  options = { spec: HARBOR, cwd: join(scratch, "project") };
  const made = await planCheck(options, runtime);
  if ("cannotJudge" in made) throw new Error(made.cannotJudge);
  plan = made;
  report = await runSelfTest(plan, options, runtime);
  if (process.env.SELFTEST_REPORT) console.log(formatSelfTest(report), JSON.stringify(report.byLie, null, 1));
}, 600_000);

afterAll(async () => {
  await runtime?.workspace.dispose();
  rmSync(scratch, { recursive: true, force: true });
});

describe("self-test on Harbor", () => {
  it("samples the list, get, create and update of the four resources", () => {
    expect(report.sample).toEqual(sampleCases(plan.contract, plan.seed).map((one) => one.operationKey));
    expect(report.sample).toContain("POST /v1/orders");
    expect(report.sample).toContain("GET /v1/customers/{id}");
    expect(report.sample.length).toBe(11);
  });

  it("plants lies on every subject that started, and every tally adds up", () => {
    const subjects = Object.entries(report.bySubject).filter(([, tally]) => tally.planted > 0);
    expect(subjects.length).toBeGreaterThanOrEqual(2);
    for (const [, tally] of subjects) expect(tally.missed.length).toBe(tally.planted - tally.killed);
    expect(report.planted).toBe(subjects.reduce((sum, [, tally]) => sum + tally.planted, 0));
    expect(report.killed).toBe(subjects.reduce((sum, [, tally]) => sum + tally.killed, 0));
    expect(Object.values(report.byClass).reduce((sum, tally) => sum + tally.planted, 0)).toBe(report.planted);
    expect(Object.values(report.byLie).reduce((sum, tally) => sum + tally.killed, 0)).toBe(report.killed);
  });

  it("kills at least 90 percent on every subject whose return value is known to mirror the answer", () => {
    for (const [subject, tally] of Object.entries(report.bySubject)) {
      if (subject === "mcp" || tally.planted === 0) continue;
      expect(tally.killed, `${subject}: missed ${tally.missed.join(", ")}`).toBeGreaterThanOrEqual(Math.ceil(0.9 * tally.planted));
    }
  });

  // What a green run misses today, by name. Both are judge behavior, not catalog choices; when the
  // judge changes, this test changes with it.
  //   request-wrong-id  the request judge does not compare a path value with the value the caller gave
  //   result-* on mcp   the MCP subject's return value is not known to mirror the answer (response
  //                     map "unknown"), so a decode finding on it is held at medium and never fails a run
  it("the missed lies are exactly the two known gaps", () => {
    const lieOf = (missed: string): string => missed.slice(0, missed.indexOf("@"));
    for (const [subject, tally] of Object.entries(report.bySubject)) {
      const lies = [...new Set(tally.missed.map(lieOf))].sort();
      if (tally.planted === 0) continue;
      if (subject === "mcp") expect(lies).toEqual(["request-wrong-id", "result-dropped-rows", "result-empty", "result-wrong-id"]);
      else expect(lies, subject).toEqual(["request-wrong-id"]);
    }
    expect(report.byLie["request-wrong-id"]!.killed).toBe(0);
  });

  it("no lie of the catalog changes nothing", () => {
    expect(report.noops).toEqual([]);
  });

  it("double sends and dropped amounts are killed wherever they are planted; a changed id in the returned value on every subject but mcp", () => {
    for (const name of ["double-send", "dropped-amount", "keyless-retry", "wrong-route", "dropped-body-field"] as const) {
      const tally = report.byClass[name];
      expect(tally.planted, name).toBeGreaterThan(0);
      expect(tally.killed, name).toBe(tally.planted);
    }
    const mcp = report.bySubject.mcp?.missed.filter((missed) => missed.startsWith("result-wrong-id@")).length ?? 0;
    const wrongId = report.byLie["result-wrong-id"]!;
    expect(wrongId.planted).toBeGreaterThan(0);
    expect(wrongId.killed).toBe(wrongId.planted - mcp);
    expect(wrongId.codes).toEqual(["LS-DEC-VALUE-CHANGED"]);
  });

  it("plants in at least ten classes, and names a class it could not plant", () => {
    const planted = Object.values(report.byClass).filter((tally) => tally.planted > 0).length;
    expect(planted).toBeGreaterThanOrEqual(10);
    expect(Object.keys(report.byClass).sort()).toEqual([...new Set(LIES.map((lie) => lie.class))].sort());
  });

  it("the text names every missed lie and says what the number does not prove", () => {
    const text = formatSelfTest(report);
    for (const tally of Object.values(report.bySubject)) for (const missed of tally.missed) expect(text).toContain(`missed: ${missed}`);
    expect(text).toMatch(/It does not prove a subject is correct/);
    expect(text).toMatch(/per subject/);
    expect(text).toMatch(/per class/);
  });
});

describe("self-test: the catalog is checked too", () => {
  let harness: SelfTestHarness;
  beforeAll(async () => {
    harness = await startHarness({ ...plan, subjectIds: ["ts"] }, runtime);
  }, 120_000);
  afterAll(async () => {
    await harness?.close();
  });

  const sample = () => sampleCases(plan.contract, plan.seed).filter((one) => one.operationKey === "POST /v1/orders");

  it("a lie that returns its input is reported as a no-op and is not counted as planted", async () => {
    const noop: Lie = { id: "does-nothing", class: "wrong-route", point: "request", describe: "changes nothing", applies: () => true, plant: { point: "request", rewrite: (sent) => [sent] } };
    const got = await plantLies(plan.contract, harness, sample(), [noop], runtime);
    expect(got.noops).toEqual(["does-nothing@POST /v1/orders (ts)"]);
    expect(got.planted).toBe(0);
    expect(got.skipped).toEqual([]);
    expect(got.bySubject.ts).toEqual({ planted: 0, killed: 0, missed: [] });
  });

  it("a lie the contract allows is planted, not killed, and named as missed", async () => {
    // A header no rule of the spec is about: the judges have nothing to say, and the report must say so.
    const harmless: Lie = {
      id: "extra-header", class: "wrong-encoding", point: "request", describe: "adds a header the spec does not mention", applies: () => true,
      plant: { point: "request", rewrite: (sent) => [{ request: { ...sent.request, headers: [...sent.request.headers, ["x-extra", "1"]] } }] },
    };
    const got = await plantLies(plan.contract, harness, sample(), [harmless], runtime);
    expect(got.noops).toEqual([]);
    expect(got.bySubject.ts).toEqual({ planted: 1, killed: 0, missed: ["extra-header@POST /v1/orders"] });
    expect(formatSelfTest(got)).toContain("missed: extra-header@POST /v1/orders");
  });

  it("a transform that finds nothing to change is listed as skipped, not as planted and not as a no-op", async () => {
    const nothing: Lie = { id: "finds-nothing", class: "empty-result", point: "result", describe: "never applies to the data", applies: () => true, plant: { point: "result", rewrite: () => undefined } };
    const got = await plantLies(plan.contract, harness, sample(), [nothing], runtime);
    expect(got.planted).toBe(0);
    expect(got.noops).toEqual([]);
    expect(got.skipped.some((line) => line.startsWith("finds-nothing@POST /v1/orders (ts)"))).toBe(true);
  });
});

describe("self-test with nothing to plant on", () => {
  it("a control-only plan plants nothing and says why", async () => {
    const got = await runSelfTest({ ...plan, subjectIds: [] }, options, runtime);
    expect(got.planted).toBe(0);
    expect(got.skipped[0]).toMatch(/no subject but the control ran/);
  });
});
