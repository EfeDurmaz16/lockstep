import { describe, expect, it } from "vitest";
import { specView, viewKit } from "./helpers/kit-gen.js";
import { examplePrograms } from "./helpers/kit-examples.js";
import { engineCheck } from "./helpers/engine-check.js";
import { manifestOps, pyKit, recorder, tsKit } from "./helpers/kit-wire.js";

// apis.guru AWS class: colliding ops keyed as /#Action=Name or /#X-Amz-Target=Svc.Op.
// A fragment never reaches the wire, so the op routes on the stripped path and the
// required one-value-enum params carry the dispatch on every surface.
const DISPATCH = JSON.stringify({
  openapi: "3.0.3", info: { title: "D", version: "1.0.0" }, servers: [{ url: "https://d.example" }],
  paths: {
    "/#Action=ListWidgets": { get: {
      operationId: "ListWidgets",
      parameters: [
        { name: "Action", in: "query", required: true, schema: { type: "string", enum: ["ListWidgets"] } },
      ],
      responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { widgets: { type: "array", items: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } } } } } } } },
    } },
    "/#Action=ListGadgets": { get: {
      operationId: "ListGadgets",
      parameters: [
        { name: "Action", in: "query", required: true, schema: { type: "string", enum: ["ListGadgets"] } },
      ],
      responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { gadgets: { type: "array", items: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } } } } } } } },
    } },
    "/#X-Amz-Target=Svc.CreateWidget": { post: {
      operationId: "CreateWidget",
      parameters: [
        { name: "X-Amz-Target", in: "header", required: true, schema: { type: "string", enum: ["Svc.CreateWidget"] } },
      ],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { label: { type: "string" } }, required: ["label"] } } } },
      responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" }, label: { type: "string" } }, required: ["id"] } } } } },
    } },
    "/#X-Amz-Target=Svc.DeleteWidget": { post: {
      operationId: "DeleteWidget",
      parameters: [
        { name: "X-Amz-Target", in: "header", required: true, schema: { type: "string", enum: ["Svc.DeleteWidget"] } },
      ],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } } } },
      responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { ok: { type: "boolean" } } } } } } },
    } },
  },
});

describe("fragment-keyed dispatch specs", () => {
  it("strips fragments from wire paths and keeps operations distinct", () => {
    const ir = specView("d", DISPATCH);
    for (const resource of ir.resources) {
      for (const op of resource.operations) {
        expect(op.path).not.toContain("#");
      }
    }
    // Distinct methods surviving the collapse is proven by the strict
    // typecheck inside the four-claims run below; here only the wire path.
    expect(ir.resources.flatMap((resource) => resource.operations)).toHaveLength(4);
  });

  it("routes by dispatch key and passes check", async () => {
    const ir = specView("d", DISPATCH);
    const files = viewKit(ir, { sanitizeIds: true }).files;
    // The dispatch key is a wire constant, so it belongs in the transport and
    // not in the documented call: nothing the caller writes carries it. Only the curl examples, which are the wire,
    // name it (the kit's examples replaced the legacy kitCalls seeds at stage x1-switch-cut).
    const written = Object.entries(examplePrograms(files)).filter(([path]) => !path.startsWith("examples/curl/"));
    expect(written.length).toBeGreaterThan(0);
    for (const [path, text] of written) expect(text, path).not.toMatch(/Action|X-Amz-Target/);
    // The SDKs send the dispatch constant themselves: a call with no input carries ?Action=<op> on the wire.
    const lists = manifestOps(files).filter((op) => op.key.startsWith("GET "));
    const server = await recorder(() => ({ type: "application/json", body: JSON.stringify({ widgets: [], gadgets: [] }) }));
    try {
      const Client = await tsKit(files);
      const client = new Client({ baseUrl: server.url, apiKey: "k-1", maxRetries: 0 });
      for (const op of lists) {
        const [resource, method] = [op.ts.path.slice(0, -1), op.ts.path.at(-1)!];
        const owner = resource.reduce<Record<string, unknown>>((at, part) => at[part] as Record<string, unknown>, client as unknown as Record<string, unknown>);
        await (owner[method] as () => Promise<unknown>).call(owner);
      }
      const run = await pyKit(files, server.url, lists.map((op) => `client.${op.python.path.join(".")}()`));
      expect(run.status, run.output).toBe(0);
      const actions = lists.map((op) => `Action=${op.operationId}`);
      expect(server.seen.map((row) => row.query)).toEqual([...actions, ...actions]);
    } finally {
      await server.close();
    }
    const report = await engineCheck(DISPATCH);
    expect(report.ok, report.failures.join("\n") || report.text).toBe(true);
  }, 120000);
});

// A header-dispatch op that also declares query params leaves an empty query
// slot in the positional tail; the rendered expr must hole it with undefined,
// not an empty token that breaks the MCP execute surface.
const HEADER_DISPATCH_WITH_QUERY = JSON.stringify({
  openapi: "3.0.3", info: { title: "Q", version: "1.0.0" }, servers: [{ url: "https://q.example" }],
  paths: {
    "/#X-Amz-Target=Svc.CreateThing": { post: {
      operationId: "CreateThing",
      parameters: [
        { name: "X-Amz-Target", in: "header", required: true, schema: { type: "string", enum: ["Svc.CreateThing"] } },
        { name: "limit", in: "query", schema: { type: "integer" } },
      ],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } } } },
      responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } } } } },
    } },
  },
});

describe("query slot holes render as undefined", () => {
  // The MCP execute expr (code mode) is gone by design (design-pr7 5.15); the TypeScript example program and the
  // MCP example arguments are what an agent copies now.
  it("keeps the documented TypeScript call and MCP arguments well formed", async () => {
    const files = viewKit(specView("q", HEADER_DISPATCH_WITH_QUERY), { sanitizeIds: true }).files;
    const ts = Object.entries(examplePrograms(files)).filter(([path]) => /^examples\/ts\/(?!index)/.test(path));
    expect(ts.length).toBeGreaterThan(0);
    for (const [path, text] of ts) expect(text, path).not.toMatch(/\(\s*,|,\s*,/);
    for (const [path, text] of Object.entries(examplePrograms(files)).filter(([name]) => name.startsWith("examples/mcp/"))) {
      expect(() => JSON.parse(text), path).not.toThrow();
      expect(text, path).not.toContain("X-Amz-Target");
    }
    const report = await engineCheck(HEADER_DISPATCH_WITH_QUERY);
    expect(report.ok, report.failures.join("\n") || report.text).toBe(true);
  }, 120000);
});
