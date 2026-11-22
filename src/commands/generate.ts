import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readLockstepActionPin } from "../ci-workflow.js";
import { fidelityLines } from "../fidelity.js";
import { generateSurfaces } from "../generate.js";
import { carriedChangelog } from "../github/bump.js";
import { reportGoGate } from "../go/gate.js";
import { LOCKFILE_NAME, parseLockfile } from "../lockfile.js";
import { writeGenerated } from "../write.js";
import { ledgerCounts, ledgerRowLine, strictFailures } from "../client/ledger.js";
import { productPlannerSettings } from "../client/plan.js";
import { exitAfterOutput } from "./exit.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { generateOutOf, graphqlProjectName, mcpModeOf, mcpServerOf, parseApiSource, projectOf, reportKitCompile, sources, specFrom, warnIfStub } from "./shared.js";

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
  // The kit's changelog is history: keep it, and add an entry when the previous spec is named.
  const changelogPath = join(out, "CHANGELOG.md");
  const changelogHistory = existsSync(changelogPath) ? readFileSync(changelogPath, "utf8") : undefined;
  const previousPath = arg("--previous", argv);
  if (previousPath && !existsSync(resolve(previousPath))) {
    throw new Error(`${previousPath} not found. --previous takes the earlier OpenAPI or GraphQL file, for the changelog entry and migration guide.`);
  }
  const previousText = previousPath ? readFileSync(resolve(previousPath), "utf8") : undefined;
  const previous = previousPath && previousText !== undefined
    ? { api: parseApiSource(resolve(previousPath), previousText, { overlay: project?.overlay, webhookSignature: project?.webhookSignature, graphqlName: graphqlProjectName(argv, project) }), specText: previousText }
    : undefined;
  const files = generateSurfaces(ir, {
    ...(previous ? { previous } : {}),
    ...(changelogHistory ? { changelogHistory } : {}),
    publish: project?.publish,
    pythonLie: argv.includes("--python-lie"),
    sanitizeIds: !argv.includes("--no-sanitize"),
    pythonFloor: project?.pythonFloor,
    specText,
    naming: project?.naming,
    style: project?.style,
    lockfile,
    mcpMode: mcpModeOf(argv, project),
    tokenEnv: project?.tokenEnv,
    mcpServer: mcpServerOf(project),
    lockstepAction: readLockstepActionPin(out),
    changelog: carriedChangelog(out),
    // The product defaults: nested resources with flat aliases, owner hints read (design-pr3 decisions 2 and 4).
    client: productPlannerSettings(project),
  });
  // The capability ledger (design-pr3 4.15): what each target keeps, degrades or omits. --strict refuses a kit
  // in which a target omits something the spec declares, and writes nothing.
  const ledger = files.ledger ?? [];
  const omitted = strictFailures(ledger);
  if (argv.includes("--strict") && omitted.length) {
    process.stderr.write(`generate --strict: ${omitted.length} ledger row${omitted.length === 1 ? "" : "s"} omitted; nothing written\n`);
    for (const row of omitted) process.stderr.write(`  ${ledgerRowLine(row)}\n`);
    return exitAfterOutput(1);
  }
  writeGenerated(out, files.files);
  process.stdout.write(`wrote ${Object.keys(files.files).length} files to ${out}\n`);
  for (const line of ledgerCounts(ledger)) process.stdout.write(`ledger ${line}\n`);
  for (const line of fidelityLines(ir)) process.stdout.write(`${line}\n`);
  for (const notice of files.notices ?? []) process.stderr.write(`${notice}\n`);
  reportKitCompile(out);
  warnIfStub(argv);
  if (!argv.includes("--skip-go-gate")) reportGoGate(out);
}
