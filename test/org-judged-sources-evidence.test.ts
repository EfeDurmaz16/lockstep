// The sandbox-evidence adapter (design PR 10 stage J2): PR 5's engine with the family's SDK checkout as a published
// subject, sent to a sandbox. The sandbox here is a recording server on loopback and the SDK is a synthetic Harbor
// package (test/fixtures/org-judged/sources/evidence): no third-party code runs and nothing leaves this machine.
// Read-only unless the sandbox allows writes; without a sandbox, one needs-sandbox row and nothing runs.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROBES, type ProbeContext } from "../src/org/judged/probes.js";
import { adapter, verdictToJudged } from "../src/org/judged/sources/evidence.js";
import { DEFAULT_JUDGED_BUDGET, type JudgedOptions } from "../src/org/judged/types.js";
import type { ApiFamily, OrgInventory, OrgSurface } from "../src/org/types.js";
import type { ReadResult } from "../src/read/index.js";
import { createRuntimeContext } from "../src/runtime/index.js";
import type { Verdict } from "../src/verdict/types.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/index.js";

const fixture = join(import.meta.dirname, "fixtures", "org-judged", "sources", "evidence");
const recorded = JSON.parse(readFileSync(join(fixture, "verdict.json"), "utf8")) as Verdict;
const probe = PROBES.find((row) => row.id === "sandbox-evidence")!;
const node: OrgSurface = {
  id: "harbor/harbor-node",
  kind: "sdk",
  language: "typescript",
  repo: { host: "github.com", owner: "harbor", name: "harbor-node", sha: "f".repeat(40), defaultBranch: "main" },
  dir: "",
  otherPackages: [],
  generator: { generator: "none", confidence: "none", markers: [], also: [] },
  provenance: "first-party",
  because: [],
  archived: false,
  pushedAt: "2026-11-01T00:00:00Z",
  description: "",
  manifests: [],
};
const family: ApiFamily = { id: "", name: "harbor", specs: [], surfaces: [node] };
const at = { family: "", probe: "sandbox-evidence" };

describe("verdictToJudged over a recorded PR 5 verdict", () => {
  it("passes the SDK's finding through unchanged, on the surface whose checkout sent it", () => {
    const out = verdictToJudged(recorded, new Map([["npm:harbor-node", node]]), at);
    expect(out.notJudged).toEqual([]);
    expect(out.candidates).toEqual([{ finding: recorded.findings[0], family: "", surface: "harbor/harbor-node", operationKey: "POST /orders" }]);
    expect(out.candidates[0]!.finding.evidence.some((row) => row.class === "executed-wire")).toBe(true);
  });

  it("says why when nothing was judged, and names a subject no operation was judged on", () => {
    const nothing = verdictToJudged({ ...recorded, result: "cannot-judge", cannotJudge: "the target did not answer", findings: [] }, new Map([["npm:harbor-node", node]]), at);
    expect(nothing).toEqual({ candidates: [], notJudged: [{ family: "", probe: "sandbox-evidence", code: "upstream-absent", side: "reader", detail: expect.stringMatching(/^the sandbox run judged nothing: the target did not answer \(1 operation and subject pair not proven/), evidence: [] }] });
    const unjudged = verdictToJudged({ ...recorded, findings: [], operations: recorded.operations.map((row) => ({ ...row, subjects: row.subjects.map((cell) => ({ ...cell, judged: false })) })) }, new Map([["npm:harbor-node", node]]), at);
    expect(unjudged.notJudged).toEqual([{ family: "", surface: "harbor/harbor-node", probe: "sandbox-evidence", code: "upstream-absent", side: "reader", detail: expect.stringMatching(/^the sandbox run judged no operation on harbor\/harbor-node: /), evidence: [] }]);
  });
});

describe("the sandbox-evidence adapter against a loopback sandbox", () => {
  let server: RecordingServer;
  const work = mkdtempSync(join(tmpdir(), "org-judged-evidence-"));
  // The reader keeps the folder it read as the model's source: that is all the adapter takes from a read.
  const reads = new Map([[node.id, { model: { source: join(fixture, "harbor-node") } } as ReadResult]]);
  const runtime = createRuntimeContext({ cwd: work, processEnv: {}, allowPrivateHosts: true, cacheDir: join(work, "cache") });

  beforeAll(async () => {
    const order = { id: "ord_1", customer_id: "cus_1" };
    server = await startRecordingServer({ responder: (request) => ({ status: request.method === "POST" ? 201 : 200, headers: { "content-type": "application/json" }, body: { json: order } }) });
  });
  afterAll(async () => {
    await server.close();
    rmSync(work, { recursive: true, force: true });
  });

  const context = (sandbox: JudgedOptions["sandbox"]): ProbeContext => ({
    runtime,
    inventory: { apis: [family] } as OrgInventory,
    family,
    facts: { facts: [], notCompared: [] },
    reads,
    options: { prove: false, budget: DEFAULT_JUDGED_BUDGET, spec: [join(fixture, "harbor.yaml")], ...(sandbox ? { sandbox } : {}) },
    deadline: Date.now() + 60_000,
  });

  it("sends no write by default: nothing a POST could prove, one row that says so", async () => {
    server.reset();
    const out = await adapter(context({ baseUrl: server.url }), probe);
    expect(server.exchanges().filter((exchange) => exchange.request.method !== "GET")).toEqual([]);
    expect(out.candidates).toEqual([]);
    expect(out.notJudged).toEqual([{ family: "", probe: "sandbox-evidence", code: "upstream-absent", side: "reader", detail: expect.stringMatching(/^the sandbox run judged nothing: .*write-blocked/), evidence: [] }]);
  }, 120_000);

  it("with writes allowed, gives PR 5's executed-wire finding on the SDK that sent null", async () => {
    server.reset();
    const out = await adapter(context({ baseUrl: server.url, writes: true }), probe);
    expect(server.exchanges().some((exchange) => exchange.request.method === "POST")).toBe(true);
    expect(out.notJudged).toEqual([]);
    expect(out.candidates.map((row) => [row.surface, row.operationKey, row.finding.code, row.finding.blame, row.finding.fingerprint])).toEqual([
      ["harbor/harbor-node", "POST /orders", "LS-REQ-BODY-SCHEMA", "sdk", recorded.findings[0]!.fingerprint],
    ]);
  }, 120_000);

  it("never runs an SDK Lockstep fetched itself: one row for it, no request sent", async () => {
    server.reset();
    for (const shownSource of ["github:harbor/harbor-node#0123abc", "npm:harbor-node", "pypi:harbor"]) {
      const fetched = new Map([[node.id, { ...reads.get(node.id)!, shownSource } as ReadResult]]);
      const out = await adapter({ ...context({ baseUrl: server.url, writes: true }), reads: fetched }, probe);
      expect(out.candidates).toEqual([]);
      expect(out.notJudged).toEqual([{ family: "", surface: "harbor/harbor-node", probe: "sandbox-evidence", code: "upstream-absent", side: "reader", detail: expect.stringContaining("not run on this machine"), evidence: [] }]);
    }
    expect(server.exchanges()).toEqual([]);
  });

  it("without a sandbox runs nothing: one needs-sandbox row from the input side, 0 candidates", async () => {
    server.reset();
    const out = await adapter(context(undefined), probe);
    expect(out).toEqual({ candidates: [], notJudged: [{ family: "", probe: "sandbox-evidence", code: "needs-sandbox", side: "input", detail: expect.stringContaining("--sandbox-base-url"), evidence: [] }] });
    expect(server.exchanges()).toEqual([]);
  });
});
