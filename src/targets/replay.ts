/**
 * The replay target, and the one definition of `exchanges.ndjson`.
 *
 * exchanges.ndjson: one EvidenceRecord as JSON per line, in the order the calls ended. Written
 * with `exchangeLine` / `appendExchanges`, read with `readExchanges`. No other file reads or
 * writes this format.
 *
 * Replay answers a request from a recording (a run directory, an exchanges.ndjson file, or a
 * HAR 1.2 file) and sends nothing anywhere. Requests are found by fingerprint:
 *   strict: sha256 of [method, routed template, sorted path values, sorted query pairs, body sha256]
 *   loose (only when `strict` is false, after the strict one misses): [method, routed template, sorted query pairs]
 * Headers are not part of either, so a recording with its credentials redacted still replays. A
 * miss is answered 599 `x-lockstep-refused: replay-miss` with the fingerprint; it is never green.
 *
 * A request sent inside a call the recording holds (same subject, same callId) is answered from
 * that call's own answers first. The lines of exchanges.ndjson are in the order calls ended, and
 * on the stand-in one subject runs its planted faults on a second host beside its cases, so two
 * calls of one subject with the same request (a create in a case, in a flow and in a fault) can
 * end in either order. Counting answers per subject alone then handed a call another call's
 * answer, and a flow went on with an id nothing recorded.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Exchange, WireRequest, WireResponse } from "../wirekit/exchange.js";
import type { Respond } from "../wirekit/script.js";
import { isRecord } from "../source/json.js";
import { queryPairs } from "../contract/params.js";
import type { Contract } from "../contract/types.js";
import { PLACEHOLDER_PREFIX, PLACEHOLDER_SOURCE, refusedReason, refusedRespond } from "./policy.js";
import type { EvidenceRecord, SubjectId, Target, TargetSpec } from "./types.js";

export const EXCHANGES_FILE = "exchanges.ndjson";

/* ------------------------------------------------------ exchanges.ndjson */

/** One line of exchanges.ndjson, with its newline. */
export function exchangeLine(record: EvidenceRecord): string {
  return `${JSON.stringify(record)}\n`;
}

/**
 * Appends records to an exchanges.ndjson file. With `guard` (the run's CredentialStore), a line
 * that holds a registered secret is not written and the call throws: the file must never be the
 * place a secret lands.
 */
export function appendExchanges(file: string, records: readonly EvidenceRecord[], guard?: { contains(text: string): boolean }): void {
  if (records.length === 0) return;
  const lines = records.map(exchangeLine);
  if (guard) {
    lines.forEach((line, index) => {
      const record = records[index]!;
      const bodies = [record.exchange.request.bodyBase64, record.exchange.response?.bodyBase64 ?? ""].map((text) => Buffer.from(text, "base64").toString("utf8"));
      if (guard.contains(line) || bodies.some((text) => guard.contains(text))) throw new Error(`${file}: refusing to write an exchange of ${record.subject} (${record.callId}) that holds a credential`);
    });
  }
  appendFileSync(file, lines.join(""));
}

function isPairs(value: unknown): value is Array<[string, string]> {
  return Array.isArray(value) && value.every((item) => Array.isArray(item) && item.length === 2 && typeof item[0] === "string" && typeof item[1] === "string");
}

function isRequest(value: unknown): value is WireRequest {
  return isRecord(value) && typeof value.method === "string" && typeof value.path === "string" && typeof value.query === "string" && isPairs(value.headers) && typeof value.bodyBase64 === "string";
}

function isResponse(value: unknown): value is WireResponse {
  return isRecord(value) && typeof value.status === "number" && isPairs(value.headers) && typeof value.bodyBase64 === "string";
}

/** One line back into a record. Throws with the reason when the line is not one. */
export function parseExchangeLine(line: string): EvidenceRecord {
  const value = JSON.parse(line) as unknown;
  if (!isRecord(value) || typeof value.subject !== "string" || typeof value.callId !== "string" || typeof value.admitted !== "boolean") throw new Error("not an evidence record (subject, callId, admitted)");
  const exchange = value.exchange;
  if (!isRecord(exchange) || typeof exchange.seq !== "number" || !isRequest(exchange.request)) throw new Error("not an evidence record (exchange.request)");
  if (exchange.response !== undefined && !isResponse(exchange.response)) throw new Error("not an evidence record (exchange.response)");
  return value as unknown as EvidenceRecord;
}

