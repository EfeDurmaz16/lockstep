// judgeInventory on the three-source Harbor fleet (design PR 10 section 4.1), with only the reader and facts probes.
import { describe, expect, it } from "vitest";
import { canonicalJson } from "../src/corpus-registry.js";
import { PROBES } from "../src/org/judged/probes.js";
import { judgeInventory } from "../src/org/judged/run.js";
import type { JudgedCore } from "../src/org/judged/types.js";
import { emptyTable, harborFleet, judgedOptions, NO_FACTS_REPORT, testRuntime } from "./fixtures/org-judged/core/harbor.js";

const probes = PROBES.filter((probe) => ["sdk-sends-reference", "generator-input-current", "surface-pins-current-sdk", "release-state"].includes(probe.id));

async function run(options = judgedOptions(), labels: Parameters<typeof harborFleet>[0] = undefined): Promise<JudgedCore> {
  const { inventory, sources } = harborFleet(labels);
  return judgeInventory({ inventory, facts: { facts: [], notCompared: [] }, factsReport: NO_FACTS_REPORT, options, sources }, testRuntime(), { probes });
}

/** The core as stored, without the two durations a run measures. */
function stored(core: JudgedCore): string {
  const { reads: _reads, limits, probes: ran, references, ...rest } = core;
  void _reads;
  return canonicalJson({ ...rest, limits: { ...limits, wallMs: 0 }, probes: ran.map((row) => ({ ...row, ms: 0 })), references: references.map(({ model, ...ref }) => ({ ...ref, model: model.kind, deprecated: [...ref.deprecated].sort(), markers: [...(ref.markers ?? new Map()).entries()], lines: [...(ref.lines ?? new Map()).entries()] })) });
}

