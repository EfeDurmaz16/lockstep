// Route tables and descriptor objects read as data. Many CLIs, MCP servers and some SDKs keep their
// routes in a table instead of at a call: octokit's endpoints.ts ("POST /orgs/{org}/..."), ldcli's
// generated OperationData{HTTPMethod: "DELETE", Path: "/api/v2/tokens/{id}"}, stripe-cli's
// resource.OperationSpec{Path, Method}, Notion's { method: "get", path: (p) => `pages/${p.page_id}` }.
// Each row is one request fact with provenance literal for its verb and path (written in the row),
// one ViaStep naming the rule, and the row's name as impl. A rule counts in a file only with at least
// minRows rows there, so a request-options object at one call is never taken for a table.
// Lexical: one pass per file through the reader's scanner (lex.ts), then brackets; no syntax tree (design 0.7).
import type { LanguageId } from "../lang.js";
import { asVerb, cleanPath, routeShape, unifyHoles, type HttpVerb } from "../match/route.js";
import { regionOf, type ProducerOutput } from "./assemble.js";
import { globRegex, lexedText, sourceText, type SourceFile } from "./files.js";
import type { LexedSource, SourceLiteral } from "./lex.js";
import { requestId, segmentsOf, type MethodNode, type Provenance, type RequestFact, type UnreadSite } from "./model.js";
import { fileStem, LineIndex, SNIPPET_MAX } from "./text.js";
import type { Expr, FnIR, ProgramFacts } from "./facts.js";

export interface TableRule {
  /** "route-string", "record-method-path", "go-swagger-operation", "mcp-tool-table". */
  id: string;
  languages: LanguageId[];
  /** Path patterns relative to the source root, "/" separated, "*" and "**" only. Default: every file. */
  files?: string[];
  /**
   * record: an object or struct literal that holds both keys (or, with `callee`, a constructor call with keyword
   * arguments). route-string: a string "VERB /path" used as a key or an element. route-tuple: a pair ("GET", "/x")
   * or ["GET", "/x"] held by a list or a dict, never a call's arguments. annotation: the one ANNOTATION_ROUTE
   * rule, read from FnIR.annotations by readAnnotationRoutes, never by the lexical pass.
   */
  shape: "record" | "route-string" | "route-tuple" | "annotation";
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
  /** The requireKey entry must hold a list of strings (Notion's pathParams: [], queryParams: ["filter"]). */
  requireList?: boolean;
  /** RegExp source for the last name of a constructor whose keyword arguments are the record: Route(method="GET", path="/x"). */
  callee?: string;
  /** The row's name is the name of the one MCP tool its file declares ({ name, inputSchema }), as Stainless writes one tool per file. */
  toolInFile?: boolean;
  /** A record without a literal value for nameKey is not a row of this rule (an MCP tool has a name). */
  nameRequired?: boolean;
  /** A table counts only with at least this many rows in one file. Default 5. */
  minRows?: number;
}

const ALL: LanguageId[] = ["ts", "js", "python", "go", "java", "php", "ruby", "csharp"];

/**
 * First match wins for a record, so the specific rules come first. annotation-route (Retrofit @GET("x"),
 * Refit [Get("x")]) reads FnIR.annotations through readAnnotationRoutes; it is ANNOTATION_ROUTE, not a rule here.
 */
