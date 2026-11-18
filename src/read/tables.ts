// Route tables and descriptor objects read as data. Many CLIs, MCP servers and some SDKs keep their
// routes in a table instead of at a call: octokit's endpoints.ts ("POST /orgs/{org}/..."), ldcli's
// generated OperationData{HTTPMethod: "DELETE", Path: "/api/v2/tokens/{id}"}, stripe-cli's
// resource.OperationSpec{Path, Method}, Notion's { method: "get", path: (p) => `pages/${p.page_id}` }.
// Each row is one request fact with provenance literal for its verb and path (written in the row),
// one ViaStep naming the rule, and the row's name as impl. A rule counts in a file only with at least
// minRows rows there, so a request-options object at one call is never taken for a table.
// Lexical: one pass per file over strings and comments, then brackets; no syntax tree (design 0.7).
import { readFileSync } from "node:fs";
import type { LanguageId } from "../lang.js";
import { asVerb, cleanPath, routeShape, unifyHoles, type HttpVerb } from "../match/route.js";
import { regionOf, type ProducerOutput } from "./assemble.js";
import type { SourceFile } from "./files.js";
import { segmentsOf } from "./legacy/from-extraction.js";
import { requestId, type Provenance, type RequestFact, type UnreadSite } from "./model.js";

export interface TableRule {
  /** "route-string", "record-method-path", "go-swagger-operation", "mcp-tool-table". */
  id: string;
  languages: LanguageId[];
  /** Path patterns relative to the source root, "/" separated, "*" and "**" only. Default: every file. */
  files?: string[];
  /** record: an object or struct literal that holds both keys. route-string: a string "VERB /path" used as a key or an element. */
  shape: "record" | "route-string";
  /** RegExp source for the key name: "^(HTTPMethod|Method|method|verb)$". */
  verbKey?: string;
  /** RegExp source: "^(Path|PathPattern|path|url|endpoint)$". */
  pathKey?: string;
  /** Command or tool name: "^(Use|name|Name|command|tool)$". Its value is the row's impl. */
  nameKey?: string;
  /** Used when the record holds no verb key (Stone RPC routes: POST). */
  verbDefault?: HttpVerb;
  /** One more key the record must hold for this rule ("inputSchema" for an MCP tool). Added by stage s3-tables. */
  requireKey?: string;
  /** A table counts only with at least this many rows in one file. Default 5. */
  minRows?: number;
}

const ALL: LanguageId[] = ["ts", "js", "python", "go", "java", "php", "ruby", "csharp"];

/**
 * First match wins for a record, so the specific rules come first. annotation-route (Retrofit @GET("x"),
 * [HttpGet("x")]) reads FnIR.annotations and lands with the landing B frontends; it is not a rule here.
 */
export const TABLE_RULES: readonly TableRule[] = [
  // go-swagger: &runtime.ClientOperation{ID: "createSnapshot", Method: "POST", PathPattern: "/snapshots"}, one per client
  // method. PathPattern exists nowhere else, so one row in a file is a table. The dialect pack reads the same idiom.
  { id: "go-swagger-operation", languages: ["go"], shape: "record", verbKey: "^Method$", pathKey: "^PathPattern$", nameKey: "^ID$", minRows: 1 },
  // A first-party MCP server's tool list: a tool name, an input schema, and the request the tool sends.
  {
    id: "mcp-tool-table",
    languages: ALL,
    shape: "record",
    verbKey: "^(method|httpMethod|http_method|verb)$",
    pathKey: "^(path|httpPath|http_path|endpoint|url|pathTemplate)$",
    nameKey: "^(name|toolName|tool_name|tool)$",
    requireKey: "^(inputSchema|input_schema|parameters|args|annotations)$",
  },
  // ldcli OperationData{Use, HTTPMethod, Path}, stripe-cli OperationSpec{Name, Path, Method}, Amplitude
  // CLI_OPERATIONS [{ method, operationId, path }], Notion { method: "get", path: (p) => `pages/${p.page_id}` }.
  {
    id: "record-method-path",
    languages: ALL,
    shape: "record",
    verbKey: "^(HTTPMethod|HttpMethod|httpMethod|http_method|Method|method|verb|Verb)$",
    pathKey: "^(Path|path|pathTemplate|path_template|PathTemplate|url|URL|endpoint|Endpoint)$",
    nameKey: "^(Use|Name|name|command|Command)$",
  },
  // octokit endpoints.ts: actions: { addCustomLabels...: ["POST /orgs/{org}/actions/runners/{runner_id}/labels"] }.
  { id: "route-string", languages: ALL, shape: "route-string" },
];

