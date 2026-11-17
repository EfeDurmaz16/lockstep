// Redaction for recorded traffic. Runs on every exchange before it is stored or
// read, so a HAR written by `lockstep record` never holds a credential, and a
// HAR exported from a browser loses its credentials before inference sees it.
//
// Redaction keeps structure and drops values: the auth scheme word (Bearer,
// Basic), header, cookie and query names, and the JSON type of a redacted
// field. That is what inference needs to name the auth scheme and type the
// field; the value is what an attacker needs, and it never survives.
//
// Bodies are redacted by what they hold, not by the media type they declare:
// `curl -d '{"password":"x"}'` sends JSON labeled as a form, and a test client
// may send JSON as text/plain. Text that parses as JSON is redacted as JSON;
// other text loses every value next to a credential name (form pairs, XML
// elements, JSON-looking pairs). Known secret values are removed from string
// values only, never from property names, so the shape of the data survives.
import { REDACTED, redactString } from "../redact.js";
import { isCredentialName, isSecretField, looksLikePathSecret, scrubNamedValues, SecretMatcher } from "./secrets.js";
import type { Exchange, ExchangeBody, ObservedAuth } from "./types.js";

export { REDACTED };

/** Query parameters that carry credentials rather than inputs. */
export const AUTH_QUERY = /^(api[_-]?key|apikey|key|access[_-]?token|token|auth|auth[_-]?token|signature|sig|client[_-]?secret)$/i;

/** Headers that carry credentials whatever their value looks like. */
export const AUTH_HEADERS = new Set(["authorization", "proxy-authorization", "x-api-key", "api-key", "apikey", "x-auth-token", "x-access-token"]);

export interface RedactOptions {
  /** Literal secret values to remove wherever they appear (a token the user passed). */
  secrets?: string[];
  /** Extra field, header or query names whose values are secret. */
  keys?: string[];
  /** A matcher that already holds the secrets (the recorder shares one across exchanges). */
  matcher?: SecretMatcher;
}

const matchers = new WeakMap<RedactOptions, SecretMatcher>();

function matcherOf(options: RedactOptions): SecretMatcher {
  if (options.matcher) return options.matcher;
  let matcher = matchers.get(options);
  if (!matcher) {
    matcher = new SecretMatcher(options.secrets ?? []);
    matchers.set(options, matcher);
  }
  return matcher;
}

/** A field whose own value is replaced: broad (any *key, *token, *secret name). */
function secretField(name: string, options: RedactOptions, parent?: string): boolean {
  return isSecretField(name, options.keys ?? [], parent);
}

/** A query parameter or header whose value is a credential: anchored, so sort_key and page_token keep their values. */
function credentialName(name: string, options: RedactOptions): boolean {
  return AUTH_QUERY.test(name) || isCredentialName(name, options.keys ?? []);
}

/** Remove known secrets, token shapes and values next to credential names from one string value. */
export function scrubString(value: string, options: RedactOptions = {}): string {
  if (!value || value === REDACTED) return value;
  // An echoed JSON body arrives as one string value: redact it as the JSON it is.
  const json = value.length > 1 ? parseJsonText(value) : { ok: false as const };
  if (json.ok && json.value && typeof json.value === "object") return JSON.stringify(redactJson(json.value, options));
  const named = scrubNamedValues(value, (name) => secretField(name, options));
  return matcherOf(options).scrub(redactString(named));
}

/** Bearer abc becomes Bearer [REDACTED]: the scheme names the auth, the rest is the secret. */
function redactAuthorization(value: string): string {
  const match = /^\s*([A-Za-z][A-Za-z0-9_-]*)\s+\S/.exec(value);
  return match ? `${match[1]} ${REDACTED}` : REDACTED;
}

function redactCookie(value: string): string {
  return value
    .split(";")
    .map((pair) => pair.trim())
    .filter(Boolean)
    .map((pair) => `${pair.split("=")[0]!.trim()}=${REDACTED}`)
    .join("; ");
}

function redactSetCookie(value: string): string {
  // Only the name survives; attributes can carry a domain but never matter for a spec.
  return `${(value.split(";")[0] ?? "").split("=")[0]!.trim()}=${REDACTED}`;
}

export function redactHeaders(headers: Record<string, string>, options: RedactOptions = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [rawName, value] of Object.entries(headers)) {
    const name = rawName.toLowerCase();
    if (name === "authorization" || name === "proxy-authorization") out[name] = redactAuthorization(value);
    else if (name === "cookie") out[name] = redactCookie(value);
    else if (name === "set-cookie") out[name] = value.split("\n").map(redactSetCookie).join("\n");
    else if (AUTH_HEADERS.has(name) || secretField(name, options) || credentialName(name, options)) out[name] = REDACTED;
    else out[name] = scrubString(value, options);
  }
  return out;
}

/**
 * A path segment that holds a credential is replaced whole: a bot token
 * (/bot123:AAF.../getMe), a JWT, a vendor key, or a value the recording
 * already knows is secret. Recovery reads [REDACTED] as a {token} hole.
 */
function redactSegment(raw: string, options: RedactOptions): string {
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    /* keep raw */
  }
  if (decoded === REDACTED) return raw;
  // Not redactString: its re_ and pk_ prefixes are also id prefixes (re_ is a Stripe refund id).
  if (looksLikePathSecret(decoded)) return REDACTED;
  const matcher = matcherOf(options);
  if (matcher.hits(decoded) || matcher.hits(raw)) return REDACTED;
  return raw;
}

