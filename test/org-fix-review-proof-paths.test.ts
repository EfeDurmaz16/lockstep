// Review nits N3, N4 and N5 (z-fix-close). N3: report.json is input, so a test file name or a fingerprint from it must
// not write outside the proof's work folder or the --out folder. N4: `fix --prove --prove-on host` prints the host
// warning once. N5: the proof log is in the report's digest, so two runs of one proof keep the same log. Host proofs here run only this repository's Harbor fixtures, from a loopback fixture registry.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runFix } from "../src/commands/fix.js";
import type { FixPlan } from "../src/org/fix/plan.js";
import { HOST_PROOF_WARNING, proofLog, proveTests } from "../src/org/fix/prove.js";
import { toJudgedJson } from "../src/org/report/model.js";
import type { ReadResult } from "../src/read/index.js";
import { contextOf, failingTestOf, FIX_FIXTURES, judgedOf, readFixture, startFixtureRegistry, surfaceOf, type FailingTestPlan, type FixtureRegistry } from "./fixtures/org-judged/fix/harness.js";
import { harborReport } from "./fixtures/org-judged/report/harbor.js";

const TS = "harbor/sdk-node";
const surfaces = [surfaceOf(TS, "javascript", { system: "npm", name: "@harbor-fixture/sdk", version: "1.0.0" })];

let scratch: string;
let fixture: FixtureRegistry;
let read: ReadResult;

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), "lockstep-fix-paths-"));
  fixture = await startFixtureRegistry(scratch, false);
  read = await readFixture(join(FIX_FIXTURES, "harbor-ts"));
}, 120_000);

afterAll(async () => {
  await fixture?.close();
  rmSync(scratch, { recursive: true, force: true });
});

function planted(): [string, FailingTestPlan] {
  return failingTestOf(contextOf(surfaces, { [TS]: read }), judgedOf(read, TS), "POST /v1/shipments", "verb-or-path-differs", "1.0.0");
}

describe("proof and plan paths from report.json", () => {
  it("writes the test under its base name in the work folder, never where a path in report.json points", async () => {
    const [fingerprint, plan] = planted();
    const name = `lockstep-escape-${process.pid}.test.mjs`;
    const base = dirname(fixture.runtime.workspace.scratch("probe"));
    const proved = await proveTests(new Map<string, FixPlan>([[fingerprint, { ...plan, file: `../../${name}` }]]), fixture.runtime, { where: "host", timeoutMs: 60_000, maxProofs: 1 });
    expect(existsSync(join(base, name))).toBe(false);
    expect((proved.get(fingerprint) as FailingTestPlan).proof).toMatchObject({ state: "failed-as-expected" });

    const dots = await proveTests(new Map<string, FixPlan>([[fingerprint, { ...plan, file: ".." }]]), fixture.runtime, { where: "host", timeoutMs: 60_000, maxProofs: 1 });
    expect((dots.get(fingerprint) as FailingTestPlan).proof).toMatchObject({ state: "not-run", error: expect.stringMatching(/not a plain file name/) });
  }, 120_000);

  it("refuses a report whose fingerprint is a path, before writing any plan folder", async () => {
    const report = harborReport();
    const index = report.findings.findIndex((row) => row.disposition === "shown" && row.fix);
    const findings = report.findings.map((row, at) => (at === index ? { ...row, finding: { ...row.finding, fingerprint: "../../escaped" } } : row));
    const dir = mkdtempSync(join(scratch, "fix-"));
    writeFileSync(join(dir, "report.json"), toJudgedJson({ ...report, findings }));
    let err = "";
    const code = await runFix([join(dir, "report.json"), "--out", join(dir, "out", "deep")], fixture.runtime, { out: () => undefined, err: (text) => (err += text) });
    expect(code).toBe(2);
    expect(err).toMatch(/"\.\.\/\.\.\/escaped" is not a fingerprint/);
    expect(existsSync(join(dir, "out", "escaped"))).toBe(false);
    expect(existsSync(join(dir, "out"))).toBe(false);
  });

  it("keeps the same proof log over two runs: no timing and no work folder name in it", async () => {
    const [fingerprint, plan] = planted();
    const run = async (): Promise<string> => ((await proveTests(new Map<string, FixPlan>([[fingerprint, plan]]), fixture.runtime, { where: "host", timeoutMs: 60_000, maxProofs: 1 })).get(fingerprint) as FailingTestPlan).proof.log ?? "";
    const [first, second] = [await run(), await run()];
    expect(first).toMatch(/duration_ms <time>/);
    expect(first).not.toMatch(/scratch\/proof-/);
    expect(second).toBe(first);
    const timings = (ms: string, s: string): string => proofLog([`# duration_ms ${ms}`, `  duration_ms: ${ms}`, `ok 1 - sends POST (${ms}ms)`, `Ran 1 test in ${s}s`, `--- FAIL: TestShipments (${s}s)`, `FAIL\tharbor\t${s}s`].join("\n"));
    expect(timings("51.114459", "0.012")).toBe(timings("7", "1.5"));
  }, 120_000);

  it("prints the host proof warning once", async () => {
    const [, plan] = planted();
    const report = harborReport();
    const index = report.findings.findIndex((row) => row.disposition === "shown" && row.fix?.kind === "failingTest");
    const findings = report.findings.map((row, at) => (at === index ? { ...row, fix: plan } : row));
    const dir = mkdtempSync(join(scratch, "fix-"));
    writeFileSync(join(dir, "report.json"), toJudgedJson({ ...report, findings }));
    let err = "";
    const code = await runFix([join(dir, "report.json"), "--prove", "--prove-on", "host", "--finding", report.findings[index]!.finding.fingerprint, "--out", join(dir, "out")], fixture.runtime, { out: () => undefined, err: (text) => (err += text) });
    expect(code).toBe(0);
    expect(err.split(HOST_PROOF_WARNING).length - 1).toBe(1);
  }, 120_000);
});
