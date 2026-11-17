import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

/**
 * Find where a body of text (SDK source, or a docs page) refers to an API
 * operation, by file and line. This is a text scan, not a parser: it has to
 * work on TypeScript, Python, Go and Markdown the compiler did not write.
 *
 * An operation is found two ways:
 *   path: a string literal that spells the route, with any placeholder style
 *         in the parameter slots, and an HTTP method nearby that agrees;
 *   name: a call of one of the operation's known method names.
 */

export interface OperationNeedle {
  operationId: string;
  /** Lower case: get, post, ... */
  method: string;
  path: string;
  /** Method names to look for as calls, e.g. `customers.get` or `getCustomer`. */
  names: string[];
}

export interface SourceRef {
  file: string;
  /** 1-based. */
  line: number;
  /** The matched line, trimmed and capped. */
  text: string;
  /** Nearest enclosing function or method, when one was found. */
  symbol?: string;
  via: "path" | "name" | "field" | "literal";
}

const PARAM_SLOT = String.raw`(?:\$\{[^}]*\}|\{[^}]*\}|%[sdvq]|:[A-Za-z_][A-Za-z0-9_]*|<[A-Za-z_][A-Za-z0-9_]*>|["'\x60]\s*\+[^+\n]+\+\s*(?:f?["'\x60]))`;

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The last parameter written as a trailing concatenation: `'/v1/customers/' + id`.
 * The expression must not be followed by another `+`, which would make it a
 * longer route (`'/v1/customers/' + id + '/orders'`).
 */
const TRAILING_CONCAT = String.raw`["'\x60]\s*\+\s*[A-Za-z_$][\w$.]*(?:\([^)\n]*\)+)?(?!\s*\+)`;

const ROUTE_END = String.raw`(?=["'\x60?#)\s;,]|\\n|$)`;

/**
 * Where a route may start: right after an opening quote, after a base URL
 * written as the first thing in the literal (`f"{base_url}/x"`, `` `${base}/x` ``,
 * `{{baseUrl}}/x`, `"$BASE/x"`), after a host, or after whitespace or `(` in
 * prose. Not after a path segment or an id, so `/threads/{id}/emails` is not
 * `/emails`, and not after `"/domains/" + id + `, which continues a longer route.
 */
const ROUTE_START = String.raw`(?<=^|[\s(]|(?<!["'\x60]\s*\+\s*[\w$.()\[\]]+\s*\+\s*)["'\x60]|["'\x60]\$?\{[^{}"'\x60\n]*\}|\{\{[^{}\n]*\}\}|(?:^|["'\x60\s])\$\{?[A-Za-z_]\w*\}?|https?:\/\/[^\s"'\x60\/]+)`;

/** An optional trailing slash, unless a concatenation follows it. */
const TRAILING_SLASH = String.raw`(?:/(?!["'\x60]\s*\+))?`;

/**
 * A regex for one route as it appears inside a string literal. The route must
 * end where the literal ends (quote, backtick, `?`, `#`, whitespace, `)`), so
 * `/v1/shipments` does not match `/v1/shipments/{id}` or `/v1/shipment`.
 *
 * A trailing slash is allowed, except right before a concatenation: in
 * `'/v1/customers/' + id` the slash is the start of the id, so that literal is
 * the by-id route, never the list route.
 */
export function pathPattern(path: string): RegExp {
  const parts = path.replace(/\/+$/, "").split(/\{[^}]*\}/);
  const endsWithParam = parts.length > 1 && parts[parts.length - 1] === "";
  const body = endsWithParam
    ? `${parts.slice(0, -1).map(escapeRegex).join(PARAM_SLOT)}(?:${PARAM_SLOT}|${TRAILING_CONCAT})`
    : parts.map(escapeRegex).join(PARAM_SLOT);
  return new RegExp(`${ROUTE_START}${body}${TRAILING_SLASH}${ROUTE_END}`);
}

/** How comments are written in a language's source. */
export type CommentStyle = "c" | "python";

/**
 * Which lines are comments, not code. C style (TypeScript, JavaScript, Go):
 * `//` lines and `/* ... *\/` blocks. Python: `#` lines and triple-quoted
 * docstrings. TypeScript `#field` is code, so the style must match the
 * language. Code before a trailing comment on the same line still counts.
 */
