// The append-only ledger (bench/ledger/ledger.jsonl): one JSON object per line, each carrying the
// sha256 of the previous line's exact bytes. A changed or removed line breaks every later prev.
// Only `bench run --record` at the merge or nightly tier writes run entries; the ratchet compares a
// new run with the latest earlier run of the same tier.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Grade } from "./policy.js";
import { benchPath, sha256 } from "./paths.js";
import type { Area, CriterionId, OwnerPr, VerdictStatus } from "./types.js";

export interface StickHashes {
  rubrics: string;
  criteria: string;
  labels: string;
  budgets: string;
  policy: string;
  corpus: string;
}
/** Placeholders until B3 and B4 commit them. */
export interface ToolScoreLike {
  tool: string;
  dataset: string;
  [key: string]: unknown;
}
export interface PerfResultLike {
  budget: string;
  ok: boolean;
  [key: string]: unknown;
}

export interface LedgerArea {
  area: Area;
  score: number;
  buyerFirst: [pass: number, applicable: number];
  grade: Grade;
  perRow: Record<string, VerdictStatus>;
}

export type LedgerEntry =
  | { kind: "genesis"; seq: 0; at: string; commit: string; prev: ""; note: string }
  | {
      kind: "run";
      seq: number;
      at: string;
      commit: string;
      tier: "merge" | "nightly";
      pr?: OwnerPr;
      hashes: StickHashes;
      areas: LedgerArea[];
      tools: ToolScoreLike[];
      perf: PerfResultLike[];
      wallMs: number;
      prev: string;
    }
  | { kind: "accept"; seq: number; at: string; commit: string; row: CriterionId; from: VerdictStatus; to: VerdictStatus; why: string; by: string; prev: string }
  | { kind: "criterion-change"; seq: number; at: string; commit: string; row: CriterionId; fromVersion: number; toVersion: number; why: string; by: string; prev: string }
  | { kind: "row-drop"; seq: number; at: string; commit: string; row: CriterionId; why: string; by: string; prev: string }
  | { kind: "relabel"; seq: number; at: string; commit: string; files: Array<{ path: string; before: string; after: string }>; procedure: string; by: string; prev: string }
  | { kind: "policy-freeze"; seq: number; at: string; commit: string; policySha256: string; calibration: { cells: number; agree: number }; prev: string }
  | {
      kind: "settlement";
      seq: number;
      at: string;
      commit: string;
      row: CriterionId;
      exemplar: string;
      ruling: "criterion-fixed" | "row-dropped" | "exemplar-fails";
      why: string;
      prev: string;
    };

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;
export type NewLedgerEntry = DistributiveOmit<Exclude<LedgerEntry, { kind: "genesis" }>, "seq" | "prev">;

export class LedgerBroken extends Error {}

export function ledgerPath(): string {
  return benchPath("ledger/ledger.jsonl");
}

/** Lines of a ledger text, without the final empty line. */
function linesOf(text: string): string[] {
  if (text === "") return [];
  if (!text.endsWith("\n")) throw new LedgerBroken("the ledger does not end with a newline");
  return text.slice(0, -1).split("\n");
}

/** Parse and verify a ledger text: seq from 0, prev = sha256 of the previous line, genesis first. */
export function parseLedger(text: string): LedgerEntry[] {
  const lines = linesOf(text);
  const entries: LedgerEntry[] = [];
  lines.forEach((line, index) => {
    let entry: LedgerEntry;
    try {
      entry = JSON.parse(line) as LedgerEntry;
    } catch {
      throw new LedgerBroken(`line ${index + 1} is not JSON`);
    }
    if (entry.seq !== index) throw new LedgerBroken(`line ${index + 1} has seq ${String(entry.seq)}, expected ${index}`);
    const expected = index === 0 ? "" : sha256(lines[index - 1]!);
    if (entry.prev !== expected) throw new LedgerBroken(`line ${index + 1}: prev does not match the sha256 of line ${index}`);
    if (index === 0 && entry.kind !== "genesis") throw new LedgerBroken("line 1 is not the genesis entry");
    if (index > 0 && entry.kind === "genesis") throw new LedgerBroken(`line ${index + 1} is a second genesis entry`);
    if (JSON.stringify(entry) !== line) throw new LedgerBroken(`line ${index + 1} is not in canonical form (JSON.stringify of its own value)`);
    entries.push(entry);
  });
  return entries;
}

