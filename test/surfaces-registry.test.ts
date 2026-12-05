// The surface registry and its wiring (design-pr7 4.10 and 7.1 steps 1 and 2): the switch files say legacy, so
// every kit is today's bytes and the legacy groups write only their surface's paths; the contract CLI and MCP
// renderers write only theirs, after the shared agent files rendered from the bundle and the table, and fill their
// sections of the surface contract; the hidden --renderer flag parses; the surface manifest and contract take the
// contract renderers' parts only when asked; the evidence inputs are read when a kit has them.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { planClient } from "../src/client/plan.js";
import { surfaceContractOf, surfaceManifestOf, SURFACE_CONTRACT_FILE, type CliContractSection, type McpContractSection, type SurfaceContractV2 } from "../src/client/manifest.js";
import { rendererOverrides } from "../src/commands/generate.js";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { generateKit } from "../src/kit/generate.js";
import { loadKitRuntimeBundle } from "../src/kit/agent-runtime.js";
import { inputsOf, resolveInputs, type GenerationInputs } from "../src/kit/inputs.js";
import { TABLE_INDEX_FILE, type TableIndexFile } from "../src/kit-runtime/core/row.js";
import { cliBinPath, LAYOUT, mcpBinPath, ownedBySurface } from "../src/surfaces/layout.js";
import { ENABLED, needsAgentFiles, parseRendererOverride, selectRenderers, SURFACES } from "../src/surfaces/registry.js";
import type { ApiIR } from "../src/ir.js";
import { exampleFixture } from "./fixtures/examples/context.js";

