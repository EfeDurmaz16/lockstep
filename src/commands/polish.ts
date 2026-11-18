import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { generateSurfaces } from "../generate.js";
import { LOCKFILE_NAME, parseLockfile } from "../lockfile.js";
import { collectVendorPhrases, formatPolishReview, polishApi } from "../polish.js";
import { packageRoot } from "../project.js";
import { writeGenerated } from "../write.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { generateOutOf, graphqlProjectName, mcpModeOf, mcpServerOf, parseApiSource, projectOf, sources, specFrom } from "./shared.js";
import { exitAfterOutput } from "./exit.js";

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
  const lockfile = existsSync(lockPath) ? parseLockfile(JSON.parse(readFileSync(lockPath, "utf8"))) : undefined;
  const proposalsPath = arg("--proposals", argv);
  const raw = proposalsPath ? JSON.parse(readFileSync(resolve(proposalsPath), "utf8")) : undefined;
  const proposals = Array.isArray(raw) ? raw : raw && typeof raw === "object" && Array.isArray((raw as { proposals?: unknown[] }).proposals)
    ? (raw as { proposals: unknown[] }).proposals
    : undefined;
  const vendorPhrases = collectVendorPhrases(
    ["stripe", "openai", "@polar-sh/sdk", "cloudflare", "@anthropic-ai/sdk"].map((name) =>
      join(packageRoot(), "node_modules", name),
    ).filter((dir) => existsSync(dir)),
  );
  const result = polishApi(ir, { lockfile, proposals, vendorPhrases });
  if (result.rejections.some((row) => row.rule === "signature")) {
    process.stderr.write(formatPolishReview(result));
    return exitAfterOutput(1);
  }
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
  process.stdout.write(formatPolishReview(result, argv.includes("--review") ? lockfile : undefined));
  process.stdout.write(`wrote ${Object.keys(files.files).length} files to ${out}\n`);
}
