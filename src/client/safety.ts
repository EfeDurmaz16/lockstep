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

/** lockstep.yaml `safety:`, keyed by operationId or OperationKey. */
export interface SafetyConfig { operations?: Record<string, Safety["class"]> }

/** Verbs that remove or end something the caller may not get back. */
export const DESTRUCTIVE_VERBS: ReadonlySet<string> = new Set([
  "delete", "remove", "destroy", "purge", "revoke", "cancel", "void", "archive", "terminate", "wipe", "reset",
]);

/** Words that put money in motion when they name the resource or the verb of an unsafe call (founder decision 9, default list). */
export const MONEY_WORDS: ReadonlySet<string> = new Set([
  "charge", "payment", "payout", "refund", "transfer", "capture", "checkout", "withdraw", "purchase", "subscribe",
]);

/** Pairs that are money together and not apart: paying an invoice, paying an order. */
export const MONEY_PAIRS: readonly (readonly [string, string])[] = [
  ["invoice", "pay"],
  ["order", "pay"],
];

export function safetyOf(node: OperationNode, canonical: CanonicalName, config?: SafetyConfig): Safety {
  const configured = (node.operationId ? config?.operations?.[node.operationId.value] : undefined) ?? config?.operations?.[node.key];
  if (configured) return { class: configured, reason: "config" };
  if (node.retry.safe || (SAFE_METHODS as readonly string[]).includes(node.route.method.toUpperCase())) return { class: "read", reason: "safe method" };

  const verb = canonical.verb;
  const all = [...canonical.resourcePath.flatMap((segment) => words(segment)), ...verb];
  const found = new Set(all.flatMap((word) => [word, singular(word)]));
  const moneyWord = all.find((word) => MONEY_WORDS.has(word) || MONEY_WORDS.has(singular(word)));
  if (moneyWord !== undefined) return { class: "money", reason: `"${moneyWord}" names money` };
  const pair = MONEY_PAIRS.find(([left, right]) => found.has(left) && found.has(right));
  if (pair) return { class: "money", reason: `"${pair[0]}" with "${pair[1]}" names money` };

  if (node.route.method === "delete") return { class: "destructive", reason: "DELETE method" };
  const lead = verb[0];
  if (lead !== undefined && DESTRUCTIVE_VERBS.has(lead)) return { class: "destructive", reason: `the verb "${lead}" is destructive` };
  return { class: "write", reason: "an unsafe method that names no money and destroys nothing" };
}
