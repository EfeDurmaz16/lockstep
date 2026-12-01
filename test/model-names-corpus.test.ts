/**
 * G6-05 corpus shapes that failed generate (campaign 2, PR 6). Each spec below is the smallest shape of a pinned
 * corpus spec that crashed a pack or wrote a kit that does not compile:
 *
 *   Version     polar, jira, lex-models: a schema named Version took the Go name the client's SDK version owns
 *
 * The planner owns every name (decision 0.3): the name fixes are in src/client, and each pack declares the names
 * as given.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { planClient } from "../src/client/plan.js";
import { emitContextOf, packOf } from "../src/emit/registry.js";
import { indexGraph } from "../src/graph/index.js";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { inputsOf } from "../src/kit/inputs.js";

const ROOT = join(import.meta.dirname, "..");

const VERSION = `openapi: 3.1.0
info: { title: Versioned, version: "1" }
components:
  schemas:
    Version: { type: object, properties: { name: { type: string } } }
paths:
  /versions:
    get:
      operationId: listVersions
      responses: { "200": { description: OK, content: { application/json: { schema: { type: array, items: { $ref: "#/components/schemas/Version" } } } } } }
`;

function load(name: string, text: string) {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-corpus-names-"));
  const spec = join(dir, name);
  writeFileSync(spec, text);
  const read = readFileSync(spec, "utf8");
  const inputs = inputsOf({}, { cwd: ROOT, project: null, specOverride: spec, specText: read });
  const graph = graphOfView(legacyApi(spec, { text: read }));
  const model = planClient(graph, inputs.client, inputs.lock);
  const emit = (target: "ts" | "python" | "go") => packOf(target)!.emit(emitContextOf(model, graph, indexGraph(graph), inputs, target));
  return { model, emit };
}

describe("corpus shapes every pack can declare", () => {
  test("a schema named Version keeps clear of the Go client's Version constant (polar, jira, lex-models)", () => {
    const { model, emit } = load("version.yaml", VERSION);
    const version = [...model.types.values()].find((symbol) => symbol.names.ts?.name === "Version")!;
    expect(version.names.go?.name).not.toBe("Version");
    expect(version.names.go?.name).not.toBe("NewClient");
    for (const target of ["ts", "python", "go"] as const) expect(() => emit(target), target).not.toThrow();
  });
});
