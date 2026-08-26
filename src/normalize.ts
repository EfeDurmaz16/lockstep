export interface NormalizeRule {
  id: string;
  applies: "json" | "header" | "status" | "url";
  action: string;
  fail_when: string;
}

export const NORMALIZE_RULES: NormalizeRule[] = [
  {
    id: "json.sort-keys",
    applies: "json",
    action: "Sort object keys recursively before compare.",
    fail_when: "A field value differs after sort.",
  },
  {
    id: "json.keep-null",
    applies: "json",
    action: "Keep null. Do not treat null as missing.",
    fail_when: "One side is null and the other is a value or absent.",
  },
  {
    id: "json.keep-extra-fields",
    applies: "json",
    action: "Keep extra fields. Do not drop unknown keys.",
    fail_when: "A key exists on only one side.",
  },
  {
    id: "json.number-equality",
    applies: "json",
    action: "Treat 1 and 1.0 as equal.",
    fail_when: "Numeric values differ.",
  },
  {
    id: "header.lowercase-names",
    applies: "header",
    action: "Lowercase header names.",
    fail_when: "A compared header value differs after lowercase.",
  },
  {
    id: "header.drop-noise",
    applies: "header",
    action: "Ignore date, server, etag, age, via, connection, keep-alive, transfer-encoding, content-length, x-request-id, x-correlation-id, cf-ray, vary.",
    fail_when: "Never. These are not client lies.",
  },
  {
    id: "header.accept-equivalent",
    applies: "header",
    action: "Treat Accept: */* and Accept: application/json as the same when both sides accept JSON.",
    fail_when: "Accept is a different media family (for example text/html vs application/json).",
  },
  {
    id: "header.compare-auth-content-type",
    applies: "header",
    action: "Compare authorization and content-type when both traces recorded them.",
    fail_when: "Authorization is missing on one side, or Content-Type changes request meaning.",
  },
  {
    id: "request.body",
    applies: "json",
    action: "Compare recorded request bodies when both traces have one. Ignore generated ids already listed on the scenario.",
    fail_when: "The client sent a different JSON body than HTTP.",
  },
  {
    id: "status.compare",
    applies: "status",
    action: "Compare HTTP status when both surfaces recorded one.",
    fail_when: "Statuses differ (200 vs 204 is a mismatch).",
  },
  {
    id: "url.path-encoding",
    applies: "url",
    action: "Compare the raw request path. Decoded-equal but encoded-different is a lie (%2F vs /).",
    fail_when: "The client encoded a reserved character the HTTP call did not.",
  },
  {
    id: "url.query-keys",
    applies: "url",
    action: "Compare query keys and values. Order does not matter. Repeated keys versus a comma-joined value is a lie.",
    fail_when: "A query parameter is missing, extra, has a different value, or uses a different explode encoding.",
  },
  {
    id: "header.response-relevant",
    applies: "header",
    action: "Compare recorded response content-type, pagination, and rate-limit headers when both traces have response headers.",
    fail_when: "Content-type families differ, or a pagination or rate-limit header HTTP sent is missing or different on the client.",
  },
  {
    id: "request.body-encoding",
    applies: "json",
    action: "A JSON Content-Type with a form-urlencoded body is a lie. Object vs a=b is not the same transfer.",
    fail_when: "One side sent JSON and the other sent form fields under application/json.",
  },
];

const NOISE_HEADERS = new Set([
  "date",
  "server",
  "etag",
  "age",
  "via",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-length",
  "x-request-id",
  "x-correlation-id",
  "cf-ray",
  "vary",
]);

export function normalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeJson);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = normalizeJson((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  if (typeof value === "number" && value === 0) return 0;
  return value;
}

export function stripKeys(value: unknown, keys: string[]): unknown {
  if (!keys.length) return value;
  if (Array.isArray(value)) return value.map((item) => stripKeys(item, keys));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (keys.includes(key)) continue;
      out[key] = stripKeys(item, keys);
    }
    return out;
  }
  return value;
}

