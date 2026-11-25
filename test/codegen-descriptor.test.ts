import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { clientConfigOf, planClient } from "../src/client/plan.js";
import { descriptorJson, descriptorsOf, type OperationDescriptorData } from "../src/emit/descriptor.js";
import { openApi } from "../src/graph/lower.js";
import { SourceFile, type LanguageWriter } from "../src/codegen/file.js";
import { sym } from "../src/codegen/sym.js";
import { goWriterFor } from "../src/codegen/writers/go.js";
import { pyWriter } from "../src/codegen/writers/py.js";
import { tsWriter } from "../src/codegen/writers/ts.js";

/**
 * Design-pr6 5.8 and decision 0.6: one descriptor value, three renderings that add nothing. Each rendering is read
 * back with a small literal reader written here, independently of the writers, and must equal descriptorJson.
 */

// ---------------------------------------------------------------------------------------------------------------------
// A tokenizer shared by the three readers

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
    } else throw new Error(`unknown escape \\${next}`);
  }
  return out;
}

function tokenize(text: string, comment: "//" | "#"): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < text.length) {
    const ch = text[index]!;
    if (/\s/.test(ch)) index += 1;
    else if (text.startsWith(comment, index)) index = text.includes("\n", index) ? text.indexOf("\n", index) : text.length;
    else if (ch === "\"") {
      let end = index + 1;
      while (text[end] !== "\"") end += text[end] === "\\" ? 2 : 1;
      tokens.push({ kind: "string", text: unquote(text.slice(index + 1, end)) });
      index = end + 1;
    } else if (/[-0-9]/.test(ch)) {
      const match = /^-?[0-9]+(\.[0-9]+)?([eE][-+]?[0-9]+)?/.exec(text.slice(index))!;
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
    if (!token || (text !== undefined && token.text !== text)) throw new Error(`expected ${text ?? "a token"}, got ${token?.text}`);
    return token;
  }
  is(text: string): boolean {
    return this.peek()?.text === text && this.peek()?.kind === "punct";
  }
  done(): boolean {
    return this.at >= this.tokens.length;
  }
}

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** TypeScript and Python object literals: the same grammar with different words for true, false and null. */
function readData(reader: Reader, words: Record<string, Json>): Json {
  const token = reader.take();
  if (token.kind === "string") return token.text;
  if (token.kind === "number") return Number(token.text);
  if (token.kind === "ident") {
    if (!(token.text in words)) throw new Error(`unexpected word ${token.text}`);
    return words[token.text]!;
  }
  if (token.text === "[") {
    const out: Json[] = [];
    while (!reader.is("]")) {
      out.push(readData(reader, words));
      if (!reader.is("]")) reader.take(",");
    }
    reader.take("]");
    return out;
  }
  if (token.text === "{") {
    const out: { [key: string]: Json } = {};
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

function readTs(text: string): Json {
  const reader = new Reader(tokenize(text, "//"));
  while (reader.peek()?.text === "import") {
    while (!reader.is(";")) reader.take();
    reader.take(";");
  }
  reader.take("const");
  reader.take();
  reader.take("=");
  const value = readData(reader, { true: true, false: false, null: null });
  reader.take("as");
  reader.take("const");
  if (reader.peek()?.text === "satisfies") {
    reader.take();
    reader.take();
  }
  reader.take(";");
  expect(reader.done()).toBe(true);
  return value;
}

function readPy(text: string): Json {
  const reader = new Reader(tokenize(text, "#"));
  for (const word of ["from", "__future__", "import", "annotations"]) reader.take(word);
  while (reader.peek()?.text === "from") {
    reader.take();
    while (reader.is(".")) reader.take(".");
    if (reader.peek()?.kind === "ident" && reader.peek()?.text !== "import") reader.take();
    reader.take("import");
    reader.take();
  }
  reader.take();
  if (reader.is(":")) {
    reader.take(":");
    reader.take();
  }
  reader.take("=");
  const value = readData(reader, { True: true, False: false, None: null });
  expect(reader.done()).toBe(true);
  return value;
}

// Go: a typed composite literal, read into a tree, then mapped back to descriptor data.

type GoNode = { lit: Json } | { call: string; arg: GoNode } | { type: string; items: { key?: string; value: GoNode }[] };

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

function goJson(node: GoNode): Json {
  if ("lit" in node) return node.lit;
  if ("call" in node) {
    expect(node.call).toBe("runtime.Ptr");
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

function readGo(text: string): Json {
  const reader = new Reader(tokenize(text, "//"));
  reader.take("package");
  reader.take();
  if (reader.peek()?.text === "import") {
    reader.take();
    reader.take("(");
    while (!reader.is(")")) reader.take();
    reader.take(")");
  }
  reader.take("var");
  reader.take();
  reader.take("=");
  const node = readGoValue(reader);
  expect(reader.done()).toBe(true);
  const raw = goJson(node) as { [key: string]: Json };
  const out: { [key: string]: Json } = { ...raw };
  // The three fields Go splits (writers/go.ts GO_DESCRIPTOR_TYPES): response, auth and deprecated.
  out.response = { kind: raw.response!, ...(raw.streamFlag ? { flag: raw.streamFlag } : {}) };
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

// ---------------------------------------------------------------------------------------------------------------------

const GO = goWriterFor({ root: "go", modulePath: "example.com/kit" });
const WRITERS: { writer: LanguageWriter; type: ReturnType<typeof sym>; module: string; pkg?: string; read(text: string): Json }[] = [
  { writer: tsWriter, type: sym("sdk/core/descriptor", "OperationDescriptor", "type"), module: "sdk/resources/r", read: readTs },
  { writer: pyWriter, type: sym("pkg/_runtime/_descriptor", "OperationDescriptor", "type"), module: "pkg/resources/r", read: readPy },
  { writer: GO, type: sym("go/internal/runtime/descriptor", "Operation", "type"), module: "go/r", pkg: "kit", read: readGo },
];

function roundTrip(data: OperationDescriptorData): void {
  for (const entry of WRITERS) {
    const file = new SourceFile({ path: "x", module: entry.module, writer: entry.writer, ...(entry.pkg ? { pkg: entry.pkg } : {}) });
    file.add(entry.writer.descriptor("OP", data, entry.type));
    const text = file.render();
    expect(JSON.stringify(sortKeys(entry.read(text))), `${entry.writer.language}\n${text}`).toBe(descriptorJson(data));
  }
}

function sortKeys(value: Json): Json {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key]!)]));
  return value;
}

