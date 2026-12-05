import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { importTsKit, listen, runPythonProbe, sendJson, writeNativeKit } from "./helpers/native-kit.js";
import { writeGenerated } from "../src/write.js";
import { startReferenceServer } from "../src/serve.js";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

function compileKit(dir: string, name: string): void {
  const source = ts.transpileModule(String(require("node:fs").readFileSync(join(dir, name))), {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  }).outputText.replace(/from "\.\/sdk\.ts"/g, 'from "./sdk.js"');
  writeFileSync(join(dir, name.replace(/\.ts$/, ".js")), source);
}

/** Strict tsc diagnostics of a probe file typed against the kit's own module tree (design-pr6 6.8: real tools). */
function typecheck(dir: string, probe: string): string[] {
  const file = join(dir, "probe.ts");
  writeFileSync(file, probe);
  const config = ts.readConfigFile(join(dir, "tsconfig.sdk.json"), ts.sys.readFile).config as object;
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, dir);
  const program = ts.createProgram([file], { ...parsed.options, noEmit: true });
  return ts.getPreEmitDiagnostics(program)
    .filter((diagnostic) => diagnostic.file?.fileName === file)
    .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
}

/** A server that answers every request with the current body. */
async function bodyServer(): Promise<{ url: string; serve(body: unknown): void; close(): Promise<void> }> {
  let current: unknown = {};
  const server = await listen((_request, response) => sendJson(response, 200, current));
  return { url: server.url, serve: (body) => { current = body; }, close: server.close };
}

/*
 * design-pr6 6.8: these tests pinned `validate: true` / `validate=True`, a client-side schema walker that
 * the native kits removed (CHANGELOG: "validate: true response validation ... gone"). Classes:
 *   TypeScript validate:true rejecting a retyped field or a missing required one (b, removed by design; the
 *     TypeScript client returns what the server said, asserted below)
 *   Python validate=True with ValidationError.path (b, rewritten: strict_responses=True raises the kit's
 *     ValidationError through pydantic, and the cause names the field)
 *   Python strict_response_validation=True raising the kit's type (b, folded into strict_responses)
 *   a coercible "3" rejected under validate=True (b, removed with validate: strict_responses is pydantic
 *     validation, which reads "3" as 3; lenient mode still hands "3" back untouched, asserted below)
 *   nullable refs and site nullability through the TypeScript walker (b, rewritten: the TypeScript types
 *     are checked with tsc, the runtime acceptance with Python strict_responses)
 */
// Lenient by default: the client hands back whatever the server said. Strict on request (Python
// strict_responses): a retyped value or a missing required field raises the kit's ValidationError.
const SPEC = JSON.stringify({
  openapi: "3.0.3", info: { title: "V", version: "1.0.0" }, servers: [{ url: "https://v.example" }],
  paths: { "/things/{id}": { get: {
    operationId: "getThing",
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" }, count: { type: "integer" } }, required: ["id"] } } } } },
  } } },
});

describe("opt-in response validation", () => {
  it("hands the server's value back untouched in TypeScript", async () => {
    const ir = parseOpenApi("v", SPEC);
    const { dir } = writeNativeKit(ir, "val-");
    const mod = await importTsKit(dir);
    const Client = mod.VClient as new (options: object) => { things: { get(id: string): Promise<unknown> } };
    const server = await bodyServer();
    try {
      const lie = { id: "thing_1", count: "three" };
      server.serve(lie);
      await expect(new Client({ baseUrl: server.url, maxRetries: 0 }).things.get("thing_1")).resolves.toEqual(lie);
    } finally {
      await server.close();
    }
  }, 60000);

  it("raises the kit's ValidationError from the Python client under strict_responses", async () => {
    const ir = parseOpenApi("v", SPEC);
    const { dir } = writeNativeKit(ir, "valpy-");
    const bodies = [{ id: "thing_1", count: "three" }, { id: "thing_1", count: "three" }, { id: "thing_1", count: "3" }, { count: 3 }];
    let served = 0;
    const server = await listen((_request, response) => sendJson(response, 200, bodies[Math.min(served++, bodies.length - 1)]));
    try {
      const run = await runPythonProbe(dir, `
import sdk
url = ${JSON.stringify(server.url)}
loose = sdk.VClient(base_url=url, max_retries=0)
strict = sdk.VClient(base_url=url, max_retries=0, strict_responses=True)
out = []
out.append(["loose", loose.things.get("thing_1").count])
try:
    strict.things.get("thing_1")
    out.append(["strict", "no raise"])
except sdk.ValidationError as error:
    out.append(["strict", "count" in str(error.__cause__)])
out.append(["loose", loose.things.get("thing_1").count])
try:
    strict.things.get("thing_1")
    out.append(["missing", "no raise"])
except sdk.ValidationError as error:
    out.append(["missing", "id" in str(error.__cause__)])
print(json.dumps(out))
`);
      expect(run.code, run.stderr).toBe(0);
      expect(JSON.parse(run.stdout)).toEqual([["loose", "three"], ["strict", true], ["loose", "3"], ["missing", true]]);
    } finally {
      await server.close();
    }
  }, 60000);
});

// Review F1: the OpenAPI 3.0 nullable-ref idiom (nullable: true beside
// allOf: [$ref]) must keep its nullability through the IR, the typed surface,
// and strict decoding: a legitimate null is not a validation failure.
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
  it("types the field nullable and accepts a null under strict decoding", async () => {
    const ir = parseOpenApi("n", NULLABLE_REF);
    const { dir } = writeNativeKit(ir, "nref-");
    expect(typecheck(dir, `import type { NClient } from "./sdk/index.ts";
type Got = Awaited<ReturnType<NClient["items"]["get"]>>;
export const accepted: Got["loose"] = null;
`)).toEqual([]);
    const server = await bodyServer();
    server.serve({ id: "x", loose: null });
    try {
      const run = await runPythonProbe(dir, `
import sdk
client = sdk.NClient(base_url=${JSON.stringify(server.url)}, max_retries=0, strict_responses=True)
print(json.dumps(client.items.get("x").loose))
`);
      expect(run.code, run.stderr).toBe(0);
      expect(JSON.parse(run.stdout)).toBeNull();
    } finally {
      await server.close();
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
      const { dir } = writeNativeKit(ir, "ord-");
      expect(typecheck(dir, `import type { OClient } from "./sdk/index.ts";
export const loose: Awaited<ReturnType<OClient["loose"]["get"]>>["w"] = null;
// @ts-expect-error the strict site is not nullable
export const strict: Awaited<ReturnType<OClient["strict"]["get"]>>["w"] = null;
`)).toEqual([]);
      const server = await bodyServer();
      server.serve({ w: null });
      try {
        const run = await runPythonProbe(dir, `
import sdk
client = sdk.OClient(base_url=${JSON.stringify(server.url)}, max_retries=0, strict_responses=True)
out = {"loose": client.loose.get().w}
try:
    client.strict.get()
    out["strict"] = "accepted"
except sdk.ValidationError:
    out["strict"] = "ValidationError"
print(json.dumps(out))
`);
        expect(run.code, run.stderr).toBe(0);
        expect(JSON.parse(run.stdout)).toEqual({ loose: null, strict: "ValidationError" });
      } finally {
        await server.close();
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
      const client = new Client({ baseUrl: server.url, apiKey: server.token, validate: true });
      const page = await client.products.list();
      expect(page.items[0].medias[0].service).toBe("product_media");
    } finally {
      await server.close();
    }
  }, 60000);
});
