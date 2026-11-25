import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { kitCalls } from "../src/legacy-emit/docs.js";
import { runLocalCheck } from "../src/check.js";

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
    const ir = parseOpenApi("d", DISPATCH);
    for (const resource of ir.resources) {
      for (const op of resource.operations) {
        expect(op.path).not.toContain("#");
      }
    }
    // Distinct methods surviving the collapse is proven by the strict
    // typecheck inside the four-claims run below; here only the wire path.
    expect(ir.resources.flatMap((resource) => resource.operations)).toHaveLength(4);
  });

  it("routes by dispatch key and passes all four claims", async () => {
    const ir = parseOpenApi("d", DISPATCH);
    const calls = kitCalls(ir);
    // The dispatch key is a wire constant, so it belongs in the transport and
    // not in the documented call: nothing the caller writes carries it.
    expect(JSON.stringify(calls)).not.toContain("Action");
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    expect(files["sdk.ts"]).toContain('"Action":');
    expect(files["sdk.py"]).toContain('"Action":');
    const report = await runLocalCheck(ir, { limit: 8, files });
    expect(report.claims.map((claim) => [claim.id, claim.ok])).toEqual([["1", true], ["2", true], ["3", true], ["4", true]]);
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
  it("keeps the MCP execute expr syntactically valid", async () => {
    const ir = parseOpenApi("q", HEADER_DISPATCH_WITH_QUERY);
    const calls = kitCalls(ir);
    expect(calls[0]?.tsExpr).not.toMatch(/\(\s*,|,\s*,/);
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const report = await runLocalCheck(ir, { limit: 5, files });
    expect(report.claims.map((claim) => [claim.id, claim.ok])).toEqual([["1", true], ["2", true], ["3", true], ["4", true]]);
  }, 120000);
});
