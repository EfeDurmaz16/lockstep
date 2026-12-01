// The v1 one-text docs endpoint reader, moved unchanged from src/routes/docs.ts (extractDocsText and its
// helpers). It reads verb-and-path mentions and curl samples out of one Markdown or HTML text and says where
// each sat (code, heading, table, list, block, prose). The routes view (routes-view.ts) builds extractDocs on
// the new docs model; this function stays for callers that hold one text and need it synchronously
// (test/fleet.test.ts pins its behavior, and design PR 9 section 5 keeps that file unchanged).
import { asVerb, cleanPath, routeShape, unifyHoles } from "../../match/route.js";
import type { HttpVerb } from "../../routes/types.js";
import { redactSecrets, type DocContext, type DocumentedEndpoint } from "./routes-view.js";

const AUTH_PARAMS = /^(api_?key|key|token|access_?token|auth|signature|sig)$/i;

const ENTITIES: Record<string, string> = {
  "&quot;": '"', "&#39;": "'", "&#039;": "'", "&apos;": "'", "&lt;": "<", "&gt;": ">", "&#123;": "{", "&lbrace;": "{",
  "&#x7b;": "{", "&#125;": "}", "&rbrace;": "}", "&#x7d;": "}", "&nbsp;": " ", "&amp;": "&",
};
const ENTITY = /&(?:quot|#0?39|apos|lt|gt|#123|lbrace|#x7b|#125|rbrace|#x7d|nbsp|amp);/gi;

function decodeEntities(text: string): string {
  return decodeMapped(text).text;
}

/** Decode entities in one pass, keeping for every output character the offset it came from. */
function decodeMapped(text: string): { text: string; from: number[] } {
  let out = "";
  const from: number[] = [];
  let last = 0;
  for (const match of text.matchAll(ENTITY)) {
    for (let index = last; index < match.index; index += 1) from.push(index);
    out += text.slice(last, match.index) + (ENTITIES[match[0].toLowerCase()] ?? match[0]);
    from.push(match.index);
    last = match.index + match[0].length;
  }
  for (let index = last; index < text.length; index += 1) from.push(index);
  return { text: out + text.slice(last), from };
}


/** Replace tags with spaces, keeping every newline so line numbers stay true. */
function stripTags(text: string): string {
  return text.replace(/<[^>]*>/g, (tag) => tag.replace(/[^\n]/g, " "));
}

/** A path segment that is an example value rather than a name: 123, 0196f1f4cd4d79b2, 231456789, a UUID. */
function isExampleValue(segment: string, previous: string | undefined): boolean {
  if (/^\{.*\}$/.test(segment)) return false;
  // Any number is an example id (/users/123), except a version right after api (/rest/api/2/issue).
  if (/^\d+$/.test(segment)) return !/^(api|rest|version|v)$/i.test(previous ?? "");
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment)) return true;
  if (/^[0-9a-f]{16,}$/i.test(segment) && /\d/.test(segment)) return true;
  return segment.length >= 20 && /\d/.test(segment) && /^[A-Za-z0-9_-]+$/.test(segment);
}

function normalizeDocPath(raw: string): { path: string; query: string[]; host?: string } | undefined {
  let text = raw.replace(/[.,;:)\]]+$/, "");
  let host: string | undefined;
  const url = /^https?:\/\/([^/?#]+)(.*)$/i.exec(text);
  if (url) {
    host = url[1]!.toLowerCase();
    text = url[2] || "/";
  }
  text = unifyHoles(text.replace(/#.*$/, ""));
  const cleaned = cleanPath(text);
  if (!cleaned || cleaned.kind !== "absolute") return undefined;
  const path = cleaned.path
    .split("/")
    .map((segment, index, all) => (isExampleValue(segment, all[index - 1]) ? "{id}" : segment))
    .join("/");
  return { path, query: cleaned.query.filter((name) => !AUTH_PARAMS.test(name)), ...(host ? { host } : {}) };
}

function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset && index < text.length; index += 1) if (text.charCodeAt(index) === 10) line += 1;
  return line;
}

function bodyKeys(data: string): string[] {
  const trimmed = data.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? Object.keys(parsed) : [];
    } catch {
      return [...trimmed.matchAll(/"([A-Za-z_][A-Za-z0-9_]*)"\s*:/g)].map((match) => match[1]!);
    }
  }
  return trimmed
    .split("&")
    .map((pair) => pair.split("=")[0] ?? "")
    .map((key) => key.replace(/\[.*$/, ""))
    .filter((key) => /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key) && !AUTH_PARAMS.test(key));
}

