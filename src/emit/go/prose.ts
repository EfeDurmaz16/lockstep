/**
 * Spec prose made fit for a Go doc comment (moved from the legacy
 * src/go/names.ts sanitizeDoc and goDoc). The writer renders a DocBlock in
 * gofmt's canonical form; this file makes the prose plain first, so gofmt has
 * nothing to rewrite: no indentation (a code block), no list markers or
 * markdown headings (gofmt re-indents them), and a one-line paragraph ends in
 * punctuation (gofmt would make it a heading). It edits model input, never
 * emitted code.
 */
import type { DocBlock } from "../../codegen/doc.js";

const LIST_MARKER = /^(?:[-*+•]|\d+[.)])\s+/;
const HEADING = /^#+\s*/;
const LINK_DEFINITION = /^\[([^\]]+)\]:\s*/;
/** gofmt rewrites a doubled backquote or apostrophe into a typographic quote, so prose keeps one. */
const DOUBLED_QUOTE = /``+|''+/g;

/** Prose as plain paragraphs separated by one blank line. */
export function plainProse(text: string | undefined): string {
  const lines = (text ?? "").split(/\r\n?|\n/).map((line) => line.trim().replace(HEADING, "").replace(LIST_MARKER, "").replace(LINK_DEFINITION, "$1: ").replace(DOUBLED_QUOTE, (run) => run[0]!).trimEnd());
  const paragraphs: string[][] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (!line) {
      if (current.length) paragraphs.push(current);
      current = [];
      continue;
    }
    current.push(line);
  }
  if (current.length) paragraphs.push(current);
  return paragraphs
    .map((paragraph) => (paragraph.length === 1 && !/[.!?:;,)]$/.test(paragraph[0]!) ? [`${paragraph[0]}.`] : paragraph))
    .map((paragraph) => paragraph.join("\n"))
    .join("\n\n");
}

const VERBS = /^(list|fetch|get|create|update|delete|add|remove|retrieve|return|send|start|stop|cancel|search|set|upload|download|replace|run|check|verify|refund|capture|confirm|archive|close|open|move|copy|read|write|count|find|export|import|issue|revoke|rotate|invite|accept|reject|approve|generate|register|submit|query|modify|change|enable|disable|attach|detach|link|unlink|assign|reset|resend|retry|apply|validate|void|reverse)\b(.*)$/i;

/** `List customers` gives `lists customers.`; undefined when the line does not open with a verb. */
function leadingVerb(text: string): string | undefined {
  const match = VERBS.exec(text.trim());
  if (!match) return undefined;
  const verb = match[1]!.toLowerCase();
  const third = /(s|sh|ch|x|z)$/.test(verb) ? `${verb}es` : /[^aeiou]y$/.test(verb) ? `${verb.slice(0, -1)}ies` : `${verb}s`;
  const sentence = `${third}${match[2] ?? ""}`.trimEnd();
  return /[.!?:]$/.test(sentence) ? sentence : `${sentence}.`;
}

/**
 * A doc whose first sentence starts with the symbol, as godoc expects. A summary that opens with a verb
 * ("List customers") becomes that sentence ("List lists customers."); anything else keeps `clause`
 * ("Get calls GET /v1/health.") and the prose follows as its own paragraph. `more` is added after.
 */
export function symbolDoc(symbol: string, text: string | undefined, clause: string, more?: string): DocBlock {
  const prose = plainProse(text);
  const [lead = "", ...rest] = prose ? prose.split("\n") : [];
  const verb = leadingVerb(lead);
  const extra = plainProse(more);
  if (verb) {
    const description = [rest.join("\n").trim(), extra].filter(Boolean).join("\n\n");
    return { summary: `${symbol} ${verb}`, ...(description ? { description } : {}) };
  }
  const description = [prose, extra].filter(Boolean).join("\n\n");
  return { summary: `${symbol} ${clause}`, ...(description ? { description } : {}) };
}
