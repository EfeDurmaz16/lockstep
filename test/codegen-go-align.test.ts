import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { OperationDescriptorData } from "../src/emit/descriptor.js";
import { code, SourceFile, type Code } from "../src/codegen/file.js";
import { external, sym } from "../src/codegen/sym.js";
import { goConstBlock, goKeyed, goStruct, goStructType, goWriterFor } from "../src/codegen/writers/go.js";

/**
 * Design-pr6 risk 4: Go alignment computed from structure must equal gofmt's. Each shape is rendered into its own
 * file and the real gofmt must change nothing (`gofmt -l` prints no file).
 */
const writer = goWriterFor({ root: "go", modulePath: "github.com/acme/harbor-go", packageNames: { go: "harbor" } });
const OP = sym("go/internal/runtime/descriptor", "Operation", "type");
const hasGofmt = spawnSync("gofmt", [], { input: "package x\n", encoding: "utf8" }).status === 0;

type Shape = [name: string, body: Code];
const field = (name: string, type: string | Code, extra: { tag?: string; comment?: string; doc?: { summary: string } } = {}) => ({ name, type, ...extra });
const nested = (fields: Parameters<typeof goStructType>[0]): Code => goStructType(fields);
const rows = (...pairs: [string, string | Code][]) => pairs.map(([key, value]) => ({ key, value }));
const long = (n: number): string => `K${"x".repeat(n - 1)}`;

