// No silent loss (design-pr3 4.3, the AR-17 rule): every operation the graph cannot type says why. Run on
// every fixture spec; with LOCKSTEP_CORPUS_SPECS (a JSON file mapping ids to spec paths) also on that list,
// for example the 15-spec smoke, the pinned 53 or the large specs.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { graphOfDocument, lowerApi } from "../src/graph/lower.js";
import type { ApiGraph } from "../src/graph/types.js";
import { loadApi } from "../src/source/load.js";
import { fixtureSpecs } from "./support/graph-diff.js";
import { undiagnosedLoss, untypedSites } from "./support/graph-loss.js";

function graphOf(file: string): ApiGraph {
  return graphOfDocument(loadApi(file, { text: readFileSync(file, "utf8") }));
}

const UNTYPED = `
openapi: 3.0.3
info: { title: Untyped, version: 1.0.0 }
paths:
  /notes:
    get:
      responses:
        "200": { description: ok, content: { application/json: { example: { id: n_1 } } } }
    post:
      requestBody: { content: { application/json: { schema: {} } } }
      responses:
        "201": { $ref: "#/components/responses/Created" }
  /notes/{id}:
    get:
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses:
        "200": { description: ok, content: { application/json: { schema: { type: object, properties: { id: { type: string } } } } } }
components:
  responses:
    Created: { description: created, content: { application/json: {} } }
`;

describe("every untyped operation is diagnosed", () => {
  it("writes media.untyped for a JSON media with no schema or an empty one, inline or in a component response", () => {
    const graph = lowerApi(loadApi("untyped.yaml", { text: UNTYPED }));
    const untyped = [...graph.operations.values()].filter((node) => untypedSites(graph, node).length).map((node) => node.key);
    expect(untyped).toEqual(["GET /notes", "POST /notes"]);
    const rows = graph.diagnostics.filter((row) => row.code === "media.untyped").map((row) => `${row.severity} ${row.pointer}`);
    expect(rows).toEqual([
      "info #/components/responses/Created/content/application~1json",
      "info #/paths/~1notes/get/responses/200/content/application~1json",
      "info #/paths/~1notes/post/requestBody/content/application~1json",
    ]);
    expect(undiagnosedLoss(graph)).toEqual([]);
    // The rule bites: without those rows both operations are silent losses, with the sites that lost their type.
    const silent = undiagnosedLoss({ ...graph, diagnostics: graph.diagnostics.filter((row) => row.code !== "media.untyped") });
    expect(silent.map((loss) => [loss.operation, loss.sites.map((site) => site.site)])).toEqual([
      ["GET /notes", ["success"]],
      ["POST /notes", ["success", "body"]],
    ]);
  });

  for (const spec of fixtureSpecs()) {
    it(`${spec.id}: 0 undiagnosed`, () => {
      expect(undiagnosedLoss(graphOf(spec.file))).toEqual([]);
    });
  }

  const list = process.env.LOCKSTEP_CORPUS_SPECS;
  describe.runIf(list && existsSync(list))("the corpus list in LOCKSTEP_CORPUS_SPECS", () => {
    const specs = list && existsSync(list) ? (JSON.parse(readFileSync(list, "utf8")) as Record<string, string>) : {};
    for (const [id, file] of Object.entries(specs)) {
      it(`${id}: 0 undiagnosed`, () => {
        expect(undiagnosedLoss(graphOf(file))).toEqual([]);
      }, 120_000);
    }
  });
});
