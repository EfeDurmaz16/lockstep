/**
 * The native TypeScript pack (design-pr6 6.4 rows E.1 and E.2, 8.3 "lane after E.2"). The switch stays legacy, so
 * the pack is called directly. For Harbor, Resend (when the bench cache holds its pinned spec) and every fixture
 * spec under runtime/vectors/specs, the kit the pack writes must:
 *   - pass strict tsc (exactOptionalPropertyTypes, noUncheckedIndexedAccess, verbatimModuleSyntax, skipLibCheck false)
 *     over sdk/**, sdk.ts and the emitted tests;
 *   - pass its own emitted tests under node --test (real loopback sockets, the runtime's testing server);
 *   - bind green on the pack's EmittedSymbols;
 *   - stay within 25 resource lines per operation and 50,000 lines per file.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { bind } from "../src/client/bind.js";
import { surfaceManifestOf } from "../src/client/manifest.js";
import { planClient } from "../src/client/plan.js";
import { CodegenCollision } from "../src/codegen/scope.js";
import { indexGraph } from "../src/graph/index.js";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { inputsOf } from "../src/kit/inputs.js";
import type { KitFile } from "../src/kit/generate.js";
import { emitContextOf } from "../src/emit/registry.js";
import type { EmitContext, EmitResult } from "../src/emit/pack.js";
import { emitApiMd, emitResources, tsPack } from "../src/emit/ts/index.js";
import { kitPlan } from "../src/emit/ts/plan.js";
import { BASE_CLIENT_MEMBERS } from "../src/emit/ts/client.js";

const ROOT = join(import.meta.dirname, "..");
const TSC = join(ROOT, "node_modules/typescript/bin/tsc");
const SPECS_DIR = join(ROOT, "runtime/vectors/specs");
/** The pinned Resend spec, as bench/core/kits.ts caches it (sha256 in bench/data). */
const RESEND_SHA = "e706637116ab3cf6b3ca99854c4cab4933a193c607b2b18b9d79c0cb16c68dd8";
const BENCH_CACHE = process.env.BENCH_CACHE ?? "/tmp/lockstep-c2/scratch-pr6/cache";
const RESEND = join(BENCH_CACHE, "specs", `${RESEND_SHA}.yaml`);
/** The pinned GitHub spec (G6-08 is measured on its kit). */
const GITHUB = join(BENCH_CACHE, "specs", "f7a3de68869181d34b232d88840d31f8157ade45cad1746eaab90cd3c801b31c.json");
const LINES_PER_OPERATION = 25;
/** Real specs are measured as G6-08 measures (resource files over operations); a fixture of two or three operations by its methods' own lines. */
const REAL_SPECS = new Set(["harbor", "resend"]);
/**
 * Kits the pack refuses today because the model plans a name the kit cannot declare. The pack throws and never
 * repairs a name (decision 0.3); each is a change request to the planner in the stage report.
 */
// Every fixture kit is emitted now: the planner spells identifiers from hint words and keeps root resources clear of
// BaseClient's members (`constants` becomes `constants_2`). A refusal would be listed here with its error.
const REFUSED: Readonly<Record<string, { error: new (...args: never[]) => Error; text: string }>> = {};
const MAX_FILE_LINES = 50_000;

const scratch = mkdtempSync(join(tmpdir(), "lockstep-emit-ts-"));
afterAll(() => {
  if (!process.env.LOCKSTEP_KEEP_KITS) rmSync(scratch, { recursive: true, force: true });
});

function contextOf(spec: string): EmitContext {
  const text = readFileSync(spec, "utf8");
  const inputs = inputsOf({}, { cwd: ROOT, project: null, specOverride: spec, specText: text });
  const graph = graphOfView(legacyApi(spec, { text }));
  const model = planClient(graph, inputs.client, inputs.lock);
  return emitContextOf(model, graph, indexGraph(graph), inputs, "ts");
}

function writeKit(name: string, result: EmitResult): string {
  const dir = join(scratch, name);
  const write = (file: KitFile): void => {
    const path = join(dir, file.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.text());
  };
  for (const file of result.files) write(file);
  for (const file of result.packageFiles ?? []) write(file);
  // The kit's devDependencies (typescript, @types/node), from this repo's install.
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"), "dir");
  return dir;
}

