// Parity on real hosts (design-pr7 stage P1): the Harbor kit, generated with the contract docs renderer, matches on
// all seven surfaces; a kit whose CLI drops a query parameter, whose MCP server drops a response field, or whose
// example calls a method that does not exist each gives the status its break names. The docs subject of `check`
// runs a README fence of such a kit through parity (seam S5-3). Needs dist (the wirekit hosts run from it), go and uv.
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { generateKit, writeKit } from "../src/kit/generate.js";
import { inputsOf } from "../src/kit/inputs.js";
import { casesFromCatalog } from "../src/parity/evidence.js";
import { checkFences } from "../src/parity/fences.js";
import { openParityKit } from "../src/parity/kit.js";
import { parityOk, runParity } from "../src/parity/matrix.js";
import type { ParityCell, ParityOptions } from "../src/parity/types.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/context.js";
import { docsSubject, fenceKey } from "../src/subjects/docs.js";
import type { ProxySession } from "../src/targets/types.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/server.js";

const ROOT = resolve(".");
const HARBOR = join(ROOT, "examples/harbor/openapi.yaml");
const FIXTURES = join(ROOT, "test/fixtures/parity");
const go = spawnSync("go", ["version"], { encoding: "utf8" }).status === 0;
const uv = spawnSync("uv", ["--version"], { encoding: "utf8" }).status === 0;
if (!go || !uv) console.warn(`parity-matrix: skipped, no ${go ? "uv" : "go"} on PATH`);

let root: string;
let kit: string;
let runtime: RuntimeContext;
let copies = 0;

function run(dir: string, options: ParityOptions) {
  return runParity(dir, { jobs: 2, ...options }, runtime, { scratch: join(root, `run-${++copies}`), goCacheDir: join(root, "go-hosts") });
}

/** A copy of the Harbor kit to break. */
function copyKit(): string {
  const dir = join(root, `kit-${++copies}`);
  cpSync(kit, dir, { recursive: true });
  return dir;
}

function edit(path: string, from: string, to: string): void {
  const text = readFileSync(path, "utf8");
  expect(text.split(from)).toHaveLength(2);
  writeFileSync(path, text.replace(from, to));
}

