import type { KitConstants, RuntimeContract } from "./descriptor.ts";

// Redaction of headers, query names, body keys and sent credential values (design 5.6, contract.redact).
// Log lines, error messages, error bodies and request records go through it. Names are matched lower case:
// the contract's header list plus every header or cookie a kit auth scheme places a credential in; query
// names and body keys by the contract's patterns.

export const REDACTED = "[REDACTED]";

export interface RedactRules {
  readonly headers: ReadonlySet<string>;
  readonly query: RegExp;
  readonly body: RegExp;
}

/** The rules of a contract plus the header names a kit's own credentials use. */
export function rulesFromContract(contract: RuntimeContract, credentialHeaders: readonly string[] = []): RedactRules {
  return {
    headers: new Set([...contract.redact.headers, ...credentialHeaders].map((name) => name.toLowerCase())),
    query: new RegExp(contract.redact.queryNamePattern),
    body: new RegExp(contract.redact.bodyKeyPattern),
  };
}

const RULES = new WeakMap<KitConstants, RedactRules>();

/** The rules of one kit, built once per constants value. */
export function rulesOf(constants: KitConstants): RedactRules {
  let rules = RULES.get(constants);
  if (!rules) {
    const credentialHeaders: string[] = [];
    for (const scheme of constants.authSchemes) {
      const placement = scheme.placement;
      if (typeof placement === "object" && "header" in placement) credentialHeaders.push(placement.header);
    }
    if (constants.authFallback && typeof constants.authFallback.placement === "object") credentialHeaders.push(constants.authFallback.placement.header);
    rules = rulesFromContract(constants.contract, credentialHeaders);
    RULES.set(constants, rules);
  }
  return rules;
}

function rules(from: KitConstants | RedactRules): RedactRules {
  return "contract" in from ? rulesOf(from) : from;
}

/** Every occurrence of a secret in the text replaced. Secrets shorter than 4 characters are left (they would eat words). */
export function redactText(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) if (secret.length >= 4) out = out.split(secret).join(REDACTED);
  return out;
}

export function redactHeaders(headers: Headers | Readonly<Record<string, string>>, from: KitConstants | RedactRules): Record<string, string> {
  const set = rules(from).headers;
  // forEach, not entries(): a consumer compiling the kit with lib ["ES2022", "DOM"] has no DOM.Iterable.
  const entries: Array<[string, string]> = [];
  if (headers instanceof Headers) headers.forEach((value, name) => entries.push([name, value]));
  else entries.push(...Object.entries(headers));
  return Object.fromEntries(entries.map(([name, value]) => [name, set.has(name.toLowerCase()) ? REDACTED : value]));
}

export function redactUrl(url: string | URL, from: KitConstants | RedactRules): string {
  const copy = new URL(String(url));
  const pattern = rules(from).query;
  const names = new Set<string>();
  copy.searchParams.forEach((_value, name) => names.add(name));
  names.forEach((name) => {
    if (pattern.test(name.toLowerCase())) copy.searchParams.set(name, REDACTED);
  });
  return copy.toString();
}

/** A copy of a JSON value with sensitive keys and every sent secret replaced. */
export function redactBody(value: unknown, from: KitConstants | RedactRules, secrets: readonly string[] = [], seen: WeakSet<object> = new WeakSet()): unknown {
  if (typeof value === "string") return redactText(value, secrets);
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Uint8Array || value instanceof ArrayBuffer || (typeof Blob !== "undefined" && value instanceof Blob)) return "[BINARY]";
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);
  const pattern = rules(from).body;
  if (Array.isArray(value)) return value.map((item) => redactBody(item, from, secrets, seen));
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [
    key,
    pattern.test(key.toLowerCase()) ? REDACTED : redactBody(item, from, secrets, seen),
  ]));
}