const DEFAULT_MIN_ROWS = 5;
const OPERATION_ID_KEY = /^(operationId|operation_id|operationID|OperationID|ID)$/;
const QUERY_KEY = /^(queryParams|query_params|queryParameters)$/;
const BODY_KEY = /^(bodyParams|body_params|bodyParameters)$/;
const ROUTE_STRING = /^(GET|POST|PUT|PATCH|DELETE|HEAD)\s+(\S+)$/;
/** Cheap tests before a file is lexed: it names a verb key, or holds a "VERB /path" string. */
const RECORD_HINT = /\b(?:[Mm]ethod|HTTPMethod|HttpMethod|http_method|[Vv]erb)\b/;
const ROUTE_HINT = /["'`](?:GET|POST|PUT|PATCH|DELETE|HEAD) /;

// ---------------------------------------------------------------------------
// Lexing. TEMPORARY: claims/witness.ts holds the full scanner (scanFile, private today). Core change
// request: export it, and this section shrinks to an import. Until then this is the smaller copy the
// table and delegation readers share; it keeps offsets, blanks comments and string bodies in `code`.

export interface SourceLiteral {
  /** Offset of the opening quote (or of a Python prefix). */
  start: number;
  /** Offset after the closing quote. */
  end: number;
  line: number;
  /** The value, escapes resolved, interpolations as {name} holes. */
  text: string;
}
export interface LexedSource {
  text: string;
  /** `text` with comments and string literals blanked (newlines kept), so brackets and calls read safely. */
  code: string;
  literals: SourceLiteral[];
}

/** The last identifier of an interpolated expression: ${p.page_id} is {page_id}. */
function holeName(expression: string): string {
  const names = expression.match(/[A-Za-z_$][\w$]*/g);
  return names ? names[names.length - 1]!.replace(/\$/g, "") || "param" : "param";
}

function closeBrace(text: string, open: number): number {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    const char = text[at];
    if (char === "{") depth += 1;
    else if (char === "}" && --depth === 0) return at;
    else if (char === "\n" && at - open > 2000) return at;
  }
  return text.length - 1;
}

function regexEnd(text: string, start: number): number {
  let inClass = false;
  for (let at = start + 1; at < text.length; at += 1) {
    const char = text[at];
    if (char === "\n") return -1;
    if (char === "\\") at += 1;
    else if (char === "[") inClass = true;
    else if (char === "]") inClass = false;
    else if (char === "/" && !inClass) {
      let end = at + 1;
      while (end < text.length && /[a-z]/i.test(text[end]!)) end += 1;
      return end;
    }
  }
  return -1;
}