describe("judgeInventory on the Harbor fleet", () => {
  it("shows the planted PUT-for-PATCH with evidence on both sides that carries the route", async () => {
    const core = await run();
    const put = core.findings.find((row) => row.finding.operationKey === "PUT /v1/customers/{id}");
    expect(put?.disposition).toBe("shown");
    expect(put?.surface).toBe("local/node");
    const sides = new Map(put!.finding.evidence.filter((item) => item.file && item.line && item.line > 0).map((item) => [item.source, item]));
    expect(sides.get("sdk:node")).toMatchObject({ file: "index.js", line: 18 });
    expect(sides.get("spec")?.line).toBeGreaterThan(0);
    expect(put!.precision).toMatchObject({ evidenceClass: "static-resolved", n: 300 });
  });

  it("adds the live probe's 404 for the route as executed-wire evidence, and keeps the fingerprint", async () => {
    const without = (await run()).findings.find((row) => row.finding.operationKey === "PUT /v1/customers/{id}")!;
    expect(without.kind).toBe("sdk-calls-undocumented");
    const exchange = { requestHeaders: {}, responseHeaders: {}, bodyExcerpt: "" };
    const probe = { baseUrl: "https://api.harbor.test", baseUrlFrom: "test", sent: 1, skipped: 0, observations: [{ operationKey: "PUT /v1/customers/{id}", url: "https://api.harbor.test/v1/customers/cus_1", status: 404, calledBy: ["local/node"], outcome: "not-found" as const, exchange }] };
    const put = (await run(judgedOptions({ probe }))).findings.find((row) => row.finding.operationKey === "PUT /v1/customers/{id}")!;
    expect(put.finding.fingerprint).toBe(without.finding.fingerprint);
    expect(put.finding.evidence.filter((item) => item.class === "executed-wire")).toEqual([{ class: "executed-wire", source: "api", file: "https://api.harbor.test/v1/customers/cus_1", excerpt: "HTTP 404 for PUT /v1/customers/{id}" }]);
    expect(without.finding.evidence.some((item) => item.class === "executed-wire")).toBe(false);
  });

  it("gives the opaque SDK one not-judged row on the reader side and no finding", async () => {
    const core = await run();
    const rows = core.notJudged.filter((row) => row.surface === "local/opaque");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ code: "call-style-unread", side: "reader", probe: "sdk-sends-reference" });
    expect(core.findings.filter((row) => row.surface === "local/opaque")).toHaveLength(0);
    expect(core.matrix.columns.find((column) => column.surface === "local/opaque")).toMatchObject({ viewId: "sdk:opaque", judged: false });
  });

  it("names both clients that still call the operation the docs deprecate", async () => {
    const core = await run();
    const rows = core.findings.filter((row) => row.kind === "deprecated-still-shipped" && row.finding.operationKey === "GET /v1/orders/{id}");
    expect(rows.map((row) => row.surface).sort()).toEqual(["local/node", "local/python"]);
    for (const row of rows) {
      expect(row.disposition).toBe("shown");
      expect(row.finding.tool).toBe("org");
      expect(row.finding.evidence.some((item) => item.source === "docs" && item.line === 13)).toBe(true);
    }
    expect(core.references[0]?.deprecated.has("GET /v1/orders/{id}")).toBe(true);
  });

  it("turns spec markers and shared absences into fact rows, never drift", async () => {
    const core = await run();
    const reasons = (key: string): Array<string | undefined> => core.findings.filter((row) => row.finding.operationKey === key && row.kind === "endpoint-missing-in-sdk").map((row) => row.omission?.reason);
    expect(reasons("GET /v1/metrics")).toEqual(["marked-internal", "marked-internal"]);
    expect(reasons("POST /v1/webhooks")).toEqual(["marked-beta-or-preview", "marked-beta-or-preview"]);
    expect(reasons("GET /v1/orders/{id}/receipt")).toEqual(["deprecated-in-reference", "deprecated-in-reference"]);
    // The opaque SDK of the family was read and not judged, so "no SDK sends it" cannot be said (review T2).
    expect(reasons("GET /v1/orders/{id}/items")).toEqual([undefined, undefined]);
    const pair = await run(judgedOptions(), ["node", "python"]);
    expect(pair.findings.filter((row) => row.finding.operationKey === "GET /v1/orders/{id}/items" && row.kind === "endpoint-missing-in-sdk").map((row) => [row.omission?.reason, row.disposition])).toEqual([
      ["absent-in-all-siblings", "fact"],
      ["absent-in-all-siblings", "fact"],
    ]);
    const shipments = core.findings.find((row) => row.finding.operationKey === "POST /v1/shipments" && row.kind === "endpoint-missing-in-sdk");
    expect(shipments).toMatchObject({ surface: "local/node", disposition: "shown" });
  });

  it("builds the matrix with the docs, spec and SDK columns", async () => {
    const core = await run();
    expect(core.matrix.columns.map((column) => column.viewId)).toEqual(["docs", "sdk:node", "sdk:opaque", "sdk:python", "spec"]);
    const retrieve = core.matrix.rows.find((row) => row.key === "GET /v1/orders/{id}");
    expect(retrieve).toMatchObject({ inReference: true, deprecated: true, presentIn: ["docs", "local/node", "local/python", "spec"] });
    expect(core.matrix.rows.find((row) => row.key === "POST /v1/shipments")).toMatchObject({ presentIn: ["local/python", "spec"], missingIn: ["local/node"] });
    expect(core.matrix.rows.find((row) => row.key === "PATCH /v1/customers/{id}")).toMatchObject({ presentIn: ["local/python", "spec"], notConfirmed: ["local/node"] });
    expect(core.matrix.rows.find((row) => row.key === "PUT /v1/customers/{id}")).toMatchObject({ inReference: false, presentIn: ["local/node"] });
  });

  it("shows nothing with an empty precision table and lists every finding kind as not yet reliable", async () => {
    const core = await run(judgedOptions({ precision: emptyTable() }));
    expect(core.findings.filter((row) => row.disposition === "shown")).toHaveLength(0);
    expect(core.findings.some((row) => row.hiddenBecause === "kind-not-reliable")).toBe(true);
    expect(core.ledger.reliable).toEqual([]);
    expect(core.ledger.notYetReliable.map((row) => row.kind)).toEqual(expect.arrayContaining(["endpoint-missing-in-sdk", "verb-or-path-differs", "deprecated-still-shipped", "sdk-calls-undocumented"]));
  });

  it("hides findings under the severity floor and suppressed by the baseline", async () => {
    const first = await run();
    const put = first.findings.find((row) => row.finding.operationKey === "PUT /v1/customers/{id}")!;
    const floored = await run(judgedOptions({ minSeverity: "high" }));
    expect(floored.findings.find((row) => row.finding.fingerprint === put.finding.fingerprint)).toMatchObject({ disposition: "hidden", hiddenBecause: "severity-demoted-below-floor" });
    const baseline = { schema: "lockstep.baseline/v1" as const, entries: [{ fingerprint: put.finding.fingerprint, first_seen: "2026-12-01", last_seen: "2026-12-01", reason: "known, PR 10 agent, for founder review" }] };
    const suppressed = await run(judgedOptions({ baseline }));
    expect(suppressed.findings.find((row) => row.finding.fingerprint === put.finding.fingerprint)).toMatchObject({ disposition: "hidden", hiddenBecause: "baseline" });
  });

  it("gives byte-equal output for the same inputs twice", async () => {
    const [a, b] = [await run(), await run()];
    expect(stored(a)).toBe(stored(b));
  });
});
