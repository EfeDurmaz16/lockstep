import { credentialLike } from "../../../src/wire.js";
import { REDACTED, isSecretKey, redactString } from "../../../src/redact.js";
import type { Severity } from "../../../src/severity.js";

/**
 * One real difference between what HTTP did and what a published client did.
 *
 * The audit used to carry a free-text cause and guess severity from it with
 * regexes. A cause like "id: expected string, observed string" said nothing, and
 * a harmless header on a GET read as "Breaks integrations". A structured
 * difference keeps the kind, the location, and a display-safe value for each
 * side, so the cause line, the severity, and the explain view all read the same
 * facts.
 */
export type DifferenceKind =
  | "request.method"
  | "request.origin"
  | "request.path"
  | "request.path-encoding"
  | "request.query"
  | "request.query-encoding"
  | "request.query-order"
  | "request.header"
  | "request.body"
  | "request.body-encoding"
  | "outcome.client-failed"
  | "outcome.http-failed"
  | "outcome.status"
  | "response.header"
  | "value.nulled"
  | "value.missing"
  | "value.extra"
  | "value.renamed"
  | "value.type"
  | "value.changed"
  | "value.length"
  | "value.envelope"
  | "pagination"
  | "stream"
  | "harness";

export interface Difference {
  kind: DifferenceKind;
  /** Where the sides differ: "$.status", "request.query.cursor", "request.header.content-type". */
  path: string;
  /** HTTP side, already safe to print. */
  http: string;
  /** Client side, already safe to print. */
  client: string;
  /** Extra words a kind needs: the renamed-to path, a failure message. */
  detail?: string;
  /** HTTP status the client saw, when the call itself was affected. */
  clientStatus?: number;
  /** False when the client call failed. Request differences that broke the call rank higher. */
  clientOk?: boolean;
}

export type Confidence = "high" | "medium" | "low";

export interface Judgement {
  severity: Severity;
  /** One sentence a buyer reads: what goes wrong for their users. */
  impact: string;
  /** Why this severity, in the words of the severity table in docs/audit.md. */
  reason: string;
}

export interface ConfidenceInput {
  /** Where the client request came from: the wire recorder, the client's own record, or the plan. */
  clientRequest: "wire" | "client-record" | "planned";
  /** The scenario wrote before or at this step, so HTTP and the client may read different state. */
  wroteBefore: boolean;
  /** This step is itself a write: HTTP and the client each made their own resource here. */
  wroteHere?: boolean;
  /** A harness finding is about Lockstep's driver, not the client. */
  harness: boolean;
}

export interface ConfidenceVerdict {
  level: Confidence;
  reasons: string[];
}

/** Values a cause line may print. Everything else prints as a shape. */
export interface DisplayPolicy {
  /** Lowercased field names whose values are never printed (audit redactExtraKeys and header names). */
  hiddenKeys: ReadonlySet<string>;
  /** Credentials this run used. A value that contains one never prints. */
  secrets: readonly string[];
}

export const EMPTY_DISPLAY_POLICY: DisplayPolicy = { hiddenKeys: new Set(), secrets: [] };

export function displayPolicy(hiddenKeys: readonly string[] = [], secrets: readonly (string | undefined)[] = []): DisplayPolicy {
  return {
    hiddenKeys: new Set(hiddenKeys.filter(Boolean).map((key) => key.toLowerCase())),
    secrets: secrets.filter((value): value is string => typeof value === "string" && value.length > 0),
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Short identifiers, enum members, slugs, ISO timestamps, media types. No spaces,
// no "@" (emails are personal data), no quotes.
const SAFE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,47}$/;
const CREDENTIAL_TAG = /^<credential(?::[0-9a-f]{64})?>$/i;
/** A field name that holds a time: created_at, updatedAt, expires_at, timestamp. */
export const TIME_FIELD = /^(created|updated|modified|deleted|timestamp|time|date)$|(_at|_on|_time|_date|At|On|Time|Timestamp)$/;
// Words in a field name that mark personal data. Values under them print as a shape.
const PERSONAL_WORDS = new Set([
  "name", "username", "email", "phone", "mobile", "fax", "address", "street", "city", "zip", "postal", "postcode",
  "ssn", "tin", "dob", "birthday", "birthdate", "passport", "license", "iban", "card", "pan", "cvc", "cvv",
  "number", "code", "ip", "url", "uri", "link",
]);
// Card numbers, phone numbers, SSNs and account numbers: 9 or more digits in a row, or
// written with spaces, dashes, dots or parentheses between them.
const LONG_DIGITS = /\d{9,}/;
const DIGITS_WITH_SEPARATORS = /^[\d\s().+-]+$/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** True when a word in the field name (first_name, postalCode, card) marks personal data. */
export function personalField(field: string | undefined): boolean {
  if (!field) return false;
  const words = field.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/);
  return words.some((word) => PERSONAL_WORDS.has(word));
}

