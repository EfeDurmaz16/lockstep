import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generateSurfaces, graphOf, parseOpenApi } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { kitIdentity } from "../src/client/identity.js";
import { compileTsSdkModules, linkTsSdkModules, splitMarkedTsSdk } from "../src/ts-sdk-modules.js";
import { strictTypeErrors } from "../src/typecheck.js";
import { writeGenerated } from "../src/write.js";

/**
 * The TypeScript SDK as a module tree, driven over real HTTP against a scripted
 * local server. Nothing here replaces fetch: the bytes on the socket are the oracle.
 */

const AUDIO = [0xff, 0xfb, 0x90, 0x00, 0x80, 0xc3];

function probeSpec(): string {
  const item = { type: "object", required: ["id"], properties: { id: { type: "string" }, name: { type: "string" } } };
  return JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Acme Billing API", version: "2.1.0" },
    servers: [{ url: "https://api.acme.test" }],
    security: [{ bearer: [] }],
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
      schemas: {
        Item: item,
        ItemPage: {
          type: "object",
          required: ["data"],
          properties: { data: { type: "array", items: { $ref: "#/components/schemas/Item" } }, next_cursor: { type: "string", nullable: true } },
        },
        NewCharge: { type: "object", required: ["amount", "currency"], properties: { amount: { type: "integer" }, currency: { type: "string" } } },
        Charge: { type: "object", required: ["id"], properties: { id: { type: "string" } } },
      },
    },
    paths: {
      "/v1/items": {
        get: {
          operationId: "listItems",
          tags: ["items"],
          parameters: [
            { name: "cursor", in: "query", schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer" } },
          ],
          responses: { "200": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/ItemPage" } } } } },
        },
      },
      "/v1/items/{id}": {
        get: {
          operationId: "getItem",
          tags: ["items"],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/Item" } } } } },
        },
      },
      "/v1/charges": {
        post: {
          operationId: "createCharge",
          tags: ["charges"],
          parameters: [{ name: "Idempotency-Key", in: "header", schema: { type: "string" } }],
          requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/NewCharge" } } } },
          responses: { "201": { description: "created", content: { "application/json": { schema: { $ref: "#/components/schemas/Charge" } } } } },
        },
      },
      "/v1/audio/{id}": {
        get: {
          operationId: "getAudio",
          tags: ["audio"],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "ok", content: { "audio/mpeg": { schema: { type: "string", format: "binary" } } } } },
        },
      },
    },
  });
}

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
}

type Handler = (request: IncomingMessage, response: ServerResponse, count: number) => void;

const api = parseOpenApi("acme.json", probeSpec());
const files = generateSurfaces(api).files;
const sdkFiles = Object.keys(files).filter((path) => path.startsWith("sdk/") && path.endsWith(".ts"));

let dir = "";
let server: Server;
let baseUrl = "";
let seen: Seen[] = [];
let handler: Handler = (_request, response) => { response.writeHead(500).end(); };

type Loaded = Record<string, unknown>;
type Ctor = new (...args: unknown[]) => Record<string, any>;

async function load(rel: string): Promise<Loaded> {
  return await import(pathToFileURL(join(dir, rel)).href) as Loaded;
}

function classEnding(module: Loaded, suffix: string): Ctor {
  const name = Object.keys(module).find((key) => key.endsWith(suffix) && typeof module[key] === "function");
  if (!name) throw new Error(`no export ending in ${suffix}`);
  return module[name] as Ctor;
}

const instant = { retryPolicy: { sleep: async () => {} } };

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "lockstep-ts-modules-"));
  writeGenerated(dir, Object.fromEntries(Object.entries(files).filter(([path]) => path.startsWith("dist/") || path.startsWith("sdk") || path === "package.json")));
  server = createServer((request, response) => {
    seen.push({ method: request.method ?? "", url: request.url ?? "", headers: request.headers });
    request.resume();
    request.on("end", () => handler(request, response, seen.length));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((done) => server.close(() => done()));
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  seen = [];
});

function json(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
}

