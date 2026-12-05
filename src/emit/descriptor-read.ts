/**
 * Read rendered operation descriptors back into data (design-pr6 5.8, gate G6-17). Each language's literal is read
 * with a small reader written here, independently of the writers in src/codegen/writers, so a writer that drops,
 * renames or changes a value shows up when the result is compared with descriptorJson. The readers know the literal
 * grammar of each language and nothing of the descriptor's fields, except the three fields the Go writer splits
 * (response, auth, deprecated) and the dispatch maps, which are joined back here.
 *
 * Pure: text in, data out. `lockstep vectors descriptors` walks a kit's files and calls these.
 */
import type { SdkTarget } from "./contract.js";

export type DescriptorJsonValue = string | number | boolean | null | DescriptorJsonValue[] | { [key: string]: DescriptorJsonValue };

type Token = { kind: "string" | "number" | "ident" | "punct"; text: string };

function unquote(body: string): string {
  let out = "";
  for (let index = 0; index < body.length; index += 1) {
    const ch = body[index]!;
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = body[++index]!;
    const simple: Record<string, string> = { "\"": "\"", "\\": "\\", "/": "/", n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };
    if (next in simple) out += simple[next];
    else if (next === "x") {
      out += String.fromCharCode(Number.parseInt(body.slice(index + 1, index + 3), 16));
      index += 2;
    } else if (next === "u") {
      out += String.fromCharCode(Number.parseInt(body.slice(index + 1, index + 5), 16));
      index += 4;
    } else if (next === "U") {
      out += String.fromCodePoint(Number.parseInt(body.slice(index + 1, index + 9), 16));
      index += 8;
    } else throw new Error(`unknown escape \\${next}`);
  }
  return out;
}

/** Tokens of one literal: double-quoted strings, numbers, words (dots kept, so `runtime.Ptr` is one word), punctuation. */
function tokenize(text: string, comment: "//" | "#"): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < text.length) {
    const ch = text[index]!;
    if (/\s/.test(ch)) index += 1;
    else if (text.startsWith(comment, index)) index = text.includes("\n", index) ? text.indexOf("\n", index) : text.length;
    else if (ch === "\"") {
      let end = index + 1;
      while (end < text.length && text[end] !== "\"") end += text[end] === "\\" ? 2 : 1;
      if (end >= text.length) throw new Error("unterminated string");
      tokens.push({ kind: "string", text: unquote(text.slice(index + 1, end)) });
      index = end + 1;
    } else if (/[-0-9]/.test(ch)) {
      const match = /^-?[0-9]+(\.[0-9]+)?([eE][-+]?[0-9]+)?/.exec(text.slice(index));
      if (!match) throw new Error(`bad number at ${text.slice(index, index + 10)}`);
      tokens.push({ kind: "number", text: match[0] });
      index += match[0].length;
    } else if (/[A-Za-z_$]/.test(ch)) {
      const match = /^[A-Za-z_$][A-Za-z0-9_$.]*/.exec(text.slice(index))!;
      tokens.push({ kind: "ident", text: match[0] });
      index += match[0].length;
    } else {
      tokens.push({ kind: "punct", text: ch });
      index += 1;
    }
  }
  return tokens;
}

class Reader {
  private at = 0;
  constructor(private readonly tokens: Token[]) {}
  peek(offset = 0): Token | undefined {
    return this.tokens[this.at + offset];
  }
  take(text?: string): Token {
    const token = this.tokens[this.at++];
    if (!token || (text !== undefined && token.text !== text)) throw new Error(`expected ${text ?? "a token"}, got ${token?.text ?? "the end"}`);
    return token;
  }
  is(text: string): boolean {
    return this.peek()?.text === text && this.peek()?.kind === "punct";
  }
  done(): boolean {
    return this.at >= this.tokens.length;
  }
}