function parseCurl(command: string): { verb: HttpVerb; url: string; body: string[] } | undefined {
  const flat = command.replace(/\\\r?\n/g, " ").replace(/\s+/g, " ");
  // The request URL is the one outside any data flag: -d "webhookURL=http://..." is a value, not the target.
  const withoutData = flat.replace(/(?:^|\s)(-d|--data(?:-raw|-binary|-urlencode)?|-F|--form|-H|--header)[=\s]+(?:"(?:[^"\\]|\\.)*"|'[^']*'|\S+)/g, " ");
  const url = /https?:\/\/[^\s"'`<>]+/.exec(withoutData)?.[0];
  if (!url) return undefined;
  const explicit = /(?:^|\s)(?:-X\s*|--request[=\s]+)["']?([A-Za-z]+)/.exec(flat)?.[1];
  const body: string[] = [];
  let hasData = false;
  for (const match of flat.matchAll(/(?:^|\s)(-d|--data(?:-raw|-binary|-urlencode)?|-F|--form)[=\s]+(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+))/g)) {
    hasData = true;
    body.push(...bodyKeys((match[2] ?? match[3] ?? match[4] ?? "").replace(/\\"/g, '"')));
  }
  let verb = asVerb(explicit);
  if (!verb) verb = /(?:^|\s)(-G|--get)(\s|$)/.test(flat) ? "GET" : hasData ? "POST" : /(?:^|\s)(-I|--head)(\s|$)/.test(flat) ? "HEAD" : "GET";
  return { verb, url, body: [...new Set(body)] };
}

/** Extract documented endpoints from one document's text. */
export function extractDocsText(text: string, file: string): DocumentedEndpoint[] {
  const isHtml = /\.html?$/i.test(file) || /^\s*<(!doctype|html)/i.test(text) || /<\/(code|pre|script|div)>/i.test(text);
  const out: DocumentedEndpoint[] = [];
  const seen = new Set<string>();
  const add = (endpoint: DocumentedEndpoint): void => {
    const key = `${endpoint.shape}|${endpoint.line}|${endpoint.notation}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(endpoint);
  };

  // curl samples are read from the raw text so a sample inside <script type="text/template"> counts.
  const curlContext = isHtml ? htmlContext(text) : undefined;
  for (const match of text.matchAll(/\bcurl\s+-|\bcurl\s+["']?https?:/g)) {
    const start = match.index;
    let end = start;
    while (end < text.length) {
      const ch = text[end]!;
      if (ch === "\n" && text[end - 1] !== "\\" && !(text[end - 1] === "\r" && text[end - 2] === "\\")) break;
      if (text.startsWith("</code", end) || text.startsWith("</pre", end) || text.startsWith("</script", end) || text.startsWith("```", end)) break;
      end += 1;
      if (end - start > 4000) break;
    }
    const command = decodeEntities(isHtml ? stripTags(text.slice(start, end)) : text.slice(start, end));
    const parsed = parseCurl(command);
    if (!parsed) continue;
    const normal = normalizeDocPath(parsed.url);
    if (!normal) continue;
    add({
      verb: parsed.verb,
      path: normal.path,
      shape: routeShape(parsed.verb, normal.path),
      query: normal.query,
      body: parsed.body,
      file,
      line: lineAt(text, start),
      snippet: redactSecrets(command.replace(/\s+/g, " ").trim()).slice(0, 200),
      notation: "curl",
      context: "code",
      ...(curlContext ? anchorOnly(curlContext(start)) : {}),
      ...(normal.host ? { host: normal.host } : {}),
    });
  }

  const blanked = isHtml ? text.replace(/<script[\s\S]*?<\/script>/gi, (block) => block.replace(/[^\n]/g, " ")) : text;
  const decoded = decodeMapped(isHtml ? stripTags(blanked) : text);
  const plain = decoded.text;
  const html = isHtml ? htmlContext(blanked) : undefined;
  const fences = isHtml ? undefined : fencedLines(plain);
  for (const match of plain.matchAll(/(?<![A-Za-z_-])(GET|POST|PUT|PATCH|DELETE|HEAD)[ \t`*|:]+((?:https?:\/\/[^\s"'`<>|)]+)|(?:\/[A-Za-z0-9_{}:<>[\].~%-]+)+\/?(?:\?[^\s"'`<>|)]*)?)/g)) {
    const verb = asVerb(match[1]);
    if (!verb) continue;
    const normal = normalizeDocPath(match[2]!.replace(/[`*]+$/, ""));
    if (!normal) continue;
    add({
      verb,
      path: normal.path,
      shape: routeShape(verb, normal.path),
      query: normal.query,
      body: [],
      file,
      line: lineAt(plain, match.index),
      snippet: redactSecrets(match[0].replace(/\s+/g, " ").trim()).slice(0, 200),
      notation: "verb-path",
      ...(html ? html(decoded.from[match.index] ?? 0) : { context: markdownContext(plain, match.index, match[0], fences!) }),
      ...(normal.host ? { host: normal.host } : {}),
    });
  }
  return out.sort((a, b) => a.line - b.line || a.shape.localeCompare(b.shape));
}

function anchorOnly(found: { anchor?: string }): { anchor?: string } {
  return found.anchor ? { anchor: found.anchor } : {};
}

/** Line numbers (1-based) that sit inside a fenced code block. */
function fencedLines(text: string): Set<number> {
  const inside = new Set<number>();
  let open = false;
  text.split("\n").forEach((line, index) => {
    if (/^\s{0,3}(```|~~~)/.test(line)) {
      inside.add(index + 1);
      open = !open;
    } else if (open) inside.add(index + 1);
  });
  return inside;
}

/** Text before the match on its line, with list, quote and emphasis markers removed, is empty: the line starts with the endpoint. */
function startsLine(before: string): boolean {
  return before.replace(/^\s*(?:>\s*)*(?:[-*+]|\d+[.)])?\s*(?:\*\*|__|\*|_)?\s*$/, "") === "";
}

function markdownContext(text: string, offset: number, matched: string, fences: Set<number>): DocContext {
  const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
  const lineEnd = text.indexOf("\n", offset);
  const line = text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
  const before = text.slice(lineStart, offset);
  if (fences.has(lineAt(text, offset)) || /^( {4}|\t)/.test(line)) return "code";
  if ((before.match(/`/g)?.length ?? 0) % 2 === 1 || matched.includes("`")) return "code";
  if (/^\s{0,3}#{1,6}\s/.test(line)) return "heading";
  if (/^\s*\|/.test(line)) return "table";
  if (startsLine(before)) return /^\s*(?:[-*+]|\d+[.)])\s/.test(line) ? "list" : "block";
  return "prose";
}

const HTML_TEXT_BLOCK = /^(p|li|dd|blockquote)$/;

/**
 * Context of a position in an HTML page, read with one forward pass over its tags: which
 * elements are open there, and the nearest preceding heading or id for the evidence.
 */
function htmlContext(html: string): (offset: number) => { context: DocContext; anchor?: string } {
  const tags = [...html.matchAll(/<(\/?)([A-Za-z][A-Za-z0-9]*)\b([^>]*)>/g)];
  const open = new Map<string, number>();
  let blockStart = -1;
  let anchor: string | undefined;
  let headingStart = -1;
  let headingId: string | undefined;
  let next = 0;
  let lastOffset = -1;
  return (offset: number) => {
    // Matches arrive in order; a rare backwards step starts the walk again.
    if (offset < lastOffset) {
      open.clear();
      blockStart = -1;
      anchor = undefined;
      headingStart = -1;
      next = 0;
    }
    lastOffset = offset;
    for (; next < tags.length && tags[next]!.index < offset; next += 1) {
      const tag = tags[next]!;
      const name = tag[2]!.toLowerCase();
      const closing = tag[1] === "/";
      const id = /\bid\s*=\s*["']([^"']+)["']/i.exec(tag[3] ?? "")?.[1];
      if (closing) {
        open.set(name, Math.max(0, (open.get(name) ?? 0) - 1));
        if (/^h[1-6]$/.test(name) && headingStart >= 0) {
          const heading = decodeEntities(html.slice(headingStart, tag.index).replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
          anchor = headingId ? `#${headingId}` : heading ? `"${heading.slice(0, 80)}"` : anchor;
          headingStart = -1;
        }
        continue;
      }
      if (/^(br|img|hr|input|meta|link)$/.test(name) || /\/\s*$/.test(tag[3] ?? "")) {
        if (id) anchor = `#${id}`;
        continue;
      }
      open.set(name, (open.get(name) ?? 0) + 1);
      if (HTML_TEXT_BLOCK.test(name)) blockStart = tag.index + tag[0].length;
      if (/^h[1-6]$/.test(name)) {
        headingStart = tag.index + tag[0].length;
        headingId = id;
      } else if (id) anchor = `#${id}`;
    }
    const inside = (pattern: RegExp): boolean => [...open.entries()].some(([name, count]) => count > 0 && pattern.test(name));
    let context: DocContext;
    if (inside(/^(code|pre|kbd|tt|samp)$/)) context = "code";
    else if (inside(/^h[1-6]$/)) context = "heading";
    else if (inside(/^(td|th)$/)) context = "table";
    else if (inside(HTML_TEXT_BLOCK) && blockStart >= 0 && /[A-Za-z]/.test(decodeEntities(html.slice(blockStart, offset).replace(/<[^>]*>/g, " ")))) context = "prose";
    else context = inside(/^(li|dd)$/) ? "list" : "block";
    return { context, ...(anchor ? { anchor } : {}) };
  };
}