export function commentLines(lines: readonly string[], style: CommentStyle): boolean[] {
  const out: boolean[] = [];
  let inBlock = false;
  for (const line of lines) {
    if (style === "python") {
      const quotes = (line.match(/"""|'\'\'/g) ?? []).length;
      out.push(inBlock || /^\s*#/.test(line) || /^\s*[rRbBuUfF]{0,2}("""|'\'\')/.test(line));
      if (quotes % 2 === 1) inBlock = !inBlock;
      continue;
    }
    out.push(inBlock || /^\s*(?:\/\/|\/\*|\*)/.test(line));
    // Only a line that starts with /* opens a block: "*\/*" in an Accept header is a string.
    const start = /^\s*\/\*/.exec(line);
    if (inBlock) inBlock = !line.includes("*/");
    else if (start) inBlock = !line.includes("*/", start[0].length);
  }
  return out;
}

export interface ScanOptions {
  /** Skip whole-line comments of this style. Set for SDK source; left unset for Markdown, where `#` is a heading. */
  comments?: CommentStyle;
}

const METHOD_PATTERNS: RegExp[] = [
  /["'`](GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)["'`]/g,
  /["'`](get|post|put|patch|delete|head|options)["'`]/g,
  /\.(get|post|put|patch|delete|head|options)\s*[(<]/gi,
  /\bMethod(Get|Post|Put|Patch|Delete|Head|Options)\b/g,
  /(?:^|[\s`"'(>|:])(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+["'`]?\/|(?:-X|--request)\s+(GET|POST|PUT|PATCH|DELETE)/g,
];

/** HTTP methods named on these lines, lower case. */
export function methodsNear(lines: string[]): Set<string> {
  const found = new Set<string>();
  for (const line of lines) {
    for (const pattern of METHOD_PATTERNS) {
      for (const match of line.matchAll(pattern)) {
        const method = match[1] ?? match[2];
        if (method) found.add(method.toLowerCase());
      }
    }
  }
  return found;
}

const SYMBOL_PATTERNS: RegExp[] = [
  /^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/,
  /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*[(\[]/,
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/,
  /^\s*(?:(?:public|private|protected|static|readonly|override|async)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>()]*>)?\s*\([^;]*\)?\s*(?::[^;{]+)?\{?\s*$/,
];

const NOT_SYMBOLS = new Set(["if", "for", "while", "switch", "return", "catch", "await", "new", "throw", "else", "function", "constructor", "super", "typeof", "with", "elif", "except", "print"]);

/** Walk up from a line to the function or method that contains it. */
export function enclosingSymbol(lines: string[], index: number): string | undefined {
  const refIndent = (lines[index] ?? "").search(/\S/);
  for (let i = index; i >= Math.max(0, index - 80); i -= 1) {
    const line = lines[i] ?? "";
    // A definition encloses the reference only when it is indented less, or is the line itself.
    if (i !== index && line.search(/\S/) >= refIndent && refIndent > 0) continue;
    for (const pattern of SYMBOL_PATTERNS) {
      const name = pattern.exec(line)?.[1];
      if (name && !NOT_SYMBOLS.has(name)) return name;
    }
  }
  return undefined;
}

function trimLine(line: string): string {
  const text = line.trim();
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
}

function nameCallPattern(name: string): RegExp {
  return new RegExp(`(?<![A-Za-z0-9_$])${escapeRegex(name)}\\s*\\(`);
}

/**
 * Lines that refer to one operation.
 *
 * `siblingMethods` are the other HTTP methods that share this route in the
 * spec. They decide the case where no method is written near the route: a
 * bare route is read as GET, unless the route has only one method anyway.
 */
export function findOperationRefs(
  file: string,
  text: string,
  needle: OperationNeedle,
  siblingMethods: ReadonlySet<string> = new Set(),
  options: ScanOptions = {},
): SourceRef[] {
  const lines = text.split(/\r?\n/);
  const route = pathPattern(needle.path);
  const refs: SourceRef[] = [];
  const seen = new Set<number>();
  const comments = options.comments ? commentLines(lines, options.comments) : [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (comments[i]) continue;
    if (route.test(line)) {
      let methods = methodsNear([line]);
      if (!methods.size) methods = methodsNear(lines.slice(Math.max(0, i - 3), i + 4));
      const agrees = methods.size
        ? methods.has(needle.method)
        : needle.method === "get" || siblingMethods.size === 0;
      if (agrees && !seen.has(i)) {
        seen.add(i);
        refs.push({ file, line: i + 1, text: trimLine(line), symbol: enclosingSymbol(lines, i), via: "path" });
      }
      continue;
    }
    for (const name of needle.names) {
      if (name.length < 4 || !nameCallPattern(name).test(line) || seen.has(i)) continue;
      // The definition of a method is where it lives, not a use of it; path refs cover that.
      seen.add(i);
      refs.push({ file, line: i + 1, text: trimLine(line), symbol: enclosingSymbol(lines, i), via: "name" });
      break;
    }
  }
  return refs;
}

function declarationPattern(typeName: string): RegExp {
  return new RegExp(`\\b(?:interface|class|type|struct)\\s+${escapeRegex(typeName)}\\b|\\b${escapeRegex(typeName)}\\s*=\\s*(?:TypedDict|z\\.object|\\{)|\\btype\\s+${escapeRegex(typeName)}\\s+struct\\b`);
}

/** Where the SDK declares a type of this name (interface, class, struct, TypedDict, zod object), if it does. */
export function findTypeDeclaration(file: string, text: string, typeName: string): SourceRef | undefined {
  const lines = text.split(/\r?\n/);
  const declaration = declarationPattern(typeName);
  const index = lines.findIndex((line) => declaration.test(line));
  return index === -1 ? undefined : { file, line: index + 1, text: trimLine(lines[index] ?? ""), symbol: typeName, via: "field" };
}

/** Lines that declare or read one field of a named type. */
export function findFieldRefs(file: string, text: string, typeName: string, field: string, limit = 6): SourceRef[] {
  const lines = text.split(/\r?\n/);
  const refs: SourceRef[] = [];
  const declaration = declarationPattern(typeName);
  const fieldLine = new RegExp(`(?:^|[\\s"'\`{,(\\[.])${escapeRegex(field)}["'\`]?\\s*[?:=\\]]`);
  for (let i = 0; i < lines.length && refs.length < limit; i += 1) {
    if (!declaration.test(lines[i] ?? "")) continue;
    for (let j = i + 1; j < Math.min(lines.length, i + 80); j += 1) {
      const line = lines[j] ?? "";
      if (/^\S/.test(line) && /^[}\])]/.test(line.trim()) && line.search(/\S/) === 0) break;
      if (fieldLine.test(line)) {
        refs.push({ file, line: j + 1, text: trimLine(line), symbol: typeName, via: "field" });
        break;
      }
    }
  }
  if (refs.length) return refs;
  const loose = new RegExp(`["'\`]${escapeRegex(field)}["'\`]|\\.${escapeRegex(field)}\\b(?!\\s*\\()`);
  for (let i = 0; i < lines.length && refs.length < limit; i += 1) {
    const line = lines[i] ?? "";
    if (loose.test(line)) refs.push({ file, line: i + 1, text: trimLine(line), symbol: enclosingSymbol(lines, i), via: "field" });
  }
  return refs;
}

/** Lines that spell a value as a string literal, e.g. a removed enum member. */
export function findLiteralRefs(file: string, text: string, value: string, limit = 8): SourceRef[] {
  const lines = text.split(/\r?\n/);
  const refs: SourceRef[] = [];
  const literal = new RegExp(`["'\`]${escapeRegex(value)}["'\`]`);
  for (let i = 0; i < lines.length && refs.length < limit; i += 1) {
    const line = lines[i] ?? "";
    if (literal.test(line)) refs.push({ file, line: i + 1, text: trimLine(line), symbol: enclosingSymbol(lines, i), via: "literal" });
  }
  return refs;
}

export interface ScannedFile {
  /** Path relative to the scan root, with forward slashes. */
  file: string;
  text: string;
}

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "target", "vendor", "__pycache__", ".venv", "venv", ".next", "coverage", ".tox", ".mypy_cache"]);
const MAX_FILE_BYTES = 1_000_000;
const MAX_FILES = 4000;

/**
 * Read every file under `root` whose extension is in `extensions`. Build
 * output and dependency folders are skipped. The walk stops at MAX_FILES and
 * reports that it did, so a huge monorepo cannot hang a pull request check.
 */
export function readSources(root: string, extensions: readonly string[]): { files: ScannedFile[]; truncated: boolean } {
  const files: ScannedFile[] = [];
  let truncated = false;
  const wanted = new Set(extensions.map((ext) => ext.toLowerCase()));
  const walk = (dir: string): void => {
    if (truncated) return;
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (truncated) return;
      const full = join(dir, name);
      let stat;
      try {
        stat = statSync(full);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        if (!SKIP_DIRS.has(name) && !name.startsWith(".")) walk(full);
        continue;
      }
      const dot = name.lastIndexOf(".");
      if (!stat.isFile() || dot === -1 || !wanted.has(name.slice(dot).toLowerCase()) || stat.size > MAX_FILE_BYTES) continue;
      if (files.length >= MAX_FILES) {
        truncated = true;
        return;
      }
      files.push({ file: relative(root, full).split(sep).join("/"), text: readFileSync(full, "utf8") });
    }
  };
  const rootStat = statSync(root);
  if (rootStat.isFile()) {
    files.push({ file: root.split(sep).pop() ?? root, text: readFileSync(root, "utf8") });
  } else {
    walk(root);
  }
  return { files, truncated };
}

export const SOURCE_EXTENSIONS: Record<string, readonly string[]> = {
  typescript: [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".jsx"],
  python: [".py"],
  go: [".go"],
  docs: [".md", ".mdx", ".markdown", ".rst"],
};
