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

/** Signature and id-token material. Vendor signature headers are open ended
 *  (x-hub-signature-256, stripe-signature, x-slack-signature) and a bare digest
 *  matches no value pattern, so match the family by key name instead of chasing
 *  a vendor list. Same for a raw JWT parked under id_token, session_token or jwt:
 *  it carries no `Bearer ` prefix for SECRET_PATTERN to find. */
const SENSITIVE_KEY_PATTERN = /(^|[_-])signature([_-]|$)|^(id[_-]token|session[_-]token|jwt)$/;

// A vendor prefix counts only at the start of a word: "departure_date" and "capture_method"
// hold "re_" in the middle and are field names, not keys.
const SECRET_PATTERN =
  /(?:Bearer\s+)?(?<![A-Za-z0-9])(?:polar_oat_|polar_pat_|harbor_test_|sk_|pk_|rk_|re_|oat_|pat_)[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._~+/-]+=*/g;

export const REDACTED = "[REDACTED]";

export function redactString(value: string, extras: string[] = []): string {
  let out = value.replace(SECRET_PATTERN, REDACTED);
  for (const extra of extras) {
    if (!extra) continue;
    out = out.split(extra).join(REDACTED);
  }
  return out;
}

function redactUnknown(
  value: unknown,
  extras: string[],
  redactedKeys: ReadonlySet<string>,
  key?: string,
): unknown {
  if (key) {
    const name = key.toLowerCase();
    if (redactedKeys.has(name) || SENSITIVE_KEY_PATTERN.test(name) || secretLikeKey(name)) return REDACTED;
  }
  if (typeof value === "string") return redactString(value, extras);
  if (Array.isArray(value)) {
    return value.map((item) => redactUnknown(item, extras, redactedKeys));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [name, item] of Object.entries(value)) {
      out[name] = redactUnknown(item, extras, redactedKeys, name);
    }
    return out;
  }
  return value;
}

function secretLikeKey(name: string): boolean {
  const compact = name.toLowerCase().replace(/[-_]/g, "");
  return compact === "password" || compact === "privatekey" || compact.endsWith("secret") ||
    compact.endsWith("key") || compact.includes("token") || compact.includes("credential") || compact.endsWith("signature");
}

export function redactValue(
  value: unknown,
  extras: string[] = [],
  extraKeys: readonly string[] = [],
): unknown {
  const redactedKeys = new Set([
    ...HEADER_KEYS,
    ...VALUE_KEYS,
    ...extraKeys.filter(Boolean).map((key) => key.toLowerCase()),
  ]);
  return redactUnknown(value, extras, redactedKeys);
}

/** True when a header or field name marks its value as a credential. */
export function isSecretKey(name: string): boolean {
  const lower = name.toLowerCase();
  return HEADER_KEYS.has(lower) || VALUE_KEYS.has(lower) || secretLikeKey(name);
}

export function secretsFrom(token?: string, extra: string[] = []): string[] {
  return [...extra, ...(token ? [token] : [])].filter(Boolean);
}
