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
import { generateKit, StrictError, writeKit, type WriteKitHooks } from "../kit/generate.js";
import { exitAfterOutput } from "./exit.js";
import { InvalidModelName } from "../emit/pack.js";
import { CodegenCollision } from "../codegen/scope.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { commandGeneration, generateOutOf, projectOf, sources, specFrom, topErrorCodes, warnIfStub } from "./shared.js";

/**
 * `lockstep generate`, once its checker processes run (src/commands/generate.ts): resolveInputs, the graph,
 * generateKit, writeKit (design-pr3 3.15), then the kit gates (design-pr6 4.10). A format 1 lock is migrated to
 * format 2 on the way in, and its notes print once, before anything is written.
 */
export async function generate({ argv, runtime }: CommandContext, targets: readonly SdkTarget[], tsChecks: TsChecks | string | undefined): Promise<void> {
  const out = generateOutOf(argv, projectOf(argv));
  let gates: KitGateRun | undefined;
  let identity: KitIdentity | undefined;
  try {
    // The Go gate and the TypeScript checks start while the rest of the kit renders (startKitGates).
    identity = generateAndWrite(argv, (planned) => {
      gates = startKitGates(out, planned, { level: gateLevel(argv), spawn: runtime.spawn, targets, ...(tsChecks ? { tsChecks } : {}) });
      return gates.hooks;
    });
  } finally {
    if (!identity) {
      if (gates) gates.close();
      else if (tsChecks && typeof tsChecks !== "string") tsChecks.close();
    }
  }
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

/** Generate and write the kit, print what generation reports, and return its identity; undefined when --strict refused it. */
function generateAndWrite(argv: string[], gatesFor: (identity: KitIdentity) => WriteKitHooks): KitIdentity | undefined {
  const project = projectOf(argv);
  const file = specFrom(argv, project);
  const out = generateOutOf(argv, project);
  const specText = sources.read(file);
  const previousPath = arg("--previous", argv);
  const { inputs, view, loaded } = commandGeneration(argv, project, out, file, specText, {
    pythonLie: argv.includes("--python-lie"),
    strict: argv.includes("--strict"),
    ...(previousPath ? { previousSpec: previousPath } : {}),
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
    return undefined;
  }
  const { written, skipped, removed, leftover } = writeKit(kit, out, gatesFor(kit.model.identity));
  process.stdout.write(`wrote ${written.length + skipped.length} files to ${out}${skipped.length ? ` (${skipped.length} unchanged)` : ""}\n`);
  if (removed.length) process.stdout.write(`removed ${removed.length} files an earlier Lockstep release wrote and this one does not: ${removed.join(", ")}\n`);
  if (leftover.length) process.stderr.write(`kept ${leftover.length} files an earlier Lockstep release wrote, because they changed since or no record names them: ${leftover.join(", ")}. No release writes them now; delete them so they do not ship.\n`);
  for (const line of ledgerCounts(kit.ledger)) process.stdout.write(`ledger ${line}\n`);
  for (const line of fidelityLines(view)) process.stdout.write(`${line}\n`);
  for (const notice of [...kit.notices, ...sdkNotices(kit.model, inputs.client.idempotency?.header)]) process.stderr.write(`${notice}\n`);
  return kit.model.identity;
}
