import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { strictTypeErrors } from "../src/check.js";
import { generateSurfaces } from "../src/generate.js";
import { parseOpenApi } from "../src/parse.js";
import { writeGenerated } from "../src/write.js";

const SURFACES = ["sdk.ts", "cli.ts", "mcp.ts"];

// A resource named `request` shadows the client's built-in `private async request<T>()`:
// the accessor field duplicates the method (TS2300) and every `this.request(...)` call then
// resolves to the resource object (TS2349). The accessor must be renamed so the resource
// stays reachable and the module strict-compiles.
const REQUEST_RESOURCE = JSON.stringify({
  openapi: "3.1.0",
  info: { title: "Req", version: "1" },
  servers: [{ url: "https://r.example" }],
  paths: {
    "/request": {
      post: {
        operationId: "createRequest",
        tags: ["request"],
        requestBody: { content: { "application/json": { schema: { type: "object", properties: { name: { type: "string" } } } } } },
        responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } } } } } } },
      },
    },
  },
});

// A vendor schema named `ConflictError` collides with the generated error taxonomy
// (`export class ConflictError extends ApiError`): two declarations with incompatible
// `type`/`status` fields (TS2430/TS2415/TS2687/TS2717). Schema naming must reserve the
// built-in error class names so the vendor type is renamed and both stay usable.
const CONFLICT_ERROR_SCHEMA = JSON.stringify({
  openapi: "3.1.0",
  info: { title: "Conf", version: "1" },
  servers: [{ url: "https://c.example" }],
  paths: {
    "/widgets": {
      get: {
        operationId: "listWidgets",
        tags: ["widgets"],
        responses: {
          "200": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/ConflictError" } } } },
          "409": { description: "conflict", content: { "application/json": { schema: { $ref: "#/components/schemas/ConflictError" } } } },
        },
      },
    },
  },
  components: {
    schemas: {
      ConflictError: { type: "object", properties: { type: { type: "string" }, status: { type: "integer" }, message: { type: "string" } } },
    },
  },
});