describe("module layout", () => {
  it("writes one module per resource, and no resource module imports another resource", () => {
    expect(sdkFiles).toEqual(expect.arrayContaining([
      "sdk/index.ts", "sdk/client.ts", "sdk/types.ts", "sdk/core/client.ts", "sdk/core/errors.ts",
      "sdk/resources/items.ts", "sdk/resources/charges.ts", "sdk/resources/audio.ts",
    ]));
    for (const path of sdkFiles.filter((name) => name.startsWith("sdk/resources/"))) {
      expect(files[path], path).not.toMatch(/from "\.\/[^"]+"/);
      expect(files[path], path).not.toContain("../client.ts");
    }
  });

  it("exports from the index exactly what the single file exports", () => {
    const exported = (source: string): string[] => [...source.matchAll(/^export (?:declare )?(?:abstract )?(?:async )?(?:class|interface|type|const|function\*?|enum) ([A-Za-z_$][\w$]*)/gm)].map((hit) => hit[1]!);
    const single = [...new Set(exported(files["sdk.ts"] ?? ""))].sort();
    const index = [...(files["sdk/index.ts"] ?? "").matchAll(/(?:type )?([A-Za-z_$][\w$]*)(?=[,}]| })/g)].map((hit) => hit[1]!).filter((name) => name !== "from" && name !== "export");
    expect([...new Set(index)].sort()).toEqual(single);
  });

  it("strict-compiles as a module tree", () => {
    const errors = strictTypeErrors(dir, ["sdk/index.ts"]);
    expect(errors).toEqual([]);
  });

  it("declares no any in the compiled module types", () => {
    const leaks = Object.entries(files)
      .filter(([path]) => path.startsWith("dist/sdk/") && path.endsWith(".d.mts"))
      .flatMap(([path, text]) => text.split("\n").filter((line) => /(?:[:<|(,]\s*)any\b/.test(line)).map((line) => `${path}: ${line.trim()}`));
    expect(leaks).toEqual([]);
  });

  it("refuses to compile a module whose declaration would degrade to any", () => {
    expect(() => compileTsSdkModules({ "sdk/core/names.ts": "export const NAMES = new Set([\"a\"]);\n" })).toThrow(/NAMES[^\n]*any/);
    expect(compileTsSdkModules({ "sdk/core/names.ts": "/** Matches any name. */\nexport const NAMES: Set<string> = new Set([\"a\"]);\n" })["dist/sdk/core/names.d.mts"]).toContain("Set<string>");
  });

  it("refuses two modules that declare the same name", () => {
    const sections = splitMarkedTsSdk("//@@module a.ts\nexport const shared = 1;\n//@@module b.ts\nconst shared = 2;\n", "//@@module ");
    expect(() => linkTsSdkModules(sections)).toThrow(/both declare shared/);
  });

  it("imports a type with import type and never imports a name only a comment mentions", () => {
    const linked = linkTsSdkModules(splitMarkedTsSdk(
      "//@@module types.ts\nexport interface Row { id: string }\nexport const LIMIT = 1;\n//@@module use.ts\n// LIMIT is only named in this comment\nexport function first(rows: Row[]): Row | undefined { return rows[0]; }\n",
      "//@@module ",
    ));
    const use = linked.find((module) => module.path === "use.ts")!.source;
    expect(use).toContain('import { type Row } from "./types.ts";');
    expect(use).not.toMatch(/import \{[^}]*LIMIT/);
  });

  it("keeps the generator's name out of the shipped SDK", () => {
    for (const path of ["sdk.ts", ...sdkFiles, ...Object.keys(files).filter((name) => name.startsWith("dist/sdk"))]) {
      expect(files[path], path).not.toContain("LOCKSTEP_");
      expect(files[path], path).not.toContain("lockstep-generated");
    }
    expect(kitIdentity(graphOf(api)).envPrefix).toBe("ACME_BILLING");
    expect(files["sdk/core/options.ts"]).toContain('const API_KEY_ENV = "ACME_BILLING_API_KEY";');
    expect(files["sdk/core/options.ts"]).toContain('const BASE_URL_ENV = "ACME_BILLING_BASE_URL";');
  });

  it("derives the env prefix from the title's words without splitting a brand word", () => {
    // The rule lives in the kit identity now (src/client/identity.ts), the one every surface reads.
    const named = (title: string): string => kitIdentity(graphOf(parseOpenApi("t.json", JSON.stringify({ openapi: "3.0.3", info: { title, version: "1" }, paths: {} })))).envPrefix;
    expect(named("OpenAI API")).toBe("OPENAI");
    expect(named("ElevenLabs API Documentation")).toBe("ELEVENLABS");
    expect(named("GitHub v3 REST API")).toBe("GITHUB");
    expect(named("Acme Billing API")).toBe("ACME_BILLING");
  });

  it("tells the README reader which env names the SDK reads", () => {
    expect(files["README.md"]).toContain("`ACME_BILLING_API_KEY`");
    expect(files["README.md"]).toContain("`ACME_BILLING_BASE_URL`");
  });

  it("never emits a placeholder example", () => {
    expect(files["sdk.ts"]).not.toContain("{ ... }");
    // #95 writes the hover example from the shared synthesizer, the call the README shows.
    expect(files["sdk/resources/charges.ts"]).toContain('await client.charges.create({ amount: 2000, currency: "USD" })');
  });
});

