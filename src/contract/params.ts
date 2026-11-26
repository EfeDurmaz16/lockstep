/**
 * Parameters and bodies on the wire: the style table of OpenAPI (RFC 6570 expansions), written
 * once, in both directions. Pure functions over a ContractParam or ContractMedia; nothing here
 * reads the client model.
 *
 * Choices where the specification leaves room. Each is one line of code and one row of
 * test/contract-params.test.ts.
 *
 * - Percent-encoding is RFC 3986 strict: everything but A-Z a-z 0-9 - . _ ~ is encoded. With
 *   `allowReserved` the reserved set stays literal except "#", "&", "=" and "+", which would
 *   change how the query is read back.
 * - Separators the style adds are literal ("," "." ";" "=") and separators inside a value are
 *   encoded, so a decoder can tell them apart. spaceDelimited joins with "%20", pipeDelimited
 *   with "%7C" (OpenAPI 3.1.1 and 3.2 write them encoded); the decoder also reads " ", "+" and "|".
 * - deepObject writes literal brackets: color[R]=100. Nesting continues the brackets
 *   (filter[range][gte]=1) and an array inside uses indexes (ids[0]=a). The decoder also reads
 *   encoded brackets, "[]" and a repeated key.
 * - label follows RFC 6570 and OpenAPI 3.1: ".blue,black" for explode false, ".blue.black" for true.
 * - An empty array or object is left out, as RFC 6570 says for an empty list. null is the empty string.
 * - A form body with a nested object and no `encoding` entry uses brackets (what form APIs read),
 *   not the default form style, which would drop the property name.
 */
import type { MediaKind, ParamStyle } from "../graph/types.js";
import { isRecord } from "../source/json.js";
import { header as headerOf, headers as headersOf, type WireRequest, type WireResponse } from "../wirekit/exchange.js";
import type { ContractMedia, ContractParam, DecodedBody, DecodedParam, DecodedPart, EncodedBody, EncodedParam, SchemaHandle } from "./types.js";

type Node = Readonly<Record<string, unknown>>;
type Deref = (node: unknown) => Node;

/* ----------------------------------------------------------------- encoding */

const RESERVED_KEPT = /%(3A|2F|3F|5B|5D|40|21|24|27|28|29|2A|2C|3B)/g;

/** RFC 3986 strict. */
function strict(text: string): string {
  return encodeURIComponent(text).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encoder(allowReserved: boolean): (text: string) => string {
  if (!allowReserved) return strict;
  return (text) => strict(text).replace(RESERVED_KEPT, (escape) => decodeURIComponent(escape));
}

/** A query or form name: encoded, with the brackets of a declared name such as `expand[]` left as written. */
function encodeName(name: string): string {
  return strict(name).replace(/%5B/g, "[").replace(/%5D/g, "]");
}

function scalarText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  return JSON.stringify(value);
}

type Shaped = { kind: "primitive"; text: string } | { kind: "array"; items: string[] } | { kind: "object"; entries: Array<[string, string]> };

function shape(value: unknown): Shaped {
  if (Array.isArray(value)) return { kind: "array", items: value.map(scalarText) };
  if (isRecord(value)) return { kind: "object", entries: Object.entries(value).filter(([, item]) => item !== undefined).map(([name, item]) => [name, scalarText(item)]) };
  return { kind: "primitive", text: scalarText(value) };
}

const isEmpty = (shaped: Shaped): boolean => (shaped.kind === "array" && shaped.items.length === 0) || (shaped.kind === "object" && shaped.entries.length === 0);

const DELIMITER: Readonly<Record<string, string>> = { spaceDelimited: "%20", pipeDelimited: "%7C", tsv: "%09" };

/** `name[a][0]=text` rows for a nested value. */
function bracketRows(prefix: string, value: unknown, encode: (text: string) => string, out: Array<[string, string]>): void {
  if (Array.isArray(value)) value.forEach((item, index) => bracketRows(`${prefix}[${index}]`, item, encode, out));
  else if (isRecord(value)) {
    for (const [name, item] of Object.entries(value)) if (item !== undefined) bracketRows(`${prefix}[${encodeName(name)}]`, item, encode, out);
  } else out.push([prefix, encode(scalarText(value))]);
}

function simpleText(shaped: Shaped, explode: boolean, encode: (text: string) => string): string {
  if (shaped.kind === "primitive") return encode(shaped.text);
  if (shaped.kind === "array") return shaped.items.map(encode).join(",");
  return shaped.entries.map(([name, text]) => `${encode(name)}${explode ? "=" : ","}${encode(text)}`).join(",");
}

function pathText(style: ParamStyle, wire: string, shaped: Shaped, encode: (text: string) => string): string {
  const { explode } = style;
  if (style.style === "label") {
    if (shaped.kind === "primitive") return `.${encode(shaped.text)}`;
    if (shaped.kind === "array") return `.${shaped.items.map(encode).join(explode ? "." : ",")}`;
    return `.${shaped.entries.map(([name, text]) => `${encode(name)}${explode ? "=" : ","}${encode(text)}`).join(explode ? "." : ",")}`;
  }
  if (style.style === "matrix") {
    const name = encode(wire);
    if (shaped.kind === "primitive") return shaped.text === "" ? `;${name}` : `;${name}=${encode(shaped.text)}`;
    if (shaped.kind === "array") return explode ? shaped.items.map((item) => `;${name}=${encode(item)}`).join("") : `;${name}=${shaped.items.map(encode).join(",")}`;
    return explode
      ? shaped.entries.map(([key, text]) => `;${encode(key)}=${encode(text)}`).join("")
      : `;${name}=${shaped.entries.flatMap(([key, text]) => [encode(key), encode(text)]).join(",")}`;
  }
  return simpleText(shaped, explode, encode);
}

