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

  it("kills at least 90 percent on every subject, the MCP server included", () => {
    for (const [subject, tally] of Object.entries(report.bySubject)) {
      if (tally.planted === 0) continue;
      expect(tally.killed, `${subject}: missed ${tally.missed.join(", ")}`).toBeGreaterThanOrEqual(Math.ceil(0.9 * tally.planted));
    }
  });

  // Until the judge compared a path value with the call's input (LS-REQ-PATH-VALUE) and the kit's
  // MCP surface was read as returning the body it received, two kinds of lie were missed here:
  // request-wrong-id on every subject and every result lie on mcp. Both are pinned as caught now.
  it("no planted lie is missed on Harbor, and a request to another id is caught by LS-REQ-PATH-VALUE on every subject", () => {
    for (const [subject, tally] of Object.entries(report.bySubject)) expect(tally.missed, subject).toEqual([]);
    const wrongId = report.byLie["request-wrong-id"]!;
    expect(wrongId.planted).toBeGreaterThan(0);
    expect(wrongId.killed).toBe(wrongId.planted);
    expect(wrongId.codes).toContain("LS-REQ-PATH-VALUE");
  });

  it("no lie of the catalog changes nothing", () => {
    expect(report.noops).toEqual([]);
  });

  it("the payment classes (wrong id, double send, dropped amount) are killed wherever they are planted", () => {
    for (const name of ["wrong-id", "double-send", "dropped-amount", "keyless-retry", "wrong-route", "dropped-body-field"] as const) {
      const tally = report.byClass[name];
      expect(tally.planted, name).toBeGreaterThan(0);
      expect(tally.killed, name).toBe(tally.planted);
    }
    const wrongId = report.byLie["result-wrong-id"]!;
    expect(wrongId.planted).toBeGreaterThan(0);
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

  // Review of 2026-11-26: the kill rate did not depend on the subject. An SDK that sent no request
  // got "49 of 49 (100%)", and a subject that never received a lying answer was still counted as
  // having caught it through the control's own finding.
  // Two ways of sending nothing: the SDK throws (a finding of its own, so the call already fails
  // clean), and the host fails to make the call (no finding at all, only an unproven call).
  it.each([true, false])("a subject that sends no request gets no lie planted and is reported as not measured (SDK error: %s)", async (isSdkError) => {
    const real = harness.subjects[0]!;
    const silent = Object.assign(Object.create(real) as typeof real, {
      invoke: async () => ({ kind: "ran" as const, outcome: { kind: "error" as const, error: { className: "TypeError", isSdkError, message: "nothing was sent" } }, records: [], ms: 0 }),
    });
    const got = await plantLies(plan.contract, { ...harness, subjects: [silent] }, sampleCases(plan.contract, plan.seed), LIES, runtime);
    expect(got.planted).toBe(0);
    expect(got.killed).toBe(0);
    expect(got.unproven).toEqual(["ts"]);
    expect(formatSelfTest(got)).toContain("ts: NOT MEASURED");
    expect(formatSelfTest(got)).not.toMatch(/ts\s+\d+ of \d+ \(100%\)/);
  });

  it("a lie in the answer counts as caught only when the subject itself received the lying answer", async () => {
    const real = harness.subjects[0]!;
    const clean = new Map(sampleCases(plan.contract, plan.seed).map((one) => [one.operationKey, one.respond]));
    // This subject is always answered with the true script: no lie of the answer ever reaches it.
    const sheltered = Object.assign(Object.create(real) as typeof real, {
      invoke: (call: Parameters<typeof real.invoke>[0]) => real.invoke({ ...call, script: clean.get(call.operationKey) ?? call.script }),
    });
    const answerLies = LIES.filter((lie) => lie.point === "response");
    const got = await plantLies(plan.contract, { ...harness, subjects: [sheltered] }, sample(), answerLies, runtime);
    expect(got.planted).toBeGreaterThan(0);
    expect(got.killed).toBe(0);
    // The same lies, delivered: all caught.
    const delivered = await plantLies(plan.contract, harness, sample(), answerLies, runtime);
    expect(delivered.planted).toBe(got.planted);
    expect(delivered.killed).toBe(delivered.planted);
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
