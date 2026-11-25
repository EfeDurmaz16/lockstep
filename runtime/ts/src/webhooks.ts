import { parseJson } from "./api-promise.ts";

// Webhook signature verification (design 4.12, cut C6) through WebCrypto: Standard Webhooks (whsec_ secret,
// "v1,<base64>" signatures over id.timestamp.body, any listed signature may match) and a plain HMAC-SHA256
// scheme a kit configures. The timestamp is checked before the signature, against a tolerance in seconds
// both ways; signatures are compared in constant time.

export type WebhookScheme =
  | { readonly kind: "standard-webhooks" }
  | {
      readonly kind: "hmac-sha256";
      readonly signatureHeader: string;
      readonly timestampHeader?: string;
      readonly encoding: "hex" | "base64";
      /** The signed text with {timestamp} and {body} filled in, "{timestamp}.{body}" for most APIs. */
      readonly signedContent: string;
    };

export interface WebhookVerifyInput {
  readonly payload: string | Uint8Array;
  readonly headers: Record<string, string> | Headers;
  readonly secret: string;
  /** Default 300 (contract.webhooks.toleranceS). */
  readonly toleranceS?: number;
  /** Default standard-webhooks. */
  readonly scheme?: WebhookScheme;
  /** The clock, Unix seconds; default now. */
  readonly nowS?: number;
}

export type WebhookFailure = "signature" | "timestamp" | "missing-header";

export class WebhookVerificationError extends Error {
  readonly reason: WebhookFailure;
  constructor(reason: WebhookFailure, message: string) {
    super(message);
    this.name = "WebhookVerificationError";
    this.reason = reason;
  }
}

const TEXT = new TextEncoder();

function headerOf(headers: Record<string, string> | Headers, name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) if (key.toLowerCase() === lower) return value;
  return undefined;
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> | undefined {
  try {
    return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
  } catch {
    return undefined;
  }
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Equal strings, in time that does not depend on where they first differ. */
export function constantTimeEqual(a: string, b: string): boolean {
  const left = TEXT.encode(a);
  const right = TEXT.encode(b);
  let diff = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return diff === 0;
}

async function hmac(key: Uint8Array<ArrayBuffer>, content: string): Promise<Uint8Array> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("webhook verification needs WebCrypto (globalThis.crypto.subtle)");
  const cryptoKey = await subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await subtle.sign("HMAC", cryptoKey, TEXT.encode(content)));
}

function checkTimestamp(raw: string, nowS: number, toleranceS: number): void {
  const at = Number(raw);
  if (!Number.isFinite(at) || Math.abs(nowS - at) > toleranceS) {
    throw new WebhookVerificationError("timestamp", `the webhook timestamp is more than ${toleranceS} s from now`);
  }
}

/** Verify a delivery and return its parsed payload (JSON, or the text when it is not JSON). Throws WebhookVerificationError. */
export async function verifyWebhook(input: WebhookVerifyInput): Promise<unknown> {
  const body = typeof input.payload === "string" ? input.payload : new TextDecoder().decode(input.payload);
  const toleranceS = input.toleranceS ?? 300;
  const nowS = input.nowS ?? Math.floor(Date.now() / 1000);
  const scheme = input.scheme ?? { kind: "standard-webhooks" };
  if (scheme.kind === "standard-webhooks") {
    const id = headerOf(input.headers, "webhook-id") ?? headerOf(input.headers, "svix-id");
    const timestamp = headerOf(input.headers, "webhook-timestamp") ?? headerOf(input.headers, "svix-timestamp");
    const signatures = headerOf(input.headers, "webhook-signature") ?? headerOf(input.headers, "svix-signature");
    if (!id || !timestamp || !signatures) throw new WebhookVerificationError("missing-header", "the delivery lacks webhook-id, webhook-timestamp or webhook-signature");
    checkTimestamp(timestamp, nowS, toleranceS);
    const key = fromBase64(input.secret.startsWith("whsec_") ? input.secret.slice("whsec_".length) : input.secret);
    if (!key) throw new WebhookVerificationError("signature", "the webhook secret is not base64");
    const expected = toBase64(await hmac(key, `${id}.${timestamp}.${body}`));
    let match = false;
    for (const entry of signatures.split(" ")) {
      const [version, signature] = entry.split(",", 2);
      if (version === "v1" && signature !== undefined && constantTimeEqual(signature, expected)) match = true;
    }
    if (!match) throw new WebhookVerificationError("signature", "no webhook signature matches");
  } else {
    const signature = headerOf(input.headers, scheme.signatureHeader);
    const timestamp = scheme.timestampHeader ? headerOf(input.headers, scheme.timestampHeader) : undefined;
    if (!signature || (scheme.timestampHeader && !timestamp)) throw new WebhookVerificationError("missing-header", `the delivery lacks ${scheme.signatureHeader}${scheme.timestampHeader ? ` or ${scheme.timestampHeader}` : ""}`);
    if (timestamp !== undefined) checkTimestamp(timestamp, nowS, toleranceS);
    const content = scheme.signedContent.split("{timestamp}").map((part) => part.split("{body}").join(body)).join(timestamp ?? "");
    const digest = await hmac(TEXT.encode(input.secret), content);
    const expected = scheme.encoding === "hex" ? toHex(digest) : toBase64(digest);
    if (!constantTimeEqual(scheme.encoding === "hex" ? signature.toLowerCase() : signature, expected)) throw new WebhookVerificationError("signature", "the webhook signature does not match");
  }
  try {
    return parseJson(body);
  } catch {
    return body;
  }
}
