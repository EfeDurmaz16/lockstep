import { describe, expect, it } from "vitest";
import { decodeBody, decodeParam, DEFAULT_BOUNDARY, encodeBody, encodeParam, queryText } from "../src/contract/params.js";
import type { ContractMedia, ContractParam, PartEncoding, SchemaHandle } from "../src/contract/types.js";
import type { MediaKind, ParamDecl, ParamLocation, ParamStyle } from "../src/graph/types.js";
import type { WireRequest } from "../src/wirekit/exchange.js";

type Node = Record<string, unknown>;

/** A handle that only answers what the style table reads: the raw node. Nothing here validates. */
function handle(node: Node): SchemaHandle {
  return { pointer: "#/test", validate: () => [], node: () => node, deref: (value) => (value as Node) ?? {}, notJudged: () => [] };
}

function param(location: ParamLocation, wire: string, style: ParamStyle["style"], explode: boolean, schema: Node, extra: Partial<ContractParam> = {}): ContractParam {
  const decl: ParamDecl = { in: location, wire, type: { scalar: { kind: "string" }, nullable: false, origin: "#/test" }, required: false, style: { style, explode }, pointer: "#/test" };
  return { decl, schema: handle(schema), allowReserved: false, allowEmptyValue: false, examples: [], ...extra };
}

function request(parts: Partial<WireRequest>): WireRequest {
  return { method: "GET", path: "/", query: "", headers: [], bodyBase64: "", bodyBytes: 0, httpVersion: "1.1", ...parts };
}

const STRING: Node = { type: "string" };
const INTEGER: Node = { type: "integer" };
const NUMBER: Node = { type: "number" };
const BOOLEAN: Node = { type: "boolean" };
const STRINGS: Node = { type: "array", items: STRING };
const INTEGERS: Node = { type: "array", items: INTEGER };
const RGB: Node = { type: "object", properties: { R: INTEGER, G: INTEGER, B: INTEGER } };
const FILTER: Node = { type: "object", properties: { status: STRING, range: { type: "object", properties: { gte: INTEGER } }, ids: STRINGS } };
const JSON_OBJECT: Node = { type: "object", properties: { a: INTEGER } };

const COLORS = ["blue", "black", "brown"];
const COLOR = { R: 100, G: 200, B: 150 };

interface Row {
  title: string;
  in: ParamLocation;
  wire: string;
  style: ParamStyle["style"];
  explode: boolean;
  schema: Node;
  value: unknown;
  /** Path: the segment. Query: the query string. Header: the value. Cookie: the Cookie header value. */
  expected: string;
  extra?: Partial<ContractParam>;
}

const row = (title: string, location: ParamLocation, wire: string, style: ParamStyle["style"], explode: boolean, schema: Node, value: unknown, expected: string, extra?: Partial<ContractParam>): Row =>
  ({ title, in: location, wire, style, explode, schema, value, expected, ...(extra ? { extra } : {}) });

