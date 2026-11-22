import type { ApiIR, WebhookAlgorithm } from "../ir.js";
import { pyIdent, PY_TYPE_RESERVED, TS_TYPE_RESERVED } from "../ident.js";
import { parsePythonFloor, pyOptional, pyUnion, usesPep604 } from "../python-floor.js";
import { schemaTypeName, pascalTypeName, collectSchemaRefs, uniqueIdent, docText } from "./shared.js";
import type { LegacyNames } from "./adapter.js";
import { tsType } from "./ts.js";
import { pyType } from "./py-types.js";

const WEBHOOK_DIGESTS: Record<WebhookAlgorithm, { hash: string; hexLength: number }> = {
  "hmac-sha256": { hash: "sha256", hexLength: 64 },
  "hmac-sha512": { hash: "sha512", hexLength: 128 },
};

function webhookEventNames(api: ApiIR, alias: (name: string) => string, taken: Set<string>): Map<string, string> {
  const used = new Set(taken);
  const names = new Map<string, string>();
  for (const event of api.webhooks?.events ?? []) {
    names.set(event.name, uniqueIdent(`${pascalTypeName(alias(event.name))}Event`, used));
  }
  return names;
}

/** Named schemas the payload types lean on. They already live in the generated SDK. */
function webhookSchemaImports(api: ApiIR): string[] {
  const refs = new Set<string>();
  for (const event of api.webhooks?.events ?? []) collectSchemaRefs(event.body, refs);
  return [...refs].filter((name) => api.schemas[name]).sort();
}

