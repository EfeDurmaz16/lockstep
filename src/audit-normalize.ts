import {
  displayPolicy,
  displayValue,
  hiddenField,
  kindOf,
  worstFirst,
  type Difference,
  type DisplayPolicy,
} from "./audit-difference.js";
import { bodyKind, contentTypeFamily, isResponseRelevantHeader } from "./normalize.js";

/**
 * Audit normalization: the named rules that decide which HTTP-vs-client
 * differences are noise on a live API, and which are lies.
 *
 * `check` compares generated clients with a reference server it resets between
 * surfaces, so every value must match exactly. `audit` compares published clients
 * with a live API that it does not reset: HTTP and the client each run the
 * scenario, so the server mints a fresh id for each POST, stamps each write with
 * its own time, and counts rate limits down between the two runs. Published SDKs
 * also send headers HTTP did not (Content-Type on a GET). On the real resend npm
 * SDK that produced 4 findings, 3 rated high, all false.
 *
 * Every rule here is named, says which false positive it removes and which true
 * positive it must not hide, and records each time it fires. The report lists
 * every application, so nothing is waived in silence.
 */
export type AuditRuleId =
  | "header.bodiless-content-type"
  | "header.json-charset"
  | "header.transport-noise"
  | "volatile.minted-id"
  | "volatile.write-timestamp"
  | "volatile.request-id"
  | "volatile.rate-limit"
  | "ordering.query"
  | "ordering.object-keys"
  | "scenario.ignore";

export interface AuditRule {
  id: AuditRuleId;
  family: "header" | "volatile" | "ordering" | "scenario";
  /** What the rule does. */
  action: string;
  /** The false positive it removes. */
  removes: string;
  /** The true positive it must never hide. */
  keeps: string;
  /** Where the false positive was seen first. */
  evidence: string;
  /** False when the rule cannot be observed per call (object key order is lost on JSON parse). */
  counted: boolean;
}