describe("one resource over the core, on the wire", () => {
  async function items(options: Record<string, unknown> = {}): Promise<Record<string, any>> {
    const Core = classEnding(await load("dist/sdk/core/client.mjs"), "Core");
    const Items = classEnding(await load("dist/sdk/resources/items.mjs"), "Resource");
    return new Items(new Core({ baseUrl, apiKey: "test-key", ...instant, ...options }));
  }

  it("iterating a list call walks every page and fetches no page twice", async () => {
    handler = (request, response) => {
      const cursor = new URL(request.url ?? "", baseUrl).searchParams.get("cursor");
      json(response, 200, cursor === "p2" ? { data: [{ id: "c" }], next_cursor: null } : { data: [{ id: "a" }, { id: "b" }], next_cursor: "p2" });
    };
    const resource = await items();
    const ids: string[] = [];
    for await (const row of resource.list({ limit: 2 })) ids.push(row.id);
    expect(ids).toEqual(["a", "b", "c"]);
    expect(seen.map((request) => request.url)).toEqual(["/v1/items?limit=2", "/v1/items?limit=2&cursor=p2"]);
  });

  it("pages() yields one page object per request and stops paying when the loop breaks", async () => {
    handler = (request, response) => {
      const cursor = new URL(request.url ?? "", baseUrl).searchParams.get("cursor");
      json(response, 200, cursor === "p2" ? { data: [{ id: "c" }], next_cursor: "p3" } : { data: [{ id: "a" }, { id: "b" }], next_cursor: "p2" });
    };
    const resource = await items();
    const pages: Array<{ cursor: unknown; ids: string[] }> = [];
    for await (const page of resource.list().pages()) {
      pages.push({ cursor: page.data.next_cursor, ids: page.items.map((row: { id: string }) => row.id) });
      if (pages.length === 2) break;
    }
    expect(pages).toEqual([{ cursor: "p2", ids: ["a", "b"] }, { cursor: "p3", ids: ["c"] }]);
    // The server offered a third page. Breaking out of the loop must not fetch it.
    expect(seen.map((request) => request.url)).toEqual(["/v1/items", "/v1/items?cursor=p2"]);
  });

  it("awaiting a list call sends one request and returns the first page", async () => {
    handler = (_request, response) => json(response, 200, { data: [{ id: "a" }], next_cursor: "p2" });
    const page = await (await items()).list();
    expect(page.next_cursor).toBe("p2");
    expect(seen).toHaveLength(1);
  });

  it("sends the configured key and the package user agent, and reads the key from the branded env var", async () => {
    handler = (_request, response) => json(response, 200, { id: "i1" });
    await (await items()).get("i1");
    expect(seen[0]?.headers.authorization).toBe("Bearer test-key");
    const pkg = JSON.parse(files["package.json"] ?? "{}") as { name: string; version: string };
    expect(seen[0]?.headers["user-agent"]).toBe(`${pkg.name}/${pkg.version}`);

    process.env.ACME_BILLING_API_KEY = "from-env";
    try {
      await (await items({ apiKey: undefined })).get("i1");
    } finally {
      delete process.env.ACME_BILLING_API_KEY;
    }
    expect(seen[1]?.headers.authorization).toBe("Bearer from-env");
  });

  it("refuses a dot-segment path parameter before anything is sent", async () => {
    const resource = await items();
    await expect(resource.get("..")).rejects.toThrow(/dot segment/);
    await expect(resource.get(".")).rejects.toThrow(/dot segment/);
    expect(seen).toHaveLength(0);
  });

  it("refuses an empty, null or undefined path parameter before anything is sent", async () => {
    const resource = await items();
    for (const value of ["", null, undefined]) {
      expect(() => resource.get(value), String(value)).toThrow(TypeError);
    }
    expect(() => resource.get("")).toThrow(/path parameter cannot be empty/);
    expect(seen).toHaveLength(0);
  });

  it("carries the request id from request-id, marks a 503 retryable, and obeys x-should-retry: false", async () => {
    handler = (_request, response) => json(response, 503, { error: { message: "down" } }, { "request-id": "req_9", "x-should-retry": "false" });
    const error = await (await items()).get("i1").then(() => undefined, (cause: unknown) => cause as Record<string, any>);
    expect(error?.name).toBe("InternalServerError");
    expect(error?.requestId).toBe("req_9");
    // The server said not to retry, the client did not, and the error says the same.
    expect(error?.retryable).toBe(false);
    expect(JSON.parse(JSON.stringify(error))).toMatchObject({ status: 503, requestId: "req_9", retryable: false });
    expect(seen).toHaveLength(1);
  });

  it("merges headers in withOptions, lets a request drop the credential, and swaps fetch for a transport", async () => {
    handler = (_request, response) => json(response, 200, { id: "i1" });
    const Core = classEnding(await load("dist/sdk/core/client.mjs"), "Core");
    const Items = classEnding(await load("dist/sdk/resources/items.mjs"), "Resource");
    const core = new Core({ baseUrl, apiKey: "k", headers: { "x-team": "a" }, fetch: globalThis.fetch }) as Record<string, any>;
    await new Items(core.withOptions({ headers: { "x-trace": "t1" } })).get("i1");
    expect(seen[0]?.headers).toMatchObject({ "x-team": "a", "x-trace": "t1" });

    await new Items(core).get("i1", { headers: { authorization: undefined } });
    expect(seen[1]?.headers.authorization).toBeUndefined();

    const sent: string[] = [];
    const transport = { send: async (request: Request) => { sent.push(request.url); return fetch(request); } };
    await new Items(core.withOptions({ transport })).get("i1");
    expect(sent).toEqual([`${baseUrl}/v1/items/i1`]);
  });

  it("retries a GET on 503 and counts the retry on the wire", async () => {
    handler = (_request, response, count) => (count === 1 ? json(response, 503, {}) : json(response, 200, { id: "i1" }));
    await (await items()).get("i1");
    expect(seen.map((request) => request.headers["x-retry-count"])).toEqual([undefined, "1"]);
  });

  it("sends per-request headers and query, and withOptions leaves the original client alone", async () => {
    handler = (_request, response) => json(response, 200, { id: "i1" });
    const Core = classEnding(await load("dist/sdk/core/client.mjs"), "Core");
    const Items = classEnding(await load("dist/sdk/resources/items.mjs"), "Resource");
    const core = new Core({ baseUrl, apiKey: "tenant-a" });
    const other = (core as Record<string, any>).withOptions({ apiKey: "tenant-b" });
    await new Items(core).get("i1", { headers: { "x-trace": "t1" }, query: { expand: "owner" } });
    await new Items(other).get("i1");
    expect(seen[0]?.headers["x-trace"]).toBe("t1");
    expect(seen[0]?.url).toBe("/v1/items/i1?expand=owner");
    expect(seen.map((request) => request.headers.authorization)).toEqual(["Bearer tenant-a", "Bearer tenant-b"]);
  });

  it("call() reaches an undeclared path with auth and typed errors", async () => {
    handler = (_request, response) => json(response, 404, { error: { message: "nope" } });
    const Core = classEnding(await load("dist/sdk/core/client.mjs"), "Core");
    const core = new Core({ baseUrl, apiKey: "test-key" }) as Record<string, any>;
    const error = await core.call("POST", "/v1/not-in-the-spec", { body: { a: 1 } }).then(() => undefined, (cause: unknown) => cause as Record<string, any>);
    expect(error?.name).toBe("NotFoundError");
    expect(seen[0]).toMatchObject({ method: "POST", url: "/v1/not-in-the-spec" });
    expect(seen[0]?.headers.authorization).toBe("Bearer test-key");
  });
});

