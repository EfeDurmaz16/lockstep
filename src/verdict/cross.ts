/**
 * The cross-SDK table of a `check --published` run: the same call (same case, same input, same
 * scripted answers) made through every published subject, and where the subjects differ from each
 * other on it. Read from the run directory, after the verdict, so it states only what the wire and
 * the returned values show.
 *
 * What is compared, per call that every subject ran:
 *  - request: method, path, each query value, each header the spec names for the operation (and
 *    content-type, authorization), each body field. A field is "absent" or its value; absent and
 *    null are two different requests.
 *  - attempts: how many requests the call sent, and the wait before each retry (to 0.5 s).
 *  - outcome: a value or an error; for an error its status and whether its body was kept.
 *  - value: each field of the returned value.
 *
 * What is normalized away first, because it is representation and not behavior (DECISIONS.md
 * 2026-12-01): key order of objects and query pairs, header name case, percent-encoding of a path or
 * query value (`%20` and `+` read as one space in a query), headers the spec does not name (user
 * agents, SDK telemetry, run tags), a returned key's case and separators (`createdAt`, `created_at`),
 * null against absent in a returned value (a caller reading the field gets no value either way), and
 * a date-time with an offset written in two spellings of one instant (`Z` and `+00:00`), sent or returned.
 *
 * Which side matches the spec: for a request field, a subject whose own call drew a request finding
 * naming that field differs from the spec, and one with no request finding on the call matches it;
 * for a value field, the subject whose value equals the answer on the wire matches. When neither
 * subject is blamed the spec allows both, and the row says so.
 */
import type { Contract } from "../contract/types.js";
import type { OperationKey } from "../match/key.js";
import { callKey, type RunData } from "../engine/evidence.js";
import type { CallRow, EvidenceRecord } from "../engine/types.js";
import type { Finding } from "../findings/types.js";
import type { SubjectId } from "../subjects/types.js";
import type { Outcome } from "../wirekit/protocol.js";

export type CrossKind = "request" | "attempts" | "outcome" | "value";
export type SpecSide = "matches" | "differs" | "unclear";

export interface CrossRow {
  /** The shared call id: "case:<id>", "flow:<id>#<step>", "fault:<key>#<name>". */
  call: string;
  operationKey: string;
  kind: CrossKind;
  /** "body/note", "query/limit", "header/idempotency-key", "path", "attempts", "outcome", "value/items/0/amount". */
  field: string;
  /** Per subject, the value as text: "absent", "null", or JSON. */
  values: Record<SubjectId, string>;
  /** What the control sent or the wire answered, when there is one to compare with. */
  reference?: string;
  spec: Record<SubjectId, SpecSide>;
  /** Codes of the findings on that subject's call that name the field. */
  findings: Record<SubjectId, string[]>;
  /** True when no subject is blamed for the difference: the spec allows each value. */
  specAllowsBoth: boolean;
}

export interface CrossSummaryRow {
  kind: CrossKind;
  /** The field with array indexes and case ids taken out: "body/note", "value/data/[]/id". */
  field: string;
  calls: number;
  /** Subjects that differ from the spec on it, by how many calls. */
  blamed: Record<SubjectId, number>;
  specAllowsBoth: number;
  example: { call: string; values: Record<SubjectId, string> };
}

export interface CrossTable {
  schema: "lockstep.cross/v1";
  subjects: SubjectId[];
  /** Calls every subject ran. */
  compared: number;
  /** Of those, calls where the subjects agree on everything compared. */
  same: number;
  /** Calls one subject made and another could not (not provable): never compared. */
  notCompared: number;
  /** Compared calls whose inputs differ by subject (a flow step fed by an earlier answer): their requests are not compared. */
  inputsDiffer: number;
  rows: CrossRow[];
  summary: CrossSummaryRow[];
}

/** Headers compared whether or not the operation declares them. */
const ALWAYS_HEADERS = new Set(["content-type", "authorization"]);
/** The rows a table keeps in full; the summary counts every row. */
export const CROSS_ROW_LIMIT = 2_000;

type Flat = Map<string, string>;

function text(value: unknown): string {
  return value === undefined ? "absent" : JSON.stringify(value);
}

