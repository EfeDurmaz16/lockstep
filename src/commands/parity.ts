// `lockstep parity [kit]`: every tested example of a kit on every surface, each compared with the request the spec
// gives for its values (design-pr7 4.11), and every README fence an include of one of them (seam S5-3). Exit 0 when
// every cell matches or is excluded within the limit and every fence is an include or a static kind, 1 on any
// difference, 2 when the run cannot start or a requested surface cannot run (a missing toolchain).
import { resolve } from "node:path";
import { EXIT } from "../exit-policy.js";
import type { ParityOptions, ParitySurface } from "../parity/types.js";
import type { CommandContext } from "./registry.js";

/** The flags that take a value; the command row in index.ts lists every flag with its summary. */
const VALUE_FLAGS = new Set(["--surfaces", "--shard", "--jobs"]);

export interface ParityArgs {
  kit: string;
  options: ParityOptions;
  json: boolean;
}

/** The command line, or the usage error. */
export function parseParityArgs(argv: readonly string[]): ParityArgs | { error: string } {
  const values = new Map<string, string>();
  const positional: string[] = [];
  let json = false;
  let record = false;
  for (let at = 0; at < argv.length; at += 1) {
    const word = argv[at]!;
    if (VALUE_FLAGS.has(word)) {
      const value = argv[at + 1];
      if (value === undefined || value.startsWith("--")) return { error: `${word} requires a value` };
      values.set(word, value);
      at += 1;
    } else if (word === "--json") json = true;
    else if (word === "--record") record = true;
    else if (word.startsWith("-")) return { error: `unknown flag ${word} for parity` };
    else positional.push(word);
  }
  if (positional.length > 1) return { error: `parity takes one kit folder, not ${positional.length}` };
  const options: ParityOptions = {};
  const surfaces = values.get("--surfaces");
  if (surfaces !== undefined) options.surfaces = surfaces.split(",").map((item) => item.trim()).filter(Boolean) as ParitySurface[];
  const shard = values.get("--shard");
  if (shard !== undefined) {
    const match = /^(\d+)\/(\d+)$/.exec(shard);
    if (!match) return { error: `--shard ${shard}: expected i/n, such as 1/4` };
    options.shard = [Number(match[1]), Number(match[2])];
  }
  const jobs = values.get("--jobs");
  if (jobs !== undefined) {
    if (!/^\d+$/.test(jobs) || Number(jobs) < 1) return { error: `--jobs ${jobs}: expected a positive integer` };
    options.jobs = Number(jobs);
  }
  if (record) options.record = true;
  return { kit: resolve(positional[0] ?? "."), options, json };
}

export async function run({ argv, runtime, stdout, stderr }: CommandContext): Promise<number> {
  const parsed = parseParityArgs(argv);
  if ("error" in parsed) {
    stderr.write(`${parsed.error}\nRun lockstep help parity.\n`);
    return EXIT.cannotJudge;
  }
  // Imported here so help and --version never load the hosts.
  const { runParity, parityOk, defaultJobs } = await import("../parity/matrix.js");
  const { ParityCannotRun } = await import("../parity/kit.js");
  const { checkFences } = await import("../parity/fences.js");
  const { parityJson, parityText } = await import("../parity/report.js");
  let report;
  try {
    report = await runParity(parsed.kit, parsed.options, runtime);
  } catch (error) {
    if (!(error instanceof ParityCannotRun)) throw error;
    stderr.write(`lockstep parity cannot judge: ${error.message}.\n`);
    return EXIT.cannotJudge;
  }
  // The fences are the kit's, not a shard's: shard 1 reports them, so a sharded run reports them once.
  const fences = !parsed.options.shard || parsed.options.shard[0] === 1 ? checkFences(parsed.kit) : undefined;
  stdout.write(parsed.json ? parityJson(report, fences) : parityText(report, parsed.kit, parsed.options.jobs ?? defaultJobs(), fences));
  if (parsed.options.record) stderr.write(`wrote examples/recordings.json from the http column; run lockstep generate to print the outputs\n`);
  if (report.totals["not-run"] > 0) return EXIT.cannotJudge;
  return parityOk(report) && !fences?.findings.length ? EXIT.ok : EXIT.finding;
}
