// The kit's webhooks modules: generated event types, plus a thin verifyWebhook that hands the scheme the model
// planned (TransportPlan.webhooks, from lockstep.yaml webhooks.signature or the declared Standard Webhooks headers)
// to the vendored runtime's verifier (design-pr6 6.7 and I.6). No HMAC, header parsing or comparison is generated:
// the runtimes own them, and runtime/testdata/webhook-schemes.json holds the schemes in three languages.
import type { ApiIR } from "../ir.js";
import type { WebhookPlan } from "../client/transport.js";
import { pyIdent, PY_TYPE_RESERVED, TS_TYPE_RESERVED } from "../ident.js";
import { parsePythonFloor, pyOptional, pyUnion, usesPep604 } from "../python-floor.js";
import { schemaTypeName, pascalTypeName, collectSchemaRefs, uniqueIdent, docText } from "./shared.js";
import type { LegacyNames } from "./adapter.js";
import { pyType, tsType } from "./docs-helpers.js";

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

const NO_SCHEME = "No signature scheme is declared. Add `webhooks.signature` to lockstep.yaml and regenerate to get a verifier. Lockstep does not guess a vendor scheme.";

/** The runtime's WebhookScheme value for the plan, as TypeScript source. */
function tsScheme(plan: WebhookPlan): string {
  if (plan.scheme === "standard-webhooks") return `{ kind: "standard-webhooks" }`;
  const fields = [
    `kind: ${JSON.stringify(plan.scheme)}`,
    `signatureHeader: ${JSON.stringify(plan.signatureHeader ?? "")}`,
    ...(plan.timestampHeader ? [`timestampHeader: ${JSON.stringify(plan.timestampHeader)}`] : []),
    `encoding: ${JSON.stringify(plan.encoding ?? "hex")}`,
    `signedContent: ${JSON.stringify(plan.payload)}`,
    ...(plan.prefix ? [`prefix: ${JSON.stringify(plan.prefix)}`] : []),
  ];
  return `{\n  ${fields.join(",\n  ")},\n}`;
}

/** webhooks.ts: the event types, and with a planned scheme a verifyWebhook over the runtime's verifyWebhookSync. */
export function generateWebhooksTs(api: ApiIR, planned: LegacyNames): string {
  const webhooks = api.webhooks;
  if (!webhooks?.events.length) return "";
  const plan = planned.model.transport.webhooks;
  const aliases = new Map(planned.types.ts);
  const imported = webhookSchemaImports(api).map((name) => aliases.get(name) ?? schemaTypeName(name));
  const eventNames = webhookEventNames(api, schemaTypeName, new Set([...imported, ...TS_TYPE_RESERVED, "WebhookEvent"]));
  const payloads = webhooks.events.map((event) => {
    const ident = eventNames.get(event.name) ?? "WebhookPayload";
    const doc = event.summary ?? event.description;
    return `${doc ? `/** ${docText(doc)} */\n` : ""}export type ${ident} = ${tsType(event.body, aliases)};`;
  });
  const union = webhooks.events.map((event) => eventNames.get(event.name) ?? "unknown").join(" | ");
  const imports = [
    ...(plan ? [`import { verifyWebhookSync, WebhookVerificationError, type WebhookHeaders, type WebhookScheme } from "./sdk/core/index.ts";`] : []),
    ...(imported.length ? [`import type { ${imported.join(", ")} } from "./sdk.ts";`] : []),
  ];
  const head = `// Inbound. Your server receives these; it does not call them.
// Event names: ${webhooks.events.map((event) => event.name).join(", ")}.
${imports.length ? `${imports.join("\n")}\n\n` : ""}${payloads.join("\n\n")}

export type WebhookEvent = ${union};
`;
  if (!plan) return `${head}\n// ${NO_SCHEME}\n`;
  return `${head}
export { WebhookVerificationError };
export type { WebhookHeaders };

export interface VerifyWebhookOptions {
  /** Defaults to process.env.${plan.secretEnv}. */
  secret?: string;
  /** Seconds since the epoch. Defaults to the clock. */
  nowSeconds?: number;
}

/** The signing scheme this kit verifies. The runtime's verifier (sdk/core/webhooks.ts) does every check. */
export const WEBHOOK_SCHEME: WebhookScheme = ${tsScheme(plan)};
${plan.toleranceS !== undefined ? `const TOLERANCE_SECONDS = ${plan.toleranceS};\n` : ""}const SECRET_ENV = ${JSON.stringify(plan.secretEnv)};

/**
 * Verifies one delivery and returns its payload.
 *
 * Pass the raw request body. A re-serialized object is not the bytes that were
 * signed. Every failure throws \`WebhookVerificationError\`: there is no return value
 * that means "unverified".
 */
export function verifyWebhook(
  body: string | Uint8Array,
  headers: WebhookHeaders,
  options: VerifyWebhookOptions = {},
): WebhookEvent {
  const secret = options.secret ?? process.env[SECRET_ENV];
  if (!secret) throw new WebhookVerificationError("signature", \`no webhook secret; set \${SECRET_ENV}\`);
  return verifyWebhookSync({
    payload: body,
    headers,
    secret,
    scheme: WEBHOOK_SCHEME,
${plan.toleranceS !== undefined ? "    toleranceS: TOLERANCE_SECONDS,\n" : ""}    ...(options.nowSeconds === undefined ? {} : { nowS: options.nowSeconds }),
  }) as WebhookEvent;
}
`;
}

