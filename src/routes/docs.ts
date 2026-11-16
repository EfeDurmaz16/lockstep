// Read documented endpoints out of HTML or Markdown: no browser, no rendering.
// Two notations are understood, because they are what API docs actually use:
//   1. a verb followed by a path or URL:      GET /form/{id}/webhooks
//   2. a curl sample:                         curl -X POST -d "a=b" "https://api.example.com/form/{id}/webhooks"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import { asVerb, cleanPath, routeShape, unifyHoles } from "./normalize.js";
import type { FetchLike } from "./registry.js";
import type { HttpVerb } from "./types.js";

export interface DocumentedEndpoint {
  verb: HttpVerb;
  path: string;
  shape: string;
  query: string[];
  body: string[];
  /** File path relative to the docs root, or the URL that was fetched. */
  file: string;
  line: number;
  /** The text the endpoint was read from, trimmed. */
  snippet: string;
  notation: "verb-path" | "curl";
  /** Host named by the sample, when it had one. */
  host?: string;
}

export interface DocsExtraction {
  source: string;
  filesRead: number;
  endpoints: DocumentedEndpoint[];
  hosts: string[];
  notes: string[];
}

const DOC_EXTENSIONS = new Set([".md", ".mdx", ".markdown", ".html", ".htm", ".txt", ".rst", ".adoc"]);
const AUTH_PARAMS = /^(api_?key|key|token|access_?token|auth|signature|sig)$/i;

function decodeEntities(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#123;|&lbrace;|&#x7b;/gi, "{")
    .replace(/&#125;|&rbrace;|&#x7d;/gi, "}")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

/** Replace tags with spaces, keeping every newline so line numbers stay true. */
function stripTags(text: string): string {
  return text.replace(/<[^>]*>/g, (tag) => tag.replace(/[^\n]/g, " "));
}

/** A path segment that is an example value rather than a name: 0196f1f4cd4d79b2, 231456789, a UUID. */
function isExampleValue(segment: string): boolean {
  if (/^\{.*\}$/.test(segment)) return false;
  if (/^\d{4,}$/.test(segment)) return true;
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
    .map((segment) => (isExampleValue(segment) ? "{id}" : segment))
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
      snippet: command.replace(/\s+/g, " ").trim().slice(0, 200),
      notation: "curl",
      ...(normal.host ? { host: normal.host } : {}),
    });
  }

  const plain = decodeEntities(isHtml ? stripTags(text.replace(/<script[\s\S]*?<\/script>/gi, (block) => block.replace(/[^\n]/g, " "))) : text);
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
      snippet: match[0].replace(/\s+/g, " ").trim().slice(0, 200),
      notation: "verb-path",
      ...(normal.host ? { host: normal.host } : {}),
    });
  }
  return out.sort((a, b) => a.line - b.line || a.shape.localeCompare(b.shape));
}

function listDocs(root: string): string[] {
  if (statSync(root).isFile()) return [root];
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (DOC_EXTENSIONS.has(extname(entry.name).toLowerCase()) && statSync(full).size < 16 * 1024 * 1024) out.push(full);
    }
  };
  walk(root);
  return out;
}

/** Read documented endpoints from a docs URL (one page, one GET), a folder, or a single file. */
export async function extractDocs(source: string, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<DocsExtraction> {
  const notes: string[] = [];
  let endpoints: DocumentedEndpoint[] = [];
  let filesRead = 0;
  if (/^https?:\/\//i.test(source)) {
    const response = await (fetchImpl as unknown as (url: string, init?: object) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>)(source, {
      headers: { accept: "text/html,text/markdown,text/plain;q=0.9,*/*;q=0.5", "user-agent": "lockstep-fleet (read-only docs fetch)" },
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error(`docs: ${source} answered HTTP ${response.status}`);
    endpoints = extractDocsText(await response.text(), source);
    filesRead = 1;
    notes.push("Docs were read from one page with one GET. Pages that load their content with JavaScript, or docs split over many pages, are only partly seen; pass a folder of saved pages or Markdown for full coverage.");
  } else {
    const root = resolve(source);
    if (!existsSync(root)) throw new Error(`docs: ${source} does not exist`);
    const single = statSync(root).isFile();
    for (const file of listDocs(root)) {
      const rel = single ? source : relative(root, file).split(sep).join("/");
      endpoints.push(...extractDocsText(readFileSync(file, "utf8"), rel));
      filesRead += 1;
    }
  }
  const hosts = [...new Set(endpoints.map((endpoint) => endpoint.host).filter((host): host is string => host !== undefined))].sort();
  return { source, filesRead, endpoints, hosts, notes };
}


