// `inspect --json` gains the graph's model block, and the hidden `--graph` prints only that block
// (design-pr3 3.15, G2.2). The rest of the inspect output is unchanged; the product inspect still reads
// the legacy IR until the flip.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inspectModel, run } from "../src/commands/inspect.js";
import { graphDigest } from "../src/graph/hash.js";
import { lowerApi } from "../src/graph/lower.js";
import { writeGraph } from "../src/graph/serialize.js";
import { loadApi } from "../src/source/load.js";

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
    await run({ command: "inspect", argv, stdout: process.stdout, stderr: process.stderr });
  } finally {
    write.mockRestore();
  }
  return out;
}

afterEach(() => vi.restoreAllMocks());

describe("inspect model block", () => {
  it("counts the graph: size against input, decls, operations, diagnostics, digest", () => {
    const graph = graphOf(HARBOR);
    const model = inspectModel(graph);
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

  it("counts owner names and declared paginations", () => {
    const model = inspectModel(graphOf("test/fixtures/hints/polar-slice.json"));
    expect(model.hints).toEqual({ operationsWithOwnerName: 7, paginationDeclared: 4 });
  });

  it("--json prints the inspect summary with the model block", async () => {
    const json = JSON.parse(await inspect([HARBOR, "--json"])) as Record<string, unknown>;
    expect(Object.keys(json)).toEqual(["name", "version", "baseUrl", "auth", "operations", "resources", "schemas", "omitted", "degraded", "model"]);
    expect(json.operations).toBe(12);
    expect(json.model).toEqual(inspectModel(graphOf(HARBOR)));
  });

  it("--graph prints the model block only", async () => {
    const json = JSON.parse(await inspect([HARBOR, "--graph"])) as Record<string, unknown>;
    expect(json).toEqual(inspectModel(graphOf(HARBOR)));
  });

  it("without a flag prints the text it always printed", async () => {
    const text = await inspect([HARBOR]);
    expect(text).toContain("12 operations");
    expect(text).not.toContain("graphBytes");
  });
});
