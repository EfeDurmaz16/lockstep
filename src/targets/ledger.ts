/**
 * The ledger of what a run created on a live target, so a delete is only ever sent for a resource
 * the run made, and so a crashed run can be cleaned up by another process.
 *
 * File: <run dir>/ledger.ndjson, one JSON object per line, appended and fsynced before `record`
 * or `markRemoved` returns. Two line shapes:
 *   { "t": "created", "entry": LedgerEntry }
 *   { "t": "removed", "key": [subject, resource, id], "status": n, "seq": n }
 * An entry is keyed by (subject, resource, id): six subjects that each get the same fixed id
 * from a scripted server are six entries. The file holds ids and path values, never a credential.
 */
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, truncateSync, writeSync } from "node:fs";
import { join } from "node:path";
import { parseOperationKey } from "../match/key.js";
import { isRecord } from "../source/json.js";
import type { Ledger, LedgerEntry, TeardownReport, TeardownSend } from "./types.js";

export const LEDGER_FILE = "ledger.ndjson";

type Key = readonly [subject: string, resource: string, id: string];

const keyOf = (entry: Pick<LedgerEntry, "subject" | "resource" | "id">): Key => [entry.subject, entry.resource, entry.id];
const keyText = (key: Key): string => JSON.stringify(key);

function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

const segmentsOf = (path: string): string[] => path.split("/").filter(Boolean).map(decoded);

/**
 * The concrete path of a removal: the template of the operation key with every `{name}` filled
 * and percent-encoded. undefined when the key is not "METHOD /path" or a hole has no value.
 * The path has no server base in front; the proxy and the route table add or strip it.
 */
export function removalRequest(operationKey: string, values: Readonly<Record<string, string>>): { method: string; path: string } | undefined {
  const parsed = parseOperationKey(operationKey);
  if (!parsed) return undefined;
  let missing = false;
  const path = parsed.path.replace(/#.*$/, "").replace(/\{([^}]+)\}/g, (_whole, name: string) => {
    const value = values[name];
    if (value === undefined || value === "") missing = true;
    return encodeURIComponent(value ?? "");
  });
  return missing ? undefined : { method: parsed.method.toUpperCase(), path };
}

