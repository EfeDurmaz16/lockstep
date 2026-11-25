// `inspect --json` gains the graph's model block, and the hidden `--graph` prints only that block, with the
// size of the graph file (design-pr3 3.15, G2.2; DECISIONS.md 2026-11-25). The rest of the inspect output is
// unchanged: inspect reads the spec once; the text is the legacy view's, and the JSON counts the graph.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inspectModel, run } from "../src/commands/inspect.js";
import { BOOLEAN_FLAGS } from "../src/commands/flags.js";
import { sources, warnIfStub } from "../src/commands/spec-load.js";
import { CanonicalHasher, graphDigest } from "../src/graph/hash.js";
import { legacyApi, legacyViews } from "../src/graph/legacy.js";
import { lowerApi } from "../src/graph/lower.js";
import { measureGraph, writeGraph } from "../src/graph/serialize.js";
import { loadApi } from "../src/source/load.js";
import { formatInspect } from "../src/adapter.js";
import { parseV1 } from "./support/parse-v1/index.js";
import { corpusSpecs } from "./support/corpus.js";
import { createRuntimeContext } from "../src/runtime/index.js";

const HARBOR = "examples/harbor/openapi.yaml";

function graphOf(file: string) {
  return lowerApi(loadApi(file, { text: readFileSync(file, "utf8") }));
}

async function inspect(argv: string[]): Promise<string> {
  let out = "";
  const write = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  });
  try {
    await run({ command: "inspect", argv, stdout: process.stdout, stderr: process.stderr, runtime: createRuntimeContext() });
  } finally {
    write.mockRestore();
  }
  return out;
}

afterEach(() => vi.restoreAllMocks());

