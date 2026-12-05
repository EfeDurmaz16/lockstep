import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { strictTypeErrors } from "../src/typecheck.js";
import { viewKit, specView } from "./helpers/kit-gen.js";
import { writeGenerated } from "../src/write.js";
import { contractTypeNames, manifestOperations, pyProbe, tsProbe } from "./helpers/kit-probe.js";

// The kit CLI and MCP server modules (agent/), which import the SDK, compile beside it.
const SURFACES = ["sdk.ts", "agent/cli.ts", "agent/mcp-server.ts"];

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

// Design 6.8 class (b): names through surface-manifest.v2.json and surface-contract.json, and the kit itself
// through strict tsc over a consumer and through importing the Python package.
function generate(id: string, spec: string): { dir: string; files: Record<string, string> } {
  const dir = mkdtempSync(join(tmpdir(), `lockstep-reserved-${id}-`));
  const files = viewKit(specView(`${id}.json`, spec), { sanitizeIds: true }).files;
  writeGenerated(dir, files);
  return { dir, files };
}

function resources(files: Record<string, string>, target: "ts" | "python"): string[] {
  return manifestOperations(files).map((operation) => operation[target]?.path[0] ?? "");
}

function assertClean(dir: string, surfaces: string[] = SURFACES): void {
  const errors = strictTypeErrors(dir, surfaces);
  expect(errors, "node types must be installed for this suite").toBeDefined();
  expect(errors, (errors ?? []).map((row) => `${row.file}:${row.line} ${row.message}`).join("\n")).toEqual([]);
}

describe("reserved-name collisions", () => {
  it("renames a resource named `request` so it never shadows the client's request method", () => {
    const { dir, files } = generate("request-resource", REQUEST_RESOURCE);
    assertClean(dir);
    // The resource is still reachable under a deterministic renamed accessor, and request stays the method.
    expect(resources(files, "ts")).toEqual(["request_2"]);
    expect(tsProbe(dir, `import { ReqClient } from "./sdk/index.ts";
const client = new ReqClient({ apiKey: "k" });
export const resource = client.request_2.create;
export const escape: Promise<unknown> = client.request("GET", "/request");
`)).toEqual([]);
  });

  it("renames Python resources that collide with client lifecycle and raw-response members", async () => {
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
    const { dir, files } = generate("py-members", spec);
    // The colliding resources stay reachable under deterministic renames.
    expect(resources(files, "python").sort()).toEqual(["close_2", "with_raw_response_2"]);
    // The client's own members survive: raw-response projection and lifecycle close.
    const members = await pyProbe(dir, `import json
from shadow import ShadowClient
client = ShadowClient(api_key="k")
print(json.dumps({
    "close": callable(client.close) and not hasattr(client.close, "list"),
    "raw": type(client.with_raw_response).__name__,
    "close_2": hasattr(client.close_2, "list"),
    "with_raw_response_2": hasattr(client.with_raw_response_2, "list"),
}))
`);
    expect(members).toEqual({ close: true, raw: "WithRawResponse", close_2: true, with_raw_response_2: true });
  });

  it("renames a vendor schema named `ConflictError` so it never collides with the error taxonomy", () => {
    const { dir, files } = generate("conflict-error", CONFLICT_ERROR_SCHEMA);
    assertClean(dir);
    // Both the generated error class and the vendor type survive, under distinct names.
    expect(contractTypeNames(files, "ts")).toContain("ConflictErrorSchema");
    expect(tsProbe(dir, `import { ApiError, ConflictError, type ConflictErrorSchema } from "./sdk/index.ts";
export const taxonomy: typeof ApiError = ConflictError;
export const vendor: ConflictErrorSchema = { type: "t", status: 409, message: "m" };
`)).toEqual([]);
  });

  it("renames vendor schemas that collide with ambient Web runtime types", () => {
    const { dir, files } = generate("web-runtime", WEB_RUNTIME_SCHEMAS);
    writeFileSync(join(dir, "consumer.ts"), [
      'import { WebRuntimeNamesClient } from "./sdk.ts";',
      "new WebRuntimeNamesClient({ fetch: globalThis.fetch });",
      "",
    ].join("\n"));
    assertClean(dir, [...SURFACES, "webhooks.ts", "consumer.ts"]);
    const names = contractTypeNames(files, "ts");
    for (const name of [
      "URLSchema", "BlobSchema", "RequestInfoSchema", "PromiseLikeSchema", "ReadableStreamDefaultReaderSchema", "Uint8ArraySchema",
      "APIResponseHandleSchema", "WebhookEventSchema", "WebhookHeaderBagSchema", "WebhookHeadersSchema", "WebhookVerificationErrorSchema",
      "VerifyWebhookOptionsSchema", "AsyncIterableSchema", "AsyncIterableIteratorSchema", "IteratorResultSchema", "ExcludeSchema", "WeakSetSchema",
    ]) expect(names).toContain(name);
    // The renamed vendor types are exported beside the Web globals they would have shadowed.
    expect(tsProbe(dir, `import type { URLSchema, BlobSchema, Uint8ArraySchema } from "./sdk/index.ts";
export const url: URL = new URL("https://x.example");
export const blob: Blob = new Blob([]);
export type Vendor = [URLSchema, BlobSchema, Uint8ArraySchema];
`)).toEqual([]);
  });
});
