import { fidelityLines } from "../fidelity.js";
import { graphOfView } from "../graph/legacy.js";
import { join } from "node:path";
import { beginGoGate, reportGoGateResult } from "../go/gate.js";
import { ledgerCounts } from "../client/ledger.js";
import { applyKit, conflictLines, customSummary } from "../kit/apply.js";
import { isStatePath } from "../kit/ownership.js";
import { generateKit, StrictError } from "../kit/generate.js";
import { exitAfterOutput } from "./exit.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { commandGeneration, generateOutOf, projectOf, reportKitCompile, sources, specFrom, warnIfStub } from "./shared.js";

/**
 * `lockstep generate`: resolveInputs, the graph, generateKit, applyKit (design-pr3 3.15, design-pr8 3.10). A
 * format 1 lock is migrated to format 2 on the way in, and its notes print once, before anything is written.
 * Hand edits to generated files are kept and sealed; a conflict is listed and exits 1 after writing.
 * `--pristine` drops every sealed edit; `--dry-run` prints what would change and writes nothing.
 */
export async function run({ argv, runtime }: CommandContext): Promise<void> {
  const outcome = await generateAndWrite(argv, runtime);
  if (outcome !== "ok") return exitAfterOutput(1);
  if (argv.includes("--dry-run")) return;
  const out = generateOutOf(argv, projectOf(argv));
  // The compile and Go gates run after generation returned: the spec view and the kit are garbage by then, and
  // the in-process strict typecheck (which collects first) reuses their heap instead of growing past it.
  // The Go gate is begun first and read last: the Go toolchain runs in its own processes while this one
  // typechecks, and its line prints where it always did. A large module is not begun early (beginGoGate).
  const goGate = argv.includes("--skip-go-gate") ? undefined : beginGoGate(join(out, "go"));
  reportKitCompile(out);
  warnIfStub(argv);
  if (goGate) reportGoGateResult(await goGate.finish());
}

/** Generate and apply the kit, print what generation reports: "strict" when --strict refused it, "conflict" when a merge left a conflict. */
async function generateAndWrite(argv: string[], runtime: CommandContext["runtime"]): Promise<"ok" | "strict" | "conflict"> {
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
    if (!(error instanceof StrictError)) throw error;
    process.stderr.write(`${error.message}\n`);
    return "strict";
  }
  const dryRun = argv.includes("--dry-run");
  const result = await applyKit(kit, out, runtime, { pristine: argv.includes("--pristine"), dryRun, ...(inputs.project ? { project: inputs.project } : {}) });
  const kitPaths = result.outcomes.filter((row) => row.result !== "removed" && row.result !== "kept-orphan").length;
  const writes = new Set(result.written);
  const changed = result.outcomes.filter((row) => writes.has(row.path)).length;
  if (dryRun) {
    process.stdout.write(`dry run: would write ${result.written.length} files and remove ${result.removed.length} in ${out}\n`);
    for (const path of result.written) process.stdout.write(`  write  ${path}\n`);
    for (const path of result.removed) process.stdout.write(`  remove ${path}\n`);
  } else {
    process.stdout.write(`wrote ${kitPaths} files to ${out}${kitPaths - changed ? ` (${kitPaths - changed} unchanged)` : ""}\n`);
    const retired = result.removed.filter((path) => !isStatePath(path));
    if (retired.length) process.stdout.write(`removed ${retired.length} file${retired.length === 1 ? "" : "s"} the generator no longer writes: ${retired.join(", ")}\n`);
    if (argv.includes("--pristine") && result.removed.some(isStatePath)) process.stdout.write("--pristine: dropped every sealed edit and custom delete\n");
  }
  const summary = customSummary(result);
  if (summary) process.stdout.write(`${summary}\n`);
  for (const line of conflictLines(result)) process.stdout.write(`${line}\n`);
  for (const line of ledgerCounts(kit.ledger)) process.stdout.write(`ledger ${line}\n`);
  for (const line of fidelityLines(view)) process.stdout.write(`${line}\n`);
  for (const notice of kit.notices) process.stderr.write(`${notice}\n`);
  return result.conflicts.length ? "conflict" : "ok";
}

