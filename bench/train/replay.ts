// bench replay: the three campaign-1 contradictions, judged at the commits that caused them (design
// 7.7). Each case builds the named commits (build.ts), runs one check through the build of that
// commit, and is caught when the check is red where the table says red and green where it says
// green. Commits listed under `record` (and the build under test) are run and reported, never asserted.
import { join } from "node:path";
import { FACTS } from "../facts/index.js";
import { compileKitTs } from "../facts/kit-compiles.js";
import { createRunContext } from "../core/context.js";
import { runFact, type FactResult } from "../core/fact.js";
import { buildKit, isRealSpec } from "../core/kits.js";
import { kitSubject } from "../core/subject.js";
import type { BenchEnv } from "../core/types.js";
import { journeyById } from "../journeys/defs.js";
import { runJourney } from "../journeys/run.js";
import { buildCommit, removeBuild, resolveCommit, type BuiltCommit } from "./build.js";

export interface ReplayCase {
  id: string;
  describe: string;
  redAt: string[];
  greenAt: string[];
  /** Run and reported, not asserted (design 7.7: "B4 also runs fa44b9b and records what it gives"). */
  record?: string[];
  check: { fact?: string; journey?: string; specId?: string };
}

export type ReplayGot = "red" | "green" | "error";
export interface ReplayRow {
  commit: string;
  ref: string;
  expected: "red" | "green" | "record";
  got: ReplayGot;
  note: string;
  ms: number;
}
export interface ReplayResult {
  case: string;
  describe: string;
  rows: ReplayRow[];
  caught: boolean;
}

export const REPLAY_CASES: readonly ReplayCase[] = [
  {
    id: "env-names",
    describe: "one credential, several env names: fact credential.env on the kit of traps/title-api.yaml",
    redAt: ["9338690"],
    greenAt: [],
    record: ["fa44b9b"],
    check: { fact: "credential.env", specId: "trap:title-api" },
  },
  {
    id: "verify-after-bump",
    describe: "the drift gate is red after the documented release loop: journey J03 on Harbor",
    redAt: ["9338690", "db41d66"],
    greenAt: [],
    check: { journey: "J03" },
  },
  {
    id: "pagerduty-compile",
    describe: "the generated TypeScript stops compiling on PagerDuty: fact kit.compiles (strict tsc) on the pinned PagerDuty spec",
    redAt: ["3420336"],
    greenAt: ["739b34f"],
    check: { fact: "kit.compiles", specId: "pagerduty" },
  },
];

/** One check through one Lockstep build. */
export async function replayCheck(check: ReplayCase["check"], cli: string, commit: string, env: BenchEnv, scratch: string): Promise<{ got: ReplayGot; note: string }> {
  if (check.journey) {
    const journey = journeyById(check.journey);
    if (!journey) return { got: "error", note: `no journey ${check.journey}` };
    const result = await runJourney(journey, env, { lockstepCli: cli });
    if (result.status === "unknown") return { got: "error", note: `journey ${journey.id} could not be judged: ${result.note}` };
    return { got: result.ok ? "green" : "red", note: result.note };
  }
  if (!check.fact || !check.specId) return { got: "error", note: "a replay check names a journey, or a fact and a spec" };
  const fact = FACTS.find((candidate) => candidate.id === check.fact);
  if (!fact) return { got: "error", note: `no fact ${check.fact}` };
  const built = await buildKit({ specId: check.specId, lockstepCli: cli }, env.cacheDir, env.repoRoot);
  if (check.fact === "kit.compiles") {
    // Read the files generate wrote even when generate refused to finish (the strict gate of that
    // build is what failed). This needs no manifest, so a kit that omits ir.json is read the same way.
    const reading = await compileKitTs(built.dir, join(scratch, "tsc"), env.repoRoot);
    const exited = built.exit === 0 ? "generate exited 0" : `generate exited ${built.exit}`;
    if (reading.value === undefined) return { got: "error", note: `${exited} and tsc could not read the kit: ${reading.unreadable}` };
    return { got: reading.value === "clean" ? "green" : "red", note: `${exited}; strict tsc over what it wrote: ${reading.value}${reading.detail ? ` (${reading.detail})` : ""}` };
  }
  if (built.exit !== 0) return { got: "error", note: `generate exited ${built.exit}: ${built.stderrTail.split("\n").slice(-2).join(" ")}` };
  let subject;
  try {
    subject = kitSubject(built.dir, { specId: check.specId, real: isRealSpec(check.specId, env.repoRoot), lockstepCli: cli, producer: { kind: "lockstep", cli, commit, dirty: false }, label: `kit ${check.specId} at ${commit.slice(0, 9)}`, seed: `replay\0${built.key}` });
  } catch (error) {
    return { got: "error", note: `the kit cannot be read as a subject: ${error instanceof Error ? error.message : String(error)}` };
  }
  const ctx = createRunContext({ env, subject, scratch, deadline: Date.now() + 300_000, facts: FACTS, factCache: new Map<string, Promise<FactResult | undefined>>() });
  try {
    const result = await runFact(fact, ctx);
    const readable = result.readings.filter((reading) => reading.value !== undefined);
    if (readable.length === 0) return { got: "error", note: result.note };
    return { got: result.ok ? "green" : "red", note: result.note };
  } finally {
    await ctx.dispose();
  }
}