const SHAPES: Shape[] = [
  // structs
  ["struct-empty", goStruct("Empty", [])],
  ["struct-one", goStruct("One", [field("A", "int")])],
  ["struct-one-tag", goStruct("OneTag", [field("Alpha", "string", { tag: 'json:"alpha"' })])],
  ["struct-one-comment", goStruct("OneComment", [field("A", "int", { comment: "a" })])],
  ["struct-one-tag-comment", goStruct("OneBoth", [field("A", "int", { tag: 'json:"a"', comment: "a" })])],
  ["struct-names", goStruct("Names", [field("A", "int"), field("Bbbbbbbb", "string"), field("Cc", "[]byte")])],
  ["struct-tags", goStruct("Tags", [field("A", "int", { tag: 'json:"a"' }), field("Bbbb", "map[string]any", { tag: 'json:"bbbb,omitempty"' }), field("C", "bool", { tag: 'json:"c"' })])],
  ["struct-mixed-tags", goStruct("MixedTags", [field("A", "int", { tag: 'json:"a"' }), field("Bbbb", "string"), field("C", "bool", { tag: 'json:"c"' }), field("Ddddddd", "float64", { tag: 'json:"d"' })])],
  ["struct-comments", goStruct("Comments", [field("A", "int", { comment: "a" }), field("Bbbbbb", "string"), field("C", "bool", { comment: "the c field" })])],
  ["struct-everything", goStruct("Everything", [
    field("A", "int", { tag: 'json:"a"', doc: { summary: "A is a." } }),
    field("Bee", "string", { tag: 'json:"bee"', doc: { summary: "Bee is b." } }),
    field("C", "int", { comment: "c" }),
    field("DDDD", "string"),
    field("E", "int", { tag: 'json:"e"', comment: "e" }),
    field("F", "int", { comment: "f" }),
  ])],
  ["struct-docs", goStruct("Docs", [field("A", "int", { doc: { summary: "A." } }), field("Bbbbb", "int", { doc: { summary: "B." } }), field("C", "int"), field("Dddddd", "int")])],
  ["struct-nested-middle", goStruct("NestedMiddle", [field("A", "int"), field("Nested", nested([field("X", "int"), field("YY", "string")]), { tag: 'json:"n"', comment: "c" }), field("BBBBBBBBB", "string"), field("C", "int")])],
  ["struct-nested-last", goStruct("NestedLast", [field("A", "int"), field("Long", "string"), field("Inner", nested([field("Q", "int", { tag: 'json:"q"' })]))])],
  ["struct-nested-first", goStruct("NestedFirst", [field("Inner", nested([field("Q", "int")])), field("A", "int"), field("Bbbbbb", "int")])],
  ["struct-deep", goStruct("Deep", [field("Outer", nested([field("Mid", nested([field("Leaf", "int", { tag: 'json:"leaf"' }), field("L", "int")])), field("M", "int")]))])],
  ["struct-unicode", goStruct("Unicode", [field("Name", "string", { comment: "naïve café" }), field("Ünïcode", "int", { comment: "日本語 comment" }), field("X", "int", { comment: "x" })])],
  ["struct-qualified", goStruct("Qualified", [field("Header", code`${external("net/http", "Header", "type")}`), field("Order", code`*${sym("go/models/order", "Order", "type")}`, { tag: 'json:"order"' }), field("Ctx", code`${external("context", "Context", "type")}`)])],
  ["struct-backquote-tag", goStruct("Backquote", [field("A", "int", { tag: "x:`y`" }), field("Bbb", "int", { tag: 'json:"b"' })])],
  ["struct-embedded-func", goStruct("Funcs", [field("OnRetry", "func(attempt int, delay time.Duration)"), field("B", "int", { tag: 'json:"b"' })])],
  // const blocks
  ["const-one-typed", goConstBlock("Kind", [{ name: "KindA", value: '"a"' }])],
  ["const-one-untyped", goConstBlock("", [{ name: "Version", value: '"1.0.0"', comment: "the release" }])],
  ["const-typed", goConstBlock("Kind", [{ name: "A", value: '"a"', comment: "first" }, { name: "Bbbbbb", value: '"b"' }, { name: "C", value: '"c"', comment: "third" }])],
  ["const-untyped", goConstBlock("", [{ name: "A", value: "1", comment: "x" }, { name: "BB", value: "2" }, { name: "CCCCC", value: "3" }])],
  ["const-untyped-comments", goConstBlock("", [{ name: "Short", value: "1", comment: "one" }, { name: "Longername", value: '"long value"', comment: "two" }])],
  ["const-long-names", goConstBlock("ErrorKind", [{ name: long(45), value: '"x"' }, { name: "B", value: '"y"', comment: "b" }])],
  ["const-sym-values", goConstBlock("Status", [{ name: "StatusOpen", value: code`${sym("go/models/status", "Raw", "type")}("open")` }, { name: "StatusClosedForever", value: '"closed"' }])],
  // keyed literals
  ["keyed-empty", code`var x = ${goKeyed("map[string]int", [])}`],
  ["keyed-one", code`var x = ${goKeyed("&T", rows(["Alpha", "1"]))}`],
  ["keyed-short", code`var x = ${goKeyed("&T", rows(["A", "1"], ["Bbb", "2"], ["Cccccc", '"three"']))}`],
  ["keyed-ratio", code`var x = ${goKeyed("map[string]int", rows(['"a"', "1"], [`"${"b".repeat(55)}"`, "2"], ['"c"', "3"], ['"dd"', "4"]))}`],
  ["keyed-41", code`var x = ${goKeyed("map[string]int", rows([`"${"a".repeat(41)}"`, "1"], [`"${"b".repeat(45)}"`, "2"], [`"${"c".repeat(50)}"`, "3"], ['"d"', "4"]))}`],
  ["keyed-mean", code`var x = ${goKeyed("map[string]int", rows([`"${"a".repeat(30)}"`, "1"], [`"${"b".repeat(38)}"`, "2"], [`"${"c".repeat(41)}"`, "3"], [`"${"d".repeat(100)}"`, "4"], [`"${"e".repeat(42)}"`, "5"]))}`],
  ["keyed-multiline-middle", code`var y = ${goKeyed("&T", rows(["A", "1"], ["Bb", goKeyed("&U", rows(["C", "2"], ["Ddd", "3"]))], ["Ddd", "3"], ["E", "4"]))}`],
  ["keyed-multiline-first", code`var y = ${goKeyed("T", rows(["Inner", goKeyed("U", rows(["C", "2"]))], ["A", "1"], ["Bbbbbb", "2"]))}`],
  ["keyed-multiline-last", code`var y = ${goKeyed("T", rows(["A", "1"], ["Bbbbbb", "2"], ["Inner", goKeyed("[]int", [])], ["Z", goKeyed("map[string]string", rows(['"k"', '"v"'], ['"long key"', '"v"']))]))}`],
  ["keyed-unicode", code`var x = ${goKeyed("map[string]string", rows(['"é"', '"1"'], ['"日本"', '"2"'], ['"abc"', '"3"']))}`],
  ["keyed-qualified", code`var x = ${goKeyed(code`&${OP}`, rows(["ID", '"orders.list"'], ["Method", '"get"'], ["Path", '"/v1/orders"']))}`],
  // literals and descriptors
  ["literal-nested", code`var z = ${writer.literal({ a: 1, list: [1, "two", null, true], nested: { deep: { deeper: "a long string value that will not fit in eighty columns at all" } }, rows: [{ id: "first row", value: 1, more: "padding to push the inline form past eighty" }] })}`],
  ["descriptor-full", writer.descriptor("ordersList", {
    id: "orders.list", key: "GET /v1/orders", method: "get", path: "/v1/orders/{order_id}",
    fields: [{ wire: "order_id", in: "path" }, { wire: "tags", in: "query", style: "pipeDelimited", explode: false }],
    body: { encoding: "multipart", contentType: "multipart/form-data", files: ["file", "thumbnail"] },
    response: { kind: "jsonOrSse", flag: { in: "body", name: "stream" } },
    accept: "application/vnd.harbor+json",
    page: { step: { kind: "cursor", param: { in: "query", name: "cursor" }, next: ["meta", "next"], done: ["meta", "done"] }, items: ["data", 0], limit: { in: "query", name: "limit" } },
    retry: "with-key", idempotency: { header: "Idempotency-Key", mint: false }, auth: [["bearer"], ["apiKey", "secret"]],
    dispatch: { query: { "api-version": "2" }, headers: { "X-Harbor-Version": "2024-01-01", A: "b" } },
    errorStatuses: [404, "5XX", "default"], deprecated: "Use orders.search.", renamedFrom: ["orders.find"],
  } as OperationDescriptorData, OP)],
  ["descriptor-minimal", writer.descriptor("health", {
    id: "health", key: "GET /health", method: "get", path: "/health", fields: [], response: { kind: "empty" }, retry: "safe", auth: "none", deprecated: true,
  } as OperationDescriptorData, OP)],
  ["doc-comment", code`${writer.doc({
    summary: "List orders.", description: "Returns orders newest first.\n  - not a list\n\tnot code",
    route: { method: "get", path: "/v1/orders" }, params: [{ name: "limit", text: "Page size." }], returns: "a page", throws: [{ name: "NotFound", text: "no store" }],
    example: { lang: "go", code: "page, err := c.Orders.List(ctx)\nif err != nil {\n\treturn err\n}" }, see: "https://example.com", deprecated: "Use Search.",
  })}\nfunc List() {}`],
];

