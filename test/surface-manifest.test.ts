// Surface manifest v2 on the Harbor and Widget kits: every operation has a binding on every
// surface, and the bindings the manifest gives drive one real call per surface through wirekit,
// over a real socket to the recording server. Run `pnpm build` first (the ts, cli and mcp hosts
// are compiled entries).
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { specView, viewKit } from "./helpers/kit-gen.js";
import { commandOnPath } from "../src/python-floor.js";
import { surfaceManifestFromKit } from "../src/commands/surface-manifest.js";
import {
  bindingsFor,
  loadSpecFor,
  parseSurfaceManifest,
  readSurfaceManifest,
  SURFACE_MANIFEST_V2_FILE,
  type SurfaceManifestV2,
} from "../src/surface/manifest.js";
import { header, startRecordingServer, type LoadSpec, type RecordingServer, type Script, type WorkerTarget } from "../src/wirekit/index.js";
import { startWorker } from "../src/wirekit/worker.js";
import { writeGenerated } from "../src/write.js";
import { tableRows } from "./helpers/cli-surface.js";

function kitOf(spec: string): { dir: string; files: Record<string, string>; manifest: SurfaceManifestV2; operations: number; cleanup: () => void } {
  const text = readFileSync(resolve(spec), "utf8");
  const ir = specView(spec, text);
  const files = viewKit(ir, { sanitizeIds: true, specText: text }).files;
  const dir = mkdtempSync(join(tmpdir(), "surface-manifest-"));
  writeGenerated(dir, files);
  return { dir, files, manifest: surfaceManifestFromKit(ir, files, "code"), operations: ir.source.operationCount, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const uv = commandOnPath("uv", process.env.PATH);
const go = spawnSync("go", ["version"], { encoding: "utf8" }).status === 0;
if (!uv) console.warn("surface-manifest: python call skipped, uv is not on PATH");
if (!go) console.warn("surface-manifest: go call skipped, no go toolchain on PATH");

for (const spec of ["examples/harbor/openapi.yaml", "examples/widget/openapi.yaml"]) {
  describe(`surface manifest v2 on ${spec}`, () => {
    let kit: ReturnType<typeof kitOf>;
    beforeAll(() => {
      kit = kitOf(spec);
    });
    afterAll(() => kit?.cleanup());

    it("has every operation, each with ts, python, go, cli, mcp and docs entries", () => {
      const { manifest } = kit;
      expect(manifest.schema).toBe("lockstep.surface/v2");
      expect(manifest.operations).toHaveLength(kit.operations);
      expect(new Set(manifest.operations.map((row) => row.key)).size).toBe(manifest.operations.length);
      for (const row of manifest.operations) {
        expect(row.key).toMatch(/^[A-Z]+ \//);
        for (const surface of ["ts", "python", "go", "cli", "mcp", "docs"] as const) expect(row[surface], `${row.key} ${surface}`).toBeDefined();
      }
      for (const surface of ["ts", "python", "go", "cli", "mcp"] as const) {
        expect(manifest.packages[surface], surface).toBeDefined();
        expect(manifest.env[surface]?.credential, `${surface} credential env`).toMatch(/^[A-Z][A-Z0-9_]*$/);
      }
    });

    it("round trips through parseSurfaceManifest and readSurfaceManifest", () => {
      const text = `${JSON.stringify(kit.manifest, null, 2)}\n`;
      expect(parseSurfaceManifest(text)).toEqual(kit.manifest);
      writeFileSync(join(kit.dir, SURFACE_MANIFEST_V2_FILE), text);
      try {
        expect(readSurfaceManifest(kit.dir)).toEqual({ manifest: kit.manifest, source: "v2" });
      } finally {
        rmSync(join(kit.dir, SURFACE_MANIFEST_V2_FILE));
      }
    });

    it("refuses to upgrade a native kit that lost its v2 manifest", () => {
      // A native kit (design-pr6: it carries .lockstep/runtime.json) takes one params object in TypeScript and has no
      // Python paginate(); the v1 plan describes the legacy call shapes, so an upgrade would bind calls the SDK does
      // not take. The kit's bindings come from the generator: regenerate instead.
      rmSync(join(kit.dir, SURFACE_MANIFEST_V2_FILE), { force: true });
      writeFileSync(join(kit.dir, "ir.json"), JSON.stringify(specView(spec, readFileSync(resolve(spec), "utf8")), null, 2));
      try {
        expect(() => readSurfaceManifest(kit.dir)).toThrow(/native kit.*regenerate/);
      } finally {
        rmSync(join(kit.dir, "ir.json"), { force: true });
      }
    });

    it("upgrades a v1 kit: ts, python, cli and docs filled from its plan, go and mcp left out", () => {
      // A v1 kit: surface-manifest.json and ir.json, no surface-manifest.v2.json and no vendored runtime stamp (kits
      // gained both with the client model). Its SDK took the legacy argument order, read from ir.json. Generate no
      // longer writes the v1 file or cli.ts, so both come from the frozen kit in test/fixtures/v1-kits.
      const dir = mkdtempSync(join(tmpdir(), "surface-manifest-v1-"));
      const frozen = resolve("test/fixtures/v1-kits", spec.split("/")[1]!);
      try {
        cpSync(kit.dir, dir, { recursive: true });
        rmSync(join(dir, SURFACE_MANIFEST_V2_FILE), { force: true });
        rmSync(join(dir, ".lockstep", "runtime.json"), { force: true });
        cpSync(join(frozen, "surface-manifest.json"), join(dir, "surface-manifest.json"));
        writeFileSync(join(dir, "cli.ts"), `// The command table of a v1 kit's cli.ts.\nconst SPEC: CliSpec = ${readFileSync(join(frozen, "cli-spec.json"), "utf8").trimEnd()};\n`);
        const ir = specView(spec, readFileSync(resolve(spec), "utf8"));
        writeFileSync(join(dir, "ir.json"), JSON.stringify(ir, null, 2));
        // A command the v1 CLI ran is the fresh kit's command or one of the flat aliases the tree keeps (D6).
        const runs = new Map(tableRows(kit.files).map((row) => [row.key, [row.cli.path, ...(row.cli.aliases ?? [])].map((path) => path.join(" "))]));
        const { manifest, source } = readSurfaceManifest(dir);
        expect(source).toBe("v1-upgraded");
        expect(manifest.packages.go).toBeUndefined();
        expect(manifest.packages.mcp).toBeUndefined();
        const ops = new Map(ir.resources.flatMap((resource) => resource.operations).map((op) => [`${op.method.toUpperCase()} ${op.path}`, op]));
        for (const [index, row] of manifest.operations.entries()) {
          const fresh = kit.manifest.operations[index]!;
          const op = ops.get(row.key)!;
          expect(row.key).toBe(fresh.key);
          // The same method names; the legacy order: path values, the body, then one bag per location.
          expect(row.ts).toEqual({
            kind: "ts",
            path: fresh.ts!.path,
            args: [
              ...op.pathParams.map((param) => ({ slot: "path", name: param.name })),
              ...(op.body ? [{ slot: "body" }] : []),
              ...(op.queryParams.length ? [{ slot: "query" }] : []),
              ...(op.headerParams.length ? [{ slot: "headers" }] : []),
              ...(op.cookieParams.length ? [{ slot: "cookies" }] : []),
            ],
          });
          // The same Python keywords; a v1 kit's pageable list also had paginate().
          const { pager, ...python } = row.python!;
          expect(python).toEqual(fresh.python);
          expect(pager !== undefined).toBe(row.pageable);
          // A v1 CLI has no --raw, so its binding names no call flag and the host sends --json.
          const { argv, ...cli } = row.cli!;
          const { argv: freshArgv, callFlag, ...freshCli } = fresh.cli!;
          expect(cli).toEqual(freshCli);
          expect([row.cli!.callFlag, callFlag]).toEqual([undefined, "--raw"]);
          expect(runs.get(row.key), `${row.key}: v1 ${argv.join(" ")}, now ${freshArgv.join(" ")}`).toContain(argv.join(" "));
          expect(row.docs).toEqual(fresh.docs);
          expect(row.go).toBeUndefined();
          expect(row.mcp).toBeUndefined();
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("refuses a manifest with a wrong schema or a repeated key", () => {
      expect(() => parseSurfaceManifest(JSON.stringify({ ...kit.manifest, schema: "lockstep.surface/v1" }))).toThrow(/schema/);
      const twice = { ...kit.manifest, operations: [kit.manifest.operations[0], kit.manifest.operations[0]] };
      expect(() => parseSurfaceManifest(JSON.stringify(twice))).toThrow(/twice/);
    });
  });
}

describe("bindingsFor drives one real call per surface on Harbor", () => {
  const KEY = "GET /v1/customers/{id}";
  const customer = { id: "cus_1", email: "ada@example.com", name: "Ada", phone: null, created_at: "2026-11-18T00:00:00Z" };
  const script: Script = { steps: [{ match: { method: "GET", path: "/v1/customers/cus_1" }, respond: [{ status: 200, body: { json: customer } }] }] };
  let kit: ReturnType<typeof kitOf>;
  let server: RecordingServer;
  let cache: string;

  beforeAll(async () => {
    kit = kitOf("examples/harbor/openapi.yaml");
    server = await startRecordingServer();
    cache = mkdtempSync(join(tmpdir(), "surface-manifest-cache-"));
  });
  afterAll(async () => {
    await server?.close();
    kit?.cleanup();
    if (cache) rmSync(cache, { recursive: true, force: true });
  });

  it("names the bindings K1 proved by hand on the Harbor list", () => {
    const list = kit.manifest.operations.find((row) => row.key === "GET /v1/orders")!;
    expect(list.pageable).toBe(true);
    // The native SDKs (design-pr6 4.12): TypeScript takes one params object keyed by wire name (no field is renamed),
    // Python takes the query as keywords and list() itself iterates every page, so it has no separate pager. The Go
    // params type is the resource and method name (design-pr6 4.7).
    expect(list.ts).toEqual({ kind: "ts", path: ["orders", "list"], args: [{ slot: "params", fields: [] }] });
    expect(list.python).toEqual({
      kind: "python",
      path: ["orders", "list"],
      asyncPath: ["orders", "list"],
      kwargs: { path: [], query: ["cursor", "limit", "status", "sort"].map((wire) => ({ wire, name: wire })), headers: [], cookies: [] },
    });
    expect(list.go).toMatchObject({ service: "Orders", method: "List", pager: "ListAutoPaging", params: { type: "OrdersListParams" } });
    expect(list.cli).toEqual({ kind: "cli", argv: ["orders", "list"], positionals: [], flags: { cursor: "--cursor", limit: "--page-size", status: "--status", sort: "--sort" }, callFlag: "--raw" });
    expect(list.mcp).toEqual({ kind: "mcp", mode: "tool", tool: "harbor_orders_list" });
    expect(kit.manifest.operations.find((row) => row.key === KEY)!.pageable).toBe(false);
  });

  const cases: Array<{ target: WorkerTarget; credentials: Record<string, string>; skip?: string }> = [
    { target: "ts", credentials: { apiKey: "canary-ts" } },
    { target: "python", credentials: { api_key: "canary-python" }, ...(uv ? {} : { skip: "uv" }) },
    { target: "python-async", credentials: { api_key: "canary-python-async" }, ...(uv ? {} : { skip: "uv" }) },
    { target: "go", credentials: { apiKey: "canary-go" }, ...(go ? {} : { skip: "go" }) },
    { target: "cli", credentials: { apiKey: "canary-cli" } },
    { target: "mcp", credentials: { apiKey: "canary-mcp" } },
  ];
  for (const { target, credentials, skip } of cases) {
    it.skipIf(Boolean(skip))(`${target}: the manifest binding reaches the wire with the credential`, async () => {
      const spec: LoadSpec = { ...loadSpecFor(kit.manifest, target, kit.dir), credentials, bindings: bindingsFor(kit.manifest, target) };
      const worker = await startWorker(server, spec, { callTimeoutMs: 60_000, cacheDir: cache });
      try {
        const result = await worker.call(KEY, { path: { id: "cus_1" } }, "call", { script });
        expect(result.outcome).toEqual({ kind: "value", value: customer });
        expect(result.wire).toHaveLength(1);
        expect(result.wire[0]!.request.method).toBe("GET");
        expect(result.wire[0]!.request.path).toBe("/v1/customers/cus_1");
        expect(header(result.wire[0]!.request, "authorization")).toBe(`Bearer ${Object.values(credentials)[0]}`);
      } finally {
        await worker.close();
      }
    }, 120_000);
  }
});

describe("the MCP tool bindings reach the wire on a kit past the search threshold", () => {
  // MCP_SEARCH_THRESHOLD is 30: with 31 operations the kit's server starts in search mode, which lists
  // none of the one-per-operation tools the manifest binds.
  const KEY = "GET /things30/{id}";
  const thing = { id: "t_1" };
  const script: Script = { steps: [{ match: { method: "GET", path: "/things30/t_1" }, respond: [{ status: 200, body: { json: thing } }] }] };
  let kit: ReturnType<typeof kitOf>;
  let server: RecordingServer;
  let cache: string;
  let specDir: string;

  beforeAll(async () => {
    const paths: Record<string, unknown> = {};
    for (let index = 0; index < 31; index += 1) {
      paths[`/things${index}/{id}`] = {
        get: {
          operationId: `getThing${index}`,
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } } } } } } },
        },
      };
    }
    const spec = {
      openapi: "3.0.3",
      info: { title: "Wide", version: "1.0.0" },
      servers: [{ url: "https://wide.example.com" }],
      security: [{ bearer: [] }],
      components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
      paths,
    };
    specDir = mkdtempSync(join(tmpdir(), "surface-manifest-wide-"));
    const path = join(specDir, "openapi.json");
    writeFileSync(path, JSON.stringify(spec));
    kit = kitOf(path);
    server = await startRecordingServer();
    cache = mkdtempSync(join(tmpdir(), "surface-manifest-cache-"));
  });
  afterAll(async () => {
    await server?.close();
    kit?.cleanup();
    for (const dir of [cache, specDir]) if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("mcp: the server is started in tools mode, so the bound tool is listed and called", async () => {
    // The legacy mcp-server.ts wrote its default mode into the file ("search" past 30 operations). The contract
    // server picks search by itself once tools/list passes its token budget (--mode auto), so the binding starts
    // it with --mode tools and the tool it names is listed whatever the kit's size.
    const row = kit.manifest.operations.find((candidate) => candidate.key === KEY)!;
    expect(row.mcp?.mode).toBe("tool");
    const spec: LoadSpec = { ...loadSpecFor(kit.manifest, "mcp", kit.dir), credentials: { apiKey: "canary-wide" }, bindings: bindingsFor(kit.manifest, "mcp") };
    expect(JSON.stringify(spec.client)).toContain('"args":["--mode","tools",');
    const worker = await startWorker(server, spec, { callTimeoutMs: 60_000, cacheDir: cache });
    try {
      const result = await worker.call(KEY, { path: { id: "t_1" } }, "call", { script });
      expect(result.outcome).toEqual({ kind: "value", value: thing });
      expect(result.wire).toHaveLength(1);
      expect(result.wire[0]!.request.path).toBe("/things30/t_1");
      expect(header(result.wire[0]!.request, "authorization")).toBe("Bearer canary-wide");
    } finally {
      await worker.close();
    }
  }, 120_000);
});

describe("the MCP tool binding of a destructive operation reaches the wire", () => {
  // The kit's server denies destructive operations unless the operator lists them, and in tools mode a denied
  // operation is not listed at all: a load spec for calling the bound tools enables them, as tools mode lists them.
  const KEY = "DELETE /things/{id}";
  const script: Script = { steps: [{ match: { method: "DELETE", path: "/things/t_1" }, respond: [{ status: 204 }] }] };
  let kit: ReturnType<typeof kitOf>;
  let server: RecordingServer;
  let cache: string;
  let specDir: string;

  beforeAll(async () => {
    const spec = {
      openapi: "3.0.3",
      info: { title: "Things", version: "1.0.0" },
      servers: [{ url: "https://things.example.com" }],
      security: [{ bearer: [] }],
      components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
      paths: {
        "/things/{id}": {
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          get: { operationId: "getThing", responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } } } } } } } },
          delete: { operationId: "deleteThing", responses: { "204": { description: "gone" } } },
        },
      },
    };
    specDir = mkdtempSync(join(tmpdir(), "surface-manifest-destructive-"));
    const path = join(specDir, "openapi.json");
    writeFileSync(path, JSON.stringify(spec));
    kit = kitOf(path);
    server = await startRecordingServer();
    cache = mkdtempSync(join(tmpdir(), "surface-manifest-cache-"));
  });
  afterAll(async () => {
    await server?.close();
    kit?.cleanup();
    for (const dir of [cache, specDir]) if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("mcp: every bound tool loads, the delete among them, and the delete is sent", async () => {
    expect(kit.manifest.operations.find((candidate) => candidate.key === KEY)?.mcp?.mode).toBe("tool");
    const spec: LoadSpec = { ...loadSpecFor(kit.manifest, "mcp", kit.dir), credentials: { apiKey: "canary-things" }, bindings: bindingsFor(kit.manifest, "mcp") };
    const worker = await startWorker(server, spec, { callTimeoutMs: 60_000, cacheDir: cache });
    try {
      expect((await worker.load(spec)).missing).toEqual([]);
      const result = await worker.call(KEY, { path: { id: "t_1" } }, "call", { script });
      expect(result.wire).toHaveLength(1);
      expect(result.wire[0]!.request.method).toBe("DELETE");
      expect(result.wire[0]!.request.path).toBe("/things/t_1");
    } finally {
      await worker.close();
    }
  }, 120_000);
});
