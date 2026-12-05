import { parseJson } from "./api-promise.ts";

// Webhook signature verification (design 4.12, cut C6): Standard Webhooks (whsec_ secret, "v1,<base64>"
// signatures over id.timestamp.body, any listed signature may match) and the HMAC schemes a kit's lockstep.yaml
// declares under webhooks.signature (hmac-sha256 or hmac-sha512, a literal signature prefix, a signed-content
// template). The timestamp is checked before the signature, against a tolerance in seconds both ways; signatures
// are compared in constant time. Every failure throws: no return value means "unverified".
//
// Two entry points share every check. verifyWebhook computes the HMAC with WebCrypto, so it runs on any host and
// returns a promise. verifyWebhookSync computes it with node:crypto, which it asks the host for at call time (Node,
// Bun, Deno), so this file still loads where there is none.

export type WebhookScheme =
  | { readonly kind: "standard-webhooks" }
  | {
      readonly kind: "hmac-sha256" | "hmac-sha512";
      readonly signatureHeader: string;
      readonly timestampHeader?: string;
      readonly encoding: "hex" | "base64";
      /** The signed text with {timestamp} and {body} filled in, "{timestamp}.{body}" for most APIs. */
      readonly signedContent: string;
      /** A literal the signature header value must start with, such as "v1=" or "sha256="; default none. */
      readonly prefix?: string;
    };

/** A Headers bag (anything with get), or a record such as Node's IncomingHttpHeaders. */
export type WebhookHeaders =
  | { get(name: string): string | null | undefined }
  | Readonly<Record<string, string | readonly string[] | undefined>>;

export interface WebhookVerifyInput {
  readonly payload: string | Uint8Array;
  readonly headers: WebhookHeaders;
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
const DIGITS = /^[0-9]+$/;
type Hash = "SHA-256" | "SHA-512";

/**
 * One header, case-insensitive. In a record, a header given twice (two spellings, or an array) lets a sender pick
 * which copy is read, so it is refused.
 */
function headerOf(headers: WebhookHeaders, name: string): string | undefined {
  if (typeof (headers as { get?: unknown }).get === "function") {
    const found = (headers as { get(name: string): string | null | undefined }).get(name);
    return typeof found === "string" ? found : undefined;
  }
  const lower = name.toLowerCase();
  let seen: string | undefined;
  for (const [key, value] of Object.entries(headers as Readonly<Record<string, string | readonly string[] | undefined>>)) {
    if (key.toLowerCase() !== lower || value === undefined) continue;
    if (seen !== undefined || typeof value !== "string") throw new WebhookVerificationError("missing-header", `the delivery repeats ${name}`);
    seen = value;
  }
  return seen;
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

function checkTimestamp(raw: string, nowS: number, toleranceS: number): void {
  if (!DIGITS.test(raw)) throw new WebhookVerificationError("timestamp", "the webhook timestamp is not a whole number of seconds");
  if (Math.abs(nowS - Number(raw)) > toleranceS) {
    throw new WebhookVerificationError("timestamp", `the webhook timestamp is more than ${toleranceS} s from now`);
  }
}

/** The HMAC to compute and how to judge it. Every check but the digest itself happens here, before any HMAC. */
interface Plan {
  readonly hash: Hash;
  readonly key: Uint8Array<ArrayBuffer>;
  readonly content: string;
  readonly body: string;
  readonly matches: (digest: Uint8Array) => boolean;
}

function plan(input: WebhookVerifyInput): Plan {
  if (!input.secret) throw new WebhookVerificationError("signature", "no webhook secret was given");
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
    return {
      hash: "SHA-256",
      key,
      content: `${id}.${timestamp}.${body}`,
      body,
      matches: (digest) => {
        const expected = toBase64(digest);
        let match = false;
        for (const entry of signatures.split(" ")) {
          const [version, signature] = entry.split(",", 2);
          if (version === "v1" && signature !== undefined && constantTimeEqual(signature, expected)) match = true;
        }
        return match;
      },
    };
  }
  if (scheme.kind !== "hmac-sha256" && scheme.kind !== "hmac-sha512") throw new WebhookVerificationError("signature", "the webhook scheme is not one this runtime verifies");
  const signature = headerOf(input.headers, scheme.signatureHeader);
  const timestamp = scheme.timestampHeader ? headerOf(input.headers, scheme.timestampHeader) : undefined;
  if (!signature || (scheme.timestampHeader && !timestamp)) throw new WebhookVerificationError("missing-header", `the delivery lacks ${scheme.signatureHeader}${scheme.timestampHeader ? ` or ${scheme.timestampHeader}` : ""}`);
  if (timestamp !== undefined) checkTimestamp(timestamp, nowS, toleranceS);
  const prefix = scheme.prefix ?? "";
  return {
    hash: scheme.kind === "hmac-sha512" ? "SHA-512" : "SHA-256",
    key: TEXT.encode(input.secret),
    content: scheme.signedContent.split("{timestamp}").map((part) => part.split("{body}").join(body)).join(timestamp ?? ""),
    body,
    matches: (digest) => {
      // A value without the declared prefix names another scheme: refused, never compared.
      if (!signature.startsWith(prefix)) return false;
      const given = signature.slice(prefix.length);
      return scheme.encoding === "hex" ? constantTimeEqual(given.toLowerCase(), toHex(digest)) : constantTimeEqual(given, toBase64(digest));
    },
  };
}

function finish(step: Plan, digest: Uint8Array): unknown {
  if (!step.matches(digest)) throw new WebhookVerificationError("signature", "the webhook signature does not match");
  try {
    return parseJson(step.body);
  } catch {
    throw new WebhookVerificationError("signature", "the verified webhook body is not JSON");
  }
}

/** Verify a delivery with WebCrypto and return its parsed JSON payload. Throws WebhookVerificationError. */
export async function verifyWebhook(input: WebhookVerifyInput): Promise<unknown> {
  const step = plan(input);
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("webhook verification needs WebCrypto (globalThis.crypto.subtle)");
  const cryptoKey = await subtle.importKey("raw", step.key, { name: "HMAC", hash: step.hash }, false, ["sign"]);
  return finish(step, new Uint8Array(await subtle.sign("HMAC", cryptoKey, TEXT.encode(step.content))));
}

interface NodeCrypto {
  createHmac(algorithm: string, key: Uint8Array): { update(data: Uint8Array): { digest(): Uint8Array } };
}

function nodeCrypto(): NodeCrypto {
  const host = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
  const found = host?.getBuiltinModule?.("node:crypto") as Partial<NodeCrypto> | undefined;
  if (typeof found?.createHmac !== "function") throw new Error("verifyWebhookSync needs node:crypto (Node, Bun or Deno); use verifyWebhook on this host");
  return found as NodeCrypto;
}

/** Verify a delivery synchronously with node:crypto and return its parsed JSON payload. Throws WebhookVerificationError. */
export function verifyWebhookSync(input: WebhookVerifyInput): unknown {
  const step = plan(input);
  const digest = nodeCrypto().createHmac(step.hash === "SHA-512" ? "sha512" : "sha256", step.key).update(TEXT.encode(step.content)).digest();
  return finish(step, new Uint8Array(digest));
}
