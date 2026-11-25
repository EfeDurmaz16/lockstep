import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { kitCalls } from "../src/legacy-emit/docs.js";
import { runLocalCheck } from "../src/check.js";
import { startReferenceServer } from "../src/serve.js";
import { compare, type Observation } from "../src/harness.js";

// apimatic class: a spec whose only op takes a multipart body. A string-only
// body survives the form marshaling byte-identical, so it is comparable,
// documentable, and the MCP worker must marshal FormData across the thread
// boundary instead of stringifying it into "[object FormData]".
const MULTIPART_ONLY = JSON.stringify({
  openapi: "3.0.3", info: { title: "M", version: "1.0.0" }, servers: [{ url: "https://m.example" }],
  paths: { "/uploads": { post: {
    operationId: "createUpload",
    requestBody: { required: true, content: { "multipart/form-data": { schema: { type: "object", properties: { name: { type: "string" }, note: { type: "string" } }, required: ["name"] } } } },
    responses: { "201": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" }, name: { type: "string" } }, required: ["id"] } } } } },
  } } },
});

// F3: an enum constrains; an example outside it must lose to the first member
// everywhere, or the kit's own CLI guard rejects the kit's own example.
const ENUM_VS_EXAMPLE = JSON.stringify({
  openapi: "3.0.3", info: { title: "R", version: "1.0.0" }, servers: [{ url: "https://r.example" }],
  paths: {
    "/regions": { get: { operationId: "listRegions", responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "array", items: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } } } } } } } },
    "/regions/{region}": { get: {
      operationId: "getRegion",
      parameters: [{ name: "region", in: "path", required: true, example: "mars-north-1", schema: { type: "string", enum: ["us-east-1", "eu-west-1"] } }],
      responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } } } } },
    } },
  },
});

describe("multipart writes are comparable", () => {
  it("passes all four claims on a multipart-only spec", async () => {
    const ir = parseOpenApi("m", MULTIPART_ONLY);
    expect(kitCalls(ir)).toHaveLength(1);
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const report = await runLocalCheck(ir, { limit: 5, files });
    expect(report.claims.map((claim) => [claim.id, claim.ok])).toEqual([["1", true], ["2", true], ["3", true], ["4", true]]);
  }, 120000);
});

describe("enum beats an out-of-enum example", () => {
  it("passes all four claims with the first enum member everywhere", async () => {
    const ir = parseOpenApi("r", ENUM_VS_EXAMPLE);
    expect(JSON.stringify(kitCalls(ir))).not.toContain("mars-north-1");
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const report = await runLocalCheck(ir, { limit: 5, files });
    expect(report.claims.map((claim) => [claim.id, claim.ok])).toEqual([["1", true], ["2", true], ["3", true], ["4", true]]);
  }, 120000);
});

// F2: a request that names no operation gets no_route, and a surface that
// drops a dispatch header is a finding, not silent agreement.
const TWIN_DISPATCH = JSON.stringify({
  openapi: "3.0.3", info: { title: "T", version: "1.0.0" }, servers: [{ url: "https://t.example" }],
  paths: {
    "/#Action=DescribeA": { post: { operationId: "DescribeA", parameters: [{ name: "Action", in: "query", required: true, schema: { type: "string", enum: ["DescribeA"] } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { a: { type: "string" } } } } } } } } },
    "/#Action=DescribeB": { post: { operationId: "DescribeB", parameters: [{ name: "Action", in: "query", required: true, schema: { type: "string", enum: ["DescribeB"] } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { b: { type: "string" } } } } } } } } },
  },
});

describe("dispatch keys gate the route and the diff", () => {
  it("answers no_route when every candidate declares a key and none matches", async () => {
    const ir = parseOpenApi("t", TWIN_DISPATCH);
    const server = await startReferenceServer(ir, 0);
    try {
      const wrong = await fetch(`${server.url}/?Action=DescribeZ`, { method: "POST", headers: { authorization: `Bearer ${server.token}` } });
      expect(wrong.status).toBe(404);
      expect(await wrong.json()).toEqual({ error: "no_route" });
      const right = await fetch(`${server.url}/?Action=DescribeB`, { method: "POST", headers: { authorization: `Bearer ${server.token}` } });
      expect(right.status).toBe(200);
    } finally {
      await server.close();
    }
  }, 30000);

  it("reds a surface that drops a dispatch header the oracle sent", () => {
    const oracle: Observation[] = [{
      surface: "http", step: "s", ok: true, status: 200, value: { ok: true },
      request: { method: "POST", url: "http://x/", headers: { "x-amz-target": "Svc.Op" }, body: undefined },
      dispatchHeaders: ["X-Amz-Target"],
    } as Observation];
    const client: Observation[] = [{
      surface: "ts", step: "s", ok: true, status: 200, value: { ok: true },
      request: { method: "POST", url: "http://x/", headers: {}, body: undefined },
    } as Observation];
    const report = compare(oracle, client, {});
    expect(report.mismatches.some((row) => row.cause.includes("missing dispatch header X-Amz-Target"))).toBe(true);
  });
});

// Review F-1: a converter-emitted Content-Type header parameter on a multipart
// op would fight the transport (it has no boundary to declare). OpenAPI says
// such parameters SHALL be ignored, and the transport owns the header.
const MULTIPART_WITH_CT_PARAM = JSON.stringify({
  openapi: "3.0.3", info: { title: "C", version: "1.0.0" }, servers: [{ url: "https://c.example" }],
  paths: { "/files": { post: {
    operationId: "createFile",
    parameters: [{ name: "Content-Type", in: "header", required: true, schema: { type: "string", enum: ["multipart/form-data"] } }],
    requestBody: { required: true, content: { "multipart/form-data": { schema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } } } },
    responses: { "201": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } } } } },
  } } },
});

describe("transport-owned header parameters are ignored", () => {
  it("passes all four claims when the spec declares Content-Type beside a multipart body", async () => {
    const ir = parseOpenApi("c", MULTIPART_WITH_CT_PARAM);
    expect(ir.resources.flatMap((resource) => resource.operations).every((op) => op.headerParams.length === 0)).toBe(true);
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const report = await runLocalCheck(ir, { limit: 5, files });
    expect(report.claims.map((claim) => [claim.id, claim.ok])).toEqual([["1", true], ["2", true], ["3", true], ["4", true]]);
  }, 120000);
});
