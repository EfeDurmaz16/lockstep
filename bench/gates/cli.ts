// The gate entry, its own because bench/cli.ts is stick and cannot gain a case in PR 2 (design-pr2.md
// open question 3). After pnpm build and pnpm build:bench:
//
//   node dist/bench/gates/cli.js gate --pr 2 [--id G2-01]... [--json] [--lockstep dist/src/cli.js]
//        [--store bench/data/corpus/org-store] [--smoke <file>]
//   node dist/bench/gates/cli.js sample-facts --seed <n> --total 200 --out <file> [--lockstep ..] [--store ..]
//
// gate exits 0 when every computed row is met, 1 when a row is not met, 2 when a row cannot run (and
// none is not met) or on a usage error. sample-facts writes the sample with its seed and exits 0.
import { realpathSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { dataPath, repoRoot } from "../core/paths.js";
import { labelsDir } from "../truth/lock.js";
import { CannotScore } from "../truth/tools/org.js";
import { checkGates, formatGateResult, gateExit, gateJson, readGateFile, sampleFacts, type GateInputs } from "./check.js";

const USAGE = `usage:
  node dist/bench/gates/cli.js gate --pr <n> [--id <row>]... [--json] [--lockstep <cli.js>] [--store <dir>] [--smoke <file>]
  node dist/bench/gates/cli.js sample-facts --seed <n> --total <n> --out <file> [--lockstep <cli.js>] [--store <dir>]`;

class UsageError extends Error {}

interface Parsed {
  values: Map<string, string[]>;
  switches: Set<string>;
}

function parse(argv: readonly string[], valued: readonly string[], switches: readonly string[]): Parsed {
  const out: Parsed = { values: new Map(), switches: new Set() };
  for (let at = 0; at < argv.length; at += 1) {
    const arg = argv[at]!;
    if (switches.includes(arg)) out.switches.add(arg);
    else if (valued.includes(arg)) {
      const value = argv[at + 1];
      if (value === undefined || value.startsWith("--")) throw new UsageError(`${arg} needs a value`);
      out.values.set(arg, [...(out.values.get(arg) ?? []), value]);
      at += 1;
    } else throw new UsageError(`unknown argument ${arg}`);
  }
  return out;
}

const one = (parsed: Parsed, name: string): string | undefined => parsed.values.get(name)?.at(-1);

function inputsOf(parsed: Parsed, log: (line: string) => void): GateInputs {
  const root = repoRoot();
  return {
    repoRoot: root,
    lockstepCli: resolve(one(parsed, "--lockstep") ?? resolve(root, "dist", "src", "cli.js")),
    storeDir: resolve(one(parsed, "--store") ?? dataPath("corpus/org-store", root)),
    labelsDir: labelsDir(root),
    dataDir: dataPath("", root),
    ...(one(parsed, "--smoke") ? { smoke: resolve(one(parsed, "--smoke")!) } : {}),
    log,
  };
}

export async function main(argv: readonly string[], io: { out: (text: string) => void; err: (text: string) => void } = { out: (text) => void process.stdout.write(text), err: (text) => void process.stderr.write(text) }): Promise<number> {
  const [command, ...rest] = argv;
  const log = (line: string): void => io.err(`${line}\n`);
  try {
    if (command === "gate") {
      const parsed = parse(rest, ["--pr", "--id", "--lockstep", "--store", "--smoke"], ["--json"]);
      const pr = Number(one(parsed, "--pr"));
      if (!Number.isInteger(pr) || pr <= 0) throw new UsageError("gate needs --pr <n>");
      const file = readGateFile(dataPath(`gates/pr${pr}.json`, repoRoot()));
      const inputs = inputsOf(parsed, log);
      const ids = parsed.values.get("--id") ?? "all";
      const results = await checkGates(file, ids, inputs);
      if (parsed.switches.has("--json")) io.out(`${JSON.stringify(gateJson(pr, inputs, results), null, 2)}\n`);
      else io.out(`${results.flatMap(formatGateResult).join("\n")}\n`);
      return gateExit(results);
    }
    if (command === "sample-facts") {
      const parsed = parse(rest, ["--seed", "--total", "--out", "--lockstep", "--store"], []);
      const seed = one(parsed, "--seed");
      const total = Number(one(parsed, "--total"));
      const out = one(parsed, "--out");
      if (!seed || !out || !Number.isInteger(total) || total <= 0) throw new UsageError("sample-facts needs --seed <n>, --total <n> and --out <file>");
      const sample = await sampleFacts(inputsOf(parsed, log), seed, total);
      writeFileSync(resolve(out), `${JSON.stringify(sample, null, 2)}\n`);
      io.out(`wrote ${sample.facts.length} of ${sample.population} shown facts (seed ${sample.seed}) to ${resolve(out)}\n`);
      return 0;
    }
    throw new UsageError(command ? `unknown command ${command}` : "no command");
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`${error.message}\n${USAGE}\n`);
      return 2;
    }
    if (error instanceof CannotScore) {
      io.err(`${error.message}\n`);
      return 2;
    }
    throw error;
  }
}

/** True when node runs this file itself (import.meta.url is the real path; /tmp is a symlink on macOS). */
function invokedDirectly(): boolean {
  try {
    return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1]!)).href;
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
      process.exit(2);
    },
  );
}
