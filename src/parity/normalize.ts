/**
 * The normal forms parity compares (design-pr7 5.12). Two surfaces agree when their normal forms are equal; every
 * difference that is not one of the named rules below is a difference. There is no free-form ignore list.
 *
 * The wire normal form holds what the contract says about a request: method, path, query, the declared header
 * parameters, the content type, the body, where the credential goes, whether an idempotency key was sent, and how
 * often the request was sent. Transport headers (host, connection, content-length, accept-encoding) and an SDK's
 * own telemetry headers are not part of it: the contract names neither.
 *
 * Named rules:
 * - user-agent:        the user agent differs by design and is not part of the wire form.
 * - header-order:      declared headers are compared by name, in name order.
 * - query-order:       the query is compared as a multiset of pairs, as PR 5's expected request holds it.
 * - query-encoding:    query and form names and values are compared percent-decoded, with `+` read as a space
 *                      (the representation rule of DECISIONS 2026-12-01), so `a%20b` equals `a+b`.
 * - query-default:     a query parameter sent once with exactly the value the spec declares as its default is the
 *                      parameter left out (OpenAPI: the default is what the server assumes when the parameter is
 *                      absent), so `page=1` under `default: 1` equals no `page`. Only a scalar default the operation
 *                      declares counts, only after the strict forms differ, and the cell names the rule
 *                      (queryDefaultsDropped). A name sent more than once (a list) is kept.
 * - idempotency-key:   an idempotency key header is compared as present or absent, never by value.
 * - credential:        the credential is compared by where it goes (bearer, basic, a header, a query, a cookie).
 *                      Where the spec declares none for the operation, it goes where the kit's curl example puts
 *                      it: the kit's own auth fallback, which every surface of the kit shares.
 * - cli-envelope:      the CLI's `{data, next}` page envelope (`{data, complete}` when it walks every page) is
 *                      unwrapped to `data`; an API answer that is only `{data}` is not the envelope.
 * - mcp-envelope:      the MCP tool result is unwrapped to its `result` (the wirekit MCP host does it, in
 *                      src/wirekit/hosts/mcp.ts; this module names the rule).
 * - items:             a paged operation's result is compared as its items: a list, or the list at the
 *                      operation's items path.
 * - printed-items:     an example of a paged operation that returns no value (it printed the items it walked) is
 *                      compared on the wire only.
 * - no-content:        undefined, None, nil and JSON null are one empty result.
 * - number-text:       a number a language prints as 1.0 equals 1: results are compared as decoded JSON, where
 *                      both are the number 1.
 */
import { createHash } from "node:crypto";
import { sameJson } from "../cases/values.js";
import { readPath } from "../cases/serialize.js";
import type { JsonValue } from "../source/json.js";
import type { Exchange, WireRequest } from "../wirekit/exchange.js";
import type { Outcome } from "../wirekit/protocol.js";
import type { ParitySurface } from "./types.js";

export type AuthPlacement = "bearer" | "basic" | { header: string } | { query: string } | { cookie: string } | "none";

export type NormalBody =
  | { json: JsonValue }
  | { form: Array<[string, string]> }
  | { parts: Array<{ name: string; filename?: string; contentType?: string; sha256: string }> }
  | { bytes: number; sha256: string };

export interface NormalWire {
  method: string;
  path: string;
  query: Array<[string, string]>;
  /** Declared header parameters, lower-case names, in name order. */
  headers: Array<[string, string]>;
  contentType?: string;
  body?: NormalBody;
  auth: AuthPlacement;
  idempotencyKey: boolean;
  /** How many requests of the call equal the first one: 1 unless the surface retried. */
  attempts: number;
}

export interface WireContext {
  /** The credential every surface was configured with. */
  credential: string;
  /** Lower-case names of the operation's declared header parameters. */
  headers: readonly string[];
  /** Lower-case name of the operation's idempotency key header. */
  idempotencyHeader: string;
  /** query-default: the operation's query parameters with a declared scalar default, as [wire name, default text]. */
  queryDefaults?: ReadonlyArray<readonly [string, string]>;
}