export function generateWebhooksTs(api: ApiIR, planned: LegacyNames): string {
  const webhooks = api.webhooks;
  if (!webhooks?.events.length) return "";
  const aliases = new Map(planned.types.ts);
  const imported = webhookSchemaImports(api).map((name) => aliases.get(name) ?? schemaTypeName(name));
  const eventNames = webhookEventNames(api, schemaTypeName, new Set([...imported, ...TS_TYPE_RESERVED, "WebhookEvent"]));
  const payloads = webhooks.events.map((event) => {
    const ident = eventNames.get(event.name) ?? "WebhookPayload";
    const doc = event.summary ?? event.description;
    return `${doc ? `/** ${docText(doc)} */\n` : ""}export type ${ident} = ${tsType(event.body, aliases)};`;
  });
  const union = webhooks.events.map((event) => eventNames.get(event.name) ?? "unknown").join(" | ");
  const signature = webhooks.signature;
  const imports = [
    ...(signature ? [`import { createHmac, timingSafeEqual } from "node:crypto";`] : []),
    ...(imported.length ? [`import type { ${imported.join(", ")} } from "./sdk.ts";`] : []),
  ];
  const head = `// Inbound. Your server receives these; it does not call them.
// Event names: ${webhooks.events.map((event) => event.name).join(", ")}.
${imports.length ? `${imports.join("\n")}\n\n` : ""}${payloads.join("\n\n")}

export type WebhookEvent = ${union};
`;
  if (!signature) {
    return `${head}
// No signature scheme is declared. Add \`webhooks.signature\` to lockstep.yaml
// and regenerate to get a verifier. Lockstep does not guess a vendor scheme.
`;
  }
  const digest = WEBHOOK_DIGESTS[signature.algorithm];
  return `${head}
/** A delivery failed verification. The reason never carries the secret or the signature. */
export class WebhookVerificationError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "WebhookVerificationError";
  }
}

export interface WebhookHeaderBag {
  get(name: string): string | null | undefined;
}

export type WebhookHeaders = WebhookHeaderBag | Record<string, string | string[] | undefined>;

export interface VerifyWebhookOptions {
  /** Defaults to process.env.${signature.secretEnv}. */
  secret?: string;
  /** Seconds since the epoch. Defaults to the clock. */
  nowSeconds?: number;
}

const SIGNATURE_HEADER = ${JSON.stringify(signature.header.toLowerCase())};
const TIMESTAMP_HEADER = ${JSON.stringify(signature.timestampHeader.toLowerCase())};
const SIGNATURE_PREFIX = ${JSON.stringify(signature.prefix ?? "")};
const SIGNED_PAYLOAD = ${JSON.stringify(signature.signedPayload)};
const TOLERANCE_SECONDS = ${signature.toleranceSeconds};
const DIGEST_HEX_LENGTH = ${digest.hexLength};

function headerValue(headers: WebhookHeaders, name: string): string | undefined {
  const bag = headers as WebhookHeaderBag;
  if (typeof bag.get === "function") {
    const found = bag.get(name);
    return typeof found === "string" ? found : undefined;
  }
  let seen: string | undefined;
  for (const [key, value] of Object.entries(headers as Record<string, string | string[] | undefined>)) {
    if (key.toLowerCase() !== name) continue;
    // A repeated header lets a sender pick which copy we read. Refuse to choose.
    if (seen !== undefined || Array.isArray(value)) return undefined;
    if (typeof value === "string") seen = value;
  }
  return seen;
}

function reject(reason: string): never {
  throw new WebhookVerificationError(reason);
}

/**
 * Verifies one delivery and returns its payload.
 *
 * Pass the raw request body. A re-serialized object is not the bytes that were
 * signed. Every failure throws ${"`WebhookVerificationError`"}: there is no return value
 * that means "unverified".
 */
export function verifyWebhook(
  body: string | Uint8Array,
  headers: WebhookHeaders,
  options: VerifyWebhookOptions = {},
): WebhookEvent {
  const secret = options.secret ?? process.env.${signature.secretEnv};
  if (!secret) reject("no webhook secret; set ${signature.secretEnv}");
  const provided = headerValue(headers, SIGNATURE_HEADER);
  if (!provided) reject("missing signature header");
  if (!provided.startsWith(SIGNATURE_PREFIX)) reject("signature does not carry the ${signature.algorithm} prefix");
  const encoded = provided.slice(SIGNATURE_PREFIX.length);
  if (encoded.length !== DIGEST_HEX_LENGTH || !/^[0-9a-fA-F]+$/.test(encoded)) {
    reject("signature is not a ${signature.algorithm} digest");
  }
  const timestamp = headerValue(headers, TIMESTAMP_HEADER);
  if (!timestamp || !/^[0-9]+$/.test(timestamp)) reject("missing or unreadable timestamp header");
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > TOLERANCE_SECONDS) reject("timestamp outside the accepted window");
  const text = typeof body === "string" ? body : Buffer.from(body).toString("utf8");
  const signed = SIGNED_PAYLOAD.replaceAll("{timestamp}", () => timestamp).replaceAll("{body}", () => text);
  const expected = createHmac(${JSON.stringify(digest.hash)}, secret).update(signed, "utf8").digest();
  if (!timingSafeEqual(Buffer.from(encoded, "hex"), expected)) reject("signature does not match");
  try {
    return JSON.parse(text) as WebhookEvent;
  } catch {
    reject("verified delivery carried a body that is not JSON");
  }
}
`;
}

