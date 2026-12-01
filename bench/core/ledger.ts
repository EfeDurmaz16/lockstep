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
  /** tiers.json: the kit set, budgets and journeys of every tier. Absent in runs recorded before F1. */
  tiers?: string;
  /** The measuring code that is not a criterion: bench/core, facts, journeys, truth, perf, train, calibrate. */
  instrument?: string;
}
/** The hashes two runs must share to be compared without a ledger entry explaining the change. */
export const COMPARED_HASHES: ReadonlyArray<keyof StickHashes> = ["rubrics", "criteria", "labels", "budgets", "policy", "corpus", "tiers", "instrument"];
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

/** One fact on one kit ("credential.env@harbor"), one journey, as the ratchet keeps them. */
export interface LedgerFact {
  key: string;
  ok: boolean;
}
export interface LedgerJourney {
  journey: string;
  ok: boolean;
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
      /** Row verdict per subject ("ts-sdk/E1@resend"), so a regression on one kit shows while another kit fails the row. */
      cells?: Record<string, VerdictStatus>;
      /** Criterion version per row: a changed version needs a criterion-change entry. */
      versions?: Record<string, number>;
      /** "area:spec" for every kit of the tier, and "fact:spec" for the fact kits. */
      kitSet?: string[];
      facts?: LedgerFact[];
      journeys?: LedgerJourney[];
      /** Per surface area: the best public SDK's score on the same rubric when the run was made (not ratcheted). */
      references?: Array<{ area: Area; exemplar: string; version: string; score: number; control: "pass" | "fail" }>;
      prev: string;
    }
  | {
      kind: "accept";
      seq: number;
      at: string;
      commit: string;
      /** A row id, a cell ("<row>@<spec>"), "fact:<id>@<spec>", "journey:<id>", "perf:<budget>", "tool:<tool>@<dataset>" or "kit-set". */
      row: string;
      from: VerdictStatus | string;
      to: VerdictStatus | string;
      why: string;
      by: string;
      prev: string;
    }
  | {
      /** A measuring file (not a criterion block, a wire label or a rubric row) changed on purpose: before and after sha256 ("" when deleted). */
      kind: "stick-change";
      seq: number;
      at: string;
      commit: string;
      files: Array<{ path: string; before: string; after: string }>;
      why: string;
      by: string;
      prev: string;
    }
  | {
      /** A note on an earlier entry, for what that entry should have said (the ledger is append-only). */
      kind: "annotation";
      seq: number;
      at: string;
      commit: string;
      about: number;
      note: string;
      by: string;
      prev: string;
    }
  | { kind: "criterion-change"; seq: number; at: string; commit: string; row: CriterionId; fromVersion: number; toVersion: number; why: string; by: string; prev: string }
  | { kind: "row-drop"; seq: number; at: string; commit: string; row: CriterionId; why: string; by: string; prev: string }
  | { kind: "relabel"; seq: number; at: string; commit: string; files: Array<{ path: string; before: string; after: string }>; procedure: string; by: string; prev: string }
  | { kind: "policy-freeze"; seq: number; at: string; commit: string; policySha256: string; calibration: { cells: number; agree: number }; by?: string; prev: string }
  | {
      kind: "settlement";
      seq: number;
      at: string;
      commit: string;
      row: CriterionId;
      exemplar: string;
      ruling: "criterion-fixed" | "row-dropped" | "exemplar-fails" | "instrument-gap";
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
  /** The row, or "-" for a cell, fact, journey, perf or tool key. */
  area: Area | "-";
  /** Row id, cell, "fact:<id>@<spec>", "journey:<id>", "perf:<budget>", "tool:<tool>@<dataset>". */
  row: string;
  from: string;
  to: string;
  accepted: boolean;
  /** Why a matching accept entry did not accept: its by does not name the founder. */
  unaccepted?: string;
}
export interface RatchetResult {
  ok: boolean;
  /** The previous run was recorded before F1 (no kit set, cells or versions): this run starts a new baseline. */
  legacy?: number;
  regressions: RatchetRegression[];
  improvements: number;
  /** Hashes that differ from the previous run. */
  incomparable: Array<keyof StickHashes>;
  /** What makes the comparison itself unsound: a changed instrument with no ledger entry, a changed kit set. */
  problems: string[];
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

export interface RatchetInput {
  areas: ReadonlyArray<{ area: Area; perRow: Record<string, VerdictStatus> }>;
  hashes: StickHashes;
  cells?: Record<string, VerdictStatus>;
  versions?: Record<string, number>;
  kitSet?: readonly string[];
  facts?: readonly LedgerFact[];
  journeys?: readonly LedgerJourney[];
  perf?: readonly PerfResultLike[];
  tools?: readonly ToolScoreLike[];
}

const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
/** A field of an object-valued field: field(perf, "headVsAnchor", "ratio"). */
const field = (record: unknown, name: string, key: string): number | undefined => {
  const inner = record && typeof record === "object" ? (record as Record<string, unknown>)[name] : undefined;
  return inner && typeof inner === "object" ? num((inner as Record<string, unknown>)[key]) : undefined;
};

/**
 * Compare a new run with the previous run entry of the same tier. A regression is allowed only by a
 * founder accept entry (isFounderBy) for that key, written after the previous run, whose from and to
 * match; an accept by anyone else is recorded but accepts nothing, and the result names it. Rows whose
 * criterion version changed need a criterion-change entry; a changed instrument hash needs some
 * ledger entry since the previous run (stick-change, criterion-change, relabel, row-drop, policy-freeze);
 * a changed kit set needs a founder accept of "kit-set". Besides rows the ratchet holds per-kit cells, facts,
 * journeys, perf (ok, and the anchor ratio may not rise above the recorded one beyond its interval)
 * and live truth scores (recall and defect precision may not fall below the recorded interval).
 */
/**
 * The by values that name the founder on an accept entry. Founder-written entries in the repo ledger
 * say "founder-default" (seqs 525, 528, 555 to 558, 560) or "founder-default-2026-11-23" (seq 524);
 * the ratchet tests have always written "founder". Anything else, an agent stage name or a draft that
 * "awaits founder review", is not a founder accept.
 */
export function isFounderBy(by: string): boolean {
  return by === "founder" || /^founder-default(-\d{4}-\d{2}-\d{2})?$/.test(by);
}

/** Why the accept entries that match a key did not accept it (each one's seq and by), or "" when none matched. */
function refusedAccepts(matching: ReadonlyArray<Extract<LedgerEntry, { kind: "accept" }>>): string {
  return matching.map((entry) => `accept entry ${entry.seq} is by ${JSON.stringify(entry.by)}, not a founder accept`).join("; ");
}

export function ratchet(previous: LedgerEntry | undefined, current: RatchetInput, entries: readonly LedgerEntry[]): RatchetResult {
  if (!previous || previous.kind !== "run") return { ok: true, regressions: [], improvements: 0, incomparable: [], problems: [] };
  // A run recorded before F1 carries no kit set, cells or versions and was recorded under rules F1
  // refuses (unresolved kits dropped from the grade). It cannot be compared soundly; the next
  // recorded run is the new baseline. Every later run carries a kit set, so this happens once.
  if (!previous.kitSet) return { ok: true, legacy: previous.seq, regressions: [], improvements: 0, incomparable: [], problems: [] };
  const since = entries.filter((entry) => entry.seq > previous.seq);
  const accepts = (key: string, from?: string, to?: string) =>
    since.filter((entry): entry is Extract<LedgerEntry, { kind: "accept" }> => entry.kind === "accept" && entry.row === key && (from === undefined || entry.from === from) && (to === undefined || entry.to === to));
  const accepted = (key: string, from: string, to: string): boolean => accepts(key, from, to).some((entry) => isFounderBy(entry.by));
  const regressions: RatchetRegression[] = [];
  /** Record a regression; an unaccepted one names the non-founder accepts that matched it. */
  const regress = (area: Area | "-", row: string, from: string, to: string, ok: boolean, keys: readonly string[] = [row]): void => {
    const refused = ok ? "" : refusedAccepts(keys.flatMap((key) => accepts(key, from, to)));
    regressions.push(refused ? { area, row, from, to, accepted: ok, unaccepted: refused } : { area, row, from, to, accepted: ok });
  };
  const problems: string[] = [];
  const incomparable = COMPARED_HASHES.filter((key) => previous.hashes[key] !== current.hashes[key]);
  if (incomparable.length && !since.some((entry) => ["stick-change", "criterion-change", "relabel", "row-drop", "policy-freeze"].includes(entry.kind))) {
    problems.push(`the instrument changed since run ${previous.seq} (${incomparable.join(", ")}) with no ledger entry saying why`);
  }
  if (previous.kitSet && current.kitSet && JSON.stringify([...previous.kitSet].sort()) !== JSON.stringify([...current.kitSet].sort())) {
    const gone = previous.kitSet.filter((kit) => !current.kitSet!.includes(kit));
    const added = current.kitSet.filter((kit) => !previous.kitSet!.includes(kit));
    const kitAccepts = accepts("kit-set");
    if (!kitAccepts.some((entry) => isFounderBy(entry.by))) {
      const refused = refusedAccepts(kitAccepts);
      problems.push(`the kit set changed since run ${previous.seq} (gone: ${gone.join(", ") || "none"}; new: ${added.join(", ") || "none"}); ${refused ? `${refused}; ` : ""}a founder accept of "kit-set" is needed to compare`);
    }
  }
  // A row whose criterion changed version is compared only with a criterion-change entry for it.
  const changedCriterion = new Set<string>();
  if (previous.versions && current.versions) {
    for (const [row, version] of Object.entries(current.versions)) {
      const before = previous.versions[row];
      if (before === undefined || before === version) continue;
      const recorded = since.some((entry) => entry.kind === "criterion-change" && entry.row === row && entry.toVersion === version);
      if (!recorded) problems.push(`${row} changed from version ${before} to ${version} with no criterion-change entry since run ${previous.seq}`);
      else changedCriterion.add(row);
    }
  }
  let improvements = 0;
  const statusPair = (area: Area | "-", key: string, row: string, from: VerdictStatus | undefined, to: VerdictStatus): void => {
    if (!from) return;
    if (isRegression(from, to)) regress(area, key, from, to, changedCriterion.has(row) || accepted(key, from, to) || (key !== row && accepted(row, from, to)), key !== row ? [key, row] : [key]);
    else if (RANK[to] > RANK[from]) improvements += 1;
  };
  for (const area of current.areas) {
    const before = previous.areas.find((candidate) => candidate.area === area.area);
    if (!before) continue;
    for (const [row, to] of Object.entries(area.perRow)) statusPair(area.area, row, row, before.perRow[row], to);
  }
  for (const [cell, to] of Object.entries(current.cells ?? {})) statusPair("-", cell, cell.split("@")[0]!, previous.cells?.[cell], to);
  const bool = (key: string, from: boolean | undefined, to: boolean | undefined): void => {
    if (from !== true || to === true) return;
    const toText = to === undefined ? "missing" : "false";
    regress("-", key, "true", toText, accepted(key, "true", toText));
  };
  for (const fact of previous.facts ?? []) bool(`fact:${fact.key}`, fact.ok, current.facts?.find((candidate) => candidate.key === fact.key)?.ok);
  for (const journey of previous.journeys ?? []) bool(`journey:${journey.journey}`, journey.ok, current.journeys?.find((candidate) => candidate.journey === journey.journey)?.ok);
  for (const perf of previous.perf ?? []) {
    const now = current.perf?.find((candidate) => candidate.budget === perf.budget);
    if (!now) continue;
    bool(`perf:${perf.budget}`, perf.ok, now.ok);
    // Rule 1 against the fixed anchor as well: the anchor ratio may only go down from the recorded value.
    const before = field(perf, "headVsAnchor", "ratio");
    const low = field(now, "headVsAnchor", "low");
    if (before !== undefined && low !== undefined && low > before) {
      const key = `perf:${perf.budget}:anchor`;
      regress("-", key, `${before}x`, `${low}x (95% low)`, accepted(key, `${before}x`, `${low}x (95% low)`));
    }
  }
  for (const tool of previous.tools ?? []) {
    if (tool.mode !== "live") continue;
    const now = current.tools?.find((candidate) => candidate.tool === tool.tool && candidate.dataset === tool.dataset && candidate.mode === "live");
    const key = `tool:${tool.tool}@${tool.dataset}`;
    if (!now) {
      regress("-", key, "live", "missing", accepted(key, "live", "missing"));
      continue;
    }
    // Truth scores (Interval from src/stats: point, lower, upper). A drop below the recorded interval is a regression.
    const recallLow = field(tool, "recallInterval", "lower");
    const recall = num(now.recall);
    if (recallLow !== undefined && recall !== undefined && recall < recallLow) {
      const from = String(num(tool.recall));
      regress("-", `${key}:recall`, from, String(recall), accepted(`${key}:recall`, from, String(recall)));
    }
    const precisionLow = field(tool, "precisionDefect", "lower");
    const precision = field(now, "precisionDefect", "point");
    if (precisionLow !== undefined && precision !== undefined && precision < precisionLow) {
      const from = String(field(tool, "precisionDefect", "point"));
      regress("-", `${key}:precision`, from, String(precision), accepted(`${key}:precision`, from, String(precision)));
    }
  }
  return { ok: problems.length === 0 && regressions.every((regression) => regression.accepted), regressions, improvements, incomparable, problems };
}

/**
 * A stage run has no ledger entry of its own, but its facts and journeys are a subset of the merge
 * tier's: each one that was true in the latest recorded merge run and is false now is a new red,
 * distinguishable from the reds the baseline already carries.
 */
export function stageRegressions(previous: LedgerEntry | undefined, current: { facts?: readonly LedgerFact[]; journeys?: readonly LedgerJourney[] }): string[] {
  if (!previous || previous.kind !== "run" || !previous.kitSet) return [];
  const out: string[] = [];
  for (const fact of current.facts ?? []) if (previous.facts?.find((before) => before.key === fact.key)?.ok && !fact.ok) out.push(`fact:${fact.key}`);
  for (const journey of current.journeys ?? []) if (previous.journeys?.find((before) => before.journey === journey.journey)?.ok && !journey.ok) out.push(`journey:${journey.journey}`);
  return out;
}
