// The surface registry and its wiring (design-pr7 4.10 and 7.3): one renderer per surface. The CLI, MCP and docs
// renderers write only their own paths, after the shared agent files rendered from the bundle and the table, and
// fill their sections of the surface contract; the surface manifest binds the planned MCP tools; the evidence
// inputs are read when a kit has them.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { planClient } from "../src/client/plan.js";
import { surfaceContractOf, surfaceManifestOf, SURFACE_CONTRACT_FILE, type CliContractSection, type McpContractSection, type SurfaceContractV2 } from "../src/client/manifest.js";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { generateKit } from "../src/kit/generate.js";
import { loadKitRuntimeBundle } from "../src/kit/agent-runtime.js";
import { inputsOf, resolveInputs, type GenerationInputs } from "../src/kit/inputs.js";
import { TABLE_INDEX_FILE, type TableIndexFile } from "../src/kit-runtime/core/row.js";
import { cliBinPath, LAYOUT, mcpBinPath, ownedBySurface } from "../src/surfaces/layout.js";
import { SURFACE_IDS, SURFACES } from "../src/surfaces/registry.js";
import type { ApiIR } from "../src/ir.js";
import { exampleFixture } from "./fixtures/examples/context.js";

const ROOT = resolve(".");
const HARBOR = join(ROOT, "examples/harbor/openapi.yaml");
const scratch = mkdtempSync(join(tmpdir(), "lockstep-surfaces-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const text = readFileSync(HARBOR, "utf8");
const view: ApiIR = legacyApi(HARBOR, { text });
const graph = graphOfView(view);

function inputs(extra: Partial<GenerationInputs> = {}): GenerationInputs {
  const base = inputsOf({}, { cwd: ROOT, project: null, specOverride: HARBOR, specText: text });
  return { ...base, ...extra };
}

/** Each file of a generation with the group that wrote it; stops at the first error and returns it. */
function filesByGroup(generation: GenerationInputs): { groups: Map<string, string[]>; files: Map<string, string>; error?: unknown } {
  const groups = new Map<string, string[]>();
  const files = new Map<string, string>();
  let pending: string[] = [];
  try {
    for (const file of generateKit(graph, generation, { view }).files((group) => {
      groups.set(group, pending);
      pending = [];
    })) {
      pending.push(file.path);
      files.set(file.path, file.text());
    }
  } catch (error) {
    return { groups, files, error };
  }
  return { groups, files };
}

describe("the registry", () => {
  it("names one renderer per surface", () => {
    expect(Object.keys(SURFACES).sort()).toEqual(["cli", "docs", "mcp"]);
    expect([...SURFACE_IDS].sort()).toEqual(["cli", "docs", "mcp"]);
  });
});

describe("the CLI and MCP renderers in a generation", () => {
  const generation = filesByGroup(inputs());
  const identity = planClient(graph, inputs().client).identity;

  it("render the shared agent files first, then CLI and MCP groups that write only their own paths", () => {
    expect(generation.error).toBeUndefined();
    // The agent group: the bundle byte for byte, its stamp and the table.
    const bundle = loadKitRuntimeBundle(ROOT);
    for (const [path, body] of Object.entries(bundle.files)) expect(generation.files.get(`${LAYOUT.agent.runtime}/${path}`)).toBe(body);
    expect(JSON.parse(generation.files.get(LAYOUT.agent.runtimeStamp)!)).toEqual({ schema: bundle.schema, version: bundle.version, digest: bundle.digest });
    const index = JSON.parse(generation.files.get(`${LAYOUT.agent.table}/${TABLE_INDEX_FILE}`)!) as TableIndexFile;
    expect(index.order.length).toBe(planClient(graph, inputs().client).operations.size);
    const order = [...generation.groups.keys()];
    expect(order.indexOf("agent")).toBeLessThan(order.indexOf("cli"));
    for (const surface of ["cli", "mcp", "docs"] as const) {
      const paths = generation.groups.get(surface)!;
      expect(paths.length, surface).toBeGreaterThan(0);
      for (const path of paths) expect(ownedBySurface(surface, identity, path), `${surface} wrote ${path}`).toBe(true);
    }
    expect(generation.groups.get("cli")).toEqual([LAYOUT.cli.entry, cliBinPath(identity), LAYOUT.cli.doc, LAYOUT.cli.surface]);
    const mcp = generation.groups.get("mcp")!;
    for (const path of [LAYOUT.mcp.entry, mcpBinPath(identity), LAYOUT.mcp.snapshot, LAYOUT.mcp.doc]) expect(mcp, path).toContain(path);
    expect(mcp.some((path) => path.startsWith(`${LAYOUT.mcp.vendor}/@modelcontextprotocol/server/`))).toBe(true);
    // No registry manifest: the project declared no npm name (D9).
    expect(mcp).not.toContain(LAYOUT.mcp.serverJson);
    // The legacy modules are gone (stage x1-switch-cut), and so is the v1 surface manifest.
    for (const path of [LAYOUT.cli.legacyModule, LAYOUT.mcp.legacyServer, LAYOUT.mcp.legacyCodeMode, "surface-manifest.json"]) expect(generation.files.has(path), path).toBe(false);
  });

  it("fill both sections of the surface contract and print the MCP mode", () => {
    const surfaceContract = JSON.parse(generation.files.get(SURFACE_CONTRACT_FILE)!) as SurfaceContractV2;
    expect(surfaceContract.cli.commands.length).toBeGreaterThan(0);
    expect(surfaceContract.mcp?.tools.length).toBeGreaterThan(0);
    // The same CLI section the kit's cli-surface.json carries.
    const cliSurface = JSON.parse(generation.files.get(LAYOUT.cli.surface)!) as { commands: Array<{ key: string; path: string[] }> };
    expect(surfaceContract.cli.commands.map((command) => [command.key, command.path])).toEqual(cliSurface.commands.map((command) => [command.key, command.path]));
    const notices = generateKit(graph, inputs(), { view }).notices;
    // The writes sent with no consent first (src/surfaces/notices.ts), then the MCP mode.
    expect(notices.length).toBe(2);
    expect(notices[0]).toMatch(/^safety: \d+ writes are sent with no --yes and no approval/);
    expect(notices[1]).toMatch(/tokens/);
  });
});

describe("the docs renderer in a generation", () => {
  it("writes the documents and the examples in the docs group", () => {
    const generation = filesByGroup(inputs());
    expect(generation.error).toBeUndefined();
    const docs = generation.groups.get("docs")!;
    for (const path of ["README.md", "AGENTS.md", "MAINTAINING.md", "api.md", "llms.txt", "llms-full.txt", "openapi.overlay.yaml", "examples/catalog.yaml", "examples/ts/_adapter.ts", "examples/python/_adapter.py", "examples/go/go.mod", "CHANGELOG.md", "quickstart.mjs", "tests/smoke.mjs"]) {
      expect(docs, path).toContain(path);
    }
    // The pack programs are printed from the SDK groups' own EmitContexts (capturingPacks): the same text a fresh
    // plan of each target prints.
    const fixture = exampleFixture(HARBOR);
    const programs = fixture.examples.files();
    expect(programs.length).toBeGreaterThan(10);
    for (const file of programs) expect(generation.files.get(file.path), file.path).toBe(file.text);
  });
});

describe("surface manifest and contract", () => {
  const model = planClient(graph, inputs().client);

  it("binds every MCP operation as its planned tool", () => {
    const manifest = surfaceManifestOf(model, graph, []);
    for (const row of manifest.operations) {
      expect(row.mcp).toEqual({ kind: "mcp", mode: "tool", tool: model.operations.get(row.key as never)!.mcp.tool });
    }
  });

  it("takes the CLI positionals and flags from the contract", () => {
    const manifest = surfaceManifestOf(model, graph, []);
    for (const row of manifest.operations) {
      const contract = model.operations.get(row.key as never)!;
      if (!row.cli) continue;
      expect(row.cli.positionals).toEqual(contract.cli.subject.map((id) => contract.fields.find((field) => field.id === id)!.wire));
    }
  });

  it("keeps empty CLI and MCP sections without the renderers' parts, and takes them when given", () => {
    expect(surfaceContractOf(model)).toEqual(surfaceContractOf(model, {}));
    expect(surfaceContractOf(model).cli).toEqual({ commands: [], exitCodes: [], env: [] });
    const cli: CliContractSection = { commands: [], globalFlags: [{ flag: "--json", type: "boolean" }], exitCodes: [{ code: 0, name: "ok", meaning: "done" }], env: [], envelopes: { list: ["data", "next"], error: ["error"] } };
    const mcp: McpContractSection = { tools: [], metaTools: [], mode: "tools", protocols: ["2025-11-25"], env: [] };
    const filled = surfaceContractOf(model, { cli, mcp });
    expect(filled.cli).toEqual(cli);
    expect(filled.mcp).toEqual(mcp);
  });
});

/** Every import specifier of the TypeScript files under `dir`, with the file it is in. */
function importsUnder(dir: string): Array<{ file: string; from: string }> {
  const out: Array<{ file: string; from: string }> = [];
  for (const name of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    if (!name.endsWith(".ts")) continue;
    const file = join(dir, name);
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/(?:^|\n)\s*(?:import|export)\s[^"';]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)) {
      out.push({ file, from: (match[1] ?? match[2])! });
    }
  }
  return out;
}

describe("import rules (design-pr7 decisions 2 and 3)", () => {
  it("keeps renderers off the graph, the source, the legacy IR and the legacy emitters", () => {
    const dir = join(ROOT, "src/surfaces");
    const forbidden = ["src/graph", "src/source", "src/ir.ts", "src/legacy-emit"].map((path) => join(ROOT, path));
    for (const { file, from } of importsUnder(dir)) {
      if (!from.startsWith(".")) continue;
      const target = resolve(dirname(file), from).replace(/\.js$/, ".ts");
      expect(forbidden.some((path) => target === path || target.startsWith(`${path}/`)), `${file} imports ${from}`).toBe(false);
    }
  });

  it("lets the kit runtime import Node built-ins and its own folder only, and the MCP server package from its one module", () => {
    const dir = join(ROOT, "src/kit-runtime");
    const server = join(dir, "mcp/server.ts");
    for (const { file, from } of importsUnder(dir)) {
      if (from.startsWith("node:")) continue;
      // Decision D2: the official server package, imported by src/kit-runtime/mcp/server.ts alone.
      if (from === "@modelcontextprotocol/server" || from === "@modelcontextprotocol/server/stdio") {
        expect(file, `${file} imports ${from}`).toBe(server);
        continue;
      }
      expect(from.startsWith("."), `${file} imports the package ${from}`).toBe(true);
      expect(resolve(dirname(file), from).startsWith(`${dir}/`), `${file} imports ${from} from outside src/kit-runtime`).toBe(true);
    }
  });
});

describe("generation inputs", () => {
  it("read a kit's recordings and contract evidence when present, and refuse a file that is not one", () => {
    const kit = join(scratch, "evidence");
    mkdirSync(join(kit, "examples"), { recursive: true });
    mkdirSync(join(kit, ".lockstep"), { recursive: true });
    const recordings = { schema: "lockstep.recordings/1", graph: "sha256:0", entries: {} };
    const contracts = { schema: "lockstep.contracts/1", graph: "sha256:0", operations: { "GET /v1/customers": { status: "verified", evidence: [] } } };
    writeFileSync(join(kit, LAYOUT.docs.recordings), JSON.stringify(recordings));
    writeFileSync(join(kit, LAYOUT.contracts), JSON.stringify(contracts));
    const read = resolveInputs(kit, { cwd: kit, project: null, specOverride: HARBOR, specText: text });
    expect(read.recordings).toEqual(recordings);
    expect(read.contracts).toEqual(contracts);
    expect(typeof read.agentRuntime).toBe("function");

    writeFileSync(join(kit, LAYOUT.contracts), JSON.stringify({ schema: "other" }));
    expect(() => resolveInputs(kit, { cwd: kit, project: null, specOverride: HARBOR, specText: text })).toThrow(/is not a lockstep.contracts\/1 file/);
    rmSync(join(kit, LAYOUT.contracts));
    writeFileSync(join(kit, LAYOUT.docs.recordings), "{");
    expect(() => resolveInputs(kit, { cwd: kit, project: null, specOverride: HARBOR, specText: text })).toThrow(/recordings.json: not JSON/);
  });
});
