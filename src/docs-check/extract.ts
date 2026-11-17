import type {
  BlockRole,
  CodeBlock,
  DocPage,
  EndpointRef,
  ExampleLanguage,
  ExtractedPage,
  ParamDoc,
  ParamLocation,
} from "./types.js";

export interface ExtractOptions {
  /** The customer's CLI binary name. Shell blocks that call it are CLI examples. */
  cliName?: string;
}

const SHELL_LANGS = new Set(["bash", "sh", "shell", "zsh", "console", "terminal", "shellscript", "curl", "shell-session", "powershell", "cmd", ""]);
const TS_LANGS = new Set(["ts", "typescript", "tsx", "mts", "cts"]);
const JS_LANGS = new Set(["js", "javascript", "jsx", "mjs", "cjs", "node", "nodejs"]);
const PY_LANGS = new Set(["py", "python", "python3", "py3"]);
const JSON_LANGS = new Set(["json", "jsonc", "json5"]);

const METHOD_WORDS = "GET|POST|PUT|PATCH|DELETE|QUERY";
const ENDPOINT_RE = new RegExp(`(?<![A-Za-z])(${METHOD_WORDS})\\s+\`?((?:https?:\\/\\/[^\\s\`'"<>)\\]]+)|\\/[A-Za-z0-9_\\-{}:.$<>\\/]*)\`?`, "g");