describe("writes, bytes and error identity", () => {
  it("reuses the caller's idempotency key on the retry and never invents one", async () => {
    handler = (_request, response, count) => (count === 1 ? json(response, 503, {}) : json(response, 201, { id: "ch_1" }));
    const Core = classEnding(await load("dist/sdk/core/client.mjs"), "Core");
    const Charges = classEnding(await load("dist/sdk/resources/charges.mjs"), "Resource");
    const charges = new Charges(new Core({ baseUrl, apiKey: "k", ...instant }));
    const charge = await charges.create({ amount: 5, currency: "usd" }, undefined, { idempotencyKey: "order-42" });
    expect(charge.id).toBe("ch_1");
    expect(seen.map((request) => request.headers["idempotency-key"])).toEqual(["order-42", "order-42"]);

    // DECISIONS.md, 2026-08-25: a key is the caller's. Without one the write goes out once, keyless.
    seen = [];
    handler = (_request, response) => json(response, 503, {});
    await expect(charges.create({ amount: 5, currency: "usd" })).rejects.toMatchObject({ status: 503 });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.headers["idempotency-key"]).toBeUndefined();
    expect(files["sdk.ts"]).not.toMatch(/randomUUID/);
  });

  it("returns binary bodies as bytes, never as decoded text", async () => {
    handler = (_request, response) => { response.writeHead(200, { "content-type": "audio/mpeg" }).end(Buffer.from(AUDIO)); };
    const Core = classEnding(await load("dist/sdk/core/client.mjs"), "Core");
    const Audio = classEnding(await load("dist/sdk/resources/audio.mjs"), "Resource");
    const response = await new Audio(new Core({ baseUrl, apiKey: "k" })).get("a1");
    expect(response).toBeInstanceOf(Response);
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual(AUDIO);
    expect(seen[0]?.headers.accept).toBe("audio/mpeg");
    expect(files["sdk/resources/audio.ts"]).toMatch(/get\(id: string, opts\?: RequestOptions\): APIPromise<Response> \{/);
  });

  it("recognises an error thrown by the CJS build from the ESM build", async () => {
    handler = (_request, response) => json(response, 404, {});
    const esm = await load("dist/sdk.mjs");
    const cjs = createRequire(import.meta.url)(join(dir, "dist/sdk.cjs")) as Loaded;
    const Client = classEnding(cjs, "Client");
    const error = await new Client({ baseUrl, apiKey: "k" }).items.get("i1").then(() => undefined, (cause: unknown) => cause);
    const EsmApiError = esm.ApiError as { isInstance(value: unknown): boolean } & (new () => unknown);
    const EsmNotFound = esm.NotFoundError as { isInstance(value: unknown): boolean };
    const EsmRateLimit = esm.RateLimitError as { isInstance(value: unknown): boolean };
    expect(error instanceof EsmApiError).toBe(false);
    expect(EsmApiError.isInstance(error)).toBe(true);
    expect(EsmNotFound.isInstance(error)).toBe(true);
    expect(EsmRateLimit.isInstance(error)).toBe(false);
  });
});