/** Field names whose value drifts between two independently stateful servers:
 *  ids, timestamps, counters, etags, cursors. Matched by name at any depth. Case
 *  sensitive on purpose: the camelCase `...At`/`...Id` arms need a real uppercase
 *  letter, or a `/i` flag would waive plain words like "format", "vat", "stat". */
export const VOLATILE_KEY =
  /^(id|_id|[a-z0-9]+_id|[a-z0-9]+_at|created|updated|modified|deleted|reset|expires?|expiry|timestamp|etag|last_modified|request_id|cursor|next_cursor|next_page_token|start_time|end_time|[A-Za-z0-9]*[a-z0-9](At|Id|Cursor|Timestamp))$/;

export function jsonEqual(a: unknown, b: unknown, ignore: string[] = [], isVolatile?: (key: string) => boolean): boolean {
  const prep = (value: unknown): string =>
    stableString(normalizeJson(tagVolatile(stripKeys(value, ignore), isVolatile)));
  return prep(a) === prep(b);
}

/** Replace a volatile field's value with a tag of its type, keeping presence and
 *  type in the compare while ignoring the value. A dropped or retyped volatile
 *  field still fails; only its drifting value (a timestamp, a counter) is waived. */
function tagVolatile(value: unknown, isVolatile?: (key: string) => boolean): unknown {
  if (!isVolatile) return value;
  if (Array.isArray(value)) return value.map((item) => tagVolatile(item, isVolatile));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = isVolatile(key) ? tagLeaves(item) : tagVolatile(item, isVolatile);
    }
    return out;
  }
  return value;
}

/** Tag scalar leaves under a volatile value, keeping object keys and array length
 *  intact so a dropped or retyped nested field still fails; only the value drifts. */
function tagLeaves(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(tagLeaves);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = tagLeaves(item);
    return out;
  }
  return `<volatile:${value === null ? "null" : typeof value}>`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Published client returned one inner object from an HTTP envelope. */
export function envelopeUnwrapKey(expected: unknown, observed: unknown): string | undefined {
  if (!isRecord(expected) || !isRecord(observed)) return undefined;
  const keys = Object.keys(expected);
  if (keys.length < 2) return undefined;
  for (const key of keys) {
    const inner = expected[key];
    if (!isRecord(inner) && !Array.isArray(inner)) continue;
    if (jsonEqual(inner, observed)) return key;
  }
  return undefined;
}

function stableString(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return JSON.stringify(value);
}

export function normalizeHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const name = key.toLowerCase();
    if (NOISE_HEADERS.has(name)) continue;
    if (name === "accept") out[name] = normalizeAccept(value);
    // Every multipart sender picks its own boundary, so comparing it would fail every
    // multipart call. The media type is the claim under test.
    else if (name === "content-type") out[name] = value.replace(/;\s*boundary=[^;]*/i, "");
    else out[name] = value;
  }
  return out;
}

function normalizeAccept(value: string): string {
  const parts = value.toLowerCase().split(",").map((part) => part.trim().split(";")[0] ?? "");
  if (parts.includes("application/json") || parts.includes("*/*") || parts.includes("application/*")) {
    return "json";
  }
  return parts.sort().join(",");
}

export function meaningfulHeaderDiff(
  expected: Record<string, string> | undefined,
  observed: Record<string, string> | undefined,
): string | undefined {
  if (!expected || !observed) return undefined;
  const left = normalizeHeaders(expected);
  const right = normalizeHeaders(observed);
  for (const name of ["authorization", "content-type"]) {
    if (left[name] !== right[name] && (left[name] || right[name])) {
      return `${name}: expected ${left[name] ?? "absent"}, observed ${right[name] ?? "absent"}`;
    }
  }
  return undefined;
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

function queryMap(search: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [key, value] of new URLSearchParams(search)) {
    (out[key] ??= []).push(value);
  }
  for (const values of Object.values(out)) values.sort();
  return out;
}

