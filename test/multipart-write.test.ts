import { describe, expect, it } from "vitest";
import { specView, viewKit } from "./helpers/kit-gen.js";
import { catalogEntries, examplePrograms } from "./helpers/kit-examples.js";
import { editKit, engineCheck } from "./helpers/engine-check.js";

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
    // The kit's examples (examples/catalog.yaml) replaced the legacy kitCalls seeds at stage x1-switch-cut.
    expect(catalogEntries(viewKit(specView("m", MULTIPART_ONLY), { sanitizeIds: true }).files)).toHaveLength(1);
    const report = await engineCheck(MULTIPART_ONLY);
    expect(report.ok, report.failures.join("\n") || report.text).toBe(true);
  }, 120000);
});

describe("enum beats an out-of-enum example", () => {
  it("passes all four claims with the first enum member everywhere", async () => {
    const files = viewKit(specView("r", ENUM_VS_EXAMPLE), { sanitizeIds: true }).files;
    expect(JSON.stringify(catalogEntries(files))).not.toContain("mars-north-1");
    expect(JSON.stringify(examplePrograms(files))).not.toContain("mars-north-1");
    const report = await engineCheck(ENUM_VS_EXAMPLE);
    expect(report.ok, report.failures.join("\n") || report.text).toBe(true);
  }, 120000);
});

// F2: a surface that drops a dispatch header is a finding, not silent agreement.
// The header is a wire constant of the operation: the engine expects it on every request.
const HEADER_DISPATCH = JSON.stringify({
  openapi: "3.0.3", info: { title: "D", version: "1.0.0" }, servers: [{ url: "https://d.example" }],
  paths: { "/#X-Amz-Target=Svc.CreateWidget": { post: {
    operationId: "CreateWidget",
    parameters: [{ name: "X-Amz-Target", in: "header", required: true, schema: { type: "string", enum: ["Svc.CreateWidget"] } }],
    requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { label: { type: "string" } }, required: ["label"] } } } },
    responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } } } } },
  } } },
});

describe("dispatch keys gate the route and the diff", () => {
  it("reds a surface that drops a dispatch header the spec fixes", async () => {
    const clean = await engineCheck(HEADER_DISPATCH, { subjects: ["ts"] });
    expect(clean.ok, clean.failures.join("\n") || clean.text).toBe(true);
    // Planted: the TypeScript client sends the operation without its X-Amz-Target constant.
    const dropped = await engineCheck(HEADER_DISPATCH, {
      subjects: ["ts"],
      // The native descriptor carries the constant (dispatch.headers) and the runtime sends it; the plant empties it.
      edit: (kit) => editKit(kit, "dist/sdk/resources/root.mjs", (text) => text.replace('"dispatch": { "headers": { "X-Amz-Target": "Svc.CreateWidget" } }', '"dispatch": { "headers": {} }')),
    });
    expect(dropped.ok).toBe(false);
    expect(dropped.failures).toContain("LS-REQ-HEADER-MISSING sdk:typescript POST /");
  }, 120000);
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
    const ir = specView("c", MULTIPART_WITH_CT_PARAM);
    expect(ir.resources.flatMap((resource) => resource.operations).every((op) => op.headerParams.length === 0)).toBe(true);
    const report = await engineCheck(MULTIPART_WITH_CT_PARAM);
    expect(report.ok, report.failures.join("\n") || report.text).toBe(true);
  }, 120000);
});
