/**
 * compareVector (design-pr6 5.13): what one call did, against what the vector expects. Returns one line per
 * difference; [] means pass. Reads only the call result (outcome and the recorded wire) and the contract, so a
 * kit and a runtime subject are judged by the same rules.
 */
import { isDeepStrictEqual } from "node:util";
import { errorKindOfStatus, type RuntimeContract } from "../emit/contract.js";
import { isRecord } from "../source/json.js";
import { bodyJson, bodyText, header, type CallResult, type Exchange, type WireRequest } from "../wirekit/index.js";
import { sdkTargetOf, type RequestExpect, type Vector, type VectorExpect, type VectorTarget } from "./types.js";

export interface CompareContext {
  target: VectorTarget;
  contract: RuntimeContract;
  /** The requests of the call's window that reached the second recording server. */
  secondOrigin?: readonly Exchange[];
}

function show(value: unknown): string {
  const text = JSON.stringify(value);
  return text === undefined ? String(value) : text.length > 200 ? `${text.slice(0, 197)}...` : text;
}


/** Every key the expected value gives is equal in the actual one; arrays are equal in length and matched item by item. */
export function subsetMatch(expected: unknown, actual: unknown): boolean {
  if (isRecord(expected)) {
    if (!isRecord(actual)) return false;
    return Object.entries(expected).every(([key, value]) => key in actual && subsetMatch(value, actual[key]));
  }
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length && expected.every((value, index) => subsetMatch(value, actual[index]));
  }
  return isDeepStrictEqual(expected, actual);
}

/** "/^Bearer /" (or "/vopts/i", with RegExp flags) is a pattern; anything else is an exact value. */
const PATTERN = /^\/(.+)\/([dimsuy]*)$/;
function valueMatches(expected: string, actual: string): boolean {
  const pattern = PATTERN.exec(expected);
  if (pattern) return new RegExp(pattern[1]!, pattern[2]).test(actual);
  return expected === actual;
}

function pairsMatch(where: string, expected: Record<string, string | string[] | null>, actual: URLSearchParams, out: string[]): void {
  for (const [name, want] of Object.entries(expected)) {
    const got = actual.getAll(name);
    if (want === null) {
      if (got.length) out.push(`${where} ${name} must be absent, got ${show(got)}`);
    } else if (typeof want === "string") {
      if (got.length !== 1 || got[0] !== want) out.push(`${where} ${name}: expected ${show(want)}, got ${got.length ? show(got.length === 1 ? got[0] : got) : "nothing"}`);
    } else if (!isDeepStrictEqual([...got].sort(), [...want].sort())) {
      out.push(`${where} ${name}: expected ${show(want)}, got ${show(got)}`);
    }
  }
}

interface Part { name?: string; filename?: string; contentType?: string; text: string; bytes: number }

/** The parts of a multipart/form-data body, by the boundary its content type names. */
function multipartParts(request: WireRequest): Part[] | undefined {
  const type = header(request, "content-type") ?? "";
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(type);
  const mark = boundary?.[1] ?? boundary?.[2];
  if (!mark) return undefined;
  const body = Buffer.from(request.bodyBase64, "base64");
  const delimiter = Buffer.from(`--${mark}`);
  const parts: Part[] = [];
  let at = body.indexOf(delimiter);
  while (at !== -1) {
    const start = at + delimiter.length;
    if (body.subarray(start, start + 2).toString() === "--") break;
    const next = body.indexOf(delimiter, start);
    if (next === -1) break;
    // Each part: CRLF, headers, CRLF CRLF, content, CRLF before the next delimiter.
    const chunk = body.subarray(start + 2, next - 2);
    const split = chunk.indexOf("\r\n\r\n");
    const head = split === -1 ? chunk.toString() : chunk.subarray(0, split).toString();
    const content = split === -1 ? Buffer.alloc(0) : chunk.subarray(split + 4);
    const disposition = /content-disposition:([^\r\n]*)/i.exec(head)?.[1] ?? "";
    const contentType = /content-type:\s*([^\r\n]*)/i.exec(head)?.[1]?.trim();
    const name = /\bname="([^"]*)"/.exec(disposition)?.[1];
    const filename = /\bfilename="([^"]*)"/.exec(disposition)?.[1];
    parts.push({ ...(name !== undefined ? { name } : {}), ...(filename !== undefined ? { filename } : {}), ...(contentType ? { contentType } : {}), text: content.toString("utf8"), bytes: content.length });
    at = next;
  }
  return parts;
}