describe("package subpaths", () => {
  it("resolves the core and one resource by package name from an ESM and from a CJS caller", () => {
    const name = (JSON.parse(files["package.json"] ?? "{}") as { name: string }).name;
    const consumer = mkdtempSync(join(tmpdir(), "lockstep-ts-consumer-"));
    try {
      mkdirSync(join(consumer, "node_modules"));
      symlinkSync(dir, join(consumer, "node_modules", name), "dir");
      const probe = (source: string, flag: string): string =>
        execFileSync(process.execPath, [flag, "-e", source], { cwd: consumer, encoding: "utf8" }).trim();
      const esm = probe(
        `import { VERSION } from "${name}"; import * as core from "${name}/core"; import * as items from "${name}/resources/items"; import * as tree from "${name}/modules";
         console.log([VERSION, Object.keys(core).some((key) => key.endsWith("Core")), Object.keys(items).join(), typeof tree.ApiError].join(" "));`,
        "--input-type=module",
      );
      expect(esm).toBe("2.1.0 true ItemsResource function");
      const cjs = probe(
        `const root = require("${name}"); const core = require("${name}/core"); const items = require("${name}/resources/items");
         console.log([root.VERSION, Object.keys(core).some((key) => key.endsWith("Core")), Object.keys(items).join()].join(" "));`,
        "--input-type=commonjs",
      );
      expect(cjs).toBe("2.1.0 true ItemsResource");
    } finally {
      rmSync(consumer, { recursive: true, force: true });
    }
  });
});

