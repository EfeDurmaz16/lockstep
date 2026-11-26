/**
 * The run directory: what a run sent, what came back and what was decided, as files.
 *
 *   run.json          the manifest (RunManifest), with the facts the judges read
 *   exchanges.ndjson  one EvidenceRecord per line, in the format src/targets/replay.ts defines
 *   outcomes.ndjson   one OutcomeRow per line: every call of every subject, and the static findings
 *   cases.json        the cases of the run (lockstep.cases/v1)
 *   findings.json     the findings of the verdict
 *   coverage.json     the operation rows and the summary
 *   ledger.ndjson     what the run created on the target (src/targets/ledger.ts)
 *
 * Nothing here holds a credential: subjects are given a placeholder, the proxy takes an echoed
 * secret out of an answer before it is recorded, and every line is checked against the credential
 * store before it is written. With `keepValues` false the bodies of a live run are stored as
 * shapes and salted hashes, never as values.
 */
import { createHash, createHmac } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatCaseFile, parseCaseFile } from "../cases/derive.js";
import type { CaseFile } from "../cases/types.js";
import { isRecord } from "../source/json.js";
import { EXCHANGES_FILE, appendExchanges, readExchanges } from "../targets/replay.js";
import type { EvidenceRecord } from "../targets/types.js";
import type { Outcome } from "../wirekit/protocol.js";
import type { WireRequest, WireResponse } from "../wirekit/exchange.js";
import type { Coverage, Verdict } from "../verdict/types.js";
import type { CallRow, OutcomeRow, RunManifest } from "./types.js";

export const RUN_FILE = "run.json";
export const OUTCOMES_FILE = "outcomes.ndjson";
export const CASES_RUN_FILE = "cases.json";
export const FINDINGS_FILE = "findings.json";
export const COVERAGE_FILE = "coverage.json";

/** The key a call's exchanges are filed under: one subject, one call. */
export function callKey(subject: string, callId: string): string {
  return `${subject}\u0000${callId}`;
}

export interface SecretGuard {
  contains(text: string): boolean;
  redact(text: string): string;
}

/* ------------------------------------------------------- shapes, not values */

/** The JSON type names of a value, with keys kept and every scalar replaced by its type. */
export function shapeOf(value: unknown, depth = 0): unknown {
  if (value === null) return "null";
  if (Array.isArray(value)) return depth > 12 ? "array" : value.slice(0, 3).map((item) => shapeOf(item, depth + 1));
  if (isRecord(value)) {
    if (depth > 12) return "object";
    const out: Record<string, unknown> = {};
    for (const [name, item] of Object.entries(value)) out[name] = shapeOf(item, depth + 1);
    return out;
  }
  return typeof value;
}

/** What stands in for a body that is not kept: its size, a salted hash, and its shape when it is JSON. */
export function bodyNotKept(bodyBase64: string, salt: string): string {
  const bytes = Buffer.from(bodyBase64, "base64");
  let shape: unknown;
  try {
    shape = shapeOf(JSON.parse(bytes.toString("utf8")));
  } catch {
    shape = "not-json";
  }
  const stand = { lockstep: "body-not-kept", bytes: bytes.length, sha256: createHmac("sha256", salt).update(bytes).digest("hex"), shape };
  return Buffer.from(JSON.stringify(stand), "utf8").toString("base64");
}

function withoutBody<T extends WireRequest | WireResponse>(message: T, salt: string): T {
  return message.bodyBase64 ? { ...message, bodyBase64: bodyNotKept(message.bodyBase64, salt) } : message;
}

/** The record as it is stored when values are not kept: both bodies replaced, everything else as recorded. */
export function recordWithoutValues(record: EvidenceRecord, salt: string): EvidenceRecord {
  const exchange = record.exchange;
  return {
    ...record,
    exchange: { ...exchange, request: withoutBody(exchange.request, salt), ...(exchange.response ? { response: withoutBody(exchange.response, salt) } : {}) },
  };
}

function outcomeWithoutValues(outcome: Outcome, salt: string): Outcome {
  if (outcome.kind === "value") return { kind: "value", value: shapeOf(outcome.value), ...(outcome.pages !== undefined ? { pages: outcome.pages } : {}) };
  const { bodyBase64, ...rest } = outcome.error;
  return { kind: "error", error: { ...rest, ...(bodyBase64 ? { bodyBase64: bodyNotKept(bodyBase64, salt) } : {}) } };
}

/* ------------------------------------------------------------------ writer */

export interface RunWriter {
  readonly dir: string;
  /** Appends the records of one call. Throws when a line holds a registered secret and it cannot be taken out. */
  exchanges(records: readonly EvidenceRecord[]): void;
  row(row: OutcomeRow): void;
  cases(file: CaseFile): void;
  /** sha256 of every evidence file written so far, by file name. */
  hashes(): Record<string, string>;
  manifest(manifest: RunManifest): void;
  results(verdict: Pick<Verdict, "findings" | "gating" | "quarantined" | "baselined" | "result">, coverage: Pick<Coverage, "operations" | "summary">): void;
}