/** The keyword arguments of the runtime call for the plan, as Python source lines. */
function pyCall(plan: WebhookPlan): { fn: string; lines: string[] } {
  const tolerance = plan.toleranceS !== undefined ? [`tolerance_s=${plan.toleranceS},`] : [];
  if (plan.scheme === "standard-webhooks") return { fn: "_verify_standard_webhook", lines: ["payload=body,", "headers=headers,", "secret=key,", ...tolerance, "now=now_seconds,"] };
  return {
    fn: "verify_hmac_webhook",
    lines: [
      "payload=body,",
      "headers=headers,",
      "secret=key,",
      `algorithm=${JSON.stringify(plan.scheme)},`,
      `signature_header=${JSON.stringify(plan.signatureHeader ?? "")},`,
      ...(plan.timestampHeader ? [`timestamp_header=${JSON.stringify(plan.timestampHeader)},`] : []),
      `prefix=${JSON.stringify(plan.prefix ?? "")},`,
      `signed_content=${JSON.stringify(plan.payload)},`,
      `encoding=${JSON.stringify(plan.encoding ?? "hex")},`,
      ...tolerance,
      "now=now_seconds,",
    ],
  };
}

/**
 * src/<package>/webhooks.py: the event types, and with a planned scheme a verify_webhook over the runtime's
 * verifier. Types come from the package's types module, the verifier from its vendored _runtime.
 */
export function generateWebhooksPy(api: ApiIR, planned: LegacyNames, pythonFloor: string): string {
  const webhooks = api.webhooks;
  if (!webhooks?.events.length) return "";
  const plan = planned.model.transport.webhooks;
  const pep604 = usesPep604(parsePythonFloor(pythonFloor));
  const aliases = new Map(planned.types.python);
  const imported = webhookSchemaImports(api).map((name) => aliases.get(name) ?? pyIdent(name));
  const eventNames = webhookEventNames(api, pyIdent, new Set([...imported, ...PY_TYPE_RESERVED, "WebhookEvent"]));
  const payloads = webhooks.events.map((event) => {
    const ident = eventNames.get(event.name) ?? "WebhookPayload";
    return `${ident} = ${pyType(event.body, aliases, false, pep604)}`;
  });
  const union = pyUnion(webhooks.events.map((event) => eventNames.get(event.name) ?? "object"), pep604);
  // Import only what the aliases name: nested schema types stay in the types module,
  // and a strict type checker reports an import nothing reads.
  const aliasText = `${payloads.join("\n")}\n${union}`;
  const named = (name: string) => new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`).test(aliasText);
  const typing = [
    ...(pep604 ? [] : [...(plan ? ["Optional"] : []), ...(plan || named("Union") ? ["Union"] : [])]),
    ...(plan ? ["cast"] : []),
  ];
  const used = imported.filter(named);
  const call = plan ? pyCall(plan) : undefined;
  const runtimeNames = call ? ["WebhookVerificationError", call.fn === "verify_hmac_webhook" ? "verify_hmac_webhook" : "verify_webhook as _verify_standard_webhook"] : [];
  const exported = [...webhooks.events.map((event) => eventNames.get(event.name) ?? "WebhookPayload"), "WebhookEvent", ...(plan ? ["WebhookVerificationError", "verify_webhook"] : [])];
  const imports = [
    ...(plan ? ["import os"] : []),
    ...(typing.length ? [`from typing import ${typing.join(", ")}`] : []),
    ...(plan ? [`from ._runtime import ${runtimeNames.join(", ")}`, "from ._runtime._webhooks import HeaderItems"] : []),
    ...(used.length ? [`from .types import ${used.join(", ")}`] : []),
  ];
  const head = `"""Inbound. Your server receives these; it does not call them.

Event names: ${webhooks.events.map((event) => event.name).join(", ")}.
"""

from __future__ import annotations

${imports.join("\n")}

${payloads.join("\n")}

WebhookEvent = ${union}

__all__ = [${exported.map((name) => JSON.stringify(name)).join(", ")}]
`;
  if (!plan || !call) return `${head}\n# ${NO_SCHEME}\n`;
  const body = pyUnion(["bytes", "bytearray", "str"], pep604);
  return `${head}
SECRET_ENV = ${JSON.stringify(plan.secretEnv)}


def verify_webhook(
    body: ${body},
    headers: HeaderItems,
    secret: ${pyOptional("str", pep604)} = None,
    now_seconds: ${pyOptional("float", pep604)} = None,
) -> WebhookEvent:
    """Verify one delivery and return its payload.

    Pass the raw request body. A re-serialized object is not the bytes that were
    signed. Every failure raises WebhookVerificationError: there is no return
    value that means "unverified". The runtime's verifier does every check.
    """
    key = secret if secret is not None else os.environ.get(SECRET_ENV)
    if not key:
        raise WebhookVerificationError(f"no webhook secret; set {SECRET_ENV}", "signature")
    return cast(
        WebhookEvent,
        ${call.fn}(
${call.lines.map((line) => `            ${line}`).join("\n")}
        ),
    )
`;
}

/** The kit-root webhooks.py: a re-export of the package module, as the root sdk.py is of the package. */
export function generateWebhooksPyRoot(api: ApiIR, pythonImport: string): string {
  if (!api.webhooks?.events.length) return "";
  return `"""Inbound webhook types and verifier. The package under src/ is what ships; this file re-exports it."""

from __future__ import annotations

import sdk  # noqa: F401  (puts src/ on the import path)
from ${pythonImport}.webhooks import *  # noqa: E402,F401,F403
`;
}
