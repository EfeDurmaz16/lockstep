// The surface context of one spec with its example set, built the way src/legacy-emit/kit.ts builds it for a
// contract docs renderer (design-pr7 stage d1): the catalog, the packs printing from each SDK target's EmitContext,
// PR 5's contract for the curl lines, the kit table.
import { readFileSync } from "node:fs";
import { buildCatalog } from "../../../src/examples/catalog.js";
import { exampleDeps, exampleSet, packPrograms, type ExampleSet } from "../../../src/examples/render.js";
import type { RecordingFile } from "../../../src/examples/types.js";
import { emitContextOf } from "../../../src/emit/registry.js";
import { graphOfView, legacyApi } from "../../../src/graph/legacy.js";
import { indexGraph } from "../../../src/graph/index.js";
import type { ApiGraph, GraphIndex } from "../../../src/graph/types.js";
import { planClient } from "../../../src/client/plan.js";
import type { ClientModel } from "../../../src/client/model.js";
import { inputsOf, type GenerationInputs } from "../../../src/kit/inputs.js";
import { buildKitTable } from "../../../src/kit-table/build.js";
import type { KitTable } from "../../../src/kit-runtime/core/row.js";
import { selectRenderers, type SurfaceContext } from "../../../src/surfaces/registry.js";
import type { ApiIR } from "../../../src/ir.js";

export interface ExampleFixture {
  readonly view: ApiIR;
  readonly graph: ApiGraph;
  readonly index: GraphIndex;
  readonly inputs: GenerationInputs;
  readonly model: ClientModel;
  readonly table: KitTable;
  readonly examples: ExampleSet;
  /** The surface context the docs renderer reads, with the example set and the spec's description. */
  readonly ctx: SurfaceContext;
}

export function exampleFixture(spec: string, options: { recordings?: RecordingFile; registries?: { npm: boolean; pypi: boolean } } = {}): ExampleFixture {
  const text = readFileSync(spec, "utf8");
  const view = legacyApi(spec, { text });
  const graph = graphOfView(view);
  const base = inputsOf({}, { cwd: process.cwd(), project: null, specOverride: spec, specText: text });
  const inputs: GenerationInputs = {
    ...base,
    ...(options.recordings ? { recordings: options.recordings } : {}),
    ...(options.registries ? { options: { ...base.options, registries: options.registries } } : {}),
  };
  const index = indexGraph(graph);
  const model = planClient(graph, inputs.client, inputs.lock);
  const table = buildKitTable(graph, index, model);
  const catalog = buildCatalog(model);
  const programs = packPrograms(model, catalog);
  for (const target of ["ts", "python", "go"] as const) programs.capture(target, emitContextOf(model, graph, index, inputs, target));
  const examples = exampleSet(model, table, catalog, exampleDeps({ graph, index, inputs }, programs), inputs.recordings);
  const ctx = { model, table, catalog, inputs, renderers: selectRenderers(inputs.options.renderers), examples, ...(graph.api.description !== undefined ? { description: graph.api.description } : {}) };
  return { view, graph, index, inputs, model, table, examples, ctx };
}
