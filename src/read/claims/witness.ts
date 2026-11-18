// The literal witness: every short string literal in a source, indexed by the static path segments
// it names. An operation whose segments some literal names in order may be sent by code the reader
// could not follow, so its absence is not proven. One pass per file with a string-literal scanner
// per language family (C-like quotes and template strings; Python and Ruby quotes and heredocs; Go
// raw strings). No syntax tree. The same pass collects the few code signals the judgment needs
// (a GraphQL endpoint or document, method_missing, __getattr__, a Proxy).
import { readFileSync } from "node:fs";
import type { LanguageId } from "../../lang.js";
import { cleanPath, unifyHoles } from "../../match/route.js";
import { staticSegments } from "../../match/template.js";
import type { SourceFile } from "../files.js";
import type { RequestFact, SourceRef, UnreadSite } from "../model.js";

export interface LiteralHit {
  at: SourceRef;
  text: string;
}

export interface LiteralIndex {
  readonly size: number;
  /** Literals (and adjacent literal runs joined by the lexer) that contain these static segments in this order,
   *  each as a whole path segment or as a whole literal, case-insensitive. */
  search(segments: readonly string[]): LiteralHit[];
  /** Path-like literals no request fact accounts for (section 4.1 of the design). Straight from buildWitness,
   *  before any fact exists, that is every path-like literal; readSdk returns the index narrowed by its facts. */
  pathLike(): LiteralHit[];
}

/** The plain form of an index, for a worker to send to its parent. `pathLike` holds indexes into `hits`. */
export interface WitnessData {
  hits: LiteralHit[];
  pathLike: number[];
}

/** Code signals the judgment reads, each with where it was seen (at most 20 kept per kind). */
export interface SourceSignals {
  /** A literal endpoint ending in /graphql, a gql`` tag or a "query {" document. */
  graphql: SourceRef[];
  /** method_missing, respond_to_missing?, __getattr__, __call, new Proxy(. */
  dynamicDispatch: SourceRef[];
}

const MAX_LITERAL = 300;
const MAX_SIGNALS = 20;

type Family = "c" | "python" | "ruby";

function familyOf(language: LanguageId): Family {
  return language === "python" ? "python" : language === "ruby" ? "ruby" : "c";
}

interface RawLiteral {
  start: number;
  end: number;
  line: number;
  text: string;
  import: boolean;
}

