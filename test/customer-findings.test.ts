import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { writeGenerated } from "../src/write.js";
import { strictTypeErrors } from "../src/check.js";
import { spawnPython } from "../src/python-floor.js";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** The requests a local server saw, answering each with `reply(path)`. */
async function recorder(reply: (path: string) => { type: string; body: string }): Promise<{ url: string; seen: Array<{ path: string; headers: IncomingHttpHeaders }>; close: () => Promise<void> }> {
  const seen: Array<{ path: string; headers: IncomingHttpHeaders }> = [];
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const path = (req.url ?? "/").split("?")[0]!;
      seen.push({ path, headers: req.headers });
      const answer = reply(path);
      res.writeHead(200, { "content-type": answer.type });
      res.end(answer.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, seen, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

/** Writes a kit and imports its TypeScript SDK client class. */
async function tsKit(files: Record<string, string>): Promise<new (options: Record<string, unknown>) => Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>>> {
  const dir = mkdtempSync(join(tmpdir(), "cf-kit-"));
  writeGenerated(dir, files);
  const mod = (await import(pathToFileURL(join(dir, "sdk", "index.ts")).href)) as Record<string, unknown>;
  const found = Object.entries(mod).find(([name, value]) => name.endsWith("Client") && typeof value === "function");
  if (!found) throw new Error("the kit exports no client class");
  return found[1] as new (options: Record<string, unknown>) => Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>>;
}

/** Runs `body` in Python with `client`, the kit's sync client built on `url`; exits non-zero on a failed assert. */
async function pyKit(files: Record<string, string>, url: string, body: string[]): Promise<{ status: number | null; output: string }> {
  const dir = mkdtempSync(join(tmpdir(), "cf-pykit-"));
  writeGenerated(dir, files);
  const script = [
    "import importlib.util, sys",
    "spec = importlib.util.spec_from_file_location('sdk', sys.argv[1])",
    "sdk = importlib.util.module_from_spec(spec)",
    "sys.modules['sdk'] = sdk",
    "spec.loader.exec_module(sdk)",
    "Client = next(getattr(sdk, name) for name in dir(sdk) if name.endswith('Client') and not name.startswith('Async') and isinstance(getattr(sdk, name), type))",
    "client = Client(base_url=sys.argv[2], api_key='k-1', max_retries=0)",
    ...body,
  ].join("\n");
  const child = spawnPython(["-c", script, join(dir, "sdk.py"), url], { env: { ...process.env } });
  let output = "";
  child.stdout?.on("data", (chunk) => (output += String(chunk)));
  child.stderr?.on("data", (chunk) => (output += String(chunk)));
  const status = await new Promise<number | null>((resolve) => child.on("close", resolve));
  return { status, output };
}

/** The surface-manifest.v2.json operations of a generated kit (the public surface per language). */
function manifestOps(files: Record<string, string>): Array<{ key: string; operationId?: string; python: { path: string[] }; go?: { service: string; method: string } }> {
  return (JSON.parse(files["surface-manifest.v2.json"] ?? "{}") as { operations: Array<{ key: string; operationId?: string; python: { path: string[] }; go?: { service: string; method: string } }> }).operations;
}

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
    // The whole kit: sdk.ts re-exports the native module tree, which the strict compile follows.
    writeGenerated(dir, files);
    expect(strictTypeErrors(dir, ["sdk.ts"])).toEqual([]);
  });

  it("infers a key-shaped header parameter as the auth when no scheme is declared", async () => {
    const ir = parseOpenApi("e", HEADER_KEY);
    expect(ir.authScheme).toEqual({ kind: "apiKey", in: "header", name: "xi-api-key" });
    expect(ir.authRequirements).toEqual([{ schemes: [{ name: "__lockstep_inferred_header", scopes: [] }] }]);
    // The constructor credential goes out in the inferred header, over a real socket.
    const Client = await tsKit(generateSurfaces(ir, { sanitizeIds: true }).files);
    const server = await recorder(() => ({ type: "application/json", body: "{}" }));
    try {
      await new Client({ baseUrl: server.url, apiKey: "k-1", maxRetries: 0 }).a!.get!();
      expect(server.seen.map((row) => row.headers["xi-api-key"])).toEqual(["k-1"]);
    } finally {
      await server.close();
    }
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
    // The native kit has no SimpleNamespace of pagers: each list is its own Python method, and no two share a name.
    const paths = manifestOps(files).map((op) => op.python.path.join("."));
    expect(paths).toHaveLength(2);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("dedupes Go method identifiers", () => {
    const files = generateSurfaces(parseOpenApi("g", TWIN_GO_IDS), { sanitizeIds: true }).files;
    // The Go method each operation is reached by, from the kit's surface manifest.
    const methods = manifestOps(files).map((op) => `${op.go?.service}.${op.go?.method}`);
    expect(methods).toHaveLength(2);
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
  it("keeps snake-folded Python pager defs distinct and paired with their own base method", async () => {
    const files = generateSurfaces(parseOpenApi("s", SNAKE_FOLD), { sanitizeIds: true }).files;
    // Two distinct Python methods, each walking its own endpoint.
    const paths = manifestOps(files).map((op) => [op.key, op.python.path.join(".")] as const);
    expect(new Set(paths.map(([, path]) => path)).size).toBe(2);
    const server = await recorder(() => ({ type: "application/json", body: JSON.stringify({ data: [{ id: "t1" }], next_cursor: null }) }));
    try {
      const calls = paths.map(([key, path]) => `assert [row.id for row in client.${path}()] == ['t1'], ${JSON.stringify(key)}`);
      const run = await pyKit(files, server.url, calls);
      expect(run.status, run.output).toBe(0);
      expect(server.seen.map((row) => row.path)).toEqual(paths.map(([key]) => key.split(" ")[1]));
    } finally {
      await server.close();
    }
  }, 60_000);

  it("sends the declared non-JSON success media as the Python Accept header", async () => {
    const ir = parseOpenApi("a", AUDIO_SUCCESS);
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const server = await recorder(() => ({ type: "audio/mpeg", body: "ID3" }));
    try {
      const run = await pyKit(files, server.url, ["client.speech.create(text='hi')"]);
      expect(run.status, run.output).toBe(0);
      const Client = await tsKit(files);
      await new Client({ baseUrl: server.url, apiKey: "k-1", maxRetries: 0 }).speech!.create!({ text: "hi" });
      expect(server.seen.map((row) => row.headers.accept)).toEqual(["audio/mpeg", "audio/mpeg"]);
    } finally {
      await server.close();
    }
  }, 60_000);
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
    writeGenerated(dir, files);
    expect(strictTypeErrors(dir, ["sdk.ts"])).toEqual([]);
    const report = await (await import("../src/check.js")).runLocalCheck(ir, { limit: 5, files });
    expect(report.claims.find((claim) => claim.id === "1")?.ok).toBe(true);
  }, 120000);
});