/** True when a field name marks its value as something a report must not print. */
export function hiddenField(field: string | undefined, policy: DisplayPolicy): boolean {
  if (!field) return false;
  const name = field.toLowerCase();
  return policy.hiddenKeys.has(name) || isSecretKey(name) || credentialLike(name);
}

/**
 * Print a value for a cause line. Cause lines land in CI logs, so only values
 * that cannot be personal data print as they are: booleans, null, numbers under
 * 9 digits, epoch times under a time field name, and short tokens (an id, an enum
 * member, a timestamp, a UUID). Everything else prints as its shape: long or
 * free text, emails, URLs, IP addresses, runs of 9 or more digits (cards, phones,
 * SSNs), and any value under a personal field name (first_name, phone, address,
 * card, code). A field whose name marks a secret, or that the audit config names
 * in redactExtraKeys, prints [REDACTED].
 */
export function displayValue(value: unknown, field: string | undefined, policy: DisplayPolicy = EMPTY_DISPLAY_POLICY): string {
  if (value === undefined) return "missing";
  if (hiddenField(field, policy)) return REDACTED;
  if (value === null || typeof value === "boolean") return String(value);
  if (typeof value === "number") return displayNumber(value, field);
  if (typeof value === "string") return personalField(field) ? `<string, ${value.length} chars>` : displayString(value, policy);
  if (Array.isArray(value)) return `array(${value.length})`;
  if (typeof value === "object") return `object(${Object.keys(value as object).length} fields)`;
  return typeof value;
}

function displayNumber(value: number, field: string | undefined): string {
  const digits = String(Math.trunc(Math.abs(value))).length;
  if (personalField(field)) return `<number, ${digits} digits>`;
  const epoch = Number.isInteger(value) && (digits === 10 || digits === 13) && field !== undefined && TIME_FIELD.test(field);
  return digits >= 9 && !epoch ? `<number, ${digits} digits>` : String(value);
}

function displayString(text: string, policy: DisplayPolicy): string {
  if (text === "") return '""';
  if (CREDENTIAL_TAG.test(text)) return "<credential>";
  if (text === REDACTED || redactString(text, [...policy.secrets]) !== text) return REDACTED;
  const personal = LONG_DIGITS.test(text) ||
    (DIGITS_WITH_SEPARATORS.test(text) && (text.match(/\d/g)?.length ?? 0) >= 9) ||
    IPV4.test(text) || text.includes("://");
  if (personal) return `<string, ${text.length} chars>`;
  if (UUID.test(text)) return JSON.stringify(text);
  // A long run with no separator is how API keys, session ids and signatures look.
  const opaque = text.length >= 24 && !/[._:/-]/.test(text);
  if (SAFE_TOKEN.test(text) && !opaque) return JSON.stringify(text);
  return `<string, ${text.length} chars>`;
}