/** Hand-written wire forms: the tables of OpenAPI 3.1.1 "Style Examples" and RFC 6570, plus this file's encoding choices. */
const ROWS: Row[] = [
  // path, simple
  row("path simple string", "path", "color", "simple", false, STRING, "blue", "blue"),
  row("path simple string, explode", "path", "color", "simple", true, STRING, "blue", "blue"),
  row("path simple integer", "path", "id", "simple", false, INTEGER, 5, "5"),
  row("path simple array", "path", "color", "simple", false, STRINGS, COLORS, "blue,black,brown"),
  row("path simple array, explode", "path", "color", "simple", true, STRINGS, COLORS, "blue,black,brown"),
  row("path simple object", "path", "color", "simple", false, RGB, COLOR, "R,100,G,200,B,150"),
  row("path simple object, explode", "path", "color", "simple", true, RGB, COLOR, "R=100,G=200,B=150"),
  row("path simple string with a slash", "path", "name", "simple", false, STRING, "a/b", "a%2Fb"),
  row("path simple array whose item holds a comma", "path", "name", "simple", false, STRINGS, ["a,b", "c"], "a%2Cb,c"),
  row("path simple string with a space and unicode", "path", "name", "simple", false, STRING, "café au lait", "caf%C3%A9%20au%20lait"),
  // path, label
  row("path label string", "path", "color", "label", false, STRING, "blue", ".blue"),
  row("path label string, explode", "path", "color", "label", true, STRING, "blue", ".blue"),
  row("path label array", "path", "color", "label", false, STRINGS, COLORS, ".blue,black,brown"),
  row("path label array, explode", "path", "color", "label", true, STRINGS, COLORS, ".blue.black.brown"),
  row("path label object", "path", "color", "label", false, RGB, COLOR, ".R,100,G,200,B,150"),
  row("path label object, explode", "path", "color", "label", true, RGB, COLOR, ".R=100.G=200.B=150"),
  row("path label integer array, explode", "path", "ids", "label", true, INTEGERS, [1, 2, 3], ".1.2.3"),
  // path, matrix
  row("path matrix string", "path", "color", "matrix", false, STRING, "blue", ";color=blue"),
  row("path matrix string, explode", "path", "color", "matrix", true, STRING, "blue", ";color=blue"),
  row("path matrix empty string", "path", "color", "matrix", false, STRING, "", ";color"),
  row("path matrix array", "path", "color", "matrix", false, STRINGS, COLORS, ";color=blue,black,brown"),
  row("path matrix array, explode", "path", "color", "matrix", true, STRINGS, COLORS, ";color=blue;color=black;color=brown"),
  row("path matrix object", "path", "color", "matrix", false, RGB, COLOR, ";color=R,100,G,200,B,150"),
  row("path matrix object, explode", "path", "color", "matrix", true, RGB, COLOR, ";R=100;G=200;B=150"),
  row("path matrix integer", "path", "id", "matrix", false, INTEGER, 5, ";id=5"),
  // query, form
  row("query form string", "query", "color", "form", true, STRING, "blue", "color=blue"),
  row("query form string, no explode", "query", "color", "form", false, STRING, "blue", "color=blue"),
  row("query form integer", "query", "limit", "form", true, INTEGER, 10, "limit=10"),
  row("query form negative number", "query", "ratio", "form", true, NUMBER, -1.5, "ratio=-1.5"),
  row("query form boolean true", "query", "active", "form", true, BOOLEAN, true, "active=true"),
  row("query form boolean false", "query", "active", "form", true, BOOLEAN, false, "active=false"),
  row("query form empty string", "query", "q", "form", true, STRING, "", "q="),
  row("query form array, explode", "query", "color", "form", true, STRINGS, COLORS, "color=blue&color=black&color=brown"),
  row("query form array", "query", "color", "form", false, STRINGS, COLORS, "color=blue,black,brown"),
  row("query form integer array, explode", "query", "ids", "form", true, INTEGERS, [1, 2, 3], "ids=1&ids=2&ids=3"),
  row("query form integer array", "query", "ids", "form", false, INTEGERS, [1, 2, 3], "ids=1,2,3"),
  row("query form object, explode", "query", "color", "form", true, RGB, COLOR, "R=100&G=200&B=150"),
  row("query form object", "query", "color", "form", false, RGB, COLOR, "color=R,100,G,200,B,150"),
  row("query form array whose items hold a space and a comma", "query", "q", "form", false, STRINGS, ["a b", "c,d"], "q=a%20b,c%2Cd"),
  row("query form string with reserved characters", "query", "q", "form", true, STRING, "a/b?c", "q=a%2Fb%3Fc"),
  row("query form string, allowReserved", "query", "q", "form", true, STRING, "a/b?c:d", "q=a/b?c:d", { allowReserved: true }),
  row("query form string, allowReserved still encodes & = + #", "query", "q", "form", true, STRING, "a&b=c+d#e", "q=a%26b%3Dc%2Bd%23e", { allowReserved: true }),
  row("query form string with a plus and unicode", "query", "q", "form", true, STRING, "1+1=ü", "q=1%2B1%3D%C3%BC"),
  row("query form string with ! ' ( ) *", "query", "q", "form", true, STRING, "!'()*", "q=%21%27%28%29%2A"),
  row("query form name with brackets as declared", "query", "expand[]", "form", true, STRINGS, ["a", "b"], "expand[]=a&expand[]=b"),
  // query, delimited
  row("query spaceDelimited array", "query", "color", "spaceDelimited", false, STRINGS, COLORS, "color=blue%20black%20brown"),
  row("query spaceDelimited integer array", "query", "ids", "spaceDelimited", false, INTEGERS, [1, 2], "ids=1%202"),
  row("query pipeDelimited array", "query", "color", "pipeDelimited", false, STRINGS, COLORS, "color=blue%7Cblack%7Cbrown"),
  row("query pipeDelimited integer array", "query", "ids", "pipeDelimited", false, INTEGERS, [1, 2], "ids=1%7C2"),
  row("query tsv array (Swagger 2)", "query", "color", "tsv", false, STRINGS, ["blue", "black"], "color=blue%09black"),
  // query, deepObject
  row("query deepObject object", "query", "color", "deepObject", true, RGB, COLOR, "color[R]=100&color[G]=200&color[B]=150"),
  row("query deepObject nested object", "query", "filter", "deepObject", true, FILTER, { status: "open", range: { gte: 1 } }, "filter[status]=open&filter[range][gte]=1"),
  row("query deepObject with an array inside", "query", "filter", "deepObject", true, FILTER, { ids: ["a", "b"] }, "filter[ids][0]=a&filter[ids][1]=b"),
  row("query deepObject value with a space", "query", "filter", "deepObject", true, FILTER, { status: "on hold" }, "filter[status]=on%20hold"),
  // query, content
  row("query content (JSON)", "query", "q", "form", true, JSON_OBJECT, { a: 1 }, "q=%7B%22a%22%3A1%7D", { contentMediaType: "application/json" }),
  // header, simple
  row("header simple string", "header", "X-Color", "simple", false, STRING, "blue", "blue"),
  row("header simple integer", "header", "X-Count", "simple", false, INTEGER, 5, "5"),
  row("header simple array", "header", "X-Color", "simple", false, STRINGS, COLORS, "blue,black,brown"),
  row("header simple array, explode", "header", "X-Color", "simple", true, STRINGS, COLORS, "blue,black,brown"),
  row("header simple integer array", "header", "X-Ids", "simple", false, INTEGERS, [1, 2, 3], "1,2,3"),
  row("header simple object", "header", "X-Color", "simple", false, RGB, COLOR, "R,100,G,200,B,150"),
  row("header simple object, explode", "header", "X-Color", "simple", true, RGB, COLOR, "R=100,G=200,B=150"),
  row("header content (JSON)", "header", "X-Filter", "simple", false, JSON_OBJECT, { a: 1 }, '{"a":1}', { contentMediaType: "application/json" }),
  // cookie, form
  row("cookie form string", "cookie", "color", "form", false, STRING, "blue", "color=blue"),
  row("cookie form integer", "cookie", "n", "form", true, INTEGER, 5, "n=5"),
  row("cookie form array", "cookie", "color", "form", false, STRINGS, COLORS, "color=blue,black,brown"),
  row("cookie form array, explode", "cookie", "color", "form", true, STRINGS, ["blue", "black"], "color=blue; color=black"),
  row("cookie form object", "cookie", "color", "form", false, RGB, COLOR, "color=R,100,G,200,B,150"),
  row("cookie form object, explode", "cookie", "color", "form", true, RGB, COLOR, "R=100; G=200; B=150"),
  row("cookie form string with a semicolon", "cookie", "v", "form", false, STRING, "a;b", "v=a%3Bb"),
  row("cookie content (JSON)", "cookie", "f", "form", false, JSON_OBJECT, { a: 1 }, "f=%7B%22a%22%3A1%7D", { contentMediaType: "application/json" }),
  // path, content
  row("path content (JSON)", "path", "f", "simple", false, JSON_OBJECT, { a: 1 }, "%7B%22a%22%3A1%7D", { contentMediaType: "application/json" }),
];

