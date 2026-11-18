import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Finding } from "../findings/types.js";

export const BASELINE_FILE = "lockstep-baseline.json";

export interface BaselineEntry {
  fingerprint: string;
  /** ISO date (YYYY-MM-DD). */
  first_seen: string;
  last_seen: string;
  ticket?: string;
  /** ISO date; from this day on the entry no longer suppresses. */
  expires?: string;
  /** Required, not empty. */
  reason: string;
}

export interface Baseline {
  schema: "lockstep.baseline/v1";
  entries: BaselineEntry[];
}

export interface BaselineResult {
  /** Not suppressed. */
  active: Finding[];
  suppressed: Finding[];
  /** Also in active: an expired entry no longer hides its finding. */
  expired: Array<{ finding: Finding; entry: BaselineEntry }>;
  /** Entries no finding matched. */
  unused: BaselineEntry[];
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const FINGERPRINT = /^lsf_[0-9a-f]{16}$/;

function isoDate(value: string, label: string): string {
  if (!DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) throw new Error(`${label} must be an ISO date (YYYY-MM-DD), got ${JSON.stringify(value)}`);
  return value;
}

function parseEntry(value: unknown, where: string): BaselineEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${where} must be an object`);
  const row = value as Record<string, unknown>;
  const text = (key: string, required: boolean): string | undefined => {
    const field = row[key];
    if (field === undefined && !required) return undefined;
    if (typeof field !== "string") throw new Error(`${where}.${key} must be a string`);
    return field;
  };
  const fingerprint = text("fingerprint", true)!;
  if (!FINGERPRINT.test(fingerprint)) throw new Error(`${where}.fingerprint must look like lsf_ and 16 hex digits, got ${JSON.stringify(fingerprint)}`);
  const reason = text("reason", true)!;
  if (!reason.trim()) throw new Error(`${where}.reason must not be empty: say why this finding is accepted`);
  const entry: BaselineEntry = {
    fingerprint,
    first_seen: isoDate(text("first_seen", true)!, `${where}.first_seen`),
    last_seen: isoDate(text("last_seen", true)!, `${where}.last_seen`),
    reason,
  };
  const ticket = text("ticket", false);
  if (ticket !== undefined) entry.ticket = ticket;
  const expires = text("expires", false);
  if (expires !== undefined) entry.expires = isoDate(expires, `${where}.expires`);
  return entry;
}

/** A missing file is an empty baseline; a malformed file throws, naming the field. */
export function loadBaseline(path: string): Baseline {
  if (!existsSync(path)) return { schema: "lockstep.baseline/v1", entries: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`${path} is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${path} must hold a JSON object`);
  const doc = parsed as Record<string, unknown>;
  if (doc.schema !== "lockstep.baseline/v1") throw new Error(`${path}: schema must be lockstep.baseline/v1`);
  if (!Array.isArray(doc.entries)) throw new Error(`${path}: entries must be an array`);
  const entries = doc.entries.map((entry, index) => parseEntry(entry, `${path} entries[${index}]`));
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.fingerprint)) throw new Error(`${path}: fingerprint ${entry.fingerprint} appears twice`);
    seen.add(entry.fingerprint);
  }
  return { schema: "lockstep.baseline/v1", entries };
}

function isExpired(entry: BaselineEntry, today: string): boolean {
  return entry.expires !== undefined && entry.expires <= today;
}

/** Splits findings into active and suppressed. An entry expires on its `expires` day. */
export function applyBaseline(findings: readonly Finding[], baseline: Baseline, today: string): BaselineResult {
  isoDate(today, "today");
  const byFingerprint = new Map(baseline.entries.map((entry) => [entry.fingerprint, entry]));
  const used = new Set<string>();
  const result: BaselineResult = { active: [], suppressed: [], expired: [], unused: [] };
  for (const finding of findings) {
    const entry = byFingerprint.get(finding.fingerprint);
    if (!entry) {
      result.active.push(finding);
      continue;
    }
    used.add(entry.fingerprint);
    if (isExpired(entry, today)) {
      result.active.push(finding);
      result.expired.push({ finding, entry });
    } else {
      result.suppressed.push(finding);
    }
  }
  result.unused = baseline.entries.filter((entry) => !used.has(entry.fingerprint));
  return result;
}

/**
 * Bumps last_seen on every entry a finding matched. Adds an entry for each unmatched finding only when `add`
 * is given (a reason is required). Never removes an entry: dropping a suppression is a human decision.
 */
export function updateBaseline(
  baseline: Baseline,
  findings: readonly Finding[],
  today: string,
  add?: { reason: string; ticket?: string; expires?: string },
): Baseline {
  isoDate(today, "today");
  if (add) {
    if (!add.reason.trim()) throw new Error("a baseline entry needs a reason");
    if (add.expires !== undefined) isoDate(add.expires, "expires");
  }
  const entries = baseline.entries.map((entry) => ({ ...entry }));
  const byFingerprint = new Map(entries.map((entry) => [entry.fingerprint, entry]));
  for (const finding of findings) {
    const entry = byFingerprint.get(finding.fingerprint);
    if (entry) {
      if (entry.last_seen < today) entry.last_seen = today;
      continue;
    }
    if (!add) continue;
    const created: BaselineEntry = { fingerprint: finding.fingerprint, first_seen: today, last_seen: today, reason: add.reason };
    if (add.ticket !== undefined) created.ticket = add.ticket;
    if (add.expires !== undefined) created.expires = add.expires;
    entries.push(created);
    byFingerprint.set(created.fingerprint, created);
  }
  return { schema: "lockstep.baseline/v1", entries };
}

/** Sorted by fingerprint, keys in a fixed order, 2-space JSON, trailing newline: a diff shows only real changes. */
export function writeBaseline(path: string, baseline: Baseline): void {
  const entries = [...baseline.entries]
    .sort((a, b) => (a.fingerprint < b.fingerprint ? -1 : a.fingerprint > b.fingerprint ? 1 : 0))
    .map((entry) => {
      const out: BaselineEntry = { fingerprint: entry.fingerprint, first_seen: entry.first_seen, last_seen: entry.last_seen, reason: entry.reason };
      if (entry.ticket !== undefined) out.ticket = entry.ticket;
      if (entry.expires !== undefined) out.expires = entry.expires;
      return out;
    });
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ schema: "lockstep.baseline/v1", entries }, null, 2)}\n`);
}