function queryRows(style: ParamStyle, wire: string, value: unknown, encode: (text: string) => string): Array<[string, string]> {
  const name = encodeName(wire);
  const shaped = shape(value);
  if (style.style === "deepObject" && shaped.kind !== "primitive") {
    const out: Array<[string, string]> = [];
    bracketRows(name, value, encode, out);
    return out;
  }
  if (shaped.kind === "primitive") return [[name, encode(shaped.text)]];
  const delimiter = DELIMITER[style.style];
  if (shaped.kind === "array") {
    if (delimiter !== undefined) return [[name, shaped.items.map(encode).join(delimiter)]];
    return style.explode ? shaped.items.map((item) => [name, encode(item)]) : [[name, shaped.items.map(encode).join(",")]];
  }
  if (delimiter !== undefined) return [[name, shaped.entries.flatMap(([key, text]) => [encode(key), encode(text)]).join(delimiter)]];
  return style.explode
    ? shaped.entries.map(([key, text]) => [encodeName(key), encode(text)])
    : [[name, shaped.entries.flatMap(([key, text]) => [encode(key), encode(text)]).join(",")]];
}

function headerText(style: ParamStyle, shaped: Shaped): string {
  return simpleText(shaped, style.explode, (text) => text);
}

function cookieText(style: ParamStyle, wire: string, shaped: Shaped): string {
  if (shaped.kind === "primitive") return `${wire}=${strict(shaped.text)}`;
  if (shaped.kind === "array") {
    return style.explode ? shaped.items.map((item) => `${wire}=${strict(item)}`).join("; ") : `${wire}=${shaped.items.map(strict).join(",")}`;
  }
  return style.explode
    ? shaped.entries.map(([name, text]) => `${strict(name)}=${strict(text)}`).join("; ")
    : `${wire}=${shaped.entries.flatMap(([name, text]) => [strict(name), strict(text)]).join(",")}`;
}

const isJsonMedia = (mediaType: string): boolean => /[/+]json\b/i.test(mediaType);

/**
 * The style table. Covers simple, form, spaceDelimited, pipeDelimited, deepObject, label, matrix
 * (and Swagger 2 tsv) with explode true and false, allowReserved, and `content` parameters. Pure.
 * `undefined` and an empty array or object give {}.
 */
export function encodeParam(param: ContractParam, value: unknown): EncodedParam {
  if (value === undefined) return {};
  const { decl } = param;
  const content = param.contentMediaType;
  const encode = encoder(param.allowReserved && decl.in === "query");
  if (content !== undefined) {
    const text = isJsonMedia(content) ? JSON.stringify(value) : scalarText(value);
    if (decl.in === "path") return { pathSegment: strict(text) };
    if (decl.in === "query") return { query: [[encodeName(decl.wire), encode(text)]] };
    if (decl.in === "header") return { header: text };
    return { cookie: `${decl.wire}=${strict(text)}` };
  }
  const shaped = shape(value);
  if (isEmpty(shaped)) return {};
  if (decl.in === "path") return { pathSegment: pathText(decl.style, decl.wire, shaped, strict) };
  if (decl.in === "query") return { query: queryRows(decl.style, decl.wire, value, encode) };
  if (decl.in === "header") return { header: headerText(decl.style, shaped) };
  return { cookie: cookieText(decl.style, decl.wire, shaped) };
}

/** The query string of encoded rows, without the leading "?". */
export function queryText(rows: ReadonlyArray<readonly [name: string, value: string]>): string {
  return rows.map(([name, value]) => `${name}=${value}`).join("&");
}

/* --------------------------------------------------------- reading a schema */

function typesOf(node: Node, deref: Deref, depth = 0): Set<string> {
  const out = new Set<string>();
  const type = node.type;
  if (typeof type === "string") out.add(type);
  else if (Array.isArray(type)) for (const entry of type) if (typeof entry === "string") out.add(entry);
  if (node.nullable === true || node["x-nullable"] === true) out.add("null");
  if (out.size === 0 && Array.isArray(node.enum)) {
    for (const item of node.enum) out.add(item === null ? "null" : Number.isInteger(item) ? "integer" : Array.isArray(item) ? "array" : typeof item);
  }
  if (out.size === 0 && node.const !== undefined) out.add(node.const === null ? "null" : typeof node.const);
  if (out.size === 0 && isRecord(node.properties)) out.add("object");
  if (out.size === 0 && node.items !== undefined) out.add("array");
  if (out.size === 0 && depth < 6) {
    for (const keyword of ["anyOf", "oneOf", "allOf"] as const) {
      const list = node[keyword];
      if (Array.isArray(list)) for (const branch of list) for (const found of typesOf(deref(branch), deref, depth + 1)) out.add(found);
    }
  }
  return out;
}

type ValueKind = "array" | "object" | "primitive";

function kindOf(node: Node, deref: Deref): ValueKind {
  const types = typesOf(node, deref);
  if (types.has("array")) return "array";
  if (types.has("object")) return "object";
  return "primitive";
}

/** The node that says what array items are, looking through anyOf, oneOf and allOf. */
function itemsOf(node: Node, deref: Deref, depth = 0): Node {
  if (isRecord(node.items)) return deref(node.items);
  if (depth < 6) {
    for (const keyword of ["anyOf", "oneOf", "allOf"] as const) {
      const list = node[keyword];
      if (!Array.isArray(list)) continue;
      for (const branch of list) {
        const found = itemsOf(deref(branch), deref, depth + 1);
        if (Object.keys(found).length > 0) return found;
      }
    }
  }
  return {};
}

function propertiesOf(node: Node, deref: Deref, depth = 0): Record<string, Node> {
  const out: Record<string, Node> = {};
  if (isRecord(node.properties)) for (const [name, value] of Object.entries(node.properties)) out[name] = deref(value);
  if (depth < 6) {
    for (const keyword of ["allOf", "anyOf", "oneOf"] as const) {
      const list = node[keyword];
      if (!Array.isArray(list)) continue;
      for (const branch of list) for (const [name, value] of Object.entries(propertiesOf(deref(branch), deref, depth + 1))) out[name] ??= value;
    }
  }
  return out;
}

function propertyOf(node: Node, name: string, deref: Deref): Node {
  return propertiesOf(node, deref)[name] ?? (isRecord(node.additionalProperties) ? deref(node.additionalProperties) : {});
}

