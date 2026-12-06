// PR 10 stage F: the fix plan of a judged finding, read off real Harbor fixtures (test/fixtures/org-judged/fix).
// The plan is pure: no network, no child process; the wire repro's check filter is run once on its own.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Finding } from "../src/findings/index.js";
import type { ReadResult } from "../src/read/index.js";
import { examplePath, expectationFor, planFix, planFixes, trainTargets, type FixPlan, type WireExpectation } from "../src/org/fix/plan.js";
import { fixPrompt } from "../src/org/fix/prompt.js";
import { wireReproFor } from "../src/org/fix/repro.js";
import { testFor } from "../src/org/fix/test.js";
import type { JudgedFinding } from "../src/org/judged/types.js";
import type { TrainManifest } from "../src/train/manifest.js";
import { contextOf, FIX_FIXTURES, findingOn, HARBOR_REFERENCE, HARBOR_SPEC, judgedOf, readFixture, surfaceOf } from "./fixtures/org-judged/fix/harness.js";

const TS = "harbor/sdk-node";
const PY = "harbor/sdk-python";
const FIXED = "harbor/sdk-fixed";

const surfaces = [
  surfaceOf(TS, "javascript", { system: "npm", name: "@harbor-fixture/sdk", version: "1.0.0" }),
  surfaceOf(PY, "python", { system: "pypi", name: "harbor-fixture-sdk", version: "1.0.0" }),
  surfaceOf(FIXED, "javascript", { system: "npm", name: "@harbor-fixture/fixed-host", version: "1.0.0" }),
];

let reads: Record<string, ReadResult>;
let findings: Record<string, JudgedFinding[]>;

beforeAll(async () => {
  reads = {
    [TS]: await readFixture(join(FIX_FIXTURES, "harbor-ts")),
    [PY]: await readFixture(join(FIX_FIXTURES, "harbor-py")),
    [FIXED]: await readFixture(join(FIX_FIXTURES, "harbor-fixed-host")),
  };
  findings = Object.fromEntries(Object.entries(reads).map(([id, read]) => [id, judgedOf(read, id)]));
}, 120_000);

function plan(surface: string, operationKey: string, kind: JudgedFinding["kind"]): { finding: JudgedFinding; plan: FixPlan } {
  const finding = findingOn(findings[surface]!, operationKey, kind);
  return { finding, plan: planFix(finding, contextOf(surfaces, reads)) };
}

/** The lines a unified diff starts with: a hunk header or a file header. */
const PATCH_LINE = /^@@|^[+-]{3} /m;

describe("planFix on the Harbor fixtures", () => {
  it("a verb drift on a TypeScript SDK becomes a call test of the method that sends it", () => {
    const { plan: made } = plan(TS, "POST /v1/shipments", "verb-or-path-differs");
    expect(made.kind).toBe("failingTest");
    if (made.kind !== "failingTest") return;
    expect(made.language).toBe("ts");
    expect(made.shape).toBe("call");
    expect(made.file).toMatch(/^lockstep_lsf_[0-9a-f]+_test\.mjs$/);
    expect(made.runsWith).toBe(`node --test ${made.file}`);
    expect(made.text).toContain('new Client({ "baseUrl": api.url, "apiKey": "test-token" })');
    expect(made.text).toContain("client.shipments.create(");
    expect(made.text).toContain('"method":"POST","path":"/v1/shipments"');
    expect(made.expectation).toMatchObject({ method: "POST", pathTemplate: "/v1/shipments", pathExample: "/v1/shipments", source: { source: "spec", file: HARBOR_SPEC } });
    expect(made.proof).toEqual({ state: "not-run", package: { system: "npm", name: "@harbor-fixture/sdk", version: "1.0.0" } });
  });

  it("an endpoint missing in a TypeScript SDK becomes a presence test over its region", () => {
    const { plan: made } = plan(TS, "GET /v1/orders/{id}/items", "endpoint-missing-in-sdk");
    expect(made.kind).toBe("failingTest");
    if (made.kind !== "failingTest") return;
    expect(made.shape).toBe("presence");
    expect(made.expectation.pathExample).toBe("/v1/orders/x1/items");
    expect(made.text).toContain('const REGION = ["orders.create","orders.list","orders.retrieve"]');
    expect(made.text).toContain("const EXPECTED_CALL = undefined;");
  });

  it("the same two findings on a Python SDK become a call test and a presence test", () => {
    const call = plan(PY, "POST /v1/shipments", "verb-or-path-differs").plan;
    expect(call).toMatchObject({ kind: "failingTest", language: "python", shape: "call", runsWith: expect.stringMatching(/^python -m unittest lockstep_lsf_[0-9a-f]+_test\.py$/) });
    if (call.kind !== "failingTest") return;
    expect(call.text).toContain("import harbor_sdk as sdk");
    expect(call.text).toContain('sdk.HarborClient(api_key="test-token", base_url=url)');
    const presence = plan(PY, "GET /v1/orders/{id}/items", "endpoint-missing-in-sdk").plan;
    expect(presence).toMatchObject({ kind: "failingTest", language: "python", shape: "presence" });
  });

  it("an SDK with no base URL option gets no test: testFor is undefined and the plan is a wire repro", () => {
    const read = reads[FIXED]!;
    expect(read.model.entry?.exportName).toBe("HarborClient");
    const finding = findingOn(findings[FIXED]!, "POST /v1/shipments", "verb-or-path-differs");
    const expectation = expectationFor(finding.finding, HARBOR_REFERENCE)!;
    expect(testFor({ language: "ts", shape: "presence", package: { system: "npm", name: "@harbor-fixture/fixed-host", version: "1.0.0" }, entry: read.model.entry!, expectation, region: { name: "shipments", callPaths: ["shipments.create"] }, fingerprint: finding.finding.fingerprint })).toBeUndefined();
    const made = planFix(finding, contextOf(surfaces, reads));
    expect(made.kind).toBe("wireRepro");
    if (made.kind !== "wireRepro") return;
    expect(made.curl).toBe(`curl -sS -X POST http://127.0.0.1:8788/v1/shipments -H "Authorization: Bearer $TOKEN"`);
    expect(made.check).toContain(`lockstep read npm:@harbor-fixture/fixed-host --spec ${HARBOR_SPEC} --claims --json | node -e `);
    expect(made.check).toMatch(/ verb-drift 'POST \/v1\/shipments'$/);
  });

  it("planFixes keys the shown findings by fingerprint and leaves hidden ones out", () => {
    const rows = findings[TS]!;
    const hidden = { ...rows[0]!, disposition: "hidden" as const };
    const plans = planFixes([...rows.slice(1), hidden], contextOf(surfaces, reads));
    expect([...plans.keys()].sort()).toEqual(rows.slice(1).map((row) => row.finding.fingerprint).sort());
  });

  it("a surface the release train generates is a regeneration, never a hand fix", () => {
    const manifest: TrainManifest = { schema: "lockstep.train/v1", spec: "/specs/harbor api.yaml", path: "/x/.lockstep/train.yml", targets: [{ id: "node", kind: "sdk", repo: TS, path: "", ownership: "generated", versionPolicy: "kit" }] } as TrainManifest;
    const finding = findingOn(findings[TS]!, "POST /v1/shipments", "verb-or-path-differs");
    const made = planFix(finding, { ...contextOf(surfaces, reads), generatedTarget: trainTargets(manifest) });
    expect(made).toMatchObject({ kind: "regeneratePr", target: "node", command: "lockstep sync '/specs/harbor api.yaml' --only node" });
  });

  it("a fact-derived kind is a none plan that names the input to regenerate from", () => {
    const finding = findingOn(findings[TS]!, "POST /v1/shipments", "verb-or-path-differs");
    const made = planFix({ ...finding, kind: "release-lag", basis: "fact" }, contextOf(surfaces, reads));
    expect(made.kind).toBe("none");
  });
});

