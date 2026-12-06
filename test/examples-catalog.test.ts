// The example catalog (design-pr7 5.10, stage d1): one entry per purpose of every operation a calling target keeps,
// with the ids the kit table lists, the model's own values, and a skip only for a reason the model states.
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildCatalog, CLI_STREAM_SKIP, EXAMPLE_LANGS, examplePages, formatCatalog, programPath } from "../src/examples/catalog.js";
import { parse as parseYaml } from "yaml";
import { exampleFixture } from "./fixtures/examples/context.js";
import { planClient } from "../src/client/plan.js";

const ROOT = resolve(".");
const harbor = exampleFixture(join(ROOT, "examples/harbor/openapi.yaml"));
const kinds = exampleFixture(join(ROOT, "test/fixtures/examples/kinds.yaml"));

describe("buildCatalog", () => {
  it("lists, for every operation, exactly the example ids its kit table row lists, each once", () => {
    const catalog = buildCatalog(harbor.model);
    const ids = catalog.entries.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const row of harbor.table.operations) {
      expect(catalog.entries.filter((entry) => entry.operation === row.key).map((entry) => entry.id).sort(), row.key).toEqual([...row.examples].sort());
    }
  });

  it("is the same catalog when the model is planned again", () => {
    const again = planClient(harbor.graph, harbor.inputs.client, harbor.inputs.lock);
    expect(formatCatalog(buildCatalog(again))).toBe(formatCatalog(buildCatalog(harbor.model)));
  });

  it("takes each example's values from the model as they are", () => {
    for (const entry of buildCatalog(harbor.model).entries) {
      expect(entry.values, entry.id).toBe(harbor.model.operations.get(entry.operation)!.examples);
    }
  });

  it("puts every example of one docs page and language in one program", () => {
    const pages = examplePages(harbor.model);
    for (const entry of buildCatalog(harbor.model).entries) {
      for (const lang of EXAMPLE_LANGS) {
        expect(entry.files[lang], `${entry.id} ${lang}`).toEqual({ path: programPath(lang, pages.get(entry.operation)!), tag: entry.id });
      }
    }
    expect(pages.get("GET /v1/orders/{id}/items")).toBe("orders-items");
  });

  it("skips a language only for the ledger's omission or a CLI stream, with the reason", () => {
    const catalog = buildCatalog(kinds.model);
    const byId = new Map(catalog.entries.map((entry) => [entry.id, entry]));
    const render = byId.get("renderText#minimal")!;
    expect(Object.keys(render.skip).sort()).toEqual(["cli", "mcp"]);
    expect(render.skip.cli).toMatch(/^the ledger omits POST \/render on the cli target: the text\/plain request body/);
    expect(render.files.cli).toBeUndefined();
    expect(render.files.curl).toBeDefined();
    for (const id of ["streamEvents#minimal", "streamEvents#stream"]) {
      expect(byId.get(id)!.mode).toBe("stream");
      expect(byId.get(id)!.skip).toEqual({ cli: CLI_STREAM_SKIP });
    }
    expect(byId.get("listNotes#page")!.mode).toBe("iterate");
    expect(byId.get("listNotes#minimal")!.mode).toBe("call");
    for (const entry of catalog.entries) {
      for (const lang of EXAMPLE_LANGS) expect(Boolean(entry.files[lang]) !== Boolean(entry.skip[lang]), `${entry.id} ${lang}`).toBe(true);
    }
  });

  it("writes a catalog file any YAML reader reads back", () => {
    const catalog = buildCatalog(kinds.model);
    expect(parseYaml(formatCatalog(catalog))).toEqual(JSON.parse(JSON.stringify(catalog)));
  });
});
