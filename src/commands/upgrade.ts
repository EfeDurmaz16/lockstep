import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { generateSurfaces } from "../generate.js";
import { LOCKFILE_NAME, parseLockfile } from "../lockfile.js";
import { applyUpgrade, formatUpgrade } from "../upgrade.js";
import { writeGenerated } from "../write.js";
import { argsAll } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { generateOutOf, graphqlProjectName, mcpModeOf, mcpServerOf, parseApiSource, projectOf, sources, specFrom } from "./shared.js";

export async function run({ argv }: CommandContext): Promise<void> {
  const project = projectOf(argv);
  const file = specFrom(argv, project);
  const out = generateOutOf(argv, project);
  const specText = sources.read(file);
  const ir = parseApiSource(file, specText, {
    overlay: project?.overlay,
    webhookSignature: project?.webhookSignature,
    graphqlName: graphqlProjectName(argv, project),
  });
  const lockPath = join(out, LOCKFILE_NAME);
  if (!existsSync(lockPath)) {
    process.stderr.write("Need lockstep.lock. Run lockstep generate first.\n");
    process.exit(2);
  }
  const lockfile = parseLockfile(JSON.parse(readFileSync(lockPath, "utf8")));
  const accept = argv.includes("--accept-all") ? "all" : argsAll("--accept", argv);
  const result = applyUpgrade(ir, lockfile, project?.naming, accept);
  process.stdout.write(formatUpgrade(result));
  if (!result.accepted.length) return;
  const files = generateSurfaces(ir, {
    sanitizeIds: !argv.includes("--no-sanitize"),
    pythonFloor: project?.pythonFloor,
    specText,
    naming: project?.naming,
    style: project?.style,
    lockfile: result.lock,
    mcpMode: mcpModeOf(argv, project),
    mcpServer: mcpServerOf(project),
  });
  writeGenerated(out, files.files);
  process.stdout.write(`wrote ${Object.keys(files.files).length} files to ${out}\n`);
}
