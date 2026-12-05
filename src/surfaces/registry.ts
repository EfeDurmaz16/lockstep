/**
 * The agent surfaces of a kit (design-pr7 4.10): which renderer writes the CLI, the MCP server and the docs. Each
 * surface has a legacy renderer (the emitter groups of src/legacy-emit/kit.ts, today's bytes) and a contract
 * renderer (src/surfaces/<surface>/render.ts: the model and the kit table printed as files). The switch files
 * (<surface>/enabled.ts) say which one a kit gets; a generation may override them (GenerationInputs.options.
 * renderers, the hidden `generate --renderer` flag) until stage x1-switch-cut removes the legacy ones.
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
import { RENDERER as CLI_RENDERER } from "./cli/enabled.js";
import { RENDERER as DOCS_RENDERER } from "./docs/enabled.js";
import { RENDERER as MCP_RENDERER } from "./mcp/enabled.js";
import { contractRenderer as cliContract } from "./cli/render.js";
import { contractRenderer as docsContract } from "./docs/render.js";
import { contractRenderer as mcpContract } from "./mcp/render.js";

export type SurfaceId = "cli" | "mcp" | "docs";
export const SURFACE_IDS: readonly SurfaceId[] = Object.freeze(["cli", "mcp", "docs"] as const);
export type RendererKind = "legacy" | "contract";
export type RendererChoice = Readonly<Record<SurfaceId, RendererKind>>;
export type RendererOverrides = Partial<Record<SurfaceId, RendererKind>>;

export interface SurfaceContext {
  readonly model: ClientModel;
  readonly table: KitTable;
  readonly catalog: ExampleCatalog;
  readonly inputs: GenerationInputs;
  /** Which renderer writes each surface in this generation (selectRenderers of the inputs' overrides). */
  readonly renderers: RendererChoice;
  /** The generation's examples: programs, the text the docs include, the current recordings (src/examples/render.ts). */
  readonly examples: ExampleSet;
  /** The spec's info.description, which the README quotes under Overview. */
  readonly description?: string;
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

/** The contract renderer of each surface. Which renderer a kit gets is `selectRenderers`. */
export const SURFACES: Readonly<Record<SurfaceId, () => SurfaceRenderer>> = Object.freeze({
  cli: cliContract,
  mcp: mcpContract,
  docs: docsContract,
});

/** The switch files, read once. */
export const ENABLED: RendererChoice = Object.freeze({ cli: CLI_RENDERER, mcp: MCP_RENDERER, docs: DOCS_RENDERER });

/** The renderer of each surface for one generation: the switch files, with the generation's overrides on top. */
export function selectRenderers(overrides: RendererOverrides = {}): RendererChoice {
  return Object.freeze({
    cli: overrides.cli ?? ENABLED.cli,
    mcp: overrides.mcp ?? ENABLED.mcp,
    docs: overrides.docs ?? ENABLED.docs,
  });
}

/** True when the shared agent files (agent/runtime/**, agent/table/**) are part of the kit. */
export function needsAgentFiles(choice: RendererChoice): boolean {
  return choice.cli === "contract" || choice.mcp === "contract";
}

/**
 * One `--renderer <surface>=<legacy|contract>` value. Returns the override, or a sentence that says what is
 * wrong with the value.
 */
export function parseRendererOverride(value: string): { surface: SurfaceId; kind: RendererKind } | { error: string } {
  const match = /^([a-z]+)=([a-z]+)$/.exec(value.trim());
  const surface = match?.[1];
  const kind = match?.[2];
  if (!match || !SURFACE_IDS.includes(surface as SurfaceId) || (kind !== "legacy" && kind !== "contract")) {
    return { error: `--renderer takes <surface>=<legacy|contract> with surface one of ${SURFACE_IDS.join(", ")}, got ${JSON.stringify(value)}` };
  }
  return { surface: surface as SurfaceId, kind };
}