/** True when `method path` is exactly the removal of this entry. `path` is compared segment by segment after percent-decoding. */
export function addresses(entry: LedgerEntry, method: string, path: string): boolean {
  if (!entry.remove) return false;
  const removal = removalRequest(entry.remove.operationKey, entry.remove.path);
  if (!removal || removal.method !== method.toUpperCase()) return false;
  const want = segmentsOf(removal.path);
  const got = segmentsOf(path.replace(/[?#].*$/, ""));
  return want.length === got.length && want.every((segment, index) => segment === got[index]);
}

function isEntry(value: unknown): value is LedgerEntry {
  if (!isRecord(value)) return false;
  if (typeof value.subject !== "string" || typeof value.resource !== "string" || typeof value.id !== "string") return false;
  if (typeof value.flow !== "string" || typeof value.created !== "string" || typeof value.createdSeq !== "number") return false;
  if (value.remove !== undefined) {
    if (!isRecord(value.remove) || typeof value.remove.operationKey !== "string" || !isRecord(value.remove.path)) return false;
    if (!Object.values(value.remove.path).every((item) => typeof item === "string")) return false;
  }
  return true;
}

/**
 * Opens (and creates) the ledger of a run directory. Lines already in the file are read back, so
 * a fresh process sees what a killed one created. A whole line that cannot be read stops the
 * open: a ledger that is half understood must not answer `owns`.
 */
export function openLedger(runDir: string): Ledger {
  mkdirSync(runDir, { recursive: true });
  const file = join(runDir, LEDGER_FILE);
  /** Creation order. A removed entry stays, marked. */
  const entries: LedgerEntry[] = [];
  const live = new Map<string, LedgerEntry>();

  if (existsSync(file)) {
    let text = readFileSync(file, "utf8");
    // A process killed in the middle of a write leaves the last line cut short. It is taken off,
    // so the next line starts on its own; the request it stood for never got its answer recorded.
    const tail = text.slice(text.lastIndexOf("\n") + 1);
    if (tail) {
      let whole = true;
      try {
        JSON.parse(tail);
      } catch {
        whole = false;
      }
      if (whole) {
        appendFileSync(file, "\n");
        text = `${text}\n`;
      } else {
        text = text.slice(0, text.length - tail.length);
        truncateSync(file, Buffer.byteLength(text));
      }
    }
    text.split("\n").forEach((line, index) => {
      if (!line.trim()) return;
      let row: unknown;
      try {
        row = JSON.parse(line);
      } catch {
        throw new Error(`${file}:${index + 1}: not JSON`);
      }
      if (isRecord(row) && row.t === "created" && isEntry(row.entry)) {
        const entry: LedgerEntry = { ...row.entry };
        delete entry.removed;
        entries.push(entry);
        live.set(keyText(keyOf(entry)), entry);
        return;
      }
      if (isRecord(row) && row.t === "removed" && Array.isArray(row.key) && row.key.length === 3 && typeof row.status === "number" && typeof row.seq === "number") {
        const key = JSON.stringify(row.key);
        const entry = live.get(key);
        if (entry) {
          entry.removed = { status: row.status, seq: row.seq };
          live.delete(key);
        }
        return;
      }
      throw new Error(`${file}:${index + 1}: not a ledger line`);
    });
  }

  const fd = openSync(file, "a");
  let open = true;
  const append = (row: unknown): void => {
    if (!open) throw new Error(`${file}: the ledger is closed`);
    writeSync(fd, `${JSON.stringify(row)}\n`);
    fsyncSync(fd);
  };

  const ledger: Ledger & { close(): void } = {
    record(entry) {
      const text = keyText(keyOf(entry));
      if (live.has(text)) return;
      const kept: LedgerEntry = { ...entry, ...(entry.remove ? { remove: { operationKey: entry.remove.operationKey, path: { ...entry.remove.path } } } : {}) };
      delete kept.removed;
      // The line is on disk before the entry answers `owns` and before the next request is read.
      append({ t: "created", entry: kept });
      entries.push(kept);
      live.set(text, kept);
    },
    owns(method, path) {
      for (const entry of live.values()) if (addresses(entry, method, path)) return true;
      return false;
    },
    pending() {
      return entries.filter((entry) => !entry.removed).map((entry) => ({ ...entry }));
    },
    markRemoved(entry, status, seq) {
      const text = keyText(keyOf(entry));
      const held = live.get(text);
      if (!held) return;
      append({ t: "removed", key: keyOf(held), status, seq });
      held.removed = { status, seq };
      live.delete(text);
    },
    close() {
      if (!open) return;
      open = false;
      closeSync(fd);
    },
  };
  return ledger;
}

/** Releases the file handle of a ledger `openLedger` returned. A ledger from elsewhere is left alone. */
export function closeLedger(ledger: Ledger): void {
  const closable = ledger as Ledger & { close?: () => void };
  if (typeof closable.close === "function") closable.close();
}

/** A delete that found nothing left is a removal too: the resource is gone. */
const GONE: ReadonlySet<number> = new Set([404, 410]);

/**
 * Removes what is pending, newest first. `send` is the control sender: it goes through the proxy
 * and so through `admit`, which lets a delete pass only for a path the ledger owns.
 * Entries that share one removal (the same operation and path values, as when a scripted server
 * hands every subject the same id) cause one request and are all marked with its status.
 * `check --teardown <run dir>` calls this for a crashed run.
 */
export async function teardown(ledger: Ledger, send: TeardownSend): Promise<TeardownReport> {
  const report: TeardownReport = { removed: 0, failed: [], skipped: 0 };
  const groups = new Map<string, LedgerEntry[]>();
  for (const entry of ledger.pending().reverse()) {
    if (!entry.remove || !removalRequest(entry.remove.operationKey, entry.remove.path)) {
      report.skipped += 1;
      continue;
    }
    const sorted = Object.entries(entry.remove.path).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const group = JSON.stringify([entry.remove.operationKey, sorted]);
    const held = groups.get(group);
    if (held) held.push(entry);
    else groups.set(group, [entry]);
  }
  for (const group of groups.values()) {
    const first = group[0]!;
    let status: number | undefined;
    let seq = -1;
    let detail = "";
    try {
      const exchange = await send(first.remove!.operationKey, first.remove!.path);
      if (!exchange) detail = "the removal was not sent";
      else if (!exchange.response) detail = "the removal got no response";
      else {
        status = exchange.response.status;
        seq = exchange.seq;
      }
    } catch (error) {
      detail = `the removal failed: ${error instanceof Error ? error.message : String(error)}`;
    }
    const done = status !== undefined && ((status >= 200 && status < 300) || GONE.has(status));
    for (const entry of group) {
      if (done) {
        ledger.markRemoved(entry, status!, seq);
        report.removed += 1;
      } else {
        report.failed.push({ entry, ...(status !== undefined ? { status } : {}), detail: detail || `the removal was answered ${status}` });
      }
    }
  }
  return report;
}