/** TypeScript and Python object literals: the same grammar with different words for true, false and null. */
function readData(reader: Reader, words: Record<string, DescriptorJsonValue>): DescriptorJsonValue {
  const token = reader.take();
  if (token.kind === "string") return token.text;
  if (token.kind === "number") return Number(token.text);
  if (token.kind === "ident") {
    if (!(token.text in words)) throw new Error(`unexpected word ${token.text}`);
    return words[token.text]!;
  }
  if (token.text === "[") {
    const out: DescriptorJsonValue[] = [];
    while (!reader.is("]")) {
      out.push(readData(reader, words));
      if (!reader.is("]")) reader.take(",");
    }
    reader.take("]");
    return out;
  }
  if (token.text === "{") {
    const out: { [key: string]: DescriptorJsonValue } = {};
    while (!reader.is("}")) {
      const key = reader.take();
      if (key.kind !== "string" && key.kind !== "ident") throw new Error(`bad key ${key.text}`);
      reader.take(":");
      out[key.text] = readData(reader, words);
      if (!reader.is("}")) reader.take(",");
    }
    reader.take("}");
    return out;
  }
  throw new Error(`unexpected ${token.text}`);
}

const TS_WORDS = { true: true, false: false, null: null };
const PY_WORDS = { True: true, False: false, None: null };

/** The TypeScript literal of `const NAME = <literal> as const satisfies OperationDescriptor;`. */
export function readTsDescriptor(literal: string): DescriptorJsonValue {
  const reader = new Reader(tokenize(literal, "//"));
  const value = readData(reader, TS_WORDS);
  if (!reader.done()) throw new Error(`text after the literal: ${reader.peek()?.text}`);
  return value;
}

/** The Python literal of `NAME: OperationDescriptor = <literal>`. */
export function readPyDescriptor(literal: string): DescriptorJsonValue {
  const reader = new Reader(tokenize(literal, "#"));
  const value = readData(reader, PY_WORDS);
  if (!reader.done()) throw new Error(`text after the literal: ${reader.peek()?.text}`);
  return value;
}

// Go: a typed composite literal, read into a tree, then mapped back to descriptor data.

type GoNode = { lit: DescriptorJsonValue } | { call: string; arg: GoNode } | { type: string; items: { key?: string; value: GoNode }[] };

function readGoValue(reader: Reader): GoNode {
  if (reader.is("&")) reader.take("&");
  let type = "";
  for (;;) {
    if (reader.is("[")) {
      reader.take("[");
      reader.take("]");
      type += "[]";
    } else if (reader.peek()?.text === "map") {
      reader.take();
      reader.take("[");
      type += `map[${reader.take().text}]`;
      reader.take("]");
    } else break;
  }
  if (!reader.is("{")) {
    const token = reader.take();
    if (token.kind === "string") return { lit: token.text };
    if (token.kind === "number") return { lit: Number(token.text) };
    if (token.text === "true" || token.text === "false") return { lit: token.text === "true" };
    if (token.text === "nil") return { lit: null };
    if (reader.is("(")) {
      reader.take("(");
      const arg = readGoValue(reader);
      reader.take(")");
      return { call: token.text, arg };
    }
    type += token.text;
  }
  reader.take("{");
  const items: { key?: string; value: GoNode }[] = [];
  while (!reader.is("}")) {
    const next = reader.peek(1);
    if (next?.text === ":" && next.kind === "punct") {
      const key = reader.take().text;
      reader.take(":");
      items.push({ key, value: readGoValue(reader) });
    } else items.push({ value: readGoValue(reader) });
    if (!reader.is("}")) reader.take(",");
  }
  reader.take("}");
  return { type, items };
}

function goJson(node: GoNode): DescriptorJsonValue {
  if ("lit" in node) return node.lit;
  if ("call" in node) {
    // The runtime's pointer helper (`runtime.Ptr(true)`): the value it points at.
    if (!/(^|\.)Ptr$/.test(node.call)) throw new Error(`unexpected call ${node.call}`);
    return goJson(node.arg);
  }
  if (node.type.startsWith("map[")) return Object.fromEntries(node.items.map((item) => [item.key!, goJson(item.value)]));
  if (node.items.every((item) => item.key === undefined) && (node.type.startsWith("[]") || node.type === "")) {
    if (node.type === "" && node.items.length === 0) return {};
    return node.items.map((item) => goJson(item.value));
  }
  const fieldName = (key: string): string => (key === "ID" ? "id" : key === "GraphQL" ? "graphql" : `${key[0]!.toLowerCase()}${key.slice(1)}`);
  return Object.fromEntries(node.items.map((item) => [fieldName(item.key!), goJson(item.value)]));
}