describe("the wire repro and the prompt", () => {
  const kernel = { kind: "verb-drift", operationKey: "POST /v1/shipments", fingerprint: "lsf_x" } as Finding;
  const expectation: WireExpectation = { method: "POST", pathTemplate: "/v1/orders/{id}/items", pathExample: examplePath("/v1/orders/{id}/items"), query: ["limit"], bodyFields: ["sku"], source: { class: "declared", source: "spec", file: "spec dir/openapi.yaml" } };

  it("fills holes in order and quotes every word of the curl line and the check", () => {
    expect(examplePath("/v1/a/{x}/b/{y}")).toBe("/v1/a/x1/b/x2");
    const repro = wireReproFor(expectation, undefined, kernel, { source: "github:harbor/sdk" });
    expect(repro.curl).toBe(`curl -sS -X POST "$BASE_URL"'/v1/orders/x1/items?limit=x' -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{"sku":"x"}'`);
    expect(repro.check).toContain("lockstep read github:harbor/sdk --spec 'spec dir/openapi.yaml' --claims --json | node -e '");
  });

  it("the check exits 1 while the finding stands, 0 once it is gone, 2 on output it cannot read", () => {
    const repro = wireReproFor(expectation, "http://127.0.0.1:8788", kernel);
    const filter = repro.check.slice(repro.check.indexOf("| ") + 2);
    const run = (stdin: string): number | null => spawnSync("sh", ["-c", filter], { input: stdin, encoding: "utf8", env: { PATH: process.env.PATH ?? "" } }).status;
    expect(run(JSON.stringify({ findings: [{ kind: "verb-drift", operationKey: "POST /v1/shipments" }] }))).toBe(1);
    expect(run(JSON.stringify({ findings: [{ kind: "verb-drift", operationKey: "GET /v1/orders" }] }))).toBe(0);
    expect(run("not json")).toBe(2);
  });

  it("no generated text holds a patch: no hunk header, no file header", () => {
    const all = Object.entries(findings).flatMap(([surface, rows]) => rows.map((row) => planFix(row, contextOf(surfaces, reads))).map((made) => ({ surface, made })));
    expect(all.length).toBeGreaterThan(5);
    for (const { made } of all) {
      if (made.kind === "none" || made.kind === "regeneratePr") continue;
      expect(made.prompt).not.toMatch(PATCH_LINE);
      if (made.kind === "failingTest") expect(made.text).not.toMatch(PATCH_LINE);
      if (made.kind === "wireRepro") expect(`${made.curl}\n${made.check}`).not.toMatch(PATCH_LINE);
    }
    // A claim that itself starts like a hunk is indented, so it cannot start a line.
    const finding = findingOn(findings[TS]!, "POST /v1/shipments", "verb-or-path-differs");
    const tricky = { ...finding, finding: { ...finding.finding, claim: "@@ -1 +1 @@\n--- a/x\n+++ b/x" } };
    const made = planFix(tricky, contextOf(surfaces, reads));
    if (made.kind === "none" || made.kind === "regeneratePr") throw new Error("expected a plan with a prompt");
    expect(made.prompt).not.toMatch(PATCH_LINE);
    expect(fixPrompt(tricky, made)).toContain("What not to change");
  });
});