function wireOf(location: ParamLocation, encoded: ReturnType<typeof encodeParam>): string | undefined {
  if (location === "path") return encoded.pathSegment;
  if (location === "query") return encoded.query ? queryText(encoded.query) : undefined;
  if (location === "header") return encoded.header;
  return encoded.cookie;
}

/** The request a server would see, and the path values the route matcher would hand over (percent-decoded). */
function sent(item: Row, wire: string): { request: WireRequest; pathValues: Record<string, string> } {
  if (item.in === "path") return { request: request({ path: `/things/${wire}/sub` }), pathValues: { [item.wire]: decodeURIComponent(wire) } };
  if (item.in === "query") return { request: request({ query: wire }), pathValues: {} };
  if (item.in === "header") return { request: request({ headers: [[item.wire.toLowerCase(), wire]] }), pathValues: {} };
  return { request: request({ headers: [["cookie", wire]] }), pathValues: {} };
}

describe("the parameter style table", () => {
  it("holds at least 60 rows over every style, explode value and value type", () => {
    expect(ROWS.length).toBeGreaterThanOrEqual(60);
    const styles = new Set(ROWS.map((item) => `${item.in} ${item.style} ${item.explode}`));
    for (const needed of [
      "path simple false", "path simple true", "path label false", "path label true", "path matrix false", "path matrix true",
      "query form false", "query form true", "query spaceDelimited false", "query pipeDelimited false", "query deepObject true",
      "header simple false", "header simple true", "cookie form false", "cookie form true",
    ]) expect([...styles]).toContain(needed);
    expect(new Set(ROWS.map((item) => item.title)).size).toBe(ROWS.length);
  });

  it.each(ROWS.map((item) => [item.title, item] as const))("%s", (_title, item) => {
    const subject = param(item.in, item.wire, item.style, item.explode, item.schema, item.extra);
    const wire = wireOf(item.in, encodeParam(subject, item.value));
    expect(wire).toBe(item.expected);
    const { request: seen, pathValues } = sent(item, wire!);
    expect(decodeParam(subject, seen, pathValues)).toEqual({ ok: true, present: true, value: item.value });
  });

  it("leaves out an undefined value and an empty array or object", () => {
    const list = param("query", "ids", "form", true, INTEGERS);
    expect(encodeParam(list, undefined)).toEqual({});
    expect(encodeParam(list, [])).toEqual({});
    expect(encodeParam(param("query", "color", "form", true, RGB), {})).toEqual({});
    expect(decodeParam(list, request({ query: "other=1" }), {})).toEqual({ ok: true, present: false, value: undefined });
  });
});