export const AUDIT_RULES: readonly AuditRule[] = [
  {
    id: "header.bodiless-content-type",
    family: "header",
    action: "Ignore the request Content-Type when neither HTTP nor the client sent a request body.",
    removes: "A client that sends Content-Type: application/json on every GET while HTTP sends none.",
    keeps: "Any request with a body: a missing Content-Type, or JSON against form encoding, still fires.",
    evidence: "resend npm 6.38.1 sets Content-Type on every request. 3 of 4 cold-start findings and 6 of 8 published-SDK findings (2026-11-17).",
    counted: true,
  },
  {
    id: "header.json-charset",
    family: "header",
    action: "Treat application/json and application/json; charset=utf-8 as the same request Content-Type.",
    removes: "A client that adds charset=utf-8 to a JSON body. JSON is UTF-8 by definition (RFC 8259).",
    keeps: "A different media type, or a charset other than UTF-8.",
    evidence: "Common in requests-based Python SDKs.",
    counted: true,
  },
  {
    id: "header.transport-noise",
    family: "header",
    action: "Ignore User-Agent, Accept-Encoding, Content-Length, Host and Connection on requests, an absent or JSON-equivalent Accept, and date, server, etag, age, via, keep-alive, vary and request-id headers on responses.",
    removes: "Every SDK names itself in User-Agent; every response carries its own Date.",
    keeps: "An Accept of a different media family (text/html against JSON), and every request header HTTP sent that is not on this list.",
    evidence: "Every audit: lockstep/0.1 against resend-node:6.38.1.",
    counted: true,
  },
  {
    id: "volatile.minted-id",
    family: "volatile",
    action: "On a POST, compare the id of the resource the POST made by shape (same type, same prefix, same character class): the top-level id, uuid or guid, or a path the scenario captures from that step.",
    removes: "HTTP and the client each POST, so the server mints email_8 for one and email_9 for the other.",
    keeps: "An id on any read, an id the request carried (echoed), an id the client nulled, dropped, retyped, reshaped (email_8 against order_9 or \"\") or set to 0, and every other id in a POST response: foreign keys (author_id), and ids inside arrays or nested objects. Those are reported at medium confidence.",
    evidence: "cold-start F01 on resend emails.send: \"id: expected string, observed string\".",
    counted: true,
  },
  {
    id: "volatile.write-timestamp",
    family: "volatile",
    action: "When the scenario wrote at or before this step, waive a date-time under a time field name (created_at, updatedAt) when both sides use one format and are no further apart than the run took, plus 5 seconds of clock skew.",
    removes: "created_at and updated_at differ by seconds because HTTP and the client wrote at different times.",
    keeps: "Any timestamp on a scenario with no earlier write, any timestamp the request carried, a format change (ISO to epoch, Z to an offset, seconds to milliseconds), a date-only value, a date-time under another field name, and two times further apart than the run (a timezone shift that keeps Z, another day).",
    evidence: "Every create on a live API that returns created_at.",
    counted: true,
  },
  {
    id: "volatile.request-id",
    family: "volatile",
    action: "Compare request, trace and correlation ids in response bodies by type, not value.",
    removes: "Every response carries a fresh request_id.",
    keeps: "A request id the client drops, nulls or retypes.",
    evidence: "Stripe, Twilio and OpenAI style bodies.",
    counted: true,
  },
  {
    id: "volatile.rate-limit",
    family: "volatile",
    action: "Compare rate-limit remaining, reset and used counters, and Retry-After, by presence and format, not value.",
    removes: "ratelimit-remaining counts down between the HTTP run and the client run.",
    keeps: "A rate-limit header HTTP saw that the client response lacks, a format change, and every rate-limit limit header.",
    evidence: "Any live API with rate-limit headers.",
    counted: true,
  },
  {
    id: "ordering.query",
    family: "ordering",
    action: "Compare query parameters by name. The order of different names does not matter; repeated values of one name are compared in order.",
    removes: "A client that writes ?limit=2&status=paid where HTTP wrote ?status=paid&limit=2.",
    keeps: "A missing, extra or changed parameter, repeated keys against one comma-joined value, and repeated values of one name in another order (sort=name&sort=created_at), reported at medium.",
    evidence: "Every SDK that builds query strings from a dict.",
    counted: true,
  },
  {
    id: "ordering.object-keys",
    family: "ordering",
    action: "Compare JSON objects by key, never by key order.",
    removes: "Key order differences. JSON objects are unordered.",
    keeps: "Every key and value. Array order is always compared.",
    evidence: "Always on. Key order is lost when JSON is parsed, so it is not counted per call.",
    counted: false,
  },
  {
    id: "scenario.ignore",
    family: "scenario",
    action: "Skip fields the scenario lists in ignore:, at any depth.",
    removes: "Fields the scenario author declared volatile for this API.",
    keeps: "Every field not listed. Each skipped difference is still recorded here.",
    evidence: "examples/harbor/scenarios/harbor.yaml lists id and created_at on creates.",
    counted: true,
  },
];

export function auditRule(id: AuditRuleId): AuditRule {
  const rule = AUDIT_RULES.find((item) => item.id === id);
  if (!rule) throw new Error(`unknown audit rule ${id}`);
  return rule;
}

/** One time a rule waived a difference. The report prints every one. */
export interface NormalizationApplication {
  rule: AuditRuleId;
  step: string;
  stepId?: string;
  operationId?: string;
  clientId?: string;
  label?: string;
  /** Where the waived difference was: "$.id", "request.header.content-type". */
  path: string;
  /** HTTP side, display-safe. */
  http: string;
  /** Client side, display-safe. */
  client: string;
  /** Why this call met the rule. */
  reason: string;
}

/** Facts about one step that rules need. Built from the HTTP observations of the scenario. */
export interface StepContext {
  step: string;
  stepId?: string;
  operationId?: string;
  clientId?: string;
  label?: string;
  /** Upper-case HTTP method HTTP used for this step. */
  method: string;
  /** Some step at or before this one is not a safe read. */
  wroteBefore: boolean;
  /** Scalar values the HTTP request carried (path segments, query values, body leaves). */
  echoed: ReadonlySet<string>;
  /** Dispatch-key headers compare() checks on its own after the did-not-run check. */
  deferredHeaders?: ReadonlySet<string>;
  /** How far apart two write timestamps may be, in ms: the measured run span plus skew. */
  writeWindowMs: number;
  /** This step itself is not a safe read: HTTP and the client each wrote here. */
  writes: boolean;
  /** Paths ("$.data.id") the scenario captures from this step's response: the resource's own id. */
  ownIdPaths: ReadonlySet<string>;
}