const NUMBER_TEXT = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const INTEGER_TEXT = /^-?(?:0|[1-9]\d*)$/;

/**
 * Spellings of a form or query value that OpenAPI leaves to the implementation and the decoder read
 * anyway: `True` for a boolean (OAS 3.1.1 Appendix B leaves typed text to the implementation and
 * recommends `true`), an array of objects without its index. The judge names them in one advisory
 * finding; the value they spell is judged like any other.
 */
export type Spellings = Set<string>;

/**
 * Wire text as the JSON value the schema asks for. Text the schema's type cannot read stays a string,
 * for the validator to report. With `notes`, a boolean in another letter case is read and noted.
 */
function coerce(text: string, node: Node, deref: Deref, notes?: Spellings): unknown {
  const types = typesOf(node, deref);
  if (types.size === 0 || types.has("string")) return text;
  if (types.has("integer") && INTEGER_TEXT.test(text)) return Number(text);
  if (types.has("number") && NUMBER_TEXT.test(text)) return Number(text);
  if (types.has("boolean") && (text === "true" || text === "false")) return text === "true";
  if (types.has("boolean") && notes && /^(true|false)$/i.test(text)) {
    notes.add(`a boolean written ${text}`);
    return text.toLowerCase() === "true";
  }
  if (types.has("null") && text === "") return null;
  return text;
}

/* ----------------------------------------------------------------- decoding */

class Malformed extends Error {}
class WrongStyle extends Error {}

function percentDecode(text: string, plusIsSpace: boolean): string {
  try {
    return decodeURIComponent(plusIsSpace ? text.replace(/\+/g, " ") : text);
  } catch {
    throw new Malformed(`"${text}" is not valid percent-encoding`);
  }
}

function pairsOf(raw: string): Array<[name: string, value: string]> {
  if (raw === "") return [];
  return raw.split("&").filter((pair) => pair !== "").map((pair): [string, string] => {
    const cut = pair.indexOf("=");
    return cut < 0 ? [pair, ""] : [pair.slice(0, cut), pair.slice(cut + 1)];
  });
}

/** "+" is a space and percent escapes are decoded; text that does not decode stays as sent. The lenient reading every caller outside the decoders uses. */
export function formDecode(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text;
  }
}

/** name=value pairs of a raw query in wire order, each side read with formDecode. A key with no "=" has the value "". */
export function queryPairs(query: string): Array<[name: string, value: string]> {
  return pairsOf(query).map(([name, value]): [string, string] => [formDecode(name), formDecode(value)]);
}

function objectFromList(parts: readonly string[], node: Node, deref: Deref, decode: (text: string) => string): Record<string, unknown> {
  if (parts.length % 2 !== 0) throw new WrongStyle(`${parts.length} comma-separated parts cannot be read as name,value pairs`);
  const out: Record<string, unknown> = {};
  for (let i = 0; i < parts.length; i += 2) {
    const name = decode(parts[i]!);
    out[name] = coerce(decode(parts[i + 1]!), propertyOf(node, name, deref), deref);
  }
  return out;
}

function objectFromPairs(parts: readonly string[], node: Node, deref: Deref, decode: (text: string) => string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const part of parts) {
    const cut = part.indexOf("=");
    if (cut < 0) throw new WrongStyle(`"${part}" is not a name=value pair`);
    const name = decode(part.slice(0, cut));
    out[name] = coerce(decode(part.slice(cut + 1)), propertyOf(node, name, deref), deref);
  }
  return out;
}

/** A bracket path: "filter[range][gte]" is ["filter", "range", "gte"]; "ids[]" is ["ids", ""]. */
function bracketPath(name: string): string[] | undefined {
  const open = name.indexOf("[");
  if (open < 0) return [name];
  const tokens = [name.slice(0, open)];
  const rest = name.slice(open);
  const pattern = /\[([^\]]*)\]/y;
  let at = 0;
  while (at < rest.length) {
    pattern.lastIndex = at;
    const found = pattern.exec(rest);
    if (!found) return undefined;
    tokens.push(found[1]!);
    at = pattern.lastIndex;
  }
  return tokens;
}

type Tree = string | Tree[] | { [name: string]: Tree };

interface Row { tokens: readonly string[]; text: string }

/** Bracket rows as a tree of text. "" as a token (`ids[]`) and a repeated path both make an array. */
function buildTree(rows: readonly Row[]): Tree {
  const leaves = rows.filter((row) => row.tokens.length === 0);
  if (leaves.length === rows.length) return leaves.length === 1 ? leaves[0]!.text : leaves.map((row) => row.text);
  const deeper = rows.filter((row) => row.tokens.length > 0);
  if (deeper.every((row) => row.tokens[0] === "")) return deeper.map((row) => buildTree([{ tokens: row.tokens.slice(1), text: row.text }]));
  const groups = new Map<string, Row[]>();
  for (const row of deeper) {
    const list = groups.get(row.tokens[0]!) ?? [];
    list.push({ tokens: row.tokens.slice(1), text: row.text });
    groups.set(row.tokens[0]!, list);
  }
  const out: { [name: string]: Tree } = {};
  for (const [name, list] of groups) out[name] = buildTree(list);
  return out;
}

/** The text tree as JSON values: numeric keys from 0 become an array, leaves are read by the schema. */
function finalize(tree: Tree, node: Node, deref: Deref, notes?: Spellings): unknown {
  if (typeof tree === "string") {
    return kindOf(node, deref) === "array" ? [coerce(tree, itemsOf(node, deref), deref, notes)] : coerce(tree, node, deref, notes);
  }
  if (Array.isArray(tree)) {
    const items = itemsOf(node, deref);
    return tree.map((item) => (typeof item === "string" ? coerce(item, items, deref, notes) : finalize(item, items, deref, notes)));
  }
  const names = Object.keys(tree);
  const indexed = names.length > 0 && names.every((name, index) => name === String(index));
  if (indexed && kindOf(node, deref) !== "object") {
    const items = itemsOf(node, deref);
    return names.map((name) => {
      const item = tree[name]!;
      return typeof item === "string" ? coerce(item, items, deref, notes) : finalize(item, items, deref, notes);
    });
  }
  // a[k]=x where the schema says an array of objects: one item written without its index. OpenAPI
  // defines deepObject for an object of scalars only, so no spelling of a nested array is wrong by
  // the document; this one is read as the one-item array it spells.
  if (notes && names.length > 0 && kindOf(node, deref) === "array" && !typesOf(node, deref).has("object") && kindOf(itemsOf(node, deref), deref) === "object") {
    notes.add("an array of objects written without its index");
    return [finalize(tree, itemsOf(node, deref), deref, notes)];
  }
  const out: Record<string, unknown> = {};
  for (const name of names) out[name] = finalize(tree[name]!, propertyOf(node, name, deref), deref, notes);
  return out;
}

