/**
 * How dangerous an operation is to call (design-pr3 3.10 and 4.13): read,
 * write, destructive, or money. MCP access, the golden path and the PR 7 money
 * rows read this one verdict. The word lists are data; `safety:` in
 * lockstep.yaml overrides the class per operation.
 *
 * Money outranks destructive: a refund is both, and the stronger warning is
 * that money moves.
 */
import type { OperationNode } from "../graph/types.js";
import { SAFE_METHODS } from "../ir.js";
import type { Safety } from "./model.js";
import type { CanonicalName } from "./names/solve.js";
import { singular, words } from "./names/words.js";

/**
 * lockstep.yaml `safety:` (the class of an operation, keyed by operationId or OperationKey) and `mcp.destructive`
 * (writes to treat as destructive, by selector). Both reach every surface through the one class this file plans.
 */
export interface SafetyConfig {
  operations?: Record<string, Safety["class"]>;
  /** `mcp.destructive`: a write any of these selects is destructive. See `selectsOperation` for the selectors. */
  destructive?: readonly string[];
}

/** The names a `mcp.destructive` selector may use for one operation. */
export interface SafetySelectorNames {
  /** The OperationKey, `PATCH /customers/{id}`. */
  readonly key: string;
  readonly operationId?: string;
  /** Dotted names and tool names: `customers.update`, `harbor_customers_update`. */
  readonly ids: readonly string[];
}

/**
 * Whether a `mcp.destructive` (or `mcp.allowDestructive`) selector names an operation: `*`, the operationId,
 * `METHOD /path`, a dotted name (`customers.update`), a tool name (`harbor_customers_update`), or `<prefix>.*` over
 * the dotted names (`customers.*`).
 */
export function selectsOperation(selector: string, names: SafetySelectorNames): boolean {
  const wanted = selector.trim();
  if (wanted === "*") return true;
  if (wanted === names.key || wanted === names.operationId || names.ids.includes(wanted)) return true;
  const space = wanted.indexOf(" ");
  if (space > 0 && `${wanted.slice(0, space).toUpperCase()} ${wanted.slice(space + 1).trim()}` === names.key) return true;
  if (wanted.endsWith(".*")) {
    const prefix = wanted.slice(0, -1);
    return names.ids.some((id) => id.startsWith(prefix));
  }
  return false;
}

/** Verbs that remove or end something the caller may not get back. */
export const DESTRUCTIVE_VERBS: ReadonlySet<string> = new Set([
  "delete", "remove", "destroy", "purge", "revoke", "cancel", "void", "archive", "terminate", "wipe", "reset",
  "rebuild", "erase", "overwrite", "poweroff",
]);

/** Two-word verbs that are destructive together: `power_off`. */
export const DESTRUCTIVE_PAIRS: readonly (readonly [string, string])[] = [["power", "off"]];

/**
 * Spec text that says the call loses data the caller may not get back. It is read from the summary and the
 * description up to the description's first heading, so an error table under `#### Errors` never decides.
 */
export const LOSS_TEXT = /\b(?:permanent(?:ly)?|irreversibl[ey]|cannot be (?:undone|reversed|recovered|restored)|can ?not be (?:undone|reversed)|data loss|destroy(?:s|ing)? all|delet(?:es|ing) all|remov(?:es|ing) all|replac(?:es|ing) all)\b/i;

/** Spec text that says the call raises what the account is billed. */
export const BILLING_TEXT = /\b(?:increases? the price|(?:is|are|will be) (?:billed|charged)|billed (?:on|per|by))\b/i;

/** Words that put money in motion when they name the resource or the verb of an unsafe call (founder decision 9, default list). */
export const MONEY_WORDS: ReadonlySet<string> = new Set([
  "charge", "payment", "payout", "refund", "transfer", "capture", "checkout", "withdraw", "purchase", "subscribe",
  "donation", "donate", "billing",
]);

/** Pairs that are money together and not apart: paying an invoice, paying an order. */
export const MONEY_PAIRS: readonly (readonly [string, string])[] = [
  ["invoice", "pay"],
  ["order", "pay"],
];

export function safetyOf(node: OperationNode, canonical: CanonicalName, config?: SafetyConfig, names?: SafetySelectorNames): Safety {
  const configured = (node.operationId ? config?.operations?.[node.operationId.value] : undefined) ?? config?.operations?.[node.key];
  if (configured) return { class: configured, reason: "config" };
  const found = classOf(node, canonical);
  if (found.class === "write" && config?.destructive?.length) {
    const own: SafetySelectorNames = names ?? { key: node.key, ...(node.operationId ? { operationId: node.operationId.value } : {}), ids: [canonical.full] };
    const selector = config.destructive.find((candidate) => selectsOperation(candidate, own));
    if (selector !== undefined) return { class: "destructive", reason: `mcp.destructive selects it (${selector.trim()})` };
  }
  return found;
}

/** The class the words and the spec text give, before `mcp.destructive`. */
function classOf(node: OperationNode, canonical: CanonicalName): Safety {
  if (node.retry.safe || (SAFE_METHODS as readonly string[]).includes(node.route.method.toUpperCase())) return { class: "read", reason: "safe method" };

  const verb = canonical.verb;
  // The summary's words count for money too: Adyen's POST /sessions is "Create a payment session".
  const all = [...canonical.resourcePath.flatMap((segment) => words(segment)), ...verb, ...words(node.doc?.summary ?? "")];
  const found = new Set(all.flatMap((word) => [word, singular(word)]));
  const moneyWord = all.find((word) => MONEY_WORDS.has(word) || MONEY_WORDS.has(singular(word)));
  if (moneyWord !== undefined) return { class: "money", reason: `"${moneyWord}" names money` };
  const pair = MONEY_PAIRS.find(([left, right]) => found.has(left) && found.has(right));
  if (pair) return { class: "money", reason: `"${pair[0]}" with "${pair[1]}" names money` };

  const text = specText(node);
  const billed = BILLING_TEXT.exec(text);
  if (billed) return { class: "money", reason: `the spec text says "${billed[0]}"` };

  if (node.route.method === "delete") return { class: "destructive", reason: "DELETE method" };
  const lead = verb[0];
  if (lead !== undefined && DESTRUCTIVE_VERBS.has(lead)) return { class: "destructive", reason: `the verb "${lead}" is destructive` };
  const destructivePair = DESTRUCTIVE_PAIRS.find(([left, right]) => verb[0] === left && verb[1] === right);
  if (destructivePair) return { class: "destructive", reason: `the verb "${destructivePair.join(" ")}" is destructive` };
  const loss = LOSS_TEXT.exec(text);
  if (loss) return { class: "destructive", reason: `the spec text says "${loss[0]}"` };
  return { class: "write", reason: "an unsafe method that names no money and destroys nothing" };
}

/** The summary and the description up to its first markdown heading, on one line. */
function specText(node: OperationNode): string {
  const description = (node.doc?.description ?? "").split(/\n\s*#/)[0] ?? "";
  return `${node.doc?.summary ?? ""} ${description}`.replace(/[*_`]/g, "").replace(/\s+/g, " ");
}
