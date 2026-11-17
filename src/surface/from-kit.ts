// Assembles the input of buildSurfaceManifest from a generated kit with today's generator
// functions. Kept apart from src/surface/manifest.ts so the kernel file imports generator
// modules for types only.
import { readCliSpec } from "../cli-kit/emit.js";
import { isPageable, nsPagerName, surfacePlanFromFiles, type McpMode } from "../generate.js";
import { goPlanFor } from "../go/harness.js";
import { operationsOf, type ApiIR } from "../ir.js";
import { buildSurfaceManifest, envFromKitFiles, mcpToolsFromFiles, surfaceOperationKeys, type SurfaceManifestV2 } from "./manifest.js";

/** The v2 manifest of a kit generated from `api` (the files generateSurfaces returned, or read back from disk). */
export function surfaceManifestFromKit(api: ApiIR, files: Record<string, string>, mcpMode: McpMode): SurfaceManifestV2 {
  const plan = surfacePlanFromFiles(api, files);
  const go = files["go/go.mod"] ? goPlanFor(api, files, plan) : undefined;
  const cli = files["cli.ts"] ? readCliSpec(files["cli.ts"]) : undefined;
  const ops = operationsOf(api);
  const keys = surfaceOperationKeys(plan.operations);
  const pageable = ops.map((op) => isPageable(op, api.schemas));
  const perNamespace = new Map<string, number>();
  plan.operations.forEach((row, index) => {
    if (pageable[index]) perNamespace.set(row.semantic.py.resource, (perNamespace.get(row.semantic.py.resource) ?? 0) + 1);
  });
  const pagers = plan.operations.flatMap((row, index) =>
    pageable[index]
      ? [{ operationKey: keys[index]!, python: nsPagerName("py", row.semantic.py.method, perNamespace.get(row.semantic.py.resource) === 1) }]
      : [],
  );
  return buildSurfaceManifest({
    api,
    plan,
    files,
    ...(go ? { go } : {}),
    ...(cli ? { cli } : {}),
    mcp: { mode: mcpMode, tools: mcpToolsFromFiles(files) },
    env: envFromKitFiles(files, cli),
    pagers,
  });
}
