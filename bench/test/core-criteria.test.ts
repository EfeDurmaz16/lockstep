// The registry, the rubric files, role page scripts, and selftest on real fixtures: architecture
// (fake trees) and the TypeScript pattern rows A1, P1, E1 (Harbor kits mutated, driven through the
// wirekit TS host over a real socket). The TS hosts are compiled entries: run pnpm build first
// (pnpm test:bench builds dist/bench and dist/src before vitest).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { benchEnv } from "../core/paths.js";
import { allCriteria, rowsWithoutCriterion } from "../core/registry.js";
import { buildPages, synth } from "../core/roles.js";
import { allRows, loadRubric } from "../core/rubric.js";
import { selftest } from "../core/selftest.js";
import { AREAS, SURFACE_AREAS } from "../core/types.js";

const cache = mkdtempSync(join(tmpdir(), "bench-criteria-cache-"));
afterAll(() => rmSync(cache, { recursive: true, force: true }));

describe("rubrics and registry", () => {
  it("holds 297 surface rows from the research rubrics plus the three F1 wire rows, and 128 system rows, each id once", () => {
    const surface = SURFACE_AREAS.reduce((sum, area) => sum + loadRubric(area).rows.length, 0);
    // Changed on purpose in F1: ts-sdk/W1, py-sdk/W1 and go-sdk/W1 (calls send what the spec describes).
    expect(surface).toBe(300);
    expect(allRows().filter((row) => /\/W1$/.test(row.id)).map((row) => row.id).sort()).toEqual(["go-sdk/W1", "py-sdk/W1", "ts-sdk/W1"]);
    // PR 4 adds its reader rows to fleet-report, published-audit and architecture (design-pr4.md 9.2, founder decision D2).
    // PR 5 adds check-engine/CE-16 to CE-19 and security/SEC-13 (design-pr5.md 7.2).
    expect(allRows().length - surface).toBe(128);
    expect(new Set(allRows().map((row) => row.id)).size).toBe(allRows().length);
    for (const area of AREAS) expect(loadRubric(area).rows.length, area).toBeGreaterThan(0);
  });

  it("has 10 buyer-first rows per surface area and every buyer-first or tagged row required by PR 1", () => {
    for (const area of SURFACE_AREAS) expect(loadRubric(area).rows.filter((row) => row.buyerFirst).length, area).toBe(10);
    for (const row of allRows()) if (row.buyerFirst || row.tags.length) expect(row.requiredBy, row.id).toBe(1);
  });

  it("registers each criterion once, matched to its rubric row, with a red fixture when it is a machine criterion", () => {
    const criteria = allCriteria();
    expect(new Set(criteria.map((criterion) => criterion.id)).size).toBe(criteria.length);
    for (const criterion of criteria) if (criterion.mode === "machine") expect(criterion.redFixtures.length, criterion.id).toBeGreaterThan(0);
    const tsBuyerFirst = loadRubric("ts-sdk").rows.filter((row) => row.buyerFirst).map((row) => row.id);
    expect(rowsWithoutCriterion({ areas: ["ts-sdk", "architecture"] }).map((row) => row.id).filter((id) => tsBuyerFirst.includes(id) || id.startsWith("architecture/"))).toEqual([]);
  });
});

describe("role page scripts", () => {
  const match = { method: "GET", pathPattern: "^/v1/orders/?$" };
  it("cursor pages carry the next cursor and end with null", () => {
    const steps = buildPages({ pagination: { style: "cursor", param: "cursor", itemsPath: "$.data", cursorPath: "$.next" }, match, envelope: { data: [], next: null }, item: { id: "x" }, pages: 3, perPage: 2 });
    expect(steps.map((step) => step.id)).toEqual(["page-2", "page-1", "page-0"]);
    expect(steps[2]!.respond[0]!.body).toEqual({ json: { data: [{ id: "item-0-0" }, { id: "item-0-1" }], next: "c1" } });
    expect(steps[0]!.match.query).toEqual({ cursor: "^c2$" });
    expect(steps[0]!.respond[0]!.body).toEqual({ json: { data: [{ id: "item-2-0" }, { id: "item-2-1" }], next: null } });
  });

  it("a cursor with no cursor field continues after the last id and flips has_more", () => {
    const steps = buildPages({ pagination: { style: "cursor", param: "after", itemsPath: "$.data" }, match, envelope: { data: [], has_more: true }, item: { id: "x" }, pages: 2, perPage: 2 });
    expect(steps[0]!.match.query).toEqual({ after: "^item-0-1$" });
    expect(steps[1]!.respond[0]!.body).toEqual({ json: { data: [{ id: "item-0-0" }, { id: "item-0-1" }], has_more: true } });
    expect(steps[0]!.respond[0]!.body).toEqual({ json: { data: [{ id: "item-1-0" }, { id: "item-1-1" }], has_more: false } });
  });

  it("offset pages end with an empty page", () => {
    const steps = buildPages({ pagination: { style: "offset", param: "offset", itemsPath: "$" }, match, envelope: [], item: { id: "x" }, pages: 2, perPage: 2 });
    expect(steps[0]).toMatchObject({ id: "page-2-empty", match: { query: { offset: "^4$" } } });
    expect(steps[1]!.match.query).toEqual({ offset: "^2$" });
  });

  it("synthesizes values from schemas, following refs and enums", () => {
    const schemas = { Pet: { kind: "object" as const, properties: { id: { kind: "string" as const }, kind: { kind: "string" as const, enum: ["cat", "dog"] }, age: { kind: "integer" as const } }, required: ["id"] } };
    expect(synth({ kind: "array", items: { kind: "ref", name: "Pet" } }, schemas)).toEqual([{ id: "id_1", kind: "cat", age: 1 }]);
  });
});

describe("selftest", () => {
  it("every architecture red fixture is red", async () => {
    const result = await selftest("all", benchEnv({ cacheDir: cache }), { areas: ["architecture"], greenCheck: false });
    expect(result.notRed).toEqual([]);
    expect(result.notApplied).toEqual([]);
    expect(result.fixtures).toBe(14);
  }, 120_000);

  it("ts-sdk A1, P1 and E1 go red on their mutated Harbor kits, over a real socket", async () => {
    const result = await selftest(["ts-sdk/A1", "ts-sdk/P1", "ts-sdk/E1"], benchEnv({ cacheDir: cache }), { greenCheck: true });
    expect(result.notRed).toEqual([]);
    expect(result.notApplied).toEqual([]);
    expect(result.fixtures).toBe(5);
    // P1 and E1 pass on the unmutated Harbor kit, so they can go green as well as red.
    expect(result.neverGreen.filter((id) => id !== "ts-sdk/A1")).toEqual([]);
  }, 180_000);
});