/** A seeded generator of more shapes: random names, key lengths around the 40-byte and 2.5-ratio edges, tags, comments, docs and nesting. */
function randomShapes(count: number, seed: number): Shape[] {
  let state = seed;
  const next = (n: number): number => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state % n;
  };
  const ident = (): string => `F${"abcdefghij".slice(0, 1 + next(10))}${next(3) ? "" : "x".repeat(next(50))}`;
  const typeOf = (depth: number): string | Code => {
    if (depth < 2 && next(8) === 0) return goStructType(Array.from({ length: next(4) }, () => fieldOf(depth + 1)));
    return ["int", "string", "[]byte", "map[string]any", "*time.Time", "func(int) error"][next(6)]!;
  };
  const fieldOf = (depth: number) => ({
    name: ident(),
    type: typeOf(depth),
    ...(next(2) ? { tag: `json:"${"t".repeat(1 + next(12))}"` } : {}),
    ...(next(3) === 0 ? { comment: "c".repeat(1 + next(20)) } : {}),
    ...(next(6) === 0 ? { doc: { summary: "Doc line." } } : {}),
  });
  const keyed = (depth: number): Code => goKeyed(next(2) ? "map[string]int" : "&T", Array.from({ length: next(7) }, () => ({
    key: next(2) ? `"${"k".repeat(1 + next(110))}"` : ident(),
    value: depth < 2 && next(6) === 0 ? keyed(depth + 1) : String(next(1000)),
  })));
  const out: Shape[] = [];
  for (let index = 0; index < count; index += 1) {
    const kind = next(3);
    if (kind === 0) out.push([`random-struct-${index}`, goStruct(`S${index}`, Array.from({ length: next(8) }, () => fieldOf(0)))]);
    else if (kind === 1) out.push([`random-keyed-${index}`, code`var v${index} = ${keyed(0)}`]);
    else {
      out.push([`random-const-${index}`, goConstBlock(next(2) ? "Kind" : "", Array.from({ length: 1 + next(6) }, () => ({
        name: ident(), value: String(next(100)), ...(next(2) ? { comment: "c".repeat(1 + next(9)) } : {}),
      })))]);
    }
  }
  return out;
}

function gofmtDiff(shapes: readonly Shape[]): { stdout: string; stderr: string; status: number | null } {
  const dir = mkdtempSync(join(tmpdir(), "codegen-go-align-"));
  try {
    for (const [name, body] of shapes) {
      const file = new SourceFile({ path: `go/${name}.go`, module: `go/${name}`, writer, pkg: "harbor" });
      file.add(body);
      writeFileSync(join(dir, `${name}.go`), file.render());
    }
    const result = spawnSync("gofmt", ["-d", dir], { encoding: "utf8" });
    return { stdout: result.stdout, stderr: result.stderr, status: result.status };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("Go alignment from structure matches gofmt", () => {
  test("there are at least 40 shapes", () => {
    expect(SHAPES.length).toBeGreaterThanOrEqual(40);
  });

  test.skipIf(!hasGofmt)("gofmt changes none of the 40 named shapes (skipped when gofmt is not installed)", () => {
    expect(gofmtDiff(SHAPES)).toEqual({ stdout: "", stderr: "", status: 0 });
  });

  test.skipIf(!hasGofmt)("gofmt changes none of 300 seeded random shapes", () => {
    expect(gofmtDiff(randomShapes(300, 7))).toEqual({ stdout: "", stderr: "", status: 0 });
  });
});
