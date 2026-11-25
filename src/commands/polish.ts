import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { graphOfView } from "../graph/legacy.js";
import { generateKit, writeKit } from "../kit/generate.js";
import { collectVendorPhrases, formatPolishReview, polishApi } from "../polish.js";
import { packageRoot } from "../project.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { commandGeneration, generateOutOf, projectOf, sources, specFrom } from "./shared.js";
import { exitAfterOutput } from "./exit.js";

export async function run({ argv }: CommandContext): Promise<void> {
  const project = projectOf(argv);
  const file = specFrom(argv, project);
  const out = generateOutOf(argv, project);
  const specText = sources.read(file);
  const { inputs, view, loaded } = commandGeneration(argv, project, out, file, specText);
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
  const result = polishApi(view, { inputs, ...(proposals ? { proposals } : {}), vendorPhrases });
  if (result.rejections.some((row) => row.rule === "signature")) {
    process.stderr.write(formatPolishReview(result));
    return exitAfterOutput(1);
  }
  // Printed only on the path that writes the migrated lock.
  for (const note of inputs.lockNotes) process.stderr.write(`${note}\n`);
  // The polished lock replaces the kit's; every other input is the one generate resolves.
  const kit = generateKit(graphOfView(view), { ...inputs, lock: result.lock }, loaded);
  const { written, skipped } = writeKit(kit, out);
  process.stdout.write(formatPolishReview(result, argv.includes("--review") ? inputs.lock : undefined));
  process.stdout.write(`wrote ${written.length + skipped.length} files to ${out}${skipped.length ? ` (${skipped.length} unchanged)` : ""}\n`);
}
