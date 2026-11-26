import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { writeGenerated } from "../src/write.js";
import { strictTypeErrors } from "../src/typecheck.js";
import { engineCheck } from "./helpers/engine-check.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Cloudflare class: a paginated success that is a UNION whose error-envelope
// member lacks the items key. The pager's rows read must still compile.
const UNION_PAGE = JSON.stringify({
  openapi: "3.0.3", info: { title: "U", version: "1" }, servers: [{ url: "https://u.example" }],
  paths: { "/logs": { get: {
    operationId: "listLogs",
    parameters: [
      { name: "page", in: "query", schema: { type: "integer" } },
      { name: "per_page", in: "query", schema: { type: "integer" } },
    ],
    responses: { "200": { description: "ok", content: { "application/json": { schema: { oneOf: [
      { type: "object", properties: { errors: { type: "array", items: { type: "object" } } }, required: ["errors"] },
      { type: "object", properties: { result: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } } } },
    ] } } } } },
  } } },
});

// ElevenLabs class: no securityScheme anywhere; the key is a header parameter
// on every operation. The constructor token must flow into that header.
const HEADER_KEY = JSON.stringify({
  openapi: "3.1.0", info: { title: "E", version: "1" }, servers: [{ url: "https://e.example" }],
  paths: {
    "/a": { get: { operationId: "getA", parameters: [{ name: "xi-api-key", in: "header", schema: { type: "string" } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } } } },
    "/b": { get: { operationId: "getB", parameters: [{ name: "xi-api-key", in: "header", schema: { type: "string" } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } } } },
  },
});

describe("customer-run findings stay fixed", () => {
  it("compiles a pager over a union page whose error member lacks the items key", () => {
    const files = generateSurfaces(parseOpenApi("u", UNION_PAGE), { sanitizeIds: true }).files;
    const dir = mkdtempSync(join(tmpdir(), "cf-"));
    writeGenerated(dir, { "sdk.ts": files["sdk.ts"] ?? "" });
    expect(strictTypeErrors(dir, ["sdk.ts"])).toEqual([]);
  });

  it("infers a key-shaped header parameter as the auth when no scheme is declared", () => {
    const ir = parseOpenApi("e", HEADER_KEY);
    expect(ir.authScheme).toEqual({ kind: "apiKey", in: "header", name: "xi-api-key" });
    expect(ir.authRequirements).toEqual([{ schemes: [{ name: "__lockstep_inferred_header", scopes: [] }] }]);
    const sdk = generateSurfaces(ir, { sanitizeIds: true }).files["sdk.ts"] ?? "";
    expect(sdk).toContain('"__lockstep_inferred_header":{"kind":"apiKey","in":"header","name":"xi-api-key"}');
  });
});

// AWS class: two pageable lists in one namespace whose aliases collide after
// sanitizing; the pager names must dedupe or Python gets a repeated kwarg.
const TWIN_LISTS = JSON.stringify({
  openapi: "3.0.3", info: { title: "T", version: "1" }, servers: [{ url: "https://t.example" }],
  paths: {
    "/channels": { get: { operationId: "ListChannels", parameters: [{ name: "next-token", in: "query", schema: { type: "string" } }, { name: "max-results", in: "query", schema: { type: "integer" } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { Channels: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } }, NextToken: { type: "string" } } } } } } } } },
    "/channels/list": { get: { operationId: "ListChannelsModeratedByAppInstanceUser", parameters: [{ name: "next-token", in: "query", schema: { type: "string" } }, { name: "max-results", in: "query", schema: { type: "integer" } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { Channels: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } }, NextToken: { type: "string" } } } } } } } } },
  },
});

// Cloudflare class: two operationIds that sanitize to one Go identifier.
const TWIN_GO_IDS = JSON.stringify({
  openapi: "3.0.3", info: { title: "G", version: "1" }, servers: [{ url: "https://g.example" }],
  paths: {
    "/a/webhooks/{id}": { delete: { operationId: "delete-webhook", responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } } } },
    "/b/webhooks/{id}": { delete: { operationId: "delete_webhook", responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } } } },
  },
});