/** The text a scalar default is sent as, or undefined for a default that is not one string, number or boolean. */
export function defaultText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return String(value);
  return undefined;
}

/**
 * query-default: the wire form without the query pairs that carry their declared default, and the pairs dropped. A
 * pair is dropped only when its name is sent once and its decoded value is the default's text exactly.
 */
export function withoutQueryDefaults(form: NormalWire, defaults: ReadonlyArray<readonly [string, string]>): { form: NormalWire; dropped: Array<[string, string]> } {
  const declared = new Map(defaults.map(([name, text]) => [name, text] as const));
  const dropped: Array<[string, string]> = [];
  const query = form.query.filter(([name, value]) => {
    const text = declared.get(name);
    if (text === undefined || value !== text || form.query.filter(([other]) => other === name).length !== 1) return true;
    dropped.push([name, value]);
    return false;
  });
  return { form: { ...form, query }, dropped };
}

/**
 * The query-default pairs that make two wire forms equal, or undefined when the forms are equal without the rule or
 * still differ with it.
 */
export function queryDefaultsDropped(oracle: NormalWire, other: NormalWire, defaults: ReadonlyArray<readonly [string, string]> | undefined): Array<[string, string]> | undefined {
  if (!defaults?.length || wireDifference(oracle, other) === undefined) return undefined;
  const a = withoutQueryDefaults(oracle, defaults);
  const b = withoutQueryDefaults(other, defaults);
  if (wireDifference(a.form, b.form) !== undefined) return undefined;
  return [...a.dropped, ...b.dropped];
}

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

function pairs(query: string): Array<[string, string]> {
  if (!query) return [];
  return query.split("&").filter(Boolean).map((pair): [string, string] => {
    const at = pair.indexOf("=");
    return at < 0 ? [pair, ""] : [pair.slice(0, at), pair.slice(at + 1)];
  });
}

const byPair = (a: [string, string], b: [string, string]): number => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);

function headerValue(request: WireRequest, name: string): string | undefined {
  const values = request.headers.filter(([key]) => key === name).map(([, value]) => value);
  return values.length ? values.join(", ") : undefined;
}

function decodedPart(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text;
  }
}

function authOf(request: WireRequest, query: Array<[string, string]>, credential: string): AuthPlacement {
  for (const [name, value] of request.headers) {
    if (name === "authorization") {
      if (value === `Bearer ${credential}`) return "bearer";
      if (/^basic /i.test(value) && Buffer.from(value.slice(6).trim(), "base64").toString("utf8").includes(credential)) return "basic";
    }
    if (name === "cookie") {
      const cookie = value.split(";").map((item) => item.trim().split("=")).find(([, item]) => item === credential);
      if (cookie) return { cookie: cookie[0]! };
    } else if (value.includes(credential)) return { header: name };
  }
  const inQuery = query.find(([, value]) => decodedPart(value) === credential);
  return inQuery ? { query: decodedPart(inQuery[0]) } : "none";
}

/**
 * credential: where a kit's curl example puts the credential, as src/examples/render.ts prints it from the kit's
 * auth plan: `-H "Authorization: Bearer $ENV"`, `-u "$ENV"`, `-H 'Name: '"$ENV"`, `name=$ENV` in the URL, or
 * `-b 'name='"$ENV"`. "none" when the line holds no credential.
 */