const splitDelimited = (raw: string, style: ParamStyle["style"]): string[] =>
  style === "spaceDelimited" ? raw.split(/%20|\+| /) : style === "pipeDelimited" ? raw.split(/%7C|\|/i) : style === "tsv" ? raw.split(/%09|\t/) : raw.split(",");

function decodeQuery(param: ContractParam, request: WireRequest, node: Node, deref: Deref): DecodedParam {
  const notes: Spellings = new Set();
  const read = readQuery(param, request, node, deref, notes);
  return read.ok && notes.size > 0 ? { ...read, spellings: [...notes] } : read;
}

function readQuery(param: ContractParam, request: WireRequest, node: Node, deref: Deref, notes: Spellings): DecodedParam {
  const { decl } = param;
  const { style, explode } = decl.style;
  const decode = (text: string): string => percentDecode(text, true);
  const pairs = pairsOf(request.query).map(([name, value]): [string, string] => [decode(name), value]);
  const own = pairs.filter(([name]) => name === decl.wire).map(([, value]) => value);
  const absent: DecodedParam = { ok: true, present: false, value: undefined };

  if (param.contentMediaType !== undefined) {
    if (own.length === 0) return absent;
    const text = decode(own[0]!);
    if (!isJsonMedia(param.contentMediaType)) return { ok: true, present: true, value: text };
    try {
      return { ok: true, present: true, value: JSON.parse(text) as unknown };
    } catch {
      throw new Malformed(`the value of "${decl.wire}" is declared as ${param.contentMediaType} and is not JSON`);
    }
  }

  const kind = kindOf(node, deref);
  const bracketed = pairs.filter(([name]) => name.startsWith(`${decl.wire}[`));

  if (style === "deepObject" && kind === "array") {
    // OpenAPI defines deepObject for objects only. For an array the spellings in use are a[0]=x,
    // a[]=x and a=x repeated; none is wrong by the document, so all three are read.
    if (own.length === 0 && bracketed.length === 0) return absent;
    const items = itemsOf(node, deref);
    const rows: Row[] = [];
    for (const [name, value] of bracketed) {
      const tokens = bracketPath(name);
      if (!tokens) throw new Malformed(`"${name}" is not a bracket path`);
      rows.push({ tokens: tokens.slice(1), text: decode(value) });
    }
    const listed = rows.length === 0 ? [] : finalize(buildTree(rows), node, deref, notes);
    return { ok: true, present: true, value: [...own.map((text) => coerce(decode(text), items, deref, notes)), ...(Array.isArray(listed) ? listed : [listed])] };
  }

  if (style === "deepObject" && kind !== "primitive") {
    if (bracketed.length === 0) {
      if (own.length === 0) return absent;
      throw new WrongStyle(`"${decl.wire}" is declared deepObject (${decl.wire}[key]=value) and was sent as one value: ${decl.wire}=${own[0]}`);
    }
    const rows: Row[] = [];
    for (const [name, value] of bracketed) {
      const tokens = bracketPath(name);
      if (!tokens) throw new Malformed(`"${name}" is not a bracket path`);
      rows.push({ tokens: tokens.slice(1), text: decode(value) });
    }
    return { ok: true, present: true, value: finalize(buildTree(rows), node, deref, notes) };
  }

  if (kind === "object" && style === "form" && explode) {
    const out: Record<string, unknown> = {};
    for (const [name, schema] of Object.entries(propertiesOf(node, deref))) {
      const found = pairs.filter(([key]) => key === name).map(([, value]) => decode(value));
      if (found.length === 0) continue;
      out[name] = kindOf(schema, deref) === "array" ? found.map((text) => coerce(text, itemsOf(schema, deref), deref, notes)) : coerce(found[0]!, schema, deref, notes);
    }
    return Object.keys(out).length === 0 ? absent : { ok: true, present: true, value: out };
  }

  if (own.length === 0) {
    if (bracketed.length > 0) throw new WrongStyle(`"${decl.wire}" is declared ${style} and was sent with brackets (${bracketed[0]![0]}=...)`);
    return absent;
  }

  if (kind === "primitive") {
    if (own.length > 1) throw new WrongStyle(`"${decl.wire}" is declared as one value and was sent ${own.length} times`);
    return { ok: true, present: true, value: coerce(decode(own[0]!), node, deref, notes) };
  }

  if (kind === "array") {
    const items = itemsOf(node, deref);
    const read = (text: string): unknown => coerce(decode(text), items, deref, notes);
    if (style === "form" && explode) {
      const itemTypes = typesOf(items, deref);
      if (own.length === 1 && own[0]!.includes(",") && itemTypes.size > 0 && !itemTypes.has("string")) {
        throw new WrongStyle(`"${decl.wire}" is declared explode: true (one ${decl.wire}=value per item) and was sent comma-joined: ${own[0]}`);
      }
      return { ok: true, present: true, value: own.map(read) };
    }
    if (own.length > 1) throw new WrongStyle(`"${decl.wire}" is declared ${style} with explode: false (one ${decl.wire}=a,b) and was sent ${own.length} times`);
    return { ok: true, present: true, value: own[0] === "" ? [] : splitDelimited(own[0]!, style).map(read) };
  }

  // An object in one value: name,value,name,value.
  if (own.length > 1) throw new WrongStyle(`"${decl.wire}" is declared as one value and was sent ${own.length} times`);
  return { ok: true, present: true, value: objectFromList(splitDelimited(own[0]!, style), node, deref, decode) };
}

