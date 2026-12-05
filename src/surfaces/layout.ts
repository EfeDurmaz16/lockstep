/**
 * Every kit path PR 7 writes, in one table (design-pr7 6 and seam S6-6). A renderer names a path through this
 * file and nowhere else, so a different SDK layout changes this file only.
 *
 * The launchers keep today's paths, bin/<bins.cli>.mjs and bin/<bins.mcp>.mjs: the surface manifest, PR 5's kit
 * subjects and the bench start those.
 */
import type { KitIdentity } from "../client/model.js";
import { CATALOG_FILE, EXAMPLES_DIR } from "../examples/catalog.js";
import { OVERLAY_FILE } from "../examples/overlay.js";
import { RECORDINGS_FILE } from "../examples/recordings.js";
import type { SurfaceId } from "./registry.js";

export const LAYOUT = Object.freeze({
  /** The shared agent files, written once when the CLI or the MCP server is a contract renderer. */
  agent: Object.freeze({
    dir: "agent",
    /** The kit runtime: TypeScript source and compiled ESM, byte for byte from dist/kit-runtime-bundle.json. */
    runtime: "agent/runtime",
    /** { version, digest } of the bundle the runtime files came from. */
    runtimeStamp: "agent/runtime/RUNTIME.json",
    /** index.json, one file per root group, shared.json (src/kit-table/write.ts). */
    table: "agent/table",
    /** SdkBridge on the kit's own client. */
    bridge: "agent/bridge.ts",
  }),
  cli: Object.freeze({
    entry: "agent/cli.ts",
    doc: "CLI.md",
    /** The CLI section of the surface contract. */
    surface: "cli-surface.json",
    /** The legacy CLI module. */
    legacyModule: "cli.ts",
  }),
  mcp: Object.freeze({
    entry: "agent/mcp-server.ts",
    doc: "MCP.md",
    dir: "mcp",
    snapshot: "mcp/tools.snapshot.json",
    serverJson: "mcp/server.json",
    /** The official MCP server package and what it imports, vendored beside the kit runtime that loads it (D2). */
    vendor: "agent/runtime/node_modules",
    /** The legacy MCP server and code-mode modules. */
    legacyServer: "mcp-server.ts",
    legacyCodeMode: "mcp.ts",
  }),
  docs: Object.freeze({
    readme: "README.md",
    agents: "AGENTS.md",
    reference: "reference",
    skills: "skills",
    llms: "llms.txt",
    llmsFull: "llms-full.txt",
    api: "api.md",
    changelog: "CHANGELOG.md",
    migration: "MIGRATION.md",
    /**
     * Written by the legacy docs group today and not documents for a reader of the API: the maintainer's note and
     * the package smoke and type tests the kit's package.json and pyproject run. Their writers are kept beside the
     * contract docs renderer, as CHANGELOG.md's and MIGRATION.md's are.
     */
    maintaining: "MAINTAINING.md",
    kitTests: Object.freeze(["tests/smoke.mjs", "tests/smoke.py", "tests/typecheck.py"] as const),
    examples: EXAMPLES_DIR,
    catalog: CATALOG_FILE,
    recordings: RECORDINGS_FILE,
    overlay: OVERLAY_FILE,
  }),
  /** Output-contract evidence a generation reads when present (design-pr7 4.7). */
  contracts: ".lockstep/contracts.json",
});

/** The CLI launcher. */
export function cliBinPath(identity: Pick<KitIdentity, "bins">): string {
  return `bin/${identity.bins.cli}.mjs`;
}

/** The MCP server launcher. */
export function mcpBinPath(identity: Pick<KitIdentity, "bins">): string {
  return `bin/${identity.bins.mcp}.mjs`;
}

/** The package.json `bin` rows of a kit whose CLI and MCP server come from contract renderers. */
export function packageBins(identity: Pick<KitIdentity, "bins">): Record<string, string> {
  return { [identity.bins.cli]: `./${cliBinPath(identity)}`, [identity.bins.mcp]: `./${mcpBinPath(identity)}` };
}

/**
 * The kit paths each surface's group writes. Under the legacy renderers the groups already hold these (the
 * legacy CLI launcher still comes from the packages group, which compiles the SDK it bundles); a contract
 * renderer writes only inside its own surface's paths. `examples/**` and `openapi.overlay.yaml` join the docs
 * group with stage d1; `agent/cli.ts` and `cli-surface.json` the CLI group with c1; `agent/mcp-server.ts` and
 * `mcp/**` the MCP group with m1.
 */
export function surfacePaths(surface: SurfaceId, identity: Pick<KitIdentity, "bins">): { exact: readonly string[]; under: readonly string[]; prefixes: readonly string[] } {
  switch (surface) {
    case "cli":
      return { exact: [LAYOUT.cli.legacyModule, cliBinPath(identity), LAYOUT.cli.doc, LAYOUT.cli.entry, LAYOUT.cli.surface], under: [], prefixes: [] };
    case "mcp":
      return { exact: [LAYOUT.mcp.legacyCodeMode, LAYOUT.mcp.legacyServer, mcpBinPath(identity), LAYOUT.mcp.doc, LAYOUT.mcp.entry], under: [LAYOUT.mcp.dir, LAYOUT.mcp.vendor], prefixes: [] };
    case "docs":
      return {
        exact: [LAYOUT.docs.readme, LAYOUT.docs.agents, LAYOUT.docs.llms, LAYOUT.docs.llmsFull, LAYOUT.docs.api, LAYOUT.docs.changelog, LAYOUT.docs.migration, LAYOUT.docs.overlay, LAYOUT.docs.maintaining, ...LAYOUT.docs.kitTests],
        under: [LAYOUT.docs.reference, LAYOUT.docs.skills, LAYOUT.docs.examples],
        prefixes: ["quickstart"],
      };
  }
}

/** True when `path` is one a surface's group may write. */
export function ownedBySurface(surface: SurfaceId, identity: Pick<KitIdentity, "bins">, path: string): boolean {
  const paths = surfacePaths(surface, identity);
  return paths.exact.includes(path)
    || paths.under.some((dir) => path.startsWith(`${dir}/`))
    || paths.prefixes.some((prefix) => path.startsWith(prefix) && !path.includes("/"));
}