describe("inspect model block", () => {
  it("counts the graph: size against input, decls, operations, diagnostics, digest", () => {
    const graph = graphOf(HARBOR);
    const model = inspectModel(graph, measureGraph(graph));
    let written = "";
    const digest = writeGraph(graph, { write: (line) => void (written += line) });
    expect(model).toMatchObject({
      format: "lockstep.graph/2",
      digest,
      inputBytes: graph.source.inputBytes,
      graphBytes: Buffer.byteLength(written),
      types: graph.types.size,
      operations: 12,
      declaredOperations: graph.source.declaredOperations,
      hints: { operationsWithOwnerName: 0, paginationDeclared: 0 },
    });
    expect(model.digest).toBe(graphDigest(graph));
    const bySeverity = { operation: 0, degraded: 0, info: 0 };
    for (const row of graph.diagnostics) bySeverity[row.severity] += 1;
    expect(model.diagnostics).toEqual(bySeverity);
  });

  it("hashes the graph once: the digest comes from the pass that counts the bytes", () => {
    // inspect used to write the graph for its size and then hash every node again for the digest, which was
    // a third of its time on a large spec. Each node digest is one hasher, so the hashers are the count.
    const graph = graphOf(HARBOR);
    const hashers = (work: () => void): number => {
      const spy = vi.spyOn(CanonicalHasher.prototype, "digest");
      work();
      const count = spy.mock.calls.length;
      spy.mockRestore();
      return count;
    };
    const oneWrite = hashers(() => void writeGraph(graph, { write: () => undefined }));
    // One hasher per node, one each for the api, auth and events records, one for the digest over them all.
    // The writer also asks for every decl's structural digest, to leave out the ones it can predict: the
    // lowerer computed those for the shapes it froze, so they are read, not hashed again.
    expect(oneWrite).toBe(graph.types.size + graph.responses.byId.size + graph.errorTypes.size + graph.operations.size + 4);
    expect(hashers(() => void inspectModel(graph, measureGraph(graph)))).toBe(oneWrite);
    expect(measureGraph(graph)).toEqual({ digest: graphDigest(graph), bytes: inspectModel(graph, measureGraph(graph)).graphBytes });
  });

  it("packs each record once when it writes the graph", () => {
    // The writer packed every decl twice: once to find the records that repeat an earlier one, once to write
    // the line. Reading a node's own keys is what a pack and a node digest each do exactly once, so a decl
    // whose keys are counted shows how many times the writer walked it: one pack and one digest.
    const graph = graphOf(HARBOR);
    const [id, decl] = [...graph.types].find(([, item]) => item.origin === "component")!;
    let keyReads = 0;
    const counted = new Proxy(decl, {
      ownKeys(target) {
        keyReads += 1;
        return Reflect.ownKeys(target);
      },
    });
    const withCounted = { ...graph, types: new Map([...graph.types].map(([key, item]) => [key, key === id ? counted : item] as const)) };
    let written = "";
    const digest = writeGraph(withCounted, { write: (line) => void (written += line) });
    expect(keyReads).toBe(2);
    // The counted graph writes the same file.
    let plain = "";
    expect(writeGraph(graph, { write: (line) => void (plain += line) })).toBe(digest);
    expect(written).toBe(plain);
  });

  it("counts owner names and declared paginations", () => {
    const model = inspectModel(graphOf("test/fixtures/hints/polar-slice.json"));
    expect(model.hints).toEqual({ operationsWithOwnerName: 7, paginationDeclared: 4 });
  });

  it("--json prints the inspect summary with the model block", async () => {
    const json = JSON.parse(await inspect([HARBOR, "--json"])) as Record<string, unknown>;
    // `sources` names the reader of each loss list (two readers until PR 9; DECISIONS.md 2026-11-23).
    expect(Object.keys(json)).toEqual(["name", "version", "baseUrl", "auth", "operations", "resources", "schemas", "omitted", "degraded", "sources", "model"]);
    expect(Object.keys(json.sources as object)).toEqual(["omitted", "degraded", "model.diagnostics"]);
    expect(json.operations).toBe(12);
    expect(json.model).toEqual(inspectModel(graphOf(HARBOR)));
  });

  it("--json packs no record: the model block has the digest and no graphBytes", async () => {
    // Counting graph.ndjson packs every record, which on PagerDuty was 77 ms of a 290 ms run and more than
    // reading the spec. The JSON keeps the digest (every node hashed once) and leaves the size to --graph.
    const graph = graphOf(HARBOR);
    const hashed = vi.spyOn(CanonicalHasher.prototype, "digest");
    const model = inspectModel(graph);
    // One hasher per node, one each for api, auth and events, one for the digest over them all; no record text.
    expect(hashed.mock.calls.length).toBe(graph.types.size + graph.responses.byId.size + graph.errorTypes.size + graph.operations.size + 4);
    hashed.mockRestore();
    expect(model.digest).toBe(graphDigest(graph));
    expect("graphBytes" in model).toBe(false);
    const json = JSON.parse(await inspect([HARBOR, "--json"])) as { model: Record<string, unknown> };
    expect(Object.keys(json.model)).toEqual(["format", "digest", "inputBytes", "types", "operations", "declaredOperations", "diagnostics", "hints"]);
  });

  it("--graph prints the model block only, with the size of the graph file", async () => {
    const json = JSON.parse(await inspect([HARBOR, "--graph"])) as Record<string, unknown>;
    const graph = graphOf(HARBOR);
    expect(json).toEqual(inspectModel(graph, measureGraph(graph)));
    expect(json.graphBytes).toBe(measureGraph(graph).bytes);
    expect(Object.keys(json)).toEqual(["format", "digest", "inputBytes", "graphBytes", "types", "operations", "declaredOperations", "diagnostics", "hints"]);
  });

  it("--graph is a flag the command line accepts", () => {
    // The flag was read by the command and refused by the flag check in front of it, so no run reached it.
    expect(BOOLEAN_FLAGS.has("--graph")).toBe(true);
  });

  it("--json reads the legacy view's counts without building the view", async () => {
    // The view built every operation, parameter and schema node to print nine counts and two lists.
    const built = legacyViews.built;
    const json = JSON.parse(await inspect([HARBOR, "--json"])) as Record<string, unknown>;
    expect(legacyViews.built).toBe(built);
    const view = legacyApi(HARBOR, { mode: "by-reference" });
    expect({ ...json, model: undefined, sources: undefined }).toEqual({
      name: view.name,
      version: view.version,
      baseUrl: view.baseUrl,
      auth: view.auth,
      operations: view.source.operationCount,
      resources: view.resources.length,
      schemas: Object.keys(view.schemas).length,
      omitted: view.omitted ?? [],
      degraded: view.degraded ?? [],
      model: undefined,
      sources: undefined,
    });
  });

  it("reads the spec file once: the stub notice is handed the text the loader read, unless the file changed", async () => {
    // The stub notice at the end of the run read the whole spec a second time (2.8 MB on PagerDuty).
    const read = vi.spyOn(sources, "read");
    await inspect([HARBOR, "--json"]);
    expect(read.mock.calls.length).toBe(1);
    // A file that changed since the loader read it is read again, so the notice never judges old text.
    const copy = join(mkdtempSync(join(tmpdir(), "lockstep-inspect-")), "openapi.yaml");
    writeFileSync(copy, readFileSync(HARBOR, "utf8"));
    await inspect([copy, "--json"]);
    read.mockClear();
    const notice = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    writeFileSync(copy, `${readFileSync(HARBOR, "utf8")}\n# Stub written by lockstep init.\n`);
    warnIfStub([copy]);
    expect(read.mock.calls.length).toBe(1);
    expect(notice.mock.calls.map(([text]) => String(text)).join("")).toContain("stub");
  });

  it("without a flag prints the text it always printed", async () => {
    const text = await inspect([HARBOR]);
    expect(text).toContain("12 operations");
    expect(text).not.toContain("graphBytes");
  });
});

