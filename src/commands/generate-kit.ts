import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fidelityLines } from "../fidelity.js";
import { graphOfView } from "../graph/legacy.js";
import { ledgerCounts } from "../client/ledger.js";
import type { KitIdentity } from "../client/model.js";
import type { SdkTarget } from "../emit/contract.js";
import { formatGates, gateLevel, gatesFailed, startKitGates, tscErrors, type GateOutcome, type KitGateRun } from "../emit/gates.js";
import { sdkNotices } from "../emit/registry.js";
import type { TsChecks } from "../emit/ts-check.js";
import { applyKit, applyLines, conflictLines, customSummary } from "../kit/apply.js";
import { generateKit, retiredKitFilesIn, StrictError, type WriteKitHooks } from "../kit/generate.js";
import { isStatePath } from "../kit/ownership.js";
import { exitAfterOutput } from "./exit.js";
import { InvalidModelName } from "../emit/pack.js";
import { CodegenCollision } from "../codegen/scope.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { commandGeneration, generateOutOf, projectOf, sources, specFrom, topErrorCodes, warnIfStub } from "./shared.js";

/**
 * `lockstep generate`, once its checker processes run (src/commands/generate.ts): resolveInputs, the graph,
 * generateKit, applyKit (design-pr3 3.15, design-pr8 3.10), then the kit gates (design-pr6 4.10). A format 1 lock
 * is migrated to format 2 on the way in, and its notes print once, before anything is written. Hand edits to
 * generated files are kept and sealed; a conflict is listed and exits 1 after writing, with no gate run.
 * `--pristine` drops every sealed edit; `--dry-run` prints what would change, writes nothing and runs no gate.
 */
export async function generate({ argv, runtime }: CommandContext, targets: readonly SdkTarget[], tsChecks: TsChecks | string | undefined): Promise<void> {
  const out = generateOutOf(argv, projectOf(argv));
  let gates: KitGateRun | undefined;
  let identity: KitIdentity | undefined;
  let outcome: Outcome | undefined;
  const dryRun = argv.includes("--dry-run");
  try {
    // The Go gate and the TypeScript checks start while the rest of the kit renders (startKitGates).
    ({ outcome, identity } = await generateAndWrite(argv, runtime, dryRun ? undefined : (planned) => {
      gates = startKitGates(out, planned, { level: gateLevel(argv), spawn: runtime.spawn, targets, ...(tsChecks ? { tsChecks } : {}) });
      return gates.hooks;
    }));
  } finally {
    if (outcome !== "ok" || dryRun) {
      if (gates) gates.close();
      else if (tsChecks && typeof tsChecks !== "string") tsChecks.close();
    }
  }
  if (outcome !== "ok") return exitAfterOutput(1);
  if (dryRun) return;
  if (!identity || !gates) return exitAfterOutput(1);
  // The gates finish after generation returned: the spec view and the kit are garbage by then.
  const outcomes = await gates.finish();
  reportGates(out, outcomes);
  warnIfStub(argv);
}

/** One line per language; a failing gate sets exit 1, and a TypeScript failure is written to COMPILE.md. */
function reportGates(out: string, outcomes: readonly GateOutcome[]): void {
  // A regenerate into a reused directory must not leave a stale failure report.
  const report = join(out, "COMPILE.md");
  const errors = tscErrors(outcomes);
  if (errors.length === 0 && existsSync(report)) rmSync(report);
  if (errors.length > 0) {
    const top = topErrorCodes(errors);
    writeFileSync(report, [
      "# Compile report",
      "",
      `The generated TypeScript does not strict-compile: ${errors.length} errors.`,
      `Top codes: ${top.join(", ")}.`,
      "",
      ...errors.slice(0, 20).map((error) => `${error.file}:${error.line} ${error.message}`),
      errors.length > 20 ? `... and ${errors.length - 20} more` : "",
    ].join("\n") + "\n");
  }
  const text = formatGates(outcomes);
  if (!text) return;
  if (gatesFailed(outcomes)) {
    process.stderr.write(`${text}\n${errors.length > 0 ? `See ${report}.\n` : ""}`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`${text}\n`);
  }
}

type Outcome = "ok" | "refused" | "conflict";

