// runTruth: read every data set through a verified labels.lock.json, turn each into the scored
// sets it holds (one per tool), get the outputs (recorded from the regrade evidence, or live from
// the build under test where the input is on disk), and score them.
import type { BenchEnv } from "../core/types.js";
import { DATASETS, newestLabeledAt, type Dataset, type TruthRunContext } from "./datasets.js";
import { labelsDir, verifyLock, type LockCheck } from "./lock.js";
import { scoreTool } from "./score.js";
import type { ToolScore } from "./types.js";

export class LabelsLockError extends Error {
  constructor(readonly check: LockCheck) {
    super(
      `bench/data/labels does not match labels.lock.json (${[
        check.changed.length ? `changed: ${check.changed.slice(0, 5).join(", ")}` : "",
        check.added.length ? `not in the lock: ${check.added.slice(0, 5).join(", ")}` : "",
        check.removed.length ? `missing: ${check.removed.slice(0, 5).join(", ")}` : "",
      ]
        .filter(Boolean)
        .join("; ")}); wire truth is frozen, surface truth moves only by the relabel procedure`,
    );
  }
}

export interface TruthRun {
  corpusHash: string;
  date: string;
  scores: ToolScore[];
  /** Data sets named in design 7.6 that are not committed, with the reason. */
  absent: Array<{ dataset: string; reason: string }>;
}

export function datasetsFor(ids: readonly string[] | "all"): Dataset[] {
  if (ids === "all") return DATASETS;
  const unknown = ids.filter((id) => !DATASETS.some((dataset) => dataset.id === id));
  if (unknown.length) throw new Error(`unknown truth data set ${unknown.join(", ")} (known: ${DATASETS.map((dataset) => dataset.id).join(", ")})`);
  return DATASETS.filter((dataset) => ids.includes(dataset.id));
}

/** tier: the bench tier that asked (merge or nightly); a set live only at other tiers is scored recorded. */
export async function runTruth(ids: readonly string[] | "all", env: BenchEnv, mode: "recorded" | "live", tier?: "merge" | "nightly", run?: TruthRunContext): Promise<TruthRun> {
  const dir = labelsDir(env.repoRoot);
  const check = verifyLock(dir);
  if (!check.ok) throw new LabelsLockError(check);
  const scores: ToolScore[] = [];
  const chosen = datasetsFor(ids);
  for (const dataset of chosen) {
    const sets = dataset.sets(dir);
    for (const set of sets) {
      const liveHere = mode === "live" && set.live !== undefined && (tier === undefined || !set.liveTiers || set.liveTiers.includes(tier));
      const outputs = liveHere ? await set.live!(env, { ...run, ...(tier ? { tier } : {}) }) : set.recorded();
      const fallback = [...outputs.values()].filter((output) => output.note?.startsWith("recorded at 9338690")).length;
      // A live set that measured nothing this time (every output is the recorded fallback) is a recorded score.
      const measured = liveHere && (outputs.size === 0 || fallback < outputs.size);
      const score = scoreTool(set.file, outputs, measured ? "live" : "recorded");
      if (mode === "live" && !set.live) score.notes.unshift("no live input on disk: scored from the recorded outputs");
      else if (mode === "live" && !liveHere) score.notes.unshift(`live only at ${set.liveTiers?.join(", ")}: scored from the recorded outputs at ${tier}`);
      else if (liveHere && !measured) score.notes.unshift(`nothing measured live in this run: ${[...outputs.values()][0]?.note ?? "no output"}`);
      if (measured && fallback) {
        const reasons = [...new Set([...outputs.values()].flatMap((output) => (output.note?.startsWith("recorded at 9338690: ") ? [output.note.slice("recorded at 9338690: ".length)] : [])))];
        score.notes.push(`${fallback} case(s) have no live input and keep the output recorded at 9338690${reasons.length ? ` (${reasons.join("; ")})` : ""}`);
      }
      if (set.inPrecision === false) {
        score.inPrecision = false;
        score.notes.push("re-scores labels another set exports: left out of precision.json");
      }
      scores.push(score);
    }
  }
  return { corpusHash: check.corpusHash, date: newestLabeledAt(dir, chosen), scores, absent: ABSENT };
}

/** Planned data sets (design-pr1.md 7.6) that B3 did not commit, and why. */
export const ABSENT: Array<{ dataset: string; reason: string }> = [
  { dataset: "surface/change-impact/names", reason: "the evidence holds `names --fresh --json` tool outputs and a summary (57 of 57 TS, Python, CLI names exist; 37 of 57 Go names do not), not hand labels per name; CH-04 resolves names through the kit's manifest instead" },
  { dataset: "wire/fleet/jotform-samples", reason: "the 106 broken docs samples were judged per template at symbol level; the evidence keeps 463 method-level rows (docs_vs_sdk.json, 53 missing methods) and no per-sample id that docs-check emits, so FR-09 has nothing to match" },
  { dataset: "wire/change-impact/real-pairs (Adyen, Clerk, Intercom rows and the Intercom affected set)", reason: "vendor spec bodies are not committed (the pairs are pinned by sha256 in gate-kits.json), the change-impact criteria read pair specs from the labels folder, and the regrade saved the affected set only as counts (140 of 175)" },
  { dataset: "wire/fleet/findings (prose hand checks)", reason: "the corpus reports' prose verdicts (Mailgun, Mailchimp, SendGrid, Discord, Together, DocuSign groups, Cloudflare, HashiCorp, Asana, Intercom) are not tables of finding id and verdict; only the tables were imported" },
  { dataset: "bench/data/traps (anyof-required, auth-and, query-styles, binary-sse, nested-resources, big-synthetic)", reason: "no criterion reads a trap id yet; check-engine carries its own anyof-required and query-styles specs in bench/criteria/check-engine/data" },
];