/** printf placeholders and `{0}` become holes; everything else is kept as written. */
function holesOf(text: string): string {
  return text.replace(/%[-+ #0]*\d*(?:\.\d+)?[sdvifuxXqtcg]/g, "{}");
}

const BASE_SEGMENT = /^(v\d+(?:\.\d+)?|\d{4}-\d{2}-\d{2}|\d+(?:\.\d+)*|api|rest)$/i;

/** "/v1", "/api/v2", "https://api.x.com/v1": a base path every route shares, not a route. */
function isBasePath(statics: readonly string[]): boolean {
  return statics.every((segment) => BASE_SEGMENT.test(segment));
}

interface LiteralShape {
  statics: string[];
  /** Path-like by the rule of design section 4.1, before the import and file-kind exclusions. */
  pathLike: boolean;
}

const MIME_TOP = new Set(["application", "text", "image", "audio", "video", "multipart", "font", "model", "message", "example"]);
const FILE_EXTENSION = /\.(js|mjs|cjs|ts|tsx|jsx|py|pyc|rb|php|java|go|cs|kt|swift|md|txt|html|htm|css|scss|png|jpe?g|gif|svg|ico|ya?ml|toml|lock|sh|bash|zip|gz|tgz|tar|pdf|csv|ini|cfg|env|log|map|wasm|so|dll|exe|jar|class|gem|whl|egg)$/i;
const DATE_FORMAT = /^[%yYmMdDhHsSIpbBaAjZz]{1,4}(?:[/:-][%yYmMdDhHsSIpbBaAjZz]{1,4}){1,4}$/;

function shapeOf(text: string): LiteralShape {
  let path = holesOf(text);
  const urlMatch = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)(.*)$/i.exec(path);
  if (urlMatch) {
    const host = urlMatch[1] ?? "";
    path = urlMatch[2] ?? "";
    // A URL to the API's own host is path-like; a docs page, a CDN or another service is not.
    const apiHost = /^api[.-]|\.api\.|-api\./i.test(host);
    const statics = path ? staticSegments(path) : [];
    return { statics, pathLike: apiHost && statics.length > 0 && !isBasePath(statics) };
  }
  const bare = path.split(/[?#]/, 1)[0] ?? "";
  const statics = bare ? staticSegments(unifyHoles(bare)) : [];
  if (!bare || bare.startsWith(".") || bare.startsWith("~") || !/^[A-Za-z0-9_{}:.$%/-]+$/.test(bare)) return { statics, pathLike: false };
  const parts = bare.split("/").filter((part, index, all) => part !== "" || (index > 0 && index < all.length - 1));
  if (parts.some((part) => part === "")) return { statics, pathLike: false };
  if (statics.length === 0 || !statics.some((segment) => /[a-z]/.test(segment)) || isBasePath(statics)) return { statics, pathLike: false };
  if (FILE_EXTENSION.test(bare) || DATE_FORMAT.test(bare)) return { statics, pathLike: false };
  if (bare.startsWith("/")) return { statics, pathLike: true };
  if (parts.length < 2) return { statics, pathLike: false };
  if (parts.length === 2 && MIME_TOP.has(parts[0]!.toLowerCase())) return { statics, pathLike: false };
  // "N/A", "a/b": a relative path needs a real word in it.
  return { statics, pathLike: statics.some((segment) => /[a-z]{3,}/.test(segment)) };
}

/** True when the literal is a module specifier: import ... from "x", require("x"), a Go import, a Ruby require. */
function isImportContext(before: string, family: Family, inGoImport: boolean): boolean {
  if (inGoImport) return true;
  if (family === "c") return /(?:\bfrom|\bimport|\brequire\s*\(|\bimport\s*\(|\bdeclare\s+module)\s*$/.test(before) || /^\s*import\s+(?:[A-Za-z_.]+\s+)?$/.test(before);
  if (family === "ruby") return /^\s*(?:require|require_relative|load|autoload\b.*,)\s*\(?\s*$/.test(before) || /\b(?:require|require_relative)\s*\(?\s*$/.test(before);
  return /\bimport_module\s*\(\s*$/.test(before);
}

interface Scan {
  literals: RawLiteral[];
  /** The file with comment and literal bodies blanked: code only, offsets unchanged. */
  code: string;
}

/**
 * One pass over a file. A small state machine: code, line comment, block comment, a string by quote
 * kind, a template string with its `${}` holes, a heredoc. Interpolations become `{name}` holes.
 * No recursion; the code-only text is built from chunks, never by spreading characters.
 */
function scanFile(text: string, language: LanguageId): Scan {
  const family = familyOf(language);
  const literals: RawLiteral[] = [];
  const chunks: string[] = [];
  let codeFrom = 0;
  let line = 1;
  let lineStart = 0;
  let index = 0;
  let inGoImport = false;
  let lastSignificant = "";
  const length = text.length;
  /** Copy [codeFrom, from) as code, then [from, to) with everything but newlines blanked. */
  const blank = (from: number, to: number): void => {
    if (from > codeFrom) chunks.push(text.slice(codeFrom, from));
    chunks.push(text.slice(from, to).replace(/[^\n]/g, " "));
    codeFrom = to;
  };
  const countLines = (from: number, to: number): void => {
    for (let at = text.indexOf("\n", from); at !== -1 && at < to; at = text.indexOf("\n", at + 1)) {
      line += 1;
      lineStart = at + 1;
    }
  };
  /** Read a quoted string at `index` (at the quote). The value keeps interpolations as holes. */
  const quoted = (quote: string, escapes: boolean, interpolation: "none" | "js" | "ruby" | "php" | "brace", triple: boolean, multiline: boolean): void => {
    const open = triple ? 3 : 1;
    let value = "";
    let at = index + open;
    while (at < length) {
      const char = text[at]!;
      if (escapes && char === "\\") {
        value += text[at + 1] ?? "";
        at += 2;
        continue;
      }
      if (triple ? text.startsWith(quote.repeat(3), at) : char === quote) {
        at += open;
        break;
      }
      // An unterminated single-line string stops at the line end rather than swallow the file.
      if (char === "\n" && !multiline && !triple) break;
      if ((interpolation === "js" && char === "$") || (interpolation === "ruby" && char === "#")) {
        if (text[at + 1] === "{") {
          const close = matchBrace(text, at + 1);
          value += `{${holeName(text.slice(at + 2, close))}}`;
          at = close + 1;
          continue;
        }
      }
      if (interpolation === "brace" && char === "{") {
        if (text[at + 1] === "{") {
          value += "{";
          at += 2;
          continue;
        }
        const close = matchBrace(text, at);
        value += `{${holeName(text.slice(at + 1, close))}}`;
        at = close + 1;
        continue;
      }
      if (interpolation === "php" && char === "$" && /[A-Za-z_{]/.test(text[at + 1] ?? "")) {
        const match = /^\$\{?([A-Za-z_]\w*)(?:->[A-Za-z_]\w*|\[[^\]]*\])*\}?/.exec(text.slice(at, at + 120));
        if (match) {
          value += `{${match[1]}}`;
          at += match[0].length;
          continue;
        }
      }
      if (interpolation === "php" && char === "{" && text[at + 1] === "$") {
        const close = matchBrace(text, at);
        value += `{${holeName(text.slice(at + 1, close))}}`;
        at = close + 1;
        continue;
      }
      value += char;
      at += 1;
    }
    const start = index;
    const startLine = line;
    const before = text.slice(lineStart, start);
    countLines(start, at);
    blank(start + 1, at);
    index = at;
    literals.push({ start, end: at, line: startLine, text: value, import: isImportContext(before, family, inGoImport) });
  };

  while (index < length) {
    const char = text[index]!;
    const next = text[index + 1];
    // Line comments.
    if ((family === "c" && char === "/" && next === "/") || ((family === "python" || family === "ruby" || language === "php") && char === "#" && !(language === "php" && next === "["))) {
      const end = text.indexOf("\n", index);
      const stop = end === -1 ? length : end;
      blank(index, stop);
      index = stop;
      continue;
    }
    // Block comments.
    if ((family === "c" && char === "/" && next === "*") || (family === "ruby" && char === "=" && index === lineStart && text.startsWith("=begin", index))) {
      const end = char === "/" ? text.indexOf("*/", index + 2) : text.indexOf("\n=end", index);
      const stop = end === -1 ? length : end + (char === "/" ? 2 : 5);
      countLines(index, stop);
      blank(index, stop);
      index = stop;
      continue;
    }
    // Heredocs: Ruby <<~ID, PHP <<<ID. The body is prose or a template; it is skipped, not indexed.
    if ((family === "ruby" && char === "<" && next === "<") || (language === "php" && char === "<" && text.startsWith("<<<", index))) {
      const match = /^<<<?[~-]?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(text.slice(index, index + 80));
      const bodyStart = match ? text.indexOf("\n", index) : -1;
      if (match && (language === "php" || /^[A-Z_]/.test(match[2]!)) && bodyStart !== -1) {
        const terminator = new RegExp(`\\n[ \\t]*${match[2]}\\b`, "g");
        terminator.lastIndex = bodyStart;
        const found = terminator.exec(text);
        const stop = found ? found.index + found[0].length : length;
        // The rest of the opening line is code (`<<~EOS.strip`); the body starts after it.
        countLines(bodyStart, stop);
        blank(bodyStart, stop);
        index = stop;
        continue;
      }
    }
    // Go import blocks.
    if (language === "go" && index === lineStart) {
      const rest = text.slice(index, index + 12);
      if (/^\s*import\s*\(/.test(rest)) inGoImport = true;
      else if (inGoImport && /^\s*\)/.test(rest)) inGoImport = false;
    }
    // Regular expression literals in JavaScript and Ruby: a slash where an operand starts.
    if ((language === "ts" || language === "js" || family === "ruby") && char === "/" && next !== "/" && next !== "*" && /^$|[(,=:[!&|?{};+\-*%<>~^]$|\b(return|typeof|case|in|of|when)$/.test(lastSignificant)) {
      const end = regexEnd(text, index);
      if (end !== -1) {
        blank(index, end);
        index = end;
        lastSignificant = "x";
        continue;
      }
    }
    // Strings.
    if (family === "python" && (char === '"' || char === "'" || "rRbBuUfF".includes(char))) {
      const prefix = /^([rRbBuUfF]{0,2})(['"])/.exec(text.slice(index, index + 4));
      if (prefix) {
        const quote = prefix[2]!;
        const flags = prefix[1]!.toLowerCase();
        index += prefix[1]!.length;
        quoted(quote, !flags.includes("r"), flags.includes("f") ? "brace" : "none", text.startsWith(quote.repeat(3), index), false);
        lastSignificant = "x";
        continue;
      }
    } else if (char === '"' || char === "'" || char === "`") {
      const triple = (language === "java" || language === "csharp") && char === '"' && text.startsWith('"""', index);
      const verbatim = language === "csharp" && (text[index - 1] === "@" || text.slice(index - 2, index) === "$@" || text.slice(index - 2, index) === "@$");
      let interpolation: "none" | "js" | "ruby" | "php" | "brace" = "none";
      if (char === "`" && (language === "ts" || language === "js")) interpolation = "js";
      else if (family === "ruby" && char === '"') interpolation = "ruby";
      else if (language === "php" && char === '"') interpolation = "php";
      else if (language === "csharp" && char === '"' && (text[index - 1] === "$" || text.slice(index - 2, index) === "@$" || text.slice(index - 2, index) === "$@")) interpolation = "brace";
      const escapes = !(language === "go" && char === "`") && !verbatim;
      const multiline = char === "`" || family === "ruby" || language === "php" || verbatim;
      quoted(char, escapes, interpolation, triple, multiline);
      lastSignificant = "x";
      continue;
    }
    if (char === "\n") {
      line += 1;
      lineStart = index + 1;
      index += 1;
      continue;
    }
    if (/[\w$]/.test(char)) {
      // A whole word at once: the regular expression rule reads the last word, and a Python string
      // prefix (f"", rb"") is only seen at the start of a word, by the string branch above.
      let end = index + 1;
      while (end < length && /[\w$?]/.test(text[end]!)) end += 1;
      lastSignificant = text.slice(index, end);
      index = end;
      continue;
    }
    if (!/\s/.test(char)) lastSignificant = char;
    index += 1;
  }
  if (codeFrom < length) chunks.push(text.slice(codeFrom));
  return { literals, code: chunks.join("") };
}

/** Index of the brace that closes the one at `open`, or the text end. Nested braces counted; no recursion. */
function matchBrace(text: string, open: number): number {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    const char = text[at];
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return at;
    } else if (char === "\n" && at - open > 2000) return at;
  }
  return text.length - 1;
}

/** End offset of a regular expression literal starting at `start`, or -1 when the line has none. */
function regexEnd(text: string, start: number): number {
  let inClass = false;
  for (let at = start + 1; at < text.length; at += 1) {
    const char = text[at];
    if (char === "\n") return -1;
    if (char === "\\") {
      at += 1;
      continue;
    }
    if (char === "[") inClass = true;
    else if (char === "]") inClass = false;
    else if (char === "/" && !inClass) {
      let end = at + 1;
      while (end < text.length && /[a-z]/i.test(text[end]!)) end += 1;
      return end;
    }
  }
  return -1;
}

/** A readable hole name for an interpolated expression: the last identifier in it. */
function holeName(expression: string): string {
  const names = expression.match(/[A-Za-z_$][\w$]*/g);
  return names ? names[names.length - 1]!.replace(/\$/g, "") || "param" : "param";
}

const OPERAND = String.raw`[A-Za-z_$][\w$]*(?:(?:\.|->|::|\?\.)[A-Za-z_$][\w$]*)*(?:\([^()'"\x60]*\))?`;
const DIRECT_JOIN = /^\s*[+.]\s*$/;
const OPERAND_JOIN = new RegExp(String.raw`^\s*[+.]\s*${OPERAND}\s*[+.]\s*$`);
const ADJACENT = /^\s*$/;

function tokenish(text: string): boolean {
  return text.length > 0 && text.length <= MAX_LITERAL && !/\s/.test(text) && /[A-Za-z0-9]/.test(text);
}

interface Built {
  hits: LiteralHit[];
  /** Per hit: the static segments, lower case. */
  statics: string[][];
  pathLike: number[];
}

function addSignal(list: SourceRef[], ref: SourceRef): void {
  if (list.length < MAX_SIGNALS) list.push(ref);
}

function lineAt(code: string, offset: number): number {
  let line = 1;
  for (let at = code.indexOf("\n"); at !== -1 && at < offset; at = code.indexOf("\n", at + 1)) line += 1;
  return line;
}

function collect(files: readonly SourceFile[], signals: SourceSignals): Built {
  const built: Built = { hits: [], statics: [], pathLike: [] };
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(file.path, "utf8");
    } catch {
      continue;
    }
    const family = familyOf(file.language);
    const { literals, code } = scanFile(text, file.language);
    // Runs: literals joined by + or . (with at most one simple operand between), or adjacent in Python and Ruby.
    const inRun = new Set<number>();
    const runs: Array<{ from: number; to: number; text: string }> = [];
    for (let first = 0; first < literals.length; first += 1) {
      let last = first;
      let joined = literals[first]!.text;
      while (last + 1 < literals.length) {
        const gap = code.slice(literals[last]!.end, literals[last + 1]!.start);
        if (DIRECT_JOIN.test(gap) || (family !== "c" && ADJACENT.test(gap))) joined += literals[last + 1]!.text;
        else if (OPERAND_JOIN.test(gap)) joined += `{}${literals[last + 1]!.text}`;
        else break;
        last += 1;
      }
      if (last > first) {
        runs.push({ from: first, to: last, text: joined });
        for (let member = first; member <= last; member += 1) inRun.add(member);
        first = last;
      }
    }
    const add = (at: SourceRef, value: string, pathCandidate: boolean): void => {
      if (!tokenish(value)) return;
      const shape = shapeOf(value);
      const id = built.hits.length;
      built.hits.push({ at, text: value });
      built.statics.push(shape.statics);
      if (pathCandidate && shape.pathLike) built.pathLike.push(id);
    };
    literals.forEach((literal, index) => {
      const at = { file: file.rel, line: literal.line };
      if (/^\s*(query|mutation|subscription)\b[^{]*\{/.test(literal.text)) addSignal(signals.graphql, at);
      const statics = tokenish(literal.text) ? shapeOf(literal.text).statics : [];
      if (statics.length && statics[statics.length - 1] === "graphql") addSignal(signals.graphql, at);
      add(at, literal.text, !inRun.has(index) && !literal.import);
    });
    for (const run of runs) {
      const first = literals[run.from]!;
      add({ file: file.rel, line: first.line }, run.text, !first.import);
    }
    for (const match of code.matchAll(/\bgql\s*`|\bdef\s+method_missing\b|\brespond_to_missing\?|\bdef\s+__getattr__\s*\(|\bfunction\s+__call\s*\(|\bnew\s+Proxy\s*\(/g)) {
      const at = { file: file.rel, line: lineAt(code, match.index) };
      if (match[0].startsWith("gql")) addSignal(signals.graphql, at);
      else addSignal(signals.dynamicDispatch, at);
    }
  }
  return built;
}

const DATA = new WeakMap<LiteralIndex, WitnessData>();

/** An index over literal hits. `pathLike` are indexes into `hits`. */
export function indexWitness(data: WitnessData): LiteralIndex {
  const statics = data.hits.map((hit) => shapeOf(hit.text).statics);
  const postings = new Map<string, number[]>();
  statics.forEach((segments, id) => {
    for (const segment of new Set(segments)) {
      const list = postings.get(segment);
      if (list) list.push(id);
      else postings.set(segment, [id]);
    }
  });
  const index: LiteralIndex = {
    size: data.hits.length,
    search(segments: readonly string[]): LiteralHit[] {
      const wanted = segments.map((segment) => segment.toLowerCase()).filter(Boolean);
      if (wanted.length === 0) return [];
      let candidates: number[] | undefined;
      for (const segment of wanted) {
        const list = postings.get(segment);
        if (!list) return [];
        if (!candidates || list.length < candidates.length) candidates = list;
      }
      return candidates!.filter((id) => isSubsequence(wanted, statics[id]!)).map((id) => data.hits[id]!);
    },
    pathLike(): LiteralHit[] {
      return data.pathLike.map((id) => data.hits[id]!);
    },
  };
  DATA.set(index, data);
  return index;
}

/** The plain form of an index built here, for a worker to post. */
export function witnessDataOf(index: LiteralIndex): WitnessData {
  const data = DATA.get(index);
  if (!data) throw new Error("witnessDataOf: the index was not built by indexWitness");
  return data;
}

function isSubsequence(wanted: readonly string[], have: readonly string[]): boolean {
  let at = 0;
  for (const segment of have) {
    if (segment === wanted[at]) at += 1;
    if (at === wanted.length) return true;
  }
  return false;
}

/** One pass over every non-skipped source file: the literal index and the code signals together. */
export function scanSources(files: readonly SourceFile[]): { witness: LiteralIndex; signals: SourceSignals } {
  const signals: SourceSignals = { graphql: [], dynamicDispatch: [] };
  const built = collect(files, signals);
  return { witness: indexWitness({ hits: built.hits, pathLike: built.pathLike }), signals };
}

/** One pass over every non-skipped source file with a string-literal scanner per language family. */
export function buildWitness(files: readonly SourceFile[]): LiteralIndex {
  return scanSources(files).witness;
}

const VERSION = /^(v\d+(?:\.\d+)?|\d{4}-\d{2}-\d{2}|\d+(?:\.\d+)+)$/i;

/**
 * Literals that name the operation's static segments in order. A declared base path and a leading
 * version segment are left out of the search, so "terminal/refunds" in an SDK whose base URL holds
 * /v1 still witnesses GET /v1/terminal/refunds.
 */
export function witnessFor(index: LiteralIndex, pathTemplate: string, basePaths: readonly string[] = []): LiteralHit[] {
  const full = staticSegments(pathTemplate);
  let segments = full;
  for (const base of [...basePaths].map((path) => staticSegments(path)).sort((a, b) => b.length - a.length)) {
    if (base.length && base.length <= segments.length && base.every((segment, at) => segments[at] === segment)) {
      segments = segments.slice(base.length);
      break;
    }
  }
  if (segments.length > 1 && VERSION.test(segments[0]!)) segments = segments.slice(1);
  return index.search(segments.length ? segments : full);
}

/** The static segments of a path-like literal, for the accounting rule below. */
function literalStatics(hit: LiteralHit): string[] {
  return shapeOf(hit.text).statics;
}

/** A static path prefix written at the start of an unread site's argument: `"/v1/customers/" + id`. */
export function prefixOfSnippet(snippet: string): string | undefined {
  const match = /^\s*(?:[rRbBuUfF]{0,2})?(['"`])([^'"`$\s{%#]*)/.exec(snippet);
  if (!match) return undefined;
  const text = (match[2] ?? "").replace(/[?#].*$/, "");
  if (!/[A-Za-z]/.test(text) || !text.includes("/")) return undefined;
  const cleaned = cleanPath(text.endsWith("/") ? text.slice(0, -1) || "/" : text);
  return cleaned?.path;
}

/**
 * Path-like literals no request fact and no unread site accounts for. A literal is accounted for when it
 * sits on a fact's or an unread site's line, when its static segments appear in order in a fact's path,
 * or when they appear in an unread site's known prefix (or the prefix starts the literal).
 */
export function unaccounted(hits: readonly LiteralHit[], facts: readonly RequestFact[], unread: readonly UnreadSite[]): LiteralHit[] {
  const lines = new Set<string>();
  for (const fact of facts) {
    lines.add(`${fact.site.file}:${fact.site.line}`);
    for (const step of fact.via) lines.add(`${step.at.file}:${step.at.line}`);
  }
  for (const site of unread) lines.add(`${site.site.file}:${site.site.line}`);
  const factStatics = facts.map((fact) => staticSegments(fact.pathTemplate));
  const prefixStatics = unread.flatMap((site) => (site.pathPrefix ? [staticSegments(site.pathPrefix)] : []));
  return hits.filter((hit) => {
    if (lines.has(`${hit.at.file}:${hit.at.line}`)) return false;
    const statics = literalStatics(hit);
    if (statics.length === 0) return false;
    if (factStatics.some((have) => isSubsequence(statics, have))) return false;
    if (prefixStatics.some((prefix) => isSubsequence(statics, prefix) || (prefix.length > 0 && prefix.every((segment, at) => statics[at] === segment)))) return false;
    return true;
  });
}
