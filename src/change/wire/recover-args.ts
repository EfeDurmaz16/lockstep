/**
 * oasdiff's JSON carries no argument list: the property path, the status and the values live only in
 * the message text. The text is a lossless carrier when the binary and the model table come from the
 * same version (design-pr8 0.1), so each rule's template is turned into one regular expression and
 * the arguments are read back. A row that does not parse is kept and shown without arguments.
 */
import type { ModelRule } from "./model-table.js";
import type { OasdiffRow } from "./oasdiff.js";

export interface RecoveredArgs {
  args: string[];
  recovered: boolean;
  sharedSchema?: string;
}

const SHARED_SUFFIX = /\s*\(shared schema: ([^)]*)\)\s*$/;
const HOLE = /%[sv]/;
const cache = new Map<string, RegExp>();

/** Literal text escaped, each %s (and %v) a lazy group, anchored at both ends. Built once per template. */
export function templateRegex(message: string): RegExp {
  let regex = cache.get(message);
  if (!regex) {
    const parts = message.split(HOLE).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    regex = new RegExp(`^${parts.join("(.+?)")}$`, "s");
    cache.set(message, regex);
  }
  return regex;
}

/** One argument without the backticks oasdiff writes around it. */
export function unquote(value: string): string {
  return value.length >= 2 && value.startsWith("`") && value.endsWith("`") ? value.slice(1, -1) : value;
}

/** The message text without the " (shared schema: ...)" suffix, and the schema it named. */
export function stripSharedSchema(text: string): { text: string; sharedSchema?: string } {
  const match = SHARED_SUFFIX.exec(text);
  if (!match) return { text };
  return { text: text.slice(0, match.index), sharedSchema: unquote(match[1]!.trim()) };
}

export function recoverArgs(row: OasdiffRow, rule: ModelRule | undefined): RecoveredArgs {
  const stripped = stripSharedSchema(row.text);
  const sharedSchema = row.sharedSchema?.name ?? stripped.sharedSchema;
  const shared = sharedSchema !== undefined ? { sharedSchema } : {};
  if (!rule) return { args: [], recovered: false, ...shared };
  if (rule.argc === 0) return { args: [], recovered: stripped.text === rule.message, ...shared };
  const match = templateRegex(rule.message).exec(stripped.text);
  if (!match) return { args: [], recovered: false, ...shared };
  return { args: match.slice(1).map((value) => unquote(value ?? "")), recovered: true, ...shared };
}