describe("one package graph for ESM callers", () => {
  const name = (JSON.parse(files["package.json"] ?? "{}") as { name: string }).name;
  let consumer = "";

  beforeAll(() => {
    consumer = mkdtempSync(join(tmpdir(), "lockstep-ts-graph-"));
    mkdirSync(join(consumer, "node_modules"));
    symlinkSync(dir, join(consumer, "node_modules", name), "dir");
  });

  afterAll(() => {
    rmSync(consumer, { recursive: true, force: true });
  });

  it("throws, from a subpath resource, an error that is instanceof the root package's classes", async () => {
    handler = (_request, response) => json(response, 404, { error: { message: "nope" } });
    const script = `import { ApiError, NotFoundError } from "${name}";
import * as core from "${name}/core";
import { ItemsResource } from "${name}/resources/items";
const Core = Object.values(core).find((value) => typeof value === "function" && value.name.endsWith("Core"));
const error = await new ItemsResource(new Core({ baseUrl: ${JSON.stringify(baseUrl)}, apiKey: "k", maxRetries: 0 })).get("i1").then(() => undefined, (cause) => cause);
console.log([error instanceof NotFoundError, error instanceof ApiError, core.NotFoundError === NotFoundError, core.ApiError === ApiError].join(" "));`;
    // Asynchronous: the scripted server answers from this process.
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { cwd: consumer, encoding: "utf8" });
    expect(stdout.trim()).toBe("true true true true");
  });

  it("type-checks a root client passed to a subpath resource, with errors and options from the core", () => {
    writeFileSync(join(consumer, "use.mts"), `import { ${clientClassName(api)} } from "${name}";
import { ItemsResource } from "${name}/resources/items";
import { NotFoundError, type RequestOptions } from "${name}/core";
const items = new ItemsResource(new ${clientClassName(api)}({ apiKey: "k" }));
const opts: RequestOptions = { maxRetries: 1 };
export const probe = [items, opts, NotFoundError.isInstance];
`);
    expect(strictTypeErrors(consumer, ["use.mts"])).toEqual([]);
  });
});

