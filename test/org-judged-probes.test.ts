// The probe registry (design PR 10 section 3.3): runProbes runs what it can, says why it did not run the rest, and
// turns a probe that throws into one typed not-judged row instead of failing the report. Every built adapter runs on
// real reads with nothing to judge against and answers with typed rows, never by throwing.
import { describe, expect, it } from "vitest";
import { makeFinding } from "../src/findings/index.js";
import type { ReadResult } from "../src/read/index.js";
import type { RuntimeContext } from "../src/runtime/index.js";
import { PROBES, runProbes, type ProbeContext, type ProbeDef } from "../src/org/judged/probes.js";
import { DEFAULT_JUDGED_BUDGET, NOT_JUDGED_SIDE } from "../src/org/judged/types.js";
import type { ApiFamily, OrgInventory } from "../src/org/types.js";
import { harborContext } from "./fixtures/org-judged/core/harbor.js";

const family: ApiFamily = { id: "orders", name: "Orders", specs: [], surfaces: [] };

function context(overrides: Partial<Omit<ProbeContext, "deadline">> = {}): Omit<ProbeContext, "deadline"> {
  return {
    // No probe in this file touches the runtime or the inventory.
    runtime: {} as RuntimeContext,
    inventory: {} as OrgInventory,
    family,
    facts: { facts: [], notCompared: [] },
    reads: new Map([["acme/orders-node", {} as ReadResult]]),
    options: { prove: false, budget: DEFAULT_JUDGED_BUDGET },
    ...overrides,
  };
}

function probe(id: string, run: ProbeDef["run"], extra: Partial<ProbeDef> = {}): ProbeDef {
  return { id, question: `${id}?`, needs: "public", kinds: ["endpoint-missing-in-sdk"], remediation: "Fix it.", run, ...extra };
}

const finding = makeFinding({
  code: "LS-FLEET-MISSING",
  tool: "fleet",
  kind: "missing-in-sdk",
  claim: "The SDK has no call for GET /v1/orders/{id}.",
  blame: "sdk",
  subject: "sdk:node",
  operationKey: "GET /v1/orders/{id}",
  evidence: [{ class: "static-lexical", source: "sdk:node", file: "src/orders.ts", line: 12 }],
  severity: "high",
  confidence: "high",
});

describe("runProbes", () => {
  it("joins the outputs of the probes that ran and gives each its own deadline", async () => {
    const deadlines: number[] = [];
    const before = Date.now();
    const result = await runProbes(context(), [
      probe("one", async (ctx) => {
        deadlines.push(ctx.deadline);
        return { candidates: [{ finding, family: "orders", surface: "acme/orders-node", operationKey: "GET /v1/orders/{id}" }], notJudged: [], ms: 3 };
      }),
      probe("two", async (ctx) => {
        deadlines.push(ctx.deadline);
        return { candidates: [], notJudged: [], ms: 4 };
      }),
    ]);
    expect(result.candidates.map((row) => row.finding.fingerprint)).toEqual([finding.fingerprint]);
    expect(result.ms).toBe(7);
    expect(result.ran).toEqual([
      { probe: "one", family: "orders", ran: true, ms: 3, candidates: 1, notJudged: 0 },
      { probe: "two", family: "orders", ran: true, ms: 4, candidates: 0, notJudged: 0 },
    ]);
    for (const deadline of deadlines) expect(deadline).toBeGreaterThanOrEqual(before + DEFAULT_JUDGED_BUDGET.readDeadlineMs);
  });

  it("turns a probe that throws into one upstream-absent row and keeps going", async () => {
    const result = await runProbes(context(), [
      probe("breaks", async () => {
        throw new Error("the layer exploded");
      }),
      probe("after", async () => ({ candidates: [], notJudged: [], ms: 0 })),
    ]);
    expect(result.notJudged).toEqual([{ family: "orders", probe: "breaks", code: "upstream-absent", side: "reader", detail: "the breaks probe stopped: the layer exploded", evidence: [] }]);
    expect(result.ran.map((row) => [row.probe, row.ran])).toEqual([
      ["breaks", true],
      ["after", true],
    ]);
  });

  it("does not run a sandbox probe without a sandbox, and says so once for the family", async () => {
    let ran = false;
    const sandbox = probe(
      "live",
      async () => {
        ran = true;
        return { candidates: [], notJudged: [], ms: 0 };
      },
      { needs: "sandbox" },
    );
    const result = await runProbes(context(), [sandbox]);
    expect(ran).toBe(false);
    expect(result.notJudged).toEqual([{ family: "orders", probe: "live", code: "needs-sandbox", side: "input", detail: expect.stringContaining("sandbox"), evidence: [] }]);
    expect(result.ran[0]).toMatchObject({ ran: false, notJudged: 1 });

    await runProbes(context({ options: { prove: false, budget: DEFAULT_JUDGED_BUDGET, sandbox: { baseUrl: "http://127.0.0.1:9" } } }), [sandbox]);
    expect(ran).toBe(true);
  });

  it("skips a repo probe when nothing was read and a probe whose ready() refuses, with no row", async () => {
    const never = async (): Promise<never> => {
      throw new Error("must not run");
    };
    const result = await runProbes(context({ reads: new Map() }), [probe("reads", never, { needs: "repo" }), probe("gated", never, { ready: () => "only with --probe" })]);
    expect(result.notJudged).toEqual([]);
    expect(result.ran).toEqual([
      { probe: "reads", family: "orders", ran: false, why: "no surface of the family was read", ms: 0, candidates: 0, notJudged: 0 },
      { probe: "gated", family: "orders", ran: false, why: "only with --probe", ms: 0, candidates: 0, notJudged: 0 },
    ]);
  });
});

describe("PROBES", () => {
  it("lists nine probes with unique ids", () => {
    expect(PROBES.map((row) => row.id)).toEqual([
      "sdk-sends-reference",
      "generator-input-current",
      "surface-pins-current-sdk",
      "release-state",
      "docs-samples-hold",
      "handbuilt-surface-current",
      "types-agree",
      "live-deprecation",
      "sandbox-evidence",
    ]);
  });

  it("runs every adapter on real reads with no reference, no docs and no live answer: none throws, each row is typed", async () => {
    const { context: read } = await harborContext();
    const probeResult: NonNullable<ProbeContext["options"]["probe"]> = { baseUrl: "http://127.0.0.1:9", baseUrlFrom: "test", sent: 0, skipped: 0, observations: [] };
    const options = { ...read.options, spec: [], docs: undefined, sandbox: { baseUrl: "http://127.0.0.1:9" }, probe: probeResult };
    const result = await runProbes(context({ runtime: read.runtime, inventory: read.inventory, family: read.family, reads: read.reads, options }));
    expect(result.ran.map((row) => [row.probe, row.ran])).toEqual(PROBES.map((row) => [row.id, true]));
    // No adapter stopped: a thrown error would be an upstream-absent row that says "the <id> probe stopped".
    expect(result.notJudged.filter((row) => row.detail.includes("probe stopped"))).toEqual([]);
    for (const row of result.notJudged) {
      expect(row.family).toBe(read.family.id);
      expect(PROBES.some((probe) => probe.id === row.probe)).toBe(true);
      expect(row.side).toBe(NOT_JUDGED_SIDE[row.code]);
    }
    // With no reference, nothing is judged against one; every candidate names its family and a surface the family has.
    for (const candidate of result.candidates) expect([...read.family.surfaces.map((surface) => surface.id), "docs"]).toContain(candidate.surface);
  }, 60_000);
});
