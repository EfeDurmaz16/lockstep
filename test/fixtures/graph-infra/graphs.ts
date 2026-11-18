// Shared by the graph-infra tests (graph-from-legacy, graph-index, graph-hash, graph-serialize, spec-view):
// graphs built with graphFromLegacyIr from the frozen v1 parser, as stage G4 builds them before lowerApi lands.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { graphFromLegacyIr, type LegacyMeta } from "../../../src/graph/from-legacy.js";
import type { ApiGraph } from "../../../src/graph/types.js";
import { parseGraphql, type GraphqlOptions } from "../../../src/graphql.js";
import type { ApiIR } from "../../../src/ir.js";
import { loadApi } from "../../../src/source/load.js";
import { parseV1 } from "../../support/parse-v1/index.js";

/** Every top-level fixture spec and every example's openapi file: the rule test/ts-typecheck.test.ts uses. */
export function fixtureSpecs(): Array<{ id: string; path: string }> {
  const out: Array<{ id: string; path: string }> = [];
  const fixtures = resolve("test/fixtures");
  for (const name of readdirSync(fixtures).sort()) {
    const path = join(fixtures, name);
    if (statSync(path).isDirectory()) continue;
    if (/\.(ya?ml|json)$/.test(name)) out.push({ id: name.replace(/\.(openapi\.)?(ya?ml|json)$/, ""), path });
  }
  for (const name of readdirSync(resolve("examples")).sort()) {
    for (const file of ["openapi.yaml", "openapi.yml", "openapi.json"]) {
      const path = resolve("examples", name, file);
      if (existsSync(path)) out.push({ id: name, path });
    }
  }
  return out;
}

/** The meta a caller hands graphFromLegacyIr: the loaded document's identity. */
export function metaOf(path: string, text: string): LegacyMeta {
  const doc = loadApi(path, { text });
  return { dialect: doc.dialect, digest: doc.digest, inputBytes: doc.inputBytes, files: doc.files };
}

export function legacyGraph(path: string, text = readFileSync(path, "utf8")): { ir: ApiIR; graph: ApiGraph } {
  const ir = parseV1(path, text);
  return { ir, graph: graphFromLegacyIr(ir, metaOf(path, text)) };
}

export function graphqlGraph(path: string, text = readFileSync(path, "utf8"), options?: GraphqlOptions): { ir: ApiIR; graph: ApiGraph } {
  const ir = parseGraphql(path, text, options);
  return { ir, graph: graphFromLegacyIr(ir, metaOf(path, text)) };
}

export const LINEAR = resolve("examples/linear/schema.graphql");