/** The segment of the request path whose decoded text is `decoded`, as it was sent. matchRoute hands back decoded values. */
function rawSegment(path: string, decoded: string): string {
  for (const segment of path.split("/")) {
    try {
      if (segment !== decoded && decodeURIComponent(segment) === decoded) return segment;
    } catch {
      // Not percent-encoding: not this segment.
    }
  }
  return decoded;
}

function decodePath(param: ContractParam, request: WireRequest, pathValues: Readonly<Record<string, string>>, node: Node, deref: Deref): DecodedParam {
  const { decl } = param;
  const given = pathValues[decl.wire];
  if (given === undefined) return { ok: true, present: false, value: undefined };
  const { style, explode } = decl.style;
  const decode = (text: string): string => percentDecode(text, false);
  let raw = rawSegment(request.path, given);
  if (param.contentMediaType !== undefined) {
    if (!isJsonMedia(param.contentMediaType)) return { ok: true, present: true, value: given };
    try {
      return { ok: true, present: true, value: JSON.parse(given) as unknown };
    } catch {
      throw new Malformed(`the value of "${decl.wire}" is declared as ${param.contentMediaType} and is not JSON`);
    }
  }
  const kind = kindOf(node, deref);
  const items = itemsOf(node, deref);
  const readItem = (text: string): unknown => coerce(decode(text), items, deref);

  if (style === "label") {
    if (!raw.startsWith(".")) throw new WrongStyle(`"${decl.wire}" is declared label (a leading ".") and was sent as ${raw}`);
    raw = raw.slice(1);
    if (kind === "primitive") return { ok: true, present: true, value: coerce(decode(raw), node, deref) };
    const parts = raw.split(explode ? "." : ",");
    if (kind === "array") return { ok: true, present: true, value: parts.map(readItem) };
    return { ok: true, present: true, value: explode ? objectFromPairs(parts, node, deref, decode) : objectFromList(parts, node, deref, decode) };
  }

  if (style === "matrix") {
    if (!raw.startsWith(";")) throw new WrongStyle(`"${decl.wire}" is declared matrix (a leading ";") and was sent as ${raw}`);
    const parts = raw.slice(1).split(";");
    const named = parts.filter((part) => decode(part.split("=", 1)[0]!) === decl.wire).map((part) => (part.includes("=") ? part.slice(part.indexOf("=") + 1) : ""));
    if (kind === "object" && explode) return { ok: true, present: true, value: objectFromPairs(parts, node, deref, decode) };
    if (named.length === 0) throw new WrongStyle(`"${decl.wire}" is declared matrix (;${decl.wire}=value) and was sent as ${raw}`);
    if (kind === "primitive") return { ok: true, present: true, value: coerce(decode(named[0]!), node, deref) };
    if (kind === "array") return { ok: true, present: true, value: explode ? named.map(readItem) : named[0]!.split(",").map(readItem) };
    return { ok: true, present: true, value: objectFromList(named[0]!.split(","), node, deref, decode) };
  }

  if (kind === "primitive") return { ok: true, present: true, value: coerce(decode(raw), node, deref) };
  const parts = raw.split(",");
  if (kind === "array") return { ok: true, present: true, value: parts.map(readItem) };
  return { ok: true, present: true, value: explode ? objectFromPairs(parts, node, deref, decode) : objectFromList(parts, node, deref, decode) };
}

function decodeHeader(param: ContractParam, request: WireRequest, node: Node, deref: Deref): DecodedParam {
  const { decl } = param;
  const raw = headerOf(request, decl.wire);
  if (raw === undefined) return { ok: true, present: false, value: undefined };
  const plain = (text: string): string => text;
  if (param.contentMediaType !== undefined && isJsonMedia(param.contentMediaType)) {
    try {
      return { ok: true, present: true, value: JSON.parse(raw) as unknown };
    } catch {
      throw new Malformed(`the header "${decl.wire}" is declared as ${param.contentMediaType} and is not JSON`);
    }
  }
  const kind = kindOf(node, deref);
  if (kind === "primitive") return { ok: true, present: true, value: coerce(raw, node, deref) };
  const parts = raw.split(",").map((part) => part.trim());
  if (kind === "array") return { ok: true, present: true, value: parts.map((part) => coerce(part, itemsOf(node, deref), deref)) };
  return { ok: true, present: true, value: decl.style.explode ? objectFromPairs(parts, node, deref, plain) : objectFromList(parts, node, deref, plain) };
}

function decodeCookie(param: ContractParam, request: WireRequest, node: Node, deref: Deref): DecodedParam {
  const { decl } = param;
  const decode = (text: string): string => percentDecode(text, false);
  const cookies = headersOf(request, "cookie").flatMap((line) => line.split(/;\s*/)).filter(Boolean).map((pair): [string, string] => {
    const cut = pair.indexOf("=");
    return cut < 0 ? [pair, ""] : [pair.slice(0, cut).trim(), pair.slice(cut + 1)];
  });
  const kind = kindOf(node, deref);
  if (kind === "object" && decl.style.explode) {
    const out: Record<string, unknown> = {};
    for (const [name, schema] of Object.entries(propertiesOf(node, deref))) {
      const found = cookies.find(([key]) => decode(key) === name);
      if (found) out[name] = coerce(decode(found[1]), schema, deref);
    }
    return Object.keys(out).length === 0 ? { ok: true, present: false, value: undefined } : { ok: true, present: true, value: out };
  }
  const own = cookies.filter(([name]) => name === decl.wire).map(([, value]) => value);
  if (own.length === 0) return { ok: true, present: false, value: undefined };
  if (param.contentMediaType !== undefined && isJsonMedia(param.contentMediaType)) {
    try {
      return { ok: true, present: true, value: JSON.parse(decode(own[0]!)) as unknown };
    } catch {
      throw new Malformed(`the cookie "${decl.wire}" is declared as ${param.contentMediaType} and is not JSON`);
    }
  }
  if (kind === "primitive") return { ok: true, present: true, value: coerce(decode(own[0]!), node, deref) };
  const items = itemsOf(node, deref);
  if (kind === "array") {
    const texts = decl.style.explode ? own : own[0]!.split(",");
    return { ok: true, present: true, value: texts.map((text) => coerce(decode(text), items, deref)) };
  }
  return { ok: true, present: true, value: objectFromList(own[0]!.split(","), node, deref, decode) };
}