export interface RunWriterOptions {
  guard: SecretGuard;
  /** false: bodies and returned values are stored as shapes and salted hashes. */
  keepValues: boolean;
  /** Per run, never stored. */
  salt: string;
}

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** Opens (and empties) the evidence files of one run in `dir`. The ledger file is the ledger's own. */
export function openRunDir(dir: string, options: RunWriterOptions): RunWriter {
  mkdirSync(dir, { recursive: true });
  const file = (name: string): string => join(dir, name);
  writeFileSync(file(EXCHANGES_FILE), "");
  writeFileSync(file(OUTCOMES_FILE), "");
  const clean = (text: string): string => (options.guard.contains(text) ? options.guard.redact(text) : text);
  return {
    dir,
    exchanges(records) {
      if (records.length === 0) return;
      const stored = options.keepValues ? records : records.map((record) => recordWithoutValues(record, options.salt));
      try {
        appendExchanges(file(EXCHANGES_FILE), stored, options.guard);
      } catch {
        // A subject that was trusted with the secret sent it: the stored line carries the redaction mark instead.
        const safe = stored.map((record) => JSON.parse(options.guard.redact(JSON.stringify(record))) as EvidenceRecord);
        appendExchanges(file(EXCHANGES_FILE), safe, options.guard);
      }
    },
    row(row) {
      const stored: OutcomeRow =
        row.kind === "call" && !options.keepValues && row.result.kind === "ran" ? { ...row, result: { ...row.result, outcome: outcomeWithoutValues(row.result.outcome, options.salt) } } : row;
      appendFileSync(file(OUTCOMES_FILE), `${clean(JSON.stringify(stored))}\n`);
    },
    cases(cases) {
      writeFileSync(file(CASES_RUN_FILE), clean(formatCaseFile(cases)));
    },
    hashes() {
      const out: Record<string, string> = {};
      for (const name of [CASES_RUN_FILE, EXCHANGES_FILE, "ledger.ndjson", OUTCOMES_FILE]) if (existsSync(file(name))) out[name] = sha256File(file(name));
      return out;
    },
    manifest(manifest) {
      writeFileSync(file(RUN_FILE), `${clean(JSON.stringify(manifest, null, 2))}\n`);
    },
    results(verdict, coverage) {
      writeFileSync(
        file(FINDINGS_FILE),
        `${clean(JSON.stringify({ schema: "lockstep.findings/v1", result: verdict.result, findings: verdict.findings, gating: verdict.gating, quarantined: verdict.quarantined, baselined: verdict.baselined }, null, 2))}\n`,
      );
      writeFileSync(file(COVERAGE_FILE), `${JSON.stringify({ schema: "lockstep.coverage/v1", summary: coverage.summary, operations: coverage.operations }, null, 2)}\n`);
    },
  };
}

/* ------------------------------------------------------------------ reader */

export interface RunData {
  manifest: RunManifest;
  rows: OutcomeRow[];
  /** callKey(subject, callId) to the records of that call, in recorded order. */
  records: Map<string, EvidenceRecord[]>;
  cases: CaseFile;
}

export function groupRecords(records: readonly EvidenceRecord[]): Map<string, EvidenceRecord[]> {
  const out = new Map<string, EvidenceRecord[]>();
  for (const record of records) {
    const key = callKey(record.subject, record.callId);
    const held = out.get(key);
    if (held) held.push(record);
    else out.set(key, [record]);
  }
  return out;
}

/** Reads a run directory back. Throws with the file name when a file is missing or is not what this build writes. */
export function readRunDir(dir: string): RunData {
  const need = (name: string): string => {
    const path = join(dir, name);
    if (!existsSync(path)) throw new Error(`${dir} is not a run directory: ${name} is missing`);
    return readFileSync(path, "utf8");
  };
  const manifest = JSON.parse(need(RUN_FILE)) as RunManifest;
  if (manifest.schema !== "lockstep.run/v1") throw new Error(`${join(dir, RUN_FILE)}: schema is ${String(manifest.schema)}, not lockstep.run/v1`);
  const rows = need(OUTCOMES_FILE)
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line, index) => {
      const row = JSON.parse(line) as OutcomeRow;
      if (row.kind !== "call" && row.kind !== "static") throw new Error(`${join(dir, OUTCOMES_FILE)} line ${index + 1}: not an outcome row`);
      return row;
    });
  need(EXCHANGES_FILE);
  const records = groupRecords(readExchanges(join(dir, EXCHANGES_FILE)));
  const casesPath = join(dir, CASES_RUN_FILE);
  const cases: CaseFile = existsSync(casesPath) ? parseCaseFile(readFileSync(casesPath, "utf8")) : { schema: "lockstep.cases/v1", contract: manifest.contract, cases: [], skipped: [] };
  return { manifest, rows, records, cases };
}

/** The rows as a JSON round trip leaves them, so a run judged from memory and one judged from its files read the same data. */
export function normalizedRow(row: CallRow): CallRow {
  return JSON.parse(JSON.stringify(row)) as CallRow;
}