/** The Go literal of `var NAME = &runtime.Operation{...}` (from the `&`), mapped back to descriptor data. */
export function readGoDescriptor(literal: string): DescriptorJsonValue {
  const reader = new Reader(tokenize(literal, "//"));
  const node = readGoValue(reader);
  if (!reader.done()) throw new Error(`text after the literal: ${reader.peek()?.text}`);
  const raw = goJson(node);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("a Go descriptor is a keyed struct");
  const out: { [key: string]: DescriptorJsonValue } = { ...raw };
  // The fields the Go writer splits (writers/go.ts goDescriptor): response, auth, deprecated and dispatch.
  out.response = { kind: raw.response ?? null, ...(raw.streamFlag ? { flag: raw.streamFlag } : {}) };
  delete out.streamFlag;
  if (raw.noAuth === true) out.auth = "none";
  delete out.noAuth;
  if (raw.deprecated === true) out.deprecated = raw.deprecationMessage ?? true;
  delete out.deprecationMessage;
  if (raw.dispatchQuery || raw.dispatchHeaders) {
    out.dispatch = { ...(raw.dispatchQuery ? { query: raw.dispatchQuery } : {}), ...(raw.dispatchHeaders ? { headers: raw.dispatchHeaders } : {}) };
  }
  delete out.dispatchQuery;
  delete out.dispatchHeaders;
  return out;
}

/** The index just past the bracket that closes the one at `open`, skipping double-quoted strings and line comments. */
function closingIndex(text: string, open: number, comment: "//" | "#"): number {
  const pairs: Record<string, string> = { "{": "}", "[": "]", "(": ")" };
  const stack: string[] = [];
  for (let index = open; index < text.length; index += 1) {
    const ch = text[index]!;
    if (ch === "\"") {
      index += 1;
      while (index < text.length && text[index] !== "\"") index += text[index] === "\\" ? 2 : 1;
    } else if (text.startsWith(comment, index)) {
      const end = text.indexOf("\n", index);
      index = end < 0 ? text.length : end;
    } else if (pairs[ch]) stack.push(pairs[ch]!);
    else if (ch === "}" || ch === "]" || ch === ")") {
      if (stack.pop() !== ch) throw new Error(`unbalanced ${ch}`);
      if (!stack.length) return index + 1;
    }
  }
  throw new Error("the literal does not close");
}

/** Where each language declares a descriptor, up to the literal's first character. */
const DECLARATIONS: Record<SdkTarget, RegExp> = {
  ts: /\bconst (_OP_\w+) = (?=\{)/g,
  python: /^(_OP_\w+): OperationDescriptor = (?=\{)/gm,
  go: /\bvar (\w+) = (?=&\w+\.Operation\{)/g,
};

export interface RenderedDescriptor {
  /** The constant's name in the file. */
  readonly name: string;
  readonly value: DescriptorJsonValue;
}

/** Every descriptor constant one source file of `target` declares, read back. Throws on a literal that does not read. */
export function readDescriptorConstants(target: SdkTarget, text: string): RenderedDescriptor[] {
  const comment = target === "python" ? "#" : "//";
  const read = target === "ts" ? readTsDescriptor : target === "python" ? readPyDescriptor : readGoDescriptor;
  const out: RenderedDescriptor[] = [];
  for (const match of text.matchAll(DECLARATIONS[target])) {
    const start = match.index + match[0].length;
    const open = text.indexOf("{", start);
    const end = closingIndex(text, open, comment);
    try {
      out.push({ name: match[1]!, value: read(text.slice(start, end)) });
    } catch (error) {
      throw new Error(`${match[1]}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return out;
}