export interface ReplayOptions {
  /** Keep the built commits under <cache>/builds (default: delete what this run built). */
  keep?: boolean;
  /** Also run each check on the build under test (env.lockstepCli), reported as "record". */
  head?: boolean;
  log?: (line: string) => void;
}

export async function replay(cases: readonly ReplayCase[], env: BenchEnv, options: ReplayOptions = {}): Promise<ReplayResult[]> {
  const log = options.log ?? (() => undefined);
  const built = new Map<string, BuiltCommit>();
  const results: ReplayResult[] = [];
  const builtHere: BuiltCommit[] = [];
  try {
    for (const item of cases) {
      const rows: ReplayRow[] = [];
      const plan: Array<{ ref: string; expected: ReplayRow["expected"] }> = [
        ...item.redAt.map((ref) => ({ ref, expected: "red" as const })),
        ...item.greenAt.map((ref) => ({ ref, expected: "green" as const })),
        ...(item.record ?? []).map((ref) => ({ ref, expected: "record" as const })),
      ];
      for (const { ref, expected } of plan) {
        const started = performance.now();
        let commit = ref;
        try {
          commit = resolveCommit(ref, env.repoRoot);
          let build = built.get(commit);
          if (!build) {
            build = await buildCommit(commit, env);
            built.set(commit, build);
            if (!build.cached) builtHere.push(build);
          }
          if (!build.ok) {
            rows.push({ commit, ref, expected, got: "error", note: `the commit does not build: ${build.logTail.split("\n").slice(-1)[0]}`, ms: Math.round(performance.now() - started) });
            continue;
          }
          const check = await replayCheck(item.check, build.cli, commit, env, join(env.cacheDir, "replay", item.id, commit.slice(0, 12)));
          rows.push({ commit, ref, expected, ...check, note: `${build.typecheck ? "" : "(the commit builds with type errors) "}${check.note}`, ms: Math.round(performance.now() - started) });
        } catch (error) {
          rows.push({ commit, ref, expected, got: "error", note: error instanceof Error ? error.message.split("\n")[0]! : String(error), ms: Math.round(performance.now() - started) });
        }
        const row = rows.at(-1)!;
        log(`replay ${item.id} ${ref} expected ${expected} got ${row.got} (${row.ms} ms): ${row.note}`);
      }
      if (options.head) {
        const started = performance.now();
        const check = await replayCheck(item.check, env.lockstepCli, env.commit, env, join(env.cacheDir, "replay", item.id, "head"));
        rows.push({ commit: env.commit, ref: "head", expected: "record", ...check, ms: Math.round(performance.now() - started) });
        log(`replay ${item.id} head got ${check.got}: ${check.note}`);
      }
      const asserted = rows.filter((row) => row.expected !== "record");
      results.push({ case: item.id, describe: item.describe, rows, caught: asserted.length > 0 && asserted.every((row) => row.got === row.expected) });
    }
  } finally {
    if (!options.keep) for (const build of builtHere) removeBuild(build);
  }
  return results;
}

export function formatReplay(results: readonly ReplayResult[]): string {
  const lines = [`bench replay: ${results.filter((result) => result.caught).length} of ${results.length} caught`, ""];
  for (const result of results) {
    lines.push(`${result.caught ? "CAUGHT " : "MISSED "} ${result.case}: ${result.describe}`);
    for (const row of result.rows) lines.push(`  ${row.ref.padEnd(9)} ${row.commit.slice(0, 9)} expected ${row.expected.padEnd(6)} got ${row.got.padEnd(5)} ${row.note}`);
  }
  return `${lines.join("\n")}\n`;
}
