import { execFile, execFileSync } from "node:child_process";
import { createServer, type Server, type ServerResponse } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateSurfaces, graphOf, parseOpenApi } from "./helpers/compat.js";
import { kitIdentity } from "../src/client/identity.js";
import { compileTsSdkModules } from "../src/ts-sdk-modules.js";
import { strictTypeErrors } from "../src/typecheck.js";
import { writeGenerated } from "../src/write.js";

/**
 * The native TypeScript kit as a package (design-pr6 6.8): what a user can see is checked through the compiler,
 * through Node's module resolution and over a real socket, never against the kit's file text. Wire behavior of the
 * runtime (pagination, retries, idempotency, path refusal, request ids, decode by content type) is pinned by the
 * shared vectors under runtime/vectors and by runtime/ts's own tests.
 */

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

const api = parseOpenApi("acme.json", probeSpec());
const files = generateSurfaces(api).files;
const pkg = JSON.parse(files["package.json"] ?? "{}") as { name: string; version: string };
const clientClass = kitIdentity(graphOf(api)).clientClass.ts;
const scratch = mkdtempSync(join(tmpdir(), "lockstep-ts-modules-"));

/** A kit written to disk, with this repo's typescript and @types/node for the compiler. */
function kitOn(name: string, kitFiles: Record<string, string>): string {
  const dir = join(scratch, name);
  writeGenerated(dir, kitFiles);
  symlinkSync(resolve("node_modules"), join(dir, "node_modules"), "dir");
  return dir;
}

/** A consumer project whose node_modules holds the kit under its package name. */
function consumerOf(name: string, dir: string): string {
  const consumer = join(scratch, `${name}-consumer`);
  mkdirSync(join(consumer, "node_modules"), { recursive: true });
  symlinkSync(dir, join(consumer, "node_modules", pkg.name), "dir");
  symlinkSync(resolve("node_modules/@types"), join(consumer, "node_modules", "@types"), "dir");
  return consumer;
}

/** Strict tsc over a probe file that imports the kit sources. */
function typeErrors(dir: string, source: string): string[] {
  writeFileSync(join(dir, "probe.ts"), source);
  const errors = strictTypeErrors(dir, ["probe.ts"]);
  if (!errors) return ["no @types/node to check with"];
  return errors.map((error) => `${error.file}:${error.line} ${error.message}`);
}