export function curlAuth(text: string): AuthPlacement {
  if (/-H "Authorization: Bearer \$[A-Za-z_]/.test(text)) return "bearer";
  if (/-u "\$[A-Za-z_]/.test(text)) return "basic";
  const header = /-H '([^:']+): '"\$[A-Za-z_]/.exec(text);
  if (header) return { header: header[1]!.toLowerCase() };
  const cookie = /-b '([^=']+)='"\$[A-Za-z_]/.exec(text);
  if (cookie) return { cookie: cookie[1]! };
  const query = /[?&]([^=&"?]+)=\$[A-Za-z_]/.exec(text);
  if (query) return { query: decodedPart(query[1]!) };
  return "none";
}

/** The parts of a multipart body by the boundary its content type names. */
function multipartParts(type: string, body: Buffer): Array<{ name: string; filename?: string; contentType?: string; sha256: string }> | undefined {
  const mark = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(type);
  const boundary = mark?.[1] ?? mark?.[2]?.trim();
  if (!boundary) return undefined;
  const text = body.toString("latin1");
  const out: Array<{ name: string; filename?: string; contentType?: string; sha256: string }> = [];
  for (const chunk of text.split(`--${boundary}`).slice(1)) {
    if (chunk.startsWith("--")) break;
    const split = chunk.indexOf("\r\n\r\n");
    if (split < 0) continue;
    const head = chunk.slice(0, split);
    const content = chunk.slice(split + 4).replace(/\r\n$/, "");
    const name = /name="([^"]*)"/i.exec(head)?.[1] ?? "";
    const filename = /filename="([^"]*)"/i.exec(head)?.[1];
    const contentType = /^content-type:\s*(.+)$/im.exec(head)?.[1]?.trim();
    out.push({ name, ...(filename !== undefined ? { filename } : {}), ...(contentType ? { contentType } : {}), sha256: sha256(Buffer.from(content, "latin1")) });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function bodyOf(request: WireRequest, contentType: string | undefined): NormalBody | undefined {
  if (!request.bodyBase64) return undefined;
  const bytes = Buffer.from(request.bodyBase64, "base64");
  const essence = (contentType ?? "").split(";")[0]!.trim().toLowerCase();
  if (essence === "application/json" || essence.endsWith("+json")) {
    try {
      return { json: JSON.parse(bytes.toString("utf8")) as JsonValue };
    } catch {
      /* compared as bytes below */
    }
  }
  if (essence === "application/x-www-form-urlencoded") return { form: decodedPairs(pairs(bytes.toString("utf8"))) };
  if (essence === "multipart/form-data") {
    const parts = multipartParts(contentType!, bytes);
    if (parts) return { parts };
  }
  return { bytes: bytes.length, sha256: sha256(bytes) };
}

/** query-encoding */
function decodedPairs(list: Array<[string, string]>): Array<[string, string]> {
  return list.map(([name, value]): [string, string] => [decodedPart(name), decodedPart(value)]).sort(byPair);
}

/** A content type without a multipart boundary: each sender picks its own, and the body is compared part by part. */
function typeForm(type: string): string {
  return /^\s*multipart\//i.test(type) ? type.split(";").filter((param, at) => at === 0 || !/^\s*boundary=/i.test(param)).join(";") : type;
}

function requestForm(request: WireRequest, context: WireContext): Omit<NormalWire, "attempts"> {
  const query = pairs(request.query);
  const auth = authOf(request, query, context.credential);
  const kept = typeof auth === "object" && "query" in auth ? query.filter(([, value]) => decodedPart(value) !== context.credential) : query;
  const contentType = headerValue(request, "content-type");
  const body = bodyOf(request, contentType);
  const headers = context.headers
    .filter((name) => name !== context.idempotencyHeader)
    .flatMap((name): Array<[string, string]> => {
      const value = headerValue(request, name);
      return value === undefined ? [] : [[name, value]];
    })
    .sort(byPair);
  return {
    method: request.method.toUpperCase(),
    path: request.path,
    query: decodedPairs(kept),
    headers,
    ...(contentType !== undefined ? { contentType: typeForm(contentType) } : {}),
    ...(body ? { body } : {}),
    auth,
    idempotencyKey: headerValue(request, context.idempotencyHeader) !== undefined,
  };
}

/** The normal form of what a call sent: its first request, and how many requests repeated it. Undefined when it sent none. */
export function normalWire(exchanges: readonly Exchange[], context: WireContext): NormalWire | undefined {
  const first = exchanges[0];
  if (!first) return undefined;
  const form = requestForm(first.request, context);
  const key = JSON.stringify(form);
  const attempts = exchanges.filter((exchange) => JSON.stringify(requestForm(exchange.request, context)) === key).length;
  return { ...form, attempts };
}