/** Reads and verifies the chain; throws LedgerBroken on a break. A missing file is an empty ledger. */
export function readLedger(path = ledgerPath()): LedgerEntry[] {
  if (!existsSync(path)) return [];
  return parseLedger(readFileSync(path, "utf8"));
}

export function genesisLine(commit: string, at: string, note: string): string {
  const entry: LedgerEntry = { kind: "genesis", seq: 0, at, commit, prev: "", note };
  return `${JSON.stringify(entry)}\n`;
}

/** Append one entry (seq and prev are filled). The ledger must exist and verify. */
export function appendLedger(entry: NewLedgerEntry, path = ledgerPath()): LedgerEntry {
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  const entries = parseLedger(text);
  if (entries.length === 0) throw new LedgerBroken("the ledger has no genesis entry");
  const lines = linesOf(text);
  const full = { ...entry, seq: entries.length, prev: sha256(lines[lines.length - 1]!) } as LedgerEntry;
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(full)}\n`);
  return full;
}

export interface RatchetRegression {
  area: Area;
  row: CriterionId;
  from: VerdictStatus;
  to: VerdictStatus;
  accepted: boolean;
}
export interface RatchetResult {
  ok: boolean;
  regressions: RatchetRegression[];
  improvements: number;
  /** Hashes that differ from the previous run (then the runs are not comparable row by row). */
  incomparable: Array<keyof StickHashes>;
}

const RANK: Record<VerdictStatus, number> = { pass: 3, partial: 2, unknown: 1, fail: 0, "not-applicable": -1 };

/** A regression: pass to anything else, or partial to fail or unknown. */
export function isRegression(from: VerdictStatus, to: VerdictStatus): boolean {
  if (from === "pass") return to !== "pass";
  if (from === "partial") return to === "fail" || to === "unknown";
  return false;
}

/** The latest run entry of a tier. */
export function latestRun(entries: readonly LedgerEntry[], tier: "merge" | "nightly"): Extract<LedgerEntry, { kind: "run" }> | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.kind === "run" && entry.tier === tier) return entry;
  }
  return undefined;
}

/**
 * Compare a new run with the previous run entry of the same tier. A regression is allowed only by an
 * accept entry for that row, written after the previous run, whose from and to match.
 */
export function ratchet(
  previous: LedgerEntry | undefined,
  current: { areas: ReadonlyArray<{ area: Area; perRow: Record<string, VerdictStatus> }>; hashes: StickHashes },
  accepts: readonly LedgerEntry[],
): RatchetResult {
  if (!previous || previous.kind !== "run") return { ok: true, regressions: [], improvements: 0, incomparable: [] };
  const incomparable = (["rubrics", "labels", "policy"] as const).filter((key) => previous.hashes[key] !== current.hashes[key]);
  const regressions: RatchetRegression[] = [];
  let improvements = 0;
  for (const area of current.areas) {
    const before = previous.areas.find((candidate) => candidate.area === area.area);
    if (!before) continue;
    for (const [row, to] of Object.entries(area.perRow)) {
      const from = before.perRow[row];
      if (!from) continue;
      if (isRegression(from, to)) {
        const accepted = accepts.some((entry) => entry.kind === "accept" && entry.seq > previous.seq && entry.row === row && entry.from === from && entry.to === to);
        regressions.push({ area: area.area, row: row as CriterionId, from, to, accepted });
      } else if (RANK[to] > RANK[from]) improvements += 1;
    }
  }
  return { ok: regressions.every((regression) => regression.accepted), regressions, improvements, incomparable };
}