let kit = "";
beforeAll(() => {
  kit = kitOn("acme", files);
});
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("the compiled module tree", () => {
  it("ships one ESM file and one declaration per SDK module, the client and every resource included", () => {
    const dist = Object.keys(files).filter((path) => path.startsWith("dist/sdk/"));
    for (const module of ["index", "client", "core/index", "core/client", "core/errors", "resources/items", "resources/charges", "resources/audio"]) {
      expect(dist, module).toContain(`dist/sdk/${module}.mjs`);
      expect(dist, module).toContain(`dist/sdk/${module}.d.mts`);
    }
  });

  it("declares no any in the compiled module types", () => {
    const leaks = Object.entries(files)
      .filter(([path]) => path.startsWith("dist/sdk/") && path.endsWith(".d.mts"))
      // A comment line is prose, not a declaration.
      .flatMap(([path, text]) => text.split("\n").filter((line) => !/^\s*(?:\/\/|\/\*|\*)/.test(line) && /(?:[:<|(,]\s*)any\b/.test(line)).map((line) => `${path}: ${line.trim()}`));
    expect(leaks).toEqual([]);
  });

  it("refuses to compile a module whose declaration would degrade to any", () => {
    expect(() => compileTsSdkModules({ "sdk/core/names.ts": "export const NAMES = new Set([\"a\"]);\n" })).toThrow(/NAMES[^\n]*any/);
    expect(compileTsSdkModules({ "sdk/core/names.ts": "/** Matches any name. */\nexport const NAMES: Set<string> = new Set([\"a\"]);\n" })["dist/sdk/core/names.d.mts"]).toContain("Set<string>");
  });

  it("keeps the generator's name out of the shipped SDK and reads the kit's own env names", async () => {
    for (const path of Object.keys(files).filter((name) => name === "sdk.ts" || name.startsWith("sdk/") || name.startsWith("dist/sdk"))) {
      expect(files[path], path).not.toContain("LOCKSTEP_");
      expect(files[path], path).not.toContain("lockstep-generated");
    }
    expect(kitIdentity(graphOf(api)).envPrefix).toBe("ACME_BILLING");
    const { CONSTANTS } = (await import(pathToFileURL(join(kit, "dist/sdk/core/constants.mjs")).href)) as { CONSTANTS: { credentialEnv: string; baseUrlEnv: string } };
    expect(CONSTANTS.credentialEnv).toBe("ACME_BILLING_API_KEY");
    expect(CONSTANTS.baseUrlEnv).toBe("ACME_BILLING_BASE_URL");
  });

  it("derives the env prefix from the title's words without splitting a brand word", () => {
    // The rule lives in the kit identity (src/client/identity.ts), the one every surface reads.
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
    // sdk/core is the runtime, vendored byte for byte; the generated modules are the rest of sdk/.
    for (const path of Object.keys(files).filter((name) => name.startsWith("sdk/") && !name.startsWith("sdk/core/") && name.endsWith(".ts"))) expect(files[path], path).not.toContain("{ ... }");
  });

  it("types a binary download as the Response, so its bytes are never decoded as text", () => {
    expect(typeErrors(kit, `import { ${clientClass} } from "./sdk.ts";
const client = new ${clientClass}({ apiKey: "k" });
export const audio: Promise<Response> = client.audio.get("a1").then((response) => response);
`)).toEqual([]);
  });
});

describe("package subpaths", () => {
  it("resolves the root, the core and one resource by package name from an ESM and from a CJS caller", () => {
    const consumer = consumerOf("subpaths", kit);
    const probe = (source: string, flag: string): string => execFileSync(process.execPath, [flag, "-e", source], { cwd: consumer, encoding: "utf8" }).trim();
    const esm = probe(
      `import { ${clientClass}, ApiError } from "${pkg.name}"; import * as core from "${pkg.name}/core"; import * as items from "${pkg.name}/resources/items";
       console.log([typeof ${clientClass}, typeof core.BaseClient, Object.keys(items).includes("ItemsResource"), core.ApiError === ApiError].join(" "));`,
      "--input-type=module",
    );
    expect(esm).toBe("function function true true");
    const cjs = probe(
      `const root = require("${pkg.name}"); const core = require("${pkg.name}/core"); const items = require("${pkg.name}/resources/items");
       console.log([typeof root.${clientClass}, typeof core.BaseClient, Object.keys(items).includes("ItemsResource")].join(" "));`,
      "--input-type=commonjs",
    );
    expect(cjs).toBe("function function true");
  });
});

describe("one package graph for ESM callers", () => {
  let server: Server;
  let baseUrl = "";
  beforeAll(async () => {
    server = createServer((request, response) => {
      request.resume();
      request.on("end", () => response.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "nope" } })));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  });
  afterAll(async () => {
    await new Promise<void>((done) => server.close(() => done()));
  });

  it("throws an error that is instanceof the root package's classes and the core subpath's", async () => {
    const consumer = consumerOf("graph", kit);
    const script = `import { ${clientClass}, ApiError, NotFoundError } from "${pkg.name}";
import * as core from "${pkg.name}/core";
const error = await new ${clientClass}({ baseUrl: ${JSON.stringify(baseUrl)}, apiKey: "k", maxRetries: 0 }).items.get("i1").then(() => undefined, (cause) => cause);
console.log([error instanceof NotFoundError, error instanceof ApiError, core.NotFoundError === NotFoundError, core.ApiError === ApiError].join(" "));`;
    // Asynchronous: the scripted server answers from this process.
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { cwd: consumer, encoding: "utf8" });
    expect(stdout.trim()).toBe("true true true true");
  });

  it("type-checks a consumer that takes the client from the root and errors and options from the core", () => {
    const consumer = consumerOf("types", kit);
    writeFileSync(join(consumer, "use.mts"), `import { ${clientClass} } from "${pkg.name}";
import { NotFoundError, type RequestOptions } from "${pkg.name}/core";
const client = new ${clientClass}({ apiKey: "k" });
const opts: RequestOptions = { maxRetries: 1 };
export const probe = [client.items, opts, NotFoundError.isInstance];
`);
    expect(strictTypeErrors(consumer, ["use.mts"])).toEqual([]);
  });
});