describe("decodeParam on requests a subject got wrong", () => {
  const filter = param("query", "filter", "deepObject", true, FILTER);

  it("names a deepObject sent as one value", () => {
    const read = decodeParam(filter, request({ query: "filter=%5Bobject%20Object%5D" }), {});
    expect(read).toMatchObject({ ok: false, reason: "style" });
    expect(read.ok ? "" : read.detail).toContain("deepObject");
  });

  it("reads deepObject brackets that were percent-encoded", () => {
    expect(decodeParam(filter, request({ query: "filter%5Bstatus%5D=open&filter%5Brange%5D%5Bgte%5D=3" }), {})).toEqual({ ok: true, present: true, value: { status: "open", range: { gte: 3 } } });
  });

  it("reads [] and a repeated key inside a deepObject as an array", () => {
    expect(decodeParam(filter, request({ query: "filter[ids][]=a&filter[ids][]=b" }), {})).toEqual({ ok: true, present: true, value: { ids: ["a", "b"] } });
    expect(decodeParam(filter, request({ query: "filter[ids]=a&filter[ids]=b" }), {})).toEqual({ ok: true, present: true, value: { ids: ["a", "b"] } });
    expect(decodeParam(filter, request({ query: "filter[ids]=a" }), {})).toEqual({ ok: true, present: true, value: { ids: ["a"] } });
  });

  it("keeps text the declared type cannot read as a string, for the schema check to report", () => {
    expect(decodeParam(param("query", "limit", "form", true, INTEGER), request({ query: "limit=ten" }), {})).toEqual({ ok: true, present: true, value: "ten" });
    expect(decodeParam(param("query", "limit", "form", true, INTEGER), request({ query: "limit=1.5" }), {})).toEqual({ ok: true, present: true, value: "1.5" });
  });

  it("names an exploded array sent comma-joined, and a joined array sent exploded", () => {
    expect(decodeParam(param("query", "ids", "form", true, INTEGERS), request({ query: "ids=1,2,3" }), {})).toMatchObject({ ok: false, reason: "style" });
    expect(decodeParam(param("query", "ids", "form", false, INTEGERS), request({ query: "ids=1&ids=2" }), {})).toMatchObject({ ok: false, reason: "style" });
    // A string item may hold a comma, so one value is one item.
    expect(decodeParam(param("query", "tags", "form", true, STRINGS), request({ query: "tags=a,b" }), {})).toEqual({ ok: true, present: true, value: ["a,b"] });
  });

  it("names a form array sent with brackets and a single value sent twice", () => {
    expect(decodeParam(param("query", "ids", "form", true, INTEGERS), request({ query: "ids[]=1&ids[]=2" }), {})).toMatchObject({ ok: false, reason: "style" });
    expect(decodeParam(param("query", "limit", "form", true, INTEGER), request({ query: "limit=1&limit=2" }), {})).toMatchObject({ ok: false, reason: "style" });
  });

  it("reads the separators clients really send: |, a space, + and %20", () => {
    expect(decodeParam(param("query", "c", "pipeDelimited", false, STRINGS), request({ query: "c=a|b" }), {})).toEqual({ ok: true, present: true, value: ["a", "b"] });
    expect(decodeParam(param("query", "c", "spaceDelimited", false, STRINGS), request({ query: "c=a+b" }), {})).toEqual({ ok: true, present: true, value: ["a", "b"] });
    expect(decodeParam(param("query", "q", "form", true, STRING), request({ query: "q=a+b%20c" }), {})).toEqual({ ok: true, present: true, value: "a b c" });
  });

  it("reports broken percent-encoding and broken JSON as malformed", () => {
    expect(decodeParam(param("query", "q", "form", true, STRING), request({ query: "q=%E0%A4%A" }), {})).toMatchObject({ ok: false, reason: "malformed" });
    const json = param("query", "q", "form", true, JSON_OBJECT, { contentMediaType: "application/json" });
    expect(decodeParam(json, request({ query: "q=%7Bnot-json" }), {})).toMatchObject({ ok: false, reason: "malformed" });
  });

  it("names a label or matrix path value sent without its prefix", () => {
    expect(decodeParam(param("path", "color", "label", false, STRING), request({ path: "/x/blue" }), { color: "blue" })).toMatchObject({ ok: false, reason: "style" });
    expect(decodeParam(param("path", "color", "matrix", false, STRING), request({ path: "/x/blue" }), { color: "blue" })).toMatchObject({ ok: false, reason: "style" });
  });

  it("reads a repeated header as one list", () => {
    const list = param("header", "X-Ids", "simple", false, INTEGERS);
    expect(decodeParam(list, request({ headers: [["x-ids", "1"], ["x-ids", "2, 3"]] }), {})).toEqual({ ok: true, present: true, value: [1, 2, 3] });
  });
});