/** Every record of an exchanges.ndjson file, in file order. Empty lines are skipped; a bad line throws with its number. */
export function readExchanges(file: string): EvidenceRecord[] {
  const out: EvidenceRecord[] = [];
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((line, index) => {
      if (!line.trim()) return;
      try {
        out.push(parseExchangeLine(line));
      } catch (error) {
        throw new Error(`${file}:${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  return out;
}

/* -------------------------------------------------------------------- HAR */

const HAR_SUBJECT: SubjectId = "har";

function harPairs(list: unknown): Array<[string, string]> {
  if (!Array.isArray(list)) return [];
  const out: Array<[string, string]> = [];
  for (const item of list) {
    if (!isRecord(item) || typeof item.name !== "string" || item.name.startsWith(":")) continue;
    out.push([item.name.toLowerCase(), typeof item.value === "string" ? item.value : String(item.value ?? "")]);
  }
  return out;
}

function harText(holder: unknown): Buffer {
  if (!isRecord(holder) || typeof holder.text !== "string") return Buffer.alloc(0);
  return holder.encoding === "base64" ? Buffer.from(holder.text, "base64") : Buffer.from(holder.text, "utf8");
}

/**
 * The entries of a HAR 1.2 document (a browser export, a proxy capture, `lockstep record`) as
 * records of subject "har". Only what replay needs is read: the request line, the bodies, the
 * response status and headers. An entry without a usable URL or status is skipped.
 */
export function harRecords(document: unknown): EvidenceRecord[] {
  if (!isRecord(document) || !isRecord(document.log) || !Array.isArray(document.log.entries)) throw new Error("not a HAR document (log.entries)");
  const out: EvidenceRecord[] = [];
  document.log.entries.forEach((entry: unknown, index: number) => {
    if (!isRecord(entry) || !isRecord(entry.request) || !isRecord(entry.response)) return;
    const url = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*([^?#]*)(?:\?([^#]*))?/i.exec(typeof entry.request.url === "string" ? entry.request.url : "");
    const status = entry.response.status;
    if (!url || typeof entry.request.method !== "string" || typeof status !== "number" || !Number.isInteger(status) || status < 100 || status > 599) return;
    const requestBody = harText(entry.request.postData);
    const responseBody = harText(entry.response.content);
    const exchange: Exchange = {
      seq: index,
      attempt: 0,
      stepIndex: -1,
      request: {
        method: entry.request.method.toUpperCase(),
        path: url[1] || "/",
        query: url[2] ?? "",
        headers: harPairs(entry.request.headers),
        bodyBase64: requestBody.toString("base64"),
        bodyBytes: requestBody.length,
        httpVersion: "1.1",
      },
      response: { status, headers: harPairs(entry.response.headers), bodyBase64: responseBody.toString("base64"), bodyBytes: responseBody.length },
      clientAborted: false,
      startedMs: 0,
      durationMs: typeof entry.time === "number" ? entry.time : 0,
    };
    out.push({ exchange, subject: HAR_SUBJECT, callId: `har-${index}`, admitted: true });
  });
  return out;
}

/** The records behind a replay spec: `<dir>/exchanges.ndjson`, an .ndjson file, or a HAR file. */
export function readRecording(from: string): EvidenceRecord[] {
  if (!existsSync(from)) throw new Error(`${from}: no such run directory or recording`);
  if (statSync(from).isDirectory()) {
    const file = join(from, EXCHANGES_FILE);
    if (!existsSync(file)) throw new Error(`${from}: no ${EXCHANGES_FILE} in this run directory`);
    return readExchanges(file);
  }
  const text = readFileSync(from, "utf8");
  if (/^\s*\{\s*"log"\s*:/.test(text) || from.toLowerCase().endsWith(".har")) {
    let document: unknown;
    try {
      document = JSON.parse(text) as unknown;
    } catch {
      throw new Error(`${from}: not JSON`);
    }
    return harRecords(document);
  }
  return readExchanges(from);
}

/* ------------------------------------------------------------ fingerprint */

export interface ReplayFingerprint {
  strict: string;
  loose: string;
  /** The routed template, or the path itself when the contract has no operation for it. */
  template: string;
}

const sha256 = (text: string | Uint8Array): string => createHash("sha256").update(text).digest("hex");

const byPair = (a: readonly [string, string], b: readonly [string, string]): number => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);

/**
 * Pure. A credential placeholder is random per run, so every placeholder in the query and the
 * body is read as the bare prefix: a run recorded against a live API replays under a new one.
 */
export function replayFingerprint(contract: Contract, request: Pick<WireRequest, "method" | "path" | "query" | "bodyBase64">): ReplayFingerprint {
  const placeholder = new RegExp(PLACEHOLDER_SOURCE, "g");
  const method = request.method.toUpperCase();
  const match = contract.route(method, request.path);
  const template = match.kind === "match" ? match.template : request.path.replace(/\/+$/, "") || "/";
  const values = match.kind === "match" ? Object.entries(match.params).map(([name, value]): [string, string] => [name, value]).sort(byPair) : [];
  const query = queryPairs(request.query)
    .map(([name, value]): [string, string] => [name, value.replace(placeholder, PLACEHOLDER_PREFIX)])
    .sort(byPair);
  const body = Buffer.from(request.bodyBase64, "base64");
  // latin1 keeps every byte, so a body without a placeholder hashes as its own bytes.
  const bodyHash = sha256(Buffer.from(body.toString("latin1").replace(placeholder, PLACEHOLDER_PREFIX), "latin1"));
  return {
    strict: sha256(JSON.stringify([method, template, values, query, bodyHash])),
    loose: sha256(JSON.stringify([method, template, query])),
    template,
  };
}

/* ----------------------------------------------------------------- target */

export interface ReplayMiss {
  subject: SubjectId;
  method: string;
  path: string;
  template: string;
  fingerprint: string;
}

export interface ReplayTarget extends Target {
  /** How many recorded answers are indexed. */
  readonly size: number;
  /** Every request that found no recorded answer, in arrival order. */
  misses(): ReplayMiss[];
}

/** Headers of a recorded answer that the recording server writes itself, or that belong to the first connection. */
const REPLAY_DROP: ReadonlySet<string> = new Set(["content-length", "connection", "keep-alive", "transfer-encoding", "date"]);

function respondOf(response: WireResponse): Respond {
  const headers: Record<string, string | string[]> = {};
  for (const [rawName, value] of response.headers) {
    const name = rawName.toLowerCase();
    if (REPLAY_DROP.has(name) || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) continue;
    const held = headers[name];
    headers[name] = held === undefined ? value : Array.isArray(held) ? [...held, value] : [held, value];
  }
  return { status: response.status, headers, ...(response.bodyBase64 ? { body: { base64: response.bodyBase64 } } : {}) };
}

interface Slot {
  /** Answers in recorded order, per subject and for everyone. */
  bySubject: Map<SubjectId, Respond[]>;
  all: Respond[];
  /** How many times each list has been served. */
  served: Map<string, number>;
}

/**
 * Deterministic and not writable. The n-th time a call sends a request, it gets the n-th answer
 * the same call of the same subject recorded for it (the last one again after that), whatever
 * order the calls ended in. A request with no such recorded call falls back to the subject: the
 * n-th time a subject sends it outside its recorded calls, it gets the n-th answer that subject
 * recorded for it; a subject the recording does not know gets the answers of all subjects in
 * recorded order. Records with no response, and 599 answers the proxy wrote itself, are not
 * indexed. Throws when the recording cannot be read.
 */
export function replayTarget(spec: Extract<TargetSpec, { kind: "replay" }>, contract: Contract): ReplayTarget {
  const strict = new Map<string, Slot>();
  const loose = new Map<string, Slot>();
  /** By subject, callId and strict fingerprint: one call's answers, in the order the call received them. */
  const byCall = new Map<string, { answers: Respond[]; served: number }>();
  const callKey = (subject: SubjectId, callId: string, print: string): string => JSON.stringify([subject, callId, print]);
  let size = 0;
  const put = (index: Map<string, Slot>, key: string, subject: SubjectId, answer: Respond): void => {
    let slot = index.get(key);
    if (!slot) {
      slot = { bySubject: new Map(), all: [], served: new Map() };
      index.set(key, slot);
    }
    slot.all.push(answer);
    const own = slot.bySubject.get(subject);
    if (own) own.push(answer);
    else slot.bySubject.set(subject, [answer]);
  };
  for (const record of readRecording(spec.from)) {
    const response = record.exchange.response;
    if (!response || refusedReason(record.exchange) !== undefined) continue;
    const print = replayFingerprint(contract, record.exchange.request);
    const answer = respondOf(response);
    put(strict, print.strict, record.subject, answer);
    put(loose, print.loose, record.subject, answer);
    const key = callKey(record.subject, record.callId, print.strict);
    const call = byCall.get(key);
    if (call) call.answers.push(answer);
    else byCall.set(key, { answers: [answer], served: 0 });
    size += 1;
  }

  const take = (slot: Slot, subject: SubjectId): Respond => {
    const own = slot.bySubject.get(subject);
    const list = own ?? slot.all;
    const counter = own ? `s:${subject}` : "all";
    const n = slot.served.get(counter) ?? 0;
    slot.served.set(counter, n + 1);
    return structuredClone(list[Math.min(n, list.length - 1)]!);
  };

  const missed: ReplayMiss[] = [];
  return {
    spec,
    deterministic: true,
    writable: false,
    responseBlame: "api",
    size,
    async respond(request, info): Promise<Respond> {
      const print = replayFingerprint(contract, request);
      const call = info.window === undefined ? undefined : byCall.get(callKey(info.subject, info.window, print.strict));
      if (call) {
        const n = call.served;
        call.served += 1;
        return structuredClone(call.answers[Math.min(n, call.answers.length - 1)]!);
      }
      const slot = strict.get(print.strict) ?? (spec.strict ? undefined : loose.get(print.loose));
      if (slot) return take(slot, info.subject);
      missed.push({ subject: info.subject, method: request.method.toUpperCase(), path: request.path, template: print.template, fingerprint: print.strict });
      return refusedRespond("replay-miss", `no recorded answer for ${request.method.toUpperCase()} ${print.template}`, { "x-lockstep-fingerprint": print.strict });
    },
    async health() {
      return size > 0 ? { ok: true, detail: `${size} recorded answers from ${spec.from}` } : { ok: false, detail: `${spec.from} holds no recorded answer` };
    },
    async close(): Promise<void> {},
    misses: () => missed.map((miss) => ({ ...miss })),
  };
}
