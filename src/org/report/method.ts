// The method page (design PR 10 section 3.10): which probes ran and why the others did not, the show rule, the
// omission rule, the score rule, what was not read, and the limits. Corrections are a file kept next to one org's reports.
import { existsSync, readFileSync } from "node:fs";
import { OWN_CELL_RULE, SHOW_RULES, type Ledger } from "../judged/ledger.js";
import type { ProbeDef } from "../judged/probes.js";
import { LIMIT_LINES, NOT_READ_LINES, OMISSION_RULE_LINES, PROBE_NOT_RUN, SCORE_RULE_LINES, showRuleLines } from "./judged-wording.js";

export interface MethodPage {
  probes: Array<{ id: string; question: string; needs: string; ran: boolean; why?: string }>;
  showRule: string[];
  omissionRule: string[];
  scoreRule: string[];
  notRead: string[];
  limits: string[];
}

export interface Correction {
  date: string;
  fingerprint?: string;
  was: string;
  now: string;
  why: string;
  by?: string;
}

/** The ledger's table, in one line: when it was measured and on what, so a reader can tell which build it describes. */
function tableLine(ledger: Ledger): string {
  const table = ledger.table;
  if (!table.cells.length) return "The precision table holds no measured cell yet, so no finding of a judged kind is shown.";
  return `The precision table is dated ${table.date || "with no date"}${table.corpusHash ? `, labeled corpus ${table.corpusHash.slice(0, 12)}` : ""}${table.outputs ? `, measured on ${table.outputs}` : ""}.`;
}

/** `ran`: probe id to true, or to why it did not run. A probe with no entry did not run in this report. */
export function buildMethod(probes: readonly ProbeDef[], ran: ReadonlyMap<string, string | true>, ledger: Ledger): MethodPage {
  return {
    probes: probes.map((probe) => {
      const state = ran.get(probe.id);
      return state === true ? { id: probe.id, question: probe.question, needs: probe.needs, ran: true } : { id: probe.id, question: probe.question, needs: probe.needs, ran: false, why: state ?? PROBE_NOT_RUN };
    }),
    showRule: [...showRuleLines(SHOW_RULES, OWN_CELL_RULE), tableLine(ledger)],
    omissionRule: [...OMISSION_RULE_LINES],
    scoreRule: [...SCORE_RULE_LINES],
    notRead: [...NOT_READ_LINES],
    limits: [...LIMIT_LINES],
  };
}

const CORRECTION_KEYS = new Set(["date", "fingerprint", "was", "now", "why", "by"]);
const DATE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?$/;

function readCorrection(value: unknown, where: string): Correction {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${where}: a correction must be an object`);
  const row = value as Record<string, unknown>;
  const unknown = Object.keys(row).filter((key) => !CORRECTION_KEYS.has(key));
  if (unknown.length) throw new Error(`${where}: unknown key ${unknown.join(", ")}; allowed: ${[...CORRECTION_KEYS].join(", ")}`);
  const text = (key: string, required: boolean): string | undefined => {
    const field = row[key];
    if (field === undefined && !required) return undefined;
    if (typeof field !== "string" || !field.trim()) throw new Error(`${where}: ${key} must be a non-empty string`);
    return field.trim();
  };
  const date = text("date", true)!;
  if (!DATE.test(date)) throw new Error(`${where}: date must be YYYY-MM-DD, got ${date}`);
  const fingerprint = text("fingerprint", false);
  if (fingerprint !== undefined && !/^lsf_[0-9a-f]{16}$/.test(fingerprint)) throw new Error(`${where}: fingerprint must be lsf_ and 16 hex characters`);
  const by = text("by", false);
  return { date, ...(fingerprint ? { fingerprint } : {}), was: text("was", true)!, now: text("now", true)!, why: text("why", true)!, ...(by ? { by } : {}) };
}

/** A JSON file the founder keeps next to the reports of one org: { schema: "lockstep.corrections/v1", corrections: [...] }. */
export function loadCorrections(path: string | undefined): Correction[] {
  if (path === undefined) return [];
  if (!existsSync(path)) throw new Error(`${path}: no such corrections file`);
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`${path}: not JSON (${error instanceof Error ? error.message : String(error)})`);
  }
  const record = doc && typeof doc === "object" && !Array.isArray(doc) ? (doc as Record<string, unknown>) : undefined;
  if (record?.schema !== "lockstep.corrections/v1") throw new Error(`${path}: schema must be lockstep.corrections/v1`);
  if (!Array.isArray(record.corrections)) throw new Error(`${path}: corrections must be an array`);
  return record.corrections.map((row, index) => readCorrection(row, `${path}: corrections[${index}]`));
}
