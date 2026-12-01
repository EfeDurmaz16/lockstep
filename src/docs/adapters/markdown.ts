// Markdown and MDX pages (twins, llms-full sections, local files, ReadMe's page body). Moved from the Markdown
// half of src/docs-check/extract.ts, which stays wired until stage F2 deletes it. What changed on the move:
// blocks come out raw (no language class, no request or response role: model.ts decides those, design 4.4),
// grouped into tab groups (code-group containers, Tabs, adjacent fences), each with its heading path, and
// fences inside block quotes are read (Perplexity's twin puts most of its fences in `>` quotes, MEASURED).
import type { EndpointRef, ParamDoc, Rendition } from "../types.js";
import type { PageExtraction, RawBlock, RawGroup } from "./types.js";

type ParamLocation = NonNullable<ParamDoc["location"]>;

const METHOD_WORDS = "GET|POST|PUT|PATCH|DELETE|QUERY";
const ENDPOINT_RE = new RegExp(`(?<![A-Za-z])(${METHOD_WORDS})\\s+\`?((?:https?:\\/\\/[^\\s\`'"<>)\\]]+)|\\/[A-Za-z0-9_\\-{}:.$<>\\/]*)\`?`, "g");

/** The endpoint part of `METHOD path-or-url`, with any leading spec file name dropped. */
export function parseEndpointText(text: string): { method: string; path: string } | undefined {
  const match = new RegExp(`(?:^|\\s)(${METHOD_WORDS}|get|post|put|patch|delete)\\s+(\\S+)`).exec(text.trim());
  if (!match) return undefined;
  return { method: match[1]!.toUpperCase(), path: match[2]!.replace(/^['"`]|['"`]$/g, "") };
}

export interface InfoString {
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

export function headingLocation(heading: string): ParamLocation | undefined {
  const text = heading.toLowerCase();
  if (/\bpath\b/.test(text) && /param|variable|argument/.test(text)) return "path";
  if (/\bquery\b/.test(text)) return "query";
  if (/\bheaders?\b/.test(text)) return "header";
  if (/\bresponse|returns?\b|\bresult\b/.test(text)) return "response";
  if (/\bbody\b|request (fields|parameters|attributes)|\bpayload\b/.test(text)) return "body";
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
    const cleanType = type?.replace(/\b(required|optional)\b/gi, "").trim();
    out.push({
      file: context.file,
      line: row.line,
      name,
      ...(location ? { location } : {}),
      ...(required !== undefined ? { required } : {}),
      ...(cleanType ? { type: cleanType } : {}),
      nested: context.nested || name.includes("."),
      style: "table",
      ...(context.endpoint ? { endpoint: context.endpoint } : {}),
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
  const type = attr(tag, "type");
  return {
    file,
    line,
    name,
    ...(location ? { location } : {}),
    ...(hasBareAttr(tag, "required") ? { required: true } : {}),
    ...(type ? { type } : {}),
    nested,
    style: "component",
    ...(endpoint ? { endpoint } : {}),
  };
}

interface Frontmatter {
  end: number;
  endpoint?: EndpointRef;
  keys: string[];
}

function frontmatter(lines: string[], file: string): Frontmatter {
  if (lines[0]?.trim() !== "---") return { end: 0, keys: [] };
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i]!.trim() !== "---") continue;
    const keys: string[] = [];
    let endpoint: EndpointRef | undefined;
    for (let j = 1; j < i; j += 1) {
      const key = /^([A-Za-z_][\w-]*)\s*:/.exec(lines[j]!)?.[1];
      if (key) keys.push(key);
      const match = /^(api|openapi)\s*:\s*(.+)$/.exec(lines[j]!.trim());
      if (!match || endpoint) continue;
      const parsed = parseEndpointText(match[2]!.replace(/^['"]|['"]$/g, ""));
      if (parsed) endpoint = { ...parsed, file, line: j + 1, source: "frontmatter" };
    }
    return { end: i + 1, keys, ...(endpoint ? { endpoint } : {}) };
  }
  return { end: 0, keys: [] };
}

export function proseEndpoints(text: string, file: string, line: number, source: EndpointRef["source"]): EndpointRef[] {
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

/** Removes up to `depth` block-quote markers (`>` and one following space) from the start of a line. */
function unquote(line: string, depth: number): string {
  let rest = line;
  for (let d = 0; d < depth; d += 1) {
    const match = /^\s{0,3}>\s?/.exec(rest);
    if (!match) break;
    rest = rest.slice(match[0].length);
  }
  return rest;
}

function quoteDepth(line: string): number {
  let depth = 0;
  let rest = line;
  for (;;) {
    const match = /^\s{0,3}>\s?/.exec(rest);
    if (!match) return depth;
    depth += 1;
    rest = rest.slice(match[0].length);
  }
}

/** MDX containers that group code blocks. Tabs carry their own label per tab. */
const CODE_CONTAINERS: Record<string, RawGroup["source"]> = {
  CodeGroup: "code-group",
  RequestExample: "code-group",
  ResponseExample: "code-group",
  Tabs: "platform-tabs",
};
const TAB_ITEM = /<(Tab|TabItem)\b([^>]*)>/;

interface Placed {
  block: RawBlock;
  /** Container instance the block sits in, or undefined. */
  container?: { id: string; source: RawGroup["source"] };
  /** Count of prose lines seen before this block on the page; equal counts mean nothing stood between two blocks. */
  proseMark: number;
}

export interface MarkdownOptions {
  /** PageRef.url or the file path: written into ParamDoc.file and EndpointRef.file. */
  file: string;
  rendition: Rendition;
}

export interface MarkdownExtraction extends PageExtraction {
  /** Keys of the frontmatter, when the page has one (`openapi` marks a Mintlify generated page). */
  frontmatterKeys: string[];
}

/** An HTML or MDX comment line: it carries fence contract keys, not prose. */
function isComment(line: string): boolean {
  return /^(<!--|\{\s*\/\*)/.test(line);
}

/**
 * Markdown and MDX: fenced blocks (in lists and block quotes too), their tab groups, parameter tables,
 * Mintlify fields, bold-name and list parameter lines, and endpoint mentions. A block's line is the line of
 * its first code line, 1-based, in this text.
 */
export function extractMarkdownPage(text: string, options: MarkdownOptions): MarkdownExtraction {
  const { file, rendition } = options;
  const lines = text.split(/\r?\n/);
  const front = frontmatter(lines, file);
  const pageEndpoint = front.endpoint;
  const placed: Placed[] = [];
  const params: ParamDoc[] = [];
  const endpoints: EndpointRef[] = pageEndpoint ? [pageEndpoint] : [];
  const containers: Array<{ name: string; id: string; source: RawGroup["source"]; tab?: string }> = [];
  const headings: Array<{ level: number; text: string }> = [];
  let expandDepth = 0;
  let heading = "";
  let headingEndpoint: EndpointRef | undefined;
  let nestedByList = false;
  let proseMark = 0;
  let lastProse: string | undefined;

  for (let i = front.end; i < lines.length; i += 1) {
    const depth = quoteDepth(lines[i]!);
    const line = unquote(lines[i]!, depth);
    const fence = /^(\s*)(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence && !(fence[2]![0] === "`" && fence[3]!.includes("`"))) {
      const indent = fence[1]!.length;
      const marker = fence[2]!;
      const info = parseInfo(fence[3] ?? "");
      const body: string[] = [];
      let j = i + 1;
      const close = new RegExp(`^\\s*${marker[0] === "`" ? "`" : "~"}{${marker.length},}\\s*$`);
      while (j < lines.length && !close.test(unquote(lines[j]!, depth))) {
        body.push(unquote(lines[j]!, depth));
        j += 1;
      }
      const container = containers.at(-1);
      const block: RawBlock = {
        lang: info.lang,
        ...(info.title !== undefined ? { title: info.title } : {}),
        code: stripIndent(body, indent).join("\n"),
        line: i + 2,
        rendition,
        headingPath: headings.map((entry) => entry.text),
        info: (fence[3] ?? "").trim(),
        ...(lastProse ? { commentBefore: lastProse } : {}),
        ...(lastProse && !isComment(lastProse) ? { proseBefore: lastProse } : {}),
      };
      if (container?.tab !== undefined) block.tab = { group: container.id, label: container.tab };
      placed.push({ block, ...(container ? { container: { id: container.id, source: container.source } } : {}), proseMark });
      lastProse = undefined;
      i = j;
      continue;
    }

    const trimmed = line.trim();
    const open = /^<(CodeGroup|RequestExample|ResponseExample|Tabs)\b[^>]*>/.exec(trimmed);
    if (open && !/\/>\s*$/.test(trimmed)) {
      const name = open[1]!;
      containers.push({ name, id: `${name}@${i + 1}`, source: CODE_CONTAINERS[name]! });
    }
    const tabItem = TAB_ITEM.exec(trimmed);
    if (tabItem && containers.length) {
      const label = attr(tabItem[0], "title") ?? attr(tabItem[0], "label") ?? attr(tabItem[0], "value");
      if (label !== undefined) containers.at(-1)!.tab = label;
    }
    const close = /^<\/(CodeGroup|RequestExample|ResponseExample|Tabs)>/.exec(trimmed);
    if (close) {
      const at = containers.map((entry) => entry.name).lastIndexOf(close[1]!);
      if (at >= 0) containers.splice(at);
    }
    if (/<Expandable\b/.test(trimmed) && !/\/>\s*$/.test(trimmed)) expandDepth += 1;
    if (/<\/Expandable>/.test(trimmed)) expandDepth = Math.max(0, expandDepth - 1);

    const headingMatch = /^(#{1,6})\s+(.*)$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      heading = headingMatch[2]!.trim();
      while (headings.length && headings.at(-1)!.level >= level) headings.pop();
      headings.push({ level, text: heading.replace(/\s+#+\s*$/, "") });
      nestedByList = false;
      proseMark += 1;
      lastProse = undefined;
      const mentioned = proseEndpoints(heading, file, i + 1, "heading");
      if (mentioned.length) headingEndpoint = mentioned[0];
      else if (level <= 2) headingEndpoint = undefined;
      endpoints.push(...mentioned);
      continue;
    }
    if (trimmed && !/^<\/?[A-Z][\w.]*\b[^>]*>$/.test(trimmed)) {
      proseMark += 1;
      lastProse = trimmed;
    }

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
      const param = componentParam(tag, file, i + 1, expandDepth > 0, endpointContext);
      if (param) {
        const description = tag.replace(/^[^>]*>/, "").replace(/<\/(ParamField|ResponseField)>.*$/, "").trim() || nextProse(lines, k + 1);
        params.push({ ...param, ...(description ? { description } : {}) });
      }
      continue;
    }

    if (/^\|/.test(trimmed) && i + 1 < lines.length && /^\|?\s*:?-{2,}/.test(unquote(lines[i + 1]!, depth).trim())) {
      const header = splitRow(trimmed);
      const rows: TableRow[] = [];
      let k = i + 2;
      while (k < lines.length && /^\|/.test(unquote(lines[k]!, depth).trim())) {
        rows.push({ cells: splitRow(unquote(lines[k]!, depth)), line: k + 1 });
        k += 1;
      }
      params.push(...interpretTable(header, rows, { file, ...(location ? { location } : {}), nested: false, ...(endpointContext ? { endpoint: endpointContext } : {}) }));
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
      const description = nextProse(lines, i + 1);
      params.push({
        ...(description ? { description } : {}),
        file,
        line: i + 1,
        name: bold[1]!,
        ...(location ? { location } : {}),
        ...(/\*required\*|\brequired\b/i.test(bold[3] ?? "") ? { required: true } : {}),
        type: bold[2]!,
        nested: nestedByList || expandDepth > 0,
        style: "bold",
        ...(endpointContext ? { endpoint: endpointContext } : {}),
      });
      continue;
    }
    const listed = /^[-*]\s+`([A-Za-z_$][\w$.[\]]*)`\s*\(([^)]*)\)/.exec(plain);
    if (listed && location && paramHeading(heading)) {
      const meta = listed[2] ?? "";
      const required = requiredWord(meta);
      const type = meta.replace(/\b(required|optional)\b/gi, "").replace(/[,;]\s*$/, "").trim();
      params.push({
        file,
        line: i + 1,
        name: listed[1]!,
        location,
        ...(required !== undefined ? { required } : {}),
        ...(type ? { type } : {}),
        nested: listed[1]!.includes(".") || /^\s{2,}[-*]/.test(line),
        style: "list",
        ...(endpointContext ? { endpoint: endpointContext } : {}),
      });
      continue;
    }

    if (!trimmed.startsWith("<") && !trimmed.startsWith("|")) endpoints.push(...proseEndpoints(line, file, i + 1, "prose"));
  }

  return {
    groups: groupPlaced(placed),
    params,
    endpoints,
    ...(pageEndpoint ? { pageEndpoint } : {}),
    generatedFromSpec: front.keys.includes("openapi"),
    notes: [],
    frontmatterKeys: front.keys,
  };
}

/** The label a block shows in a tab strip: its title, else its language. */
export function tabLabel(block: RawBlock): string {
  return block.title ?? block.lang;
}

/**
 * Container blocks group by container. Outside a container, fences with nothing but blank lines between
 * them, under one heading, form one group while their labels differ; a repeated label starts a new group.
 */
function groupPlaced(placed: Placed[]): RawGroup[] {
  const groups: RawGroup[] = [];
  const containerOf = new Map<RawGroup, string>();
  let open: { group: RawGroup; containerId?: string; proseMark: number; heading: string; labels: Set<string> } | undefined;
  for (const entry of placed) {
    const heading = entry.block.headingPath.join("\u0000");
    const label = tabLabel(entry.block);
    if (entry.container) {
      if (open?.containerId === entry.container.id) open.group.blocks.push(entry.block);
      else {
        open = { group: { blocks: [entry.block], source: entry.container.source }, containerId: entry.container.id, proseMark: entry.proseMark, heading, labels: new Set([label]) };
        groups.push(open.group);
        containerOf.set(open.group, entry.container.id);
      }
      continue;
    }
    if (open && open.containerId === undefined && open.proseMark === entry.proseMark && open.heading === heading && !open.labels.has(label)) {
      open.group.blocks.push(entry.block);
      open.labels.add(label);
      continue;
    }
    open = { group: { blocks: [entry.block], source: "single" }, proseMark: entry.proseMark, heading, labels: new Set([label]) };
    groups.push(open.group);
  }
  for (const group of groups) {
    if (group.source === "single" && group.blocks.length > 1) group.source = "adjacent-fences";
    if (group.source === "single") continue;
    const id = containerOf.get(group) ?? `${group.source}@${group.blocks[0]!.line ?? 0}`;
    for (const block of group.blocks) if (!block.tab) block.tab = { group: id, label: tabLabel(block) };
  }
  return groups;
}

/** Every block of an extraction, in page order. */
export function blocksOf(extraction: Pick<PageExtraction, "groups">): RawBlock[] {
  return extraction.groups.flatMap((group) => group.blocks);
}