function media(mediaType: string, kind: MediaKind, schema?: Node, encoding?: Record<string, PartEncoding>): ContractMedia {
  return { mediaType, kind, ...(schema ? { schema: handle(schema) } : {}), ...(encoding ? { encoding } : {}), examples: [], pointer: "#/test" };
}

function carrying(body: { contentType: string; bytes: Uint8Array }, contentType = body.contentType): WireRequest {
  return request({ method: "POST", headers: [["content-type", contentType]], bodyBase64: Buffer.from(body.bytes).toString("base64"), bodyBytes: body.bytes.length });
}

const text = (bytes: Uint8Array): string => Buffer.from(bytes).toString("utf8");

const ORDER: Node = {
  type: "object",
  properties: { total: INTEGER, note: STRING, paid: BOOLEAN, tags: STRINGS, meta: { type: "object", properties: { source: STRING, rank: INTEGER } }, lines: { type: "array", items: { type: "object", properties: { sku: STRING, qty: INTEGER } } } },
};

describe("encodeBody and decodeBody", () => {
  it("JSON goes out as JSON text and comes back as the value", () => {
    const json = media("application/json", "json", ORDER);
    const value = { total: 5, note: "hi", tags: ["a"] };
    const encoded = encodeBody(json, value);
    expect(encoded.contentType).toBe("application/json");
    expect(text(encoded.bytes)).toBe('{"total":5,"note":"hi","tags":["a"]}');
    expect(decodeBody([json], carrying(encoded, "application/json; charset=utf-8"))).toEqual({ ok: true, media: json, value });
  });

  it("a form body writes one row per property, repeats an array, and brackets a nested value", () => {
    const form = media("application/x-www-form-urlencoded", "form", ORDER);
    const value = { total: 5, note: "a b&c", paid: true, tags: ["x", "y"], meta: { source: "web", rank: 2 }, lines: [{ sku: "s1", qty: 1 }, { sku: "s2", qty: 3 }] };
    const encoded = encodeBody(form, value);
    expect(text(encoded.bytes)).toBe(
      "total=5&note=a+b%26c&paid=true&tags=x&tags=y&meta[source]=web&meta[rank]=2&lines[0][sku]=s1&lines[0][qty]=1&lines[1][sku]=s2&lines[1][qty]=3",
    );
    expect(decodeBody([form], carrying(encoded))).toEqual({ ok: true, media: form, value });
  });

  it("a form body follows the declared encoding of a property", () => {
    const form = media("application/x-www-form-urlencoded", "form", ORDER, { tags: { style: "form", explode: false } });
    const encoded = encodeBody(form, { tags: ["x", "y z"] });
    expect(text(encoded.bytes)).toBe("tags=x,y+z");
    expect(decodeBody([form], carrying(encoded))).toMatchObject({ ok: true, value: { tags: ["x", "y z"] } });
  });

  it("a form body with one value for an array property reads as a list of one", () => {
    const form = media("application/x-www-form-urlencoded", "form", ORDER);
    expect(decodeBody([form], carrying({ contentType: form.mediaType, bytes: Buffer.from("tags=x&total=7") }))).toMatchObject({ ok: true, value: { tags: ["x"], total: 7 } });
  });

  it("multipart writes a text part, a file part and a JSON part, and reads them back", () => {
    const schema: Node = { type: "object", properties: { total: INTEGER, receipt: { type: "string", format: "binary" }, meta: { type: "object", properties: { source: STRING } } } };
    const multipart = media("multipart/form-data", "multipart", schema, { receipt: { contentType: "application/pdf" } });
    const encoded = encodeBody(multipart, { total: 5, receipt: new Uint8Array([37, 80, 68, 70, 0, 255]), meta: { source: "web" } });
    expect(encoded.contentType).toBe(`multipart/form-data; boundary=${DEFAULT_BOUNDARY}`);
    const wire = Buffer.from(encoded.bytes).toString("latin1");
    expect(wire).toBe(
      [
        `--${DEFAULT_BOUNDARY}`, 'Content-Disposition: form-data; name="total"', "", "5",
        `--${DEFAULT_BOUNDARY}`, 'Content-Disposition: form-data; name="receipt"; filename="receipt"', "Content-Type: application/pdf", "", "%PDF\u0000ÿ",
        `--${DEFAULT_BOUNDARY}`, 'Content-Disposition: form-data; name="meta"', "Content-Type: application/json", "", '{"source":"web"}',
        `--${DEFAULT_BOUNDARY}--`, "",
      ].join("\r\n"),
    );
    const read = decodeBody([multipart], carrying(encoded));
    expect(read).toEqual({
      ok: true,
      media: multipart,
      value: { total: 5, receipt: "%PDF\u0000ÿ", meta: { source: "web" } },
      parts: [
        { name: "total", bytes: 1 },
        { name: "receipt", filename: "receipt", contentType: "application/pdf", bytes: 6 },
        { name: "meta", contentType: "application/json", bytes: 16 },
      ],
    });
    // The decoded file (a latin1 string under format: binary) encodes to the same bytes.
    expect(Buffer.from(encodeBody(multipart, read.ok ? read.value : {}).bytes).equals(Buffer.from(encoded.bytes))).toBe(true);
    expect(text(encodeBody(multipart, { total: 1 }, "b1").bytes)).toContain("--b1--");
  });

  it("bytes and text pass through", () => {
    const bytes = media("application/octet-stream", "bytes");
    const raw = new Uint8Array([0, 1, 254, 255]);
    expect(decodeBody([bytes], carrying(encodeBody(bytes, raw)))).toEqual({ ok: true, media: bytes, value: raw });
    const plain = media("text/plain", "text");
    expect(decodeBody([plain], carrying(encodeBody(plain, "héllo")))).toEqual({ ok: true, media: plain, value: "héllo" });
  });

  it("picks the declared media type by the Content-Type: exact, then type/*, then */*", () => {
    const json = media("application/json", "json");
    const image = media("image/*", "bytes");
    const any = media("*/*", "bytes");
    const body = { contentType: "", bytes: Buffer.from("{}") };
    expect(decodeBody([any, image, json], carrying(body, "Application/JSON"))).toMatchObject({ ok: true, media: json });
    expect(decodeBody([any, image, json], carrying(body, "image/png"))).toMatchObject({ ok: true, media: image });
    expect(decodeBody([any, image, json], carrying(body, "text/csv"))).toMatchObject({ ok: true, media: any });
  });

  it("says why a body cannot be read", () => {
    const json = media("application/json", "json");
    expect(decodeBody([json], request({ bodyBase64: Buffer.from("{}").toString("base64"), bodyBytes: 2 }))).toMatchObject({ ok: false, reason: "no-content-type" });
    expect(decodeBody([json], carrying({ contentType: "text/xml", bytes: Buffer.from("<a/>") }))).toMatchObject({ ok: false, reason: "undeclared-media" });
    expect(decodeBody([json], carrying({ contentType: "application/json", bytes: Buffer.from("{not json") }))).toMatchObject({ ok: false, reason: "malformed" });
    expect(decodeBody([json], carrying({ contentType: "application/json", bytes: Buffer.from("") }))).toMatchObject({ ok: false, reason: "malformed" });
    const cut = { ...carrying({ contentType: "application/json", bytes: Buffer.from('{"a":') }), bodyBytes: 4096 };
    expect(decodeBody([json], cut)).toMatchObject({ ok: false, reason: "malformed" });
    const multipart = media("multipart/form-data", "multipart");
    expect(decodeBody([multipart], carrying({ contentType: "multipart/form-data", bytes: Buffer.from("x") }))).toMatchObject({ ok: false, reason: "malformed" });
  });
});