describe("pager over a required cursor parameter", () => {
  it("strict-compiles when the cursor is a required query parameter (Vercel aggregatePageviews)", () => {
    const path = resolve("test/fixtures/ts-sdk/vercel-required-cursor.json");
    const vercel = parseOpenApi(path, readFileSync(path, "utf8"));
    const out = mkdtempSync(join(tmpdir(), "lockstep-ts-vercel-"));
    try {
      writeGenerated(out, generateSurfaces(vercel).files);
      expect(strictTypeErrors(out, ["sdk.ts", "sdk/index.ts"])).toEqual([]);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});

describe("what the spec does not make the caller pass or read", () => {
  // The ElevenLabs shape: no security scheme, the key declared as a header parameter on every operation.
  const keyed = (extra: Record<string, unknown> = {}): string => JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Voice API", version: "1.0.0" },
    servers: [{ url: "https://api.voice.test" }],
    paths: {
      "/v1/voices/{id}": {
        delete: {
          operationId: "deleteVoice",
          tags: ["voices"],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "xi-api-key", in: "header", schema: { type: "string" } },
          ],
          responses: { "200": { description: "deleted" } },
        },
        get: {
          operationId: "getVoice",
          tags: ["voices"],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "xi-api-key", in: "header", schema: { type: "string" } },
            { name: "safety-identifier", in: "header", schema: { type: "string" } },
          ],
          responses: { "200": { description: "ok", content: { "application/json": { schema: {} } } } },
        },
        ...extra,
      },
    },
  });
  const voices = (generateSurfaces(parseOpenApi("voice.json", keyed())).files["sdk/resources/voices.ts"] ?? "");

  it("keeps the API-key header out of every method signature and keeps a real header parameter", () => {
    expect(voices).not.toContain("xi-api-key");
    expect(voices).toMatch(/^  get\(id: string, headers\?: \{ "safety-identifier"\?: [^}]+\}, opts\?: RequestOptions\)/m);
    expect(voices).toMatch(/^  delete_?\(id: string, opts\?: RequestOptions\)/m);
  });

  it("still sends the key from client config for those operations", () => {
    const ir = parseOpenApi("voice.json", keyed());
    const scheme = Object.values(ir.authSchemes ?? {})[0];
    expect(scheme).toMatchObject({ kind: "apiKey", in: "header", name: "xi-api-key" });
    for (const op of ir.resources.flatMap((resource) => resource.operations)) {
      expect(op.headerParams.map((param) => param.name)).not.toContain("xi-api-key");
      expect(op.authRequirements?.[0]?.schemes.map((row) => ir.authSchemes?.[row.name]?.name)).toEqual(["xi-api-key"]);
    }
  });

  it("keeps a header parameter that only shares the key's name on an operation that is not secured by it", () => {
    const spec = JSON.parse(keyed()) as { paths: Record<string, Record<string, { security?: unknown[] }>>; components?: unknown; security?: unknown };
    spec.components = { securitySchemes: { key: { type: "apiKey", in: "header", name: "xi-api-key" } } };
    spec.security = [{ key: [] }];
    spec.paths["/v1/voices/{id}"]!.get!.security = [];
    const ir = parseOpenApi("voice.json", JSON.stringify(spec));
    const byId = new Map(ir.resources.flatMap((resource) => resource.operations).map((op) => [op.id, op]));
    expect(byId.get("getVoice")?.headerParams.map((param) => param.name)).toContain("xi-api-key");
    expect(byId.get("deleteVoice")?.headerParams.map((param) => param.name)).not.toContain("xi-api-key");
  });

  it("types a write with no content as void, and an untyped JSON body as unknown", () => {
    expect(voices).toMatch(/^  delete_?\(id: string, opts\?: RequestOptions\): APIPromise<void>/m);
    expect(voices).toMatch(/^  get\(.*\): APIPromise<unknown>/m);
  });

  it("keeps a GET with an undocumented body unknown, not void", () => {
    const parsed = JSON.parse(keyed()) as { paths: Record<string, Record<string, unknown>> };
    parsed.paths["/v1/voices"] = { get: { operationId: "listVoices", tags: ["voices"], responses: { "200": { description: "ok" } } } };
    const text = generateSurfaces(parseOpenApi("voice.json", JSON.stringify(parsed))).files["sdk/resources/voices.ts"] ?? "";
    expect(text).toMatch(/\(opts\?: RequestOptions\): APIPromise<unknown> \{\n[^\n]*method: "GET", path: "\/v1\/voices"/);
  });

  it("types a 204 as void", () => {
    const spec = keyed({ put: { operationId: "touchVoice", tags: ["voices"], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "204": { description: "done" } } } });
    const text = generateSurfaces(parseOpenApi("voice.json", spec)).files["sdk/resources/voices.ts"] ?? "";
    expect(text).toMatch(/\(id: string, opts\?: RequestOptions\): APIPromise<void> \{\n[^\n]*method: "PUT"/);
  });
});