function compareBody(where: string, expected: NonNullable<RequestExpect["body"]>, request: WireRequest, out: string[]): void {
  if ("empty" in expected) {
    if (request.bodyBytes !== 0) out.push(`${where} body must be empty, got ${request.bodyBytes} bytes`);
  } else if ("json" in expected) {
    const parsed = bodyJson(request);
    if (!parsed.ok) out.push(`${where} body is not JSON: ${show(bodyText(request))}`);
    else if (!isDeepStrictEqual(parsed.value, expected.json)) out.push(`${where} body: expected ${show(expected.json)}, got ${show(parsed.value)}`);
  } else if ("text" in expected) {
    const text = bodyText(request);
    if (text !== expected.text) out.push(`${where} body: expected ${show(expected.text)}, got ${show(text)}`);
  } else if ("form" in expected) {
    pairsMatch(`${where} form field`, expected.form, new URLSearchParams(bodyText(request)), out);
  } else {
    const parts = multipartParts(request);
    if (!parts) {
      out.push(`${where} body is not multipart (content-type ${show(header(request, "content-type"))})`);
      return;
    }
    if (parts.length !== expected.multipart.length) out.push(`${where} multipart: expected ${expected.multipart.length} parts, got ${parts.length}`);
    expected.multipart.forEach((want, index) => {
      const got = parts[index];
      if (!got) return;
      for (const field of ["name", "filename", "contentType", "text", "bytes"] as const) {
        if (want[field] !== undefined && want[field] !== got[field]) out.push(`${where} multipart part ${index} ${field}: expected ${show(want[field])}, got ${show(got[field])}`);
      }
    });
  }
}

function compareRequest(index: number, expected: RequestExpect, request: WireRequest, out: string[]): void {
  const where = `request ${index}`;
  if (expected.method !== undefined && request.method !== expected.method.toUpperCase()) out.push(`${where} method: expected ${expected.method}, got ${request.method}`);
  if (expected.path !== undefined && request.path !== expected.path) out.push(`${where} path: expected ${expected.path}, got ${request.path}`);
  if (expected.query) pairsMatch(`${where} query`, expected.query, new URLSearchParams(request.query), out);
  for (const [name, want] of Object.entries(expected.headers ?? {})) {
    const got = header(request, name);
    if (want === null) {
      if (got !== undefined) out.push(`${where} header ${name} must be absent, got ${show(got)}`);
    } else if (got === undefined) out.push(`${where} header ${name}: expected ${show(want)}, got nothing`);
    else if (!valueMatches(want, got)) out.push(`${where} header ${name}: expected ${show(want)}, got ${show(got)}`);
  }
  if (expected.body) compareBody(where, expected.body, request, out);
}

/** The base64 bytes a value carries: jsonSafe's { base64 } for a Uint8Array, a host's { bytesBase64 }, or a plain string. */
function bytesOf(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (isRecord(value)) {
    if (typeof value.base64 === "string") return value.base64;
    if (typeof value.bytesBase64 === "string") return value.bytesBase64;
  }
  return undefined;
}

/** The last segment of a class name as a host reports it (`*harbor.APIError`, `harbor._errors.NotFoundError`). */
function bareName(name: string): string {
  return name.replace(/^\*/, "").split(".").pop() ?? name;
}