function cell(cells: readonly ParityCell[], example: string, surface: ParityCell["surface"]): ParityCell {
  return cells.find((row) => row.example === example && row.surface === surface)!;
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "parity-matrix-"));
  kit = join(root, "harbor");
  const text = readFileSync(HARBOR, "utf8");
  const view = legacyApi(HARBOR, { text });
  writeKit(generateKit(graphOfView(view), inputsOf({}, { cwd: ROOT, project: null, specOverride: HARBOR, specText: text }), { view }), kit);
  runtime = createRuntimeContext({ cwd: root, processEnv: { PATH: process.env.PATH, HOME: process.env.HOME }, cacheDir: join(root, "cache") });
}, 120_000);

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe.skipIf(!go || !uv)("lockstep parity on the Harbor kit", () => {
  it("matches every example on http, ts, python, python-async, go, cli and mcp; every README fence is a tested example; --record writes the http column", async () => {
    const report = await run(kit, { record: true });
    expect(report.cells.filter((row) => row.status !== "match").map((row) => `${row.example} ${row.surface} ${row.status} ${row.detail}`)).toEqual([]);
    expect(report.totals.match).toBe(13 * 6);
    expect(report.control.match).toBe(13);
    expect(report.ran).toMatchObject({ ts: { form: "compiled" }, cli: { form: "compiled" }, mcp: { form: "compiled" }, python: { form: "source" }, go: { form: "source" } });
    expect(parityOk(report)).toBe(true);
    expect(checkFences(kit)).toMatchObject({ included: 8, findings: [] });
    const recordings = JSON.parse(readFileSync(join(kit, "examples/recordings.json"), "utf8"));
    expect(recordings.schema).toBe("lockstep.recordings/1");
    expect(Object.keys(recordings.entries)).toHaveLength(13);
    expect(recordings.entries["getCustomer#minimal"]).toMatchObject({ request: { method: "GET", path: "/v1/customers/id_123" }, status: 200 });
  }, 240_000);

  // Resend's POST /contacts/imports: the example's text for a binary field went out as a Blob named "blob" (ts), a
  // str (python) and an empty file (go), and the CLI and MCP refused it, against the spec's file part named "file".
  it("sends a multipart file field's example as the same file part on every surface", async () => {
    const spec = join(root, "imports.yaml");
    writeFileSync(spec, `openapi: 3.0.3
info: { title: Imports, version: "1.0.0" }
servers: [{ url: "https://api.imports.test" }]
paths:
  /imports:
    post:
      operationId: createImport
      requestBody:
        required: true
        content:
          multipart/form-data:
            schema:
              type: object
              required: [file]
              properties:
                file: { type: string, format: binary }
                note: { type: string }
      responses: { "201": { description: ok, content: { application/json: { schema: { type: object, properties: { id: { type: string } } } } } } }
`);
    const dir = join(root, "imports");
    const text = readFileSync(spec, "utf8");
    const view = legacyApi(spec, { text });
    writeKit(generateKit(graphOfView(view), inputsOf({}, { cwd: ROOT, project: null, specOverride: spec, specText: text }), { view }), dir);
    const report = await run(dir, {});
    expect(report.cells.filter((row) => row.status !== "match").map((row) => `${row.example} ${row.surface} ${row.status} ${row.detail}`)).toEqual([]);
    expect(report.totals.match).toBe(6);
  }, 240_000);

  it("gives wire-diff on cli for a CLI that drops a query parameter", async () => {
    const dir = copyKit();
    // The example passes ?status=paid: in its values, and on its CLI line.
    const catalog = join(dir, "examples/catalog.yaml");
    const text = readFileSync(catalog, "utf8");
    const parsed = JSON.parse(text.split("\n").filter((line) => !line.startsWith("#")).join("\n"));
    parsed.entries.find((entry: { id: string }) => entry.id === "listOrders#minimal").values.query = { status: "paid" };
    writeFileSync(catalog, `${text.split("\n").filter((line) => line.startsWith("#")).join("\n")}\n${JSON.stringify(parsed, null, 2)}\n`);
    edit(join(dir, "examples/cli/orders.sh"), "# snippet-start:[listOrders#minimal]\nharbor orders list\n", "# snippet-start:[listOrders#minimal]\nharbor orders list --status=paid\n");
    const options: ParityOptions = { surfaces: ["http", "cli"], examples: ["listOrders#minimal"] };
    expect(cell((await run(dir, options)).cells, "listOrders#minimal", "cli").status).toBe("match");

    renameSync(join(dir, "bin/harbor.mjs"), join(dir, "bin/harbor-real.mjs"));
    copyFileSync(join(FIXTURES, "cli-drops-query.mjs"), join(dir, "bin/harbor.mjs"));
    const broken = cell((await run(dir, options)).cells, "listOrders#minimal", "cli");
    expect(broken).toMatchObject({ status: "wire-diff", detail: 'query: [["status","paid"]] against []' });
    expect(broken.findings.map((finding) => [finding.code, finding.blame])).toEqual([["LS-PARITY-WIRE-DIFF", "cli"]]);
  }, 120_000);

  it("gives result-diff on mcp for an MCP server that drops a response field", async () => {
    const dir = copyKit();
    renameSync(join(dir, "bin/harbor-mcp.mjs"), join(dir, "bin/harbor-mcp-real.mjs"));
    copyFileSync(join(FIXTURES, "mcp-drops-field.mjs"), join(dir, "bin/harbor-mcp.mjs"));
    const broken = cell((await run(dir, { surfaces: ["http", "mcp"], examples: ["getCustomer#minimal"] })).cells, "getCustomer#minimal", "mcp");
    expect(broken.status).toBe("result-diff");
    expect(broken.detail).toMatch(/^\/phone: ".*" against absent$/);
    expect(broken.findings.map((finding) => [finding.code, finding.blame])).toEqual([["LS-PARITY-RESULT-DIFF", "mcp"]]);
  }, 120_000);

  it("gives error, blamed on the docs, for an example that calls a method the SDK does not have", async () => {
    const dir = copyKit();
    edit(join(dir, "examples/ts/customers.ts"), "client.customers.get(", "client.customers.fetch(");
    const broken = cell((await run(dir, { surfaces: ["http", "ts"], examples: ["getCustomer#minimal"] })).cells, "getCustomer#minimal", "ts");
    expect(broken.status).toBe("error");
    expect(broken.findings.map((finding) => [finding.code, finding.blame])).toEqual([["LS-PARITY-EXAMPLE-FAILED", "docs"]]);
  }, 120_000);

  it("runs a README fence through its tested example when the docs subject of check meets a catalog kit", async () => {
    const server: RecordingServer = await startRecordingServer();
    const session: ProxySession = {
      baseUrl: server.url,
      subject: "docs",
      begin(callId, script) {
        if (script) server.load(script);
        server.openWindow(callId);
      },
      end: async () => (await server.closeWindow()).map((exchange) => ({ exchange, subject: "docs", callId: exchange.window ?? "", admitted: true })),
      refusals: () => [],
      close: async () => undefined,
    };
    const parity = openParityKit(kit);
    const docs = docsSubject(kit, { contract: parity.contract, session, runtime, scratch: join(root, "docs"), goCacheDir: join(root, "go-hosts"), credential: "lockstep-check" });
    try {
      // The static install and env fences are not examples; every example fence is bound.
      expect(docs.fences().map((fence) => fence.lang)).toEqual(["ts", "python", "ts", "python", "sh", "sh", "sh"]);
      expect(docs.unbound().size).toBe(0);
      const fence = docs.fences().find((row) => row.lang === "ts" && row.code.includes("client.customers.list()"))!;
      const script = casesFromCatalog(parity.catalog, parity.contract, parity.basePath).cases.get("listCustomers#minimal")!.script;
      const result = await docs.invoke({ callId: "fence-1", operationKey: fenceKey(fence), input: { path: {}, query: {}, headers: {}, cookies: {} }, mode: "call", script });
      expect(result.kind).toBe("ran");
      if (result.kind !== "ran") return;
      expect(result.records.map((record) => `${record.exchange.request.method} ${record.exchange.request.path}`)).toEqual(["GET /v1/customers"]);
      expect(result.outcome.kind).toBe("value");
    } finally {
      await docs.close();
      await server.close();
    }
  }, 120_000);
});