const BASE = { id: "orders.list", key: "GET /v1/orders", method: "get", path: "/v1/orders", fields: [], response: { kind: "json" }, retry: "safe" } as const;
const SYNTHETIC: OperationDescriptorData[] = [
  { ...BASE },
  { ...BASE, fields: [{ wire: "id", in: "path" }, { wire: "tags", in: "query", style: "pipeDelimited", explode: false }, { wire: "x-trace", in: "header", explode: true }, { wire: "c", in: "cookie" }] },
  { ...BASE, method: "post", body: { encoding: "multipart", contentType: "multipart/form-data", files: ["file", "thumb"] }, response: { kind: "jsonOrSse", flag: { in: "body", name: "stream" } }, retry: "with-key", idempotency: { header: "Idempotency-Key", mint: true } },
  { ...BASE, body: { encoding: "bytes", contentType: "application/octet-stream" }, response: { kind: "bytes" }, accept: "application/vnd.x+json", auth: "none", deprecated: true },
  { ...BASE, page: { step: { kind: "cursor", param: { in: "query", name: "cursor" }, next: ["meta", "next"], done: ["meta", "done"] }, items: ["data"], limit: { in: "query", name: "limit" } } },
  { ...BASE, page: { step: { kind: "afterId", param: { in: "body", name: "after" }, id: ["id"], hasMore: ["has_more"] }, items: ["data", 0, "rows"] } },
  { ...BASE, page: { step: { kind: "page", param: { in: "query", name: "page" }, start: 1, current: ["page"], totalPages: ["pages"] }, items: ["items"] } },
  { ...BASE, page: { step: { kind: "page", param: { in: "query", name: "page" }, start: 0 }, items: ["items"] } },
  { ...BASE, page: { step: { kind: "offset", param: { in: "query", name: "offset" }, total: ["total"] }, items: [] } },
  { ...BASE, page: { step: { kind: "linkHeader" }, items: [] } },
  { ...BASE, page: { step: { kind: "nextUrl", next: ["links", "next"] }, items: ["results"] } },
  { ...BASE, auth: [["bearer"], ["apiKey", "secret"]], dispatch: { query: { "api-version": "2" }, headers: { "X-V": "1", A: "b" } }, errorStatuses: [404, "4XX", "default"], deprecated: "Use \"search\" instead.\nTab\there \u0001 é 日本", renamedFrom: ["orders.find", "orders.all"] },
  { ...BASE, method: "post", path: "/graphql", body: { encoding: "json", contentType: "application/json" }, graphql: { document: "query issue($id: String!) {\n  issue(id: $id) { id title }\n}", field: "issue" } },
];

describe("descriptor literals read back to descriptorJson in all three writers", () => {
  test("synthetic descriptors cover every field and every page kind", () => {
    for (const data of SYNTHETIC) roundTrip(data);
  });

  const SPECS = ["examples/harbor/openapi.yaml", "examples/widget/openapi.yaml", "test/fixtures/polar-slice.yaml", "test/fixtures/pagination-union.yaml", "test/fixtures/envelope-create.yaml", "test/fixtures/sse.yaml"];
  for (const rel of SPECS) {
    test(`every descriptor of ${rel}`, () => {
      const spec = join(import.meta.dirname, "..", rel);
      const graph = openApi(spec, { text: readFileSync(spec, "utf8") }).graph;
      const model = planClient(graph, clientConfigOf(undefined));
      let count = 0;
      for (const target of ["ts", "python", "go"] as const) {
        for (const data of descriptorsOf(model, graph, target).values()) {
          roundTrip(data);
          count += 1;
        }
      }
      expect(count).toBeGreaterThan(0);
    });
  }
});
