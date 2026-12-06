/**
 * The native Python pack (design-pr6 6.4 E.1 and E.2), called directly while the switch stays legacy: kits for
 * Harbor, Resend and every runtime/vectors/specs fixture pass the full gates (compileall, import, pyright strict
 * at the pinned 1.1.411, pytest of the emitted tests against the runtime's loopback server), bind is green on the
 * pack's EmittedSymbols, the lines-per-operation budget holds, and no file passes the Python file limit.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { bind } from "../src/client/bind.js";
import { planClient } from "../src/client/plan.js";
import { CodegenCollision } from "../src/codegen/scope.js";
import { indexGraph } from "../src/graph/index.js";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { descriptorConstName } from "../src/emit/descriptor.js";
import { emitContextOf } from "../src/emit/registry.js";
import { emitApiMd, emitPython, pythonPack, type PythonEmit } from "../src/emit/python/index.js";
import { modelAttribute, stronglyConnected } from "../src/emit/python/models.js";
import { lineCount } from "../src/emit/stats.js";
import type { EmitContext } from "../src/emit/pack.js";
import { inputsOf } from "../src/kit/inputs.js";
import { runAsync } from "./helpers/run-async.js";
import { apimdReader } from "../src/read/manifests/apimd.js";
import { credentialKeywords, credentialOption } from "../src/emit/python/client.js";

const ROOT = join(import.meta.dirname, "..");
const SPECS = join(ROOT, "runtime/vectors/specs");
/** The Resend spec the bench pins, when its cache is on this machine; the repo's corpus copy is always there. */
const PINNED_RESEND = process.env.BENCH_CACHE ? join(process.env.BENCH_CACHE, "specs/e706637116ab3cf6b3ca99854c4cab4933a193c607b2b18b9d79c0cb16c68dd8.yaml") : undefined;
const HAS_UV = spawnSync("uv", ["--version"], { encoding: "utf8" }).status === 0;
const LINES_PER_OPERATION = 70;
const PY_FILE_LIMIT = 5_000;