/** Compare recorded request URLs. Path encoding is significant. Query order is not. */
export function meaningfulUrlDiff(expected?: string, observed?: string): string | undefined {
  if (!expected || !observed) return undefined;
  const left = rawPathAndSearch(expected);
  const right = rawPathAndSearch(observed);
  if (!left || !right) return undefined;
  const leftDecoded = decodePath(left.path);
  const rightDecoded = decodePath(right.path);
  if (left.path !== right.path) {
    if (leftDecoded === rightDecoded) {
      return `path encoding: expected ${left.path}, observed ${right.path}`;
    }
    return `path: expected ${leftDecoded}, observed ${rightDecoded}`;
  }
  const leftQuery = queryMap(left.search);
  const rightQuery = queryMap(right.search);
  const leftKeys = Object.keys(leftQuery).sort();
  const rightKeys = Object.keys(rightQuery).sort();
  const missing = leftKeys.filter((key) => !rightKeys.includes(key));
  const extra = rightKeys.filter((key) => !leftKeys.includes(key));
  if (missing.length) return `query: missing ${missing.join(", ")}`;
  if (extra.length) return `query: extra ${extra.join(", ")}`;
  for (const key of leftKeys) {
    const leftValues = leftQuery[key] ?? [];
    const rightValues = rightQuery[key] ?? [];
    if (leftValues.length !== rightValues.length) {
      return `query encoding: ${key} expected ${leftValues.length} values, observed ${rightValues.length}`;
    }
    if (JSON.stringify(leftValues) !== JSON.stringify(rightValues)) {
      return `query ${key}: expected ${leftValues.join(",")}, observed ${rightValues.join(",")}`;
    }
  }
  return undefined;
}

const RESPONSE_HEADER_EXACT = new Set([
  "content-type",
  "link",
  "x-next-cursor",
  "next-cursor",
  "x-cursor",
  "x-page",
  "x-total-count",
  "x-total",
  "retry-after",
]);

export function isResponseRelevantHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return RESPONSE_HEADER_EXACT.has(lower) || /rate-?limit/.test(lower);
}

export function contentTypeFamily(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const media = value.toLowerCase().split(";")[0]?.trim() ?? "";
  if (media === "application/json" || media.endsWith("+json")) return "json";
  if (media.startsWith("text/event-stream")) return "sse";
  return media || undefined;
}

export function meaningfulResponseHeaderDiff(
  expected: Record<string, string> | undefined,
  observed: Record<string, string> | undefined,
): string | undefined {
  if (!expected || !observed) return undefined;
  if (!Object.keys(expected).length || !Object.keys(observed).length) return undefined;
  const left = normalizeHeaders(expected);
  const right = normalizeHeaders(observed);
  const leftType = contentTypeFamily(left["content-type"]);
  const rightType = contentTypeFamily(right["content-type"]);
  if (leftType && rightType && leftType !== rightType) {
    return `content-type: expected ${leftType}, observed ${rightType}`;
  }
  for (const name of Object.keys(left)) {
    if (!isResponseRelevantHeader(name) || name === "content-type") continue;
    if (!(name in right)) return `${name}: expected ${left[name]}, observed absent`;
    if (left[name] !== right[name]) return `${name}: expected ${left[name]}, observed ${right[name]}`;
  }
  return undefined;
}

export function bodyKind(body: unknown): "json" | "form" | "empty" | "other" {
  if (body == null || body === "") return "empty";
  if (typeof body === "object") return "json";
  if (typeof body === "string") {
    const text = body.trim();
    if (text.startsWith("{") || text.startsWith("[")) return "json";
    if (text.includes("=") && !text.startsWith("<")) return "form";
  }
  return "other";
}

/** Twilio-class: one side sent JSON, the other sent form fields. */
export function meaningfulBodyEncodingDiff(expected?: unknown, observed?: unknown): string | undefined {
  if (expected === undefined || observed === undefined) return undefined;
  const left = bodyKind(expected);
  const right = bodyKind(observed);
  if (left === right) return undefined;
  if ((left === "json" && right === "form") || (left === "form" && right === "json")) {
    return `body encoding: expected ${left}, observed ${right}`;
  }
  return undefined;
}