/** Type word for a value, used when a difference is a type change. */
export function kindOf(value: unknown): string {
  if (value === undefined) return "missing";
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

export function renderCause(difference: Difference): string {
  const { kind, path, http, client, detail } = difference;
  switch (kind) {
    case "request.method":
      return `request method: HTTP ${http}, client ${client}`;
    case "request.origin":
      return `request origin: HTTP ${http}, client ${client}`;
    case "request.path":
    case "request.path-encoding": {
      const label = kind === "request.path" ? "request path" : "request path encoding";
      const broke = difference.clientOk === false && difference.clientStatus !== undefined
        ? `; client got ${difference.clientStatus}`
        : difference.clientOk === false ? "; client call failed" : "";
      return `${label}: HTTP ${http}, client ${client}${broke}`;
    }
    case "request.query":
      return `request query ${tail(path, "request.query.")}: HTTP ${http}, client ${client}`;
    case "request.query-encoding":
      return `request query encoding ${tail(path, "request.query.")}: HTTP ${http}, client ${client}`;
    case "request.query-order":
      return `request query order ${tail(path, "request.query.")}: HTTP ${http}, client ${client}`;
    case "request.header":
      return `request header ${tail(path, "request.header.")}: HTTP ${http}, client ${client}`;
    case "response.header":
      return `response header ${tail(path, "response.header.")}: HTTP ${http}, client ${client}`;
    case "request.body":
      return path === "request.body"
        ? `request body: HTTP ${http}, client ${client}`
        : `request body $${tail(path, "request.body")}: HTTP ${http}, client ${client}`;
    case "request.body-encoding":
      return `request body encoding: HTTP ${http}, client ${client}`;
    case "outcome.client-failed":
      return `client failed while HTTP succeeded (HTTP ${http}, client ${client})${detail ? `: ${detail}` : ""}`;
    case "outcome.http-failed":
      return `HTTP failed while the client succeeded (HTTP ${http}, client ${client})${detail ? `: ${detail}` : ""}`;
    case "outcome.status":
      return `status: HTTP ${http}, client ${client}`;
    case "value.renamed":
      return http === client
        ? `${path} renamed to ${detail ?? "?"}, value ${http} on both sides`
        : `${path} renamed to ${detail ?? "?"}: HTTP ${http}, client ${client}`;
    case "value.type":
      return `${path}: HTTP ${http}, client ${client} (type changed)`;
    case "value.length":
      return `${path}: HTTP ${http}, client ${client}`;
    case "value.nulled":
    case "value.missing":
    case "value.extra":
    case "value.changed":
      return `${path}: HTTP ${http}, client ${client}`;
    case "value.envelope":
    case "pagination":
    case "stream":
    case "harness":
      return detail ?? `${path}: HTTP ${http}, client ${client}`;
  }
}

function tail(path: string, prefix: string): string {
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/**
 * Severity by buyer impact. Data loss and wrong values are high or worse. A call
 * the client cannot make, or a value it silently nulls, is critical. Cosmetic
 * differences are low. The table is in docs/audit.md; this switch is that table.
 */
export function judge(difference: Difference): Judgement {
  const failed = difference.clientOk === false;
  switch (difference.kind) {
    case "request.method":
      return { severity: "critical", impact: "The client sends a different HTTP method. It can write where it should read, or the reverse.", reason: "different method: wrong operation" };
    case "request.origin":
      return { severity: "critical", impact: "The client calls another host than the one it was configured with. Calls reach another environment, or a host that is not this API.", reason: "different host: the configured base URL is not used" };
    case "request.path":
      return failed
        ? { severity: "critical", impact: "The client calls an endpoint the API does not serve for this operation. The call fails for every user.", reason: "different path and the client call failed" }
        : { severity: "high", impact: "The client calls a different endpoint than the spec documents. It works only while the server keeps that alias.", reason: "different path that still answered" };
    case "request.path-encoding":
      return { severity: "high", impact: "The client encodes the path differently. Ids with reserved characters reach the wrong resource.", reason: "path encoding changes the resource" };
    case "request.query":
    case "request.query-encoding":
      return { severity: "high", impact: "The client drops or changes a query parameter. Filters and pagination return wrong or incomplete data.", reason: "query change returns wrong data" };
    case "request.query-order":
      return { severity: "medium", impact: "The client sends the repeated values of a query parameter in another order. An API that reads them as precedence (sort) answers in another order.", reason: "repeated query values reordered" };
    case "request.header":
      if (difference.path === "request.header.authorization") {
        return difference.http === "absent"
          ? { severity: "medium", impact: "The client sends a credential to an endpoint that does not need one. The key reaches more places than it must.", reason: "credential sent where none is needed" }
          : { severity: "critical", impact: "The client does not authenticate the way HTTP does. Calls are refused.", reason: "authentication differs" };
      }
      return { severity: "high", impact: "The client sends a different request header. The server can parse the request differently or route it to a sibling operation.", reason: "request header changes request meaning" };
    case "request.body":
    case "request.body-encoding":
      return { severity: "high", impact: "The client writes a different request body. The API stores a wrong or missing value.", reason: "wrong value written" };
    case "outcome.client-failed":
      return /^(401|403)$/.test(difference.client) || /^(404)$/.test(difference.client)
        ? { severity: "critical", impact: "The client fails on a call HTTP accepts. Users cannot do this at all.", reason: "call blocked: client refused or not found" }
        : { severity: "high", impact: "The client throws on a call HTTP accepts. Users see an error the API did not return.", reason: "call blocked: client error" };
    case "outcome.http-failed":
      return { severity: "high", impact: "The client reports success where HTTP failed. Users miss a real error.", reason: "error hidden from the caller" };
    case "outcome.status":
      return { severity: "medium", impact: "The client sees a different status for the same call. Code that branches on status takes the wrong branch.", reason: "status differs, both succeeded" };
    case "response.header":
      return { severity: "medium", impact: "The client sees a different response header. Pagination or retry logic that reads it misbehaves.", reason: "response header differs" };
    case "value.nulled":
      return { severity: "critical", impact: "The client returns null where the API returned a value. Data is lost on every read.", reason: "data loss: value nulled" };
    case "value.missing":
      return { severity: "high", impact: "The client drops a field the API returned. Data is lost.", reason: "data loss: field dropped" };
    case "value.renamed":
      return { severity: "high", impact: "The client returns a field under another name. Code reading the documented name gets nothing.", reason: "data loss: field renamed" };
    case "value.type":
      return { severity: "high", impact: "The client returns a value of another type. Comparisons and arithmetic go wrong.", reason: "wrong value: type changed" };
    case "value.changed":
      return { severity: "high", impact: "The client returns a different value than the API. Users act on wrong data.", reason: "wrong value" };
    case "value.length":
      return { severity: "high", impact: "The client returns a different number of items. Rows are lost or invented.", reason: "data loss: item count differs" };
    case "value.extra":
      return { severity: "low", impact: "The client adds a field the API did not return. Visible, rarely harmful.", reason: "cosmetic: extra field" };
    case "value.envelope":
      return { severity: "informational", impact: "Representation difference. Record it. Do not page anyone.", reason: "representation: envelope unwrapped" };
    case "pagination":
      return { severity: "high", impact: "Paging through results returns different rows. Data is lost or repeated.", reason: "data loss: pagination" };
    case "stream":
      return { severity: "high", impact: "The client reads a different event stream than the API sent.", reason: "wrong value: stream" };
    case "harness":
      return { severity: "high", impact: "Lockstep could not drive this client. This is not a verdict on the client.", reason: "harness could not run the client" };
  }
}

const SEVERITY_RANK: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3, informational: 4 };

/**
 * Differences on one step, worst first: by judged severity, then by path. The
 * first one leads the finding, so a cosmetic extra field never hides a nulled or
 * wrong value that sits next to it.
 */
export function worstFirst(differences: readonly Difference[]): Difference[] {
  return [...differences].sort((left, right) =>
    SEVERITY_RANK[judge(left).severity] - SEVERITY_RANK[judge(right).severity] ||
    (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
}

/** How much a buyer should trust one finding, with the reasons that set it. */
export function confidenceFor(difference: Difference, input: ConfidenceInput): ConfidenceVerdict {
  const reasons: string[] = [];
  let level: Confidence = "high";
  const lower = (to: Confidence, reason: string): void => {
    reasons.push(reason);
    if (to === "low" || (to === "medium" && level === "high")) level = to;
  };
  if (input.harness || difference.kind === "harness") {
    lower("low", "the harness could not run the client, so this says nothing about the client");
  }
  const requestSide = difference.kind.startsWith("request.");
  if (requestSide && input.clientRequest === "client-record") {
    lower("medium", "the client request comes from the client's own record, not from the wire");
  } else if (requestSide && input.clientRequest === "planned") {
    lower("low", "no client request was recorded; the request shown is what Lockstep planned");
  } else if (requestSide) {
    reasons.push("both requests were recorded on the wire");
  }
  const responseSide = difference.kind.startsWith("value.") || difference.kind === "pagination" || difference.kind === "response.header";
  if (responseSide && input.wroteHere) {
    lower("medium", "HTTP and the client each wrote in this step, so the server may have stored or minted different values for each");
  } else if (responseSide && input.wroteBefore) {
    lower("medium", "the scenario wrote before this step, so HTTP and the client may have read different server state");
  } else if (responseSide) {
    reasons.push("no earlier write in the scenario, so HTTP and the client read the same server state");
  }
  if (!reasons.length) reasons.push("direct observation on both sides");
  return { level, reasons };
}