/**
 * Reads the parameter back out of a request the way a server following the document would.
 * pathValues comes from the route match (`Contract.route(...).params`, already percent-decoded).
 * Values come back as the JSON type the schema declares ("10" as 10 for an integer); text the
 * declared type cannot read stays a string, so the schema check names the fault.
 */
export function decodeParam(param: ContractParam, request: WireRequest, pathValues: Readonly<Record<string, string>>): DecodedParam {
  const node = param.schema.node();
  const deref: Deref = (value) => param.schema.deref(value);
  try {
    if (param.decl.in === "query") return decodeQuery(param, request, node, deref);
    if (param.decl.in === "path") return decodePath(param, request, pathValues, node, deref);
    if (param.decl.in === "header") return decodeHeader(param, request, node, deref);
    return decodeCookie(param, request, node, deref);
  } catch (error) {
    if (error instanceof WrongStyle) return { ok: false, reason: "style", detail: error.message };
    if (error instanceof Malformed) return { ok: false, reason: "malformed", detail: error.message };
    throw error;
  }
}

/**
 * Added to DESIGN 3.2. The query keys of a request that no declared query parameter accounts
 * for, decoded, in wire order, each once. A key is accounted for when it is a parameter's name,
 * `name[...]` of a deepObject parameter, or a property of an exploded form object (which puts
 * its properties on the wire as top-level keys). An object parameter that allows additional
 * properties accounts for every key. Credentials sent in the query are the caller's to subtract.
 */
/**
 * True when the document does not fix one wire spelling for this parameter: a deepObject array.
 * Its value is compared after decoding, never pair by pair.
 */
export function wireFormIsOpen(param: ContractParam): boolean {
  if (param.decl.style.style !== "deepObject" || param.contentMediaType !== undefined) return false;
  return kindOf(param.schema.node(), (value) => param.schema.deref(value)) === "array";
}

/** An urlencoded body read by the media's schema and encoding, as `decodeBody` reads one off the wire. */
export function decodeFormText(media: ContractMedia, text: string): unknown {
  return decodeForm(media, text);
}

export function undeclaredQueryKeys(params: readonly ContractParam[], request: WireRequest): string[] {
  const names = new Set<string>();
  const prefixes: string[] = [];
  for (const param of params) {
    if (param.decl.in !== "query") continue;
    names.add(param.decl.wire);
    if (param.contentMediaType !== undefined) continue;
    const node = param.schema.node();
    const deref: Deref = (value) => param.schema.deref(value);
    const kind = kindOf(node, deref);
    if (param.decl.style.style === "deepObject" && kind !== "primitive") prefixes.push(`${param.decl.wire}[`);
    if (kind !== "object") continue;
    if (param.decl.style.style === "deepObject") continue;
    else if (param.decl.style.style === "form" && param.decl.style.explode) {
      if (node.additionalProperties !== undefined && node.additionalProperties !== false) return [];
      for (const name of Object.keys(propertiesOf(node, deref))) names.add(name);
    }
  }
  const out: string[] = [];
  for (const [raw] of pairsOf(request.query)) {
    let name = raw;
    try {
      name = percentDecode(raw, true);
    } catch {
      // Broken percent-encoding: reported under the name as sent.
    }
    if (names.has(name) || prefixes.some((prefix) => name.startsWith(prefix)) || out.includes(name)) continue;
    out.push(name);
  }
  return out;
}

/* ------------------------------------------------------------------- bodies */

/** The boundary `encodeBody` writes when the caller gives none. Fixed: the function is pure. */
export const DEFAULT_BOUNDARY = "lockstep-boundary-7d3f9a1c";

/** A file in a multipart value: bytes, or bytes with a name and a type. */
export interface FileValue { filename: string; bytes: Uint8Array; contentType?: string }

function isFileValue(value: unknown): value is FileValue {
  return isRecord(value) && typeof value.filename === "string" && value.bytes instanceof Uint8Array;
}

const utf8 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, "utf8"));

function formEncode(text: string): string {
  return strict(text).replace(/%20/g, "+");
}

function formRows(media: ContractMedia, value: Record<string, unknown>): Array<[string, string]> {
  const rows: Array<[string, string]> = [];
  for (const [name, item] of Object.entries(value)) {
    if (item === undefined) continue;
    const declared = media.encoding?.[name];
    const nested = isRecord(item) || (Array.isArray(item) && item.some((entry) => isRecord(entry) || Array.isArray(entry)));
    if (nested && (declared?.style === undefined || declared.style === "deepObject")) bracketRows(encodeName(name), item, formEncode, rows);
    else {
      const style: ParamStyle = { style: declared?.style ?? "form", explode: declared?.explode ?? true };
      rows.push(...queryRows(style, name, item, strict).map(([key, text]): [string, string] => [key, text.replace(/%20/g, "+")]));
    }
  }
  return rows;
}

