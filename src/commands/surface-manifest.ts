// lockstep surface-manifest, and the assembly of a manifest from a generated kit with today's
// generator functions (kept out of src/surface/manifest.ts so the kernel file imports them as types only).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readCliSpec } from "../cli-kit/emit.js";
import { generateSurfaces, isPageable, nsPagerName, surfacePlanFromFiles, type McpMode } from "../generate.js";
import { goPlanFor } from "../go/harness.js";
import { operationsOf, type ApiIR } from "../ir.js";
import { LOCKFILE_NAME, parseLockfile } from "../lockfile.js";
import { buildSurfaceManifest, envFromKitFiles, mcpToolsFromFiles, surfaceOperationKeys, type SurfaceManifestV2 } from "../surface/manifest.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { graphqlProjectName, mcpModeOf, mcpServerOf, parseApiSource, projectOf, sources, specFrom, userOut } from "./shared.js";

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

/**
 * `lockstep surface-manifest [spec] [--out file]`: generate in memory with the project's settings and print the
 * surface manifest v2 (every operation's binding on ts, python, go, cli and mcp), or write it to --out.
 */
export async function run({ argv }: CommandContext): Promise<void> {
  const project = projectOf(argv);
  const file = specFrom(argv, project);
  const specText = sources.read(file);
  const ir = parseApiSource(file, specText, {
    overlay: project?.overlay,
    webhookSignature: project?.webhookSignature,
    graphqlName: graphqlProjectName(argv, project),
  });
  const mcpMode = mcpModeOf(argv, project);
  // The project's kit keeps its pinned names in lockstep.lock; read them the way generate does.
  const lockPath = project?.generateOut ? join(project.generateOut, LOCKFILE_NAME) : undefined;
  const lockfile = lockPath && existsSync(lockPath) ? parseLockfile(JSON.parse(readFileSync(lockPath, "utf8"))) : undefined;
  const { files } = generateSurfaces(ir, {
    publish: project?.publish,
    sanitizeIds: !argv.includes("--no-sanitize"),
    pythonFloor: project?.pythonFloor,
    specText,
    naming: project?.naming,
    style: project?.style,
    lockfile,
    mcpMode,
    tokenEnv: project?.tokenEnv,
    mcpServer: mcpServerOf(project),
  });
  const text = `${JSON.stringify(surfaceManifestFromKit(ir, files, mcpMode), null, 2)}\n`;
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