/** The first part where two wire forms differ, as "<part>: <http> against <surface>"; undefined when they are equal. */
export function wireDifference(oracle: NormalWire, other: NormalWire): string | undefined {
  // The body before its content type: a body one side does not send names the difference better than its type.
  const parts: Array<keyof NormalWire> = ["method", "path", "query", "headers", "body", "contentType", "auth", "idempotencyKey", "attempts"];
  for (const part of parts) {
    const a = oracle[part];
    const b = other[part];
    if (!sameJson(a ?? null, b ?? null)) return `${part}: ${shown(a)} against ${shown(b)}`;
  }
  return undefined;
}

export type NormalResult =
  | { kind: "value"; value: JsonValue }
  /** printed-items: compared on the wire only. */
  | { kind: "printed" }
  | { kind: "error"; status?: number; className: string; message: string };

export interface ResultContext {
  surface: ParitySurface;
  /** The operation's items path when it pages. */
  itemsPath?: readonly (string | number)[];
}

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null;
}

/** The CLI's page envelope: `{data, next}` for one page, `{data, complete}` for a walk (`--all`, `--limit`). */
const CLI_ENVELOPE_KEYS = new Set(["data", "next", "complete"]);

/** The normal form of a call's outcome. */
export function normalResult(outcome: Outcome, context: ResultContext): NormalResult {
  if (outcome.kind === "error") {
    const { error } = outcome;
    return { kind: "error", ...(error.status !== undefined ? { status: error.status } : {}), className: error.className, message: error.message };
  }
  let value: unknown = outcome.value;
  // cli-envelope
  // The envelope always carries next or complete beside data: an API answer that is only {data: ...} is compared whole.
  if (context.surface === "cli" && value !== null && typeof value === "object" && !Array.isArray(value) && "data" in value && ("next" in value || "complete" in value) && Object.keys(value).every((key) => CLI_ENVELOPE_KEYS.has(key))) {
    value = (value as { data: unknown }).data;
  }
  if (context.itemsPath) {
    // printed-items: a language example of a paged operation that walked and printed its items.
    if (isEmpty(value) && context.surface !== "http" && context.surface !== "cli" && context.surface !== "mcp") return { kind: "printed" };
    // items
    if (!Array.isArray(value) && value !== null && typeof value === "object") {
      const items = readPath(value, [...context.itemsPath]);
      if (Array.isArray(items)) value = items;
    }
  }
  // no-content
  if (isEmpty(value)) return { kind: "value", value: null };
  return { kind: "value", value: value as JsonValue };
}

/** Where two results differ, as "<pointer>: <http> against <surface>"; undefined when they are equal or one is compared on the wire only. */
export function resultDifference(oracle: NormalResult, other: NormalResult): string | undefined {
  if (oracle.kind === "printed" || other.kind === "printed") return undefined;
  if (oracle.kind === "error" || other.kind === "error") {
    if (oracle.kind === "error" && other.kind === "error" && oracle.status === other.status) return undefined;
    return `outcome: ${oracle.kind === "error" ? `error ${oracle.status ?? oracle.className}` : "value"} against ${other.kind === "error" ? `error ${other.status ?? other.className}` : "value"}`;
  }
  return firstDifference(oracle.value, other.value, "");
}

function firstDifference(a: unknown, b: unknown, at: string): string | undefined {
  if (sameJson(a, b)) return undefined;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return `${at || "/"}: ${a.length} items against ${b.length}`;
    for (let index = 0; index < a.length; index += 1) {
      const found = firstDifference(a[index], b[index], `${at}/${index}`);
      if (found) return found;
    }
  }
  if (a !== null && b !== null && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    for (const key of keys) {
      const left = (a as Record<string, unknown>)[key];
      const right = (b as Record<string, unknown>)[key];
      if (left === undefined) return `${at}/${key}: absent against ${shown(right)}`;
      if (right === undefined) return `${at}/${key}: ${shown(left)} against absent`;
      const found = firstDifference(left, right, `${at}/${key}`);
      if (found) return found;
    }
  }
  return `${at || "/"}: ${shown(a)} against ${shown(b)}`;
}

function shown(value: unknown): string {
  const text = value === undefined ? "absent" : JSON.stringify(value);
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
}
