import { describe, expect, it } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces } from "../src/generate.js";
import { writeGenerated } from "../src/write.js";
import { strictTypeErrors } from "../src/check.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A page-style paginator over a param the spec types as a string: the injected
// counter must be coerced to string, or the generated call fails to type-check.
const SPEC = JSON.stringify({
  openapi: "3.0.3", info: { title: "P", version: "1" }, servers: [{ url: "https://p.example" }],
  paths: { "/things": { get: {
    operationId: "listThings",
    parameters: [{ name: "page", in: "query", schema: { type: "string" } }, { name: "per_page", in: "query", schema: { type: "integer" } }],
    responses: { "200": { description: "ok", content: { "application/json": { schema: {
      type: "object", properties: { items: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } } },
    } } } } },
    "x-pagination": { style: "page", param: "page" },
  } } },
});

// A required, string-typed page size, walked over a next link that drops it. The
// pager re-reads the limit from that link, so the value it carries is undefined and
// the emitted key must disappear with it: `String(undefined)` would put the literal
// "undefined" on the wire, and the Python pager omits the key here.
const REQUIRED_LIMIT_SPEC = JSON.stringify({
  openapi: "3.0.3", info: { title: "P", version: "1" }, servers: [{ url: "https://p.example" }],
  paths: { "/things": { get: {
    operationId: "listThings",
    parameters: [
      { name: "page", in: "query", schema: { type: "integer" } },
      { name: "per_page", in: "query", required: true, schema: { type: "string" } },
    ],
    responses: { "200": { description: "ok", content: { "application/json": { schema: {
      type: "object",
      properties: {
        items: { type: "array", items: { type: "object", required: ["id"], properties: { id: { type: "string" } } } },
        next: { type: "string", nullable: true },
      },
    } } } } },
    "x-pagination": { style: "page", param: "page", limitParam: "per_page" },
  } } },
});

describe("pagination coerces the injected value to the query param type", () => {
  it("strict-compiles a page-style pager over a string page param", () => {
    const ir = parseOpenApi("p", SPEC);
    const sdk = generateSurfaces(ir, { sanitizeIds: true }).files["sdk.ts"] ?? "";
    const dir = mkdtempSync(join(tmpdir(), "pag-"));
    writeGenerated(dir, { "sdk.ts": sdk });
    expect(strictTypeErrors(dir, ["sdk.ts"])).toEqual([]);
  });

  it("drops a required limit the next link omitted instead of sending it as undefined", async () => {
    const sdk = generateSurfaces(parseOpenApi("required-limit", REQUIRED_LIMIT_SPEC), { sanitizeIds: true }).files["sdk.ts"] ?? "";
    const dir = mkdtempSync(join(tmpdir(), "pag-required-limit-"));
    writeGenerated(dir, { "sdk.ts": sdk });
    expect(strictTypeErrors(dir, ["sdk.ts"])).toEqual([]);

    const calls: string[] = [];
    const server = createServer((req, res) => {
      calls.push(req.url ?? "");
      const page = new URL(req.url ?? "/", "http://127.0.0.1").searchParams.get("page");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(
        page === "2" ? { items: [{ id: "b" }], next: null }
        : page === "1" ? { items: [{ id: "a" }], next: "/things?page=2" }
        : { items: [], next: null },
      ));
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const { port } = server.address() as AddressInfo;
    try {
      const mod = await import(pathToFileURL(join(dir, "sdk.ts")).href) as {
        PClient: new (options: { baseUrl: string }) => {
          paginateThings: (query: { per_page: string }) => AsyncGenerator<{ id?: string }>;
        };
      };
      const client = new mod.PClient({ baseUrl: `http://127.0.0.1:${port}` });
      const ids: Array<string | undefined> = [];
      for await (const row of client.paginateThings({ per_page: "1" })) ids.push(row.id);
      expect(ids).toEqual(["a", "b"]);
      expect(calls[1]).toBe("/things?page=2");
      expect(calls.filter((call) => call.includes("undefined"))).toEqual([]);
    } finally {
      await new Promise<void>((ok) => server.close(() => ok()));
    }
  }, 30_000);
});