function multipartBytes(media: ContractMedia, value: Record<string, unknown>, boundary: string): Uint8Array {
  const chunks: Buffer[] = [];
  const properties = media.schema ? propertiesOf(media.schema.node(), (node) => media.schema!.deref(node)) : {};
  const quote = (text: string): string => text.replace(/["\r\n]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
  const part = (name: string, bytes: Uint8Array, contentType?: string, filename?: string): void => {
    let head = `--${boundary}\r\nContent-Disposition: form-data; name="${quote(name)}"`;
    if (filename !== undefined) head += `; filename="${quote(filename)}"`;
    head += "\r\n";
    if (contentType !== undefined) head += `Content-Type: ${contentType}\r\n`;
    chunks.push(Buffer.from(`${head}\r\n`, "utf8"), Buffer.from(bytes), Buffer.from("\r\n", "utf8"));
  };
  for (const [name, whole] of Object.entries(value)) {
    if (whole === undefined) continue;
    const declared = media.encoding?.[name]?.contentType;
    const schema = properties[name] ?? {};
    const binary = (node: Node): boolean => node.format === "binary";
    const itemSchema = media.schema ? itemsOf(schema, (node) => media.schema!.deref(node)) : {};
    for (const item of Array.isArray(whole) ? whole : [whole]) {
      const fileSchema = Array.isArray(whole) ? binary(itemSchema) : binary(schema);
      if (item instanceof Uint8Array) part(name, item, declared ?? "application/octet-stream", name);
      else if (isFileValue(item)) part(name, item.bytes, item.contentType ?? declared ?? "application/octet-stream", item.filename);
      else if (typeof item === "string" && fileSchema) part(name, new Uint8Array(Buffer.from(item, "latin1")), declared ?? "application/octet-stream", name);
      else if (isRecord(item) || Array.isArray(item)) part(name, utf8(JSON.stringify(item)), declared ?? "application/json");
      else part(name, utf8(scalarText(item)), declared);
    }
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));
  return new Uint8Array(Buffer.concat(chunks));
}

/**
 * A value as the bytes of one declared media type. json: JSON text. form: urlencoded rows (per
 * property `encoding`, form and explode true by default, "+" for a space). multipart: one part per
 * property and per array item; a Uint8Array, a FileValue, or a string under `format: binary` is a
 * file part; an object is a JSON part. bytes: a Uint8Array as is. text: the text.
 */
export function encodeBody(media: ContractMedia, value: unknown, boundary: string = DEFAULT_BOUNDARY): EncodedBody {
  const kind: MediaKind = media.kind;
  if (kind === "form") {
    const rows = isRecord(value) ? formRows(media, value) : [];
    return { contentType: media.mediaType, bytes: isRecord(value) ? utf8(queryText(rows)) : utf8(scalarText(value)) };
  }
  if (kind === "multipart") {
    return { contentType: `${media.mediaType}; boundary=${boundary}`, bytes: multipartBytes(media, isRecord(value) ? value : {}, boundary) };
  }
  if (value instanceof Uint8Array) return { contentType: media.mediaType, bytes: value };
  if (kind === "json") return { contentType: media.mediaType, bytes: utf8(JSON.stringify(value)) };
  if (kind === "jsonl" && Array.isArray(value)) return { contentType: media.mediaType, bytes: utf8(value.map((line) => JSON.stringify(line)).join("\n")) };
  return { contentType: media.mediaType, bytes: utf8(typeof value === "string" ? value : kind === "bytes" || kind === "text" ? scalarText(value) : JSON.stringify(value)) };
}

const essence = (mediaType: string): string => (mediaType.split(";", 1)[0] ?? "").trim().toLowerCase();

function declaredMedia(media: readonly ContractMedia[], sent: string): ContractMedia | undefined {
  const exact = media.find((entry) => essence(entry.mediaType) === sent);
  if (exact) return exact;
  const [type] = sent.split("/");
  return media.find((entry) => essence(entry.mediaType) === `${type}/*`) ?? media.find((entry) => essence(entry.mediaType) === "*/*");
}

function schemaReader(schema: SchemaHandle | undefined): { node: Node; deref: Deref } {
  return schema ? { node: schema.node(), deref: (value) => schema.deref(value) } : { node: {}, deref: (value) => (isRecord(value) ? value : {}) };
}

function decodeForm(media: ContractMedia, text: string, notes?: Spellings): unknown {
  const { node, deref } = schemaReader(media.schema);
  const rows: Row[] = [];
  for (const [rawName, rawValue] of pairsOf(text)) {
    const name = percentDecode(rawName, true);
    const tokens = bracketPath(name);
    if (!tokens) throw new Malformed(`"${name}" is not a bracket path`);
    const declared = media.encoding?.[tokens[0]!];
    if (tokens.length === 1 && declared?.explode === false && kindOf(propertyOf(node, tokens[0]!, deref), deref) === "array") {
      for (const part of splitDelimited(rawValue, declared.style ?? "form")) rows.push({ tokens: [name, ""], text: percentDecode(part, true) });
    } else rows.push({ tokens, text: percentDecode(rawValue, true) });
  }
  if (rows.length === 0) return {};
  const tree = buildTree(rows);
  const out: Record<string, unknown> = {};
  if (typeof tree === "string" || Array.isArray(tree)) return out;
  for (const [name, value] of Object.entries(tree)) out[name] = finalize(value, propertyOf(node, name, deref), deref, notes);
  return out;
}

function indexOfBytes(buffer: Buffer, needle: Buffer, from: number): number {
  return buffer.indexOf(needle, from);
}

function decodeMultipart(media: ContractMedia, contentType: string, body: Buffer, notes?: Spellings): { value: unknown; parts: DecodedPart[] } {
  const boundary = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  const token = boundary?.[1] ?? boundary?.[2];
  if (!token) throw new Malformed("the Content-Type has no multipart boundary");
  const { node, deref } = schemaReader(media.schema);
  const marker = Buffer.from(`--${token}`);
  const parts: DecodedPart[] = [];
  const raw: PartText[] = [];
  let at = indexOfBytes(body, marker, 0);
  if (at < 0) throw new Malformed("the body does not contain the boundary its Content-Type names");
  for (;;) {
    at += marker.length;
    if (body.subarray(at, at + 2).toString("latin1") === "--") break;
    const headEnd = indexOfBytes(body, Buffer.from("\r\n\r\n"), at);
    const next = indexOfBytes(body, marker, at);
    if (headEnd < 0 || next < 0 || headEnd > next) throw new Malformed("a multipart part is not closed by the boundary");
    const head = body.subarray(at, headEnd).toString("utf8");
    const content = body.subarray(headEnd + 4, next - 2 >= headEnd + 4 ? next - 2 : next);
    const disposition = /content-disposition:[^\r\n]*/i.exec(head)?.[0] ?? "";
    const name = /[; ]name="([^"]*)"/i.exec(disposition)?.[1] ?? /[; ]name=([^;\s]+)/i.exec(disposition)?.[1];
    if (name === undefined) throw new Malformed("a multipart part has no name");
    const filename = /filename="([^"]*)"/i.exec(disposition)?.[1];
    const partType = /content-type:\s*([^\r\n]+)/i.exec(head)?.[1]?.trim();
    parts.push({ name, ...(filename !== undefined ? { filename } : {}), ...(partType !== undefined ? { contentType: partType } : {}), bytes: content.length });
    raw.push({ name, ...(filename !== undefined ? { filename } : {}), ...(partType !== undefined ? { contentType: partType } : {}), text: filename !== undefined ? content.toString("latin1") : content.toString("utf8") });
    at = next;
  }
  return { value: partsValue(node, deref, raw, notes), parts };
}

