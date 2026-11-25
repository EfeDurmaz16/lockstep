// lockstep surface-manifest: the surface manifest v2 of the kit the project generates, from the same inputs and
// the same generation as `lockstep generate` (design-pr3 3.13): the model's names, checked by bind against what
// the emitters wrote, filled by surfaceManifestOf.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { surfaceManifestOf } from "../client/manifest.js";
import { graphOfView } from "../graph/legacy.js";
import type { ApiIR } from "../ir.js";
import { generateKit } from "../kit/generate.js";
import type { McpMode } from "../kit/options.js";
import { legacyNamesOfKit } from "../legacy-emit/adapter.js";
import { parseSurfaceManifest, SURFACE_MANIFEST_V2_FILE, type SurfaceManifestV2 } from "../surface/manifest.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { commandGeneration, projectOf, sources, specFrom, userOut } from "./shared.js";

/**
 * The v2 manifest of a kit generated from `api`: the surface-manifest.v2.json the kit holds, else the model
 * planned for the view with the kit's own lock (an older kit), filled from the model's names. The MCP mode is
 * the one the kit was planned with; the argument is kept for callers that pass it.
 */
export function surfaceManifestFromKit(api: ApiIR, files: Record<string, string>, _mcpMode?: McpMode): SurfaceManifestV2 {
  const text = files[SURFACE_MANIFEST_V2_FILE];
  if (text) return parseSurfaceManifest(text);
  const names = legacyNamesOfKit(api, files);
  return surfaceManifestOf(names.model, names.graph, []);
}

/**
 * `lockstep surface-manifest [spec] [--out file]`: generate in memory with the project's settings and the kit's
 * lock (generate.out), as generate does, and print the surface manifest v2 (every operation's binding on ts,
 * python, go, cli and mcp), or write it to --out.
 */
export async function run({ argv }: CommandContext): Promise<void> {
  const project = projectOf(argv);
  const file = specFrom(argv, project);
  const specText = sources.read(file);
  const { inputs, view, loaded } = commandGeneration(argv, project, project?.generateOut, file, specText);
  const kit = generateKit(graphOfView(view), inputs, loaded);
  let text: string | undefined;
  for (const entry of kit.files()) {
    if (entry.path !== SURFACE_MANIFEST_V2_FILE) continue;
    text = entry.text();
    break;
  }
  if (text === undefined) throw new Error(`generation wrote no ${SURFACE_MANIFEST_V2_FILE}`);
  const out = arg("--out", argv);
  if (!out) {
    process.stdout.write(text);
    return;
  }
  const path = userOut(out);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  process.stdout.write(`wrote ${path}\n`);
}