const ROOT = resolve(".");
const HARBOR = join(ROOT, "examples/harbor/openapi.yaml");
const scratch = mkdtempSync(join(tmpdir(), "lockstep-surfaces-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const text = readFileSync(HARBOR, "utf8");
const view: ApiIR = legacyApi(HARBOR, { text });
const graph = graphOfView(view);

function inputs(extra: Partial<GenerationInputs> = {}, renderers?: Parameters<typeof selectRenderers>[0]): GenerationInputs {
  const base = inputsOf({}, { cwd: ROOT, project: null, specOverride: HARBOR, specText: text, ...(renderers ? { renderers } : {}) });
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

describe("the switch files", () => {
  it("are all legacy, and an override wins for its surface only", () => {
    expect(ENABLED).toEqual({ cli: "legacy", mcp: "legacy", docs: "legacy" });
    expect(selectRenderers()).toEqual(ENABLED);
    expect(selectRenderers({ mcp: "contract" })).toEqual({ cli: "legacy", mcp: "contract", docs: "legacy" });
    expect(needsAgentFiles(selectRenderers({ docs: "contract" }))).toBe(false);
    expect(needsAgentFiles(selectRenderers({ cli: "contract" }))).toBe(true);
    expect(Object.keys(SURFACES).sort()).toEqual(["cli", "docs", "mcp"]);
  });
});

describe("generate --renderer", () => {
  it("parses repeatable <surface>=<kind> values and names a wrong one", () => {
    expect(rendererOverrides(["x.yaml", "--out", "k"])).toEqual({});
    expect(rendererOverrides(["--renderer", "cli=contract", "x.yaml", "--renderer", "mcp=contract", "--renderer", "cli=legacy"])).toEqual({ renderers: { cli: "legacy", mcp: "contract" } });
    expect(rendererOverrides(["--renderer"])).toEqual({ error: "--renderer needs <surface>=<legacy|contract>" });
    expect("error" in rendererOverrides(["--renderer", "sdk=contract"])).toBe(true);
    expect("error" in rendererOverrides(["--renderer", "cli=new"])).toBe(true);
    expect(parseRendererOverride("docs=contract")).toEqual({ surface: "docs", kind: "contract" });
  });
});

describe("legacy renderers", () => {
  const byDefault = filesByGroup(inputs());

  it("render today's groups, and each surface group writes only its own paths", () => {
    expect(byDefault.error).toBeUndefined();
    expect(byDefault.groups.has("agent")).toBe(false);
    const identity = planClient(graph, inputs().client).identity;
    for (const surface of ["cli", "mcp", "docs"] as const) {
      const paths = byDefault.groups.get(surface)!;
      expect(paths.length, surface).toBeGreaterThan(0);
      for (const path of paths) expect(ownedBySurface(surface, identity, path), `${surface} wrote ${path}`).toBe(true);
    }
    expect(byDefault.groups.get("cli")).toEqual(["cli.ts", "CLI.md"]);
    expect(byDefault.groups.get("mcp")).toEqual(["mcp.ts", "mcp-server.ts", `bin/${identity.bins.mcp}.mjs`, "MCP.md"]);
    // The legacy CLI launcher stays with the packages group, which compiles the SDK it may bundle.
    expect(byDefault.groups.get("packages")).toContain(`bin/${identity.bins.cli}.mjs`);
    expect([...byDefault.files.keys()].some((path) => path.startsWith(`${LAYOUT.agent.dir}/`))).toBe(false);
  });

  it("give the same bytes when chosen by name, and never ask for the kit runtime", () => {
    const named = filesByGroup(inputs({ agentRuntime: () => { throw new Error("a legacy generation read the kit runtime"); } }, { cli: "legacy", mcp: "legacy", docs: "legacy" }));
    expect(named.error).toBeUndefined();
    expect(named.files).toEqual(byDefault.files);
  });
});

describe("the contract CLI and MCP renderers in a generation", () => {
  const legacy = filesByGroup(inputs());
  const contract = filesByGroup(inputs({}, { cli: "contract", mcp: "contract" }));
  const identity = planClient(graph, inputs().client).identity;

  it("render the shared agent files first, then CLI and MCP groups that write only their own paths", () => {
    expect(contract.error).toBeUndefined();
    // The agent group: the bundle byte for byte, its stamp and the table.
    const bundle = loadKitRuntimeBundle(ROOT);
    for (const [path, body] of Object.entries(bundle.files)) expect(contract.files.get(`${LAYOUT.agent.runtime}/${path}`)).toBe(body);
    expect(JSON.parse(contract.files.get(LAYOUT.agent.runtimeStamp)!)).toEqual({ schema: bundle.schema, version: bundle.version, digest: bundle.digest });
    const index = JSON.parse(contract.files.get(`${LAYOUT.agent.table}/${TABLE_INDEX_FILE}`)!) as TableIndexFile;
    expect(index.order.length).toBe(planClient(graph, inputs().client).operations.size);
    const order = [...contract.groups.keys()];
    expect(order.indexOf("agent")).toBeLessThan(order.indexOf("cli"));
    for (const surface of ["cli", "mcp"] as const) {
      const paths = contract.groups.get(surface)!;
      for (const path of paths) expect(ownedBySurface(surface, identity, path), `${surface} wrote ${path}`).toBe(true);
    }
    expect(contract.groups.get("cli")).toEqual([LAYOUT.cli.entry, cliBinPath(identity), LAYOUT.cli.doc, LAYOUT.cli.surface]);
    const mcp = contract.groups.get("mcp")!;
    for (const path of [LAYOUT.mcp.entry, mcpBinPath(identity), LAYOUT.mcp.snapshot, LAYOUT.mcp.doc]) expect(mcp, path).toContain(path);
    expect(mcp.some((path) => path.startsWith(`${LAYOUT.mcp.vendor}/@modelcontextprotocol/server/`))).toBe(true);
    // No registry manifest: the project declared no npm name (D9).
    expect(mcp).not.toContain(LAYOUT.mcp.serverJson);
    for (const path of [LAYOUT.cli.legacyModule, LAYOUT.mcp.legacyServer, LAYOUT.mcp.legacyCodeMode]) expect(contract.files.has(path), path).toBe(false);
  });

  it("leave the SDK bytes alone, fill both sections of the surface contract and print the MCP mode", () => {
    for (const group of ["ts", "python", "go"]) {
      expect(contract.groups.get(group), group).toEqual(legacy.groups.get(group));
      for (const path of legacy.groups.get(group)!) expect(contract.files.get(path), path).toBe(legacy.files.get(path));
    }
    const surfaceContract = JSON.parse(contract.files.get(SURFACE_CONTRACT_FILE)!) as SurfaceContractV2;
    const legacyContract = JSON.parse(legacy.files.get(SURFACE_CONTRACT_FILE)!) as SurfaceContractV2;
    expect(surfaceContract.cli.commands.length).toBeGreaterThan(0);
    expect(surfaceContract.mcp?.tools.length).toBeGreaterThan(0);
    expect(legacyContract.cli).toEqual({ commands: [], exitCodes: [], env: [] });
    // The same CLI section the kit's cli-surface.json carries.
    const cliSurface = JSON.parse(contract.files.get(LAYOUT.cli.surface)!) as { commands: Array<{ key: string; path: string[] }> };
    expect(surfaceContract.cli.commands.map((command) => [command.key, command.path])).toEqual(cliSurface.commands.map((command) => [command.key, command.path]));
    const notices = generateKit(graph, inputs({}, { mcp: "contract" }), { view }).notices;
    expect(notices.length).toBe(1);
    expect(notices[0]).toMatch(/tokens/);
  });
});

describe("the contract docs renderer in a generation", () => {
  it("writes the documents and the examples in the docs group, keeps the writers it does not replace, and leaves the SDK, CLI and MCP bytes alone", () => {
    const legacy = filesByGroup(inputs());
    const contract = filesByGroup(inputs({}, { docs: "contract" }));
    expect(contract.error).toBeUndefined();
    const docs = contract.groups.get("docs")!;
    for (const path of ["README.md", "AGENTS.md", "MAINTAINING.md", "api.md", "llms.txt", "llms-full.txt", "openapi.overlay.yaml", "examples/catalog.yaml", "examples/ts/_adapter.ts", "examples/python/_adapter.py", "examples/go/go.mod", "CHANGELOG.md", "quickstart.mjs", "tests/smoke.mjs"]) {
      expect(docs, path).toContain(path);
    }
    for (const group of ["ts", "python", "go", "cli", "mcp"]) {
      const paths = legacy.groups.get(group);
      expect(paths, group).toBeDefined();
      expect(contract.groups.get(group), group).toEqual(paths);
      for (const path of paths!) expect(contract.files.get(path), path).toBe(legacy.files.get(path));
    }
    // The pack programs are printed from the SDK groups' own EmitContexts (capturingPacks): the same text a fresh
    // plan of each target prints.
    const fixture = exampleFixture(HARBOR);
    const programs = fixture.examples.files();
    expect(programs.length).toBeGreaterThan(10);
    for (const file of programs) expect(contract.files.get(file.path), file.path).toBe(file.text);
  });
});

describe("surface manifest and contract", () => {
  const model = planClient(graph, inputs().client);

  it("binds every MCP operation as its planned tool when the MCP renderer is the contract one", () => {
    const legacy = surfaceManifestOf(model, graph, []);
    const contract = surfaceManifestOf(model, graph, [], { mcpRenderer: "contract" });
    for (const row of contract.operations) {
      expect(row.mcp).toEqual({ kind: "mcp", mode: "tool", tool: model.operations.get(row.key as never)!.mcp.tool });
    }
    // Everything else is the same binding.
    expect(contract.operations.map(({ mcp: _mcp, ...rest }) => rest)).toEqual(legacy.operations.map(({ mcp: _mcp, ...rest }) => rest));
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

  it("carry a --renderer choice into the options only when one is given", () => {
    expect(inputs().options.renderers).toBeUndefined();
    expect(inputs({}, { mcp: "contract" }).options.renderers).toEqual({ mcp: "contract" });
  });
});