export interface RequestSide {
  method?: string;
  url?: string;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface NormalizerOptions {
  /** Fields the scenario lists in ignore:. */
  ignore?: readonly string[];
  /** Field names whose values are never printed (audit redactExtraKeys, configured header names). */
  hiddenKeys?: readonly string[];
  /** Credentials this run used; a value containing one never prints. */
  secrets?: readonly (string | undefined)[];
  /**
   * Wall-clock ms from the first HTTP request to the end of each client's run, by
   * client id. Two write timestamps further apart than this, plus skew, are a real
   * difference. A client with no entry gets DEFAULT_WRITE_WINDOW_MS.
   */
  runSpanMs?: Readonly<Record<string, number>>;
  /** Capture paths per step (keyed by step id, or step name without one). The id a later step reads. */
  capturePaths?: Readonly<Record<string, readonly string[]>>;
}

/** Write-timestamp window when the run did not record its timing (replays, direct compare() calls). */
export const DEFAULT_WRITE_WINDOW_MS = 5 * 60_000;
/** Added to a measured run span: server clock rounding to the second and network time. */
export const TIMESTAMP_SKEW_MS = 5_000;

/** What compare() knows about a step before the normalizer adds its facts. */
export type StepInput = Omit<StepContext, "echoed" | "wroteBefore" | "method" | "writeWindowMs" | "writes" | "ownIdPaths">;

export interface AuditNormalizer {
  readonly policy: DisplayPolicy;
  readonly applications: NormalizationApplication[];
  context(input: StepInput, steps: readonly RequestSide[], index: number): StepContext;
  /** `clientSource` "wire" means the client request was recorded on the wire, so a missing body is real. */
  request(context: StepContext, http: RequestSide | undefined, client: RequestSide | undefined, clientSource?: "wire" | "record"): Difference | undefined;
  responseHeaders(context: StepContext, http?: Record<string, string>, client?: Record<string, string>): Difference | undefined;
  /** Every real response-value difference, after the volatile rules, in walk order. */
  values(context: StepContext, http: unknown, client: unknown): Difference[];
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const REQUEST_TRANSPORT_HEADERS = new Set(["user-agent", "accept-encoding", "content-length", "host", "connection"]);
const RESPONSE_NOISE_HEADERS = new Set([
  "date", "server", "etag", "age", "via", "connection", "keep-alive", "transfer-encoding",
  "content-length", "x-request-id", "x-correlation-id", "cf-ray", "vary",
]);

const RESPONSE_FRAMING_HEADERS = new Set(["connection", "keep-alive", "content-length", "transfer-encoding"]);

/** The resource's own id at the top of a POST response. Foreign keys (author_id) are not it. */
const OWN_ID_FIELD = /^(id|_id|uuid|guid)$/;
const REQUEST_ID_FIELD = /^(request|trace|correlation|span)[_-]?id$|^(requestId|traceId|correlationId|spanId)$/i;
// Same shapes as VOLATILE_KEY's time arms, plus "date" style suffixes.
const TIME_FIELD = /^(created|updated|modified|deleted|timestamp|time|date)$|(_at|_on|_time|_date|At|On|Time|Timestamp)$/;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;
const RATE_COUNTER = /rate-?limit.*(remaining|reset|used)|^retry-after$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sameJson(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") return a === b;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, index) => sameJson(item, b[index]));
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => key in b && sameJson(a[key], b[key]));
  }
  return a === b;
}

/**
 * The shape of a server-minted id. Two ids with the same shape are the same kind
 * of id. No server mints 0, a negative or a fraction, so those have no shape.
 */
export function idShape(value: unknown): string | undefined {
  if (typeof value === "number") return Number.isInteger(value) && value > 0 ? "integer" : undefined;
  if (typeof value !== "string" || !value) return undefined;
  if (UUID.test(value)) return "uuid";
  const cut = value.match(/^(.*[_:.-])([^_:.-]*)$/);
  const prefix = cut ? cut[1]! : "";
  const rest = cut ? cut[2]! : value;
  if (!rest) return `${prefix}<empty>`;
  // Counters grow (email_9 then email_10), so a digit run has no fixed length.
  if (/^\d+$/.test(rest)) return `${prefix}<digits>`;
  if (/^[0-9a-f]+$/.test(rest)) return `${prefix}<hex:${rest.length}>`;
  if (/^[A-Za-z0-9]+$/.test(rest)) return `${prefix}<alnum:${rest.length}>`;
  return `${prefix}<other:${rest.length}>`;
}