export const TABLE_RULES: readonly TableRule[] = [
  // go-swagger: &runtime.ClientOperation{ID: "createSnapshot", Method: "POST", PathPattern: "/snapshots"}, one per client
  // method. PathPattern exists nowhere else, so one row in a file is a table. The dialect pack reads the same idiom.
  { id: "go-swagger-operation", languages: ["go"], shape: "record", verbKey: "^Method$", pathKey: "^PathPattern$", nameKey: "^ID$", minRows: 1 },
  // Stainless MCP servers: export const metadata: Metadata = { resource, operation, httpMethod: 'post', httpPath: '/api/x' }
  // next to the file's one tool ({ name: 'create_x', inputSchema }), one tool per file; the code-mode servers keep the same
  // two keys in one sdkMethods list. httpMethod and httpPath together name nothing else, so one row is a table.
  { id: "stainless-mcp-metadata", languages: ["ts", "js"], shape: "record", verbKey: "^httpMethod$", pathKey: "^httpPath$", toolInFile: true, minRows: 1 },
  // A first-party MCP server's tool list: a tool name, an input schema, and the request the tool sends.
  {
    id: "mcp-tool-table",
    languages: ALL,
    shape: "record",
    verbKey: "^(method|httpMethod|http_method|verb)$",
    pathKey: "^(path|httpPath|http_path|endpoint|url|pathTemplate)$",
    nameKey: "^(name|toolName|tool_name|tool)$",
    requireKey: "^(inputSchema|input_schema|parameters|args|annotations)$",
    nameRequired: true,
  },
  // Notion's endpoint descriptors: { method: "get", pathParams: ["page_id"], queryParams: [...], bodyParams: [...],
  // path: (p) => `pages/${p.page_id}` }. The parameter lists make one descriptor a table row on its own, so a file
  // with one or two of them (oauth.ts, search.ts) counts.
  {
    id: "request-descriptor",
    languages: ALL,
    shape: "record",
    verbKey: "^(method|Method)$",
    pathKey: "^(path|Path)$",
    requireKey: "^(pathParams|queryParams|bodyParams|path_params|query_params|body_params)$",
    requireList: true,
    minRows: 1,
  },
  // A Python route list built with a constructor and keyword arguments: Route(method="GET", path="/v1/x", name="list_x").
  {
    id: "route-call",
    languages: ["python"],
    shape: "record",
    callee: "^(?:[A-Z]\\w*)?(?:Route|Endpoint|Operation)$",
    verbKey: "^(method|verb|http_method)$",
    pathKey: "^(path|url|endpoint|path_template|route)$",
    nameKey: "^(name|operation_id|operationId)$",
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
  // A list or dict of verb and path pairs: ROUTES = [("GET", "/v1/users"), ...], { list_users: ["GET", "/v1/users"] }.
  { id: "route-tuple", languages: ["python", "ts", "js", "ruby"], shape: "route-tuple" },
  // octokit endpoints.ts: actions: { addCustomLabels...: ["POST /orgs/{org}/actions/runners/{runner_id}/labels"] }.
  { id: "route-string", languages: ALL, shape: "route-string" },
];

const DEFAULT_MIN_ROWS = 5;
const OPERATION_ID_KEY = /^(operationId|operation_id|operationID|OperationID|ID)$/;
const QUERY_KEY = /^(queryParams|query_params|queryParameters)$/;
const BODY_KEY = /^(bodyParams|body_params|bodyParameters)$/;
const ROUTE_STRING = /^(GET|POST|PUT|PATCH|DELETE|HEAD)\s+(\S+)$/;
/** Cheap tests before a file is lexed: it names a verb key, or holds a "VERB /path" string or a ("VERB", "/path") pair. */
const RECORD_HINT = /\b(?:[Mm]ethod|HTTPMethod|HttpMethod|httpMethod|http_method|[Vv]erb)\b/;
const ROUTE_HINT = /["'`](?:GET|POST|PUT|PATCH|DELETE|HEAD) /;
const TUPLE_HINT = /["'](?:GET|POST|PUT|PATCH|DELETE|HEAD|get|post|put|patch|delete|head)["']\s*,\s*["']/;
const TUPLE_VERB = /^(GET|POST|PUT|PATCH|DELETE|HEAD)$/i;
/** A path in a pair: "/v1/x", "/x/{id}", "v1/x/{id}" (a slash somewhere), never a sentence or a URL. */
const TUPLE_PATH = /^\/?[\w{][\w{}.:~-]*(?:\/[\w{}.:~-]*)*$/;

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
  /** Offsets of the value: from after the separator to the comma or the closing bracket. */
  valueStart: number;
  valueEnd: number;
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
    entries.push({ key: name, keyAt: key.start, value: valueOf(s, valueStart, to), valueStart, valueEnd: to });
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
  callee?: RegExp;
  files?: RegExp;
}

function compile(rule: TableRule): CompiledRule {
  return {
    rule,
    ...(rule.verbKey ? { verb: new RegExp(rule.verbKey) } : {}),
    ...(rule.pathKey ? { path: new RegExp(rule.pathKey) } : {}),
    ...(rule.nameKey ? { name: new RegExp(rule.nameKey) } : {}),
    ...(rule.requireKey ? { require: new RegExp(rule.requireKey) } : {}),
    ...(rule.callee ? { callee: new RegExp(rule.callee) } : {}),
    ...(rule.files ? { files: globRegex(rule.files) } : {}),
  };
}

/** The constructor a call container belongs to: `Route(` gives "Route", `api.Route(` gives "Route"; a tuple gives undefined. */
function calleeOf(s: Structure, index: number): string | undefined {
  const token = prevToken(s, s.containers[index]!.open);
  return token?.kind === "ident" && !NOT_A_TYPE.has(token.text) ? lastSegment(token.text) : undefined;
}

/** True when the identifier's last word is a verb or Go's Method<Verb>, even where verbOfIdent will not take it (a bare GET). */
function namesVerb(text: string): boolean {
  const last = lastSegment(text.replace(/^:/, ""));
  return asVerb(last) !== undefined || /^Method(Get|Post|Put|Patch|Delete|Head)$/.test(last);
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
  /** The record that holds the row, for its place in a command tree. */
  container?: number;
  /**
   * What a user types to run the row, when the row names it: a command word (Use: "delete", Name: "create"),
   * a whole command (command: ["agent-analytics", "datasets", "create"]) or an MCP tool name.
   */
  command?: { words: string[]; kind: "word" | "whole" | "tool" };
}

/** The words of a command name: "list [flags]" is "list", "beta:deployments" stays one word. */
function commandWords(text: string): string[] {
  const first = text.trim().split(/\s+/)[0] ?? "";
  return COMMAND_WORD.test(first) ? [first] : [];
}

/** The row's text from its opening bracket, white space folded, cut to the snippet size with no "...". */
function snippetFrom(text: string, start: number): string {
  return text.slice(start, start + 400).replace(/\s+/g, " ").trim().slice(0, SNIPPET_MAX);
}

/** A brace record is a call site, not a table row, when it is an untyped object handed straight to a call. */
function isCallArgument(s: Structure, index: number): boolean {
  const container = s.containers[index]!;
  if (container.parent < 0 || s.containers[container.parent]!.char !== "(") return false;
  const typed = (s.language === "go" || s.language === "java" || s.language === "csharp") && /[\w$]/.test(s.lexed.code[container.open - 1] ?? "");
  return !typed;
}

/** An MCP tool declaration in a file: a record with a literal name and an input schema ({ name: 'create_x', inputSchema }). */
const TOOL_NAME_KEY = /^(name|Name)$/;
const TOOL_SCHEMA_KEY = /^(inputSchema|InputSchema|input_schema)$/;

/** The names of the MCP tools a file declares as records, in order. */
function toolNamesOf(s: Structure): string[] {
  const names: string[] = [];
  s.containers.forEach((container, index) => {
    if (container.char !== "{") return;
    const entries = entriesOf(s, index);
    const name = entries.find((entry) => TOOL_NAME_KEY.test(entry.key) && entry.value.kind === "string");
    if (name?.value.kind === "string" && entries.some((entry) => TOOL_SCHEMA_KEY.test(entry.key))) names.push(s.lexed.literals[name.value.literal]!.text);
  });
  return names;
}

/** A record a rule may read: a brace (a PHP array) not handed straight to a call, or a keyword call to the rule's constructor. */
function recordFor(s: Structure, index: number, compiled: CompiledRule): boolean {
  const container = s.containers[index]!;
  if (compiled.callee) {
    if (container.char !== "(") return false;
    const callee = calleeOf(s, index);
    return callee !== undefined && compiled.callee.test(callee);
  }
  return (container.char === "{" || (container.char === "[" && s.language === "php")) && !isCallArgument(s, index);
}

function recordRows(s: Structure, rules: readonly CompiledRule[], rel: string): Row[] {
  const rows: Row[] = [];
  const { literals, text } = s.lexed;
  let tools: string[] | undefined;
  s.containers.forEach((container, index) => {
    if (container.char !== "{" && container.char !== "(" && !(container.char === "[" && s.language === "php")) return;
    const applicable = rules.filter((compiled) => recordFor(s, index, compiled));
    if (!applicable.length) return;
    const entries = entriesOf(s, index);
    if (entries.length < 2) return;
    for (const compiled of applicable) {
      const verbEntry = compiled.verb ? entries.find((entry) => compiled.verb!.test(entry.key)) : undefined;
      const pathEntry = entries.find((entry) => compiled.path!.test(entry.key));
      if (!pathEntry || (!verbEntry && !compiled.rule.verbDefault)) continue;
      if (verbEntry && verbEntry.value.kind !== "string" && verbEntry.value.kind !== "ident") continue;
      // A verb held by a variable ({ method: args.method, url } log metadata in a fetcher) is the evaluator's to read,
      // not a table row: a table names its verb (a literal, http.MethodGet, :get, HttpMethod.GET).
      if (verbEntry?.value.kind === "ident" && !namesVerb(verbEntry.value.text)) continue;
      const required = compiled.require ? entries.find((entry) => compiled.require!.test(entry.key)) : undefined;
      if (compiled.require && !required) continue;
      if (compiled.rule.requireList && !(required?.value.kind === "array" && stringArray(s, required.value.container))) continue;
      const nameEntry = compiled.name ? entries.find((entry) => compiled.name!.test(entry.key) && entry.value.kind === "string") : undefined;
      if (compiled.rule.nameRequired && !nameEntry) continue;
      // A whole command written as a list of words: command: ["agent-analytics", "datasets", "create"].
      const wholeEntry = compiled.name && !nameEntry ? entries.find((entry) => compiled.name!.test(entry.key) && entry.value.kind === "array") : undefined;
      const whole = wholeEntry?.value.kind === "array" ? stringArray(s, wholeEntry.value.container)?.filter((word) => COMMAND_WORD.test(word)) : undefined;
      const idEntry = entries.find((entry) => OPERATION_ID_KEY.test(entry.key) && entry.value.kind === "string");
      const own = labelOf(s, index);
      // The name key names the row; a list element with no name of its own (CLI_OPERATIONS[i]) takes its operationId.
      const nameOf = nameEntry ?? (own ? undefined : idEntry);
      const name = nameOf?.value.kind === "string" ? literals[nameOf.value.literal]!.text : undefined;
      // A record held by a local variable (op := &runtime.ClientOperation{ID: ...}) is named by its name key alone.
      const chain = [...(container.parent >= 0 ? chainOf(s, container.parent) : []), ...(own && !(name && isLocalBinding(s, index)) ? [own] : [])];
      const impl = [...chain, ...(name ? [name] : [])].join(".") || `${fileStem(rel)}:${lineAt(s, container.open)}`;
      const row: Row = { rule: compiled.rule, line: lineAt(s, pathEntry.keyAt), impl, snippet: snippetFrom(text, container.open), container: index };
      if (whole?.length) row.command = { words: whole, kind: "whole" };
      else if (nameEntry?.value.kind === "string") {
        const words = compiled.rule.id === "mcp-tool-table" ? [literals[nameEntry.value.literal]!.text.trim()].filter(Boolean) : commandWords(literals[nameEntry.value.literal]!.text);
        if (words.length) row.command = { words, kind: compiled.rule.id === "mcp-tool-table" ? "tool" : "word" };
      } else if (compiled.rule.toolInFile) {
        tools ??= toolNamesOf(s);
        // Only a file that declares exactly one tool names its row; the code-mode list of SDK methods names none.
        if (tools.length === 1) {
          row.command = { words: [tools[0]!], kind: "tool" };
          row.impl = tools[0]!;
        }
      }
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
    rows.push({ rule, line: literal.line, impl, verb: { verb: match[1] as HttpVerb, provenance: "literal" }, path: { text: match[2]!, line: literal.line }, snippet: literal.text.slice(0, SNIPPET_MAX) });
  });
  return rows;
}

/** The literal of each top-level element of a container, or undefined for an element that is not one literal. */
function elementLiterals(s: Structure, index: number): Array<number | undefined> {
  const { code } = s.lexed;
  const container = s.containers[index]!;
  const out: Array<number | undefined> = [];
  let from = container.open + 1;
  const take = (to: number): void => {
    const token = nextToken(s, from);
    if (!token || token.start >= to) return;
    out.push(token.kind === "literal" && /^\s*$/.test(code.slice(token.end, to)) ? s.literalAt.get(token.start) : undefined);
  };
  for (let at = container.open + 1; at < container.close; at += 1) {
    const child = s.openAt.get(at);
    if (child !== undefined) {
      at = s.containers[child]!.close;
      continue;
    }
    if (code[at] === ",") {
      take(at);
      from = at + 1;
    }
  }
  take(container.close);
  return out;
}

/**
 * Verb and path pairs held as data: a Python tuple or a JS or Ruby array of two or three literals, the first a
 * verb, the second a path, as an element of a list or a value of a dict. A call's arguments are never a pair
 * (client.stream("POST", "/chat/completions") is a request, read by the evaluator).
 */
function routeTupleRows(s: Structure, rule: TableRule, rel: string): Row[] {
  const rows: Row[] = [];
  const { literals } = s.lexed;
  s.containers.forEach((container, index) => {
    if (container.char !== "(" && container.char !== "[") return;
    if (container.char === "(" && s.language !== "python") return;
    const before = prevToken(s, container.open);
    // A call or an index: f(...), x[...], d["k"]. A tuple or list follows punctuation or opens a statement.
    if (before && (before.kind === "ident" ? !NOT_A_TYPE.has(before.text) : before.kind === "literal" || before.text === ")" || before.text === "]")) return;
    if (container.parent < 0) return;
    const parent = s.containers[container.parent]!;
    if (parent.char === "(" && calleeOf(s, container.parent) !== undefined) return;
    const items = elementLiterals(s, index);
    if (items.length < 2 || items.length > 3 || items[0] === undefined || items[1] === undefined) return;
    const verbText = literals[items[0]]!.text;
    const pathLiteral = literals[items[1]]!;
    if (!TUPLE_VERB.test(verbText) || !TUPLE_PATH.test(pathLiteral.text) || !pathLiteral.text.includes("/")) return;
    const named = items[2] !== undefined ? literals[items[2]]!.text : undefined;
    const name = named && /^[A-Za-z_][\w.-]*$/.test(named) ? named : undefined;
    // A pair is named by its key ("list_members": ("GET", ...)); labelOf names braces and lists only.
    const key = before?.kind === "punct" && (before.text === ":" || before.text === "=>") ? prevToken(s, before.start) : undefined;
    const label = container.char === "[" ? labelOf(s, index) : key?.kind === "literal" || key?.kind === "ident" ? lastSegment(key.text) : undefined;
    const chain = [...chainOf(s, container.parent), ...(label ? [label] : [])];
    const impl = [...chain, ...(name ? [name] : [])].join(".") || `${fileStem(rel)}:${pathLiteral.line}`;
    rows.push({ rule, line: pathLiteral.line, impl, verb: { verb: verbText.toUpperCase() as HttpVerb, provenance: "literal" }, path: { text: pathLiteral.text, line: pathLiteral.line }, snippet: snippetFrom(s.lexed.text, container.open), container: index });
  });
  return rows;
}

const lineIndexes = new WeakMap<Structure, LineIndex>();

function lineAt(s: Structure, offset: number): number {
  let index = lineIndexes.get(s);
  if (!index) {
    index = new LineIndex(s.lexed.text);
    lineIndexes.set(s, index);
  }
  return index.lineAt(offset);
}

function factOrUnread(row: Row, file: Pick<SourceFile, "rel" | "language">): { fact?: RequestFact; unread?: UnreadSite } {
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

// ---------------------------------------------------------------------------
// Command trees: the words a user types to run a CLI command or an MCP tool, read from the code that builds
// the tree. Three idioms, all lexical: a constructor bound to a variable, named by its first command-word
// literal and hung under its first argument (gen_X := NewResourceCmd(rootCmd, ..., "access-tokens", ...));
// an attach call that hangs a variable or a record under its first argument (NewOperationCmd(gen_X, ...,
// OperationData{...}), resource.NewOperationCmd(rAccountsCmd.Cmd, &V1AccountsCreate, cfg), root.AddCommand(x));
// and command records that list their children (cli.Command{Name: "accounts", Commands: []*cli.Command{&accountsList}}).
// MCP tools are records with a literal name and an input schema (mcp.Tool{Name: "create_issue", InputSchema: ...}).

/** A word of a command: "list", "beta:deployments", "account-usage-beta", "v2". */
const COMMAND_WORD = /^[A-Za-z0-9][\w:.-]*$/;
/** Calls that build or attach commands end in Cmd or Command (NewResourceCmd, NewOperationCmd, AddCommand). */
const COMMAND_CALL = /(?:Cmd|Command)$/;
const COMMAND_HINT = /(?:Cmd|Command)\s*[({]|\b(?:Commands|Subcommands|subcommands)\s*:|(?:inputSchema|InputSchema|input_schema)\b|[Tt]ool\s*\(\s*["'`]/;
/** A call that registers an MCP tool by name: server.tool("x", ...), server.registerTool("x", ...), CreateXeroTool("x", ...). */
const TOOL_CALL = /(?:^tool|Tool)$/;
const TOOL_WORD = /^[A-Za-z][\w.:-]*$/;
const COMMAND_NAME_KEY = /^(Name|Use|name|command)$/;
const CHILDREN_KEY = /^(Commands|Subcommands|subcommands|commands)$/;
const ACTION_KEY = /^(Action|Run|RunE|Handler|handler|action)$/;

/** One command or tool as the tree names it. */
export interface CliCommand {
  /** Words from the outermost named command down: ["accounts", "list"]; a tool has one word, its name. */
  path: string[];
  kind: "command" | "tool";
  file: string;
  /** Lines of the code that declares it: the record, or the call that registers a tool with its handler. */
  line: number;
  endLine: number;
  /** The function the command runs, when the declaration names it (Action: handleAccountsList). */
  handler?: string;
}

interface Ref {
  name: string;
  file: string;
  scope: number;
}
type Link = { ref: Ref } | { node: string };

interface CommandNode {
  id: string;
  /** Own words; empty for a namespace root (NewNamespaceCmd(rootCmd, "")). */
  words: string[];
  kind: "command" | "tool";
  file: string;
  line: number;
  endLine: number;
  handler?: string;
}

interface CommandScan {
  nodes: Map<string, CommandNode>;
  /** `${file}|${scope}|${name}` to node id; scope -1 is the file's top level. */
  vars: Map<string, string>;
  /** Top-level names of every file to node ids, for a variable declared in another file of the package. */
  globals: Map<string, string[]>;
  links: Array<{ child: Link; parent: Link }>;
  /** Go function parameters by `${file}|${body scope}|${name}`: the function and the position, to follow a call's argument. */
  params: Map<string, { fn: string; at: number }>;
  /** Go calls of plain functions in the package: the reference written at each argument position. */
  calls: Map<string, Array<Array<Ref | undefined>>>;
}

const topLevel = new WeakMap<Structure, number[]>();

/** The outermost container around an offset, -1 at the top level: the scope of a variable declared there. */
function scopeAt(s: Structure, offset: number): number {
  let tops = topLevel.get(s);
  if (!tops) {
    const list: number[] = [];
    s.containers.forEach((container, index) => {
      if (container.parent === -1) list.push(index);
    });
    topLevel.set(s, (tops = list));
  }
  // Top-level containers do not overlap and are in source order: the last one opening before the offset.
  let low = 0;
  let high = tops.length - 1;
  let best = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (s.containers[tops[mid]!]!.open < offset) {
      best = tops[mid]!;
      low = mid + 1;
    } else high = mid - 1;
  }
  return best !== -1 && offset <= s.containers[best]!.close ? best : -1;
}

function nodeId(rel: string, index: number): string {
  return `${rel}#${index}`;
}

/** The reference an argument range holds: x, &x, *x, x.Cmd (its receiver), never a literal or a call. */
function refAt(s: Structure, rel: string, from: number, to: number): Ref | undefined {
  let token = nextToken(s, from);
  while (token?.kind === "punct" && (token.text === "&" || token.text === "*")) token = nextToken(s, token.end);
  if (token?.kind !== "ident" || token.start >= to || !/^\s*$/.test(s.lexed.code.slice(token.end, to))) return undefined;
  const name = token.text.split(".")[0]!;
  if (!name || name === "_" || NOT_A_TYPE.has(name)) return undefined;
  return { name, file: rel, scope: scopeAt(s, token.start) };
}

/** Top-level argument ranges of a call container. */
function argumentsOf(s: Structure, index: number): Array<[number, number]> {
  const { code } = s.lexed;
  const container = s.containers[index]!;
  const out: Array<[number, number]> = [];
  let from = container.open + 1;
  for (let at = container.open + 1; at < container.close; at += 1) {
    const child = s.openAt.get(at);
    if (child !== undefined) {
      at = s.containers[child]!.close;
      continue;
    }
    if (code[at] === ",") {
      out.push([from, at]);
      from = at + 1;
    }
  }
  if (/\S/.test(code.slice(from, container.close))) out.push([from, container.close]);
  return out;
}

/** The variable a call or a record is assigned to (x := F(...), var x = T{...}, const x = {...}), if any. */
function boundVariable(s: Structure, start: number): { name: string; at: number } | undefined {
  const op = prevToken(s, start);
  if (op?.kind !== "punct" || (op.text !== ":=" && op.text !== "=")) return undefined;
  const target = prevToken(s, op.start);
  if (target?.kind !== "ident") return undefined;
  const name = lastSegment(target.text);
  return name === "_" ? undefined : { name, at: target.start };
}

function declare(scan: CommandScan, s: Structure, rel: string, variable: { name: string; at: number } | undefined, id: string): void {
  if (!variable) return;
  const scope = scopeAt(s, variable.at);
  scan.vars.set(`${rel}|${scope}|${variable.name}`, id);
  if (scope === -1) scan.globals.set(variable.name, [...(scan.globals.get(variable.name) ?? []), id]);
}

/** The records of a container that is a children list: its brace elements and its variable references. */
function childrenOf(s: Structure, rel: string, list: number, parent: string, scan: CommandScan): void {
  for (const [from, to] of argumentsOf(s, list)) {
    const ref = refAt(s, rel, from, to);
    if (ref) {
      scan.links.push({ child: { ref }, parent: { node: parent } });
      continue;
    }
    for (let at = from; at < to; at += 1) {
      const child = s.openAt.get(at);
      if (child === undefined) continue;
      if (s.containers[child]!.char === "{") scan.links.push({ child: { node: nodeId(rel, child) }, parent: { node: parent } });
      break;
    }
  }
}

/** The container a value range holds as a whole list ([]*cli.Command{...}, [a, b]): the widest bracket in it. */
function listIn(s: Structure, from: number, to: number): number | undefined {
  let best: number | undefined;
  for (let at = from; at < to; at += 1) {
    const child = s.openAt.get(at);
    if (child === undefined) continue;
    const container = s.containers[child]!;
    if ((container.char === "{" || container.char === "[") && container.close > container.open + 1 && (best === undefined || container.close - container.open > s.containers[best]!.close - s.containers[best]!.open)) best = child;
    at = container.close;
  }
  return best;
}

/** The command nodes and links one file declares. Table rows that name a command are passed in as nodes. */
function scanCommands(s: Structure, rel: string, rows: readonly Row[], scan: CommandScan): void {
  for (const row of rows) {
    if (row.container === undefined || !row.command) continue;
    const container = s.containers[row.container]!;
    const id = nodeId(rel, row.container);
    scan.nodes.set(id, { id, words: row.command.words, kind: row.command.kind === "tool" ? "tool" : "command", file: rel, line: lineAt(s, container.open), endLine: lineAt(s, container.close) });
    declare(scan, s, rel, boundVariable(s, beforeTypeStart(s, row.container)), id);
  }
  const { literals } = s.lexed;
  s.containers.forEach((container, index) => {
    if (container.char === "(") {
      const callee = prevToken(s, container.open);
      if (callee?.kind !== "ident") return;
      const last = lastSegment(callee.text);
      if (s.language === "go" && !callee.text.includes(".")) noteGoFunction(s, rel, index, callee, scan);
      if (TOOL_CALL.test(last)) {
        // A tool registered by a call runs what the call holds: its handler is an argument, inline or by name.
        const args = argumentsOf(s, index);
        const first = args[0] ? nextToken(s, args[0][0]) : undefined;
        const literal = first?.kind === "literal" ? s.literalAt.get(first.start) : undefined;
        const name = literal !== undefined ? literals[literal]!.text : undefined;
        if (!name || !TOOL_WORD.test(name)) return;
        const id = nodeId(rel, index);
        const handler = args.length > 1 ? refAt(s, rel, args[args.length - 1]![0], args[args.length - 1]![1])?.name : undefined;
        scan.nodes.set(id, { id, words: [name], kind: "tool", file: rel, line: lineAt(s, container.open), endLine: lineAt(s, container.close), ...(handler ? { handler } : {}) });
        return;
      }
      if (!COMMAND_CALL.test(last)) return;
      const args = argumentsOf(s, index);
      if (last === "AddCommand") {
        const receiver = callee.text.slice(0, -"AddCommand".length).replace(/\.$/, "");
        if (!receiver) return;
        const parent: Ref = { name: receiver.split(".")[0]!, file: rel, scope: scopeAt(s, callee.start) };
        for (const [from, to] of args) {
          const ref = refAt(s, rel, from, to);
          if (ref) scan.links.push({ child: { ref }, parent: { ref: parent } });
        }
        return;
      }
      if (!args.length) return;
      const parent = refAt(s, rel, args[0]![0], args[0]![1]);
      // A constructor bound to a variable and named by a literal: the variable is a command under the first argument.
      const word = args
        .slice(1)
        .map(([from, to]) => {
          const token = nextToken(s, from);
          return token?.kind === "literal" && /^\s*$/.test(s.lexed.code.slice(token.end, to)) ? literals[s.literalAt.get(token.start)!]!.text : undefined;
        })
        .find((text) => text !== undefined && (text === "" || COMMAND_WORD.test(text)));
      const variable = boundVariable(s, callee.start);
      if (word !== undefined && variable) {
        const id = nodeId(rel, index);
        scan.nodes.set(id, { id, words: word ? [word] : [], kind: "command", file: rel, line: lineAt(s, container.open), endLine: lineAt(s, container.close) });
        declare(scan, s, rel, variable, id);
        if (parent) scan.links.push({ child: { node: id }, parent: { ref: parent } });
        return;
      }
      // An attach call: every other argument that is a variable or a record hangs under the first.
      if (!parent) return;
      for (const [from, to] of args.slice(1)) {
        const ref = refAt(s, rel, from, to);
        if (ref) {
          scan.links.push({ child: { ref }, parent: { ref: parent } });
          continue;
        }
        const record = listIn(s, from, to);
        if (record !== undefined && s.containers[record]!.char === "{") scan.links.push({ child: { node: nodeId(rel, record) }, parent: { ref: parent } });
      }
      return;
    }
    if (container.char !== "{") return;
    const id = nodeId(rel, index);
    const existing = scan.nodes.get(id);
    const entries = entriesOf(s, index);
    const nameEntry = entries.find((entry) => COMMAND_NAME_KEY.test(entry.key) && entry.value.kind === "string");
    const children = entries.find((entry) => CHILDREN_KEY.test(entry.key));
    const action = entries.find((entry) => ACTION_KEY.test(entry.key));
    const tool = entries.some((entry) => TOOL_SCHEMA_KEY.test(entry.key));
    if (!existing) {
      if (!nameEntry || nameEntry.value.kind !== "string" || !(children || action || tool)) return;
      const text = literals[nameEntry.value.literal]!.text;
      const words = tool ? [text.trim()].filter(Boolean) : commandWords(text);
      if (!words.length) return;
      // A tool record handed to a registering call (NewTool(..., mcp.Tool{...}, handler)) runs what that call holds.
      const call = container.parent >= 0 && s.containers[container.parent]!.char === "(" && tool ? s.containers[container.parent]! : container;
      const node: CommandNode = { id, words, kind: tool ? "tool" : "command", file: rel, line: lineAt(s, call.open), endLine: lineAt(s, call.close) };
      if (action?.value.kind === "ident") node.handler = lastSegment(action.value.text);
      scan.nodes.set(id, node);
      declare(scan, s, rel, boundVariable(s, beforeTypeStart(s, index)) ?? wrapperBinding(s, index), id);
    }
    if (children) {
      const list = listIn(s, children.valueStart, children.valueEnd);
      if (list !== undefined) childrenOf(s, rel, list, id, scan);
    }
  });
}

/** A record wrapped by a call bound to a variable: var betaAgentsCreate = requestflag.WithInnerFlags(cli.Command{...}). */
function wrapperBinding(s: Structure, index: number): { name: string; at: number } | undefined {
  const parent = s.containers[index]!.parent;
  if (parent < 0 || s.containers[parent]!.char !== "(") return undefined;
  const first = argumentsOf(s, parent)[0];
  if (!first || beforeTypeStart(s, index) < first[0] || /\S/.test(s.lexed.code.slice(first[0], beforeTypeStart(s, index)))) return undefined;
  const callee = prevToken(s, s.containers[parent]!.open);
  return callee?.kind === "ident" ? boundVariable(s, callee.start) : undefined;
}

/** Where the composite type in front of a record starts (var x = pkg.Type{ ... starts at pkg.Type), for its binding. */
function beforeTypeStart(s: Structure, index: number): number {
  const open = s.containers[index]!.open;
  const token = prevToken(s, open);
  if (token?.kind !== "ident" || NOT_A_TYPE.has(token.text)) return open;
  let start = token.start;
  for (let previous = prevToken(s, start), guard = 0; previous && guard < 6; previous = prevToken(s, start), guard += 1) {
    if (previous.kind === "punct" && (previous.text === "*" || previous.text === "&")) start = previous.start;
    else if (previous.kind === "punct" && previous.text === "]") {
      const bracket = s.lexed.code.lastIndexOf("[", previous.start);
      if (bracket === -1) break;
      start = bracket;
    } else break;
  }
  return start;
}

/**
 * Go: a function declaration records its parameter names in its body's scope; a call of a plain function records
 * the references it passes (addV2ResourcesCmds(v2root, cfg) hangs the body's rootCmd under v2root).
 */
function noteGoFunction(s: Structure, rel: string, index: number, callee: Token, scan: CommandScan): void {
  const before = prevToken(s, callee.start);
  const args = argumentsOf(s, index);
  if (before?.kind === "ident" && before.text === "func") {
    let body = index + 1;
    while (body < s.containers.length && !(s.containers[body]!.char === "{" && s.containers[body]!.open > s.containers[index]!.close)) body += 1;
    if (body >= s.containers.length || s.containers[body]!.parent !== -1) return;
    args.forEach(([from], at) => {
      const name = nextToken(s, from);
      if (name?.kind === "ident") scan.params.set(`${rel}|${body}|${name.text}`, { fn: callee.text, at });
    });
    return;
  }
  const list = scan.calls.get(callee.text) ?? [];
  list.push(args.map(([from, to]) => refAt(s, rel, from, to)));
  scan.calls.set(callee.text, list);
}

function resolveRef(scan: CommandScan, ref: Ref, depth = 0): string | undefined {
  const local = scan.vars.get(`${ref.file}|${ref.scope}|${ref.name}`) ?? scan.vars.get(`${ref.file}|-1|${ref.name}`);
  if (local) return local;
  const global = scan.globals.get(ref.name);
  if (global?.length === 1) return global[0];
  // A parameter: the one reference every call of the function passes at its position.
  const param = depth < 4 ? scan.params.get(`${ref.file}|${ref.scope}|${ref.name}`) : undefined;
  if (!param) return undefined;
  const passed = new Set((scan.calls.get(param.fn) ?? []).map((args) => args[param.at]).filter((arg): arg is Ref => arg !== undefined).map((arg) => resolveRef(scan, arg, depth + 1) ?? ""));
  return passed.size === 1 ? [...passed][0] || undefined : undefined;
}

const MAX_PATHS = 4;
const MAX_DEPTH = 8;

/** Every path of every node, root first. A node whose parent does not resolve starts a path of its own. */
function commandPaths(scan: CommandScan): Map<string, string[][]> {
  const parents = new Map<string, string[]>();
  for (const link of scan.links) {
    const child = "node" in link.child ? link.child.node : resolveRef(scan, link.child.ref);
    const parent = "node" in link.parent ? link.parent.node : resolveRef(scan, link.parent.ref);
    if (!child || !parent || child === parent || !scan.nodes.has(child) || !scan.nodes.has(parent)) continue;
    const list = parents.get(child) ?? [];
    if (!list.includes(parent)) list.push(parent);
    parents.set(child, list);
  }
  const memo = new Map<string, string[][]>();
  const walk = (id: string, seen: ReadonlySet<string>): string[][] => {
    const cached = memo.get(id);
    if (cached) return cached;
    const node = scan.nodes.get(id)!;
    const up = (parents.get(id) ?? []).filter((parent) => !seen.has(parent));
    const next = new Set(seen).add(id);
    const above = up.length && seen.size < MAX_DEPTH ? up.flatMap((parent) => walk(parent, next)) : [[]];
    const out = above.slice(0, MAX_PATHS).map((path) => [...path, ...node.words]);
    if (seen.size === 0) memo.set(id, out);
    return out;
  };
  const out = new Map<string, string[][]>();
  for (const id of scan.nodes.keys()) out.set(id, walk(id, new Set()));
  return out;
}

function emptyScan(): CommandScan {
  return { nodes: new Map(), vars: new Map(), globals: new Map(), links: [], params: new Map(), calls: new Map() };
}

/**
 * The commands and tools a CLI or MCP source declares, with their full paths. A command whose path holds a
 * single word is listed only when it is a tool: a command's own word under a parent that does not resolve
 * ("create") is never a command of its own, so it cannot stand for every create command.
 */
export function commandIndex(files: readonly SourceFile[]): CliCommand[] {
  const scan = emptyScan();
  for (const file of files) {
    let text: string;
    try {
      text = sourceText(file);
    } catch {
      continue;
    }
    if (!COMMAND_HINT.test(text)) continue;
    scanCommands(structureOf(lexedText(file, text), file.language), file.rel, [], scan);
  }
  const paths = commandPaths(scan);
  const out: CliCommand[] = [];
  for (const node of scan.nodes.values()) {
    for (const path of paths.get(node.id) ?? []) {
      if (!path.length || (path.length < 2 && node.kind !== "tool")) continue;
      out.push({ path, kind: node.kind, file: node.file, line: node.line, endLine: node.endLine, ...(node.handler ? { handler: node.handler } : {}) });
    }
  }
  return out;
}

/** The rows of one file, rule by rule, before the minRows count, and the file's structure when it was lexed. */
function rowsOfFile(file: SourceFile, rules: readonly CompiledRule[]): { rows: Row[]; structure?: Structure } {
  const applicable = rules.filter((compiled) => compiled.rule.languages.includes(file.language) && (!compiled.files || compiled.files.test(file.rel)));
  if (!applicable.length) return { rows: [] };
  let text: string;
  try {
    text = sourceText(file);
  } catch {
    return { rows: [] };
  }
  const records = applicable.filter((compiled) => compiled.rule.shape === "record" && compiled.path);
  const strings = applicable.filter((compiled) => compiled.rule.shape === "route-string");
  const tuples = applicable.filter((compiled) => compiled.rule.shape === "route-tuple");
  const wantRecords = records.length > 0 && RECORD_HINT.test(text);
  const wantStrings = strings.length > 0 && ROUTE_HINT.test(text);
  const wantTuples = tuples.length > 0 && TUPLE_HINT.test(text);
  if (!wantRecords && !wantStrings && !wantTuples) return { rows: [] };
  const s = structureOf(lexedText(file, text), file.language);
  const rows = wantRecords ? recordRows(s, records, file.rel) : [];
  for (const compiled of wantStrings ? strings : []) for (const row of routeStringRows(s, compiled.rule, file.rel)) rows.push(row);
  for (const compiled of wantTuples ? tuples : []) for (const row of routeTupleRows(s, compiled.rule, file.rel)) rows.push(row);
  return { rows, structure: s };
}

/**
 * True when the file declares at least one verb and path record of the record-method-path rule, below the
 * table's minRows too (shopify-api-php `$PATHS = [["http_method" => "get", "operation" => "checkouts",
 * "path" => "checkouts.json"]]`). Not a fact: the reader's dual merge asks it whether a call's literal argument
 * may be a key into such a record rather than a path.
 */
export function declaresRouteRecords(file: SourceFile): boolean {
  const rule = TABLE_RULES.find((candidate) => candidate.id === "record-method-path");
  if (!rule) return false;
  return rowsOfFile(file, [compile(rule)]).rows.length > 0;
}

/**
 * Route tables and descriptor objects in the files as request facts. Both fields have provenance
 * literal (constant for a verb written as http.MethodPost), operationId comes from an operationId or ID
 * key, impl is the row's name (its keys and variable, then the name key), and one ViaStep carries the
 * rule id. A row whose verb or path cannot be read is an unread site. `rules` defaults to TABLE_RULES.
 *
 * A row that names a command or a tool also gives a MethodNode whose callPath is what a user types:
 * the tool name, the whole command a row writes out, or the row's word under the command tree that hangs
 * it (ldcli "access-tokens delete", stripe-cli "billing meters create"). A row whose parents do not
 * resolve gives no MethodNode, so a bare "create" never stands for every create command.
 */
export function readTables(files: readonly SourceFile[], rules: readonly TableRule[] = TABLE_RULES): ProducerOutput {
  const compiled = rules.map(compile);
  const requests: RequestFact[] = [];
  const unread: UnreadSite[] = [];
  const named: Array<{ row: Row; file: SourceFile; id?: string; unreadSite: boolean }> = [];
  const lexed = new Map<string, Structure>();
  const kept = new Map<string, Row[]>();
  for (const file of files) {
    const { rows, structure } = rowsOfFile(file, compiled);
    if (!rows.length) continue;
    const counts = new Map<TableRule, number>();
    for (const row of rows) counts.set(row.rule, (counts.get(row.rule) ?? 0) + 1);
    const counted: Row[] = [];
    for (const row of rows) {
      if ((counts.get(row.rule) ?? 0) < (row.rule.minRows ?? DEFAULT_MIN_ROWS)) continue;
      // A file of many metadata rows is a list of SDK methods, not one tool's file: its tool name names none of them.
      if (row.rule.toolInFile && (counts.get(row.rule) ?? 0) > 1) delete row.command;
      counted.push(row);
      const out = factOrUnread(row, file);
      if (out.fact) requests.push(out.fact);
      if (out.unread) unread.push(out.unread);
      if (row.command) named.push({ row, file, ...(out.fact ? { id: out.fact.id } : {}), unreadSite: out.unread !== undefined });
    }
    if (structure && counted.some((row) => row.command)) {
      lexed.set(file.rel, structure);
      kept.set(file.rel, counted);
    }
  }
  const methods = named.length ? commandMethods(files, named, lexed, kept) : [];
  return { producer: "table", requests, unread, ...(methods.length ? { methods } : {}) };
}

/** The MethodNodes of the named rows: one per distinct path, holding the ids of the rows' facts. */
function commandMethods(files: readonly SourceFile[], named: ReadonlyArray<{ row: Row; file: SourceFile; id?: string; unreadSite: boolean }>, lexed: ReadonlyMap<string, Structure>, kept: ReadonlyMap<string, Row[]>): MethodNode[] {
  // Rows that name only a word need the tree around them, which may live in files with no table (resources_gen.go).
  const needTree = named.some((entry) => entry.row.command!.kind === "word");
  const paths = new Map<string, string[][]>();
  if (needTree) {
    const scan = emptyScan();
    for (const file of files) {
      let s = lexed.get(file.rel);
      if (!s) {
        let text: string;
        try {
          text = sourceText(file);
        } catch {
          continue;
        }
        if (!COMMAND_HINT.test(text)) continue;
        s = structureOf(lexedText(file, text), file.language);
      }
      scanCommands(s, file.rel, kept.get(file.rel) ?? [], scan);
    }
    for (const [id, list] of commandPaths(scan)) paths.set(id, list);
  }
  const methods = commandMethodTable();
  for (const { row, file, id, unreadSite } of named) {
    const command = row.command!;
    const candidates = command.kind === "word" ? (paths.get(nodeId(file.rel, row.container!)) ?? []).filter((path) => path.length >= 2) : [command.words];
    for (const path of candidates) methods.add(path, row.impl, { ...(id ? { request: id } : {}), unread: unreadSite });
  }
  return methods.nodes();
}

/**
 * One MethodNode per command path (its words joined by spaces, as a user types them), collecting the
 * request ids and unread sites given for it. The first impl given for a path names it. Shared by the
 * table rows and the delegated calls (delegate.ts).
 */
export function commandMethodTable(): {
  add(path: readonly string[], impl: string, entry: { request?: string; unread?: boolean }): void;
  nodes(): MethodNode[];
} {
  const byPath = new Map<string, MethodNode>();
  return {
    add(path, impl, entry) {
      const callPath = path.join(" ");
      let method = byPath.get(callPath);
      if (!method) byPath.set(callPath, (method = { callPath, impl, params: [], requests: [], unread: 0 }));
      if (entry.request !== undefined && !method.requests.includes(entry.request)) method.requests.push(entry.request);
      if (entry.unread) method.unread += 1;
    },
    nodes: () => [...byPath.values()],
  };
}

// ---------------------------------------------------------------------------
// annotation-route (design 3.2, landing B): a client declared as an interface whose methods carry the request in
// annotations, read from FnIR.annotations the Java and C# frontends lower. Retrofit @GET("users/{id}") and
// @HTTP(method = "DELETE", path = "x"); Feign @RequestLine("GET /users/{id}"); JudoNetworking (GetResponse's
// Android kit) @Rest("contacts/{0}") with @HttpMethod("DELETE"); Refit [Get("/users/{id}")]. Only a method with no
// body counts, in a file that imports the framework: a body is code that runs, and a server's routing annotation
// (Spring @GetMapping, JAX-RS @GET on a resource class, ASP.NET [HttpGet] or [Route] on a controller) names a
// route the source answers, never one it sends. Those frameworks have no row here.

export const ANNOTATION_ROUTE: TableRule = { id: "annotation-route", languages: ["java", "csharp"], shape: "annotation" };

interface AnnotationFramework {
  id: string;
  language: LanguageId;
  /** RegExp over ImportIR.from of the method's file: the framework is imported there. */
  imports: RegExp;
  /** Annotations whose first argument is the path and whose name is the verb, written in this case: GET (upper), Get (pascal). */
  verbs?: "upper" | "pascal";
  /** An annotation with the verb and the path as named arguments (Retrofit @HTTP). */
  named?: { name: string; method: string; path: string };
  /** An annotation holding "VERB /path" in one string (Feign @RequestLine). */
  line?: string;
  /** A path annotation whose verb is another annotation, or POST when a parameter carries the body, else GET. */
  split?: { path: string; verb: string; body: readonly string[]; fallback: HttpVerb };
}

/** The verb an annotation's name is, in the framework's case: Retrofit GET, Refit Get. */
function verbNamed(name: string, style: AnnotationFramework["verbs"]): HttpVerb | undefined {
  const verb = style ? asVerb(name) : undefined;
  if (!verb) return undefined;
  const written = style === "upper" ? verb : verb[0] + verb.slice(1).toLowerCase();
  return name === written ? verb : undefined;
}

const ANNOTATION_FRAMEWORKS: readonly AnnotationFramework[] = [
  // square/retrofit retrofit/src/main/java/retrofit2/http/{GET,POST,HTTP}.java; Retrofit 1 used package retrofit.http.
  { id: "retrofit", language: "java", imports: /^retrofit2?(?:[./]http)?(?:[./]|$)/, verbs: "upper", named: { name: "HTTP", method: "method", path: "path" } },
  // OpenFeign feign-core feign/RequestLine.java: "GET /repos/{owner}/{repo}".
  { id: "feign", language: "java", imports: /^feign(?:[./]|$)/, line: "RequestLine" },
  // kubatatami/JudoNetworking RawRestController.Rest and HttpTransportLayer.HttpMethod (GetResponse Android-Developer-Kit).
  { id: "judonetworking", language: "java", imports: /^com[./]github[./]kubatatami[./]judonetworking(?:[./]|$)/, split: { path: "Rest", verb: "HttpMethod", body: ["Post", "JsonPost"], fallback: "GET" } },
  // reactiveui/refit Refit/Attributes.cs: GetAttribute, PostAttribute, ... (the map strips the Attribute suffix).
  { id: "refit", language: "csharp", imports: /^Refit(?:[./]|$)/, verbs: "pascal" },
];

const LINE_ROUTE = /^\s*([A-Za-z]+)\s+(\S+)/;

function literalOf(expr: Expr | undefined): string | undefined {
  return expr?.k === "lit" ? expr.v : undefined;
}

/** The row of one body-less method under one framework, or undefined when its annotations name no request. */
function annotationRow(fn: FnIR, framework: AnnotationFramework): Row | undefined {
  const impl = fn.owner ? `${fn.owner}.${fn.name}` : fn.name;
  const base = { rule: ANNOTATION_ROUTE, impl, snippet: `${framework.id} ${impl}`.slice(0, SNIPPET_MAX) };
  for (const annotation of fn.annotations) {
    const first = annotation.args.find((arg) => arg.name === undefined || arg.name === "value");
    const verb = verbNamed(annotation.name, framework.verbs);
    if (verb) {
      const path = literalOf(first?.value);
      return { ...base, line: annotation.at.line, verb: { verb, provenance: "literal" }, ...(path !== undefined ? { path: { text: path, line: annotation.at.line } } : {}) };
    }
    if (framework.named && annotation.name === framework.named.name) {
      const method = literalOf(annotation.args.find((arg) => arg.name === framework.named!.method)?.value);
      const path = literalOf(annotation.args.find((arg) => arg.name === framework.named!.path)?.value);
      const named = method !== undefined ? asVerb(method.toUpperCase()) : undefined;
      return { ...base, line: annotation.at.line, ...(named ? { verb: { verb: named, provenance: "literal" as const } } : {}), ...(path !== undefined ? { path: { text: path, line: annotation.at.line } } : {}) };
    }
    if (framework.line && annotation.name === framework.line) {
      const text = literalOf(first?.value);
      const parts = text !== undefined ? LINE_ROUTE.exec(text) : null;
      const named = parts ? asVerb(parts[1]!.toUpperCase()) : undefined;
      return { ...base, line: annotation.at.line, ...(named ? { verb: { verb: named, provenance: "literal" as const } } : {}), ...(parts ? { path: { text: parts[2]!, line: annotation.at.line } } : {}) };
    }
  }
  const split = framework.split;
  const pathAnnotation = split ? fn.annotations.find((annotation) => annotation.name === split.path) : undefined;
  if (!split || !pathAnnotation) return undefined;
  const path = literalOf(pathAnnotation.args[0]?.value);
  const verbAnnotation = fn.annotations.find((annotation) => annotation.name === split.verb);
  const written = literalOf(verbAnnotation?.args[0]?.value);
  const verb: Row["verb"] = verbAnnotation
    ? written !== undefined && asVerb(written.toUpperCase())
      ? { verb: asVerb(written.toUpperCase())!, provenance: "literal" }
      : undefined
    : fn.annotations.some((annotation) => split.body.includes(annotation.name))
      ? { verb: "POST", provenance: "constant" }
      : { verb: split.fallback, provenance: "constant" };
  return { ...base, line: pathAnnotation.at.line, ...(verb ? { verb } : {}), ...(path !== undefined ? { path: { text: path, line: pathAnnotation.at.line } } : {}) };
}

/** True for a method that declares a request and runs nothing: no call, assignment or return in its body. */
function bodyless(fn: FnIR): boolean {
  return fn.calls.length === 0 && fn.assigns.length === 0 && fn.returns.length === 0;
}

/**
 * The annotation-route rows of one program: one request fact per annotated body-less method of a file that
 * imports the framework (provenance literal for verb and path, one ViaStep with the rule id), an unread site
 * when the annotation's verb or path is not a literal.
 */
export function readAnnotationRoutes(facts: ProgramFacts): ProducerOutput {
  const requests: RequestFact[] = [];
  const unread: UnreadSite[] = [];
  const frameworks = ANNOTATION_FRAMEWORKS.filter((framework) => framework.language === facts.language);
  if (!frameworks.length) return { producer: "table", requests, unread };
  const importsOf = new Map<string, string[]>();
  for (const item of facts.imports) importsOf.set(item.file, [...(importsOf.get(item.file) ?? []), item.from]);
  for (const fn of facts.fns) {
    if (!fn.annotations.length || !bodyless(fn)) continue;
    const imported = importsOf.get(fn.file) ?? [];
    for (const framework of frameworks) {
      if (!imported.some((from) => framework.imports.test(from))) continue;
      const row = annotationRow(fn, framework);
      if (!row) continue;
      const out = factOrUnread(row, { rel: fn.file, language: facts.language });
      if (out.fact) requests.push({ ...out.fact, via: [{ at: out.fact.site, symbol: row.impl, rule: `${ANNOTATION_ROUTE.id}:${framework.id}` }] });
      if (out.unread) unread.push({ ...out.unread, callee: `${ANNOTATION_ROUTE.id}:${framework.id}` });
      break;
    }
  }
  return { producer: "table", requests, unread };
}
