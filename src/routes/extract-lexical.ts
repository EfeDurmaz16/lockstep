// Tokenizing reader for Go, PHP, Ruby and Java.
//
// These languages have no parser in the dependency tree, so this file reads
// them the careful cheap way: a real tokenizer per language (comments, string
// forms and interpolation are handled exactly), then a small expression reader
// over the tokens of each call's arguments. Anything the expression reader does
// not understand comes back as "not a template", which the shared rules turn
// into an unparsed report instead of a guess.
import type { LanguageId } from "../lang.js";
import { asVerb } from "../match/route.js";
import { holeFromChain } from "./normalize.js";
import type { Candidate, FileExtraction, MethodDecl, ParamEvidence } from "./types.js";

/** The languages this tokenizer reads: a name for a subset of LanguageId, which stays the one exported id type (AR-08). */
type LexLanguage = Extract<LanguageId, "go" | "php" | "ruby" | "java">;

/** A string literal holding a media type ("application/json", 'multipart/form-data; boundary=x'): never a path. */
const MIME_STRING = /^(['"`])(?:application|text|image|audio|video|multipart|font|model|message)\/[A-Za-z0-9.+-]+(?:\s*;[^'"`]*)?\1$/;

/** A PHP string literal holding a namespaced class name ('\Foo\Bar', 'Foo\Bar', "\\Foo\\Bar", '\Foo\Bar[]'): no path has a backslash. */
const PHP_CLASS_STRING = /^(['"])(?:\\{1,2}[A-Za-z_]\w*(?:\\{1,2}[A-Za-z_]\w*)*|[A-Za-z_]\w*(?:\\{1,2}[A-Za-z_]\w*)+)(?:\[\])?\1$/;

type TokenKind = "id" | "str" | "sym" | "num" | "punct";

interface Token {
  kind: TokenKind;
  /** Identifier text, punctuation, or for strings the template with {holes}. */
  text: string;
  line: number;
  offset: number;
  end: number;
}

interface LangConfig {
  lineComments: string[];
  blockComments: boolean;
  /** String concatenation operators besides +. */
  concatDot: boolean;
  /** Member access punctuation. */
  access: string[];
  sprintf: Set<string>;
  keywords: Set<string>;
}

const CONFIG: Record<LexLanguage, LangConfig> = {
  go: {
    lineComments: ["//"],
    blockComments: true,
    concatDot: false,
    access: ["."],
    sprintf: new Set(["Sprintf", "Sprint"]),
    keywords: new Set(["if", "for", "switch", "func", "return", "go", "defer", "select", "range", "else", "case", "var", "const", "type", "map", "chan", "struct", "interface", "package", "import"]),
  },
  php: {
    lineComments: ["//", "#"],
    blockComments: true,
    concatDot: true,
    access: ["->", "::", "?->"],
    sprintf: new Set(["sprintf", "vsprintf"]),
    keywords: new Set(["if", "elseif", "else", "for", "foreach", "while", "switch", "function", "return", "catch", "array", "isset", "empty", "list", "echo", "print", "new", "unset", "match", "fn", "use", "class"]),
  },
  ruby: {
    lineComments: ["#"],
    blockComments: false,
    concatDot: false,
    access: [".", "::", "&."],
    sprintf: new Set(["format", "sprintf"]),
    keywords: new Set(["if", "elsif", "else", "unless", "while", "until", "def", "return", "class", "module", "end", "do", "begin", "rescue", "ensure", "case", "when", "then", "yield", "puts", "print", "require", "require_relative", "raise", "attr_accessor", "attr_reader", "attr_writer", "include", "extend", "and", "or", "not", "in", "p"]),
  },
  java: {
    lineComments: ["//"],
    blockComments: true,
    concatDot: false,
    access: ["."],
    sprintf: new Set(["format", "formatted"]),
    keywords: new Set(["if", "for", "while", "switch", "catch", "return", "new", "throw", "synchronized", "try", "else", "do", "super", "this", "assert", "class", "interface", "enum", "record"]),
  },
};

const PUNCT3 = ["?->", "...", "<=>", "===", "!==", "**=", "<<=", ">>="];
const PUNCT2 = ["->", "::", ":=", "=>", "==", "!=", "<=", ">=", "&&", "||", "+=", "-=", ".=", "&.", "<<", ">>", "++", "--", "??"];

/** Turn PHP and Ruby interpolation inside a double-quoted string into {holes}. */
function interpolate(body: string, language: LexLanguage): string {
  if (language === "ruby") {
    return body.replace(/#\{([^}]*)\}/g, (_, expression: string) => `{${holeFromChain(expression.split(/[^A-Za-z0-9_]+/).filter(Boolean))}}`);
  }
  if (language === "php") {
    return body
      .replace(/\{\$([^}]*)\}/g, (_, expression: string) => `{${holeFromChain(expression.split(/[^A-Za-z0-9_]+/).filter(Boolean))}}`)
      .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, "{$1}")
      .replace(/\$([A-Za-z_][A-Za-z0-9_]*)((?:->[A-Za-z_][A-Za-z0-9_]*)*)/g, (_, name: string, tail: string) => `{${holeFromChain([name, ...tail.split("->").filter(Boolean)])}}`);
  }
  return body;
}

function unescape(body: string): string {
  return body.replace(/\\(.)/gs, (_, ch: string) => (ch === "n" ? "\n" : ch === "t" ? "\t" : ch));
}

export function tokenize(text: string, language: LexLanguage): Token[] {
  const config = CONFIG[language];
  const tokens: Token[] = [];
  let index = 0;
  let line = 1;
  const length = text.length;
  const push = (kind: TokenKind, value: string, start: number, startLine: number): void => {
    tokens.push({ kind, text: value, line: startLine, offset: start, end: index });
  };
  while (index < length) {
    const ch = text[index]!;
    if (ch === "\n") {
      line += 1;
      index += 1;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      index += 1;
      continue;
    }
    if (language === "ruby" && text.startsWith("=begin", index) && (index === 0 || text[index - 1] === "\n")) {
      const close = text.indexOf("\n=end", index);
      const stop = close === -1 ? length : close + 5;
      line += text.slice(index, stop).split("\n").length - 1;
      index = stop;
      continue;
    }
    const lineComment = config.lineComments.find((marker) => text.startsWith(marker, index));
    if (lineComment && !(language === "php" && lineComment === "#" && text[index + 1] === "[")) {
      const close = text.indexOf("\n", index);
      index = close === -1 ? length : close;
      continue;
    }
    if (config.blockComments && text.startsWith("/*", index)) {
      const close = text.indexOf("*/", index + 2);
      const stop = close === -1 ? length : close + 2;
      line += text.slice(index, stop).split("\n").length - 1;
      index = stop;
      continue;
    }
    const start = index;
    const startLine = line;
    if (language === "java" && text.startsWith('"""', index)) {
      const close = text.indexOf('"""', index + 3);
      const stop = close === -1 ? length : close;
      const body = text.slice(index + 3, stop);
      line += body.split("\n").length - 1;
      index = Math.min(length, stop + 3);
      push("str", body.trim(), start, startLine);
      continue;
    }
    if (ch === '"' || ch === "'" || (ch === "`" && language === "go")) {
      // Java and Go character literals are single-quoted; treat them as strings too.
      let cursor = index + 1;
      while (cursor < length && text[cursor] !== ch) {
        if (text[cursor] === "\\" && ch !== "`") cursor += 1;
        if (text[cursor] === "\n") line += 1;
        cursor += 1;
      }
      const body = text.slice(index + 1, cursor);
      index = Math.min(length, cursor + 1);
      const interpolated = ch === '"' ? interpolate(body, language) : body;
      push("str", ch === "`" ? interpolated : unescape(interpolated), start, startLine);
      continue;
    }
    if (language === "ruby" && ch === ":" && /[A-Za-z_]/.test(text[index + 1] ?? "") && text[index - 1] !== ":") {
      let cursor = index + 1;
      while (cursor < length && /[A-Za-z0-9_]/.test(text[cursor]!)) cursor += 1;
      index = cursor;
      push("sym", text.slice(start + 1, cursor), start, startLine);
      continue;
    }
    if (/[A-Za-z_$@]/.test(ch)) {
      let cursor = index + 1;
      while (cursor < length && /[A-Za-z0-9_]/.test(text[cursor]!)) cursor += 1;
      if (language === "ruby" && (text[cursor] === "?" || text[cursor] === "!") && text[cursor + 1] !== "=") cursor += 1;
      index = cursor;
      // $name (PHP), @name and @@name (Ruby) are plain identifiers for our purposes.
      const name = text.slice(start, cursor).replace(/^[$@]+/, "");
      if (name) push("id", name, start, startLine);
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let cursor = index + 1;
      while (cursor < length && /[0-9A-Za-z_.]/.test(text[cursor]!)) cursor += 1;
      index = cursor;
      push("num", text.slice(start, cursor), start, startLine);
      continue;
    }
    const three = PUNCT3.find((mark) => text.startsWith(mark, index));
    const two = three ?? PUNCT2.find((mark) => text.startsWith(mark, index));
    index += two ? two.length : 1;
    push("punct", two ?? ch, start, startLine);
  }
  return tokens;
}

const OPEN: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
const CLOSE = new Set([")", "]", "}"]);

/** Index of the token that closes the bracket opened at `open`, or -1. */
function matching(tokens: Token[], open: number): number {
  let depth = 0;
  for (let index = open; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token.kind !== "punct") continue;
    if (OPEN[token.text]) depth += 1;
    else if (CLOSE.has(token.text)) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** Split [from, to) on top-level commas. */
function splitArgs(tokens: Token[], from: number, to: number): [number, number][] {
  const out: [number, number][] = [];
  let depth = 0;
  let start = from;
  for (let index = from; index < to; index += 1) {
    const token = tokens[index]!;
    if (token.kind !== "punct") continue;
    if (OPEN[token.text]) depth += 1;
    else if (CLOSE.has(token.text)) depth -= 1;
    else if (token.text === "," && depth === 0) {
      out.push([start, index]);
      start = index + 1;
    }
  }
  if (start < to) out.push([start, to]);
  return out;
}

interface FunctionInfo {
  name: string;
  owner?: string;
  params: string[];
  /** Token range of the body, exclusive of braces. */
  from: number;
  to: number;
  nameIndex: number;
}

function findFunctions(tokens: Token[], language: LexLanguage): FunctionInfo[] {
  const config = CONFIG[language];
  const out: FunctionInfo[] = [];
  let owner: string | undefined;
  const paramsOf = (from: number, to: number): string[] =>
    splitArgs(tokens, from, to)
      .map(([start, end]) => {
        const ids: string[] = [];
        for (let index = start; index < end; index += 1) {
          const token = tokens[index]!;
          if (token.kind === "punct" && token.text === "=") break;
          if (token.kind === "id") ids.push(token.text);
        }
        return language === "go" || language === "ruby" ? ids[0] : ids[ids.length - 1];
      })
      .filter((name): name is string => name !== undefined);
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token.kind !== "id") continue;
    if ((token.text === "class" || token.text === "module" || token.text === "interface") && tokens[index + 1]?.kind === "id" && language !== "go") {
      owner = tokens[index + 1]!.text;
      continue;
    }
    if (language === "go" && token.text === "func") {
      let cursor = index + 1;
      let receiver: string | undefined;
      if (tokens[cursor]?.text === "(") {
        const close = matching(tokens, cursor);
        if (close === -1) continue;
        for (let scan = cursor + 1; scan < close; scan += 1) if (tokens[scan]!.kind === "id") receiver = tokens[scan]!.text;
        cursor = close + 1;
      }
      const name = tokens[cursor];
      if (name?.kind !== "id" || tokens[cursor + 1]?.text !== "(") continue;
      const closeParams = matching(tokens, cursor + 1);
      if (closeParams === -1) continue;
      let brace = closeParams + 1;
      while (brace < tokens.length && tokens[brace]!.text !== "{") {
        if (tokens[brace]!.text === "(") brace = matching(tokens, brace);
        if (brace === -1) break;
        brace += 1;
      }
      const end = brace === -1 ? -1 : matching(tokens, brace);
      if (end === -1) continue;
      out.push({ name: name.text, ...(receiver ? { owner: receiver } : {}), params: paramsOf(cursor + 2, closeParams), from: brace + 1, to: end, nameIndex: cursor });
      continue;
    }
    if (language === "php" && token.text === "function" && tokens[index + 1]?.kind === "id" && tokens[index + 2]?.text === "(") {
      const closeParams = matching(tokens, index + 2);
      let brace = closeParams + 1;
      while (brace < tokens.length && tokens[brace]!.text !== "{" && tokens[brace]!.text !== ";") brace += 1;
      const end = tokens[brace]?.text === "{" ? matching(tokens, brace) : -1;
      if (closeParams === -1 || end === -1) continue;
      out.push({ name: tokens[index + 1]!.text, ...(owner ? { owner } : {}), params: paramsOf(index + 3, closeParams), from: brace + 1, to: end, nameIndex: index + 1 });
      continue;
    }
    if (language === "ruby" && token.text === "def") {
      let cursor = index + 1;
      if (tokens[cursor]?.text === "self" && tokens[cursor + 1]?.text === ".") cursor += 2;
      const name = tokens[cursor];
      if (name?.kind !== "id") continue;
      let params: string[] = [];
      let from = cursor + 1;
      if (tokens[cursor + 1]?.text === "(" ) {
        const close = matching(tokens, cursor + 1);
        if (close !== -1) {
          params = paramsOf(cursor + 2, close);
          from = close + 1;
        }
      } else {
        // def name a, b = nil  (no parentheses): parameters run to the end of the line.
        let end = cursor + 1;
        while (end < tokens.length && tokens[end]!.line === name.line) end += 1;
        params = paramsOf(cursor + 1, end);
        from = end;
      }
      let to = from;
      while (to < tokens.length && !(tokens[to]!.kind === "id" && tokens[to]!.text === "def")) to += 1;
      out.push({ name: name.text, ...(owner ? { owner } : {}), params, from, to, nameIndex: cursor });
      continue;
    }
    if (language === "java" && tokens[index + 1]?.text === "(" && !config.keywords.has(token.text)) {
      const previous = tokens[index - 1];
      const typed = previous && (previous.kind === "id" || previous.text === ">" || previous.text === "]") && !config.keywords.has(previous.text);
      if (!typed) continue;
      const closeParams = matching(tokens, index + 1);
      if (closeParams === -1) continue;
      let brace = closeParams + 1;
      if (tokens[brace]?.text === "throws") {
        while (brace < tokens.length && tokens[brace]!.text !== "{" && tokens[brace]!.text !== ";") brace += 1;
      }
      if (tokens[brace]?.text !== "{") continue;
      const end = matching(tokens, brace);
      if (end === -1) continue;
      out.push({ name: token.text, ...(owner ? { owner } : {}), params: paramsOf(index + 2, closeParams), from: brace + 1, to: end, nameIndex: index });
    }
  }
  return out;
}

const OPTION_KEYS = new Set(["json", "form_params", "multipart", "headers", "query", "body", "params"]);
const VERB_CONSTANT = /^(?:METHOD_|Method|HTTP_|Http)?(GET|POST|PUT|PATCH|DELETE|HEAD|Get|Post|Put|Patch|Delete|Head)$/;

export function extractLexicalFile(file: string, text: string, language: LexLanguage): FileExtraction {
  const config = CONFIG[language];
  const tokens = tokenize(text, language);
  const functions = findFunctions(tokens, language);
  const declarationNames = new Set(functions.map((fn) => fn.nameIndex));
  const candidates: Candidate[] = [];

  const functionAt = (index: number): FunctionInfo | undefined => {
    let best: FunctionInfo | undefined;
    for (const fn of functions) {
      if (index >= fn.from && index < fn.to && (!best || fn.from > best.from)) best = fn;
    }
    return best;
  };

  const isAccess = (token: Token | undefined): boolean => token?.kind === "punct" && config.access.includes(token.text);
  const isConcat = (token: Token | undefined): boolean => token?.kind === "punct" && (token.text === "+" || (config.concatDot && token.text === "."));
  const sourceOf = (from: number, to: number): string => (from < to ? text.slice(tokens[from]!.offset, tokens[to - 1]!.end) : "");

  /** First assignment to `name` inside the function, before the call. Returns the token range of its right side. */
  const assignmentOf = (name: string, fn: FunctionInfo | undefined, before: number): [number, number] | undefined => {
    if (!fn) return undefined;
    let found: [number, number] | undefined;
    for (let index = fn.from; index < Math.min(fn.to, before); index += 1) {
      const token = tokens[index]!;
      const next = tokens[index + 1];
      if (token.kind !== "id" || token.text !== name || next?.kind !== "punct" || (next.text !== "=" && next.text !== ":=")) continue;
      if (isAccess(tokens[index - 1])) continue;
      let end = index + 2;
      let depth = 0;
      const startLine = tokens[end]?.line ?? token.line;
      let lastLine = startLine;
      while (end < fn.to) {
        const current = tokens[end]!;
        if (current.kind === "punct") {
          if (OPEN[current.text]) depth += 1;
          else if (CLOSE.has(current.text)) {
            if (depth === 0) break;
            depth -= 1;
          } else if (current.text === ";" && depth === 0) break;
        }
        // Go and Ruby end a statement at the line break unless an operator carries it over.
        if (depth === 0 && current.line !== lastLine && (language === "go" || language === "ruby")) {
          const previous = tokens[end - 1]!;
          if (!(previous.kind === "punct" && /^[+.,(\\]$/.test(previous.text)) && !isConcat(current)) break;
        }
        lastLine = current.line;
        end += 1;
      }
      found = [index + 2, end];
    }
    return found;
  };

  /** Reduce a token range to a path template. undefined means "not a string template I can read". */
  const template = (from: number, to: number, fn: FunctionInfo | undefined, at: number, depth = 0): string | undefined => {
    if (depth > 4 || from >= to) return undefined;
    let out = "";
    let literalSeen = false;
    let cursor = from;
    let expectTerm = true;
    while (cursor < to) {
      const token = tokens[cursor]!;
      if (!expectTerm) {
        if (!isConcat(token)) return undefined;
        expectTerm = true;
        cursor += 1;
        continue;
      }
      expectTerm = false;
      if (token.kind === "str") {
        out += token.text;
        literalSeen = true;
        cursor += 1;
        // "x/%s" % id (Ruby) and "x".formatted(id) (Java) are rare; leave the format verbs in place.
        continue;
      }
      if (token.kind === "num") {
        out += token.text;
        cursor += 1;
        continue;
      }
      if (token.kind === "punct" && token.text === "(") {
        const close = matching(tokens, cursor);
        if (close === -1 || close >= to) return undefined;
        const inner = template(cursor + 1, close, fn, at, depth + 1);
        if (inner === undefined) return undefined;
        out += inner;
        literalSeen = true;
        cursor = close + 1;
        continue;
      }
      if (token.kind !== "id") return undefined;
      // An access chain, optionally ending in a call: a.b.c, a->b(c), pkg.Func(x, y)
      const chain: string[] = [token.text];
      cursor += 1;
      let callArgs: [number, number][] | undefined;
      for (;;) {
        if (isAccess(tokens[cursor]) && tokens[cursor + 1]?.kind === "id" && cursor + 1 < to) {
          // In PHP "." is concatenation, never access, so this branch is safe there.
          chain.push(tokens[cursor + 1]!.text);
          cursor += 2;
          continue;
        }
        if (tokens[cursor]?.text === "(" && cursor < to) {
          const close = matching(tokens, cursor);
          if (close === -1 || close >= to) return undefined;
          callArgs = splitArgs(tokens, cursor + 1, close);
          cursor = close + 1;
          // Method chained on a call result: String.valueOf(id).trim()
          if (isAccess(tokens[cursor]) && tokens[cursor + 1]?.kind === "id" && cursor + 1 < to) {
            cursor += 2;
            if (tokens[cursor]?.text === "(") {
              const next = matching(tokens, cursor);
              if (next === -1 || next >= to) return undefined;
              cursor = next + 1;
            }
          }
          break;
        }
        if (tokens[cursor]?.text === "[" && cursor < to) {
          const close = matching(tokens, cursor);
          if (close === -1 || close >= to) return undefined;
          const key = tokens[cursor + 1];
          if (key?.kind === "str" && close === cursor + 2) chain.push(key.text);
          cursor = close + 1;
          continue;
        }
        break;
      }
      const last = chain[chain.length - 1]!;
      if (callArgs) {
        if (config.sprintf.has(last) && callArgs[0]) {
          const format = template(callArgs[0][0], callArgs[0][1], fn, at, depth + 1);
          if (format === undefined) return undefined;
          let argument = 0;
          out += format.replace(/%[-+0-9.#]*[a-zA-Z]/g, () => {
            argument += 1;
            const range = callArgs![argument];
            return `{${range ? holeOf(range[0], range[1]) : "param"}}`;
          });
          literalSeen = true;
          continue;
        }
        const firstArg = callArgs[0];
        out += `{${firstArg ? holeOf(firstArg[0], firstArg[1]) : holeFromChain(chain.length > 1 ? chain.slice(0, -1) : chain)}}`;
        continue;
      }
      if (chain.length === 1) {
        const assigned = assignmentOf(last, fn, at);
        if (assigned) {
          const inner = template(assigned[0], assigned[1], fn, assigned[0], depth + 1);
          if (inner !== undefined) {
            out += inner;
            literalSeen = true;
            continue;
          }
        }
      }
      out += `{${holeFromChain(chain)}}`;
    }
    if (expectTerm) return undefined;
    return literalSeen ? out : undefined;
  };

  const holeOf = (from: number, to: number): string => {
    const ids: string[] = [];
    for (let index = from; index < to; index += 1) {
      const token = tokens[index]!;
      if (token.kind === "id") ids.push(token.text);
      if (token.kind === "punct" && token.text === "(" && ids.length > 0) {
        // Nested call: name the hole after its first argument.
        const close = matching(tokens, index);
        if (close !== -1 && close <= to && close > index + 1) return holeOf(index + 1, splitArgs(tokens, index + 1, close)[0]?.[1] ?? close);
      }
    }
    return holeFromChain(ids);
  };

  /** Map and array literal keys inside a token range: 'k' => v, "k": v, k: v (Ruby). */
  const literalKeys = (from: number, to: number): string[] => {
    const keys: string[] = [];
    for (let index = from; index < to - 1; index += 1) {
      const token = tokens[index]!;
      const next = tokens[index + 1]!;
      if ((token.kind === "str" || token.kind === "sym") && next.kind === "punct" && (next.text === "=>" || next.text === ":")) keys.push(token.text);
      if (language === "ruby" && token.kind === "id" && next.kind === "punct" && next.text === ":" && tokens[index + 2]?.text !== ":" && !isAccess(tokens[index - 1])) keys.push(token.text);
    }
    // Guzzle and Faraday wrap the payload in an options key; the wrapper is not a parameter.
    return keys.length > 1 ? keys.filter((key) => !OPTION_KEYS.has(key)) : keys;
  };

  /** Keys written into a named map anywhere in the function: m["k"] = v, m.put("k", v), m.Set("k", v). */
  const scopeKeys = (name: string, fn: FunctionInfo | undefined): string[] => {
    if (!fn) return [];
    const keys: string[] = [];
    for (let index = fn.from; index < fn.to - 2; index += 1) {
      const token = tokens[index]!;
      if (token.kind !== "id" || token.text !== name) continue;
      const next = tokens[index + 1]!;
      if (next.text === "[" && tokens[index + 2]?.kind === "str" && tokens[index + 3]?.text === "]" && tokens[index + 4]?.text === "=") keys.push(tokens[index + 2]!.text);
      if (isAccess(next) && /^(put|set|add|append|Set|Add|addParameter|addQueryParameter|addFormDataPart|putString|accumulate)$/.test(tokens[index + 2]?.text ?? "") && tokens[index + 3]?.text === "(") {
        const key = tokens[index + 4];
        if (key?.kind === "str") keys.push(key.text);
        // params.add(new BasicNameValuePair("k", v))
        else {
          const close = matching(tokens, index + 3);
          for (let scan = index + 4; scan < close; scan += 1) {
            if (tokens[scan]!.kind === "str") {
              keys.push(tokens[scan]!.text);
              break;
            }
          }
        }
      }
    }
    return keys;
  };

  /**
   * A server route registration, not a client call: Rails `post "/x", to: "c#a"`, Sinatra
   * `get "/x" do`, an inline handler (Go `func(w, r)`, PHP `function () {}`, Java `(req) -> ...`).
   */
  const isHandler = (args: [number, number][], after: number): boolean => {
    if (language === "ruby" && tokens[after]?.kind === "id" && tokens[after]!.text === "do") return true;
    for (const [from, to] of args.slice(1)) {
      const head = tokens[from];
      if (language === "ruby" && head && (head.kind === "id" || head.kind === "sym") && /^(to|as|controller|action|via|on)$/.test(head.text) && tokens[from + 1]?.text === ":") return true;
      if (language === "ruby" && head?.kind === "sym" && /^(to|as|controller|action|via)$/.test(head.text) && tokens[from + 1]?.text === "=>") return true;
      if ((language === "go" && head?.text === "func") || (language === "php" && (head?.text === "function" || head?.text === "fn"))) return true;
      if (language === "java" && tokens.slice(from, to).some((token) => token.kind === "punct" && token.text === "->")) return true;
    }
    return false;
  };

  const emit = (calleeIndex: number, args: [number, number][], endLine: number, after = -1): void => {
    const callee = tokens[calleeIndex]!.text;
    const fn = functionAt(calleeIndex);
    let receiver: string | undefined;
    if (isAccess(tokens[calleeIndex - 1])) {
      const before = tokens[calleeIndex - 2];
      if (before?.kind === "id") receiver = before.text;
    }
    let verbLiteral: string | undefined;
    const isVerbArg = (from: number, to: number): string | undefined => {
      if (to - from === 1) {
        const token = tokens[from]!;
        if (token.kind === "str" && asVerb(token.text)) return token.text;
        if (token.kind === "sym" && asVerb(token.text)) return token.text;
      }
      const last = tokens[to - 1];
      if (to - from >= 3 && last?.kind === "id" && isAccess(tokens[to - 2])) {
        const match = VERB_CONSTANT.exec(last.text);
        if (match && /method|http|request|verb/i.test(sourceOf(from, to))) return match[1];
      }
      return undefined;
    };
    for (const [from, to] of args) verbLiteral = verbLiteral ?? isVerbArg(from, to);
    // "post" in Resend::Request.new(path, body, "post"): trusted later only on a transport name.
    const verbLoose = verbLiteral !== undefined && verbLiteral !== verbLiteral.toUpperCase() && !args.some(([from, to]) => to - from === 1 && tokens[from]!.kind === "sym");
    // Net::HTTP::Get.new(path): the verb is the class the constructor belongs to.
    if (!verbLiteral && callee === "new" && receiver && asVerb(receiver) && /HTTP/.test(tokens[calleeIndex - 4]?.text ?? "")) verbLiteral = receiver;
    let rawPath: string | undefined;
    let pathIndex = -1;
    for (let index = 0; index < args.length; index += 1) {
      const [from, to] = args[index]!;
      if (isVerbArg(from, to)) continue;
      // A PHP string naming a class ('\DocuSign\eSign\Model\NewAccountSummary', the response type Swagger Codegen
      // passes to callApi after the path) is never the path, though it reads as one word once its backslashes go.
      if (language === "php" && to - from === 1 && tokens[from]!.kind === "str" && PHP_CLASS_STRING.test(sourceOf(from, to))) continue;
      // A content type handed next to the path (checkout-sdk-go buildRequest(ctx, verb, path, auth, "application/json",
      // body)) is never the path: it read GET /application/json in a judged source.
      if (to - from === 1 && tokens[from]!.kind === "str" && MIME_STRING.test(sourceOf(from, to))) continue;
      const resolved = template(from, to, fn, calleeIndex);
      if (resolved !== undefined) {
        rawPath = resolved;
        pathIndex = index;
        break;
      }
    }
    const firstRange = args.find(([from, to]) => !isVerbArg(from, to)) ?? args[0];
    if (!firstRange) return;
    const firstToken = tokens[firstRange[0]]!;
    const single = firstRange[1] - firstRange[0] === 1 && firstToken.kind === "id";
    // A local built before the call (Go `r := newHTTPRequest(url)` then `makeGetRequest(ctx, r)`,
    // PHP `$payload = Payload::list('emails')`) carries the request: the call is not a pass-through.
    const localArg = args
      .filter(([from, to]) => to - from === 1 && tokens[from]!.kind === "id" && !isVerbArg(from, to))
      .map(([from]) => ({ name: tokens[from]!.text, assigned: assignmentOf(tokens[from]!.text, fn, calleeIndex) }))
      .filter((entry) => entry.assigned !== undefined)
      // For the report, the local that holds the path or the request says more than ctx or opts.
      .sort((a, b) => Number(/path|url|uri|endpoint|req|payload/i.test(b.name)) - Number(/path|url|uri|endpoint|req|payload/i.test(a.name)))[0];
    const pathFromParam = rawPath === undefined && single && localArg === undefined && (fn?.params.includes(firstToken.text) ?? false) && assignmentOf(firstToken.text, fn, calleeIndex) === undefined;
    const payload: string[] = [];
    let evidence: ParamEvidence = "literal";
    let open = false;
    if (rawPath !== undefined) {
      args.forEach(([from, to], index) => {
        if (index === pathIndex || isVerbArg(from, to)) return;
        const keys = literalKeys(from, to);
        if (keys.length) {
          payload.push(...keys);
          return;
        }
        const token = tokens[from]!;
        if (to - from === 1 && token.kind === "id") {
          if (/^(null|nil|true|false|NULL|None)$/.test(token.text)) return;
          const assigned = assignmentOf(token.text, fn, calleeIndex);
          const fromLiteral = assigned ? literalKeys(assigned[0], assigned[1]) : [];
          const fromScope = scopeKeys(token.text, fn);
          if (fromLiteral.length + fromScope.length > 0) {
            payload.push(...fromLiteral, ...fromScope);
            if (fromScope.length) evidence = "scope";
          } else open = true;
          return;
        }
        if (!(to - from === 1 && (token.kind === "str" || token.kind === "num"))) open = true;
      });
    }
    void endLine;
    candidates.push({
      file,
      line: tokens[calleeIndex]!.line,
      language,
      callee,
      ...(receiver ? { receiver } : {}),
      method: fn ? (fn.owner ? `${fn.owner}.${fn.name}` : fn.name) : "<file>",
      ...(verbLiteral ? { verbLiteral } : {}),
      ...(verbLoose ? { verbLoose: true } : {}),
      ...(verbLiteral && args.every(([from, to]) => isVerbArg(from, to)) ? { verbOnly: true } : {}),
      ...(rawPath !== undefined ? { rawPath } : {}),
      ...(pathFromParam ? { pathFromParam: true } : {}),
      pathArgText: rawPath === undefined && localArg?.assigned ? `${localArg.name} = ${sourceOf(localArg.assigned[0], localArg.assigned[1])}` : sourceOf(firstRange[0], firstRange[1]),
      payload,
      paramsEvidence: evidence,
      paramsOpen: open,
      ...(/form/i.test(callee) ? { encoding: "form" as const } : {}),
      ...(isHandler(args, after) ? { handlerArg: true } : {}),
    });
  };

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token.kind !== "id" || declarationNames.has(index) || config.keywords.has(token.text)) continue;
    const next = tokens[index + 1];
    if (!next) continue;
    if (next.kind === "punct" && next.text === "(") {
      // Skip Java and Go declarations that findFunctions did not record (interfaces, abstract methods).
      if (tokens[index - 1]?.kind === "id" && (tokens[index - 1]!.text === "function" || tokens[index - 1]!.text === "func" || tokens[index - 1]!.text === "def")) continue;
      const close = matching(tokens, index + 1);
      if (close === -1 || close === index + 2) continue;
      emit(index, splitArgs(tokens, index + 2, close), tokens[close]!.line, close + 1);
      continue;
    }
    // Ruby calls without parentheses: get "/users", params
    if (language === "ruby" && (next.kind === "str" || next.kind === "sym") && next.line === token.line && tokens[index - 1]?.text !== "def") {
      let end = index + 1;
      let depth = 0;
      while (end < tokens.length) {
        const current = tokens[end]!;
        if (current.kind === "punct" && OPEN[current.text]) depth += 1;
        if (current.kind === "punct" && CLOSE.has(current.text)) {
          if (depth === 0) break;
          depth -= 1;
        }
        if (depth === 0 && current.line !== tokens[end - 1]!.line && tokens[end - 1]!.text !== ",") break;
        if (depth === 0 && current.kind === "id" && (current.text === "do" || current.text === "if" || current.text === "unless")) break;
        end += 1;
      }
      emit(index, splitArgs(tokens, index + 1, end), token.line, end);
    }
  }
  return { candidates, errors: [], methods: publicMethods(tokens, functions, language, file) };
}

const MODIFIERS = new Set(["public", "private", "protected", "static", "final", "abstract", "synchronized", "native", "default", "readonly", "override"]);

/** Whether a declared function is part of the public surface, by each language's own rule. */
function isPublic(tokens: Token[], fn: FunctionInfo, language: LexLanguage): boolean {
  if (fn.name.startsWith("_")) return false;
  if (language === "go") return /^[A-Z]/.test(fn.name);
  if (language === "php" || language === "java") {
    // Walk back over modifiers and the return type to the start of the declaration.
    let modifiers = 0;
    for (let index = fn.nameIndex - 1; index >= 0 && fn.nameIndex - index < 12; index -= 1) {
      const token = tokens[index]!;
      if (token.kind === "punct" && (token.text === ";" || token.text === "{" || token.text === "}")) break;
      if (token.kind === "id" && (token.text === "private" || token.text === "protected")) return false;
      if (token.kind === "id" && token.text === "public") return true;
      if (token.kind === "id" && MODIFIERS.has(token.text)) modifiers += 1;
    }
    // PHP functions with no visibility keyword are public; Java's package-private ones are not.
    void modifiers;
    return language === "php";
  }
  // Ruby: a bare `private` or `protected` line hides every def after it in the same class body.
  if (["initialize", "method_missing", "respond_to_missing?"].includes(fn.name)) return false;
  for (let index = fn.nameIndex - 1; index >= 0; index -= 1) {
    const token = tokens[index]!;
    if (token.kind !== "id") continue;
    if (token.text === "class" || token.text === "module") return true;
    if (token.text === "private" || token.text === "protected" || token.text === "public") {
      const alone = tokens[index - 1]?.line !== token.line && tokens[index + 1]?.line !== token.line;
      const inline = tokens[index + 1]?.text === "def" && index + 1 === fn.nameIndex - 1;
      if (alone || inline) return token.text === "public";
    }
  }
  return true;
}

function publicMethods(tokens: Token[], functions: FunctionInfo[], language: LexLanguage, file: string): MethodDecl[] {
  const config = CONFIG[language];
  const out: MethodDecl[] = [];
  for (const fn of functions) {
    if (!isPublic(tokens, fn, language)) continue;
    const selfCalls = new Set<string>();
    let hasCall = false;
    for (let index = fn.from; index < fn.to; index += 1) {
      const token = tokens[index]!;
      if (token.kind !== "id" || config.keywords.has(token.text)) continue;
      const next = tokens[index + 1];
      const previous = tokens[index - 1];
      const accessed = previous?.kind === "punct" && config.access.includes(previous.text);
      // Ruby calls need no parentheses, so a method called through a dot counts as a call too.
      const call = next?.text === "(" || (language === "ruby" && accessed);
      if (!call) continue;
      hasCall = true;
      // Go receivers have any name (s.CreateWithContext), so every method-style call is a candidate;
      // coverage only counts it when the same type declares a reached method by that name.
      selfCalls.add(token.text);
    }
    out.push({ file, line: tokens[fn.nameIndex]!.line, method: fn.owner ? `${fn.owner}.${fn.name}` : fn.name, selfCalls: [...selfCalls], hasCall, language });
  }
  return out;
}
