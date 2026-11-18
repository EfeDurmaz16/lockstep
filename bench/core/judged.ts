// Judged rows. A judged row has no machine check: a person (or a recorded run outside bench, such as a
// real GitHub org, or a blind panel result) follows the written procedure and commits the result to
// bench/data/judged/<area>/<ROW>.json (schema bench.judged/v1). Without that file the row is unknown.
// No model call in a verdict path.
import { existsSync, readFileSync } from "node:fs";
import { defineCriterion, type Criterion, type RunContext, type VerdictDraft } from "./criterion.js";
import type { Area, CriterionId, OwnerPr, SubjectKind } from "./types.js";

export interface JudgedRecord {
  schema: "bench.judged/v1";
  criterion: string;
  verdict: "pass" | "partial" | "fail";
  note: string;
  /** ISO date the judgment was made. */
  judgedAt: string;
  /** The Lockstep commit that was judged. */
  commit: string;
  /** Where the stored log or artifact lives (repo path or URL). */
  evidence: string[];
}

/** Judgments older than this are stale and count as unknown. */
const MAX_AGE_DAYS = 90;

export async function readJudged(ctx: RunContext, id: CriterionId, procedure: string): Promise<VerdictDraft> {
  const [area, row] = id.split("/") as [string, string];
  const path = ctx.dataPath(`judged/${area}/${row}.json`);
  if (!existsSync(path)) return ctx.unknown(`judged row with no recorded judgment (bench/data/judged/${area}/${row}.json). Procedure: ${procedure}`);
  let record: JudgedRecord;
  try {
    record = JSON.parse(readFileSync(path, "utf8")) as JudgedRecord;
  } catch (error) {
    return ctx.unknown(`the judgment file does not parse: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (record.schema !== "bench.judged/v1" || record.criterion !== id || !["pass", "partial", "fail"].includes(record.verdict)) return ctx.unknown(`the judgment file is not a bench.judged/v1 record for ${id}`);
  const age = (Date.now() - Date.parse(record.judgedAt)) / 86_400_000;
  if (!Number.isFinite(age) || age > MAX_AGE_DAYS) return ctx.unknown(`the judgment of ${record.judgedAt} is older than ${MAX_AGE_DAYS} days; judge again`);
  const evidence = [{ kind: "label" as const, summary: `judged ${record.judgedAt} on ${record.commit.slice(0, 12)}: ${record.evidence.join(", ")}`.slice(0, 300) }];
  return ctx[record.verdict](`judged: ${record.note}`, evidence);
}

/** A judged criterion: no red fixture, no machine verdict, the procedure printed when the record is missing. */
export function judgedCriterion(options: { id: CriterionId; area: Area; owner: OwnerPr; buyerFirst: boolean; procedure: string; subjectKinds?: readonly SubjectKind[] }): Criterion {
  return defineCriterion({
    id: options.id,
    area: options.area,
    version: 1,
    owner: options.owner,
    mode: "judged",
    buyerFirst: options.buyerFirst,
    tier: "stage",
    subjectKinds: options.subjectKinds ?? ["tool", "fixture"],
    exemplarRefs: [],
    applies: () => true,
    run: (ctx) => readJudged(ctx, options.id, options.procedure),
    redFixtures: [],
  });
}