/** The format of a timestamp, or undefined when the value is not one. */
export function timestampFormat(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    const digits = String(value).length;
    if (digits === 10) return "epoch-seconds";
    if (digits === 13) return "epoch-milliseconds";
    return undefined;
  }
  if (typeof value !== "string" || !ISO_TIMESTAMP.test(value)) return undefined;
  // Fractions vary in length run to run (.12 then .123); the zone style does not.
  return value.replace(/\.\d+/, ".f").replace(/\d/g, "9");
}

/**
 * A date-time as epoch milliseconds, or undefined when the value is not one. A
 * date-only string is not a write time: a day apart is a real difference.
 */
export function timestampMs(value: unknown): number | undefined {
  const format = timestampFormat(value);
  if (format === "epoch-seconds") return (value as number) * 1000;
  if (format === "epoch-milliseconds") return value as number;
  if (format === undefined || typeof value !== "string" || !/[T ]\d{2}:\d{2}/.test(value)) return undefined;
  // Date.parse keeps milliseconds and drops finer digits; both sides lose the same.
  const parsed = Date.parse(value.replace(/(\.\d{3})\d+/, "$1"));
  return Number.isNaN(parsed) ? undefined : parsed;
}

function seconds(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${Math.round(ms / 100) / 10}s`;
}

function echoedValues(request: RequestSide | undefined): Set<string> {
  const out = new Set<string>();
  if (!request) return out;
  if (request.url) {
    try {
      const url = new URL(request.url);
      for (const segment of url.pathname.split("/")) {
        if (!segment) continue;
        out.add(segment);
        try {
          out.add(decodeURIComponent(segment));
        } catch {
          /* keep the raw segment */
        }
      }
      for (const [, value] of url.searchParams) out.add(value);
    } catch {
      /* no URL, no echoes from it */
    }
  }
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (isRecord(node)) Object.values(node).forEach(walk);
    else if (typeof node === "string" || typeof node === "number" || typeof node === "boolean") out.add(String(node));
  };
  walk(request.body);
  return out;
}

/** The wire saw a body it could not decode: a length above 0, or chunked framing. */
function wireSawBody(headers: Record<string, string> | undefined): boolean {
  const h = lowerHeaders(headers);
  const length = Number(h["content-length"] ?? "0");
  return (Number.isFinite(length) && length > 0) || h["transfer-encoding"] !== undefined;
}

function lowerHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers ?? {})) out[key.toLowerCase()] = value;
  return out;
}

function mediaType(value: string | undefined): { type: string; charset?: string; rest: string } | undefined {
  if (!value) return undefined;
  const parts = value.split(";").map((part) => part.trim()).filter(Boolean);
  const type = (parts.shift() ?? "").toLowerCase();
  let charset: string | undefined;
  const rest: string[] = [];
  for (const part of parts) {
    const [name, raw] = part.split("=");
    const key = (name ?? "").trim().toLowerCase();
    if (key === "boundary") continue;
    if (key === "charset") charset = (raw ?? "").trim().replace(/^"|"$/g, "").toLowerCase();
    else rest.push(part.toLowerCase());
  }
  return { type, charset, rest: rest.sort().join(";") };
}

function acceptFamily(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const parts = value.toLowerCase().split(",").map((part) => part.trim().split(";")[0] ?? "");
  if (parts.some((part) => part === "application/json" || part.endsWith("+json") || part === "*/*" || part === "application/*")) return "json";
  return parts.sort().join(",");
}

function rawPathAndSearch(url: string): { path: string; search: string } | undefined {
  try {
    const parsed = new URL(url);
    const hostAt = url.indexOf(parsed.host);
    if (hostAt === -1) return undefined;
    const afterHost = url.slice(hostAt + parsed.host.length);
    const hash = afterHost.indexOf("#");
    const pathAndQuery = hash === -1 ? afterHost : afterHost.slice(0, hash);
    const q = pathAndQuery.indexOf("?");
    return {
      path: q === -1 ? pathAndQuery || "/" : pathAndQuery.slice(0, q) || "/",
      search: q === -1 ? "" : pathAndQuery.slice(q + 1),
    };
  } catch {
    return undefined;
  }
}

function decodePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** Query values by name, each list in the order the request sent it. */
function queryMap(search: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [key, value] of new URLSearchParams(search)) {
    const list = out.get(key) ?? [];
    list.push(value);
    out.set(key, list);
  }
  return out;
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

/** A capture path ("data.id", "$.items.0.id") in the form walk() reports ("$.data.id", "$.items[0].id"). */
function walkPath(capture: string): string {
  return capture.replace(/^\$\.?/, "").split(".").filter(Boolean)
    .reduce((path, part) => /^\d+$/.test(part) ? `${path}[${part}]` : childPath(path, part), "$");
}

function childPath(path: string, field: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$-]*$/.test(field) ? `${path}.${field}` : `${path}[${JSON.stringify(field)}]`;
}

export function createAuditNormalizer(options: NormalizerOptions = {}): AuditNormalizer {
  const policy = displayPolicy(options.hiddenKeys ?? [], options.secrets ?? []);
  const ignore = new Set(options.ignore ?? []);
  const applications: NormalizationApplication[] = [];
  const show = (value: unknown, field?: string): string => displayValue(value, field, policy);

  const waive = (
    context: StepContext,
    rule: AuditRuleId,
    path: string,
    http: string,
    client: string,
    reason: string,
  ): void => {
    applications.push({
      rule,
      step: context.step,
      ...(context.stepId ? { stepId: context.stepId } : {}),
      ...(context.operationId ? { operationId: context.operationId } : {}),
      ...(context.clientId ? { clientId: context.clientId } : {}),
      ...(context.label ? { label: context.label } : {}),
      path,
      http,
      client,
      reason,
    });
  };

  const headerValue = (name: string, value: string | undefined): string => {
    if (value === undefined) return "absent";
    if (/^<credential(?::[0-9a-f]{64})?>$/i.test(value) || value === "[REDACTED]") return "<credential>";
    if (hiddenField(name, policy)) return "[REDACTED]";
    return show(value, name);
  };

  function context(
    input: StepInput,
    steps: readonly RequestSide[],
    index: number,
  ): StepContext {
    const own = steps[index];
    const method = (own?.method ?? "GET").toUpperCase();
    const upTo = index < 0 ? [] : steps.slice(0, index + 1);
    const span = input.clientId !== undefined ? options.runSpanMs?.[input.clientId] : undefined;
    return {
      ...input,
      method,
      writeWindowMs: span !== undefined && Number.isFinite(span) && span >= 0 ? span + TIMESTAMP_SKEW_MS : DEFAULT_WRITE_WINDOW_MS,
      writes: !SAFE_METHODS.has(method),
      ownIdPaths: new Set((options.capturePaths?.[input.stepId ?? input.step] ?? []).map(walkPath)),
      wroteBefore: upTo.some((step) => !SAFE_METHODS.has((step.method ?? "GET").toUpperCase())),
      echoed: echoedValues(own),
    };
  }

  function request(ctx: StepContext, http: RequestSide | undefined, client: RequestSide | undefined, clientSource: "wire" | "record" = "record"): Difference | undefined {
    if (!http || !client) return undefined;
    if (http.method && client.method && http.method.toUpperCase() !== client.method.toUpperCase()) {
      return { kind: "request.method", path: "request.method", http: http.method.toUpperCase(), client: client.method.toUpperCase() };
    }
    const url = urlDifference(ctx, http.url, client.url);
    if (url) return url;
    const headers = headerDifference(ctx, http, client);
    if (headers) return headers;
    const left = bodyKind(http.body);
    const right = bodyKind(client.body);
    if (left !== "empty" && right === "empty" && clientSource === "wire" && !wireSawBody(client.headers)) {
      return { kind: "request.body", path: "request.body", http: show(http.body), client: "none" };
    }
    if (http.body !== undefined && client.body !== undefined && left !== right &&
      ((left === "json" && right === "form") || (left === "form" && right === "json"))) {
      return { kind: "request.body-encoding", path: "request.body", http: left, client: right };
    }
    if (http.body !== undefined && client.body !== undefined) {
      const found: Difference[] = [];
      walk(ctx, "request", "$", undefined, http.body, client.body, found);
      if (found.length) {
        const first = worstFirst(found)[0]!;
        return { ...first, kind: "request.body", path: `request.body${first.path.slice(1)}`, ...(first.kind === "value.renamed" ? { client: `${first.client} under ${first.detail}` } : {}) };
      }
    }
    return undefined;
  }

  function urlDifference(ctx: StepContext, httpUrl?: string, clientUrl?: string): Difference | undefined {
    if (!httpUrl || !clientUrl) return undefined;
    const left = rawPathAndSearch(httpUrl);
    const right = rawPathAndSearch(clientUrl);
    if (!left || !right) return undefined;
    const leftOrigin = originOf(httpUrl);
    const rightOrigin = originOf(clientUrl);
    if (leftOrigin && rightOrigin && leftOrigin !== rightOrigin) {
      return { kind: "request.origin", path: "request.origin", http: leftOrigin, client: rightOrigin };
    }
    if (left.path !== right.path) {
      const leftDecoded = decodePath(left.path);
      const rightDecoded = decodePath(right.path);
      return leftDecoded === rightDecoded
        ? { kind: "request.path-encoding", path: "request.path", http: left.path, client: right.path }
        : { kind: "request.path", path: "request.path", http: leftDecoded, client: rightDecoded };
    }
    const leftQuery = queryMap(left.search);
    const rightQuery = queryMap(right.search);
    const names = [...new Set([...leftQuery.keys(), ...rightQuery.keys()])].sort();
    for (const name of names) {
      const a = leftQuery.get(name);
      const b = rightQuery.get(name);
      const path = `request.query.${name}`;
      const showList = (values: string[] | undefined): string =>
        values === undefined ? "missing" : values.map((value) => queryValue(name, value)).join(",");
      if (!a || !b) return { kind: "request.query", path, http: showList(a), client: showList(b) };
      if (a.length !== b.length) {
        return { kind: "request.query-encoding", path, http: `${a.length} values`, client: `${b.length} values` };
      }
      if (sameList(a, b)) continue;
      // Same values, other order: an API that reads sort=name&sort=created_at as precedence answers in another order.
      const kind = sameList([...a].sort(), [...b].sort()) ? "request.query-order" : "request.query";
      return { kind, path, http: showList(a), client: showList(b) };
    }
    const order = (search: string): string[] => [...new URLSearchParams(search).keys()];
    if (!sameList(order(left.search), order(right.search))) {
      waive(ctx, "ordering.query", "request.query", `?${order(left.search).join("&")}`, `?${order(right.search).join("&")}`,
        "different parameter names in another order; each name's values match in order");
    }
    return undefined;
  }

  function queryValue(name: string, value: string): string {
    if (/^<credential(?::[0-9a-f]{64})?>$/i.test(value)) return "<credential>";
    return show(value, name);
  }

  function headerDifference(ctx: StepContext, http: RequestSide, client: RequestSide): Difference | undefined {
    const h = lowerHeaders(http.headers);
    const c = lowerHeaders(client.headers);
    // Only User-Agent is recorded: the others are set by the HTTP stack, not by the SDK.
    if (h["user-agent"] !== c["user-agent"]) {
      waive(ctx, "header.transport-noise", "request.header.user-agent", headerValue("user-agent", h["user-agent"]), headerValue("user-agent", c["user-agent"]), "every client names itself");
    }
    const leftAccept = acceptFamily(h.accept);
    const rightAccept = acceptFamily(c.accept);
    if (h.accept !== c.accept) {
      // A streaming SDK asks for text/event-stream where the HTTP baseline asks for JSON.
      const streaming = rightAccept?.split(",").includes("text/event-stream") ?? false;
      if (leftAccept && rightAccept && leftAccept !== rightAccept && !streaming) {
        return { kind: "request.header", path: "request.header.accept", http: headerValue("accept", h.accept), client: headerValue("accept", c.accept) };
      }
      waive(ctx, "header.transport-noise", "request.header.accept", headerValue("accept", h.accept), headerValue("accept", c.accept),
        streaming ? "the client asks for an event stream; the stream compare checks the events" : "absent or JSON-equivalent Accept");
    }
    if (h.authorization !== c.authorization) {
      const present = (value: string | undefined): string => value === undefined ? "absent" : "<credential>";
      return {
        kind: "request.header",
        path: "request.header.authorization",
        http: present(h.authorization),
        client: h.authorization !== undefined && c.authorization !== undefined ? "<a different credential>" : present(c.authorization),
      };
    }
    const bodiless = bodyKind(http.body) === "empty" && bodyKind(client.body) === "empty";
    if (h["content-type"] !== c["content-type"]) {
      const left = mediaType(h["content-type"]);
      const right = mediaType(c["content-type"]);
      const shown = [headerValue("content-type", h["content-type"]), headerValue("content-type", c["content-type"])] as const;
      if (bodiless) {
        waive(ctx, "header.bodiless-content-type", "request.header.content-type", shown[0], shown[1], `${ctx.method} with no request body on either side`);
      } else if (left && right && left.type === right.type && left.rest === right.rest) {
        const utf8 = (charset?: string): boolean => charset === undefined || charset === "utf-8" || charset === "utf8";
        if (contentTypeFamily(left.type) === "json" && utf8(left.charset) && utf8(right.charset)) {
          waive(ctx, "header.json-charset", "request.header.content-type", shown[0], shown[1], "JSON is UTF-8 by definition");
        } else if (left.charset !== right.charset) {
          return { kind: "request.header", path: "request.header.content-type", http: shown[0], client: shown[1] };
        }
      } else if (!left || !right || left.type !== right.type || left.rest !== right.rest) {
        return { kind: "request.header", path: "request.header.content-type", http: shown[0], client: shown[1] };
      }
    }
    // Cookie stays compared: a cookie-borne API key or cookie parameter is part of the request.
    const skip = new Set([...REQUEST_TRANSPORT_HEADERS, "accept", "authorization", "content-type"]);
    for (const name of Object.keys(h).sort()) {
      if (skip.has(name) || ctx.deferredHeaders?.has(name)) continue;
      if (!(name in c)) {
        return { kind: "request.header", path: `request.header.${name}`, http: headerValue(name, h[name]), client: "missing" };
      }
      if (h[name] !== c[name]) {
        return { kind: "request.header", path: `request.header.${name}`, http: headerValue(name, h[name]), client: headerValue(name, c[name]) };
      }
    }
    return undefined;
  }

  function responseHeaders(ctx: StepContext, http?: Record<string, string>, client?: Record<string, string>): Difference | undefined {
    if (!http || !client || !Object.keys(http).length || !Object.keys(client).length) return undefined;
    const h = lowerHeaders(http);
    const c = lowerHeaders(client);
    const leftType = contentTypeFamily(h["content-type"]);
    const rightType = contentTypeFamily(c["content-type"]);
    if (leftType && rightType && leftType !== rightType) {
      return { kind: "response.header", path: "response.header.content-type", http: headerValue("content-type", h["content-type"]), client: headerValue("content-type", c["content-type"]) };
    }
    for (const name of Object.keys(h).sort()) {
      if (RESPONSE_NOISE_HEADERS.has(name)) {
        // Connection, keep-alive and length headers are framing; the body compare is the real check.
        if (name in c && h[name] !== c[name] && !RESPONSE_FRAMING_HEADERS.has(name)) {
          waive(ctx, "header.transport-noise", `response.header.${name}`, headerValue(name, h[name]), headerValue(name, c[name]), "set per response by the server");
        }
        continue;
      }
      if (!isResponseRelevantHeader(name) || name === "content-type") continue;
      if (!(name in c)) {
        return { kind: "response.header", path: `response.header.${name}`, http: headerValue(name, h[name]), client: "missing" };
      }
      if (h[name] === c[name]) continue;
      if (RATE_COUNTER.test(name) && counterShape(h[name]) === counterShape(c[name])) {
        waive(ctx, "volatile.rate-limit", `response.header.${name}`, headerValue(name, h[name]), headerValue(name, c[name]), "the counter moved between the HTTP run and the client run");
        continue;
      }
      return { kind: "response.header", path: `response.header.${name}`, http: headerValue(name, h[name]), client: headerValue(name, c[name]) };
    }
    return undefined;
  }

  function counterShape(value: string | undefined): string {
    if (value === undefined) return "absent";
    const text = value.trim();
    if (/^\d+$/.test(text)) return "integer";
    if (/^\d+\.\d+$/.test(text)) return "decimal";
    if (!Number.isNaN(Date.parse(text))) return "http-date";
    return "other";
  }

  /** Walk two JSON trees in step and push every real difference. `mode` request skips volatile waivers. */
  function walk(
    ctx: StepContext,
    mode: "request" | "response",
    path: string,
    field: string | undefined,
    a: unknown,
    b: unknown,
    out: Difference[],
  ): void {
    if (field !== undefined && ignore.has(field)) {
      if (!sameJson(a, b)) waive(ctx, "scenario.ignore", path, show(a, field), show(b, field), `the scenario lists ${field} in ignore`);
      return;
    }
    if (isRecord(a) && isRecord(b)) {
      const left = Object.keys(a).sort();
      const right = Object.keys(b).sort();
      const missing = left.filter((key) => !(key in b) && !ignore.has(key));
      const extra = right.filter((key) => !(key in a) && !ignore.has(key));
      // A rename is one key gone and one key new holding the same value. Anything else is a drop and an add.
      if (missing.length === 1 && extra.length === 1 && sameJson(a[missing[0]!], b[extra[0]!])) {
        const from = missing[0]!;
        const to = extra[0]!;
        out.push({ kind: "value.renamed", path: childPath(path, from), detail: childPath(path, to), http: show(a[from], from), client: show(b[to], to) });
      } else {
        for (const key of missing) out.push({ kind: "value.missing", path: childPath(path, key), http: show(a[key], key), client: "missing" });
        for (const key of extra) out.push({ kind: "value.extra", path: childPath(path, key), http: "missing", client: show(b[key], key) });
      }
      for (const key of left) {
        if (key in b) walk(ctx, mode, childPath(path, key), key, a[key], b[key], out);
      }
      return;
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) {
        out.push({ kind: "value.length", path, http: `${a.length} items`, client: `${b.length} items` });
        return;
      }
      a.forEach((item, index) => walk(ctx, mode, `${path}[${index}]`, field, item, b[index], out));
      return;
    }
    if (sameJson(a, b)) return;
    if (a !== null && a !== undefined && b === null) {
      out.push({ kind: "value.nulled", path, http: show(a, field), client: "null" });
      return;
    }
    if (kindOf(a) !== kindOf(b)) {
      out.push({ kind: "value.type", path, http: `${show(a, field)} (${kindOf(a)})`, client: `${show(b, field)} (${kindOf(b)})` });
      return;
    }
    if (mode === "response" && field !== undefined && waivedLeaf(ctx, path, field, a, b)) return;
    out.push({ kind: "value.changed", path, http: show(a, field), client: show(b, field) });
  }

  /** True when a volatile rule covers this leaf. Records the application. */
  function waivedLeaf(ctx: StepContext, path: string, field: string, a: unknown, b: unknown): boolean {
    const echoed = ctx.echoed.has(String(a)) || ctx.echoed.has(String(b));
    if (REQUEST_ID_FIELD.test(field)) {
      const filled = (value: unknown): boolean => (typeof value === "string" && value.length > 0) || typeof value === "number";
      if (filled(a) && filled(b) && typeof a === typeof b) {
        waive(ctx, "volatile.request-id", path, show(a, field), show(b, field), "every response carries a fresh request id");
        return true;
      }
      return false;
    }
    const ownId = (path === childPath("$", field) && OWN_ID_FIELD.test(field)) || ctx.ownIdPaths.has(path);
    if (ownId && ctx.method === "POST" && !echoed) {
      const left = idShape(a);
      if (left && left === idShape(b)) {
        waive(ctx, "volatile.minted-id", path, show(a, field), show(b, field), `POST ran once for HTTP and once for the client; both ids have shape ${left}`);
        return true;
      }
      return false;
    }
    if (ctx.wroteBefore && !echoed && TIME_FIELD.test(field)) {
      const format = timestampFormat(a);
      const left = timestampMs(a);
      const right = timestampMs(b);
      if (format && format === timestampFormat(b) && left !== undefined && right !== undefined) {
        const gap = Math.abs(right - left);
        if (gap <= ctx.writeWindowMs) {
          waive(ctx, "volatile.write-timestamp", path, show(a, field), show(b, field),
            `the scenario wrote at or before ${ctx.method} ${ctx.step}; both use format ${format} and are ${seconds(gap)} apart, inside the ${seconds(ctx.writeWindowMs)} run window`);
          return true;
        }
      }
    }
    return false;
  }

  function values(ctx: StepContext, http: unknown, client: unknown): Difference[] {
    const out: Difference[] = [];
    walk(ctx, "response", "$", undefined, http, client, out);
    return out;
  }

  return { policy, applications, context, request, responseHeaders, values };
}

/** Per-rule counts for the report, in catalog order. Uncounted rules report undefined. */
export function ruleCounts(applications: readonly NormalizationApplication[]): Array<{ rule: AuditRule; count: number | undefined }> {
  return AUDIT_RULES.map((rule) => ({
    rule,
    count: rule.counted ? applications.filter((item) => item.rule === rule.id).length : undefined,
  }));
}
