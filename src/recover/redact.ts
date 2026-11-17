// Redaction for recorded traffic. Runs on every exchange before it is stored or
// read, so a HAR written by `lockstep record` never holds a credential, and a
// HAR exported from a browser loses its credentials before inference sees it.
//
// Redaction keeps structure and drops values: the auth scheme word (Bearer,
// Basic), header, cookie and query names, and the JSON type of a redacted
// field. That is what inference needs to name the auth scheme and type the
// field; the value is what an attacker needs, and it never survives.
import { isSecretKey, REDACTED, redactString } from "../redact.js";
import type { ExchangeBody, ObservedAuth } from "./types.js";

export { REDACTED };

/** Query parameters that carry credentials rather than inputs. */
export const AUTH_QUERY = /^(api[_-]?key|apikey|key|access[_-]?token|token|auth|auth[_-]?token|signature|sig|client[_-]?secret)$/i;

/** Headers that carry credentials whatever their value looks like. */
const AUTH_HEADERS = new Set(["authorization", "proxy-authorization", "x-api-key", "api-key", "apikey", "x-auth-token", "x-access-token"]);

export interface RedactOptions {
  /** Literal secret values to remove wherever they appear (a token the user passed). */
  secrets?: string[];
  /** Extra field, header or query names whose values are secret. */
  keys?: string[];
}

function secretKey(name: string, options: RedactOptions): boolean {
  const lower = name.toLowerCase();
  return isSecretKey(lower) || AUTH_QUERY.test(lower) || (options.keys ?? []).some((key) => key.toLowerCase() === lower);
}

function scrub(value: string, options: RedactOptions): string {
  return redactString(value, options.secrets ?? []);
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
    else if (AUTH_HEADERS.has(name) || secretKey(name, options)) out[name] = REDACTED;
    else out[name] = scrub(value, options);
  }
  return out;
}

export function redactUrl(raw: string, options: RedactOptions = {}): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return scrub(raw, options);
  }
  url.username = "";
  url.password = "";
  const pairs = [...url.searchParams.entries()];
  if (pairs.length) {
    const next = new URLSearchParams();
    for (const [name, value] of pairs) next.append(name, secretKey(name, options) ? REDACTED : scrub(value, options));
    url.search = next.toString();
  }
  // URLSearchParams encodes the brackets; put them back so a reader sees [REDACTED].
  return url.href.replace(/%5BREDACTED%5D/g, REDACTED);
}

/** Replace secret values and keep the JSON type: a redacted number stays a number. */
export function redactJson(value: unknown, options: RedactOptions = {}, key?: string): unknown {
  if (key !== undefined && secretKey(key, options)) {
    if (typeof value === "string") return REDACTED;
    if (typeof value === "number") return 0;
    if (Array.isArray(value)) return value.map((item) => (typeof item === "string" ? REDACTED : redactJson(item, options)));
  }
  if (typeof value === "string") return scrub(value, options);
  if (Array.isArray(value)) return value.map((item) => redactJson(item, options));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [name, item] of Object.entries(value)) out[name] = redactJson(item, options, name);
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

export function redactBody(body: ExchangeBody, options: RedactOptions = {}): ExchangeBody {
  const out: ExchangeBody = { mediaType: body.mediaType };
  if (body.fields) {
    out.fields = body.fields.map((field) => ({
      name: field.name,
      ...(field.file ? { file: true } : {}),
      ...(field.value !== undefined ? { value: secretKey(field.name, options) ? REDACTED : scrub(field.value, options) } : {}),
    }));
  }
  if (body.text !== undefined) {
    if (isJsonMedia(body.mediaType)) {
      try {
        out.text = JSON.stringify(redactJson(JSON.parse(body.text), options));
      } catch {
        out.text = scrub(body.text, options);
      }
    } else if (isFormMedia(body.mediaType)) {
      const params = new URLSearchParams(body.text);
      const next = new URLSearchParams();
      for (const [name, value] of params) next.append(name, secretKey(name, options) ? REDACTED : scrub(value, options));
      out.text = next.toString().replace(/%5BREDACTED%5D/g, REDACTED);
    } else {
      out.text = scrub(body.text, options);
    }
  }
  return out;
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
    if (AUTH_HEADERS.has(name) || (isSecretKey(name) && !/^(content|accept|idempotency)/.test(name))) return { kind: "apiKey", in: "header", name };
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
