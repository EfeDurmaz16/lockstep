import { CONSTANTS } from "./constants.ts";
import { isUploadValue } from "./multipart.ts";

// Header, query and body redaction for request and response records and error bodies. Moved out of the
// errors module of the template. The sensitive names come from the kit's auth schemes: every scheme that
// puts a credential in a header or a cookie adds its name to the header set, a query scheme to the query set.

function credentialNameSets(): { headers: string[]; query: string[] } {
  const headers = new Set(["authorization", "proxy-authorization", "cookie", "set-cookie"]);
  const query = new Set<string>();
  for (const scheme of CONSTANTS.authSchemes) {
    const placement = scheme.placement;
    if (typeof placement !== "object") continue;
    if ("query" in placement) query.add(placement.query.toLowerCase());
    else if ("header" in placement) headers.add(placement.header.toLowerCase());
    else headers.add(placement.cookie.toLowerCase());
  }
  return { headers: [...headers].sort(), query: [...query].sort() };
}

const CREDENTIAL_NAMES = credentialNameSets();
export const SENSITIVE_HEADER_NAMES: Set<string> = new Set<string>(CREDENTIAL_NAMES.headers);
export const SENSITIVE_QUERY_NAMES: Set<string> = new Set<string>(CREDENTIAL_NAMES.query);
export const ALWAYS_SENSITIVE_HEADER_NAMES: Set<string> = new Set(["authorization", "proxy-authorization", "cookie", "set-cookie"]);

export function credentialLike(name: string): boolean {
  const compact = name.toLowerCase().replace(/[-_]/g, "");
  return compact === "password" || compact === "privatekey" || compact.endsWith("secret") || compact.endsWith("key") || compact.includes("token") || compact.includes("credential") || compact.endsWith("signature");
}

export function bodyCredentialLike(name: string): boolean {
  const compact = name.toLowerCase().replace(/[-_]/g, "");
  return credentialLike(name) || compact === "password" || compact.endsWith("secret") || compact === "privatekey";
}

export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([key, value]) => [
    key,
    ALWAYS_SENSITIVE_HEADER_NAMES.has(key.toLowerCase()) || SENSITIVE_HEADER_NAMES.has(key.toLowerCase()) || credentialLike(key) ? "[REDACTED]" : value,
  ]));
}

export function redactUrl(url: URL, pathTemplate?: string): string {
  const copy = new URL(url.toString());
  if (pathTemplate) {
    const actual = copy.pathname.split("/");
    const template = pathTemplate.split("/");
    const start = actual.length - template.length;
    for (let index = 0; index < template.length; index += 1) {
      const match = /^\{([^}]+)\}$/.exec(template[index] ?? "");
      const actualIndex = start + index;
      if (!match || actualIndex < 0 || !credentialLike(match[1]!)) continue;
      actual[actualIndex] = "[REDACTED]";
    }
    copy.pathname = actual.join("/");
  }
  for (const key of [...copy.searchParams.keys()]) {
    if (SENSITIVE_QUERY_NAMES.has(key.toLowerCase()) || credentialLike(key)) copy.searchParams.set(key, "[REDACTED]");
  }
  return copy.toString();
}

export function redactBody(value: unknown, seen: WeakSet<object> = new WeakSet<object>()): unknown {
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Blob || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return "[BINARY]";
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => redactBody(item, seen));
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [
    key,
    bodyCredentialLike(key) ? "[REDACTED]" : key === "data" && isUploadValue(value) ? "[BINARY]" : redactBody(item, seen),
  ]));
}