function decode(base64: string): string {
  return Buffer.from(base64, "base64").toString("utf8");
}

function json(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every leaf of a JSON value under a prefix, by pointer-like path; an empty object or array is a leaf. */
function flatten(value: unknown, prefix: string, out: Flat, options: { keys?: (key: string) => string; dropNull?: boolean } = {}): Flat {
  if (Array.isArray(value)) {
    if (value.length === 0) out.set(prefix, "[]");
    value.forEach((item, index) => flatten(item, `${prefix}/${index}`, out, options));
  } else if (isRecord(value)) {
    const keys = Object.keys(value);
    if (keys.length === 0) out.set(prefix, "{}");
    for (const key of keys) {
      if (options.dropNull && value[key] === null) continue;
      flatten(value[key], `${prefix}/${options.keys ? options.keys(key) : key}`, out, options);
    }
  } else if (!(options.dropNull && value === null)) {
    out.set(prefix, text(value));
  }
  return out;
}

function percentDecoded(value: string, plusIsSpace: boolean): string {
  const spaced = plusIsSpace ? value.replace(/\+/g, " ") : value;
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced;
  }
}

/** The request as the fields that are compared. */
function requestFields(record: EvidenceRecord, named: ReadonlySet<string>): Flat {
  const request = record.exchange.request;
  const out: Flat = new Map();
  out.set("method", JSON.stringify(request.method.toUpperCase()));
  out.set("path", JSON.stringify(request.path.split("/").map((segment) => percentDecoded(segment, false)).join("/")));
  const pairs = request.query ? request.query.split("&").filter(Boolean) : [];
  const byKey = new Map<string, string[]>();
  for (const pair of pairs) {
    const at = pair.indexOf("=");
    const key = percentDecoded(at < 0 ? pair : pair.slice(0, at), true);
    const value = at < 0 ? "" : percentDecoded(pair.slice(at + 1), true);
    byKey.set(key, [...(byKey.get(key) ?? []), value]);
  }
  for (const [key, values] of byKey) out.set(`query/${key}`, JSON.stringify(values.length === 1 ? values[0] : values));
  const headers = new Map<string, string[]>();
  for (const [name, value] of request.headers) {
    const lower = name.toLowerCase();
    if (!named.has(lower) && !ALWAYS_HEADERS.has(lower)) continue;
    headers.set(lower, [...(headers.get(lower) ?? []), value]);
  }
  for (const [name, values] of headers) {
    // A media type's parameters (charset, a multipart boundary) are representation.
    const shown = name === "content-type" ? values.map((value) => value.split(";")[0]!.trim().toLowerCase()) : values;
    out.set(`header/${name}`, JSON.stringify(shown.join(", ")));
  }
  if (request.bodyBase64) {
    const raw = decode(request.bodyBase64);
    const type = (headers.get("content-type")?.[0] ?? "").toLowerCase();
    const parsed = type.includes("json") || /^[[{]/.test(raw.trim()) ? json(raw) : undefined;
    if (parsed !== undefined) flatten(parsed, "body", out);
    else if (type.includes("x-www-form-urlencoded")) {
      for (const pair of raw.split("&").filter(Boolean)) {
        const at = pair.indexOf("=");
        out.set(`body/${percentDecoded(at < 0 ? pair : pair.slice(0, at), true)}`, JSON.stringify(at < 0 ? "" : percentDecoded(pair.slice(at + 1), true)));
      }
    } else if (type.includes("multipart/")) {
      // Parts by name; the boundary is representation.
      for (const part of raw.split(/\r?\n--[^\r\n]*/)) {
        const name = /name="([^"]*)"/.exec(part)?.[1];
        if (name === undefined) continue;
        const body = part.split(/\r?\n\r?\n/).slice(1).join("\n\n").replace(/\r?\n$/, "");
        out.set(`body/${name}`, JSON.stringify(body));
      }
    } else out.set("body", JSON.stringify(raw));
  }
  return out;
}

/** "createdAt", "created_at" and "CreatedAt" are one key. */
function keyNormal(key: string): string {
  return key.replace(/[-_\s]/g, "").toLowerCase();
}

const DATE_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i;

