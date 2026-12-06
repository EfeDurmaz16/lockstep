/**
 * The agent surfaces of a kit (design-pr7 4.10): the renderer that writes the CLI, the MCP server and the docs. Each
 * renderer (src/surfaces/<surface>/render.ts) prints the model and the kit table as files. The legacy emitters they
 * replaced, and the switch files and `generate --renderer` flag that chose between the two, were removed in stage
 * x1-switch-cut (DECISIONS.md).
 *
 * A renderer under src/surfaces reads the model's types, the kit table's row types, the example types and its own
 * folder; never src/graph, src/source, src/ir.ts or src/legacy-emit (design-pr7 decision 2).
 */
import type { EmittedSymbols } from "../client/bind.js";
import type { SurfaceContractSections } from "../client/manifest.js";
import type { ClientModel } from "../client/model.js";
import type { ExampleSet } from "../examples/render.js";
import type { ExampleCatalog } from "../examples/types.js";
import type { KitFile } from "../kit/generate.js";
import type { GenerationInputs } from "../kit/inputs.js";
import type { KitTable } from "../kit-runtime/core/row.js";
import { contractRenderer as cliContract } from "./cli/render.js";
import { contractRenderer as docsContract } from "./docs/render.js";
import { contractRenderer as mcpContract } from "./mcp/render.js";

export type SurfaceId = "cli" | "mcp" | "docs";
export const SURFACE_IDS: readonly SurfaceId[] = Object.freeze(["cli", "mcp", "docs"] as const);

export interface SurfaceContext {
  readonly model: ClientModel;
  readonly table: KitTable;
  readonly catalog: ExampleCatalog;
  readonly inputs: GenerationInputs;
  /** The generation's examples: programs, the text the docs include, the current recordings (src/examples/render.ts). */
  readonly examples: ExampleSet;
  /** The spec's info.description, which the README quotes under Overview. */
  readonly description?: string;
  /** A MIGRATION.md is written beside the docs (src/kit-changelog.ts, a breaking `--previous`): the README and llms.txt link it. */
  readonly migration?: boolean;
  /** What the spec declares that the kit does not carry in full; the README lists it. */
  readonly notCovered?: NotCovered;
  /** The kit's copy of its spec (openapi.yaml or schema.graphql), when it holds one: AGENTS.md and MAINTAINING.md name it. */
  readonly specCopy?: string;
}

/** The README's "Not in this kit" section, as lines a reader can act on. */
export interface NotCovered {
  /** Operations no surface carries: method, path and the reason. */
  readonly omitted: readonly string[];
  /** Operations only the SDKs send (a raw request body), as method and path. */
  readonly sdkOnly: readonly string[];
  /** The constructs kept with less fidelity than the spec states (src/fidelity.ts fidelityReadme). */
  readonly reduced: readonly string[];
}
export interface SurfaceRenderer {
  files(ctx: SurfaceContext): Iterable<KitFile>;
  /** What the renderer wrote, for bind (src/client/bind.ts). */
  emitted(ctx: SurfaceContext): EmittedSymbols;
  /** Its section of surface-contract.json (design-pr7 4.8): the CLI's and the MCP server's. */
  contract?(ctx: SurfaceContext): SurfaceContractSections;
  /** Lines `generate` prints about what it rendered (the MCP server's mode and token count). */
  notices?(ctx: SurfaceContext): readonly string[];
}

/** The renderer of each surface. */
export const SURFACES: Readonly<Record<SurfaceId, () => SurfaceRenderer>> = Object.freeze({
  cli: cliContract,
  mcp: mcpContract,
  docs: docsContract,
});
