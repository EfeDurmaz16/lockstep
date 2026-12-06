/**
 * Tool text from facts only (design-pr7 4.10, 5.7): the operation's own summary, the lead of the spec's own
 * description (the user words of the API's authors), what it returns, where valid ids come from (links.feeds), how to
 * get the next page, and the approval note. At most four sentences and DESCRIPTION_MAX_CHARS; no templated "use it to"
 * clause, no guessed sibling. Shared by the generator (src/surfaces/mcp/describe.ts re-exports it, so the snapshot and
 * the running server print the same words) and the kit's server.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import type { OperationRow, OpKey } from "../core/row.js";
import { isGated } from "../core/safety.js";
import { untrusted } from "../core/sanitize.js";

/** The longest description: what a client is told it may show whole (Sentry's tool rules cut at 512). */
export const DESCRIPTION_MAX_CHARS = 512;
const SENTENCES = 4;
/** The most of the spec's description a tool repeats: its first paragraph, whole sentences up to this length. */
export const LEAD_MAX_CHARS = 200;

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
/** A status word and the standard meaning of the status ("OK - the request has succeeded.", "Created - the request has been fulfilled ..."). */
const STATUS_GLOSS = /^(ok|okay|created|accepted|no content|success|successful)\s*[-:\u2013\u2014]\s*(the )?(request|server|response)\b/i;

function returnsSentence(row: OperationRow): string | undefined {
  const returns = row.prose.returns !== undefined ? firstSentence(row.prose.returns, 160) : undefined;
  if (returns && !STATUS_ONLY.test(returns.trim()) && !STATUS_GLOSS.test(returns.trim())) return sentence(returns);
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

/** Folded for comparing two texts: lower case, letters and digits only. */
function folded(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** A paragraph that is not running prose (a table, a heading, a list, a code fence, markup): where a lead stops. */
const NOT_PROSE = /^(\||#|```|[-*+]\s|\d+[.)]\s|<)/;

/**
 * The lead of the spec's description: its opening prose as plain text, whole sentences up to LEAD_MAX_CHARS, read on
 * into the next paragraph while it is prose (the first sentence alone is cut on a word when it is longer). Undefined
 * when the description is absent or is the summary.
 */
export function descriptionLead(row: Pick<OperationRow, "prose">): string | undefined {
  const description = row.prose.description;
  if (!description || !description.trim()) return undefined;
  const paragraphs = description.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);
  let lead = "";
  for (const [index, raw] of paragraphs.entries()) {
    if (index > 0 && NOT_PROSE.test(raw)) break;
    const paragraph = plainText(raw);
    const sentences = paragraph.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g)?.map((part) => part.trim()).filter(Boolean) ?? [];
    let full = true;
    for (const next of sentences) {
      const joined = lead ? `${lead} ${next}` : next;
      if (lead && joined.length > LEAD_MAX_CHARS) {
        full = false;
        break;
      }
      lead = sentence(joined);
    }
    if (!full || lead.length >= LEAD_MAX_CHARS) break;
  }
  if (!lead) return undefined;
  lead = lead.length > LEAD_MAX_CHARS ? firstSentence(lead, LEAD_MAX_CHARS) : lead;
  if (row.prose.summary && folded(lead) === folded(row.prose.summary)) return undefined;
  return sentence(lead);
}

/**
 * The description of one tool. `toolOf` names the tool of another operation (undefined when that operation has no
 * listed tool, in which case the sentence that would name it is left out).
 *
 * Order: the summary, then the lead of the spec's description (when the description starts with the summary, the lead
 * alone, so the authors' text is kept whole), deprecation, what it returns, where ids come from and how it pages, and
 * the approval note last. The summary, deprecation and approval note always print; the others while they fit.
 */
export function toolDescription(row: OperationRow, toolOf: (key: OpKey) => string | undefined): string {
  const summary = row.prose.summary ? sentence(firstSentence(row.prose.summary)) : undefined;
  const lead = descriptionLead(row);
  const opening = lead && (!summary || folded(lead).startsWith(folded(summary)))
    ? [lead]
    : [summary ?? `Calls ${row.method.toUpperCase()} ${row.path}.`, ...(lead ? [lead] : [])];
  // A lead that already says the operation is deprecated (and gives the same message, when there is one) prints in
  // place of the deprecation sentence, so the text does not say it twice.
  const message = row.deprecated?.message ? firstSentence(row.deprecated.message, 120).replace(/[.!?]$/, "") : undefined;
  const leadSaysDeprecated = Boolean(row.deprecated && lead && /\bdeprecated\b/i.test(lead) && (!message || folded(lead).includes(folded(message))));
  const deprecated = row.deprecated && !leadSaysDeprecated ? `Deprecated${message ? `: ${message}` : ""}.` : undefined;
  const approval = isGated(row)
    ? `Needs human approval for each call: it ${row.safety.class === "money" ? "moves money" : row.safety.class === "destructive" ? "deletes or ends something that cannot be restored" : "asks for confirmation"}.`
    : undefined;
  const returns = returnsSentence(row);
  const feeds = feedsSentence(row, toolOf);
  const paging = pagingSentence(row);
  const second = opening[1];
  const fixed = [opening[0]!, ...(leadSaysDeprecated && second ? [second] : []), ...(deprecated ? [deprecated] : []), ...(approval ? [approval] : [])];
  // The rest join by what an agent needs most (the lead, how to page, where ids come from, what it returns) while the
  // count and the length allow; they print in reading order.
  const chosen = new Set<string>();
  for (const candidate of [leadSaysDeprecated ? undefined : second, paging, feeds, returns]) {
    if (!candidate || fixed.length + chosen.size >= SENTENCES) continue;
    if ([...fixed, ...chosen, candidate].join(" ").length > DESCRIPTION_MAX_CHARS) continue;
    chosen.add(candidate);
  }
  const printed = (text: string | undefined): text is string => text !== undefined && (chosen.has(text) || (text === second && leadSaysDeprecated));
  const sentences = [opening[0]!, ...[second].filter(printed), ...(deprecated ? [deprecated] : []), ...[returns, feeds, paging].filter(printed), ...(approval ? [approval] : [])];
  return untrusted(sentences.join(" "), "model", { maxChars: DESCRIPTION_MAX_CHARS });
}