const scratch = mkdtempSync(join(tmpdir(), "lockstep-emit-py-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function contextOf(spec: string): EmitContext {
  const text = readFileSync(spec, "utf8");
  const inputs = inputsOf({}, { cwd: ROOT, project: null, specOverride: spec, specText: text });
  const graph = graphOfView(legacyApi(spec, { text }));
  const model = planClient(graph, inputs.client, inputs.lock);
  return emitContextOf(model, graph, indexGraph(graph), inputs, "python");
}

function writeKit(name: string, result: PythonEmit): string {
  const dir = join(scratch, name);
  for (const file of [...result.files, ...(result.packageFiles ?? [])]) {
    mkdirSync(dirname(join(dir, file.path)), { recursive: true });
    writeFileSync(join(dir, file.path), file.text());
  }
  return dir;
}

async function runGates(dir: string, ctx: EmitContext): Promise<void> {
  for (const gate of pythonPack.gates(dir, ctx.model.identity)) {
    const run = await runAsync(gate.command, gate.args, { cwd: gate.cwd, timeoutMs: gate.timeoutMs });
    if (run.status !== 0) throw new Error(`${gate.id} failed (${run.status}):\n${run.stdout.slice(-4000)}\n${run.stderr.slice(-4000)}`);
  }
}

const KITS: readonly { name: string; spec: string }[] = [
  { name: "harbor", spec: join(ROOT, "examples/harbor/openapi.yaml") },
  { name: "resend", spec: join(ROOT, "test/fixtures/audit-corpus/resend.yaml") },
  // A cursor list the spec names no cursor field for (LaunchDarkly, review F2.8): the mechanics test must not walk it.
  { name: "loose-cursor", spec: join(ROOT, "test/fixtures/emit-py/loose-cursor.yaml") },
  ...(PINNED_RESEND && existsSync(PINNED_RESEND) ? [{ name: "resend-pinned", spec: PINNED_RESEND }] : []),
  ...readdirSync(SPECS).filter((file) => file.endsWith(".yaml")).sort()
    .map((file) => ({ name: `vectors-${file.slice(0, -".yaml".length)}`, spec: join(SPECS, file) })),
];

describe("the native Python pack on real specs", () => {
  for (const kit of KITS) {
    test.skipIf(!HAS_UV)(`${kit.name}: bind, budget, file limit, then compileall, import, pyright strict and the emitted tests`, async () => {
      const ctx = contextOf(kit.spec);
      const result = emitPython(ctx);
      bind(ctx.model, [result.emitted]);
      const stats = result.stats;
      expect(stats.operations).toBe([...ctx.model.operations.values()].filter((contract) => contract.names.python).length);
      expect(stats.resourceLines / stats.operations).toBeLessThanOrEqual(LINES_PER_OPERATION);
      for (const file of [...result.files, ...(result.packageFiles ?? [])]) expect(lineCount(file.text()), file.path).toBeLessThanOrEqual(PY_FILE_LIMIT);
      // Each reported binding is the kernel host's call shape: the planned Python path, no separate pager.
      for (const symbol of result.emitted.operations) {
        expect(symbol.binding?.kind).toBe("python");
        expect(symbol.binding && "path" in symbol.binding ? symbol.binding.path : []).toEqual(symbol.path);
      }
      await runGates(writeKit(kit.name, result), ctx);
    }, 600_000);
  }

  test("a resource the model names like a runtime client member: the planner renames it, the pack's scope still refuses one", () => {
    // request.yaml has a top-level resource `constants`, which the runtime client owns (its KitConstants). The
    // planner keeps clear of PY_CLIENT_MEMBERS, so it plans `constants_2`; a hand-made model that does not is refused.
    const ctx = contextOf(join(SPECS, "request.yaml"));
    const node = ctx.model.resources.children.find((child) => child.path[0] === "constants")!;
    expect(node.symbols.python?.name).toBe("constants_2");
    expect(() => emitPython(ctx)).not.toThrow();
    const children = ctx.model.resources.children.map((child) => (child === node ? { ...child, symbols: { ...child.symbols, python: { ...child.symbols.python!, name: "constants" } } } : child));
    let caught: unknown;
    try {
      emitPython({ ...ctx, model: { ...ctx.model, resources: { ...ctx.model.resources, children } } });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CodegenCollision);
    expect((caught as CodegenCollision).name).toBe("constants");
  });
});

describe("the native Python kit layout", () => {
  const ctx = contextOf(join(ROOT, "examples/harbor/openapi.yaml"));
  const result = emitPython(ctx);
  const files = new Map([...result.files, ...(result.packageFiles ?? [])].map((file) => [file.path, file] as const));

  test("vendored runtime byte for byte, a generated constants module, a user-owned hooks file and the sdk.py re-export", () => {
    for (const file of ctx.runtime.files.filter((one) => one.role !== "otel")) {
      expect(files.get(`src/harbor/_runtime/${file.to}`)?.text(), file.from).toBe(file.text);
    }
    expect(files.get("src/harbor/_runtime/_constants.py")?.text()).toContain("CONSTANTS = kit_constants(CONSTANTS_DATA)");
    expect(result.stamp.rewrites).toEqual([]);
    expect(files.get("src/harbor/lib/hooks.py")?.ownership).toBe("user");
    const sdk = files.get("sdk.py")!.text();
    expect(sdk).toContain("from harbor import *");
    expect(files.get("pyproject.toml")!.text()).toContain(`requires = ["hatchling==1.27.0"]`);
  });

  test("each method is one runtime call with its module-private descriptor, sync and async from one tree", () => {
    const orders = files.get("src/harbor/resources/orders/__init__.py")!.text();
    expect(orders).toContain("_OP_ORDERS_GET: OperationDescriptor = {");
    expect(orders).toContain("    def get(self, id: str, **request_options: Unpack[RequestOptionsArgs]) -> OrderType:");
    expect(orders).toContain("    async def get(");
    expect(orders).toContain("return await self._client.call(");
    // A list is lazy in both classes: a plain def that returns the runtime's paginator.
    expect(orders).toContain(") -> SyncPaginator[OrderType]:");
    expect(orders).toContain(") -> AsyncPaginator[OrderType]:");
    expect(orders).toContain("    paginate = list");
    // Renamed operations keep their old name and warn once.
    expect(orders).toContain(`self._client.warn_renamed("orders.list_items", "orders.items.list")`);
  });

  test("importing the package imports no resource and no type module; a resource imports on first use", async () => {
    const dir = writeKit("harbor-lazy", result);
    const probe = [
      "import sys",
      "sys.path.insert(0, 'src')",
      "import harbor",
      "loaded = lambda: sorted(m for m in sys.modules if m.startswith(('harbor.types.', 'harbor.resources.')))",
      "assert loaded() == [], loaded()",
      "client = harbor.HarborClient(api_key='k')",
      "client.orders",
      "assert 'harbor.resources.orders' in sys.modules and 'harbor.resources.customers' not in sys.modules, loaded()",
      "from harbor.types import OrderType",
      "assert OrderType.__module__ == 'harbor.types.orders'",
    ].join("\n");
    const python = pythonPack.gates(dir, ctx.model.identity).find((gate) => gate.id === "py-import")!;
    const run = await runAsync(python.command, [...python.args.slice(0, -2), "-c", probe], { cwd: dir, timeoutMs: 120_000 });
    expect(run.status, run.stderr).toBe(0);
  }, 120_000);

  test("the api.md section is read back by the api.md manifest reader", async () => {
    const text = emitApiMd(ctx, result.resources.methods);
    const manifest = await apimdReader.read({ read: async () => text, link: () => "", list: async () => [] } as never, "api.md");
    expect(manifest?.operations?.length).toBe(result.emitted.operations.length);
    expect(manifest?.operations?.[0]).toMatchObject({ verb: "GET", path: "/v1/customers", operationId: "customers.list" });
  });

  test("example and binding", () => {
    expect(pythonPack.example(ctx, "GET /v1/orders/{id}" as never)).toMatch(/^client\.orders\.get\(/);
    expect(pythonPack.binding(ctx, "POST /v1/orders" as never)).toMatchObject({
      kind: "python",
      path: ["orders", "create"],
      kwargs: { body: { mode: "fields", fields: [{ wire: "customer_id", name: "customer_id" }, { wire: "status", name: "status" }] } },
    });
  });
});

describe("the Python example call", () => {
  // GitHub's codespace publish (an example member the body schema does not declare) and release asset upload (a raw
  // bytes body): the call sent neither as the other surfaces did.
  test("sends body members no keyword names in extra_body, and a raw bytes body as bytes", () => {
    const spec = join(scratch, "open-bodies.yaml");
    writeFileSync(spec, OPEN_BODIES);
    const ctx = contextOf(spec);
    expect(pythonPack.example(ctx, "POST /publish" as never)).toMatch(/\(private=False, extra_body=\{"repository": "mona-hello"\}\)$/);
    expect(pythonPack.example(ctx, "POST /assets" as never)).toMatch(/\(body="@example\.zip"\.encode\(\)\)$/);
  });
});

const OPEN_BODIES = `openapi: 3.0.3
info: { title: Open, version: "1" }
servers: [{ url: "https://api.open.test" }]
paths:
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

describe("Python emitter helpers", () => {
  test.skipIf(!HAS_UV)("a credential keyword is spelled by the runtime's own rule (_auth.option_name)", async () => {
    const ids = ["headerKey", "bearerAuth", "X-API-Key", "api_key", "oauth2", "HTTPBearer", "petstore_auth", "v2Token", "__odd__id__"];
    const run = await runAsync("uv", ["run", "--no-project", "--python", "3.9", "--with", "typing-extensions", "--with", "httpx", "--with", "pydantic>=2.11,<2.14", "python", "-c",
      `import json, sys; sys.path.insert(0, ${JSON.stringify(join(ROOT, "runtime/python"))}); from lockstep_runtime._auth import option_name; print(json.dumps([option_name(i) for i in ${JSON.stringify(ids)}]))`,
    ], { cwd: ROOT, timeoutMs: 60_000 });
    expect(run.status, run.stderr).toBe(0);
    expect(ids.map(credentialOption)).toEqual(JSON.parse(run.stdout) as string[]);
  }, 90_000);

  test("the client takes one keyword per scheme the main credential does not name alone, and no catch-all", () => {
    expect(credentialKeywords(contextOf(join(ROOT, "examples/harbor/openapi.yaml")))).toEqual([]);
    expect(credentialKeywords(contextOf(join(SPECS, "auth.yaml"))).sort()).toEqual(["bearer_auth", "cookie_key", "header_key", "password", "query_key", "tenant_key", "username"]);
    expect(credentialKeywords(contextOf(join(SPECS, "oauth.yaml")))).toEqual(expect.arrayContaining(["client_id", "client_secret"]));
    const client = emitPython(contextOf(join(SPECS, "auth.yaml"))).files.find((file) => file.path.endsWith("/_client.py"))!.text();
    expect(client).not.toContain("**credentials");
  });

  test("model attributes keep a usable wire name and spell the rest mechanically with an alias", () => {
    expect(modelAttribute("customer_id")).toBe("customer_id");
    expect(modelAttribute("type")).toBe("type_");
    expect(modelAttribute("from")).toBe("from_");
    expect(modelAttribute("json")).toBe("json_");
    expect(modelAttribute("x-request-id")).toBe("x_request_id_");
    expect(modelAttribute("+1")).toBe("plus_1_");
    expect(modelAttribute("-1")).toBe("minus_1_");
    expect(modelAttribute("_links")).toBe("links_");
    expect(modelAttribute("model_name")).toBe("model_name_");
  });

  test("descriptor constant names", () => {
    expect(descriptorConstName("orders.items.list")).toBe("_OP_ORDERS_ITEMS_LIST");
    expect(descriptorConstName("terminalReaders.create")).toBe("_OP_TERMINAL_READERS_CREATE");
  });

  test("strongly connected modules share a component; others do not", () => {
    const graph: Record<string, string[]> = { a: ["b"], b: ["a", "c"], c: [] };
    const component = stronglyConnected(Object.keys(graph), (node) => graph[node] ?? []);
    expect(component.get("a")).toBe(component.get("b"));
    expect(component.get("c")).not.toBe(component.get("a"));
  });

  test("no file of the pack edits emitted text (decision 0.5)", () => {
    const dir = join(ROOT, "src/emit/python");
    for (const name of readdirSync(dir)) {
      const text = readFileSync(join(dir, name), "utf8");
      expect(text, name).not.toMatch(/\.replace(All)?\(|\.split\(|new RegExp\(/);
    }
  });
});

describe("the fast Python gate (review finding: it must catch a broken lazy module)", () => {
  test.skipIf(!HAS_UV)("py-import imports every module, so a resource module that fails at import fails it, and no bytecode is written", async () => {
    const ctx = contextOf(join(ROOT, "examples/harbor/openapi.yaml"));
    const dir = writeKit("fast-gate", emitPython(ctx));
    const gate = pythonPack.gates(dir, ctx.model.identity).find((row) => row.id === "py-import")!;
    expect(gate.level).toBe("fast");
    const clean = await runAsync(gate.command, gate.args, { cwd: gate.cwd, timeoutMs: gate.timeoutMs });
    expect(clean.status, clean.stderr).toBe(0);
    const resource = readdirSync(join(dir, "src", ctx.model.identity.packages.pyImport, "resources")).find((name) => name.endsWith(".py") && name !== "__init__.py")!;
    const file = join(dir, "src", ctx.model.identity.packages.pyImport, "resources", resource);
    writeFileSync(file, `${readFileSync(file, "utf8")}\nfrom ..types import DoesNotExistAnywhere  # planted\n`);
    const broken = await runAsync(gate.command, gate.args, { cwd: gate.cwd, timeoutMs: gate.timeoutMs });
    expect(broken.status).not.toBe(0);
    expect(broken.stderr).toContain("DoesNotExistAnywhere");
    const caches = spawnSync("find", [dir, "-name", "__pycache__"], { encoding: "utf8" }).stdout.trim();
    expect(caches).toBe("");
  });
});