// After the flip inspect reads the graph and its legacy view (with the loss pass), and the text is the text
// the v1 parser gave, byte for byte: the operation table, the omitted list and the reduced-fidelity block.
describe("inspect text after the flip", () => {
  // v1 read a percent-escaped $ref as unresolved. The loader decodes it (RFC 6901 section 6), so v1 is given
  // the document the loader reads when the text holds such a ref (DigitalOcean's bundled spec).
  const v1Input = (file: string, text: string): string => (/\$ref["']?\s*:\s*["']?#[^"'\s]*%[0-9A-Fa-f]{2}/.test(text) ? JSON.stringify(loadApi(file, { text }).root) : text);
  const v1Text = (file: string): string => {
    const text = readFileSync(file, "utf8");
    return formatInspect(parseV1(file, v1Input(file, text)));
  };
  for (const file of [HARBOR, "examples/widget/openapi.yaml"]) {
    it(`${file}: the text v1 printed`, async () => {
      expect(await inspect([file])).toBe(v1Text(file));
    });
  }

  /**
   * Lines that differ on purpose, per corpus id: a ref'd response is typed now (response-ref-now-typed), so a
   * list-shaped GET that answers one object reads as get, not list (pagerduty from the smoke set; the others
   * are pinned corpus specs).
   */
  const EXPECTED_LINES: Record<string, number> = {
    pagerduty: 6,
    "s53-guru-launchdarkly.com": 1,
    "s53-guru-frankiefinancial.io": 3,
    "s53-guru-spotify.com_sonallux": 2,
    cloudflare: 4,
    // v1 never followed a parameter $ref into paths (#/paths/~1v2~1account~1keys/get/parameters/0); the graph
    // does, so 38 lists read their page parameter and page by number, and 8 typed singletons read as get.
    "s53-digitalocean-bundled": 46,
  };
  /** A changed line is a list read as get, or (where the spec's page parameters are refs into paths) a list that now pages. */
  const PAGED_BY_PATH_REF = new Set(["s53-digitalocean-bundled"]);
  const specs = Object.entries(corpusSpecs("graph-lower-inspect"));
  for (const [id, file] of specs) {
    it(`${id}: the text v1 printed, but for listed lines`, async () => {
      const ours = (await inspect([file])).split("\n");
      const theirs = v1Text(file).split("\n");
      expect(ours.length).toBe(theirs.length);
      const changed = ours.filter((line, index) => line !== theirs[index]);
      expect(changed.length).toBe(EXPECTED_LINES[id] ?? 0);
      for (const line of changed) {
        if (PAGED_BY_PATH_REF.has(id) && / \| list \| GET \| .* \| page:page \|$/.test(line)) continue;
        expect(line).toMatch(/^\| [^|]+ \| [^|]+ \| get \| GET \|/);
      }
    }, 120_000);
  }
});