/** The endpoint part of `METHOD path-or-url`, with any leading spec file name dropped. */
export function parseEndpointText(text: string): { method: string; path: string } | undefined {
  const match = new RegExp(`(?:^|\\s)(${METHOD_WORDS}|get|post|put|patch|delete)\\s+(\\S+)`).exec(text.trim());
  if (!match) return undefined;
  return { method: match[1]!.toUpperCase(), path: match[2]!.replace(/^['"`]|['"`]$/g, "") };
}

function classify(lang: string, code: string, cliName?: string): ExampleLanguage {
  if (lang === "http") return "http";
  if (TS_LANGS.has(lang)) return "typescript";
  if (JS_LANGS.has(lang)) return "javascript";
  if (PY_LANGS.has(lang)) return "python";
  if (JSON_LANGS.has(lang)) return "json";
  if (SHELL_LANGS.has(lang) || lang === "text" || lang === "plaintext") {
    if (/(^|[\s;|&(])curl\s/m.test(code)) return "curl";
    if (cliName && cliCommandLines(code, cliName).length) return "cli";
    if (lang === "" && new RegExp(`^\\s*(${METHOD_WORDS})\\s+\\S+\\s+HTTP\\/`, "m").test(code)) return "http";
  }
  return "other";
}

/** Lines of a shell block that start the given CLI (after an optional `$ ` prompt or `npx`). */
export function cliCommandLines(code: string, cliName: string): number[] {
  const out: number[] = [];
  const escaped = cliName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^\\s*(?:\\$\\s+)?(?:npx\\s+(?:-y\\s+)?)?${escaped}(\\s|$)`);
  code.split("\n").forEach((line, index) => {
    if (re.test(line)) out.push(index);
  });
  return out;
}

interface InfoString {
  lang: string;
  title?: string;
}

/** ```` ```bash cURL theme={...} ```` and ```` ```ts title="Node.js" {1-3} ```` */
export function parseInfo(info: string): InfoString {
  const trimmed = info.trim();
  const lang = (/^[^\s{]+/.exec(trimmed)?.[0] ?? "").toLowerCase().replace(/^\{?\.?/, "").replace(/[,}]$/, "");
  let rest = trimmed.slice(lang.length).trim();
  const titled = /\btitle\s*=\s*"([^"]*)"|\btitle\s*=\s*'([^']*)'|\bfilename\s*=\s*"([^"]*)"/.exec(rest);
  if (titled) return { lang, title: titled[1] ?? titled[2] ?? titled[3] };
  rest = rest.replace(/\w+\s*=\s*\{[\s\S]*\}/g, "").replace(/\{[^}]*\}/g, "").replace(/\w+=("[^"]*"|'[^']*'|\S+)/g, "").trim();
  return rest ? { lang, title: rest } : { lang };
}

function statusOf(title: string | undefined): number | undefined {
  const match = /\b([1-5]\d\d)\b/.exec(title ?? "");
  return match ? Number(match[1]) : undefined;
}

function responseTitled(title: string | undefined): boolean {
  return /\b(response|output|result|returns?)\b|^\s*[1-5]\d\d\b/i.test(title ?? "");
}

function headingLocation(heading: string): ParamLocation | undefined {
  const text = heading.toLowerCase();
  if (/\bpath\b/.test(text) && /param|variable|argument/.test(text)) return "path";
  if (/\bquery\b/.test(text)) return "query";
  if (/\bheaders?\b/.test(text)) return "header";
  if (/\bresponse|returns?\b|\bresult\b/.test(text)) return "response";
  if (/\bbody\b|request (fields|parameters|attributes)|\bpayload\b/.test(text)) return "body";
  if (/\bparameters?\b|\barguments?\b|\battributes?\b|\bfields\b/.test(text)) return undefined;
  return undefined;
}

function paramHeading(heading: string): boolean {
  return /\b(param|parameters?|arguments?|attributes?|fields?|body|query|headers?|response|returns?|properties)\b/i.test(heading);
}

const NAME_COLUMNS = ["name", "parameter", "param", "field", "attribute", "property", "key", "argument", "parameter name", "field name"];

function cellText(cell: string): string {
  return cell
    .replace(/<[^>]+>/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*_]/g, "")
    .trim();
}

function nameFromCell(cell: string): string | undefined {
  const text = cellText(cell);
  const match = /^[A-Za-z_$][\w$]*(?:(?:\.|\[\]\.?)[A-Za-z_$][\w$]*)*/.exec(text);
  return match?.[0];
}

function requiredWord(text: string): boolean | undefined {
  const lower = text.toLowerCase();
  if (/\boptional\b/.test(lower)) return false;
  if (/\brequired\b|^(yes|true|y|✓|✔|✅|x)$/.test(lower.trim())) return true;
  if (/^(no|false|n|-|–)$/.test(lower.trim())) return false;
  return undefined;
}

export interface TableRow {
  cells: string[];
  line: number;
}

/** A Markdown or HTML table whose header names a parameter column becomes parameter docs. */
export function interpretTable(
  header: string[],
  rows: TableRow[],
  context: { file: string; location?: ParamLocation; nested: boolean; endpoint?: EndpointRef },
): ParamDoc[] {
  const lower = header.map((cell) => cellText(cell).toLowerCase());
  const nameAt = lower.findIndex((cell) => NAME_COLUMNS.includes(cell));
  if (nameAt === -1) return [];
  const typeAt = lower.findIndex((cell) => cell === "type" || cell === "data type" || cell === "schema");
  const requiredAt = lower.findIndex((cell) => cell === "required" || cell === "required?" || cell === "optional");
  const inAt = lower.findIndex((cell) => cell === "in" || cell === "location" || cell === "where");
  const descAt = lower.findIndex((cell) => cell.startsWith("desc"));
  if (typeAt === -1 && requiredAt === -1 && descAt === -1) return [];
  const out: ParamDoc[] = [];
  for (const row of rows) {
    const rawName = row.cells[nameAt] ?? "";
    const name = nameFromCell(rawName);
    if (!name) continue;
    const type = typeAt >= 0 ? cellText(row.cells[typeAt] ?? "") : undefined;
    let required = requiredAt >= 0 ? requiredWord(cellText(row.cells[requiredAt] ?? "")) : undefined;
    if (requiredAt >= 0 && lower[requiredAt] === "optional" && required !== undefined) required = !required;
    if (required === undefined && type) required = /\brequired\b/i.test(type) ? true : /\boptional\b/i.test(type) ? false : undefined;
    if (required === undefined && /\*$|\(required\)/i.test(cellText(rawName) + rawName.replace(/`/g, ""))) required = true;
    let location = context.location;
    if (inAt >= 0) {
      const where = cellText(row.cells[inAt] ?? "").toLowerCase();
      if (where === "path" || where === "query" || where === "header" || where === "body") location = where;
    }
    out.push({
      file: context.file,
      line: row.line,
      name,
      location,
      required,
      type: type?.replace(/\b(required|optional)\b/gi, "").trim() || undefined,
      nested: context.nested || name.includes("."),
      style: "table",
      endpoint: context.endpoint,
    });
  }
  return out;
}

function splitRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let cell = "";
  let inCode = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (ch === "`") inCode = !inCode;
    if (ch === "\\" && trimmed[i + 1] === "|") {
      cell += "|";
      i += 1;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(cell.trim());
      cell = "";
      continue;
    }
    cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

