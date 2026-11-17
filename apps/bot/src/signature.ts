// Webhook signature check. GitHub signs the raw request body with HMAC
// SHA-256 keyed by the App's webhook secret and sends
// `X-Hub-Signature-256: sha256=<64 hex>`. The check runs on the exact bytes
// received, before any JSON parse, and compares in constant time.
//
// Two secrets may be configured so the operator can rotate without dropping
// deliveries: the current one and the previous one. Both are tried; each
// comparison is constant time.

import { constantTimeEqual, fromHex, toHex, utf8 } from "./bytes.js";

export type SignatureFailure =
  | "missing_signature"
  | "malformed_signature"
  | "no_secret_configured"
  | "signature_mismatch";

export type SignatureResult = { ok: true } | { ok: false; reason: SignatureFailure };

const PREFIX = "sha256=";
const MAC_BYTES = 32;

export async function hmacSha256(secret: string, body: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    utf8(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
}

export async function signatureHeader(secret: string, body: Uint8Array): Promise<string> {
  return PREFIX + toHex(await hmacSha256(secret, body));
}

export async function verifySignature(
  secrets: readonly string[],
  body: Uint8Array,
  header: string | null,
): Promise<SignatureResult> {
  const usable = secrets.filter((secret) => secret.length > 0);
  if (usable.length === 0) return { ok: false, reason: "no_secret_configured" };
  if (header === null || header.length === 0) return { ok: false, reason: "missing_signature" };
  if (!header.startsWith(PREFIX)) return { ok: false, reason: "malformed_signature" };
  const given = fromHex(header.slice(PREFIX.length));
  if (given === null || given.length !== MAC_BYTES) return { ok: false, reason: "malformed_signature" };

  let matched = false;
  for (const secret of usable) {
    const expected = await hmacSha256(secret, body);
    // No short circuit: every configured secret is checked.
    if (constantTimeEqual(expected, given)) matched = true;
  }
  return matched ? { ok: true } : { ok: false, reason: "signature_mismatch" };
}
