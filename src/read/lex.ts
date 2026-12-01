// The one string-and-comment scanner of the reader. One pass over a whole file with a small state
// machine (code, line comment, block comment, a string by quote kind, a template string with its
// `${}` holes, a heredoc, a regular expression literal) that returns every string literal with its
// value and the file with comment and literal bodies blanked, offsets and newlines unchanged. The
// witness, the table reader and delegation read files through it. The dialect engine's line lexer
// (dialects/blocks.ts) is a second scanner that shares only regexEnd; its header says why the two
// stay apart. No syntax tree, no recursion; the code-only text is built from chunks, never by
// spreading characters.
import type { LanguageId } from "../lang.js";
import { readText, type SourceFile } from "./files.js";

/** The quoting and comment rules a language follows. Internal: callers key everything by LanguageId. */
type LexFamily = "c" | "python" | "ruby";

function lexFamilyOf(language: LanguageId): LexFamily {
  return language === "python" ? "python" : language === "ruby" ? "ruby" : "c";
}

/** True when two string literals side by side are one string ("a" "b" in Python and Ruby). */
export function joinsAdjacentLiterals(language: LanguageId): boolean {
  return lexFamilyOf(language) !== "c";
}

export interface SourceLiteral {
  /** Offset of the literal: its opening quote, or its prefix (f"", rb"") in Python. */
  start: number;
  /** Offset after the closing quote. */
  end: number;
  line: number;
  /** The value, escapes resolved, interpolations as {name} holes. */
  text: string;
  /** True when the literal is a module specifier: import ... from "x", require("x"), a Go import, a Ruby require. */
  import: boolean;
}

export interface LexedSource {
  text: string;
  /** `text` with comment and literal bodies blanked (newlines and each literal's opening quote kept), so brackets and calls read safely. */
  code: string;
  literals: SourceLiteral[];
}

const LEXED = new WeakMap<SourceFile, LexedSource>();

/**
 * lexSource of a listed file, once per listing: the witness, the route tables and delegation each scan every
 * file. Nothing writes to a LexedSource. Keyed by the SourceFile object, like readText. Throws as readText does.
 */
export function lexFile(file: SourceFile): LexedSource {
  let lexed = LEXED.get(file);
  if (!lexed) {
    lexed = lexSource(readText(file), file.language);
    LEXED.set(file, lexed);
  }
  return lexed;
}

/**
 * A readable hole name for an interpolated expression: the first argument of a call, else the last identifier.
 * The hole rule for every producer that reads source text (this scanner, the dialect engine). The evaluator
 * names a hole from a structured ParamRef instead (eval/values.ts holeName), and the old tokenizer keeps its
 * own chain rule (routes/normalize.ts holeFromChain), deleted with it in landing B.
 */
export function holeNameOf(expression: string): string {
  const call = /^[\w$.\s]*\(\s*([^,()]*)/.exec(expression.trim());
  const source = call && /[A-Za-z_$]/.test(call[1]!) ? call[1]! : expression;
  const names = source.match(/[A-Za-z_][\w]*/g);
  const name = names ? names[names.length - 1]! : "param";
  // request.getCallId() names the hole callId.
  return /^get[A-Z]/.test(name) && /\(\s*\)\s*$/.test(source) ? name.charAt(3).toLowerCase() + name.slice(4) : name;
}

/** Index of the brace that closes the one at `open`, or the text end. Nested braces counted; no recursion. */
export function matchBrace(text: string, open: number): number {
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
export function regexEnd(text: string, start: number): number {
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

/** True when the literal is a module specifier: import ... from "x", require("x"), a Go import, a Ruby require. */
function isImportContext(before: string, family: LexFamily, inGoImport: boolean): boolean {
  if (inGoImport) return true;
  if (family === "c") return /(?:\bfrom|\bimport|\brequire\s*\(|\bimport\s*\(|\bdeclare\s+module)\s*$/.test(before) || /^\s*import\s+(?:[A-Za-z_.]+\s+)?$/.test(before);
  if (family === "ruby") return /^\s*(?:require|require_relative|load|autoload\b.*,)\s*\(?\s*$/.test(before) || /\b(?:require|require_relative)\s*\(?\s*$/.test(before);
  return /\bimport_module\s*\(\s*$/.test(before);
}

type Interpolation = "none" | "js" | "ruby" | "php" | "brace";

/**
 * One pass over a file: code, line comment, block comment, a string by quote kind, a template string
 * with its `${}` holes, a heredoc. Interpolations become `{name}` holes. Heredoc bodies are prose or
 * templates; they are blanked, not returned as literals.
 */
export function lexSource(text: string, language: LanguageId): LexedSource {
  const family = lexFamilyOf(language);
  const literals: SourceLiteral[] = [];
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
  /** Read a quoted string whose quote is at `index` and whose prefix starts at `start`. The value keeps interpolations as holes. */
  const quoted = (start: number, quote: string, escapes: boolean, interpolation: Interpolation, triple: boolean, multiline: boolean): void => {
    const quoteAt = index;
    const open = triple ? 3 : 1;
    let value = "";
    let at = quoteAt + open;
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
          value += `{${holeNameOf(text.slice(at + 2, close))}}`;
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
        value += `{${holeNameOf(text.slice(at + 1, close))}}`;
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
        value += `{${holeNameOf(text.slice(at + 1, close))}}`;
        at = close + 1;
        continue;
      }
      value += char;
      at += 1;
    }
    const startLine = line;
    const before = text.slice(lineStart, start);
    countLines(quoteAt, at);
    blank(quoteAt + 1, at);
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
        const start = index;
        const quote = prefix[2]!;
        const flags = prefix[1]!.toLowerCase();
        index += prefix[1]!.length;
        quoted(start, quote, !flags.includes("r"), flags.includes("f") ? "brace" : "none", text.startsWith(quote.repeat(3), index), false);
        lastSignificant = "x";
        continue;
      }
    } else if (char === '"' || char === "'" || char === "`") {
      const triple = (language === "java" || language === "csharp") && char === '"' && text.startsWith('"""', index);
      const verbatim = language === "csharp" && (text[index - 1] === "@" || text.slice(index - 2, index) === "$@" || text.slice(index - 2, index) === "@$");
      let interpolation: Interpolation = "none";
      if (char === "`" && (language === "ts" || language === "js")) interpolation = "js";
      else if (family === "ruby" && char === '"') interpolation = "ruby";
      else if (language === "php" && char === '"') interpolation = "php";
      else if (language === "csharp" && char === '"' && (text[index - 1] === "$" || text.slice(index - 2, index) === "@$" || text.slice(index - 2, index) === "$@")) interpolation = "brace";
      const escapes = !(language === "go" && char === "`") && !verbatim;
      const multiline = char === "`" || family === "ruby" || language === "php" || verbatim;
      quoted(index, char, escapes, interpolation, triple, multiline);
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
  return { text, literals, code: chunks.join("") };
}