function attr(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|\\{\\s*["'\`]([^"'\`]*)["'\`]\\s*\\}|\\{([^}]*)\\})`).exec(tag);
  if (!match) return undefined;
  return match[1] ?? match[2] ?? match[3] ?? match[4];
}

function hasBareAttr(tag: string, name: string): boolean {
  return new RegExp(`\\s${name}(\\s|/?>|=\\s*\\{?\\s*true)`).test(tag) && !new RegExp(`\\s${name}\\s*=\\s*\\{?\\s*false`).test(tag);
}

/** `<ParamField query="limit" type="number" required>` and `<ResponseField name="id">`. */
export function componentParam(tag: string, file: string, line: number, nested: boolean, endpoint?: EndpointRef): ParamDoc | undefined {
  const isResponse = /^<ResponseField\b/.test(tag);
  let location: ParamLocation | undefined;
  let name: string | undefined;
  if (isResponse) {
    location = "response";
    name = attr(tag, "name");
  } else {
    for (const where of ["path", "query", "header", "body"] as const) {
      const value = attr(tag, where);
      if (value) {
        location = where;
        name = value;
        break;
      }
    }
    if (!name) name = attr(tag, "name");
  }
  if (!name) return undefined;
  return {
    file,
    line,
    name,
    location,
    required: hasBareAttr(tag, "required") ? true : undefined,
    type: attr(tag, "type"),
    nested,
    style: "component",
    endpoint,
  };
}

function frontmatterEndpoint(lines: string[], file: string): { end: number; endpoint?: EndpointRef } {
  if (lines[0]?.trim() !== "---") return { end: 0 };
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i]!.trim() === "---") {
      for (let j = 1; j < i; j += 1) {
        const match = /^(api|openapi)\s*:\s*(.+)$/.exec(lines[j]!.trim());
        if (!match) continue;
        const parsed = parseEndpointText(match[2]!.replace(/^['"]|['"]$/g, ""));
        if (parsed) return { end: i + 1, endpoint: { ...parsed, file, line: j + 1, source: "frontmatter" } };
      }
      return { end: i + 1 };
    }
  }
  return { end: 0 };
}

function proseEndpoints(text: string, file: string, line: number, source: EndpointRef["source"]): EndpointRef[] {
  const out: EndpointRef[] = [];
  for (const match of text.matchAll(ENDPOINT_RE)) {
    const path = match[2]!.replace(/[.,;:]+$/, "");
    if (path === "/" || path.length < 2) continue;
    out.push({ method: match[1]!, path, file, line, source });
  }
  return out;
}

/** The paragraph after a field name, joined into one line. */
function nextProse(lines: string[], from: number): string | undefined {
  let i = from;
  while (i < lines.length && i < from + 3 && !lines[i]!.trim()) i += 1;
  const out: string[] = [];
  for (; i < lines.length && out.length < 6; i += 1) {
    const text = lines[i]!.trim();
    if (!text || /^(#|\*\*[^*]+\*\*(\s+`|$)|<|```|\|)/.test(text)) break;
    out.push(text);
  }
  return out.length ? out.join(" ") : undefined;
}

function stripIndent(lines: string[], indent: number): string[] {
  return lines.map((line) => {
    let cut = 0;
    while (cut < indent && (line[cut] === " " || line[cut] === "\t")) cut += 1;
    return line.slice(cut);
  });
}

/** Markdown and MDX: fenced blocks, tables, Mintlify fields, bold-name param lines, endpoint mentions. */
export function extractMarkdown(page: DocPage, options: ExtractOptions = {}): ExtractedPage {
  const lines = page.text.split(/\r?\n/);
  const { end: bodyStart, endpoint: pageEndpoint } = frontmatterEndpoint(lines, page.file);
  const blocks: CodeBlock[] = [];
  const params: ParamDoc[] = [];
  const endpoints: EndpointRef[] = pageEndpoint ? [pageEndpoint] : [];
  let roleStack: BlockRole[] = [];
  let expandDepth = 0;
  let heading = "";
  let headingEndpoint: EndpointRef | undefined;
  let nestedByList = false;
  let lastJsonContext = "";

  for (let i = bodyStart; i < lines.length; i += 1) {
    const line = lines[i]!;
    const fence = /^(\s*)(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      const indent = fence[1]!.length;
      const marker = fence[2]!;
      const info = parseInfo(fence[3] ?? "");
      const body: string[] = [];
      let j = i + 1;
      const close = new RegExp(`^\\s*${marker[0] === "`" ? "`" : "~"}{${marker.length},}\\s*$`);
      while (j < lines.length && !close.test(lines[j]!)) {
        body.push(lines[j]!);
        j += 1;
      }
      const code = stripIndent(body, indent).join("\n");
      const language = classify(info.lang, code, options.cliName);
      let role: BlockRole = roleStack.at(-1) ?? "plain";
      if (role === "plain" && responseTitled(info.title)) role = "response";
      if (role === "plain" && language === "json" && /\bresponse\b|\breturns?\b|\bexample response\b/i.test(lastJsonContext)) role = "response";
      blocks.push({
        id: `${page.file}:${i + 2}`,
        file: page.file,
        line: i + 2,
        lang: info.lang,
        title: info.title,
        language,
        role,
        code,
        status: statusOf(info.title),
      });
      i = j;
      continue;
    }

    const trimmed = line.trim();
    if (/<RequestExample\b/.test(trimmed)) roleStack.push("request");
    if (/<ResponseExample\b/.test(trimmed)) roleStack.push("response");
    if (/<\/(RequestExample|ResponseExample)>/.test(trimmed)) roleStack = roleStack.slice(0, -1);
    if (/<Expandable\b/.test(trimmed) && !/\/>\s*$/.test(trimmed)) expandDepth += 1;
    if (/<\/Expandable>/.test(trimmed)) expandDepth = Math.max(0, expandDepth - 1);

    const headingMatch = /^(#{1,6})\s+(.*)$/.exec(line);
    if (headingMatch) {
      heading = headingMatch[2]!.trim();
      nestedByList = false;
      const mentioned = proseEndpoints(heading, page.file, i + 1, "heading");
      if (mentioned.length) headingEndpoint = mentioned[0];
      else if (headingMatch[1]!.length <= 2) headingEndpoint = undefined;
      endpoints.push(...mentioned);
      lastJsonContext = heading;
      continue;
    }
    if (trimmed) lastJsonContext = `${heading} ${trimmed}`;

    const endpointContext = headingEndpoint ?? pageEndpoint;
    const location = headingLocation(heading);

    const tagStart = /<(ParamField|ResponseField)\b/.exec(line);
    if (tagStart) {
      let tag = line.slice(tagStart.index);
      let k = i;
      while (!/>/.test(tag.replace(/=\{[^}]*\}/g, "")) && k + 1 < lines.length && k - i < 10) {
        k += 1;
        tag += ` ${lines[k]!.trim()}`;
      }
      const param = componentParam(tag, page.file, i + 1, expandDepth > 0, endpointContext);
      if (param) params.push({ ...param, description: tag.replace(/^[^>]*>/, "").replace(/<\/(ParamField|ResponseField)>.*$/, "").trim() || nextProse(lines, k + 1) });
      continue;
    }

    if (/^\|/.test(trimmed) && i + 1 < lines.length && /^\|?\s*:?-{2,}/.test(lines[i + 1]!.trim())) {
      const header = splitRow(trimmed);
      const rows: TableRow[] = [];
      let k = i + 2;
      while (k < lines.length && /^\|/.test(lines[k]!.trim())) {
        rows.push({ cells: splitRow(lines[k]!), line: k + 1 });
        k += 1;
      }
      params.push(...interpretTable(header, rows, { file: page.file, location, nested: false, endpoint: endpointContext }));
      i = k - 1;
      continue;
    }

    const plain = trimmed.replace(/\\([_*[\]`])/g, "$1");
    // A bare bold name (`**properties**`, `**column_map**`) opens a nested list in flattened field docs.
    if (/^\*\*[A-Za-z_][\w ]*\*\*$/.test(plain) || /^#+\s*properties$/i.test(trimmed)) {
      nestedByList = true;
      continue;
    }
    const bold = /^\*\*([A-Za-z_$][\w$.\-[\]]*)\*\*\s+`([^`]+)`(.*)$/.exec(plain);
    if (bold && (paramHeading(heading) || location)) {
      params.push({
        description: nextProse(lines, i + 1),
        file: page.file,
        line: i + 1,
        name: bold[1]!,
        location,
        required: /\*required\*|\brequired\b/i.test(bold[3] ?? "") ? true : undefined,
        type: bold[2],
        nested: nestedByList || expandDepth > 0,
        style: "bold",
        endpoint: endpointContext,
      });
      continue;
    }
    const listed = /^[-*]\s+`([A-Za-z_$][\w$.[\]]*)`\s*\(([^)]*)\)/.exec(plain);
    if (listed && location && paramHeading(heading)) {
      const meta = listed[2] ?? "";
      params.push({
        file: page.file,
        line: i + 1,
        name: listed[1]!,
        location,
        required: requiredWord(meta),
        type: meta.replace(/\b(required|optional)\b/gi, "").replace(/[,;]\s*$/, "").trim() || undefined,
        nested: listed[1]!.includes(".") || /^\s{2,}[-*]/.test(line),
        style: "list",
        endpoint: endpointContext,
      });
      continue;
    }

    if (!trimmed.startsWith("<") && !trimmed.startsWith("|")) {
      endpoints.push(...proseEndpoints(line, page.file, i + 1, "prose"));
    }
  }
  return { page, blocks, params, endpoints, pageEndpoint };
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'", "#x27": "'", "#x2F": "/", "#47": "/" };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (ENTITIES[name] !== undefined) return ENTITIES[name]!;
    if (name.startsWith("#x") || name.startsWith("#X")) return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    if (name.startsWith("#")) return String.fromCodePoint(Number(name.slice(1)));
    return whole;
  });
}

/** Remove tags but keep every newline, so offsets still map to source lines. */
function stripTagsKeepLines(html: string): string {
  return html.replace(/<[^>]*>/g, (tag) => "\n".repeat((tag.match(/\n/g) ?? []).length));
}

function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i += 1) if (text.charCodeAt(i) === 10) line += 1;
  return line;
}

/** HTML pages: `<pre><code class="language-x">` blocks, tables, headings and endpoint mentions. */
export function extractHtml(page: DocPage, options: ExtractOptions = {}): ExtractedPage {
  const html = page.text.replace(/<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>|<!--[\s\S]*?-->/gi, (chunk) => "\n".repeat((chunk.match(/\n/g) ?? []).length));
  const blocks: CodeBlock[] = [];
  const params: ParamDoc[] = [];
  const endpoints: EndpointRef[] = [];

  const headings: { offset: number; text: string }[] = [];
  for (const match of html.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)) {
    headings.push({ offset: match.index ?? 0, text: decodeEntities(stripTagsKeepLines(match[2] ?? "")).replace(/\s+/g, " ").trim() });
  }
  const headingBefore = (offset: number) => [...headings].reverse().find((h) => h.offset < offset)?.text ?? "";

  for (const match of html.matchAll(/<pre\b([^>]*)>([\s\S]*?)<\/pre>/gi)) {
    const preAttrs = match[1] ?? "";
    const inner = match[2] ?? "";
    const codeTag = /<code\b([^>]*)>/i.exec(inner);
    const attrs = `${preAttrs} ${codeTag?.[1] ?? ""}`;
    const lang = (
      /data-(?:language|lang)\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ??
      /\b(?:language|lang)-([\w+#-]+)/i.exec(attrs)?.[1] ??
      ""
    ).toLowerCase();
    const title = /data-title\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    const code = decodeEntities(inner.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]*>/g, "")).replace(/^\n/, "").replace(/\s+$/, "");
    const offset = (match.index ?? 0) + match[0].indexOf(">") + 1;
    const line = lineAt(html, offset);
    const language = classify(lang, code, options.cliName);
    const context = headingBefore(match.index ?? 0);
    const role: BlockRole = responseTitled(title) || (language === "json" && /\bresponse\b|\breturns?\b/i.test(context)) ? "response" : "plain";
    blocks.push({ id: `${page.file}:${line}`, file: page.file, line, lang, title, language, role, code, status: statusOf(title) });
  }

  for (const match of html.matchAll(/<table\b[\s\S]*?<\/table>/gi)) {
    const table = match[0];
    const base = match.index ?? 0;
    const rows: TableRow[] = [];
    let header: string[] | undefined;
    for (const tr of table.matchAll(/<tr\b[\s\S]*?<\/tr>/gi)) {
      const cells = [...tr[0].matchAll(/<(t[hd])\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((cell) => decodeEntities(cell[2] ?? "").replace(/<code\b[^>]*>/gi, "`").replace(/<\/code>/gi, "`"));
      const isHeader = /<th\b/i.test(tr[0]) && !header;
      if (isHeader) header = cells;
      else rows.push({ cells, line: lineAt(html, base + (tr.index ?? 0)) });
    }
    if (!header) continue;
    const heading = headingBefore(base);
    params.push(...interpretTable(header, rows, { file: page.file, location: headingLocation(heading), nested: false }));
  }

  const text = decodeEntities(stripTagsKeepLines(html.replace(/<pre\b[\s\S]*?<\/pre>|<table\b[\s\S]*?<\/table>/gi, (chunk) => "\n".repeat((chunk.match(/\n/g) ?? []).length))));
  text.split("\n").forEach((line, index) => endpoints.push(...proseEndpoints(line, page.file, index + 1, "prose")));
  return { page, blocks, params, endpoints };
}

export function extractPage(page: DocPage, options: ExtractOptions = {}): ExtractedPage {
  return page.format === "html" ? extractHtml(page, options) : extractMarkdown(page, options);
}
