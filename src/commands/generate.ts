import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { fidelityLines } from "../fidelity.js";
import { graphOfView } from "../graph/legacy.js";
import { reportGoGate } from "../go/gate.js";
import { ledgerCounts } from "../client/ledger.js";
import { generateKit, StrictError, writeKit } from "../kit/generate.js";
import { exitAfterOutput } from "./exit.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { commandGeneration, generateOutOf, projectOf, reportKitCompile, sources, specFrom, warnIfStub } from "./shared.js";

/**
 * `lockstep generate`: resolveInputs, the graph, generateKit, writeKit (design-pr3 3.15). A format 1 lock is
 * migrated to format 2 on the way in, and its notes print once, before anything is written.
 */
export async function run({ argv }: CommandContext): Promise<void> {
  if (!generateAndWrite(argv)) return exitAfterOutput(1);
  const out = generateOutOf(argv, projectOf(argv));
  // The compile and Go gates run after generation returned and its objects were collected: on a large spec
  // (Stripe) the in-process strict typecheck would otherwise grow the heap on top of the spec view and the kit.
  collectGarbage();
  reportKitCompile(out);
  warnIfStub(argv);
  if (!argv.includes("--skip-go-gate")) reportGoGate(out);
}

/** Generate and write the kit, print what generation reports, and return false when --strict refused it. */
function generateAndWrite(argv: string[]): boolean {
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
    if (!(error instanceof StrictError)) throw error;
    process.stderr.write(`${error.message}\n`);
    return false;
  }
  const { written, skipped } = writeKit(kit, out);
  process.stdout.write(`wrote ${written.length + skipped.length} files to ${out}${skipped.length ? ` (${skipped.length} unchanged)` : ""}\n`);
  for (const line of ledgerCounts(kit.ledger)) process.stdout.write(`ledger ${line}\n`);
  for (const line of fidelityLines(view)) process.stdout.write(`${line}\n`);
  for (const notice of kit.notices) process.stderr.write(`${notice}\n`);
  return true;
}

/** One full collection, so the typecheck reuses the heap generation left behind instead of growing past it. */
function collectGarbage(): void {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as unknown;
  if (typeof gc === "function") (gc as () => void)();
}
