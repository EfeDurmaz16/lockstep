import { pyProbe, tsProbe, writeKit } from "./helpers/kit-probe.js";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { detectionRates } from "../src/detect.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { validateValue } from "../src/legacy-emit/shared.js";
import { inventorySpec, scoreParser } from "../bench/lab/generation-lab.js";
import { compare, runHttp, runTs, type Step } from "../src/harness.js";
import { countIrDiscriminators } from "../src/schema.js";
import { startReferenceServer } from "../src/serve.js";
import { writeGenerated } from "../src/write.js";

const specPath = resolve("test/fixtures/catalog-union.yaml");
const spec = readFileSync(specPath, "utf8");

describe("discriminated unions", () => {
  const ir = parseOpenApi(specPath, spec);
  const catalog = ir.schemas.CatalogObject;

  it("keeps oneOf discriminator mapping on the IR", () => {
    expect(catalog?.kind).toBe("union");
    if (catalog?.kind !== "union") throw new Error("CatalogObject missing");
    expect(catalog.discriminator).toEqual({
      property: "type",
      mapping: { ITEM: "CatalogItem", CATEGORY: "CatalogCategory" },
    });
    expect(countIrDiscriminators(ir)).toBeGreaterThan(0);
    const item = ir.schemas.CatalogItem;
    expect(item?.kind).toBe("object");
    if (item?.kind !== "object") throw new Error("CatalogItem missing");
    expect(item.properties.type).toEqual({ kind: "string", enum: ["ITEM"], nullable: false });
  });

  it("emits TypeScript unions and Python Literals", async () => {
    // Class (b): the union narrows by its tag in a consumer compiled against the kit, and the Python kit
    // decodes each row into the variant its tag names over a real socket.
    const dir = writeKit(generateSurfaces(ir).files, "catalog");
    expect(tsProbe(dir, `import type { CatalogCategory, CatalogItem, CatalogObject } from "./sdk/index.ts";
export function label(row: CatalogObject): string {
  if (row.type === "ITEM") return row.variation;
  return row.path;
}
export const item: CatalogItem = { type: "ITEM", name: "n", variation: "v" };
export const category: CatalogCategory = { type: "CATEGORY", name: "n", path: "/p" };
// @ts-expect-error an item answers to its own tag only
export const wrong: CatalogItem = { type: "CATEGORY", name: "n", variation: "v" };
`)).toEqual([]);
    const server = await startReferenceServer(ir);
    try {
      const decoded = await pyProbe(dir, `import json
from catalog import CatalogClient
rows = CatalogClient(base_url=${JSON.stringify(server.url)}).catalog.list()
print(json.dumps([[type(row).__name__, row.type_] for row in rows]))
`) as [string, string][];
      expect(decoded.length).toBeGreaterThan(1);
      for (const [cls, tag] of decoded) expect(cls).toBe(tag === "ITEM" ? "CatalogItemType" : "CatalogCategoryType");
      expect(decoded.some(([, tag]) => tag === "CATEGORY")).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("validates by discriminator instead of first match", () => {
    if (catalog?.kind !== "union") throw new Error("CatalogObject missing");
    const category = { id: "catalog_1", type: "CATEGORY", name: "Hats", path: "/hats" };
    expect(validateValue(catalog, category)).toEqual(category);
    expect(() => validateValue(catalog, { id: "x", type: "UNKNOWN", name: "x" })).toThrow(/unknown type/);
  });

  it("scores a discriminator spec as parser 4", () => {
    const inv = inventorySpec(spec);
    expect(inv.discriminator).toBeGreaterThan(0);
    expect(scoreParser(true, false, inv, ir).score).toBe(4);
  });

  it("catches a first-match catalog lie against live HTTP (wd-069)", async () => {
    if (catalog?.kind !== "union") throw new Error("CatalogObject missing");
    const server = await startReferenceServer(ir);
    try {
      const http = (await fetch(`${server.url}/catalog`).then((r) => r.json())) as Array<Record<string, unknown>>;
      expect(http.some((row) => row.type === "ITEM" && row.variation)).toBe(true);
      expect(http.some((row) => row.type === "CATEGORY" && row.path)).toBe(true);
      for (const row of http) {
        expect(() => validateValue(catalog, row)).not.toThrow();
      }
      const dir = mkdtempSync(join(tmpdir(), "lockstep-catalog-"));
      writeGenerated(dir, generateSurfaces(ir).files);
      const list = ir.resources[0]?.operations.find((op) => op.kind === "list");
      if (!list) throw new Error("missing list");
      const steps: Step[] = [{ name: "list", operationId: list.id, args: {} }];
      const generated = await runTs(join(dir, "sdk.ts"), clientClassName(ir), ir, steps, server.url);
      const oracle = await runHttp(ir, steps, server.url);
      const liar = http.map((row) => ({
        id: row.id,
        type: row.type,
        name: row.name,
        variation: row.variation,
      }));
      const clean = compare(oracle, generated, ir.schemas);
      const dirty = compare(
        [{ surface: "http", step: "list", ok: true, value: http }],
        [{ surface: "ts", step: "list", ok: true, value: liar, label: "first-match" }],
        ir.schemas,
      );
      expect(clean.ok).toBe(true);
      expect(dirty.ok).toBe(false);
      expect(dirty.mismatches[0]?.cause).toMatch(/path|variation/);
    } finally {
      await server.close();
    }
  });
});

describe("detection rates", () => {
  it("keeps the 70-case headline and counts wd-069 as full", () => {
    const incidents = JSON.parse(
      readFileSync(resolve("experiments/research/incidents.json"), "utf8"),
    ) as Array<{ id: string; detect_today: string }>;
    const rates = detectionRates(incidents, 70);
    expect(incidents.find((row) => row.id === "wd-069")?.detect_today).toBe("yes");
    expect(rates.full).toBeGreaterThanOrEqual(30);
    expect(rates.fullPct).toBeGreaterThanOrEqual(43);
    expect(rates.partialPct).toBe(30);
  });
});
