// Blocks of a source file for the dialect engine: functions, classes and top-level statements, found
// lexically. One pass per line with a small state machine (code, line comment, block comment, a
// string by quote kind, a template string with its holes, a heredoc, a Ruby percent literal) blanks
// every string and comment, so braces, keywords and indentation are read from code only. C-like
// languages: a block opens at a function or class header (per-language regular expressions) and
// closes at the matching brace. Python: a def or class line and the lines indented deeper. Ruby: def,
// class and module to the matching end by keyword depth. No recursion; every scan keeps its own stack.
// A file too large to hold in memory goes through BlockStream, which takes one line at a time and
// splits at top-level boundaries.
// This Lexer is the reader's second string-and-comment scanner, kept apart from lexSource (../lex.ts)
// on purpose. It resumes line by line, so BlockStream reads a file above IN_MEMORY_BYTES (4 MiB,
// run.ts) without holding it; it blanks each literal's quotes too, reads Ruby percent literals and
// returns no literal values. lexSource needs the whole text to return values with holes and the
// import flag, and keeps each opening quote, which tables.ts reads. Folding the two would change
// one side's output (their operand words before a regular expression differ as well), so they share
// only regexEnd.
import type { LanguageId } from "../../lang.js";
import { regexEnd } from "../lex.js";
import { LineIndex } from "../text.js";

export interface Block {
  kind: "function" | "class" | "statement";
  name: string;
  owner?: string;
  startLine: number;
  endLine: number;
  text: string;
}

// ---------------------------------------------------------------------------------------------
// The lexer.

type Interp = "none" | "js" | "ruby";
type Frame =
  | { kind: "code"; hole: boolean; depth: number }
  | { kind: "string"; quote: string; triple: boolean; escapes: boolean; multiline: boolean; interp: Interp; verbatim: boolean }
  | { kind: "comment" }
  | { kind: "ruby-doc" }
  | { kind: "heredoc"; id: string; indented: boolean }
  | { kind: "percent"; open: string; close: string; depth: number };