export function generateWebhooksPy(api: ApiIR, planned: LegacyNames, pythonFloor: string): string {
  const webhooks = api.webhooks;
  if (!webhooks?.events.length) return "";
  const pep604 = usesPep604(parsePythonFloor(pythonFloor));
  const aliases = new Map(planned.types.python);
  const imported = webhookSchemaImports(api).map((name) => aliases.get(name) ?? pyIdent(name));
  const eventNames = webhookEventNames(api, pyIdent, new Set([...imported, ...PY_TYPE_RESERVED, "WebhookEvent"]));
  const payloads = webhooks.events.map((event) => {
    const ident = eventNames.get(event.name) ?? "WebhookPayload";
    return `${ident} = ${pyType(event.body, aliases, false, pep604)}`;
  });
  const union = pyUnion(
    webhooks.events.map((event) => eventNames.get(event.name) ?? "object"),
    pep604,
  );
  const signature = webhooks.signature;
  // Import only what the aliases name: nested schema types stay in the types module,
  // and a strict type checker reports an import nothing reads.
  const aliasText = `${payloads.join("\n")}\n${union}`;
  const named = (name: string) => new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`).test(aliasText);
  const typing = pep604 ? [] : [...(signature ? ["Optional"] : []), "Union"].filter((name) => name === "Optional" || named(name));
  const used = imported.filter(named);
  const imports = [
    ...(signature ? ["import hashlib", "import hmac", "import json", "import os", "import time"] : []),
    ...(typing.length ? [`from typing import ${typing.join(", ")}`] : []),
    ...(used.length ? [`from sdk import ${used.join(", ")}`] : []),
  ];
  const head = `"""Inbound. Your server receives these; it does not call them.

Event names: ${webhooks.events.map((event) => event.name).join(", ")}.
"""

from __future__ import annotations

${imports.join("\n")}

${payloads.join("\n")}

WebhookEvent = ${union}
`;
  if (!signature) {
    return `${head}
# No signature scheme is declared for these webhooks, so this module ships the
# payload types and no verifier. A verifier is never guessed from the vendor.
`;
  }
  const digest = WEBHOOK_DIGESTS[signature.algorithm];
  const optStr = pyOptional("str", pep604);
  const optFloat = pyOptional("float", pep604);
  return `${head}
SIGNATURE_HEADER = ${JSON.stringify(signature.header.toLowerCase())}
TIMESTAMP_HEADER = ${JSON.stringify(signature.timestampHeader.toLowerCase())}
SIGNATURE_PREFIX = ${JSON.stringify(signature.prefix ?? "")}
SIGNED_PAYLOAD = ${JSON.stringify(signature.signedPayload)}
TOLERANCE_SECONDS = ${signature.toleranceSeconds}
DIGEST_HEX_LENGTH = ${digest.hexLength}
HEX_DIGITS = "0123456789abcdefABCDEF"


class WebhookVerificationError(Exception):
    """A delivery failed verification. The reason never carries the secret or the signature."""


def _header_value(headers: object, name: str) -> ${optStr}:
    items = getattr(headers, "items", None)
    if callable(items):
        seen = None
        for key, value in items():
            if str(key).lower() != name:
                continue
            # A repeated header lets a sender pick which copy we read. Refuse to choose.
            if seen is not None:
                return None
            seen = value
        return seen if isinstance(seen, str) else None
    getter = getattr(headers, "get", None)
    if callable(getter):
        found = getter(name)
        return found if isinstance(found, str) else None
    return None


def verify_webhook(
    body: object,
    headers: object,
    secret: ${optStr} = None,
    now_seconds: ${optFloat} = None,
) -> WebhookEvent:
    """Verify one delivery and return its payload.

    Pass the raw request body. A re-serialized object is not the bytes that were
    signed. Every failure raises WebhookVerificationError: there is no return
    value that means "unverified".
    """
    key = secret if secret is not None else os.environ.get(${JSON.stringify(signature.secretEnv)})
    if not key:
        raise WebhookVerificationError("no webhook secret; set ${signature.secretEnv}")
    provided = _header_value(headers, SIGNATURE_HEADER)
    if not provided:
        raise WebhookVerificationError("missing signature header")
    if not provided.startswith(SIGNATURE_PREFIX):
        raise WebhookVerificationError("signature does not carry the ${signature.algorithm} prefix")
    encoded = provided[len(SIGNATURE_PREFIX):]
    if len(encoded) != DIGEST_HEX_LENGTH or any(char not in HEX_DIGITS for char in encoded):
        raise WebhookVerificationError("signature is not a ${signature.algorithm} digest")
    stamp = _header_value(headers, TIMESTAMP_HEADER)
    if not stamp or not (stamp.isascii() and stamp.isdigit()):
        raise WebhookVerificationError("missing or unreadable timestamp header")
    now = time.time() if now_seconds is None else now_seconds
    if abs(now - int(stamp)) > TOLERANCE_SECONDS:
        raise WebhookVerificationError("timestamp outside the accepted window")
    text = body.decode("utf-8") if isinstance(body, (bytes, bytearray)) else str(body)
    signed = SIGNED_PAYLOAD.replace("{timestamp}", stamp).replace("{body}", text)
    expected = hmac.new(key.encode("utf-8"), signed.encode("utf-8"), hashlib.${digest.hash}).hexdigest()
    if not hmac.compare_digest(expected, encoded.lower()):
        raise WebhookVerificationError("signature does not match")
    try:
        return json.loads(text)
    except ValueError:
        raise WebhookVerificationError("verified delivery carried a body that is not JSON") from None
`;
}