describe("scale-sweep findings stay fixed", () => {
  it("dedupes pager names so Python namespaces never repeat a kwarg", () => {
    const files = generateSurfaces(parseOpenApi("t", TWIN_LISTS), { sanitizeIds: true }).files;
    const py = files["sdk.py"] ?? "";
    for (const ns of py.split("SimpleNamespace(").slice(1)) {
      const body = ns.split(")")[0] ?? "";
      const names = [...body.matchAll(/(\w+)=/g)].map((m) => m[1]);
      expect(new Set(names).size).toBe(names.length);
    }
  });

  it("dedupes Go method identifiers", () => {
    const files = generateSurfaces(parseOpenApi("g", TWIN_GO_IDS), { sanitizeIds: true }).files;
    const go = Object.entries(files).filter(([name]) => name.startsWith("go/") && name.endsWith(".go")).map(([, text]) => text).join("\n");
    const methods = [...go.matchAll(/func \(s \*(\w+)\) (\w+)\(/g)].map((m) => `${m[1]}.${m[2]}`);
    expect(methods.length).toBe(2);
    expect(new Set(methods).size).toBe(methods.length);
  });
});

// Snake-casing is not injective: list_things and listThings are distinct base
// methods but collapse to one paginate_things. Python would silently keep the
// last def and page the wrong endpoint.
const SNAKE_FOLD = JSON.stringify({
  openapi: "3.0.3", info: { title: "S", version: "1" }, servers: [{ url: "https://s.example" }],
  paths: {
    "/things": { get: { operationId: "list_things", parameters: [{ name: "cursor", in: "query", schema: { type: "string" } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { data: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } }, next_cursor: { type: "string" } } } } } } } } },
    "/things/archived": { get: { operationId: "listThings", parameters: [{ name: "cursor", in: "query", schema: { type: "string" } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { data: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } }, next_cursor: { type: "string" } } } } } } } } },
  },
});

// A success declared only as audio/mpeg must be requested as audio/mpeg by
// every surface, not just TypeScript.
const AUDIO_SUCCESS = JSON.stringify({
  openapi: "3.0.3", info: { title: "A", version: "1" }, servers: [{ url: "https://a.example" }],
  paths: {
    "/speech": { post: { operationId: "createSpeech", requestBody: { content: { "application/json": { schema: { type: "object", properties: { text: { type: "string" } } } } } }, responses: { "200": { description: "ok", content: { "audio/mpeg": { schema: { type: "string", format: "binary" } } } } } } },
  },
});

describe("fable-review findings stay fixed", () => {
  it("keeps snake-folded Python pager defs distinct and paired with their own base method", () => {
    const py = generateSurfaces(parseOpenApi("s", SNAKE_FOLD), { sanitizeIds: true }).files["sdk.py"] ?? "";
    for (const cls of py.split(/\nclass /).slice(1)) {
      // Raw pagers are private (_paginate_*) and carry a return annotation.
      const pagers = [...cls.matchAll(/def (_?paginate_\w+)\(([^)]*)\)[^:\n]*:[\s\S]*?self\.(\w+)\(/g)];
      if (!pagers.length) continue;
      const names = pagers.map((m) => m[1]);
      expect(new Set(names).size).toBe(names.length);
      const bases = pagers.map((m) => m[3]);
      expect(new Set(bases).size).toBe(bases.length);
    }
    expect(py).toMatch(/def _paginate_things\([\s\S]*?self\.listThings\(/);
    expect(py).toMatch(/def _paginate_things_2\([\s\S]*?self\.list_things\(/);
  });

  it("sends the declared non-JSON success media as the Python Accept header", () => {
    const ir = parseOpenApi("a", AUDIO_SUCCESS);
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const py = files["sdk.py"] ?? "";
    expect(py).toContain('accept="audio/mpeg"');
    expect(py).toContain('accept: str = "application/json"');
    expect(files["sdk.ts"] ?? "").toContain('"audio/mpeg"');
  });
});

// CircleCI class: the spec declares Content-Type as a header parameter. Header
// names are case-insensitive on the wire; the declared value must overwrite the
// transport default, never join it into "application/json, application/json".
const HEADER_CASE = JSON.stringify({
  openapi: "3.0.3", info: { title: "H", version: "1" }, servers: [{ url: "https://h.example" }],
  paths: { "/keys": { post: {
    operationId: "createKey",
    parameters: [{ name: "Content-Type", in: "header", required: true, schema: { type: "string", enum: ["application/json"] } }],
    requestBody: { content: { "application/json": { schema: { type: "object", properties: { name: { type: "string" } } } } } },
    responses: { "201": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } } } } },
  } } },
});

describe("declared header casing", () => {
  it("sends one content-type when the spec declares the header with its own casing", async () => {
    const ir = parseOpenApi("h", HEADER_CASE);
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const dir = mkdtempSync(join(tmpdir(), "hc-"));
    writeGenerated(dir, { "sdk.ts": files["sdk.ts"] ?? "" });
    expect(strictTypeErrors(dir, ["sdk.ts"])).toEqual([]);
    const report = await engineCheck(HEADER_CASE);
    expect(report.verdict).toBeDefined();
    expect(report.gating.filter((finding) => finding.subject.startsWith("sdk:")).map((finding) => `${finding.code} ${finding.claim}`)).toEqual([]);
  }, 120000);
});
