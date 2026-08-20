const HEADER_KEYS = new Set([
  "authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-access-token",
  "x-auth-token",
  "proxy-authorization",
]);

const VALUE_KEYS = new Set([
  "authorization",
  "token",
  "access_token",
  "refresh_token",
  "api_key",
  "apikey",
  "password",
  "secret",
  "client_secret",
  "private_key",
  "credit_card",
  "card_number",
  "ssn",
]);

const SECRET_PATTERN =
  /(?:Bearer\s+)?(?:polar_oat_|polar_pat_|harbor_test_|sk_|pk_|rk_|re_|oat_|pat_)[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._~+/-]+=*/g;

export const REDACTED = "[REDACTED]";

export function redactString(value: string, extras: string[] = []): string {
  let out = value.replace(SECRET_PATTERN, REDACTED);
  for (const extra of extras) {
    if (!extra) continue;
    out = out.split(extra).join(REDACTED);
  }
  return out;
}

export function redactValue(value: unknown, extras: string[] = [], key?: string): unknown {
  if (key && (HEADER_KEYS.has(key.toLowerCase()) || VALUE_KEYS.has(key.toLowerCase()))) {
    return REDACTED;
  }
  if (typeof value === "string") return redactString(value, extras);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, extras));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [name, item] of Object.entries(value)) {
      out[name] = redactValue(item, extras, name);
    }
    return out;
  }
  return value;
}

export function secretsFrom(token?: string, extra: string[] = []): string[] {
  return [...extra, ...(token ? [token] : [])].filter(Boolean);
}