/** One instant written two ways is one value. */
function valueNormal(flat: Flat): Flat {
  const out: Flat = new Map();
  for (const [path, value] of flat) {
    const parsed = value.startsWith('"') ? (json(value) as unknown) : undefined;
    if (typeof parsed === "string" && DATE_TIME.test(parsed) && /(Z|[+-]\d{2}:?\d{2})$/i.test(parsed)) {
      const ms = Date.parse(parsed);
      out.set(path, Number.isNaN(ms) ? value : `instant:${new Date(ms).toISOString()}`);
    } else out.set(path, value);
  }
  return out;
}

function outcomeFields(outcome: Outcome | undefined, records: readonly EvidenceRecord[]): { outcome: string; values: Flat } {
  if (!outcome) return { outcome: "not run", values: new Map() };
  if (outcome.kind === "error") {
    if (!outcome.error.isSdkError) return { outcome: `host failure ${outcome.error.className}`, values: new Map() };
    const last = records.at(-1)?.exchange.response;
    const wireBody = last?.bodyBase64 ? decode(last.bodyBase64) : "";
    const kept = outcome.error.bodyBase64 !== undefined && wireBody !== "" && sameJson(decode(outcome.error.bodyBase64), wireBody);
    const status = outcome.error.status ?? "no status";
    return { outcome: `error, status ${status}, body ${wireBody === "" ? "none on the wire" : kept ? "kept" : "lost"}`, values: new Map() };
  }
  const value = outcome.items ?? outcome.value;
  return { outcome: outcome.items ? "items" : "value", values: valueNormal(flatten(value, "value", new Map(), { keys: keyNormal, dropNull: true })) };
}

function sameJson(a: string, b: string): boolean {
  const left = json(a);
  const right = json(b);
  return left !== undefined && right !== undefined ? JSON.stringify(left) === JSON.stringify(right) || deepEqual(left, right) : a === b;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, index) => deepEqual(item, b[index]));
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]));
  }
  return a === b;
}

/** "2 requests, waited 1.0 s" */
function attemptsText(records: readonly EvidenceRecord[]): string {
  const sent = records.filter((record) => record.admitted);
  if (sent.length <= 1) return `${sent.length} request${sent.length === 1 ? "" : "s"}`;
  const waits: string[] = [];
  for (let at = 1; at < sent.length; at += 1) {
    const previous = sent[at - 1]!.exchange;
    const gap = sent[at]!.exchange.startedMs - (previous.startedMs + previous.durationMs);
    waits.push((Math.round(Math.max(0, gap) / 500) * 0.5).toFixed(1));
  }
  return `${sent.length} requests, waited ${waits.join(" + ")} s`;
}

/** Header names an operation declares, lower case. */
function namedHeaders(contract: Contract, key: string): Set<string> {
  const operation = contract.operation(key as OperationKey);
  return new Set((operation?.params ?? []).filter((param) => param.decl.in === "header").map((param) => param.decl.wire.toLowerCase()));
}

/** The last segment of a field, as a finding's anchors or claim would name it. */
function fieldWords(field: string): string[] {
  const parts = field.split("/").filter((part) => part !== "" && !/^\d+$/.test(part));
  const last = parts.at(-1) ?? field;
  return [last, last.toLowerCase()];
}

function findingNames(finding: Finding, field: string): boolean {
  const words = fieldWords(field);
  const haystack = [...(finding.anchors ?? []), finding.claim, ...finding.evidence.map((one) => one.anchor ?? "")].join(" ");
  if (field === "method" || field === "path") return /route|path|method|verb/i.test(`${finding.code} ${finding.kind}`);
  return words.some((word) => word.length > 0 && new RegExp(`(^|[^A-Za-z0-9_])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9_]|$)`).test(haystack));
}

interface SubjectCall {
  row: CallRow;
  records: EvidenceRecord[];
}

/**
 * The table for the subjects named, from a run directory read back and the findings the run gave.
 * The control's request is shown beside each request row, as the spec's own reading of the input.
 */
