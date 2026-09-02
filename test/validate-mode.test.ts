import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces } from "../src/generate.js";
import { writeGenerated } from "../src/write.js";
import { startReferenceServer } from "../src/serve.js";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSyncPython } from "../src/python-floor.js";
import ts from "typescript";

// Opt-in response validation: off, the client hands back whatever the server
// said; on, a retyped value or missing required field throws ValidationError
// naming the path. The typed surface is a promise; validate makes it a check.
const SPEC = JSON.stringify({
  openapi: "3.0.3", info: { title: "V", version: "1.0.0" }, servers: [{ url: "https://v.example" }],
  paths: { "/things/{id}": { get: {
    operationId: "getThing",
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" }, count: { type: "integer" } }, required: ["id"] } } } } },
  } } },
});

function compileKit(dir: string, name: string): void {
  const source = ts.transpileModule(String(require("node:fs").readFileSync(join(dir, name))), {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  }).outputText.replace(/from "\.\/sdk\.ts"/g, 'from "./sdk.js"');
  writeFileSync(join(dir, name.replace(/\.ts$/, ".js")), source);
}

describe("opt-in response validation", () => {
  it("throws a pathed ValidationError only when validate is on", async () => {
    const ir = parseOpenApi("v", SPEC);
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const dir = mkdtempSync(join(tmpdir(), "val-"));
    writeGenerated(dir, files);
    compileKit(dir, "sdk.ts");
    const mod = await import(pathToFileURL(join(dir, "sdk.js")).href);
    const Client = mod.VClient ?? mod[Object.keys(mod).find((key) => key.endsWith("Client") && !key.startsWith("Async")) ?? ""];
    const lie = { id: "thing_1", count: "three" };
    const original = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify(lie), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
    try {
      const loose = new Client({ baseUrl: "http://stub" });
      await expect(loose.things.get("thing_1")).resolves.toEqual(lie);
      const strict = new Client({ baseUrl: "http://stub", validate: true });
      await expect(strict.things.get("thing_1")).rejects.toMatchObject({ name: "ValidationError", path: "$.count" });
      globalThis.fetch = (async () => new Response(JSON.stringify({ count: 3 }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
      await expect(strict.things.get("thing_1")).rejects.toMatchObject({ name: "ValidationError", path: "$.id" });
    } finally {
      globalThis.fetch = original;
    }
  }, 60000);

  it("raises the same ValidationError from the Python client", () => {
    const ir = parseOpenApi("v", SPEC);
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const dir = mkdtempSync(join(tmpdir(), "valpy-"));
    writeGenerated(dir, files);
    const probe = `
import json, sys, urllib.request
sys.path.insert(0, ${JSON.stringify(dir)})
import sdk

class FakeResp:
    status = 200
    headers = None
    def __init__(self, body):
        self._body = body
    def read(self):
        return json.dumps(self._body).encode()
    def __enter__(self):
        return self
    def __exit__(self, *args):
        return False

class FakeHeaders(dict):
    def get(self, key, default=None):
        return {"Content-Type": "application/json"}.get(key, default)
    def items(self):
        return [("Content-Type", "application/json")]

BODY = {"id": "thing_1", "count": "three"}
def fake_urlopen(request, timeout=None):
    resp = FakeResp(BODY)
    resp.headers = FakeHeaders()
    return resp

urllib.request.urlopen = fake_urlopen
loose = sdk.VClient("http://stub")
assert loose.things.get("thing_1")["count"] == "three"
assert loose.raw.getThing("thing_1")["count"] == "three"
strict = sdk.VClient("http://stub", validate=True)
try:
    strict.things.get("thing_1")
    print("NO_RAISE")
except sdk.ValidationError as error:
    print("RAISED", error.path)
pydantic_strict = sdk.VClient("http://stub", strict_response_validation=True)
try:
    pydantic_strict.things.get("thing_1")
    print("STRICT_NO_RAISE")
except sdk.ValidationError:
    print("STRICT_RAISED_KIT_TYPE")
# A coercible lie: the default surface hands back "3" untouched like TypeScript,
# and validate=True rejects it instead of quietly turning it into 3.
BODY = {"id": "thing_1", "count": "3"}
print("LOOSE", json.dumps(loose.things.get("thing_1")["count"]))
try:
    strict.things.get("thing_1")
    print("COERCED")
except sdk.ValidationError as error:
    print("RAISED", error.path)
`;
    const run = spawnSyncPython(["-c", probe], { encoding: "utf8", env: { ...process.env, UV_CACHE_DIR: "/tmp/lockstep-uv-cache" } });
    expect(run.status, String(run.stderr)).toBe(0);
    expect(String(run.stdout).trim()).toBe('RAISED $.count\nSTRICT_RAISED_KIT_TYPE\nLOOSE "3"\nRAISED $.count');
  }, 60000);
});

// Review F1: the OpenAPI 3.0 nullable-ref idiom (nullable: true beside
// allOf: [$ref]) must keep its nullability through the IR, the typed surface,
// and the runtime walker: a legitimate null is not a validation failure.
const NULLABLE_REF = JSON.stringify({
  openapi: "3.0.3", info: { title: "N", version: "1.0.0" }, servers: [{ url: "https://n.example" }],
  paths: { "/items/{id}": { get: {
    operationId: "getItem",
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" }, loose: { nullable: true, allOf: [{ "$ref": "#/components/schemas/Widget" }] } }, required: ["id", "loose"] } } } } },
  } } },
  components: { schemas: { Widget: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } } },
});

describe("nullable refs survive the allOf collapse", () => {
  it("types the field nullable and accepts a null under validate", async () => {
    const ir = parseOpenApi("n", NULLABLE_REF);
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    expect(files["sdk.ts"]).toMatch(/loose: [A-Za-z]+ \| null/);
    const dir = mkdtempSync(join(tmpdir(), "nref-"));
    writeGenerated(dir, files);
    compileKit(dir, "sdk.ts");
    const mod = await import(pathToFileURL(join(dir, "sdk.js")).href);
    const Client = mod.NClient;
    const original = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ id: "x", loose: null }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
    try {
      const strict = new Client({ baseUrl: "http://stub", validate: true });
      await expect(strict.items.get("x")).resolves.toEqual({ id: "x", loose: null });
      globalThis.fetch = (async () => new Response(JSON.stringify({ id: "x", loose: { name: 1 } }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
      await expect(strict.items.get("x")).rejects.toMatchObject({ name: "ValidationError", path: "$.loose.name" });
    } finally {
      globalThis.fetch = original;
    }
  }, 60000);
});

// Delta-review F3: the named table must hold the canonical component, not the
// first site's view. A strict use one op earlier must not make a later
// nullable site throw, and a nullable-first order must not let the strict
// site accept null.
const ORDER_SPEC = (nullableFirst: boolean) => {
  const strictOp = { get: { operationId: "getStrict", responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { w: { "$ref": "#/components/schemas/Widget" } }, required: ["w"] } } } } } } };
  const looseOp = { get: { operationId: "getLoose", responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { w: { nullable: true, allOf: [{ "$ref": "#/components/schemas/Widget" }] } }, required: ["w"] } } } } } } };
  return JSON.stringify({
    openapi: "3.0.3", info: { title: "O", version: "1.0.0" }, servers: [{ url: "https://o.example" }],
    paths: nullableFirst ? { "/loose": looseOp, "/strict": strictOp } : { "/strict": strictOp, "/loose": looseOp },
    components: { schemas: { Widget: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } } },
  });
};