function compareError(expected: NonNullable<VectorExpect["error"]>, result: CallResult, context: CompareContext, out: string[]): void {
  const outcome = result.outcome;
  if (outcome.kind !== "error") {
    out.push(`expected a ${expected.kind} error, got a value ${show(outcome.value)}`);
    return;
  }
  const error = outcome.error;
  if (!error.isSdkError) {
    out.push(`the host failed before the SDK answered: ${error.className}: ${error.message}`);
    return;
  }
  const sdk = sdkTargetOf(context.target);
  const name = context.contract.errors.names[expected.kind]?.[sdk];
  const got = bareName(error.className);
  // Go has one API error type and predicates: the kind is the one the status maps to.
  const goApiError = sdk === "go" && got === "APIError" && error.status !== undefined && errorKindOfStatus(context.contract, error.status) === expected.kind;
  // A Go kit classifies its errors with KindOf; the predicate the contract names (IsTimeout) reads the same kind.
  const goKind = sdk === "go" && error.kind === expected.kind;
  if (got !== name && !goApiError && !goKind) out.push(`error kind ${expected.kind}: expected ${name ?? "a mapped class"}, got ${error.className}${error.status !== undefined ? ` (status ${error.status})` : ""}`);
  const at = (expected as { at?: unknown }).at;
  if (at !== undefined && (error.at ?? "call") !== at) out.push(`error raised at: expected ${show(at)}, got ${show(error.at ?? "call")}`);
  if (expected.status !== undefined && error.status !== expected.status) out.push(`error status: expected ${expected.status}, got ${show(error.status)}`);
  if (expected.code !== undefined && error.code !== expected.code) out.push(`error code: expected ${show(expected.code)}, got ${show(error.code)}`);
  if (expected.requestId !== undefined && error.requestId !== expected.requestId) out.push(`error request id: expected ${show(expected.requestId)}, got ${show(error.requestId)}`);
  if (expected.retryable !== undefined && error.retryable !== expected.retryable) out.push(`error retryable: expected ${expected.retryable}, got ${show(error.retryable)}`);
  for (const text of expected.messageIncludes ?? []) if (!error.message.includes(text)) out.push(`error message must include ${show(text)}: ${show(error.message)}`);
  for (const text of expected.messageExcludes ?? []) if (error.message.includes(text)) out.push(`error message must not include ${show(text)}`);
}

function compareResult(expected: NonNullable<VectorExpect["result"]>, result: CallResult, out: string[]): void {
  const outcome = result.outcome;
  if (outcome.kind !== "value") {
    out.push(`expected a value, got ${outcome.error.className}: ${outcome.error.message}`);
    return;
  }
  if (expected.value !== undefined && !subsetMatch(expected.value, outcome.value)) out.push(`value: expected ${show(expected.value)} within ${show(outcome.value)}`);
  if (expected.items !== undefined && !subsetMatch(expected.items, outcome.items ?? [])) out.push(`items: expected ${show(expected.items)}, got ${show(outcome.items ?? [])}`);
  if (expected.itemCount !== undefined && (outcome.items?.length ?? 0) !== expected.itemCount) out.push(`item count: expected ${expected.itemCount}, got ${outcome.items?.length ?? 0}`);
  // A host that does not count pages: every request of an iterate window is one page.
  const pages = outcome.pages ?? result.wire.length;
  if (expected.pages !== undefined && pages !== expected.pages) out.push(`pages: expected ${expected.pages}, got ${pages}`);
  if (expected.chunks !== undefined && !subsetMatch(expected.chunks, outcome.chunks ?? [])) out.push(`chunks: expected ${show(expected.chunks)}, got ${show(outcome.chunks ?? [])}`);
  if (expected.chunkCount !== undefined && (outcome.chunks?.length ?? 0) !== expected.chunkCount) out.push(`chunk count: expected ${expected.chunkCount}, got ${outcome.chunks?.length ?? 0}`);
  if (expected.bytesBase64 !== undefined) {
    const got = bytesOf(outcome.value);
    if (got !== expected.bytesBase64) out.push(`bytes: expected base64 ${show(expected.bytesBase64)}, got ${show(got ?? outcome.value)}`);
  }
  const proposed = expected as ProposedResult;
  if (proposed.requestId !== undefined && outcome.requestId !== proposed.requestId) out.push(`request id: expected ${show(proposed.requestId)}, got ${show(outcome.requestId)}`);
  if (proposed.requestIds !== undefined) {
    // Concurrent copies finish in any order: the ids are compared as a set.
    const got = [...(outcome.requestIds ?? [])].sort();
    if (!isDeepStrictEqual(got, [...proposed.requestIds].sort())) out.push(`request ids: expected ${show(proposed.requestIds)}, got ${show(outcome.requestIds ?? [])}`);
  }
  if (proposed.warnings !== undefined) compareWarnings(proposed.warnings, outcome.warnings ?? [], out);
}

/** Proposed result fields (design-pr6 v-a) the vector types do not list yet; see unsupportedFields. */
interface ProposedResult {
  requestId?: string;
  requestIds?: string[];
  warnings?: { count?: number; includes?: string[] };
}

/** The warnings every call of the window logged: their number, and each text found in at least one of them. */
function compareWarnings(expected: NonNullable<ProposedResult["warnings"]>, got: readonly string[], out: string[]): void {
  if (expected.count !== undefined && got.length !== expected.count) out.push(`warnings: expected ${expected.count}, got ${got.length} ${show(got)}`);
  for (const text of expected.includes ?? []) {
    if (!got.some((line) => line.includes(text))) out.push(`warnings: none includes ${show(text)}: ${show(got)}`);
  }
}