export function crossTable(data: RunData, findings: readonly Finding[], subjects: readonly SubjectId[], contract: Contract, control = "control"): CrossTable {
  const rows = data.rows.filter((row): row is CallRow => row.kind === "call");
  const bySubject = new Map<string, Map<string, SubjectCall>>();
  for (const row of rows) {
    const calls = bySubject.get(row.subject) ?? new Map<string, SubjectCall>();
    calls.set(row.callId, { row, records: data.records.get(callKey(row.subject, row.callId)) ?? [] });
    bySubject.set(row.subject, calls);
  }
  // Findings by the call they came from: through the exchange they cite.
  // Each subject's proxy session numbers its exchanges from 0: an exchange is found by the finding's subject and its seq.
  const findingSubjectOf = new Map((data.manifest.subjects ?? []).map((spec) => [spec.id, spec.findingSubject]));
  const ownerKey = (source: string, seq: number): string => `${source}\u0000${seq}`;
  const seqOwner = new Map<string, string>();
  for (const [key, records] of data.records) {
    for (const record of records) seqOwner.set(ownerKey(findingSubjectOf.get(record.subject) ?? `sdk:${record.subject}`, record.exchange.seq), key);
  }
  const findingsOf = new Map<string, Finding[]>();
  for (const finding of findings) {
    const owners = new Set(finding.evidence.flatMap((one) => {
      const owner = one.exchange !== undefined ? seqOwner.get(ownerKey(one.source, one.exchange)) : undefined;
      return owner !== undefined ? [owner] : [];
    }));
    for (const owner of owners) findingsOf.set(owner, [...(findingsOf.get(owner) ?? []), finding]);
  }

  const table: CrossTable = { schema: "lockstep.cross/v1", subjects: [...subjects], compared: 0, same: 0, notCompared: 0, inputsDiffer: 0, rows: [], summary: [] };
  const summary = new Map<string, CrossSummaryRow>();
  const callIds = new Set<string>();
  for (const subject of subjects) for (const id of bySubject.get(subject)?.keys() ?? []) callIds.add(id);
  for (const callId of [...callIds].sort()) {
    const calls = subjects.map((subject) => bySubject.get(subject)?.get(callId));
    if (calls.some((call) => call === undefined || call.row.result.kind !== "ran")) {
      if (calls.some((call) => call?.row.result.kind === "ran")) table.notCompared += 1;
      continue;
    }
    table.compared += 1;
    const ran = calls as SubjectCall[];
    const operationKey = ran[0]!.row.call.operationKey;
    const named = namedHeaders(contract, operationKey);
    const own = (index: number): Finding[] => findingsOf.get(callKey(subjects[index]!, callId)) ?? [];
    let differs = false;
    const perCall = new Map<string, { kind: CrossKind; field: string; allows: boolean; blamed: Set<string>; values: Record<SubjectId, string> }>();
    const add = (kind: CrossKind, field: string, values: string[], reference: string | undefined, side: (index: number) => SpecSide, codes: (index: number) => string[]): void => {
      const spec: Record<string, SpecSide> = {};
      const codesBy: Record<string, string[]> = {};
      subjects.forEach((subject, index) => {
        spec[subject] = side(index);
        codesBy[subject] = codes(index);
      });
      const allows = Object.values(spec).every((one) => one === "matches");
      const row: CrossRow = { call: callId, operationKey, kind, field, values: Object.fromEntries(subjects.map((subject, index) => [subject, values[index]!])), ...(reference !== undefined ? { reference } : {}), spec, findings: codesBy, specAllowsBoth: allows };
      if (table.rows.length < CROSS_ROW_LIMIT) table.rows.push(row);
      const general = field.replace(/\/\d+(?=\/|$)/g, "/[]");
      const key = `${kind}|${general}`;
      differs = true;
      // Counted per call: two indexes of one array that differ are one call that differs on that field.
      const mine = perCall.get(key) ?? { kind, field: general, allows: true, blamed: new Set<string>(), values: row.values };
      mine.allows &&= allows;
      for (const [subject, one] of Object.entries(spec)) if (one === "differs") mine.blamed.add(subject);
      perCall.set(key, mine);
    };

    // The request: the first attempt of each subject, beside the control's. A flow step whose input took a value
    // from an earlier answer can hold another id on each subject; its request is then not compared, only what follows.
    const inputs = ran.map((call) => JSON.stringify(call.row.call.input));
    const sameInput = inputs.every((one) => one === inputs[0]);
    if (!sameInput) table.inputsDiffer += 1;
    const firsts = ran.map((call) => call.records.find((record) => record.admitted) ?? call.records[0]);
    if (sameInput && firsts.every((record) => record !== undefined)) {
      const fields = firsts.map((record) => valueNormal(requestFields(record!, named)));
      const controlCall = bySubject.get(control)?.get(callId);
      const controlFirst = controlCall?.records.find((record) => record.admitted);
      const reference = controlFirst ? valueNormal(requestFields(controlFirst, named)) : undefined;
      const keys = new Set(fields.flatMap((one) => [...one.keys()]));
      for (const field of [...keys].sort()) {
        const values = fields.map((one) => one.get(field) ?? "absent");
        if (values.every((value) => value === values[0])) continue;
        const naming = (index: number): Finding[] => own(index).filter((finding) => findingNames(finding, field) && finding.code.startsWith("LS-REQ"));
        const side = (index: number): SpecSide => {
          if (naming(index).length > 0) return "differs";
          return own(index).some((finding) => finding.code.startsWith("LS-REQ")) ? "unclear" : "matches";
        };
        add("request", field, values, reference ? (reference.get(field) ?? "absent") : undefined, side, (index) => naming(index).map((finding) => finding.code));
      }
    }
    if (ran.some((call) => call.records.length === 0) && !ran.every((call) => call.records.length === 0)) {
      const values = ran.map((call) => (call.records.length === 0 ? "no request" : "sent"));
      add("request", "sent", values, undefined, (index) => (own(index).some((finding) => finding.code === "LS-REQ-NOT-SENT") ? "differs" : "matches"), (index) => own(index).filter((finding) => finding.code === "LS-REQ-NOT-SENT").map((finding) => finding.code));
    }

    // Attempts: how many, and the waits between them.
    const attempts = ran.map((call) => attemptsText(call.records));
    // A subject that sent nothing is the "sent" row's; its attempts say nothing more. A page walk asks as many
    // pages as its own answers held, so walks are compared only when every subject was served the same pages.
    const pagesOf = (call: SubjectCall): string => call.records.map((record) => `${record.exchange.response?.status}:${record.exchange.response?.bodyBase64 ?? ""}`).join("|");
    const walked = ran.some((call) => call.row.call.mode === "iterate");
    const samePages = !walked || ran.every((call) => pagesOf(call) === pagesOf(ran[0]!));
    if (!attempts.every((value) => value === attempts[0]) && ran.every((call) => call.records.length > 0) && samePages) {
      const naming = (index: number): string[] => own(index).filter((finding) => finding.code.startsWith("LS-ATT") || /retr|attempt/i.test(finding.kind)).map((finding) => finding.code);
      add("attempts", "attempts", attempts, undefined, (index) => (naming(index).length > 0 ? "differs" : "matches"), naming);
    }

    // The outcome, then each returned field, against the last answer on each subject's own wire.
    const outcomes = ran.map((call) => outcomeFields(call.row.result.kind === "ran" ? call.row.result.outcome : undefined, call.records));
    const kinds = outcomes.map((one) => one.outcome);
    if (!kinds.every((value) => value === kinds[0])) {
      // A different outcome is the subject's when its returned value drew a finding, or when its own request did (the answer followed the request).
      const naming = (index: number): string[] => own(index).filter((finding) => finding.code.startsWith("LS-DEC") || finding.code.startsWith("LS-REQ")).map((finding) => finding.code);
      // An SDK error on an answer the spec calls a success differs from the spec whether or not its finding cites this call.
      const threwOnSuccess = (index: number): boolean => {
        const status = ran[index]!.records.at(-1)?.exchange.response?.status;
        return /^error/.test(kinds[index]!) && status !== undefined && status >= 200 && status < 300;
      };
      add("outcome", "outcome", kinds, undefined, (index) => (naming(index).length > 0 || threwOnSuccess(index) || /lost/.test(kinds[index]!) ? "differs" : "matches"), naming);
    } else if (kinds[0] === "value" || kinds[0] === "items") {
      // What each subject's own wire held: the last answer for one call; for a walk, the rows of every page in order.
      const itemsPath = contract.operation(operationKey as OperationKey)?.node.pagination?.value.itemsPath;
      const wires = ran.map((call, index) => {
        if (kinds[index] === "items") {
          if (!itemsPath) return undefined;
          const rows: unknown[] = [];
          for (const record of call.records) {
            const response = record.exchange.response;
            if (!record.admitted || !response || response.status < 200 || response.status >= 300 || !response.bodyBase64) continue;
            let at: unknown = json(decode(response.bodyBase64));
            for (const step of itemsPath) at = isRecord(at) ? at[String(step)] : Array.isArray(at) && typeof step === "number" ? at[step] : undefined;
            if (Array.isArray(at)) rows.push(...(at as unknown[]));
          }
          return valueNormal(flatten(rows, "value", new Map(), { keys: keyNormal, dropNull: true }));
        }
        const body = call.records.at(-1)?.exchange.response?.bodyBase64;
        const parsed = body ? json(decode(body)) : undefined;
        return parsed === undefined ? undefined : valueNormal(flatten(parsed, "value", new Map(), { keys: keyNormal, dropNull: true }));
      });
      const keys = new Set(outcomes.flatMap((one) => [...one.values.keys()]));
      for (const field of [...keys].sort()) {
        const values = outcomes.map((one) => one.values.get(field) ?? "absent");
        if (values.every((value) => value === values[0])) continue;
        // The answer on each subject's own wire: a value that equals it matches the spec's answer.
        const side = (index: number): SpecSide => {
          const wire = wires[index];
          if (!wire) return "unclear";
          return (wire.get(field) ?? "absent") === values[index] ? "matches" : "differs";
        };
        // Each subject returned what its own wire held: the answers differed (a generated value, another id), not the SDKs.
        if (values.every((_value, index) => side(index) === "matches")) continue;
        const reference = wires[0]?.get(field);
        add("value", field, values, reference ?? (wires[0] ? "absent" : undefined), side, (index) => own(index).filter((finding) => finding.code.startsWith("LS-DEC") && findingNames(finding, field)).map((finding) => finding.code));
      }
    }
    for (const [key, mine] of perCall) {
      const entry = summary.get(key) ?? { kind: mine.kind, field: mine.field, calls: 0, blamed: {}, specAllowsBoth: 0, example: { call: callId, values: mine.values } };
      entry.calls += 1;
      if (mine.allows) entry.specAllowsBoth += 1;
      for (const subject of mine.blamed) entry.blamed[subject] = (entry.blamed[subject] ?? 0) + 1;
      summary.set(key, entry);
    }
    if (!differs) table.same += 1;
  }
  table.summary = [...summary.values()].sort((a, b) => b.calls - a.calls || a.field.localeCompare(b.field));
  return table;
}

