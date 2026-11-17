import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { generateSurfaces } from "../generate.js";
import { LOCKFILE_NAME, parseLockfile } from "../lockfile.js";
import { surfaceManifestFromKit } from "../surface/from-kit.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { graphqlProjectName, mcpModeOf, mcpServerOf, parseApiSource, projectOf, sources, specFrom, userOut } from "./shared.js";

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