const SUPPORTED: Record<string, ReadonlySet<string>> = {
  call: new Set(["args", "mode", "limit", "options", "then", "via", "abortAfterMs", "concurrent"]),
  "call.then": new Set(["args", "mode", "options", "via"]),
  "call.options": new Set(["idempotencyKey", "maxRetries", "timeoutMs", "headers", "query"]),
  client: new Set(["credentials", "env", "options", "derive"]),
  "expect.result": new Set(["value", "items", "itemCount", "pages", "chunks", "chunkCount", "bytesBase64", "requestId", "requestIds", "warnings"]),
  "expect.error": new Set(["kind", "status", "code", "requestId", "retryable", "messageIncludes", "messageExcludes", "at"]),
};

/**
 * The fields of a vector the runner and the hosts cannot act on yet (a proposed `call.then`, a `result.requestId`).
 * The loader accepts them so the catalog loads; the run fails such a vector with this list instead of judging it
 * on the fields it does understand, so an unchecked expectation never passes by being ignored.
 */
export function unsupportedFields(vector: Vector, expect: VectorExpect): string[] {
  const out: string[] = [];
  const check = (where: string, value: unknown): void => {
    if (!isRecord(value)) return;
    for (const key of Object.keys(value)) if (!SUPPORTED[where]!.has(key)) out.push(`${where}.${key}`);
  };
  check("call", vector.call);
  check("call.options", vector.call.options);
  const then = (vector.call as { then?: unknown }).then;
  if (then !== undefined && !Array.isArray(then)) out.push("call.then (not a list)");
  for (const next of Array.isArray(then) ? then : []) {
    check("call.then", next);
    if (isRecord(next)) check("call.options", next.options);
  }
  // A header value is a string, or null to remove a header the client would send.
  for (const [name, value] of Object.entries(vector.call.options?.headers ?? {})) if (typeof value !== "string" && value !== null) out.push(`call.options.headers.${name} (${show(value)})`);
  check("client", vector.client);
  check("expect.result", expect.result);
  check("expect.error", expect.error);
  return out;
}

export function compareVector(_vector: Vector, expect: VectorExpect, actual: CallResult, context: CompareContext): string[] {
  const out: string[] = [];
  const wire = actual.wire;
  if (expect.attempts !== undefined && wire.length !== expect.attempts) out.push(`attempts: expected ${expect.attempts}, got ${wire.length}`);
  (expect.requests ?? []).forEach((request, index) => {
    const exchange = wire[index];
    if (!exchange) out.push(`request ${index}: expected one, the call sent ${wire.length}`);
    else compareRequest(index, request, exchange.request, out);
  });
  if (expect.result) compareResult(expect.result, actual, out);
  if (expect.error) compareError(expect.error, actual, context, out);
  else if (!expect.result && actual.outcome.kind === "error" && !actual.outcome.error.isSdkError) {
    out.push(`the host failed: ${actual.outcome.error.className}: ${actual.outcome.error.message}`);
  }
  if (expect.timing) {
    if (expect.timing.minMs !== undefined && actual.ms < expect.timing.minMs) out.push(`timing: the call took ${actual.ms} ms, expected at least ${expect.timing.minMs}`);
    if (expect.timing.maxMs !== undefined && actual.ms > expect.timing.maxMs) out.push(`timing: the call took ${actual.ms} ms, expected at most ${expect.timing.maxMs}`);
  }
  if (expect.sameHeaderAcrossAttempts) {
    const { name, pattern } = expect.sameHeaderAcrossAttempts;
    const values = wire.map((exchange) => header(exchange.request, name));
    if (!values.length) out.push(`header ${name}: no attempt was sent`);
    else if (values.some((value) => value === undefined)) out.push(`header ${name} is missing on attempt ${values.findIndex((value) => value === undefined)}`);
    else {
      if (new Set(values).size !== 1) out.push(`header ${name} differs across attempts: ${show(values)}`);
      if (pattern !== undefined && !new RegExp(pattern).test(values[0]!)) out.push(`header ${name} ${show(values[0])} does not match /${pattern}/`);
    }
  }
  if (expect.secondOriginRequests !== undefined) {
    const count = context.secondOrigin?.length ?? 0;
    if (count !== expect.secondOriginRequests) out.push(`second origin: expected ${expect.secondOriginRequests} requests, got ${count}`);
  }
  return out;
}