describe("pager over a required cursor parameter", () => {
  it("strict-compiles when the cursor is a required query parameter (Vercel aggregatePageviews)", () => {
    const path = resolve("test/fixtures/ts-sdk/vercel-required-cursor.json");
    const vercel = parseOpenApi(path, readFileSync(path, "utf8"));
    const out = kitOn("vercel", generateSurfaces(vercel).files);
    expect(strictTypeErrors(out, ["sdk.ts", "sdk/index.ts"])).toEqual([]);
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
  const voiceKit = (name: string, spec: string): string => kitOn(name, generateSurfaces(parseOpenApi("voice.json", spec)).files);
  const VOICE = "VoiceClient";

  it("keeps the API-key header out of every method signature and keeps a real header parameter", () => {
    const dir = voiceKit("voice-keyed", keyed());
    expect(typeErrors(dir, `import { ${VOICE} } from "./sdk.ts";
const client = new ${VOICE}({ apiKey: "k" });
export const kept = client.voices.get("v1", { "safety-identifier": "s" });
// @ts-expect-error the key is a client setting, not a method parameter
export const keyParam = client.voices.get("v1", { "xi-api-key": "k" });
// @ts-expect-error delete takes no params object
export const deleted = client.voices.delete("v1", { "xi-api-key": "k" }, {});
`)).toEqual([]);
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

  const resultTypes = (name: string, spec: string, checks: string): string[] => typeErrors(voiceKit(name, spec), `import { ${VOICE} } from "./sdk.ts";
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Result<T> = T extends PromiseLike<infer R> ? R : never;
const client = new ${VOICE}({ apiKey: "k" });
${checks}
`);

  it("types a write with no content and a 204 as void, and an untyped JSON body as unknown", () => {
    const spec = keyed({ put: { operationId: "touchVoice", tags: ["voices"], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "204": { description: "done" } } } });
    expect(resultTypes("voice-results", spec, `export const deleted: Same<Result<ReturnType<typeof client.voices.delete>>, void> = true;
export const touched: Same<Result<ReturnType<typeof client.voices.update>>, void> = true;
export const got: Same<Result<ReturnType<typeof client.voices.get>>, unknown> = true;`)).toEqual([]);
  });

  it("keeps a GET with an undocumented body unknown, not void", () => {
    const parsed = JSON.parse(keyed()) as { paths: Record<string, Record<string, unknown>> };
    parsed.paths["/v1/voices"] = { get: { operationId: "listVoices", tags: ["voices"], responses: { "200": { description: "ok" } } } };
    expect(resultTypes("voice-undocumented", JSON.stringify(parsed), "export const listed: Same<Result<ReturnType<typeof client.voices.list>>, unknown> = true;")).toEqual([]);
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

  it("carries the event schema apart from the JSON success schema", () => {
    const ops = new Map(ir.resources.flatMap((resource) => resource.operations).map((op) => [op.id, op]));
    expect(ops.get("createChat")?.success).toMatchObject({ name: "Completion" });
    expect(ops.get("createChat")?.streamEvent).toMatchObject({ name: "Chunk" });
    expect(ops.get("tailLogs")?.streamEvent).toBeUndefined();
  });

  it("types the events with the stream schema and the plain call with the JSON body", () => {
    const dir = kitOn("chat", generateSurfaces(ir).files);
    expect(typeErrors(dir, `import { ChatClient, type Chunk, type Completion } from "./sdk.ts";
const client = new ChatClient({ apiKey: "k" });
export async function events(): Promise<string[]> {
  const ids: string[] = [];
  for await (const event of await client.chat.create({ prompt: "hi", stream: true })) {
    const chunk: Chunk = event;
    ids.push(chunk.id);
    // @ts-expect-error a stream event is a Chunk, not the JSON Completion
    const wrong: Completion = event;
    void wrong;
  }
  const whole: Completion = await client.chat.create({ prompt: "hi" });
  ids.push(whole.id);
  return ids;
}
`)).toEqual([]);
  });
});

describe("a success with no body, on the wire", () => {
  // The Vercel shape: 21 operations answer 200 with no content, among them
  // POST /v1/edge-cache/dangerously-delete-by-tags. The server has done the work.
  // decode/empty-204 pins the 204; an empty 200, with or without a JSON content type, has no vector.
  let server: Server;
  let baseUrl = "";
  let reply: (response: ServerResponse) => void = (response) => response.writeHead(500).end();
  const methods: string[] = [];
  beforeAll(async () => {
    server = createServer((request, response) => {
      methods.push(request.method ?? "");
      request.resume();
      request.on("end", () => reply(response));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  });
  afterAll(async () => {
    await new Promise<void>((done) => server.close(() => done()));
  });

  it("resolves an empty 200 to undefined instead of throwing after the server did the work", async () => {
    const spec = JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Voice API", version: "1.0.0" },
      servers: [{ url: "https://api.voice.test" }],
      paths: { "/v1/voices/{id}": { delete: { operationId: "deleteVoice", tags: ["voices"], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "deleted" } } } } },
    });
    const dir = kitOn("voice-empty", generateSurfaces(parseOpenApi("voice.json", spec)).files);
    const { VoiceClient } = (await import(pathToFileURL(join(dir, "dist/sdk/index.mjs")).href)) as { VoiceClient: new (options: Record<string, unknown>) => { voices: { delete(id: string): Promise<unknown> } } };
    const voices = new VoiceClient({ baseUrl, apiKey: "k", maxRetries: 0 }).voices;
    reply = (response) => response.writeHead(200).end();
    await expect(voices.delete("v1")).resolves.toBeUndefined();
    reply = (response) => response.writeHead(200, { "content-type": "application/json" }).end();
    await expect(voices.delete("v1")).resolves.toBeUndefined();
    expect(methods).toEqual(["DELETE", "DELETE"]);
  });
});