/** One multipart part as read off the wire, or as a case expects it. */
export interface PartText {
  name: string;
  filename?: string;
  contentType?: string;
  text: string;
}

/**
 * The value of multipart parts: a file part is its bytes as latin1 text, a JSON part is parsed, any
 * other part is text read by the property's schema, a repeated name or an array property is a list.
 * A part named with brackets (`link[create]`) is a member of the object it names, read like a form
 * row: OpenAPI 3.0 ignores `style` for multipart and 3.1 applies it, so both spellings of an object,
 * one JSON part or bracket-named parts, are read.
 */
function partsValue(node: Node, deref: Deref, raw: readonly PartText[], notes?: Spellings): Record<string, unknown> {
  const values: Record<string, unknown[]> = {};
  const bracketed = new Map<string, Row[]>();
  for (const part of raw) {
    const tokens = part.filename === undefined ? bracketPath(part.name) : undefined;
    if (tokens && tokens.length > 1) {
      const rows = bracketed.get(tokens[0]!) ?? [];
      rows.push({ tokens: tokens.slice(1), text: part.text });
      bracketed.set(tokens[0]!, rows);
      continue;
    }
    const property = propertyOf(node, part.name, deref);
    const leaf = kindOf(property, deref) === "array" ? itemsOf(property, deref) : property;
    let value: unknown;
    if (part.filename !== undefined) value = part.text;
    else if (part.contentType !== undefined && isJsonMedia(part.contentType)) {
      try {
        value = JSON.parse(part.text) as unknown;
      } catch {
        throw new Malformed(`the part "${part.name}" is ${part.contentType} and is not JSON`);
      }
    } else value = coerce(part.text, leaf, deref, notes);
    (values[part.name] ??= []).push(value);
  }
  const out: Record<string, unknown> = {};
  for (const [name, list] of Object.entries(values)) {
    out[name] = kindOf(propertyOf(node, name, deref), deref) === "array" || list.length > 1 ? list : list[0];
  }
  for (const [name, rows] of bracketed) {
    if (Object.hasOwn(out, name)) throw new Malformed(`the parts name ${name} both whole and by member`);
    out[name] = finalize(buildTree(rows), propertyOf(node, name, deref), deref, notes);
  }
  return out;
}

/** The value of the text parts a case expects, read as `decodeBody` reads parts off the wire. Undefined when a part does not read. */
export function multipartValue(media: ContractMedia, raw: readonly PartText[]): Record<string, unknown> | undefined {
  const { node, deref } = schemaReader(media.schema);
  try {
    return partsValue(node, deref, raw, new Set());
  } catch (error) {
    if (error instanceof Malformed || error instanceof WrongStyle) return undefined;
    throw error;
  }
}

/**
 * Reads a request or response body by its Content-Type against the declared media types (exact
 * type first, then `type/*`, then a declared wildcard). Form and multipart text values come back
 * as the JSON type the schema declares; a file part is its bytes as a latin1 string, with the
 * name, type and size in `parts`.
 */
export function decodeBody(media: readonly ContractMedia[], message: WireRequest | WireResponse): DecodedBody {
  const contentType = headerOf(message, "content-type");
  if (contentType === undefined || contentType.trim() === "") return { ok: false, reason: "no-content-type", detail: "the message has no Content-Type header" };
  const sent = essence(contentType);
  const found = declaredMedia(media, sent);
  if (!found) {
    return { ok: false, reason: "undeclared-media", detail: `${sent} is not declared; declared: ${media.map((entry) => entry.mediaType).join(", ") || "none"}` };
  }
  const body = Buffer.from(message.bodyBase64, "base64");
  if (message.bodyBytes > body.length) return { ok: false, reason: "malformed", detail: `the recording holds ${body.length} of ${message.bodyBytes} body bytes` };
  try {
    const kind = found.kind === "other" && isJsonMedia(sent) ? "json" : found.kind;
    if (kind === "json") {
      const text = body.toString("utf8");
      if (text.trim() === "") throw new Malformed("the body is empty");
      try {
        return { ok: true, media: found, value: JSON.parse(text) as unknown };
      } catch (error) {
        throw new Malformed(`the body is not JSON: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const notes: Spellings = new Set();
    const spelled = (): { spellings?: string[] } => (notes.size > 0 ? { spellings: [...notes] } : {});
    if (kind === "form") {
      const value = decodeForm(found, body.toString("utf8"), notes);
      return { ok: true, media: found, value, ...spelled() };
    }
    if (kind === "multipart") {
      const read = decodeMultipart(found, contentType, body, notes);
      return { ok: true, media: found, value: read.value, parts: read.parts, ...spelled() };
    }
    if (kind === "bytes") return { ok: true, media: found, value: new Uint8Array(body) };
    if (kind === "jsonl") {
      const lines = body.toString("utf8").split("\n").filter((line) => line.trim() !== "");
      try {
        return { ok: true, media: found, value: lines.map((line) => JSON.parse(line) as unknown) };
      } catch {
        throw new Malformed("a line of the body is not JSON");
      }
    }
    return { ok: true, media: found, value: body.toString("utf8") };
  } catch (error) {
    if (error instanceof Malformed || error instanceof WrongStyle) return { ok: false, reason: "malformed", detail: error.message };
    throw error;
  }
}