const WEB_RUNTIME_SCHEMAS = JSON.stringify({
  openapi: "3.1.0",
  info: { title: "Web runtime names", version: "1" },
  servers: [{ url: "https://runtime.example" }],
  paths: {
    "/uploads": {
      post: {
        operationId: "createUpload",
        requestBody: { content: { "multipart/form-data": { schema: { type: "object", properties: { file: { type: "string", format: "binary" } } } } } },
        responses: { "200": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/URL" } } } } },
      },
    },
    "/events": {
      get: {
        operationId: "streamEvents",
        responses: { "200": { description: "ok", content: { "text/event-stream": { schema: { type: "string" } } } } },
      },
    },
  },
  webhooks: {
    "runtime.event": {
      post: {
        requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/WebhookEvent" } } } },
        responses: { "204": { description: "ack" } },
      },
    },
  },
  components: {
    schemas: {
      URL: { type: "object", properties: { url: { type: "string" } } },
      Blob: { type: "string" },
      RequestInfo: { type: "object", required: ["vendor"], properties: { vendor: { type: "string" } } },
      PromiseLike: { type: "object", required: ["vendor"], properties: { vendor: { type: "string" } } },
      ReadableStreamDefaultReader: { type: "object", required: ["vendor"], properties: { vendor: { type: "string" } } },
      Uint8Array: { type: "object", required: ["vendor"], properties: { vendor: { type: "string" } } },
      APIResponseHandle: { type: "object", required: ["vendor"], properties: { vendor: { type: "string" } } },
      WebhookEvent: { type: "object", required: ["vendor"], properties: { vendor: { type: "string" } } },
      WebhookHeaderBag: { type: "object", required: ["vendor"], properties: { vendor: { type: "string" } } },
      WebhookHeaders: { type: "object", required: ["vendor"], properties: { vendor: { type: "string" } } },
      WebhookVerificationError: { type: "object", required: ["vendor"], properties: { vendor: { type: "string" } } },
      VerifyWebhookOptions: { type: "object", required: ["vendor"], properties: { vendor: { type: "string" } } },
      AsyncIterableIterator: { type: "object", required: ["vendor"], properties: { vendor: { type: "string" } } },
      AsyncIterable: { type: "object", required: ["vendor"], properties: { vendor: { type: "string" } } },
      IteratorResult: { type: "object", required: ["vendor"], properties: { vendor: { type: "string" } } },
      EventSource: { type: "object", required: ["vendor"], properties: { vendor: { type: "string" } } },
      Exclude: { type: "object", required: ["vendor"], properties: { vendor: { type: "string" } } },
      TypeError: { type: "object", required: ["vendor"], properties: { vendor: { type: "string" } } },
      SyntaxError: { type: "object", required: ["vendor"], properties: { vendor: { type: "string" } } },
      WeakSet: { type: "object", required: ["vendor"], properties: { vendor: { type: "string" } } },
    },
  },
});

function generate(id: string, spec: string): string {
  const dir = mkdtempSync(join(tmpdir(), `lockstep-reserved-${id}-`));
  writeGenerated(dir, generateSurfaces(parseOpenApi(`${id}.json`, spec), { sanitizeIds: true }).files);
  return dir;
}

function assertClean(dir: string, surfaces: string[] = SURFACES): void {
  const errors = strictTypeErrors(dir, surfaces);
  expect(errors, "node types must be installed for this suite").toBeDefined();
  expect(errors, (errors ?? []).map((row) => `${row.file}:${row.line} ${row.message}`).join("\n")).toEqual([]);
}

describe("reserved-name collisions", () => {
  it("renames a resource named `request` so it never shadows the client's request method", () => {
    const dir = generate("request-resource", REQUEST_RESOURCE);
    assertClean(dir);
    // The resource is still reachable under a deterministic renamed accessor.
    const sdk = readFileSync(join(dir, "sdk.ts"), "utf8");
    expect(sdk).toMatch(/\brequest_2\s*:/);
    expect(sdk).toMatch(/this\.request_2\s*=/);
  });

  it("renames Python resources that collide with client lifecycle and raw-response members", () => {
    const spec = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Shadow", version: "1" },
      servers: [{ url: "https://s.example" }],
      paths: {
        "/with_raw_response": {
          get: {
            operationId: "listWithRawResponse",
            tags: ["with_raw_response"],
            responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
          },
        },
        "/close": {
          get: {
            operationId: "listClose",
            tags: ["close"],
            responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
          },
        },
      },
    });
    const dir = generate("py-members", spec);
    const py = readFileSync(join(dir, "sdk.py"), "utf8");
    // The colliding resources stay reachable under deterministic renames.
    expect(py).toMatch(/self\.with_raw_response_2(?:: [A-Za-z_0-9]+)? = /);
    expect(py).toMatch(/self\.close_2(?:: [A-Za-z_0-9]+)? = /);
    // The client's own members survive: raw-response projection and lifecycle close.
    expect(py).toMatch(/self\.with_raw_response(?:: _WithRawResponse)? = _WithRawResponse\(self\)/);
    expect(py).toMatch(/\n    def close\(self\) -> None:/);
  });

  it("renames a vendor schema named `ConflictError` so it never collides with the error taxonomy", () => {
    const dir = generate("conflict-error", CONFLICT_ERROR_SCHEMA);
    assertClean(dir);
    // Both the generated error class and the vendor type survive, under distinct names.
    const sdk = readFileSync(join(dir, "sdk.ts"), "utf8");
    expect(sdk).toMatch(/export class ConflictError extends ApiError/);
    expect(sdk).toMatch(/ConflictErrorSchema/);
  });

  it("renames vendor schemas that collide with ambient Web runtime types", () => {
    const dir = generate("web-runtime", WEB_RUNTIME_SCHEMAS);
    writeFileSync(join(dir, "consumer.ts"), [
      'import { WebRuntimeNamesClient } from "./sdk.ts";',
      "new WebRuntimeNamesClient({ fetch: globalThis.fetch });",
      "",
    ].join("\n"));
    assertClean(dir, [...SURFACES, "webhooks.ts", "consumer.ts"]);
    const sdk = readFileSync(join(dir, "sdk.ts"), "utf8");
    expect(sdk).toMatch(/URLSchema/);
    expect(sdk).toMatch(/BlobSchema/);
    expect(sdk).toMatch(/RequestInfoSchema/);
    expect(sdk).toMatch(/PromiseLikeSchema/);
    expect(sdk).toMatch(/ReadableStreamDefaultReaderSchema/);
    expect(sdk).toMatch(/Uint8ArraySchema/);
    expect(sdk).toMatch(/APIResponseHandleSchema/);
    expect(sdk).toMatch(/WebhookEventSchema/);
    expect(sdk).toMatch(/WebhookHeaderBagSchema/);
    expect(sdk).toMatch(/WebhookHeadersSchema/);
    expect(sdk).toMatch(/WebhookVerificationErrorSchema/);
    expect(sdk).toMatch(/VerifyWebhookOptionsSchema/);
    expect(sdk).toMatch(/AsyncIterableSchema/);
    expect(sdk).toMatch(/AsyncIterableIteratorSchema/);
    expect(sdk).toMatch(/IteratorResultSchema/);
    expect(sdk).toMatch(/ExcludeSchema/);
    expect(sdk).toMatch(/WeakSetSchema/);
  });
});
