import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { operationsOf } from "../src/ir.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kitIdentity } from "../src/client/identity.js";
import { graphOf } from "./helpers/compat.js";
import { strictTypeErrors } from "../src/typecheck.js";
import { writeGenerated } from "../src/write.js";

// Some specs attach documentation-only `properties` to a scalar param schema.
// The declared type must win: a string param with stray properties stays a
// string, so the page pager can inject its counter (byautomata.io).
const SPEC = JSON.stringify({
  openapi: "3.0.3", info: { title: "S", version: "1" }, servers: [{ url: "https://s.example" }],
  paths: { "/search": { get: {
    operationId: "search",
    parameters: [
      { name: "page", in: "query", required: true, schema: { type: "string", default: "0", properties: { link: { type: "string" } } } },
      { name: "per_page", in: "query", schema: { type: "integer" } },
    ],
    responses: { "200": { description: "ok", content: { "application/json": { schema: {
      type: "object", properties: { items: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } } },
    } } } } },
  } } },
});

describe("a declared scalar type wins over stray sibling properties", () => {
  it("keeps the param a string and emits no phantom object interface", () => {
    const ir = parseOpenApi("s", SPEC);
    const op = operationsOf(ir).find((o) => o.id === "search");
    expect(op?.queryParams.find((p) => p.name === "page")?.schema.kind).toBe("string");
    // Through the compiler: the page parameter takes a string, not an object of the stray properties.
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const dir = mkdtempSync(join(tmpdir(), "scalar-wins-"));
    writeGenerated(dir, files);
    const contract = JSON.parse(files["surface-contract.json"] ?? "{}") as { operations: { key: string; names: { ts: { path: string[] } } }[] };
    const call = contract.operations.find((row) => row.key === "GET /search")!.names.ts.path.join(".");
    const client = kitIdentity(graphOf(ir)).clientClass.ts;
    writeFileSync(join(dir, "probe.ts"), `import { ${client} } from "./sdk.ts";
const client = new ${client}({ apiKey: "k" });
export const ok = client.${call}({ page: "0" });
// @ts-expect-error page is a string
export const wrong = client.${call}({ page: { link: "x" } });
`);
    expect(strictTypeErrors(dir, ["probe.ts"])).toEqual([]);
  });
});