export function redactUrl(raw: string, options: RedactOptions = {}): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return scrubString(raw, options);
  }
  url.username = "";
  url.password = "";
  const segments = url.pathname.split("/");
  const redactedPath = segments.map((segment) => (segment ? redactSegment(segment, options) : segment)).join("/");
  if (redactedPath !== url.pathname) url.pathname = redactedPath;
  const pairs = [...url.searchParams.entries()];
  if (pairs.length) {
    const next = new URLSearchParams();
    for (const [name, value] of pairs) next.append(name, credentialName(name, options) ? REDACTED : scrubString(value, options));
    url.search = next.toString();
  }
  // URL and URLSearchParams encode the brackets; put them back so a reader sees [REDACTED].
  return url.href.replace(/%5BREDACTED%5D/gi, REDACTED);
}

/** Every leaf of a value under a secret name: strings become [REDACTED], numbers 0, structure and other types stay. */
function redactLeaves(value: unknown): unknown {
  if (typeof value === "string") return REDACTED;
  if (typeof value === "number") return 0;
  if (Array.isArray(value)) return value.map(redactLeaves);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, redactLeaves(item)]));
  return value;
}

/** Replace secret values and keep the JSON type: a redacted number stays a number. */
export function redactJson(value: unknown, options: RedactOptions = {}, key?: string, parent?: string): unknown {
  if (key !== undefined && secretField(key, options, parent)) return redactLeaves(value);
  if (typeof value === "string") return scrubString(value, options);
  if (Array.isArray(value)) return value.map((item) => redactJson(item, options, undefined, key ?? parent));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [name, item] of Object.entries(value)) out[name] = redactJson(item, options, name, key);
    return out;
  }
  return value;
}

export function isJsonMedia(mediaType: string): boolean {
  const base = mediaType.split(";")[0]!.trim().toLowerCase();
  return base === "application/json" || base.endsWith("+json") || base === "text/json";
}

export function isFormMedia(mediaType: string): boolean {
  return mediaType.split(";")[0]!.trim().toLowerCase() === "application/x-www-form-urlencoded";
}

/** Text that is a JSON object or array, whatever media type it was sent under. */
export function parseJsonText(text: string | undefined): { ok: true; value: unknown } | { ok: false } {
  if (text === undefined) return { ok: false };
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

export function redactBody(body: ExchangeBody, options: RedactOptions = {}): ExchangeBody {
  const out: ExchangeBody = { mediaType: body.mediaType };
  if (body.fields) {
    out.fields = body.fields.map((field) => ({
      name: field.name,
      ...(field.file ? { file: true } : {}),
      ...(field.value !== undefined ? { value: secretField(field.name, options) ? REDACTED : scrubString(field.value, options) } : {}),
    }));
  }
  if (body.text !== undefined) {
    const json = parseJsonText(body.text);
    if (json.ok) {
      out.text = JSON.stringify(redactJson(json.value, options));
    } else if (isFormMedia(body.mediaType)) {
      const params = new URLSearchParams(body.text);
      const next = new URLSearchParams();
      for (const [name, value] of params) next.append(name, secretField(name, options) ? REDACTED : scrubString(value, options));
      out.text = next.toString().replace(/%5BREDACTED%5D/g, REDACTED);
    } else {
      out.text = scrubString(body.text, options);
    }
  }
  return out;
}

function hitsBody(body: ExchangeBody | undefined, matcher: SecretMatcher): boolean {
  if (!body) return false;
  return (body.text !== undefined && matcher.hits(body.text)) || (body.fields ?? []).some((field) => field.value !== undefined && matcher.hits(field.value));
}

/** True when an already redacted exchange still holds a secret the matcher learned later. */
export function exchangeHits(exchange: Exchange, matcher: SecretMatcher): boolean {
  return matcher.hits(exchange.url)
    || Object.values(exchange.requestHeaders).some((value) => matcher.hits(value))
    || Object.values(exchange.responseHeaders).some((value) => matcher.hits(value))
    || hitsBody(exchange.requestBody, matcher)
    || hitsBody(exchange.responseBody, matcher);
}

/** Redact every part of an exchange. Idempotent: running it again on its output changes nothing. */
export function redactExchange(exchange: Exchange, options: RedactOptions = {}): Exchange {
  return {
    ...exchange,
    url: redactUrl(exchange.url, options),
    requestHeaders: redactHeaders(exchange.requestHeaders, options),
    ...(exchange.requestBody ? { requestBody: redactBody(exchange.requestBody, options) } : {}),
    responseHeaders: redactHeaders(exchange.responseHeaders, options),
    ...(exchange.responseBody ? { responseBody: redactBody(exchange.responseBody, options) } : {}),
  };
}

/** Read the auth a request used from its (redacted) headers and URL. */
export function authFromRequest(headers: Record<string, string>, url: string): ObservedAuth | undefined {
  const authorization = headers.authorization;
  if (authorization) {
    const scheme = /^\s*([A-Za-z]+)/.exec(authorization)?.[1]?.toLowerCase();
    if (scheme === "basic") return { kind: "http", scheme: "basic" };
    return { kind: "http", scheme: "bearer" };
  }
  for (const name of Object.keys(headers)) {
    if (name === "proxy-authorization" || name === "cookie") continue;
    if (AUTH_HEADERS.has(name) || (isSecretField(name) && !/^(content|accept|idempotency|x-(csrf|xsrf|session))/.test(name))) return { kind: "apiKey", in: "header", name };
  }
  try {
    for (const name of new URL(url).searchParams.keys()) if (AUTH_QUERY.test(name)) return { kind: "apiKey", in: "query", name };
  } catch {
    /* not a URL */
  }
  return undefined;
}

/** Every credential-looking string left in a text. Used by tests and by `record` as a last check. */
export function leakedSecrets(text: string, secrets: string[]): string[] {
  return secrets.filter((secret) => secret && text.includes(secret));
}