describe("a stream event is typed from the event-stream schema", () => {
  // The OpenAI shape: one 200 carries a JSON body and an event stream, each with its own schema.
  const spec = JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Chat API", version: "1.0.0" },
    servers: [{ url: "https://api.chat.test" }],
    components: {
      schemas: {
        Completion: { type: "object", required: ["id", "choices"], properties: { id: { type: "string" }, choices: { type: "array", items: { type: "object", properties: { message: { type: "object", properties: { content: { type: "string" } } } } } } } },
        Chunk: { type: "object", required: ["id"], properties: { id: { type: "string" }, delta: { type: "string" } } },
      },
    },
    paths: {
      "/v1/chat": {
        post: {
          operationId: "createChat",
          tags: ["chat"],
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { prompt: { type: "string" } } } } } },
          responses: {
            "200": {
              description: "ok",
              content: {
                "application/json": { schema: { $ref: "#/components/schemas/Completion" } },
                "text/event-stream": { schema: { $ref: "#/components/schemas/Chunk" } },
              },
            },
          },
        },
      },
      "/v1/logs": {
        post: {
          operationId: "tailLogs",
          tags: ["logs"],
          responses: { "200": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/Completion" } }, "text/event-stream": {} } } },
        },
      },
    },
  });
  const ir = parseOpenApi("chat.json", spec);
  const out = generateSurfaces(ir).files;

  it("carries the event schema apart from the JSON success schema", () => {
    const ops = new Map(ir.resources.flatMap((resource) => resource.operations).map((op) => [op.id, op]));
    expect(ops.get("createChat")?.success).toMatchObject({ name: "Completion" });
    expect(ops.get("createChat")?.streamEvent).toMatchObject({ name: "Chunk" });
    expect(ops.get("tailLogs")?.streamEvent).toBeUndefined();
  });

  it("types the events with the stream schema, never with the JSON body", () => {
    const chat = out["sdk/resources/chat.ts"] ?? "";
    expect(chat).toMatch(/create\(body: [^)]*\): APIPromise<Array<Chunk>> \{/);
    expect(chat).toMatch(/stream\(body: [^)]*\): Promise<SSEStream<Chunk>> \{/);
    expect(chat).toMatch(/iterate\(body: [^)]*\): AsyncIterable<Chunk> \{/);
    expect(chat).not.toContain("SSEStream<Completion>");
  });

  it("types the events unknown when the stream declares no schema", () => {
    const logs = out["sdk/resources/logs.ts"] ?? "";
    expect(logs).toMatch(/stream\(opts\?: RequestOptions\): Promise<SSEStream<unknown>> \{/);
    expect(logs).not.toContain("SSEStream<Completion>");
  });
});

describe("a success with no body, on the wire", () => {
  // The Vercel shape: 21 operations answer 200 with no content, among them
  // POST /v1/edge-cache/dangerously-delete-by-tags. The server has done the work.
  const spec = JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Voice API", version: "1.0.0" },
    servers: [{ url: "https://api.voice.test" }],
    paths: {
      "/v1/voices/{id}": {
        delete: {
          operationId: "deleteVoice",
          tags: ["voices"],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "deleted" } },
        },
        put: {
          operationId: "touchVoice",
          tags: ["voices"],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "204": { description: "done" } },
        },
        get: {
          operationId: "getVoice",
          tags: ["voices"],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "ok", content: { "application/json": { schema: {} } } } },
        },
      },
    },
  });
  let kitDir = "";
  let voices: Record<string, any> = {};

  beforeAll(async () => {
    kitDir = mkdtempSync(join(tmpdir(), "lockstep-ts-empty-"));
    writeGenerated(kitDir, generateSurfaces(parseOpenApi("voice.json", spec)).files);
    const core = await import(pathToFileURL(join(kitDir, "dist/sdk/core/client.mjs")).href) as Loaded;
    const resource = await import(pathToFileURL(join(kitDir, "dist/sdk/resources/voices.mjs")).href) as Loaded;
    voices = new (classEnding(resource, "Resource"))(new (classEnding(core, "Core"))({ baseUrl, apiKey: "k", ...instant }));
  });

  afterAll(() => {
    rmSync(kitDir, { recursive: true, force: true });
  });

  it("resolves an empty 200 to undefined instead of throwing after the server did the work", async () => {
    handler = (_request, response) => { response.writeHead(200).end(); };
    await expect(voices.delete("v1")).resolves.toBeUndefined();
    handler = (_request, response) => { response.writeHead(200, { "content-type": "application/json" }).end(); };
    await expect(voices.delete("v1")).resolves.toBeUndefined();
    expect(seen.map((request) => request.method)).toEqual(["DELETE", "DELETE"]);
  });

  it("resolves a 204 to undefined, not an empty object", async () => {
    handler = (_request, response) => { response.writeHead(204).end(); };
    await expect(voices.update("v1")).resolves.toBeUndefined();
  });

  it("still decodes a JSON body, and still refuses a 200 that claims JSON and is not", async () => {
    handler = (_request, response) => json(response, 200, { id: "v1", name: "Ada" });
    await expect(voices.get("v1")).resolves.toEqual({ id: "v1", name: "Ada" });
    handler = (_request, response) => { response.writeHead(200, { "content-type": "application/json" }).end("{not json"); };
    await expect(voices.get("v1")).rejects.toMatchObject({ name: "ResponseDecodeError" });
  });
});
