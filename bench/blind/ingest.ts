// Ingest a blind panel's answers: map each bundle's a and b back through the key, check the answer
// judged the bundle that was built (its sha256), and turn the subject side into the judged record the
// row reads (bench/data/judged/<area>/<ROW>.json, schema bench.judged/v1). The exemplar side is the
// control: a gold exemplar the panel fails on a row says the procedure, not the subject, may be wrong.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { JudgedRecord } from "../core/judged.js";
import type { CriterionId, VerdictStatus } from "../core/types.js";
import { KEY_SCHEMA, RESULT_SCHEMA, bundleSha, type BlindKey } from "./bundle.js";

type PanelVerdict = "pass" | "partial" | "fail";
export interface PanelAnswer {
  bundle: string;
  sha256: string;
  a: { verdict: PanelVerdict; note: string };
  b: { verdict: PanelVerdict; note: string };
}
export interface PanelResult {
  schema: typeof RESULT_SCHEMA;
  panel: { model: string; judgedAt: string; by?: string };
  answers: PanelAnswer[];
}

export interface IngestedRow {
  row: CriterionId;
  status: VerdictStatus;
  note: string;
  /** The gold exemplar's verdict from the same panel (the control); absent when the row stays unknown. */
  exemplar?: PanelVerdict;
  record?: JudgedRecord;
}

const VERDICTS: readonly PanelVerdict[] = ["pass", "partial", "fail"];

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

/**
 * The rows a panel result judges, one per row of the key. A bundle with no answer or with two, an
 * answer whose sha256 is not the built bundle's, a bundle dir that changed after the build (when it is
 * still on disk next to the key) or a verdict outside pass/partial/fail leave that row unknown with the
 * reason, never a guess. An answer for a bundle the key does not know is ignored: it judges nothing
 * this build made. Rows judged by several bundles take the worst subject verdict.
 */
export function ingestPanel(resultFile: string, keyFile: string, outDir = dirname(keyFile)): IngestedRow[] {
  const result = readJson<PanelResult>(resultFile);
  const key = readJson<BlindKey>(keyFile);
  if (result.schema !== RESULT_SCHEMA) throw new Error(`${resultFile}: schema is not ${RESULT_SCHEMA}`);
  if (key.schema !== KEY_SCHEMA) throw new Error(`${keyFile}: schema is not ${KEY_SCHEMA}`);
  if (!result.panel?.model || !result.panel.judgedAt || Number.isNaN(Date.parse(result.panel.judgedAt))) throw new Error(`${resultFile}: panel.model and an ISO panel.judgedAt are required`);
  const out: IngestedRow[] = [];
  for (const bundle of key.bundles) {
    const answers = (result.answers ?? []).filter((candidate) => candidate?.bundle === bundle.id);
    const answer = answers[0];
    const unknown = (why: string) => out.push({ row: bundle.row, status: "unknown", note: `${bundle.id}: ${why}` });
    if (!answer) {
      unknown("the panel gave no answer for this bundle");
      continue;
    }
    if (answers.length > 1) {
      unknown(`the panel gave ${answers.length} answers for this bundle`);
      continue;
    }
    if (answer.sha256 !== bundle.sha256) {
      unknown(`the answer names bundle sha256 ${String(answer.sha256).slice(0, 12)}, not the built ${bundle.sha256.slice(0, 12)}`);
      continue;
    }
    const now = bundleSha(outDir, bundle);
    if (now !== undefined && now !== bundle.sha256) {
      unknown("the bundle dir changed after it was built");
      continue;
    }
    if (!VERDICTS.includes(answer.a?.verdict) || !VERDICTS.includes(answer.b?.verdict)) {
      unknown("a side's verdict is not pass, partial or fail");
      continue;
    }
    const [mine, theirs] = bundle.a === "subject" ? [answer.a, answer.b] : [answer.b, answer.a];
    const note = `blind panel (${result.panel.model}, ${result.panel.judgedAt.slice(0, 10)}): ${mine.note}; gold exemplar ${bundle.exemplar} judged ${theirs.verdict} in the same bundle`;
    const record: JudgedRecord = {
      schema: "bench.judged/v1",
      criterion: bundle.row,
      verdict: mine.verdict,
      note,
      judgedAt: result.panel.judgedAt,
      commit: key.commit,
      evidence: [`blind bundle ${bundle.id} (sha256 ${bundle.sha256.slice(0, 16)})`, `subject ${bundle.subject} vs ${bundle.exemplar}`, resultFile],
    };
    out.push({ row: bundle.row, status: mine.verdict, note, exemplar: theirs.verdict, record });
  }
  // One record per row: the worst subject verdict over its bundles; an unknown bundle leaves no record.
  const rank: Record<string, number> = { fail: 0, unknown: 1, partial: 2, pass: 3 };
  const byRow = new Map<CriterionId, IngestedRow>();
  for (const row of out) {
    const seen = byRow.get(row.row);
    if (!seen || rank[row.status]! < rank[seen.status]!) byRow.set(row.row, row);
  }
  return [...byRow.values()];
}

/** Write each ingested record to bench/data/judged/<area>/<ROW>.json under dataDir. Returns the paths written. */
export function writeJudged(rows: readonly IngestedRow[], dataDir: string): string[] {
  const written: string[] = [];
  for (const row of rows) {
    if (!row.record) continue;
    const [area, id] = row.row.split("/") as [string, string];
    const path = join(dataDir, "judged", area, `${id}.json`);
    mkdirSync(dirname(path), { recursive: true });
    if (existsSync(path)) {
      const previous = readJson<JudgedRecord>(path);
      if (Date.parse(previous.judgedAt) > Date.parse(row.record.judgedAt)) continue;
    }
    writeFileSync(path, `${JSON.stringify(row.record, null, 2)}\n`);
    written.push(path);
  }
  return written;
}