/** One pass: code, line comment, block comment, a string by quote kind, a template string, a regex literal. */
export function lexSource(text: string, language: LanguageId): LexedSource {
  const family = language === "python" ? "python" : language === "ruby" ? "ruby" : "c";
  const jsLike = language === "ts" || language === "js";
  const literals: SourceLiteral[] = [];
  const chunks: string[] = [];
  const length = text.length;
  let from = 0;
  let index = 0;
  let line = 1;
  let last = "";
  const blank = (start: number, end: number): void => {
    if (start > from) chunks.push(text.slice(from, start));
    chunks.push(text.slice(start, end).replace(/[^\n]/g, " "));
    from = end;
  };
  const countLines = (start: number, end: number): void => {
    for (let at = text.indexOf("\n", start); at !== -1 && at < end; at = text.indexOf("\n", at + 1)) line += 1;
  };
  const string = (start: number, quoteAt: number, quote: string, triple: boolean, escapes: boolean, holes: "js" | "ruby" | "brace" | "none", multiline: boolean): void => {
    let at = quoteAt + (triple ? 3 : 1);
    let value = "";
    while (at < length) {
      const char = text[at]!;
      if (escapes && char === "\\") {
        value += text[at + 1] ?? "";
        at += 2;
        continue;
      }
      if (triple ? text.startsWith(quote.repeat(3), at) : char === quote) {
        at += triple ? 3 : 1;
        break;
      }
      if (char === "\n" && !multiline && !triple) break;
      if (holes === "brace" && char === "{" && text[at + 1] === "{") {
        value += "{";
        at += 2;
        continue;
      }
      const hole = ((holes === "js" && char === "$") || (holes === "ruby" && char === "#")) && text[at + 1] === "{" ? at + 1 : holes === "brace" && char === "{" ? at : -1;
      if (hole !== -1) {
        const close = closeBrace(text, hole);
        value += `{${holeName(text.slice(hole + 1, close))}}`;
        at = close + 1;
        continue;
      }
      value += char;
      at += 1;
    }
    literals.push({ start, end: at, line, text: value });
    countLines(start, at);
    blank(start, at);
    index = at;
    last = "x";
  };
  while (index < length) {
    const char = text[index]!;
    const next = text[index + 1];
    if (char === "\n") {
      line += 1;
      index += 1;
      continue;
    }
    if ((family === "c" && char === "/" && next === "/") || (char === "#" && (family !== "c" || (language === "php" && next !== "[")))) {
      const end = text.indexOf("\n", index);
      const stop = end === -1 ? length : end;
      blank(index, stop);
      index = stop;
      continue;
    }
    if (family === "c" && char === "/" && next === "*") {
      const end = text.indexOf("*/", index + 2);
      const stop = end === -1 ? length : end + 2;
      countLines(index, stop);
      blank(index, stop);
      index = stop;
      continue;
    }
    if (jsLike && char === "/" && /^$|[(,=:[!&|?{};+\-*%<>~^]$|^(?:return|typeof|case|in|of)$/.test(last)) {
      const end = regexEnd(text, index);
      if (end !== -1) {
        blank(index, end);
        index = end;
        last = "x";
        continue;
      }
    }
    if (family === "python") {
      const prefix = /^([rRbBuUfF]{0,2})(['"])/.exec(text.slice(index, index + 3));
      if (prefix) {
        const flags = prefix[1]!.toLowerCase();
        const quoteAt = index + prefix[1]!.length;
        const quote = prefix[2]!;
        string(index, quoteAt, quote, text.startsWith(quote.repeat(3), quoteAt), !flags.includes("r"), flags.includes("f") ? "brace" : "none", false);
        continue;
      }
    } else if (char === '"' || char === "'" || char === "`") {
      const triple = (language === "java" || language === "csharp") && text.startsWith('"""', index);
      const holes = char === "`" && jsLike ? "js" : family === "ruby" && char === '"' ? "ruby" : "none";
      string(index, index, char, triple, !(language === "go" && char === "`"), holes, char === "`" || family === "ruby" || language === "php");
      continue;
    }
    if (/[\w$]/.test(char)) {
      let end = index + 1;
      while (end < length && /[\w$]/.test(text[end]!)) end += 1;
      last = text.slice(index, end);
      index = end;
      continue;
    }
    if (!/\s/.test(char)) last = char;
    index += 1;
  }
  if (from < length) chunks.push(text.slice(from));
  return { text, code: chunks.join(""), literals };
}

// ---------------------------------------------------------------------------
// Brackets and tokens over the lexed code.

interface Container {
  open: number;
  /** Offset of the closing bracket; the text length when it never closes. */
  close: number;
  char: "{" | "[" | "(";
  /** Index of the enclosing container, -1 at the top. */
  parent: number;
}

interface Structure {
  lexed: LexedSource;
  language: LanguageId;
  containers: Container[];
  /** Container index by the offset of its opening bracket. */
  openAt: Map<number, number>;
  /** Innermost container of each literal, -1 at the top. */
  literalIn: number[];
  literalAt: Map<number, number>;
  literalEnd: Map<number, number>;
}

/** Bracket pairs over code with strings blanked. A stray closer is ignored; a mismatched one closes what it skips. */
function structureOf(lexed: LexedSource, language: LanguageId): Structure {
  const { code, literals } = lexed;
  const containers: Container[] = [];
  const openAt = new Map<number, number>();
  const literalIn: number[] = [];
  const stack: number[] = [];
  let next = 0;
  for (let at = 0; at < code.length; at += 1) {
    while (next < literals.length && literals[next]!.start <= at) {
      literalIn.push(stack.length ? stack[stack.length - 1]! : -1);
      next += 1;
    }
    const char = code[at];
    if (char === "{" || char === "[" || char === "(") {
      openAt.set(at, containers.length);
      stack.push(containers.length);
      containers.push({ open: at, close: code.length, char, parent: stack.length > 1 ? stack[stack.length - 2]! : -1 });
    } else if (char === "}" || char === "]" || char === ")") {
      const want = char === "}" ? "{" : char === "]" ? "[" : "(";
      let depth = stack.length - 1;
      while (depth >= 0 && containers[stack[depth]!]!.char !== want) depth -= 1;
      if (depth < 0) continue;
      while (stack.length > depth) containers[stack.pop()!]!.close = at;
    }
  }
  while (next < literals.length) {
    literalIn.push(stack.length ? stack[stack.length - 1]! : -1);
    next += 1;
  }
  const literalAt = new Map<number, number>();
  const literalEnd = new Map<number, number>();
  literals.forEach((literal, index) => {
    literalAt.set(literal.start, index);
    literalEnd.set(literal.end, index);
  });
  return { lexed, language, containers, openAt, literalIn, literalAt, literalEnd };
}

interface Token {
  kind: "ident" | "literal" | "punct";
  text: string;
  start: number;
  end: number;
}

/** The token that ends at or before `at`. Blanked literal bodies read as one literal token. */
function prevToken(s: Structure, at: number): Token | undefined {
  const { code, literals } = s.lexed;
  let end = at;
  for (;;) {
    const literal = s.literalEnd.get(end);
    if (literal !== undefined) return { kind: "literal", text: literals[literal]!.text, start: literals[literal]!.start, end };
    if (end > 0 && /\s/.test(code[end - 1]!)) end -= 1;
    else break;
  }
  if (end === 0) return undefined;
  if (/[\w$.]/.test(code[end - 1]!)) {
    let start = end - 1;
    while (start > 0 && /[\w$.]/.test(code[start - 1]!)) start -= 1;
    return { kind: "ident", text: code.slice(start, end), start, end };
  }
  const two = code.slice(end - 2, end);
  if (two === ":=" || two === "=>") return { kind: "punct", text: two, start: end - 2, end };
  return { kind: "punct", text: code[end - 1]!, start: end - 1, end };
}

/** The token that starts at or after `at`. */
function nextToken(s: Structure, at: number): Token | undefined {
  const { code, literals } = s.lexed;
  let start = at;
  for (;;) {
    const literal = s.literalAt.get(start);
    if (literal !== undefined) return { kind: "literal", text: literals[literal]!.text, start, end: literals[literal]!.end };
    if (start < code.length && /\s/.test(code[start]!)) start += 1;
    else break;
  }
  if (start >= code.length) return undefined;
  if (/[\w$]/.test(code[start]!)) {
    let end = start + 1;
    while (end < code.length && /[\w$.]/.test(code[end]!)) end += 1;
    return { kind: "ident", text: code.slice(start, end), start, end };
  }
  const two = code.slice(start, start + 2);
  if (two === ":=" || two === "=>" || two === "::") return { kind: "punct", text: two, start, end: start + 2 };
  return { kind: "punct", text: code[start]!, start, end: start + 1 };
}

const NOT_A_TYPE = new Set(["return", "else", "do", "try", "finally", "case", "default", "yield", "await", "in", "of", "then", "begin"]);

function lastSegment(name: string): string {
  return name.split(".").filter(Boolean).pop() ?? name;
}

/** Skip a composite type written before a literal's brace: OperationData{, &runtime.ClientOperation{, []Param{, map[K]*V{. */
function beforeType(s: Structure, open: number): Token | undefined {
  let token = prevToken(s, open);
  if (token?.kind !== "ident") return token;
  if (NOT_A_TYPE.has(token.text)) return undefined;
  token = prevToken(s, token.start);
  for (let guard = 0; token && guard < 6; guard += 1) {
    if (token.kind === "punct" && (token.text === "*" || token.text === "&")) token = prevToken(s, token.start);
    else if (token.kind === "punct" && token.text === "]") {
      const bracket = s.lexed.code.lastIndexOf("[", token.start);
      if (bracket === -1) return undefined;
      token = prevToken(s, bracket);
      if (token?.kind === "ident" && token.text === "map") token = prevToken(s, token.start);
    } else break;
  }
  return token;
}

const labels = new WeakMap<Structure, Map<number, string | undefined>>();

/**
 * The name a container is bound to: the key or variable it is assigned to (`actions: {`, `var V1X = T{`,
 * `const Endpoints: Type = {`, `"list": {`), or for a record passed to a call after other arguments, the
 * call's first argument (`NewOperationCmd(gen_AccessTokensResourceCmd, ..., OperationData{`).
 */
function labelOf(s: Structure, index: number): string | undefined {
  let cache = labels.get(s);
  if (!cache) labels.set(s, (cache = new Map()));
  if (cache.has(index)) return cache.get(index);
  const container = s.containers[index]!;
  let label: string | undefined;
  const token = container.char === "(" ? undefined : beforeType(s, container.open);
  if (token?.kind === "punct" && (token.text === ":" || token.text === "=" || token.text === ":=" || token.text === "=>")) {
    const key = prevToken(s, token.start);
    if (key?.kind === "literal") label = key.text;
    else if (key?.kind === "ident") {
      label = lastSegment(key.text);
      const colon = token.text === "=" ? prevToken(s, key.start) : undefined;
      const named = colon?.kind === "punct" && colon.text === ":" ? prevToken(s, colon.start) : undefined;
      if (named?.kind === "ident") label = lastSegment(named.text);
    }
  } else if (token?.kind === "punct" && token.text === "," && container.parent >= 0 && s.containers[container.parent]!.char === "(") {
    const first = nextToken(s, s.containers[container.parent]!.open + 1);
    const after = first?.kind === "ident" ? nextToken(s, first.end) : undefined;
    if (first?.kind === "ident" && after?.kind === "punct" && after.text === ",") label = lastSegment(first.text);
  }
  cache.set(index, label);
  return label;
}

/** True when the container is assigned to a local variable: `x := T{`, or `x = {` inside a block. */
function isLocalBinding(s: Structure, index: number): boolean {
  const token = beforeType(s, s.containers[index]!.open);
  return token?.kind === "punct" && (token.text === ":=" || (token.text === "=" && s.containers[index]!.parent >= 0));
}

/** Labels from the outermost container down to `index`, at most four. */
function chainOf(s: Structure, index: number): string[] {
  const chain: string[] = [];
  for (let at = index; at >= 0; at = s.containers[at]!.parent) {
    const label = labelOf(s, at);
    if (label && chain[0] !== label) chain.unshift(label);
  }
  return chain.slice(-4);
}

// ---------------------------------------------------------------------------
// Records: key-value entries of a brace (or a PHP array).

type Value =
  | { kind: "string"; literal: number }
  | { kind: "ident"; text: string }
  | { kind: "array"; container: number }
  | { kind: "other" };

interface Entry {
  key: string;
  keyAt: number;
  value: Value;
}

const ARROW_HEAD = /^(?:async\s+)?(?:\([^]*\)|[A-Za-z_$][\w$]*)\s*(?::\s*[\w$.<>[\]|, ]+)?\s*=>\s*$|^lambda\b[^:]*:\s*$/;

function firstLiteralFrom(s: Structure, at: number): number {
  const literals = s.lexed.literals;
  let low = 0;
  let high = literals.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (literals[mid]!.start < at) low = mid + 1;
    else high = mid;
  }
  return low;
}

function valueOf(s: Structure, start: number, end: number): Value {
  const { code, literals } = s.lexed;
  const literal = s.literalAt.get(start);
  if (literal !== undefined && /^\s*(?:as\s+const\s*)?$/.test(code.slice(literals[literal]!.end, end))) return { kind: "string", literal };
  const child = s.openAt.get(start);
  if (child !== undefined && s.containers[child]!.char === "[" && /^\s*$/.test(code.slice(s.containers[child]!.close + 1, end))) return { kind: "array", container: child };
  // A path given as a function of its parameters: (p: P): string => `pages/${p.page_id}`, lambda p: f"x/{p.id}".
  const first = firstLiteralFrom(s, start);
  const only = literals[first];
  if (only && only.start < end && (literals[first + 1]?.start ?? Infinity) >= end && /^\s*$/.test(code.slice(only.end, end)) && ARROW_HEAD.test(code.slice(start, only.start))) return { kind: "string", literal: first };
  const ident = /^:?[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/.exec(code.slice(start, Math.min(end, start + 120)));
  if (ident && /^\s*$/.test(code.slice(start + ident[0].length, end))) return { kind: "ident", text: ident[0] };
  return { kind: "other" };
}

/** Top-level entries of a container: split at commas that are not inside a nested bracket. */
function entriesOf(s: Structure, index: number): Entry[] {
  const { code } = s.lexed;
  const container = s.containers[index]!;
  const entries: Entry[] = [];
  const push = (from: number, to: number): void => {
    const key = nextToken(s, from);
    if (!key || key.start >= to) return;
    let name: string | undefined;
    let afterKey = key.end;
    if (key.kind === "literal") name = key.text;
    else if (key.kind === "ident") name = key.text;
    else if (key.text === ":" && s.language === "ruby") {
      const symbol = nextToken(s, key.end);
      if (symbol?.kind === "ident") ({ text: name, end: afterKey } = symbol);
    }
    if (!name) return;
    const separator = nextToken(s, afterKey);
    if (!separator || separator.kind !== "punct" || !(separator.text === ":" || separator.text === "=" || separator.text === "=>")) return;
    if (separator.text === "=" && code[separator.end] === "=") return;
    let valueStart = separator.end;
    while (valueStart < to && /\s/.test(code[valueStart]!) && !s.literalAt.has(valueStart)) valueStart += 1;
    entries.push({ key: name, keyAt: key.start, value: valueOf(s, valueStart, to) });
  };
  let from = container.open + 1;
  for (let at = container.open + 1; at < container.close; at += 1) {
    const child = s.openAt.get(at);
    if (child !== undefined) {
      at = s.containers[child]!.close;
      continue;
    }
    if (code[at] === ",") {
      push(from, at);
      from = at + 1;
    }
  }
  push(from, container.close);
  return entries;
}

function stringArray(s: Structure, index: number): string[] | undefined {
  const out: string[] = [];
  const container = s.containers[index]!;
  const { code, literals } = s.lexed;
  let from = container.open + 1;
  const take = (to: number): boolean => {
    const token = nextToken(s, from);
    if (!token || token.start >= to) return true;
    if (token.kind !== "literal" || !/^\s*$/.test(code.slice(token.end, to))) return false;
    out.push(literals[s.literalAt.get(token.start)!]!.text);
    return true;
  };
  for (let at = container.open + 1; at < container.close; at += 1) {
    if (s.openAt.has(at)) return undefined;
    if (code[at] === ",") {
      if (!take(at)) return undefined;
      from = at + 1;
    }
  }
  return take(container.close) ? out : undefined;
}

// ---------------------------------------------------------------------------
// Rows to request facts.

interface CompiledRule {
  rule: TableRule;
  verb?: RegExp;
  path?: RegExp;
  name?: RegExp;
  require?: RegExp;
  files?: RegExp[];
}

function globRegex(pattern: string): RegExp {
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\/?/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\u0000/g, ".*");
  return new RegExp(`^${source}$`);
}

function compile(rule: TableRule): CompiledRule {
  return {
    rule,
    ...(rule.verbKey ? { verb: new RegExp(rule.verbKey) } : {}),
    ...(rule.pathKey ? { path: new RegExp(rule.pathKey) } : {}),
    ...(rule.nameKey ? { name: new RegExp(rule.nameKey) } : {}),
    ...(rule.requireKey ? { require: new RegExp(rule.requireKey) } : {}),
    ...(rule.files ? { files: rule.files.map(globRegex) } : {}),
  };
}

/** A verb written as a known constant: http.MethodPost, HttpMethod.GET, Method.Post, Ruby :get. A bare name is a variable. */
function verbOfIdent(text: string): HttpVerb | undefined {
  const last = lastSegment(text.replace(/^:/, ""));
  const go = /^Method(Get|Post|Put|Patch|Delete|Head)$/.exec(last);
  if (go) return asVerb(go[1]);
  return text.includes(".") || text.startsWith(":") ? asVerb(last) : undefined;
}

interface Row {
  rule: TableRule;
  line: number;
  impl: string;
  verb?: { verb: HttpVerb; provenance: Provenance };
  path?: { text: string; line: number };
  operationId?: string;
  query?: string[];
  body?: string[];
  snippet: string;
}

function snippetOf(text: string, start: number): string {
  return text.slice(start, start + 400).replace(/\s+/g, " ").trim().slice(0, 160);
}

function fileStem(rel: string): string {
  return (rel.split("/").pop() ?? rel).replace(/\.[^.]+$/, "");
}

/** A brace record is a call site, not a table row, when it is an untyped object handed straight to a call. */
function isCallArgument(s: Structure, index: number): boolean {
  const container = s.containers[index]!;
  if (container.parent < 0 || s.containers[container.parent]!.char !== "(") return false;
  const typed = (s.language === "go" || s.language === "java" || s.language === "csharp") && /[\w$]/.test(s.lexed.code[container.open - 1] ?? "");
  return !typed;
}

function recordRows(s: Structure, rules: readonly CompiledRule[], rel: string): Row[] {
  const rows: Row[] = [];
  const { literals, text } = s.lexed;
  s.containers.forEach((container, index) => {
    if (!(container.char === "{" || (container.char === "[" && s.language === "php"))) return;
    if (isCallArgument(s, index)) return;
    const entries = entriesOf(s, index);
    if (entries.length < 2) return;
    for (const compiled of rules) {
      const verbEntry = compiled.verb ? entries.find((entry) => compiled.verb!.test(entry.key)) : undefined;
      const pathEntry = entries.find((entry) => compiled.path!.test(entry.key));
      if (!pathEntry || (!verbEntry && !compiled.rule.verbDefault)) continue;
      if (verbEntry && verbEntry.value.kind !== "string" && verbEntry.value.kind !== "ident") continue;
      if (compiled.require && !entries.some((entry) => compiled.require!.test(entry.key))) continue;
      const nameEntry = compiled.name ? entries.find((entry) => compiled.name!.test(entry.key) && entry.value.kind === "string") : undefined;
      const idEntry = entries.find((entry) => OPERATION_ID_KEY.test(entry.key) && entry.value.kind === "string");
      const own = labelOf(s, index);
      // The name key names the row; a list element with no name of its own (CLI_OPERATIONS[i]) takes its operationId.
      const nameOf = nameEntry ?? (own ? undefined : idEntry);
      const name = nameOf?.value.kind === "string" ? literals[nameOf.value.literal]!.text : undefined;
      // A record held by a local variable (op := &runtime.ClientOperation{ID: ...}) is named by its name key alone.
      const chain = [...(container.parent >= 0 ? chainOf(s, container.parent) : []), ...(own && !(name && isLocalBinding(s, index)) ? [own] : [])];
      const impl = [...chain, ...(name ? [name] : [])].join(".") || `${fileStem(rel)}:${lineAt(s, container.open)}`;
      const row: Row = { rule: compiled.rule, line: lineAt(s, pathEntry.keyAt), impl, snippet: snippetOf(text, container.open) };
      if (verbEntry?.value.kind === "string") {
        const verb = asVerb(literals[verbEntry.value.literal]!.text);
        if (verb) row.verb = { verb, provenance: "literal" };
      } else if (verbEntry?.value.kind === "ident") {
        const verb = verbOfIdent(verbEntry.value.text);
        if (verb) row.verb = { verb, provenance: "constant" };
      } else if (compiled.rule.verbDefault) row.verb = { verb: compiled.rule.verbDefault, provenance: "constant" };
      if (pathEntry.value.kind === "string") {
        const literal = literals[pathEntry.value.literal]!;
        row.path = { text: literal.text, line: literal.line };
        row.line = literal.line;
      }
      if (idEntry?.value.kind === "string") row.operationId = literals[idEntry.value.literal]!.text;
      const query = entries.find((entry) => QUERY_KEY.test(entry.key) && entry.value.kind === "array");
      const body = entries.find((entry) => BODY_KEY.test(entry.key) && entry.value.kind === "array");
      if (query?.value.kind === "array") row.query = stringArray(s, query.value.container);
      if (body?.value.kind === "array") row.body = stringArray(s, body.value.container);
      rows.push(row);
      break;
    }
  });
  return rows;
}

/** An array literal, not an index: `["GET /x"]` is a list, `Endpoints["GET /x"]` looks a value up. */
function isArrayLiteral(s: Structure, index: number): boolean {
  const container = s.containers[index]!;
  if (container.char === "{") return s.language === "go" || s.language === "java" || s.language === "csharp";
  if (container.char !== "[") return false;
  const before = prevToken(s, container.open);
  if (!before) return true;
  if (before.kind === "literal") return false;
  if (before.kind === "ident") return NOT_A_TYPE.has(before.text);
  return before.text !== ")" && before.text !== "]";
}

/** A route string counts as a whole element of a list or as a key; inside a type index or a sentence it does not. */
function isRouteEntry(s: Structure, literal: SourceLiteral, container: number): boolean {
  const before = prevToken(s, literal.start);
  const after = nextToken(s, literal.end);
  if (after?.kind === "punct" && (after.text === ":" || after.text === "=>")) return true;
  const element = before?.kind === "punct" && (before.text === "[" || before.text === "{" || before.text === ",") && after?.kind === "punct" && (after.text === "," || after.text === "]" || after.text === "}");
  return element && container >= 0 && isArrayLiteral(s, container);
}

function routeStringRows(s: Structure, rule: TableRule, rel: string): Row[] {
  const rows: Row[] = [];
  s.lexed.literals.forEach((literal, index) => {
    const match = ROUTE_STRING.exec(literal.text);
    if (!match) return;
    const container = s.literalIn[index]!;
    if (!isRouteEntry(s, literal, container)) return;
    const impl = (container >= 0 ? chainOf(s, container) : []).join(".") || `${fileStem(rel)}:${literal.line}`;
    rows.push({ rule, line: literal.line, impl, verb: { verb: match[1] as HttpVerb, provenance: "literal" }, path: { text: match[2]!, line: literal.line }, snippet: literal.text.slice(0, 160) });
  });
  return rows;
}

const lineStarts = new WeakMap<Structure, number[]>();

function lineAt(s: Structure, offset: number): number {
  let starts = lineStarts.get(s);
  if (!starts) {
    starts = [0];
    const { text } = s.lexed;
    for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
    lineStarts.set(s, starts);
  }
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid]! <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

function factOrUnread(row: Row, file: SourceFile): { fact?: RequestFact; unread?: UnreadSite } {
  const site = { file: file.rel, line: row.line };
  const unread = (reason: UnreadSite["reason"]): { unread: UnreadSite } => ({
    unread: { site, callee: row.rule.id, impl: row.impl, reason, snippet: row.snippet, language: file.language, region: `file:${file.rel}` },
  });
  if (!row.verb) return unread("verb-unknown");
  const cleaned = row.path ? cleanPath(unifyHoles(row.path.text)) : undefined;
  if (!cleaned) return unread("dynamic-path");
  const { verb, provenance } = row.verb;
  const shape = routeShape(verb, cleaned.path);
  const query = [...cleaned.query];
  for (const name of row.query ?? []) if (!query.includes(name)) query.push(name);
  const paramsRead = row.query !== undefined && row.body !== undefined;
  const fact: RequestFact = {
    id: requestId({ site, verb, shape, impl: row.impl }),
    verb,
    pathTemplate: cleaned.path,
    shape,
    segments: segmentsOf(cleaned.path),
    prefixUnknown: false,
    ...(row.operationId ? { operationId: row.operationId } : {}),
    query,
    body: [...(row.body ?? [])],
    paramsOpen: !paramsRead,
    impl: row.impl,
    site,
    via: [{ at: site, symbol: row.impl, rule: row.rule.id }],
    provenance: { verb: provenance, path: "literal", ...(row.operationId ? { operationId: "literal" as const } : {}), ...(paramsRead ? { params: "literal" as const } : {}) },
    alternatives: 1,
    language: file.language,
    region: regionOf(cleaned.path, site),
  };
  return { fact };
}

/** The rows of one file, rule by rule, before the minRows count. */
function rowsOfFile(file: SourceFile, rules: readonly CompiledRule[]): Row[] {
  const applicable = rules.filter((compiled) => compiled.rule.languages.includes(file.language) && (!compiled.files || compiled.files.some((pattern) => pattern.test(file.rel))));
  if (!applicable.length) return [];
  let text: string;
  try {
    text = readFileSync(file.path, "utf8");
  } catch {
    return [];
  }
  const records = applicable.filter((compiled) => compiled.rule.shape === "record" && compiled.path);
  const strings = applicable.filter((compiled) => compiled.rule.shape === "route-string");
  const wantRecords = records.length > 0 && RECORD_HINT.test(text);
  const wantStrings = strings.length > 0 && ROUTE_HINT.test(text);
  if (!wantRecords && !wantStrings) return [];
  const s = structureOf(lexSource(text, file.language), file.language);
  const rows = wantRecords ? recordRows(s, records, file.rel) : [];
  for (const compiled of wantStrings ? strings : []) for (const row of routeStringRows(s, compiled.rule, file.rel)) rows.push(row);
  return rows;
}

/**
 * Route tables and descriptor objects in the files as request facts. Both fields have provenance
 * literal (constant for a verb written as http.MethodPost), operationId comes from an operationId or ID
 * key, impl is the row's name (its keys and variable, then the name key), and one ViaStep carries the
 * rule id. A row whose verb or path cannot be read is an unread site. `rules` defaults to TABLE_RULES.
 */
export function readTables(files: readonly SourceFile[], rules: readonly TableRule[] = TABLE_RULES): ProducerOutput {
  const compiled = rules.map(compile);
  const requests: RequestFact[] = [];
  const unread: UnreadSite[] = [];
  for (const file of files) {
    const rows = rowsOfFile(file, compiled);
    if (!rows.length) continue;
    const counts = new Map<TableRule, number>();
    for (const row of rows) counts.set(row.rule, (counts.get(row.rule) ?? 0) + 1);
    for (const row of rows) {
      if ((counts.get(row.rule) ?? 0) < (row.rule.minRows ?? DEFAULT_MIN_ROWS)) continue;
      const out = factOrUnread(row, file);
      if (out.fact) requests.push(out.fact);
      if (out.unread) unread.push(out.unread);
    }
  }
  return { producer: "table", requests, unread };
}