/** The table as text for the terminal: the counts, then the most frequent differences. */
export function formatCross(table: CrossTable, limit = 12): string {
  const lines: string[] = [];
  lines.push(`cross-SDK table (${table.subjects.join(" vs ")})`);
  lines.push(`  ${table.compared} calls compared, ${table.same} the same on every subject, ${table.compared - table.same} differ; ${table.notCompared} not compared (a subject could not make the call)`);
  for (const row of table.summary.slice(0, limit)) {
    const blamed = Object.entries(row.blamed).map(([subject, n]) => `${subject} differs from the spec on ${n}`);
    const verdict = blamed.length ? blamed.join(", ") : row.specAllowsBoth === row.calls ? "the spec allows each" : "spec side unclear";
    const example = Object.entries(row.example.values).map(([subject, value]) => `${subject}=${value.length > 60 ? `${value.slice(0, 57)}...` : value}`).join("  ");
    lines.push(`  ${row.kind.padEnd(8)} ${row.field}: ${row.calls} call${row.calls === 1 ? "" : "s"}; ${verdict}`);
    lines.push(`           e.g. ${row.example.call}: ${example}`);
  }
  if (table.summary.length > limit) lines.push(`  and ${table.summary.length - limit} more fields in --json (cross.summary) and the report`);
  return `${lines.join("\n")}\n`;
}