const PAIRS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}", "<": ">" };
const OPERAND_BEFORE = /^$|[(,=:[!&|?{};+\-*%<>~^]$|^(?:return|typeof|case|in|of|when|if|unless|and|or|not|yield|await)$/;

function blanks(count: number): string {
  return count > 0 ? " ".repeat(count) : "";
}

/** One lexer per file. `line()` returns the line with every string and comment character blanked. */
export class Lexer {
  private readonly stack: Frame[] = [{ kind: "code", hole: false, depth: 0 }];
  private readonly heredocs: Array<{ id: string; indented: boolean }> = [];
  private last = "";
  private readonly language: LanguageId;
  private readonly c: boolean;
  private readonly hash: boolean;

  constructor(language: LanguageId) {
    this.language = language;
    this.c = language !== "python" && language !== "ruby";
    this.hash = language === "python" || language === "ruby" || language === "php";
  }

  /** True while the lexer is inside a string, a comment, a heredoc or a string hole. */
  get inside(): boolean {
    return this.stack.length > 1 || this.top.kind !== "code";
  }

  private get top(): Frame {
    return this.stack[this.stack.length - 1]!;
  }

  line(text: string): string {
    const out: string[] = [];
    let from = 0; // start of the run not yet copied
    let i = 0;
    const n = text.length;
    const mask = (to: number): void => {
      out.push(blanks(to - from));
      from = to;
    };
    const copy = (to: number): void => {
      if (to > from) out.push(text.slice(from, to));
      from = to;
    };
    const top0 = this.top;
    if (top0.kind === "ruby-doc") {
      if (text.startsWith("=end")) this.stack.pop();
      return blanks(n);
    }
    if (top0.kind === "heredoc") {
      const body = top0.indented ? text.trimStart() : text;
      if (body.startsWith(top0.id) && !/[\w]/.test(body.charAt(top0.id.length))) {
        this.stack.pop();
        const next = this.heredocs.shift();
        if (next) this.stack.push({ kind: "heredoc", ...next });
        const end = n - body.length + top0.id.length;
        out.push(blanks(end));
        from = end;
        i = end;
      } else {
        return blanks(n);
      }
    }
    while (i < n) {
      const frame = this.top;
      const ch = text[i]!;
      if (frame.kind === "comment") {
        const close = text.indexOf("*/", i);
        if (close === -1) {
          i = n;
          break;
        }
        i = close + 2;
        mask(i);
        this.stack.pop();
        continue;
      }
      if (frame.kind === "string") {
        if (frame.escapes && ch === "\\") {
          i += 2;
          continue;
        }
        if (frame.verbatim && ch === '"' && text[i + 1] === '"') {
          i += 2;
          continue;
        }
        if (frame.triple ? text.startsWith(frame.quote.repeat(3), i) : ch === frame.quote) {
          i += frame.triple ? 3 : 1;
          mask(i);
          this.stack.pop();
          this.last = "x";
          continue;
        }
        if ((frame.interp === "js" && ch === "$" && text[i + 1] === "{") || (frame.interp === "ruby" && ch === "#" && text[i + 1] === "{")) {
          i += 2;
          this.stack.push({ kind: "code", hole: true, depth: 0 });
          continue;
        }
        i += 1;
        continue;
      }
      if (frame.kind === "percent") {
        if (ch === "\\") {
          i += 2;
          continue;
        }
        if (frame.open !== frame.close && ch === frame.open) frame.depth += 1;
        else if (ch === frame.close) {
          if (frame.depth === 0) {
            i += 1;
            mask(i);
            this.stack.pop();
            this.last = "x";
            continue;
          }
          frame.depth -= 1;
        }
        i += 1;
        continue;
      }
      if (frame.kind !== "code") break;
      // Code, at the top level or inside a string hole.
      const masked = frame.hole;
      const flushTo = (to: number): void => (masked ? mask(to) : copy(to));
      const next = text[i + 1];
      if ((this.c && ch === "/" && next === "/") || (this.hash && ch === "#" && !(this.language === "php" && next === "[") && !(this.language === "ruby" && next === "{" && masked))) {
        flushTo(i);
        i = n;
        mask(n);
        break;
      }
      if (this.c && ch === "/" && next === "*") {
        flushTo(i);
        this.stack.push({ kind: "comment" });
        i += 2;
        continue;
      }
      if (this.language === "ruby" && i === 0 && text.startsWith("=begin")) {
        this.stack.push({ kind: "ruby-doc" });
        return blanks(n);
      }
      if (ch === "<" && next === "<" && (this.language === "php" || this.language === "ruby")) {
        const opener = this.language === "php" ? /^<<<\s*(['"]?)([A-Za-z_]\w*)\1/.exec(text.slice(i, i + 80)) : /^<<([~-]?)(['"]?)([A-Za-z_]\w*)\2/.exec(text.slice(i, i + 80));
        if (opener) {
          const id = this.language === "php" ? opener[2]! : opener[3]!;
          const ok = this.language === "php" || opener[2] !== "" || /^[A-Z_][A-Z0-9_]*$/.test(id);
          if (ok) {
            flushTo(i);
            i += opener[0].length;
            mask(i);
            this.heredocs.push({ id, indented: this.language === "php" || opener[1] !== "" });
            continue;
          }
        }
      }
      if ((this.language === "ts" || this.language === "js" || this.language === "ruby") && ch === "/" && next !== "/" && next !== "*" && OPERAND_BEFORE.test(this.last)) {
        const end = regexEnd(text, i);
        if (end !== -1) {
          flushTo(i);
          i = end;
          mask(i);
          this.last = "x";
          continue;
        }
      }
      if (this.language === "ruby" && ch === "%" && OPERAND_BEFORE.test(this.last)) {
        const opener = /^%[qQwWiIrs]?([([{<|!/])/.exec(text.slice(i, i + 3));
        if (opener) {
          const open = opener[1]!;
          flushTo(i);
          i += opener[0].length;
          this.stack.push({ kind: "percent", open, close: PAIRS[open] ?? open, depth: 0 });
          continue;
        }
      }
      const str = this.stringAt(text, i);
      if (str) {
        flushTo(i);
        i += str.skip;
        this.stack.push(str.frame);
        continue;
      }
      if (masked && ch === "{") frame.depth += 1;
      else if (masked && ch === "}") {
        if (frame.depth === 0) {
          i += 1;
          mask(i);
          this.stack.pop();
          continue;
        }
        frame.depth -= 1;
      }
      if (/[\w$]/.test(ch)) {
        let end = i + 1;
        while (end < n && /[\w$?]/.test(text[end]!)) end += 1;
        this.last = text.slice(i, end);
        i = end;
        continue;
      }
      if (ch !== " " && ch !== "\t") this.last = ch;
      i += 1;
    }
    if (this.inside) mask(n);
    else copy(n);
    // A single-line string that did not close stops at the line end rather than swallow the file.
    const top = this.top;
    if (top.kind === "string" && !top.multiline && !top.triple) this.stack.pop();
    if (this.heredocs.length && this.stack.length === 1) this.stack.push({ kind: "heredoc", ...this.heredocs.shift()! });
    return out.join("");
  }

  /** A string opener at `i`: how many characters it takes and the frame it starts. */
  private stringAt(text: string, i: number): { skip: number; frame: Frame } | undefined {
    const ch = text[i]!;
    const language = this.language;
    if (language === "python") {
      if (!/['"rRbBuUfF]/.test(ch)) return undefined;
      if (/[\w$]/.test(text[i - 1] ?? "") && ch !== '"' && ch !== "'") return undefined;
      const prefix = /^([rRbBuUfF]{0,2})(['"])/.exec(text.slice(i, i + 4));
      if (!prefix || (prefix[1] && /[\w]/.test(text[i - 1] ?? ""))) return undefined;
      const quote = prefix[2]!;
      const at = i + prefix[1]!.length;
      const triple = text.startsWith(quote.repeat(3), at);
      return { skip: prefix[1]!.length + (triple ? 3 : 1), frame: { kind: "string", quote, triple, escapes: !prefix[1]!.toLowerCase().includes("r"), multiline: false, interp: "none", verbatim: false } };
    }
    if (ch !== '"' && ch !== "'" && ch !== "`") return undefined;
    if (ch === "`" && language !== "ts" && language !== "js" && language !== "go") return undefined;
    if ((language === "java" || language === "csharp") && ch === '"' && text.startsWith('"""', i)) {
      return { skip: 3, frame: { kind: "string", quote: '"', triple: true, escapes: language === "java", multiline: true, interp: "none", verbatim: false } };
    }
    const before = text.slice(Math.max(0, i - 2), i);
    const verbatim = language === "csharp" && ch === '"' && /@\$?$|\$@$/.test(before);
    const interp: Interp = ch === "`" && (language === "ts" || language === "js") ? "js" : language === "ruby" && ch === '"' ? "ruby" : "none";
    const multiline = ch === "`" || language === "ruby" || language === "php" || verbatim;
    const escapes = !(language === "go" && ch === "`") && !verbatim;
    return { skip: 1, frame: { kind: "string", quote: ch, triple: false, escapes, multiline, interp, verbatim } };
  }
}

/** The file with every string and comment character blanked; offsets and newlines unchanged. */
export function codeOnly(text: string, language: LanguageId): string {
  const lexer = new Lexer(language);
  return splitLines(text)
    .map((line) => lexer.line(line))
    .join("\n");
}

function splitLines(text: string): string[] {
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i += 1) if (lines[i]!.endsWith("\r")) lines[i] = lines[i]!.slice(0, -1);
  return lines;
}

// ---------------------------------------------------------------------------------------------
// Structure: blocks from lexed lines. A chunk is a run of whole lines; `first` is its first line number.

interface Chunk {
  lines: readonly string[];
  code: readonly string[];
  first: number;
  /** The class the chunk sits inside when a stream split inside one. */
  owner?: string;
}

/** Words that look like a method name before "(" but open a statement: never a method header. */
const STATEMENT_WORDS: Readonly<Partial<Record<LanguageId, ReadonlySet<string>>>> = {
  ts: new Set(["if", "for", "while", "switch", "catch", "return", "function", "new", "else", "do", "try", "finally", "throw", "typeof", "await", "yield", "case", "super", "with", "void", "in", "of", "import", "export"]),
  java: new Set(["if", "for", "while", "switch", "catch", "return", "new", "else", "do", "try", "finally", "throw", "synchronized", "assert", "super", "this", "case", "yield"]),
  csharp: new Set(["if", "for", "foreach", "while", "switch", "catch", "return", "new", "else", "do", "try", "finally", "throw", "lock", "using", "fixed", "sizeof", "typeof", "nameof", "base", "this", "case", "await", "checked", "unchecked", "default"]),
};

interface Header {
  at: number; // offset of the header start
  kind: "function" | "class";
  name: string;
  owner?: string;
  /** Offset of the parameter list's "(", or of the body "{" for a header that ends at it. */
  open: number;
  arrow?: boolean;
  braceAtOpen?: boolean;
}

const ANGLE_LANGUAGES = new Set<LanguageId>(["ts", "java", "csharp"]);

/** Headers of one C-like language, found on the code-only text. */
function headersOf(code: string, language: LanguageId): Header[] {
  const out: Header[] = [];
  const words = STATEMENT_WORDS[language === "js" ? "ts" : language];
  const add = (re: RegExp, build: (match: RegExpExecArray) => Header | undefined, statementWords = false): void => {
    re.lastIndex = 0;
    for (let match = re.exec(code); match; match = re.exec(code)) {
      const header = build(match);
      if (header && !(statementWords && words?.has(header.name))) out.push(header);
      if (match[0].length === 0) re.lastIndex += 1;
    }
  };
  /**
   * The same as add for a pattern whose every match lies inside one line and holds a "(": only lines with a "("
   * are tried, each on its own. A line of spaces (a comment, blanked) never matches, and trying one cost the
   * pattern's lazy prefix a scan per split of its spaces.
   */
  const addPerLine = (re: RegExp, build: (match: RegExpExecArray) => Header | undefined, statementWords = false): void => {
    // Global and multiline still: `^` also matches after a \r or \u2028 inside a line, as it does on the whole text.
    const one = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    let start = 0;
    while (start <= code.length) {
      let end = code.indexOf("\n", start);
      if (end === -1) end = code.length;
      const paren = code.indexOf("(", start);
      if (paren !== -1 && paren < end) {
        const line = code.slice(start, end);
        one.lastIndex = 0;
        for (let match = one.exec(line); match; match = one.exec(line)) {
          if (match[0].length === 0) one.lastIndex += 1;
          match.index += start;
          const header = build(match);
          if (header && !(statementWords && words?.has(header.name))) out.push(header);
        }
      } else if (paren === -1) {
        break;
      } else {
        // The next "(" is lines away: go straight to the line that holds it.
        end = code.lastIndexOf("\n", paren);
      }
      start = end + 1;
    }
  };
  const openOf = (match: RegExpExecArray): number => match.index + match[0].length - 1;
  if (language === "ts" || language === "js") {
    add(/\bfunction\b\s*\*?\s*([A-Za-z_$][\w$]*)?\s*(?:<[^>{};]*>)?\s*\(/g, (m) => {
      let name = m[1];
      let owner: string | undefined;
      if (!name) {
        const lineStart = code.lastIndexOf("\n", m.index) + 1;
        const assigned = /([A-Za-z_$][\w$.]*)\s*[:=]\s*(?:async\s+)?$/.exec(code.slice(lineStart, m.index));
        if (!assigned) return undefined;
        const parts = assigned[1]!.split(".");
        name = parts.pop()!;
        if (parts.length) owner = parts.join(".");
      }
      return { at: m.index, kind: "function", name, ...(owner ? { owner } : {}), open: openOf(m) };
    });
    // `(?:\*[ \t]*)?`, not `\*?[ \t]*`: two blank runs side by side made every line of spaces (a comment, blanked)
    // try each split of its spaces, quadratic in the line's length. The matches are the same.
    add(/^[ \t]*(?:(?:public|private|protected|static|async|override|readonly|abstract|declare|get|set|accessor)[ \t]+)*(?:\*[ \t]*)?(#?[A-Za-z_$][\w$]*)[ \t]*(?:<[^>{};]*>)?[ \t]*\(/gm, (m) => ({ at: m.index, kind: "function", name: m[1]!, open: openOf(m) }), true);
    add(/^[ \t]*(?:export[ \t]+)?(?:(?:const|let|var)[ \t]+|(?:(?:public|private|protected|static|readonly)[ \t]+)*)([A-Za-z_$][\w$]*)[ \t]*(?::[^=;\n]+)?=[ \t]*(?:async[ \t]*)?(?:<[^>{};\n]*>[ \t]*)?\(/gm, (m) => ({ at: m.index, kind: "function", name: m[1]!, open: openOf(m), arrow: true }));
    // An arrow function as an object literal property: `deleteToken: async (id: string) => {` (typescript-axios).
    add(/^[ \t]*([A-Za-z_$][\w$]*)[ \t]*:[ \t]*(?:async[ \t]*)?(?:<[^>{};\n]*>[ \t]*)?\(/gm, (m) => ({ at: m.index, kind: "function", name: m[1]!, open: openOf(m), arrow: true }), true);
    add(/\b(?:class|interface|enum|namespace)\s+([A-Za-z_$][\w$]*)/g, (m) => ({ at: m.index, kind: "class", name: m[1]!, open: m.index + m[0].length }));
  } else if (language === "go") {
    add(/^func[ \t]*(?:\([ \t]*(?:[A-Za-z_]\w*[ \t]+)?\*?[ \t]*([\w.]+)(?:\[[^\]\n]*\])?[ \t]*\)[ \t]*)?([A-Za-z_]\w*)[ \t]*(?:\[[^\]\n]*\])?[ \t]*\(/gm, (m) => ({ at: m.index, kind: "function", name: m[2]!, ...(m[1] ? { owner: m[1] } : {}), open: openOf(m) }));
    add(/^type[ \t]+([A-Za-z_]\w*)(?:\[[^\]\n]*\])?[ \t]+(?:struct|interface)[ \t]*\{/gm, (m) => ({ at: m.index, kind: "class", name: m[1]!, open: openOf(m), braceAtOpen: true }));
  } else if (language === "php") {
    add(/\bfunction\s+&?\s*([A-Za-z_]\w*)\s*\(/g, (m) => ({ at: m.index, kind: "function", name: m[1]!, open: openOf(m) }));
    add(/\b(?:class|interface|trait|enum)\s+([A-Za-z_]\w*)/g, (m) => ({ at: m.index, kind: "class", name: m[1]!, open: m.index + m[0].length }));
  } else {
    // java, csharp
    // An anonymous class (`new Callback() {`) is not a method.
    addPerLine(/^[ \t]*(?:[\w.$<>[\],?@ \t]*?[\w>\]?][ \t]+)?([A-Za-z_$][\w$]*)[ \t]*(?:<[^>;{}()\n]*>)?[ \t]*\(/gm, (m) => (/\bnew\s+[\w.$<>]*$/.test(m[0].slice(0, m[0].lastIndexOf(m[1]!) + m[1]!.length)) ? undefined : { at: m.index, kind: "function", name: m[1]!, open: openOf(m) }), true);
    add(/\b(?:class|interface|enum|record|struct)\s+([A-Za-z_]\w*)/g, (m) => ({ at: m.index, kind: "class", name: m[1]!, open: m.index + m[0].length }));
  }
  return out;
}

/** Offset of the bracket that closes the one at `open`, or -1. Counts (), [] and {}. */
function closeOf(code: string, open: number): number {
  let depth = 0;
  for (let at = open; at < code.length; at += 1) {
    const ch = code[at];
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") {
      depth -= 1;
      if (depth === 0) return at;
      if (depth < 0) return -1;
    }
  }
  return -1;
}

function prevSignificant(code: string, at: number, floor: number): { char: string; word: string } {
  let i = at - 1;
  while (i >= floor && /\s/.test(code[i]!)) i -= 1;
  const char = i >= floor ? code[i]! : "";
  let start = i;
  while (start >= floor && /[\w$]/.test(code[start]!)) start -= 1;
  return { char, word: code.slice(start + 1, i + 1) };
}

const TRAILER_LIMIT = 4000;

/** Where the body of a function header is: [open, close] of its braces, or of an arrow's expression. */
function functionBody(code: string, header: Header, language: LanguageId): [number, number] | undefined {
  const paramsClose = closeOf(code, header.open);
  if (paramsClose === -1) return undefined;
  let angle = 0;
  let paren = 0;
  let bracket = 0;
  let arrow = false;
  const limit = Math.min(code.length, paramsClose + TRAILER_LIMIT);
  for (let i = paramsClose + 1; i < limit; i += 1) {
    const ch = code[i]!;
    const flat = angle === 0 && paren === 0 && bracket === 0;
    if (ch === "\n" && flat) {
      const rest = /^\s*(\S)(\w*)/.exec(code.slice(i, i + 200));
      if (!rest) continue;
      const first = rest[1]!;
      const word = first + rest[2]!;
      if (!"{:=|&.?".includes(first) && !/^(throws|where|extends|implements)$/.test(word) && !(language === "go" && first === "(")) return undefined;
      continue;
    }
    if (ch === ";" && flat) return undefined;
    if (ch === "(") paren += 1;
    else if (ch === ")") {
      paren -= 1;
      if (paren < 0) return undefined;
    } else if (ch === "[") bracket += 1;
    else if (ch === "]") {
      bracket -= 1;
      if (bracket < 0) return undefined;
    } else if (ch === "<" && ANGLE_LANGUAGES.has(language) && code[i + 1] !== "=" && code[i + 1] !== "<") angle += 1;
    else if (ch === ">" && angle > 0 && code[i - 1] !== "=" && code[i - 1] !== "-") angle -= 1;
    else if (ch === "=" && code[i + 1] === ">" && flat && (language === "ts" || language === "js")) {
      arrow = true;
      let j = i + 2;
      while (j < code.length && /\s/.test(code[j]!)) j += 1;
      if (code[j] === "{") {
        const close = closeOf(code, j);
        return close === -1 ? undefined : [j, close];
      }
      return [j, expressionEnd(code, j)];
    } else if (ch === "}" && flat) return undefined;
    else if (ch === "{") {
      if (!flat) {
        const close = closeOf(code, i);
        if (close === -1) return undefined;
        i = close;
        continue;
      }
      const prev = prevSignificant(code, i, paramsClose + 1);
      const typeLiteral = (language === "go" && (prev.word === "interface" || prev.word === "struct")) || ((language === "ts" || language === "js") && ":|&,=?".includes(prev.char) && prev.char !== "");
      if (typeLiteral) {
        const close = closeOf(code, i);
        if (close === -1) return undefined;
        i = close;
        continue;
      }
      if (header.arrow && !arrow) return undefined;
      const close = closeOf(code, i);
      return close === -1 ? undefined : [i, close];
    }
  }
  return undefined;
}

/** The end of an arrow function's expression body: a `;`, `,` or closing bracket at depth 0, or a new statement. */
function expressionEnd(code: string, from: number): number {
  let depth = 0;
  for (let i = from; i < code.length; i += 1) {
    const ch = code[i]!;
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (depth === 0) return i - 1;
      depth -= 1;
    } else if ((ch === ";" || ch === ",") && depth === 0) return i;
    else if (ch === "\n" && depth === 0) {
      const rest = /^\s*(\S)/.exec(code.slice(i, i + 200));
      if (rest && !".?:|&+-*/".includes(rest[1]!)) return i - 1;
    }
  }
  return code.length - 1;
}

/** [open, close] of a class body; a third element true when the body runs past the end of the text. */
function classBody(code: string, header: Header, language: LanguageId): [number, number, boolean?] | undefined {
  if (header.braceAtOpen) {
    const close = closeOf(code, header.open);
    return close === -1 ? undefined : [header.open, close];
  }
  let angle = 0;
  let paren = 0;
  const limit = Math.min(code.length, header.open + TRAILER_LIMIT);
  for (let i = header.open; i < limit; i += 1) {
    const ch = code[i]!;
    if ((ch === ";" || ch === "=") && paren === 0 && angle === 0) return undefined;
    if (ch === "(") paren += 1;
    else if (ch === ")") paren -= 1;
    else if (ch === "<" && ANGLE_LANGUAGES.has(language)) angle += 1;
    else if (ch === ">" && angle > 0) angle -= 1;
    else if (ch === "}") return undefined;
    else if (ch === "{") {
      if (paren > 0 || angle > 0) {
        const close = closeOf(code, i);
        if (close === -1) return undefined;
        i = close;
        continue;
      }
      // A class whose closing brace is past the end of a streamed chunk still owns the members after it.
      const close = closeOf(code, i);
      return close === -1 ? [i, code.length - 1, true] : [i, close];
    }
  }
  return undefined;
}

/** Lines above a header that belong to it: decorators and annotations (@x, #[x], [X]). */
function decoratorStart(code: readonly string[], line: number, language: LanguageId): number {
  let start = line;
  const decorator = language === "php" ? /^\s*#\[/ : language === "csharp" ? /^\s*\[/ : /^\s*@/;
  while (start > 0 && decorator.test(code[start - 1]!)) start -= 1;
  return start;
}

interface Span {
  block: Block;
  from: number; // offsets in the chunk's code text
  to: number;
  /** A class cut by the end of a streamed chunk: an owner for the members, never a block of its own. */
  partial?: boolean;
}

const DECLARED = /^\s*(?:export\s+)?(?:default\s+)?(?:(?:const|let|var|static|final|public|private|protected|readonly)\s+)*(?:[\w$.<>[\]]+\s+)?([A-Za-z_$][\w$.]*)\s*(?::[^=\n]*)?:?=(?!=)/;

function cLikeBlocks(chunk: Chunk, language: LanguageId): Block[] {
  const code = chunk.code.join("\n");
  const index = new LineIndex(code);
  const spans: Span[] = [];
  const seen = new Set<number>();
  for (const header of headersOf(code, language)) {
    const body = header.kind === "class" ? classBody(code, header, language) : functionBody(code, header, language);
    if (!body || seen.has(body[0])) continue;
    seen.add(body[0]);
    const headerLine = index.lineOf(header.at);
    const startLine = header.kind === "function" ? decoratorStart(chunk.code, headerLine, language) : headerLine;
    const endLine = index.lineOf(body[1]);
    spans.push({
      block: { kind: header.kind, name: header.name, ...(header.owner ? { owner: header.owner } : {}), startLine: chunk.first + startLine, endLine: chunk.first + endLine, text: chunk.lines.slice(startLine, endLine + 1).join("\n") },
      from: index.startOf(startLine),
      to: body[1],
      ...(body[2] ? { partial: true } : {}),
    });
  }
  spans.sort((a, b) => a.from - b.from || b.to - a.to);
  // Owners: the innermost class that holds a function, else the class the chunk sits in.
  const open: Span[] = [];
  for (const span of spans) {
    while (open.length && open[open.length - 1]!.to < span.from) open.pop();
    if (span.block.kind === "function" && span.block.owner === undefined) {
      let owner: string | undefined;
      for (let k = open.length - 1; k >= 0; k -= 1) {
        if (open[k]!.block.kind === "class") {
          owner = open[k]!.block.name;
          break;
        }
      }
      owner ??= chunk.owner;
      if (owner) span.block.owner = owner;
    }
    open.push(span);
  }
  return [...spans.filter((span) => !span.partial).map((span) => span.block), ...cLikeStatements(chunk, code, index, spans, language)];
}

/** Top-level statements: code outside every function and class block, split at `;` (or a line end in Go) at depth 0. */
function cLikeStatements(chunk: Chunk, code: string, index: LineIndex, spans: readonly Span[], language: LanguageId): Block[] {
  if (chunk.owner) return [];
  const covered: Array<[number, number]> = [];
  for (const span of spans) {
    const last = covered[covered.length - 1];
    if (last && span.from <= last[1]) last[1] = Math.max(last[1], span.to);
    else covered.push([span.from, span.to]);
  }
  const out: Block[] = [];
  const emit = (from: number, to: number): void => {
    const text = code.slice(from, to);
    if (!/\S/.test(text)) return;
    const lead = from + (text.length - text.trimStart().length);
    const startLine = index.lineOf(lead);
    const endLine = index.lineOf(Math.max(lead, to - 1));
    const lines = chunk.lines.slice(startLine, endLine + 1).join("\n");
    const name = DECLARED.exec(chunk.code.slice(startLine, endLine + 1).join("\n"))?.[1] ?? "";
    out.push({ kind: "statement", name, startLine: chunk.first + startLine, endLine: chunk.first + endLine, text: lines });
  };
  let at = 0;
  let k = 0;
  while (at < code.length) {
    const gapEnd = k < covered.length ? covered[k]![0] : code.length;
    let start = at;
    let depth = 0;
    for (let i = at; i < gapEnd; i += 1) {
      const ch = code[i]!;
      if (ch === "(" || ch === "[" || ch === "{") depth += 1;
      else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
      else if (depth === 0 && (ch === ";" || (ch === "\n" && language === "go" && !/[,(+\-*/&|=.{]\s*$/.test(code.slice(Math.max(start, i - 40), i))))) {
        emit(start, i + (ch === ";" ? 1 : 0));
        start = i + 1;
      }
    }
    emit(start, gapEnd);
    if (k >= covered.length) break;
    // Skip the block, and the rest of its line.
    const nl = code.indexOf("\n", covered[k]![1]);
    at = nl === -1 ? code.length : nl + 1;
    k += 1;
  }
  return out;
}

// Python: blocks by indentation over logical lines.

function indentOf(line: string): number {
  let width = 0;
  for (const ch of line) {
    if (ch === " ") width += 1;
    else if (ch === "\t") width += 8 - (width % 8);
    else break;
  }
  return width;
}

/** For each line: does a logical line start there (not inside brackets, a string or after a backslash). */
function logicalStarts(code: readonly string[]): boolean[] {
  const starts: boolean[] = [];
  let depth = 0;
  let backslash = false;
  for (const line of code) {
    starts.push(depth === 0 && !backslash && /\S/.test(line));
    for (const ch of line) {
      if (ch === "(" || ch === "[" || ch === "{") depth += 1;
      else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
    }
    backslash = /\\\s*$/.test(line);
  }
  return starts;
}

const PY_HEADER = /^(\s*)(?:async\s+)?(def|class)\s+([A-Za-z_]\w*)/;

function pythonBlocks(chunk: Chunk): Block[] {
  const { code, lines, first } = chunk;
  const starts = logicalStarts(code);
  const out: Block[] = [];
  interface Open {
    kind: "function" | "class";
    name: string;
    indent: number;
    start: number;
    owner?: string;
    last: number;
  }
  const stack: Open[] = [];
  let stmt: { start: number; last: number } | undefined;
  const close = (open: Open): void => {
    out.push({ kind: open.kind, name: open.name, ...(open.owner ? { owner: open.owner } : {}), startLine: first + open.start, endLine: first + open.last, text: lines.slice(open.start, open.last + 1).join("\n") });
  };
  const closeStatement = (): void => {
    if (!stmt) return;
    const text = lines.slice(stmt.start, stmt.last + 1).join("\n");
    const name = /^([A-Za-z_][\w.]*)\s*(?::[^=\n]*)?=(?!=)/.exec(code[stmt.start]!)?.[1] ?? "";
    out.push({ kind: "statement", name, startLine: first + stmt.start, endLine: first + stmt.last, text });
    stmt = undefined;
  };
  for (let i = 0; i < code.length; i += 1) {
    const line = code[i]!;
    if (!/\S/.test(line)) continue;
    if (!starts[i]) {
      for (const open of stack) open.last = i;
      if (stmt) stmt.last = i;
      continue;
    }
    const indent = indentOf(line);
    while (stack.length && indent <= stack[stack.length - 1]!.indent) close(stack.pop()!);
    for (const open of stack) open.last = i;
    const header = PY_HEADER.exec(line);
    if (header) {
      closeStatement();
      let start = i;
      while (start > 0 && /^\s*@/.test(code[start - 1]!) && indentOf(code[start - 1]!) === indent) start -= 1;
      const parentClass = [...stack].reverse().find((open) => open.kind === "class")?.name ?? (stack.length === 0 ? chunk.owner : undefined);
      stack.push({ kind: header[2] === "class" ? "class" : "function", name: header[3]!, indent, start, ...(parentClass ? { owner: parentClass } : {}), last: i });
      continue;
    }
    if (stack.length === 0 && indent === 0 && !chunk.owner) {
      closeStatement();
      if (/^@/.test(line)) continue;
      stmt = { start: i, last: i };
    } else if (stmt) stmt.last = i;
  }
  closeStatement();
  while (stack.length) close(stack.pop()!);
  return out.sort((a, b) => a.startLine - b.startLine);
}

// Ruby: blocks by keyword depth.

const RUBY_OPENER = /^(?:def|class|module|if|unless|while|until|case|for|begin)$/;

function rubyBlocks(chunk: Chunk): Block[] {
  const { code, lines, first } = chunk;
  const out: Block[] = [];
  interface Open {
    kind: "function" | "class" | "other" | "statement";
    name: string;
    start: number;
    depth: number;
    owner?: string;
  }
  const stack: Open[] = [];
  let depth = 0;
  const ownerOf = (): string | undefined => {
    const names: string[] = [];
    for (const open of stack) if (open.kind === "class") names.push(open.name);
    return names.length ? names.join("::") : chunk.owner;
  };
  const finish = (open: Open, end: number): void => {
    if (open.kind === "other") return;
    out.push({ kind: open.kind, name: open.name, ...(open.owner ? { owner: open.owner } : {}), startLine: first + open.start, endLine: first + end, text: lines.slice(open.start, end + 1).join("\n") });
  };
  for (let i = 0; i < code.length; i += 1) {
    const line = code[i]!;
    if (!/\S/.test(line)) continue;
    const topLevelStart = depth === 0 && !chunk.owner;
    const statements = line.split(";");
    let opened = false;
    for (const statement of statements) {
      const words = statement.match(/(?<![.:\w])[A-Za-z_]\w*[?!]?|[=(]/g) ?? [];
      let atStart = true;
      let loopHead = false;
      for (const word of words) {
        if (word === "=" || word === "(") {
          atStart = true;
          continue;
        }
        if (word === "end") {
          depth -= 1;
          const top = stack[stack.length - 1];
          if (top && top.depth === depth) finish(stack.pop()!, i);
          if (depth < 0) depth = 0;
          atStart = false;
          continue;
        }
        if (word === "do") {
          if (loopHead) loopHead = false;
          else {
            stack.push({ kind: "other", name: "", start: i, depth });
            depth += 1;
          }
          atStart = false;
          continue;
        }
        if (atStart && RUBY_OPENER.test(word)) {
          if (word === "def") {
            const head = /\bdef\s+((?:self\.)?[A-Za-z_]\w*[?!=]?)(\s*\([^)]*\))?\s*(=(?!=))?/.exec(statement);
            if (head?.[3]) break; // endless method: no end
            const owner = ownerOf();
            stack.push({ kind: "function", name: head?.[1]?.replace(/^self\./, "") ?? "", start: i, depth, ...(owner ? { owner } : {}) });
            opened = true;
          } else if (word === "class" || word === "module") {
            const head = /\b(?:class|module)\s+(<<\s*self|[A-Z][\w:]*)/.exec(statement);
            const owner = ownerOf();
            stack.push({ kind: "class", name: head?.[1]?.replace(/^<<\s*/, "") ?? "", start: i, depth, ...(owner ? { owner } : {}) });
            opened = true;
          } else {
            if (word === "while" || word === "until" || word === "for") loopHead = true;
            stack.push({ kind: "other", name: "", start: i, depth });
          }
          depth += 1;
        }
        atStart = false;
      }
    }
    if (topLevelStart && !opened) {
      if (depth === 0) out.push({ kind: "statement", name: /^\s*([A-Za-z_][\w:]*)\s*=(?!=)/.exec(line)?.[1] ?? "", startLine: first + i, endLine: first + i, text: lines[i]! });
    }
  }
  const last = Math.max(0, code.length - 1);
  while (stack.length) finish(stack.pop()!, last);
  return out.sort((a, b) => a.startLine - b.startLine);
}

function blocksOfChunk(chunk: Chunk, language: LanguageId): Block[] {
  if (language === "python") return pythonBlocks(chunk);
  if (language === "ruby") return rubyBlocks(chunk);
  return cLikeBlocks(chunk, language);
}

/** Function, class and top-level statement blocks of a file, in order of their first line (1-based). */
export function splitBlocks(text: string, language: LanguageId): Block[] {
  const lines = splitLines(text);
  const lexer = new Lexer(language);
  const code = lines.map((line) => lexer.line(line));
  return blocksOfChunk({ lines, code, first: 1 }, language).sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine);
}

// ---------------------------------------------------------------------------------------------
// Streaming: lines in, blocks out, split at top-level boundaries so memory stays bounded.

/** Lines held before a stream looks for a boundary to split at. */
export const STREAM_CHUNK_LINES = 4000;

const CLASS_OPEN = /\b(?:class|interface|trait|enum|struct|record|object)\s+([A-Za-z_$][\w$]*)/;

/**
 * Feeds splitBlocks one line at a time. A chunk is split where the code is back at the top level, or
 * at a member boundary inside one class (that class's own block is then not emitted, and its members
 * carry it as owner). `onChunk` gets the blocks of each chunk and the chunk's text.
 */
export class BlockStream {
  private readonly lexer: Lexer;
  private lines: string[] = [];
  private code: string[] = [];
  private first = 1;
  private depth = 0;
  private paren = 0;
  private klass?: { name: string; depth: number };
  private pendingClass?: string;
  private owner?: string;
  private pyClass?: { name: string; indent: number };
  private pyBracket = 0;
  private pyBackslash = false;
  private rubyDepth = 0;
  private rubyClass?: { name: string; depth: number };

  private readonly language: LanguageId;
  private readonly onChunk: (blocks: Block[], text: string, first: number) => void;

  constructor(language: LanguageId, onChunk: (blocks: Block[], text: string, first: number) => void) {
    this.language = language;
    this.onChunk = onChunk;
    this.lexer = new Lexer(language);
  }

  push(line: string): void {
    const raw = line.endsWith("\r") ? line.slice(0, -1) : line;
    const code = this.lexer.line(raw);
    const split = this.lines.length >= STREAM_CHUNK_LINES && this.boundaryBefore(code);
    if (split !== undefined && split !== false) this.flush(split);
    this.lines.push(raw);
    this.code.push(code);
    this.track(code);
  }

  end(): void {
    this.flush(this.owner);
  }

  /** undefined or false: no split here. A string (or "") is the owner the next chunk sits in. */
  private boundaryBefore(code: string): string | false | undefined {
    if (this.lexer.inside && !/\S/.test(code)) return false;
    if (this.language === "python") {
      if (this.pyBracket > 0 || this.pyBackslash || !/\S/.test(code)) return false;
      const indent = indentOf(code);
      const previous = this.code[this.code.length - 1] ?? "";
      if (/^\s*@/.test(previous)) return false;
      if (indent === 0) return "";
      if (this.pyClass && indent === this.pyClass.indent && /^\s*(?:@|def\s|async\s+def\s)/.test(code)) return this.pyClass.name;
      return false;
    }
    if (this.language === "ruby") {
      if (this.rubyDepth === 0) return "";
      if (this.rubyClass && this.rubyDepth === this.rubyClass.depth + 1 && /^\s*def\s/.test(code)) return this.rubyClass.name;
      return false;
    }
    // Only after a line that ends a declaration, so a header is never split from its body.
    let previous = "";
    for (let k = this.code.length - 1; k >= 0 && !previous; k -= 1) previous = this.code[k]!.trim();
    if (this.paren > 0 || !/[;}]$/.test(previous)) return false;
    if (this.depth === 0) return "";
    if (this.klass && this.depth === this.klass.depth + 1) return this.klass.name;
    return false;
  }

  private track(code: string): void {
    if (this.language === "python") {
      if (this.pyBracket === 0 && !this.pyBackslash && /\S/.test(code)) {
        const indent = indentOf(code);
        const header = /^class\s+([A-Za-z_]\w*)/.exec(code);
        if (indent === 0) this.pyClass = header ? { name: header[1]!, indent: -1 } : undefined;
        else if (this.pyClass && this.pyClass.indent === -1) this.pyClass.indent = indent;
      }
      for (const ch of code) {
        if (ch === "(" || ch === "[" || ch === "{") this.pyBracket += 1;
        else if (ch === ")" || ch === "]" || ch === "}") this.pyBracket = Math.max(0, this.pyBracket - 1);
      }
      this.pyBackslash = /\\\s*$/.test(code);
      return;
    }
    if (this.language === "ruby") {
      const head = /^\s*(?:class|module)\s+([A-Z][\w:]*)/.exec(code);
      if (head && this.rubyDepth <= 1) this.rubyClass = { name: head[1]!, depth: this.rubyDepth };
      for (const word of code.match(/(?<![.:\w])(?:def|class|module|do|begin|case|end)\b|^\s*(?:if|unless|while|until|for)\b/g) ?? []) {
        if (word.trim() === "end") this.rubyDepth = Math.max(0, this.rubyDepth - 1);
        else if (!/^\s*def\s+\S+\s*(?:\([^)]*\))?\s*=(?!=)/.test(code) || word !== "def") this.rubyDepth += 1;
      }
      if (this.rubyClass && this.rubyDepth <= this.rubyClass.depth) this.rubyClass = undefined;
      return;
    }
    const head = CLASS_OPEN.exec(code);
    if (head) this.pendingClass = head[1];
    for (const ch of code) {
      if (ch === "(" || ch === "[") this.paren += 1;
      else if (ch === ")" || ch === "]") this.paren = Math.max(0, this.paren - 1);
      else if (ch === "{") {
        if (this.pendingClass && !this.klass) {
          this.klass = { name: this.pendingClass, depth: this.depth };
          this.pendingClass = undefined;
        }
        this.depth += 1;
      } else if (ch === "}") {
        this.depth = Math.max(0, this.depth - 1);
        if (this.klass && this.depth <= this.klass.depth) this.klass = undefined;
      } else if (ch === ";" && this.pendingClass) this.pendingClass = undefined;
    }
  }

  private flush(nextOwner: string | undefined): void {
    if (this.lines.length) {
      const chunk: Chunk = { lines: this.lines, code: this.code, first: this.first, ...(this.owner ? { owner: this.owner } : {}) };
      const blocks = blocksOfChunk(chunk, this.language).sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine);
      this.onChunk(blocks, this.lines.join("\n"), this.first);
    }
    this.first += this.lines.length;
    this.lines = [];
    this.code = [];
    this.owner = nextOwner || undefined;
  }
}
