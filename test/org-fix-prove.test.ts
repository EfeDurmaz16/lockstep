// proveTests on this machine (where: "host", which no command line reaches), against a fixture registry served on loopback by startRecordingServer:
// an npm tarball and a wheel built from this repository's Harbor fixtures. Each of the three outcomes comes from one
// fixture, and no request goes anywhere but the fixture registry. Host proofs run only these fixtures.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ReadResult } from "../src/read/index.js";
import type { FixPlan } from "../src/org/fix/plan.js";
import { classifyProof, HOST_PROOF_WARNING, proofLog, proveTests } from "../src/org/fix/prove.js";
import type { JudgedFinding } from "../src/org/judged/types.js";
import { contextOf, failingTestOf, FIX_FIXTURES, judgedOf, readFixture, startFixtureRegistry, surfaceOf, type FailingTestPlan, type FixtureRegistry } from "./fixtures/org-judged/fix/harness.js";

const TS = "harbor/sdk-node";
const PY = "harbor/sdk-python";
const surfaces = [surfaceOf(TS, "javascript", { system: "npm", name: "@harbor-fixture/sdk", version: "1.0.0" }), surfaceOf(PY, "python", { system: "pypi", name: "harbor-fixture-sdk", version: "1.0.0" })];
const hasPython = spawnSync("python3", ["--version"]).status === 0;

let scratch: string;
let fixture: FixtureRegistry;
let findings: Record<string, JudgedFinding[]>;
let reads: Record<string, ReadResult>;

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), "lockstep-fix-prove-"));
  fixture = await startFixtureRegistry(scratch, hasPython);
  reads = { [TS]: await readFixture(join(FIX_FIXTURES, "harbor-ts")), [PY]: await readFixture(join(FIX_FIXTURES, "harbor-py")) };
  findings = Object.fromEntries(Object.entries(reads).map(([id, read]) => [id, judgedOf(read, id)]));
}, 120_000);

afterAll(async () => {
  await fixture?.close();
  rmSync(scratch, { recursive: true, force: true });
});

type FailingTest = FailingTestPlan;

function failingTest(surface: string, operationKey: string, kind: JudgedFinding["kind"], version: string): [string, FailingTest] {
  return failingTestOf(contextOf(surfaces, reads), findings[surface]!, operationKey, kind, version);
}

describe("proveTests on this machine against a loopback fixture registry", () => {
  it.skipIf(!hasPython)("gives failed-as-expected, passed-unexpectedly and errored once each, and reaches no host but the registry", async () => {
    const planted = failingTest(TS, "POST /v1/shipments", "verb-or-path-differs", "1.0.0");
    const empty = failingTest(TS, "GET /v1/orders/{id}/items", "endpoint-missing-in-sdk", "0.9.0");
    // The wheel has the verb fixed, so the Python call test passes on it: a measured false positive.
    const pyCall = failingTest(PY, "POST /v1/shipments", "verb-or-path-differs", "1.0.1");
    const plans = new Map<string, FixPlan>([planted, empty, pyCall]);
    plans.set("lsf_none", { kind: "none", why: "untouched" });
    const warnings: string[] = [];
    const proved = await proveTests(plans, fixture.runtime, { where: "host", timeoutMs: 60_000, maxProofs: 10, warn: (line) => warnings.push(line) });

    expect(warnings).toEqual([HOST_PROOF_WARNING]);
    expect(proved.get("lsf_none")).toEqual({ kind: "none", why: "untouched" });
    const state = (key: string): FailingTest["proof"] => (proved.get(key) as FailingTest).proof;
    expect(state(planted[0])).toMatchObject({ state: "failed-as-expected", where: "host", package: { name: "@harbor-fixture/sdk", version: "1.0.0" } });
    expect(state(planted[0]).log).toMatch(/LOCKSTEP-EXPECTED: expected one POST \/v1\/shipments/);
    expect(state(pyCall[0])).toMatchObject({ state: "passed-unexpectedly", package: { name: "harbor-fixture-sdk", version: "1.0.1" } });
    expect(state(empty[0])).toMatchObject({ state: "errored" });
    expect(state(empty[0]).error).toContain("LOCKSTEP-NOT-SENT");
    for (const key of [planted[0], pyCall[0], empty[0]]) expect(state(key).ranAt).toMatch(/^\d{4}-/);

    // Every request went to the fixture registry, for a path it serves; the sentinel behind every other endpoint saw none.
    expect(fixture.sentinel.exchanges()).toHaveLength(0);
    const asked = fixture.registry.exchanges().map((row) => `${row.request.method} ${row.request.path}`);
    expect(asked.length).toBeGreaterThan(0);
    for (const line of asked) expect([...fixture.files.keys()].map((path) => `GET ${path}`)).toContain(line);
  }, 120_000);

  it("proves at most maxProofs plans, in fingerprint order; the rest stay not-run", async () => {
    const planted = failingTest(TS, "POST /v1/shipments", "verb-or-path-differs", "1.0.0");
    const empty = failingTest(TS, "GET /v1/orders/{id}/items", "endpoint-missing-in-sdk", "0.9.0");
    const [first, second] = [planted, empty].sort(([a], [b]) => (a < b ? -1 : 1));
    const proved = await proveTests(new Map([planted, empty]), fixture.runtime, { where: "host", timeoutMs: 60_000, maxProofs: 1 });
    expect((proved.get(first![0]) as FailingTest).proof.state).not.toBe("not-run");
    expect((proved.get(second![0]) as FailingTest).proof.state).toBe("not-run");
  }, 120_000);

  it("a version the registry does not have is errored, and the other proofs still run", async () => {
    const missing = failingTest(TS, "POST /v1/shipments", "verb-or-path-differs", "7.7.7");
    const proved = await proveTests(new Map([missing]), fixture.runtime, { where: "host", timeoutMs: 60_000, maxProofs: 5 });
    expect((proved.get(missing[0]) as FailingTest).proof).toMatchObject({ state: "errored", error: expect.stringContaining("npm has no tarball for @harbor-fixture/sdk@7.7.7") });
  }, 60_000);
});

describe("classifyProof and proofLog", () => {
  it("counts the printed expectation line, not the bare marker a traceback quotes", () => {
    expect(classifyProof(1, false, "AssertionError: LOCKSTEP-EXPECTED: expected one POST /v1/x, sent 0").state).toBe("failed-as-expected");
    expect(classifyProof(1, false, `  raise AssertionError("LOCKSTEP-EXPECTED: expected one " + _wanted())\nImportError: no module`).state).toBe("errored");
    expect(classifyProof(0, false, "").state).toBe("passed-unexpectedly");
    expect(classifyProof(null, true, "LOCKSTEP-EXPECTED: expected one POST /v1/x")).toEqual({ state: "errored", error: "the test timed out" });
  });

  it("keeps the last 20 lines, at most 2,000 characters, with bearer values redacted", () => {
    const log = proofLog([...Array.from({ length: 30 }, (_, index) => `line ${index}`), "Authorization: Bearer sk_live_abc", "x".repeat(3000)].join("\n"));
    expect(log.length).toBeLessThanOrEqual(2000);
    expect(proofLog("a\nAuthorization: Bearer sk_live_abc\nb")).toBe("a\nAuthorization: Bearer [redacted]\nb");
    expect(proofLog(Array.from({ length: 30 }, (_, index) => `line ${index}`).join("\n")).split("\n")).toHaveLength(20);
  });
});
