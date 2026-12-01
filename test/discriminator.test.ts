import { pyProbe, tsProbe, writeKit } from "./helpers/kit-probe.js";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { detectionRates } from "../src/detect.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { validateValue } from "../src/legacy-emit/shared.js";
import { inventorySpec, scoreParser } from "../bench/lab/generation-lab.js";
import { countIrDiscriminators } from "../src/schema.js";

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
    // Both variants on the wire, from a server that answers them as written: the stand-in draws its rows from
    // the schema and need not hold one of each.
    const rows = [
      { id: "catalog_1", type: "ITEM", name: "Hat", variation: "red" },
      { id: "catalog_2", type: "CATEGORY", name: "Hats", path: "/hats" },
    ];
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(rows));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const decoded = await pyProbe(dir, `import json
from catalog import CatalogClient
rows = CatalogClient(base_url=${JSON.stringify(url)}).catalog.list()
print(json.dumps([[type(row).__name__, row.type_] for row in rows]))
`) as [string, string][];
      expect(decoded.map(([, tag]) => tag)).toEqual(["ITEM", "CATEGORY"]);
      for (const [cls, tag] of decoded) expect(cls).toBe(tag === "ITEM" ? "CatalogItemType" : "CatalogCategoryType");
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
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