function run(command: string, args: readonly string[], cwd: string): { status: number | null; output: string } {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", maxBuffer: 64 << 20, timeout: 600_000 });
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

interface Built { readonly ctx: EmitContext; readonly result: EmitResult; readonly dir: string }
const built = new Map<string, Built>();
function build(name: string, spec: string): Built {
  let found = built.get(name);
  if (!found) {
    const ctx = contextOf(spec);
    const result = tsPack.emit(ctx);
    found = { ctx, result, dir: writeKit(name, result) };
    built.set(name, found);
  }
  return found;
}

const fixtureSpecs = readdirSync(SPECS_DIR).filter((file) => file.endsWith(".yaml")).sort();
const allKits: [string, string][] = [
  ["harbor", join(ROOT, "examples/harbor/openapi.yaml")],
  ...(existsSync(RESEND) ? [["resend", RESEND] as [string, string]] : []),
  ...fixtureSpecs.map((file): [string, string] => [`vectors-${file.slice(0, -".yaml".length)}`, join(SPECS_DIR, file)]),
];

const kits = allKits.filter(([name]) => !REFUSED[name]);

describe.each(Object.entries(REFUSED))("the pack refuses the model of %s", (name, refusal) => {
  test("with the error that names the planned identifier", () => {
    const spec = allKits.find(([kit]) => kit === name)![1];
    const ctx = contextOf(spec);
    expect(() => tsPack.emit(ctx)).toThrow(refusal.error);
    expect(() => tsPack.emit(ctx)).toThrow(refusal.text);
  });
});

describe.each(kits)("the native TypeScript kit of %s", (name, spec) => {
  test("strict tsc is clean over the SDK and its tests", () => {
    const { dir } = build(name, spec);
    const checked = run(process.execPath, [TSC, "-p", "tsconfig.sdk.json"], dir);
    expect(checked.output).toBe("");
    expect(checked.status).toBe(0);
  }, 300_000);

  test("the emitted tests pass under node --test", () => {
    const { dir } = build(name, spec);
    const { ctx } = build(name, spec);
    const tested = run(process.execPath, ["--experimental-strip-types", "--test", "--test-reporter=tap", "tests/ts/**/*.test.ts"], dir);
    if (tested.status !== 0) throw new Error(tested.output.slice(-6000));
    // The TAP summary: "# pass 45", "# fail 0".
    const count = (label: string): number => Number(tested.output.split("\n").filter((line) => line.startsWith(`# ${label} `)).at(-1)?.slice(label.length + 3));
    // Three cases per operation, plus the mechanics file.
    expect(count("pass")).toBeGreaterThanOrEqual(3 * kitPlan(ctx).methods.length);
    expect(count("fail")).toBe(0);
  }, 600_000);

  test("bind is green on the pack's account, and every binding is a TypeScript params binding", () => {
    const { ctx, result } = build(name, spec);
    expect(() => bind(ctx.model, [result.emitted])).not.toThrow();
    const keys = [...ctx.model.operations.values()].filter((contract) => contract.names.ts).map((contract) => contract.key).sort();
    expect(result.emitted.operations.map((row) => row.key).sort()).toEqual(keys);
    for (const row of result.emitted.operations) {
      expect(row.binding?.kind).toBe("ts");
      expect(tsPack.binding(ctx, row.key)).toEqual(row.binding);
    }
    const manifest = surfaceManifestOf(ctx.model, ctx.graph, [result.emitted]);
    for (const operation of manifest.operations) {
      if (operation.ts) expect(result.emitted.operations.find((row) => row.key === operation.key)?.binding).toEqual(operation.ts);
    }
  }, 300_000);

  test("resource lines per operation and file sizes stay in budget", () => {
    const { result } = build(name, spec);
    const { ctx } = build(name, spec);
    const stats = result.stats;
    expect(stats.operations).toBeGreaterThan(0);
    const methods = emitResources(ctx).methods;
    const perOperation = REAL_SPECS.has(name) ? stats.resourceLines / stats.operations : methods.reduce((sum, method) => sum + method.lines, 0) / methods.length;
    console.log(`${name}: ${stats.operations} operations, ${stats.resourceLines} resource lines, ${(stats.resourceLines / stats.operations).toFixed(1)} per operation; methods alone ${(methods.reduce((sum, method) => sum + method.lines, 0) / Math.max(methods.length, 1)).toFixed(1)}; largest ${stats.largestFile.path} ${stats.largestFile.lines}`);
    expect(perOperation).toBeLessThanOrEqual(LINES_PER_OPERATION);
    expect(stats.largestFile.lines).toBeLessThanOrEqual(MAX_FILE_LINES);
  }, 300_000);
});

describe("the TypeScript kit layout and surface", () => {
  test.skipIf(!existsSync(GITHUB))("GitHub: lines per operation (G6-08) and the largest file stay in budget", () => {
    // The planner spells some GitHub type names with "-" today (a change request in the stage report). For the
    // number only, this test maps such names to identifiers before the pack sees the model; the pack never does.
    const planned = contextOf(GITHUB);
    const ident = (name: string): string => name.replace(/[^A-Za-z0-9_$]/g, "_");
    const types = new Map([...planned.model.types].map(([id, symbol]) => [id, symbol.names.ts ? { ...symbol, names: { ...symbol.names, ts: { ...symbol.names.ts, name: ident(symbol.names.ts.name) } } } : symbol] as const));
    // And a top-level resource named like a BaseClient member (GitHub's `credentials`) is renamed the same way.
    const root = planned.model.resources;
    const children = root.children.map((child) => {
      const accessor = child.symbols.ts;
      return accessor && BASE_CLIENT_MEMBERS.includes(accessor.name) ? { ...child, symbols: { ...child.symbols, ts: { ...accessor, name: `${accessor.name}_` } } } : child;
    });
    const model = { ...planned.model, types, resources: { ...root, children } };
    const ctx = emitContextOf(model, planned.graph, planned.index, planned.inputs, "ts");
    const result = tsPack.emit(ctx);
    const stats = result.stats;
    console.log(`github: ${stats.operations} operations, ${stats.resourceLines} resource lines, ${(stats.resourceLines / stats.operations).toFixed(2)} per operation; ${stats.files} files; largest ${stats.largestFile.path} ${stats.largestFile.lines} lines`);
    if (process.env.LOCKSTEP_KEEP_KITS) writeKit("github", result);
    expect(stats.resourceLines / stats.operations).toBeLessThanOrEqual(LINES_PER_OPERATION);
    expect(stats.largestFile.lines).toBeLessThanOrEqual(MAX_FILE_LINES);
  }, 600_000);

  test("Harbor: vendored runtime is byte for byte, sdk.ts re-exports, hooks are the user's, stamp has no rewrite", () => {
    const { ctx, result } = build("harbor", join(ROOT, "examples/harbor/openapi.yaml"));
    const byPath = new Map(result.files.map((file) => [file.path, file] as const));
    for (const file of ctx.runtime.files) {
      const to = file.role === "testing" ? `tests/ts/support/${file.to}` : `sdk/core/${file.to}`;
      expect(byPath.get(to)?.text()).toBe(file.text);
    }
    expect(byPath.get("sdk/core/constants.ts")?.text()).toContain('slug: "harbor"');
    expect(byPath.get("sdk.ts")?.text()).toContain('export * from "./sdk/index.ts";');
    expect(byPath.get("sdk/lib/hooks.ts")?.ownership).toBe("user");
    expect(result.stamp.rewrites).toEqual([]);
    expect(result.stamp.root).toBe("sdk/core");
    const pkg = JSON.parse(result.packageFiles!.find((file) => file.path === "package.json")!.text()) as Record<string, unknown>;
    expect(pkg).toMatchObject({ name: "harbor", type: "module", engines: { node: ">=22.12" } });
    // The npm allowlist is what release-manifest.json's npmFiles says the package holds (the publish proof binds it).
    // Founder default D10 (campaign 2 PR 7): the agent runtime, the examples and the docs ship in the package too.
    expect(pkg.files).toEqual([
      "dist", "bin", "agent", "tests/smoke.mjs", "README.md", "CLI.md", "MCP.md", "AGENTS.md", "api.md", "llms.txt",
      "reference", "examples", "CHANGELOG.md", "quickstart.mjs", "artifact-manifest.json", "release-manifest.json",
      "surface-manifest.v2.json",
    ]);
  });

  test("Harbor: each method is one runtime call with one static descriptor; a renamed method keeps a deprecated alias that warns once", () => {
    const { result } = build("harbor", join(ROOT, "examples/harbor/openapi.yaml"));
    const orders = result.files.find((file) => file.path === "sdk/resources/orders.ts")!.text();
    expect(orders).toContain("const _OP_ORDERS_LIST = {");
    expect(orders).toContain("as const satisfies OperationDescriptor;");
    expect(orders).toMatch(/list\(params\?: OrdersListParams, options\?: RequestOptions\): PagePromise<Order, OrderPage> \{\n {4}return this\.#client\.list<Order, OrderPage>\(_OP_ORDERS_LIST, \{ params: params \?\? \{\} \}, options\);/);
    expect(orders).toContain("listItems(id: string, options?: RequestOptions)");
    expect(orders).toContain('this.#warn("renamed:orders.listItems", "orders.listItems is renamed to orders.items.list");');
    const runtimeCalls = orders.match(/this\.#client\.(call|list|stream|callOrStream)</g) ?? [];
    // Three operations and one pager on OrdersResource.
    expect(runtimeCalls.length).toBe(4);
  });

  test("streaming: a dual-mode operation has overloads on the literal flag", () => {
    const { result } = build("vectors-streaming", join(SPECS_DIR, "streaming.yaml"));
    const completions = result.files.find((file) => file.path === "sdk/resources/completions.ts")!.text();
    expect(completions).toMatch(/create\(params: CompletionsCreateParams & \{ stream: true \}, options\?: RequestOptions\): APIPromise<Stream<[^>]+>>;/);
    expect(completions).toMatch(/create\(params: CompletionsCreateParams & \{ stream\?: false \}, options\?: RequestOptions\): APIPromise<[^;]+>;/);
    expect(completions).toContain("callOrStream<");
  });

  test("api.md lists every method with its route", () => {
    const { ctx } = build("harbor", join(ROOT, "examples/harbor/openapi.yaml"));
    const section = emitApiMd(ctx, emitResources(ctx).methods);
    expect(section).toContain('<code title="get /v1/orders/{id}">client.orders.get(id) -&gt; Order</code>');
    expect(section.startsWith("## TypeScript")).toBe(true);
  });

  test("the example call is the method with its required values", () => {
    const { ctx } = build("harbor", join(ROOT, "examples/harbor/openapi.yaml"));
    expect(tsPack.example(ctx, "GET /v1/orders/{id}")).toBe('const result = await client.orders.get("id_123");');
  });

  test("the example call sends the optional fields, items, entries and union variant the example gives", () => {
    const ctx = contextOf(join(ROOT, "test/fixtures/emit-ts/example-values.yaml"));
    expect(tsPack.example(ctx, "POST /volumes")).toBe('const result = await client.volumes.create({ name: "db", size: 42, labels: { team: "core" }, tags: ["a", "b"], target: { kind: "server", server: 7 } });');
  });

  test("the example call follows a deep example, an open object's own members, an empty list, an enum variant, a null and a raw body", () => {
    const spec = join(scratch, "example-shapes.yaml");
    writeFileSync(spec, EXAMPLE_SHAPES);
    const { ctx, dir } = build("example-shapes", spec);
    const example = tsPack.example(ctx, "POST /policies");
    // Five levels down: the depth bound is for values built from the type, not for what the example gives.
    expect(example).toContain('rules: [{ type: "actors", parameters: { allowed: [{ id: 1234, kind: "Team" }] } }]');
    // A free-form object takes the example's members; an open one with declared members takes the others spread in.
    expect(example).toContain('metadata: { name: "notes.txt", text: "Some notes" }');
    expect(example).toContain('resources: [{ resource_type: "file" }, { ...({ id: 789, _destroy: true } as object) }, { resource_type: "repository", ...{ id: 456 } }]');
    expect(example).toContain("recipients: []");
    expect(example).toContain('pricing: "ProductPricing"');
    expect(example).toContain("cve_id: null");
    // Body members no field names are spread into the params, which the runtime sends in the JSON body.
    expect(tsPack.example(ctx, "POST /publish")).toContain('{ private: false, ...{ repository: "mona-hello" } }');
    // A raw bytes body is its bytes, with no file name the wire would not carry.
    expect(tsPack.example(ctx, "POST /assets")).toContain('body: new Blob(["@example.zip"])');
    // The values type-check in the kit's own tests, which send them, and those tests pass.
    const checked = run(process.execPath, [TSC, "-p", "tsconfig.sdk.json"], dir);
    expect(checked.output).toBe("");
    const tested = run(process.execPath, ["--experimental-strip-types", "--test", "--test-reporter=tap", "tests/ts/**/*.test.ts"], dir);
    expect(tested.status, tested.output.slice(-4000)).toBe(0);
  }, 300_000);

  test("an SDK name that differs from the wire name is renamed in the call and in the binding, and the kit still passes its gates", () => {
    const planned = contextOf(join(ROOT, "examples/harbor/openapi.yaml"));
    const key = "GET /v1/orders" as never;
    const contract = planned.model.operations.get(key)!;
    const fields = contract.fields.map((field) => (field.id === "query:status" ? { ...field, symbols: { ...field.symbols, ts: { ...field.symbols.ts!, name: "orderStatus" } } } : field));
    const operations = new Map(planned.model.operations);
    operations.set(key, { ...contract, fields });
    const ctx = emitContextOf({ ...planned.model, operations }, planned.graph, planned.index, planned.inputs, "ts");
    const result = tsPack.emit(ctx);
    const orders = result.files.find((file) => file.path === "sdk/resources/orders.ts")!.text();
    // The enum type is named by where it sits: the status parameter of orders.list.
    expect(orders).toContain("orderStatus?: OrdersListStatus;");
    expect(orders).toContain('{ params: { cursor: params?.cursor, limit: params?.limit, status: params?.orderStatus, sort: params?.sort } }');
    expect(tsPack.binding(ctx, key)).toEqual({ kind: "ts", path: ["orders", "list"], args: [{ slot: "params", fields: [{ wire: "status", name: "orderStatus" }] }] });
    const dir = writeKit("harbor-renamed", result);
    expect(run(process.execPath, [TSC, "-p", "tsconfig.sdk.json"], dir).output).toBe("");
    const tested = run(process.execPath, ["--experimental-strip-types", "--test", "--test-reporter=tap", "tests/ts/**/*.test.ts"], dir);
    if (tested.status !== 0) throw new Error(tested.output.slice(-4000));
  }, 300_000);

  test("a top-level resource named like a BaseClient member is a CodegenCollision", () => {
    const ctx = contextOf(join(ROOT, "examples/harbor/openapi.yaml"));
    const root = ctx.model.resources;
    // The planner keeps clear of BaseClient's members; a hand-made model that does not still meets the pack's scope.
    const children = root.children.map((child) => (child.path[0] === "health" ? { ...child, symbols: { ...child.symbols, ts: { ...child.symbols.ts!, name: "withOptions" } } } : child));
    const operations = new Map([...ctx.model.operations].map(([key, contract]) => {
      const ts = contract.names.ts;
      return [key, contract.resource[0] === "health" && ts ? { ...contract, names: { ...contract.names, ts: { ...ts, path: ["withOptions", ...ts.path.slice(1)] } } } : contract] as const;
    }));
    const renamed: EmitContext = { ...ctx, model: { ...ctx.model, operations, resources: { ...root, children } } };
    expect(() => tsPack.emit(renamed)).toThrow(CodegenCollision);
    expect(() => tsPack.emit(renamed)).toThrow('"withOptions" is declared twice in class HarborClient');
  });

  test("a derived params name that clashes with a model name is a CodegenCollision, never a suffix", () => {
    const ctx = contextOf(join(ROOT, "examples/harbor/openapi.yaml"));
    const clashing: EmitContext = {
      ...ctx,
      types: { ...ctx.types, modules: new Map([...ctx.types.modules, ["sdk/models/extra", [{ id: "c:Clash" as never, variant: "output" as const, name: "OrdersListParams", module: "sdk/models/extra" }]]]) },
    };
    expect(() => kitPlan(clashing)).toThrow(CodegenCollision);
  });
});

/** GitHub's example shapes the TypeScript example call used to drop (actions policies, copilot spaces, budgets, advisories). */
const EXAMPLE_SHAPES = `openapi: 3.0.3
info: { title: Shapes, version: "1" }
servers: [{ url: "https://api.shapes.test" }]
paths:
  /policies:
    post:
      operationId: createPolicy
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [name]
              properties:
                name: { type: string }
                rules:
                  type: array
                  items:
                    type: object
                    properties:
                      type: { type: string }
                      parameters:
                        type: object
                        properties:
                          allowed:
                            type: array
                            items:
                              type: object
                              properties:
                                id: { type: integer }
                                kind: { type: string, enum: [Team, User] }
                metadata: { type: object, additionalProperties: true }
                resources:
                  type: array
                  items:
                    type: object
                    properties:
                      resource_type: { type: string, enum: [repository, file] }
                recipients: { type: array, items: { type: string } }
                pricing:
                  oneOf:
                    - { type: string, enum: [BundlePricing] }
                    - { type: string, enum: [ProductPricing] }
                cve_id: { type: string, nullable: true }
            example:
              name: "Require approved actors"
              rules: [{ type: actors, parameters: { allowed: [{ id: 1234, kind: Team }] } }]
              metadata: { name: notes.txt, text: Some notes }
              resources: [{ resource_type: file }, { id: 789, _destroy: true }, { resource_type: repository, id: 456 }]
              recipients: []
              pricing: ProductPricing
              cve_id: null
      responses: { "201": { description: ok } }
  /publish:
    post:
      operationId: publishCodespace
      requestBody:
        required: true
        content:
          application/json:
            schema: { type: object, properties: { name: { type: string }, private: { type: boolean } } }
            example: { repository: mona-hello, private: false }
      responses: { "201": { description: ok } }
  /assets:
    post:
      operationId: uploadAsset
      requestBody:
        content:
          application/octet-stream:
            schema: { type: string, format: binary }
            example: "@example.zip"
      responses: { "201": { description: ok } }
`;