/**
 * Generate and apply the kit, print what generation reports, and return its identity. "refused" when --strict or
 * a pack refused it (nothing written), "conflict" when a merge left a conflict. `gatesFor` is left out on a dry run.
 */
async function generateAndWrite(argv: string[], runtime: CommandContext["runtime"], gatesFor: ((identity: KitIdentity) => WriteKitHooks) | undefined): Promise<{ outcome: Outcome; identity?: KitIdentity }> {
  const project = projectOf(argv);
  const file = specFrom(argv, project);
  const out = generateOutOf(argv, project);
  const specText = sources.read(file);
  // --previous is retired (design-pr8 4.3): a release is recorded by `lockstep bump --write`, and generate renders
  // CHANGELOG.md and MIGRATION.md from it. The flag is still accepted so old scripts run; it changes nothing.
  if (arg("--previous", argv)) process.stderr.write("generate --previous is retired and was not read: use lockstep bump --write to record the release (it writes .lockstep/release.json), then lockstep generate.\n");
  const { inputs, view, loaded } = commandGeneration(argv, project, out, file, specText, {
    pythonLie: argv.includes("--python-lie"),
    strict: argv.includes("--strict"),
  });
  for (const note of inputs.lockNotes) process.stderr.write(`${note}\n`);
  let kit;
  try {
    // The capability ledger (design-pr3 4.15): --strict refuses a kit in which a target omits something the spec
    // declares, and writes nothing.
    kit = generateKit(graphOfView(view), inputs, loaded);
  } catch (error) {
    // A pack that refuses the model (a name it cannot declare, two names that collide) is a diagnosed refusal,
    // exit 1 with the reason, not an internal error.
    if (!(error instanceof StrictError) && !(error instanceof InvalidModelName) && !(error instanceof CodegenCollision)) throw error;
    process.stderr.write(`${error.message}\n`);
    if (!(error instanceof StrictError)) process.stderr.write("lockstep wrote nothing: the model names something a generated SDK cannot declare. This is a Lockstep naming bug; please report it with the spec.\n");
    return { outcome: "refused" };
  }
  const dryRun = gatesFor === undefined;
  const result = await applyKit(kit, out, runtime, {
    pristine: argv.includes("--pristine"),
    dryRun,
    ...(inputs.project ? { project: inputs.project } : {}),
    ...(gatesFor ? { hooks: gatesFor(kit.model.identity) } : {}),
  });
  if (dryRun) {
    process.stdout.write(`dry run: would write ${result.written.length} files and remove ${result.removed.length} in ${out}\n`);
    for (const path of result.written) process.stdout.write(`  write  ${path}\n`);
    for (const path of result.removed) process.stdout.write(`  remove ${path}\n`);
    const summary = customSummary(result);
    if (summary) process.stdout.write(`${summary}\n`);
    for (const line of conflictLines(result)) process.stdout.write(`${line}\n`);
  } else {
    const [wrote, ...rest] = applyLines(result, out);
    process.stdout.write(`${wrote}\n`);
    if (argv.includes("--pristine") && result.removed.some(isStatePath)) rest.splice(rest[0]?.startsWith("removed ") ? 1 : 0, 0, "--pristine: dropped every sealed edit and custom delete");
    for (const line of rest) process.stdout.write(`${line}\n`);
    // A file an earlier release wrote and no release writes now (the CLI and MCP modules PR 7 replaced) that applyKit
    // kept, because it changed since or no record names it: it would still ship, so say so (verify fails on it too).
    const writtenNow = new Set(result.outcomes.filter((row) => row.result !== "removed" && row.result !== "kept-orphan").map((row) => row.path));
    const leftover = retiredKitFilesIn(out).filter((path) => !writtenNow.has(path));
    if (leftover.length) process.stderr.write(`kept ${leftover.length} files an earlier Lockstep release wrote, because they changed since or no record names them: ${leftover.join(", ")}. No release writes them now; delete them so they do not ship.\n`);
  }
  for (const line of ledgerCounts(kit.ledger)) process.stdout.write(`ledger ${line}\n`);
  for (const line of fidelityLines(view)) process.stdout.write(`${line}\n`);
  for (const notice of [...kit.notices, ...sdkNotices(kit.model, inputs.client.idempotency?.header)]) process.stderr.write(`${notice}\n`);
  return { outcome: result.conflicts.length ? "conflict" : "ok", identity: kit.model.identity };
}
