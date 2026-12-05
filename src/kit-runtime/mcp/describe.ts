/**
 * Tool text from facts only (design-pr7 4.10, 5.7): the operation's own summary, what it returns, where valid ids come
 * from (links.feeds), how to get the next page, and the approval note. At most four sentences; no templated "use it
 * to" clause, no guessed sibling. Shared by the generator (src/surfaces/mcp/describe.ts re-exports it, so the snapshot
 * and the running server print the same words) and the kit's server.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import type { OperationRow, OpKey } from "../core/row.js";
import { isGated } from "../core/safety.js";
import { untrusted } from "../core/sanitize.js";

export const DESCRIPTION_MAX_CHARS = 600;
const SENTENCES = 4;

/** Markdown and HTML markup removed, whitespace folded: what a model reads as plain text. */
export function plainText(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/<[^>]{1,200}>/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(^|\s)[*_]([^*_\s][^*_]*?)[*_](?=\s|[.,;:!?]|$)/g, "$1$2")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The first sentence of a text, markup removed, cut at `max` characters on a word. */
export function firstSentence(text: string, max = 200): string {
  const flat = plainText(text);
  const end = flat.search(/[.!?](\s|$)/);
  let sentence = end >= 0 ? flat.slice(0, end + 1) : flat;
  if (sentence.length > max) {
    const cut = sentence.slice(0, max - 3);
    const space = cut.lastIndexOf(" ");
    sentence = `${space > max / 2 ? cut.slice(0, space) : cut}...`;
  }
  return sentence;
}

function sentence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  const capital = trimmed[0]!.toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(capital) ? capital : `${capital}.`;
}


/** A response description that only restates the status ("ok", "Created", "Successful response") says nothing. */
const STATUS_ONLY = /^(ok|okay|created|accepted|deleted|updated|done|no content|success|successful|succeeded|default|response|(a |the )?(successful|success|default|ok) (response|operation|request)|(the )?request (has )?succeeded|operation (was )?successful)[.!]?$/i;

function returnsSentence(row: OperationRow): string | undefined {
  const returns = row.prose.returns !== undefined ? firstSentence(row.prose.returns, 160) : undefined;
  if (returns && !STATUS_ONLY.test(returns.trim())) return sentence(returns);
  switch (row.response.kind) {
    case "empty":
      return "Returns nothing on success.";
    case "bytes":
      return `Returns the raw bytes${row.response.media ? ` (${row.response.media})` : ""}, summarized by size.`;
    case "text":
      return "Returns text.";
    case "sse":
      return "Returns the events of the stream, read until it ends or fills the result budget.";
    default:
      return undefined;
  }
}

function feedsSentence(row: OperationRow, toolOf: (key: OpKey) => string | undefined): string | undefined {
  const parts: string[] = [];
  for (const feed of row.links?.feeds ?? []) {
    const input = row.inputs.find((candidate) => candidate.id === feed.input);
    const tool = toolOf(feed.from);
    if (!input || !tool || input.role !== "identity") continue;
    const name = input.in === "body" && input.arg === "body" ? `body.${(input.bodyPath ?? [input.wire]).join(".")}` : input.arg;
    parts.push(`${parts.length ? "valid" : "Valid"} ${name} values come from ${tool}`);
  }
  return parts.length ? sentence(parts.join("; ")) : undefined;
}

function pagingSentence(row: OperationRow): string | undefined {
  if (!row.page) return undefined;
  const role = (wanted: string): string | undefined => row.inputs.find((input) => input.role === wanted)?.arg;
  switch (row.page.kind) {
    case "cursor":
    case "afterId": {
      const arg = role("cursor");
      return arg ? `One page per call: pass the next cursor from the result as ${arg} to continue.` : undefined;
    }
    case "page": {
      const arg = role("page");
      return arg ? `One page per call: raise ${arg} by one to continue.` : undefined;
    }
    case "offset": {
      const arg = role("offset");
      return arg ? `One page per call: raise ${arg} by the page size to continue.` : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * The description of one tool. `toolOf` names the tool of another operation (undefined when that operation has no
 * listed tool, in which case the sentence that would name it is left out).
 */
export function toolDescription(row: OperationRow, toolOf: (key: OpKey) => string | undefined): string {
  const summary = row.prose.summary ?? row.prose.description;
  const first = summary ? sentence(firstSentence(summary)) : `Calls ${row.method.toUpperCase()} ${row.path}.`;
  const deprecated = row.deprecated ? `Deprecated${row.deprecated.message ? `: ${firstSentence(row.deprecated.message, 120).replace(/[.!?]$/, "")}` : ""}.` : undefined;
  const approval = isGated(row)
    ? `Needs human approval for each call: it ${row.safety.class === "money" ? "moves money" : row.safety.class === "destructive" ? "deletes or ends something that cannot be restored" : "asks for confirmation"}.`
    : undefined;
  const optional = [returnsSentence(row), feedsSentence(row, toolOf), pagingSentence(row)].filter((text): text is string => Boolean(text));
  const fixed = [first, deprecated, approval].filter((text): text is string => Boolean(text));
  const room = Math.max(0, SENTENCES - fixed.length);
  const sentences = [first, ...(deprecated ? [deprecated] : []), ...optional.slice(0, room), ...(approval ? [approval] : [])];
  return untrusted(sentences.join(" "), "model", { maxChars: DESCRIPTION_MAX_CHARS });
}