describe("site nullability is independent of walk order", () => {
  for (const nullableFirst of [false, true]) {
    it(`holds when the ${nullableFirst ? "nullable" : "strict"} site is walked first`, async () => {
      const ir = parseOpenApi("o", ORDER_SPEC(nullableFirst));
      const files = generateSurfaces(ir, { sanitizeIds: true }).files;
      const dir = mkdtempSync(join(tmpdir(), "ord-"));
      writeGenerated(dir, files);
      compileKit(dir, "sdk.ts");
      const mod = await import(pathToFileURL(join(dir, "sdk.js")).href);
      const strict = new mod.OClient({ baseUrl: "http://stub", validate: true });
      const original = globalThis.fetch;
      const serve = (body: unknown) => {
        globalThis.fetch = (async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
      };
      try {
        serve({ w: null });
        await expect(strict.loose.list()).resolves.toEqual({ w: null });
        serve({ w: null });
        await expect(strict.strict.list()).rejects.toMatchObject({ name: "ValidationError" });
      } finally {
        globalThis.fetch = original;
      }
    }, 60000);
  }
});

describe("the validation table and the reference server", () => {
  it("resolve one site to one schema", async () => {
    const ir = parseOpenApi("shop", readFileSync(resolve("test/fixtures/polar-product-update.yaml"), "utf8"));
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const dir = mkdtempSync(join(tmpdir(), "valconst-"));
    writeGenerated(dir, files);
    compileKit(dir, "sdk.ts");
    const mod = await import(pathToFileURL(join(dir, "sdk.js")).href);
    const Client = mod[Object.keys(mod).find((key) => key.endsWith("Client") && !key.startsWith("Async")) ?? ""];
    const server = await startReferenceServer(ir);
    try {
      const client = new Client({ baseUrl: server.url, token: server.token, validate: true });
      const page = await client.products.list();
      expect(page.items[0].medias[0].service).toBe("product_media");
    } finally {
      await server.close();
    }
  }, 60000);
});
