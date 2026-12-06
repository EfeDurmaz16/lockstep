/**
 * The raw-spec serializer: what a client that follows the document sends for an input, and what a
 * stand-in answers. Requests are written by `encodeParam` and `encodeBody` of src/contract and by
 * nothing else; this file imports nothing from src/client, src/legacy-emit or any emitter.
 */
import { createHash } from "node:crypto";
import { DEFAULT_BOUNDARY, encodeBody, encodeParam } from "../contract/params.js";
import type { ContractMedia, ContractOperation, ContractResponse, SchemaHandle } from "../contract/types.js";
import type { PaginationFact, ParamSlot, ValuePath } from "../graph/types.js";
import { templatePattern } from "../match/route.js";
import { isRecord, type JsonValue } from "../source/json.js";
import type { Respond, Script, Step, StepMatch } from "../wirekit/script.js";
import type { BuiltMap, CaseInput, EvolveChange, ExpectedBody, ExpectedPart, ExpectedRequest, Generated, Variant } from "./types.js";
import { buildUnchecked, chosenMedia, concretePath, flatNode, generateValue, nodeType, pointerInto, sameJson } from "./values.js";

type Node = Readonly<Record<string, unknown>>;

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function trimBase(basePath: string): string {
  const trimmed = basePath.replace(/\/+$/, "");
  return trimmed === "" || trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function decodeName(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/** The parts `encodeBody` wrote, read back from its own bytes: a file part by its sha256, any other part by its text. */
function partsOf(bytes: Uint8Array, boundary: string): ExpectedPart[] {
  const body = Buffer.from(bytes);
  const marker = Buffer.from(`--${boundary}`);
  const parts: ExpectedPart[] = [];
  let at = body.indexOf(marker);
  while (at >= 0) {
    at += marker.length;
    if (body.subarray(at, at + 2).toString("latin1") === "--") break;
    const headEnd = body.indexOf("\r\n\r\n", at);
    const next = body.indexOf(marker, at);
    if (headEnd < 0 || next < 0) break;
    const head = body.subarray(at, headEnd).toString("utf8");
    const content = body.subarray(headEnd + 4, next - 2);
    const name = /[; ]name="([^"]*)"/i.exec(head)?.[1] ?? "";
    const filename = /filename="([^"]*)"/i.exec(head)?.[1];
    const contentType = /content-type:\s*([^\r\n]+)/i.exec(head)?.[1]?.trim();
    parts.push({
      name,
      ...(filename !== undefined ? { filename } : {}),
      ...(contentType !== undefined ? { contentType } : {}),
      ...(filename !== undefined ? { sha256: sha256(content) } : { text: content.toString("utf8") }),
    });
    at = next;
  }
  return parts;
}

function expectedBody(media: ContractMedia, value: unknown): ExpectedBody {
  const encoded = encodeBody(media, value);
  if (media.kind === "json") return { mediaType: media.mediaType, json: value as JsonValue };
  if (media.kind === "form") {
    const text = Buffer.from(encoded.bytes).toString("utf8");
    const form = text === "" ? [] : text.split("&").map((row): [string, string] => {
      const cut = row.indexOf("=");
      return cut < 0 ? [row, ""] : [row.slice(0, cut), row.slice(cut + 1)];
    });
    return { mediaType: media.mediaType, form };
  }
  if (media.kind === "multipart") return { mediaType: media.mediaType, parts: partsOf(encoded.bytes, DEFAULT_BOUNDARY) };
  return { mediaType: media.mediaType, sha256: sha256(encoded.bytes) };
}

/**
 * What a client that follows the document sends for this input.
 *
 * - `path` is the base path plus the template with every parameter written by its style.
 * - `query` holds the rows `encodeParam` writes, as wire text (already percent-encoded), plus the
 *   constants the operation always carries (`OperationNode.dispatch.query`). A judge compares by
 *   decoding, since two spellings of one value are both right.
 * - `require` names every query key and header the input puts on the wire, decoded
 *   ("query:filter[status]", "header:x-request-id").
 * - `forbid` names a query parameter whose own name must not appear because its style spreads it
 *   over other keys (deepObject, or a form object with explode).
 * - `headers` holds content-type when a body is sent, accept only when the success response is a
 *   versioned vendor JSON type, the declared header parameters of the input, and a cookie pattern
 *   when the input sets cookies. Nothing else: no idempotency key that the input does not carry.
 */
export function expectedRequest(operation: ContractOperation, input: CaseInput, basePath: string): ExpectedRequest {
  const query: Array<[string, string]> = [];
  const require: string[] = [];
  const forbid: string[] = [];
  const headers: Record<string, string> = {};
  const cookies: string[] = [];
  const need = (name: string): void => {
    if (!require.includes(name)) require.push(name);
  };
  for (const param of operation.params) {
    const { decl } = param;
    if (decl.in === "query") {
      const rows = encodeParam(param, input.query[decl.wire]).query ?? [];
      query.push(...rows);
      for (const [name] of rows) need(`query:${decodeName(name)}`);
      if (rows.length > 0 && !rows.some(([name]) => decodeName(name) === decl.wire)) forbid.push(`query:${decl.wire}`);
    } else if (decl.in === "header") {
      const text = input.headers[decl.wire];
      if (text === undefined) continue;
      headers[decl.wire.toLowerCase()] = `^${escapeRegExp(text)}$`;
      need(`header:${decl.wire.toLowerCase()}`);
    } else if (decl.in === "cookie") {
      const cookie = encodeParam(param, input.cookies[decl.wire]).cookie;
      if (cookie !== undefined) cookies.push(...cookie.split("; "));
    }
  }
  const dispatch = operation.node.dispatch;
  for (const [name, value] of Object.entries(dispatch?.query ?? {})) {
    if (query.some(([known]) => decodeName(known) === name)) continue;
    query.push([encodeURIComponent(name), encodeURIComponent(value)]);
    need(`query:${name}`);
  }
  for (const [name, value] of Object.entries(dispatch?.headers ?? {})) {
    const lower = name.toLowerCase();
    if (lower in headers) continue;
    headers[lower] = `^${escapeRegExp(value)}$`;
    need(`header:${lower}`);
  }
  if (cookies.length > 0) {
    headers.cookie = `^${cookies.map((cookie) => `(?=.*(?:^|;\\s*)${escapeRegExp(cookie)}(?:;|$))`).join("")}`;
    need("header:cookie");
  }
  const vendor = operation.node.success?.mediaType;
  if (vendor !== undefined) headers.accept = `(?:^|,\\s*)(?:${escapeRegExp(vendor)}|\\*/\\*)\\s*(?:;|,|$)`;

  let body: ExpectedBody | undefined;
  const media = input.body === undefined ? undefined : chosenMedia(operation, input.mediaType);
  if (media) {
    body = expectedBody(media, input.body);
    headers["content-type"] = media.kind === "multipart"
      ? `^${escapeRegExp(media.mediaType)}\\s*;.*boundary=`
      : `^${escapeRegExp(media.mediaType)}(?:\\s*;.*)?$`;
    need("header:content-type");
  }
  return {
    method: operation.node.route.method.toUpperCase(),
    path: `${trimBase(basePath)}${concretePath(operation, input)}`,
    query,
    require,
    forbid,
    headers,
    ...(body ? { body } : {}),
    maxAttempts: 1,
  };
}

/* ---------------------------------------------------------------- responses */

interface SuccessPick { status: number; response?: ContractResponse; media?: ContractMedia }

function successOf(operation: ContractOperation): SuccessPick {
  const declared = operation.node.success?.status;
  const byStatus = (status: unknown): ContractResponse | undefined => operation.responses.find((entry) => entry.status === status);
  const response =
    (declared === undefined ? undefined : byStatus(declared)) ??
    operation.responses.find((entry) => typeof entry.status === "number" && entry.status >= 200 && entry.status <= 299) ??
    byStatus("2XX") ??
    byStatus("default") ??
    // No success declared at all (a download that only ever redirects): the lowest declared status under 400.
    operation.responses.filter((entry) => typeof entry.status === "number" && entry.status < 400).sort((x, y) => Number(x.status) - Number(y.status))[0];
  const status = declared ?? (typeof response?.status === "number" ? response.status : 200);
  const media = response?.media.find((entry) => entry.kind === "json") ?? response?.media.find((entry) => entry.kind === "text" || entry.kind === "bytes" || entry.kind === "jsonl");
  return { status, ...(response ? { response } : {}), ...(media ? { media } : {}) };
}

interface SuccessBody { pick: SuccessPick; body?: JsonValue; built: BuiltMap }

function successBody(operation: ContractOperation, input: CaseInput, seed: number): SuccessBody | { ok: false; reason: string; pointer: `#${string}` } {
  const pick = successOf(operation);
  const none: BuiltMap = { invented: [], fromExample: [], fromPool: [] };
  const { media } = pick;
  if (!media || pick.status === 204 || pick.status === 304 || operation.node.route.method.toUpperCase() === "HEAD") return { pick, built: none };
  let body: JsonValue;
  let built: BuiltMap = none;
  if (media.examples.length > 0) {
    body = JSON.parse(JSON.stringify(media.examples[0])) as JsonValue;
    built = { invented: [], fromExample: [""], fromPool: [] };
  } else if (!media.schema) {
    body = media.kind === "json" ? {} : "lockstep";
    built = { invented: [""], fromExample: [], fromPool: [] };
  } else {
    let made = generateValue(media.schema, "full", seed, "response", { name: "response" });
    if (!made.ok) made = generateValue(media.schema, "required", seed, "response", { name: "response" });
    if (!made.ok) return { ok: false, reason: `the ${pick.status} response: ${made.reason}`, pointer: made.pointer };
    body = made.value;
    built = made.built;
  }
  // A path id is echoed into the field of the same name, and the last one into `id`, when the schema still holds.
  if (isRecord(body) && media.schema) {
    const names = operation.params.filter((param) => param.decl.in === "path").map((param) => param.decl.wire);
    const tryEcho = (field: string, value: unknown): void => {
      if (!(field in (body as Record<string, unknown>)) || value === undefined || isRecord(value) || Array.isArray(value)) return;
      const record = body as Record<string, JsonValue>;
      const before = record[field]!;
      if (typeof before !== typeof value) return;
      record[field] = value as JsonValue;
      if (media.schema!.validate(body, "response").length > 0) record[field] = before;
    };
    for (const name of names) tryEcho(name, input.path[name]);
    const last = names[names.length - 1];
    if (last !== undefined && last !== "id" && !(last in body)) tryEcho("id", input.path[last]);
  }
  return { pick, body, built };
}

function respondOf(pick: SuccessPick, body: JsonValue | undefined, seed: number, rawText?: string): Respond {
  const headers: Record<string, string> = {};
  for (const header of pick.response?.headers ?? []) {
    if (!header.required) continue;
    const made = header.schema ? generateValue(header.schema, "required", seed, "response", { name: header.wire }) : undefined;
    headers[header.wire.toLowerCase()] = made?.ok ? (typeof made.value === "string" ? made.value : JSON.stringify(made.value)) : "lockstep";
  }
  const out: Respond = { status: pick.status };
  if (body !== undefined && pick.media) {
    const { media } = pick;
    if (rawText !== undefined) {
      out.body = { text: rawText };
      headers["content-type"] = media.mediaType;
    } else if (media.kind === "json") {
      out.body = { json: body };
      if (media.mediaType.toLowerCase() !== "application/json") headers["content-type"] = media.mediaType;
    } else if (media.kind === "jsonl" && Array.isArray(body)) {
      out.body = { text: body.map((line) => JSON.stringify(line)).join("\n") };
      headers["content-type"] = media.mediaType;
    } else {
      out.body = { text: typeof body === "string" ? body : JSON.stringify(body) };
      headers["content-type"] = media.mediaType;
    }
  }
  if (Object.keys(headers).length > 0) out.headers = headers;
  return out;
}

/**
 * One success response for the operation: the spec's response example when it validates, else a
 * generated value, with path ids from the input echoed into fields of the same name.
 */
export function exampleResponse(operation: ContractOperation, input: CaseInput, seed: number): Generated<Respond> {
  const made = successBody(operation, input, seed);
  if ("ok" in made) return made;
  return { ok: true, value: respondOf(made.pick, made.body, seed), built: made.built, seed };
}

/* ------------------------------------------------------------------- evolve */

/** The largest integer a double cannot hold exactly: 2^53 + 1. Written into the body as text, since JSON.stringify would round it. */
export const INT64_ABOVE_2P53 = "9007199254740993";
const INT64_MARK = "__lockstep_int64_above_2p53__";
export const UNKNOWN_FIELD = "lockstep_unknown_field";
export const NEW_ENUM_VALUE = "lockstep_new_value";
export const UNKNOWN_VARIANT = "lockstep_unknown_variant";

interface Site { tokens: string[]; node: Node; parent?: Node; owner?: Record<string, unknown> | unknown[]; key?: string | number }

/** Walks a value next to its schema, depth first in declaration order, and returns the first place `want` accepts. */
function findSite(handle: SchemaHandle, raw: unknown, value: unknown, want: (site: Site, value: unknown) => boolean, site: Omit<Site, "node"> = { tokens: [] }, depth = 0): Site | undefined {
  if (depth > 8) return undefined;
  let node = flatNode(handle, raw);
  const here: Site = { ...site, node };
  if (want(here, value)) return here;
  for (const keyword of ["oneOf", "anyOf"] as const) {
    if (!Array.isArray(node[keyword])) continue;
    // The branch the value fits: the first whose declared properties cover the value's keys, else the first of the right type.
    const branches = (node[keyword] as unknown[]).map((branch) => flatNode(handle, branch));
    const fits = branches.find((branch) => isRecord(value) && isRecord(branch.properties) && Object.keys(value).every((key) => key in (branch.properties as object)))
      ?? branches.find((branch) => (Array.isArray(value) ? nodeType(branch) === "array" : isRecord(value) ? nodeType(branch) === "object" : false));
    if (!fits) return undefined;
    node = { ...node, ...fits, properties: { ...(isRecord(node.properties) ? node.properties : {}), ...(isRecord(fits.properties) ? fits.properties : {}) } };
    break;
  }
  if (isRecord(value)) {
    const properties = isRecord(node.properties) ? node.properties : {};
    for (const [name, child] of Object.entries(value)) {
      if (!(name in properties)) continue;
      const found = findSite(handle, properties[name], child, want, { tokens: [...site.tokens, name], parent: node, owner: value, key: name }, depth + 1);
      if (found) return found;
    }
  } else if (Array.isArray(value) && value.length > 0 && node.items !== undefined && !Array.isArray(node.items)) {
    return findSite(handle, node.items, value[0], want, { tokens: [...site.tokens, "0"], parent: node, owner: value, key: 0 }, depth + 1);
  }
  return undefined;
}

/** Applies one change to a copy of the body. Undefined when the response has no place for it. */
function evolved(handle: SchemaHandle, base: JsonValue, change: EvolveChange): { body: JsonValue; at: string } | undefined {
  const body = JSON.parse(JSON.stringify(base)) as JsonValue;
  const at = (site: Site): string => site.tokens.reduce((path, token) => pointerInto(path, token), "");
  if (change === "unknown-field") {
    const target = isRecord(body) ? body : Array.isArray(body) && isRecord(body[0]) ? body[0] : undefined;
    if (!target || UNKNOWN_FIELD in target) return undefined;
    (target as Record<string, JsonValue>)[UNKNOWN_FIELD] = "lockstep";
    return { body, at: isRecord(body) ? `/${UNKNOWN_FIELD}` : `/0/${UNKNOWN_FIELD}` };
  }
  if (change === "new-enum-value") {
    const site = findSite(handle, handle.node(), body, (candidate, value) => typeof value === "string" && candidate.owner !== undefined && Array.isArray(candidate.node.enum) && candidate.node.enum.length > 0 && candidate.node.enum.every((item) => typeof item === "string" || item === null));
    if (!site) return undefined;
    (site.owner as Record<string | number, unknown>)[site.key!] = NEW_ENUM_VALUE;
    return { body, at: at(site) };
  }
  if (change === "dropped-optional") {
    const site = findSite(handle, handle.node(), body, (candidate) => {
      if (!candidate.parent || typeof candidate.key !== "string" || !isRecord(candidate.owner)) return false;
      const required = Array.isArray(candidate.parent.required) ? (candidate.parent.required as unknown[]) : [];
      return !required.includes(candidate.key);
    });
    if (!site) return undefined;
    delete (site.owner as Record<string, unknown>)[site.key as string];
    return { body, at: at(site) };
  }
  if (change === "unknown-variant") {
    let property = "";
    const site = findSite(handle, handle.node(), body, (candidate, value) => {
      const tag = isRecord(candidate.node.discriminator) ? candidate.node.discriminator.propertyName : undefined;
      if (typeof tag !== "string" || !isRecord(value) || typeof value[tag] !== "string") return false;
      if (!Array.isArray(candidate.node.oneOf) && !Array.isArray(candidate.node.anyOf)) return false;
      property = tag;
      return true;
    });
    if (!site) return undefined;
    const target = site.owner === undefined ? body : (site.owner as Record<string | number, unknown>)[site.key!];
    (target as Record<string, unknown>)[property] = UNKNOWN_VARIANT;
    return { body, at: pointerInto(at(site), property) };
  }
  const site = findSite(handle, handle.node(), body, (candidate, value) => typeof value === "number" && candidate.owner !== undefined && nodeType(candidate.node) === "integer" && candidate.node.format === "int64" && candidate.node.maximum === undefined && !Array.isArray(candidate.node.enum) && !("const" in candidate.node));
  if (!site) return undefined;
  (site.owner as Record<string | number, unknown>)[site.key!] = INT64_MARK;
  return { body, at: at(site) };
}

/* -------------------------------------------------------------------- pages */

/**
 * An after-id list's id path read from one row. `idPath` is read from the page body (the items path, then the
 * field, as the runtimes' pathValue reads it at the last row; a config may name the row index, `data.-1.id`):
 * the items path and a row index after it are dropped. A path that does not start at the items path is kept.
 */
export function rowIdPath(idPath: ValuePath, itemsPath: ValuePath): ValuePath {
  if (idPath.length <= itemsPath.length || !itemsPath.every((key, at) => idPath[at] === key)) return idPath;
  const rest = idPath.slice(itemsPath.length);
  return typeof rest[0] === "number" && rest.length > 1 ? rest.slice(1) : rest;
}

/** Not public: shared with the stand-in. The value at a path, or undefined. */
export function readPath(root: unknown, path: ValuePath): unknown {
  let at: unknown = root;
  for (const token of path) {
    if (Array.isArray(at)) at = at[Number(token)];
    else if (isRecord(at)) at = at[String(token)];
    else return undefined;
  }
  return at;
}

/** Not public: shared with the stand-in. Sets one place in `root` itself, making objects on the way. `undefined` deletes. Returns the new root. */
export function writePath(root: JsonValue, path: ValuePath, value: JsonValue | undefined): JsonValue {
  if (path.length === 0) return value === undefined ? root : value;
  let at: unknown = root;
  for (const token of path.slice(0, -1)) {
    if (!isRecord(at) && !Array.isArray(at)) return root;
    const holder = at as Record<string, unknown>;
    if (!isRecord(holder[String(token)]) && !Array.isArray(holder[String(token)])) holder[String(token)] = {};
    at = holder[String(token)];
  }
  if (!isRecord(at) && !Array.isArray(at)) return root;
  const last = String(path[path.length - 1]);
  if (value === undefined) delete (at as Record<string, unknown>)[last];
  else (at as Record<string, unknown>)[last] = value;
  return root;
}

/** The schema node at a value path: properties by name, items by index, the first composition branch that declares the step. */
export function nodeAt(handle: SchemaHandle, path: ValuePath): Node | undefined {
  let node = flatNode(handle, handle.node());
  for (const token of path) {
    const candidates = [node, ...(["oneOf", "anyOf"] as const).flatMap((keyword) => (Array.isArray(node[keyword]) ? (node[keyword] as unknown[]).map((branch) => flatNode(handle, branch)) : []))];
    let next: Node | undefined;
    for (const candidate of candidates) {
      if (typeof token === "number" || nodeType(candidate) === "array") {
        if (candidate.items !== undefined && !Array.isArray(candidate.items)) next = flatNode(handle, candidate.items);
      } else if (isRecord(candidate.properties) && token in candidate.properties) next = flatNode(handle, candidate.properties[token]);
      if (next) break;
    }
    if (!next) return undefined;
    node = next;
  }
  return node;
}

function slotMatch(slot: ParamSlot, pattern: string, literal: string): Partial<StepMatch> {
  if (slot.in === "query") return { query: { [slot.name]: pattern } };
  if (slot.in === "header") return { header: { [slot.name.toLowerCase()]: pattern } };
  return { bodyContains: literal };
}

/** How many requests a walk over this variant makes: one per page, plus the empty page some page schemes end on. */
export function pageRequests(operation: ContractOperation, variant: Extract<Variant, { kind: "pages" }>): number {
  const scheme = operation.node.pagination?.value.scheme;
  return variant.pages + (endsOnEmptyPage(scheme) ? 1 : 0);
}

/**
 * Page numbers with no page count end only when a page comes back empty. So may an offset walk:
 * with no total it must, and with a total a pager may still read on until a page is empty (the
 * kits' pagers do). The empty page is scripted for every offset list; a pager that stops at the
 * total sends one request fewer, which `maxAttempts` allows.
 */
function endsOnEmptyPage(scheme: PaginationFact["scheme"] | undefined): boolean {
  return (scheme?.kind === "page" && scheme.terminal === "emptyPage") || scheme?.kind === "offset";
}

interface Page { match: Partial<StepMatch>; respond: Respond; /** Tried after every scripted page with a match of its own, before the first page. */ afterPages?: boolean }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function pagesFor(operation: ContractOperation, input: CaseInput, seed: number, fact: PaginationFact, pages: number, perPage: number, path: string): Page[] | { ok: false; reason: string; pointer: `#${string}` } {
  const base = successBody(operation, input, seed);
  if ("ok" in base) return base;
  const pointer = operation.node.pagination!.pointer;
  const schema = base.pick.media?.schema;
  if (base.body === undefined || !base.pick.media) return { ok: false, reason: "the operation is paginated but its success response declares no body", pointer };
  const valid = (body: JsonValue): boolean => !schema || schema.validate(body, "response").length === 0;
  const template = readPath(base.body, fact.itemsPath);
  const itemNode = schema ? nodeAt(schema, [...fact.itemsPath, 0]) : undefined;
  const scheme = fact.scheme;
  const itemsOf = (page: number): JsonValue[] => {
    const out: JsonValue[] = [];
    for (let index = 0; index < perPage; index += 1) {
      const made = schema && itemNode ? buildUnchecked(schema, itemNode, "response", seed * 1000 + page * perPage + index, "item") : undefined;
      let item: JsonValue = made ?? (Array.isArray(template) && template.length > 0 ? (JSON.parse(JSON.stringify(template[0])) as JsonValue) : {});
      if (scheme.kind === "afterId" && isRecord(item)) {
        const known = readPath(item, rowIdPath(scheme.idPath, fact.itemsPath));
        const row = page * perPage + index + 1;
        // A unique id of the shape the schema gave: a number, a uuid (format uuid refuses any other text), or text.
        const unique = typeof known === "number" ? row
          : typeof known === "string" && UUID.test(known) ? `00000000-0000-4000-8000-${String(row).padStart(12, "0")}`
          : `lockstep_item_${row}`;
        item = writePath(item, rowIdPath(scheme.idPath, fact.itemsPath), unique);
      }
      out.push(item);
    }
    return out;
  };
  const bodyOf = (items: JsonValue[]): JsonValue => writePath(JSON.parse(JSON.stringify(base.body)) as JsonValue, fact.itemsPath, items);
  /** The first way of writing a field that keeps the page valid; the last candidate when none does. */
  const settle = (body: JsonValue, where: ValuePath, candidates: ReadonlyArray<JsonValue | undefined>): JsonValue | undefined => {
    for (const candidate of candidates) {
      const next = writePath(JSON.parse(JSON.stringify(body)) as JsonValue, where, candidate);
      if (valid(next)) return next;
    }
    return undefined;
  };
  const out: Page[] = [];
  const refuse = (what: string): { ok: false; reason: string; pointer: `#${string}` } => ({ ok: false, reason: `no page that passes the response schema could be written: ${what}`, pointer });
  const total = pages * perPage;
  const shown: JsonValue[][] = [];
  for (let page = 0; page < pages; page += 1) {
    const last = page === pages - 1;
    let items = itemsOf(page);
    let body: JsonValue | undefined = bodyOf(items);
    if (!valid(body) && Array.isArray(template) && template.length > 0 && scheme.kind !== "afterId") {
      items = Array.from({ length: perPage }, () => JSON.parse(JSON.stringify(template[0])) as JsonValue);
      body = bodyOf(items);
    }
    if (!valid(body)) return refuse("the items do not fit the list schema");
    // A pager that checks for progress stops when a page repeats. Pages whose items are the same value
    // (rows the schema leaves empty) cannot be told apart, so a walk over them would test nothing but that check.
    if (page > 0 && sameJson(items, shown[page - 1])) return refuse("every item the schema allows is the same value, so two pages cannot be told apart");
    shown.push(items);
    const headers: Record<string, string> = {};
    let match: Partial<StepMatch> = {};
    if (scheme.kind === "cursor") {
      // `nextPath: []` is the graph saying no response field was found to hold the cursor. A stand-in that guessed one would be judging its own guess.
      if (scheme.nextPath.length === 0) return { ok: false, reason: "the pagination fact names no response field for the next cursor, so no page sequence can be scripted", pointer };
      const cursorNode = schema ? nodeAt(schema, scheme.nextPath) : undefined;
      const made = schema && cursorNode ? buildUnchecked(schema, { ...cursorNode, example: undefined, default: undefined }, "response", seed * 1000 + page, "cursor") : undefined;
      const tokens: JsonValue[] = [`lockstep_cursor_${page + 1}`, ...(made !== undefined && made !== null && !isRecord(made) && !Array.isArray(made) ? [made] : [])];
      const before = out[page - 1]?.respond.body;
      const from = before && "json" in before ? readPath(before.json, scheme.nextPath) : undefined;
      body = last ? settle(body, scheme.nextPath, [undefined, null, ""]) : settle(body, scheme.nextPath, tokens);
      if (body !== undefined && scheme.donePath) body = settle(body, scheme.donePath, [!last]) ?? body;
      if (page > 0) {
        if (from === undefined || from === null) return refuse("the page before carries no cursor");
        match = slotMatch(scheme.in, `^${escapeRegExp(String(from))}$`, String(from));
      }
    } else if (scheme.kind === "afterId") {
      body = settle(body, scheme.hasMorePath, [!last]);
      if (page > 0) {
        const previous = out[page - 1]!.respond.body;
        const before = previous && "json" in previous ? readPath(previous.json, fact.itemsPath) : undefined;
        const id = Array.isArray(before) ? readPath(before[before.length - 1], rowIdPath(scheme.idPath, fact.itemsPath)) : undefined;
        if (id === undefined) return refuse("the items carry no id");
        match = slotMatch(scheme.in, `^${escapeRegExp(String(id))}$`, String(id));
      }
    } else if (scheme.kind === "page") {
      const number = scheme.start + page;
      if (scheme.terminal !== "emptyPage") {
        if ("currentPath" in scheme.terminal) body = settle(body, scheme.terminal.currentPath, [number]);
        if (body !== undefined) body = settle(body, scheme.terminal.totalPagesPath, [pages, String(pages)]);
      }
      // The next page number a pager reads first: the following page, and on the last page null (or absent).
      if (body !== undefined && scheme.nextPath) body = last ? settle(body, scheme.nextPath, [null, undefined, number]) : settle(body, scheme.nextPath, [number + 1, String(number + 1)]);
      if (page > 0) match = slotMatch(scheme.in, `^${number}$`, String(number));
    } else if (scheme.kind === "offset") {
      if (scheme.totalPath) body = settle(body, scheme.totalPath, [total]);
      if (page > 0) match = slotMatch(scheme.in, `^${page * perPage}$`, String(page * perPage));
    } else if (scheme.kind === "linkHeader") {
      if (!last) headers.link = `<${path}?lockstep_page=${page + 1}>; rel="next"`;
      if (page > 0) match = { query: { lockstep_page: `^${page}$` } };
    } else {
      body = last ? settle(body, scheme.nextPath, [undefined, null, ""]) : settle(body, scheme.nextPath, [`${path}?lockstep_page=${page + 1}`]);
      if (page > 0) match = { query: { lockstep_page: `^${page}$` } };
    }
    if (body === undefined) return refuse(`the ${scheme.kind} fields of page ${page + 1} do not fit the response schema`);
    const respond = respondOf(base.pick, body, seed);
    if (Object.keys(headers).length > 0) respond.headers = { ...respond.headers, ...headers };
    out.push({ match, respond });
  }
  if (endsOnEmptyPage(scheme) && (scheme.kind === "page" || scheme.kind === "offset")) {
    // Without this page a correct pager asks past the last scripted page, gets page 1 again and stops on "no progress".
    const empty = bodyOf([]);
    if (!valid(empty)) return refuse("an empty page does not fit the response schema");
    if (scheme.kind === "page") out.push({ match: slotMatch(scheme.in, `^${scheme.start + pages}$`, String(scheme.start + pages)), respond: respondOf(base.pick, empty, seed) });
    // An offset the script holds no page for is past what a walk in steps of the page size reaches:
    // it gets the empty page, not page 1 again. A pager that jumps by a size of its own (20 where
    // the page held 2) then stops at once and is judged for the rows it skipped, instead of being
    // fed page 1 until its own cap (5,000 requests per call were seen).
    else out.push({ match: slotMatch(scheme.in, "^[1-9][0-9]*$", String(total)), respond: respondOf(base.pick, empty, seed), afterPages: scheme.in.in === "query" || scheme.in.in === "header" });
  }
  return out;
}

/* ------------------------------------------------------------------- script */

export const EVOLVE_CHANGES: readonly EvolveChange[] = ["unknown-field", "new-enum-value", "dropped-optional", "unknown-variant", "int64-above-2p53"];

/** The method and path a stand-in step answers: the operation's template, behind `basePath` when one is given, behind any prefix when not. */
export function stepMatchOf(operation: ContractOperation, basePath?: string): StepMatch {
  const source = templatePattern(operation.node.route.path).source.replace(/\((?!\?)/g, "(?:");
  const pathPattern = basePath === undefined ? source.replace(/^\^/, "^(?:/[^?#]*)?") : source.replace(/^\^/, `^${escapeRegExp(trimBase(basePath))}`);
  return { method: operation.node.route.method.toUpperCase(), pathPattern };
}

/**
 * The stand-in answer for one case. Every step matches the operation's method and its path
 * template (a subject that sends a wrong id still gets an answer; the request judge names the id).
 * With `basePath` the template is anchored behind it; without, any prefix is accepted.
 *
 * - none: one step, the success response.
 * - pages: one step per page at the place the PaginationFact names, each page after the first
 *   matched by the cursor, id, page number or offset the page before handed out. A Link header or
 *   a next URL is written as a path with a query (the script does not know the server's address).
 * - evolve: the success response with exactly one change a newer server could make.
 * - fault: the plan's faults first, in order, each for its `times` requests, then the success response.
 *
 * `tags` on the result names what was changed ("evolve:new-enum-value:/status").
 */
export function caseScript(operation: ContractOperation, input: CaseInput, seed: number, variant: Variant, basePath?: string): Generated<Script> {
  const match = stepMatchOf(operation, basePath);
  const name = `${operation.key} ${variant.kind}`;
  const none: BuiltMap = { invented: [], fromExample: [], fromPool: [] };

  if (variant.kind === "pages") {
    const fact = operation.node.pagination?.value;
    if (!fact) return { ok: false, reason: "the operation has no pagination fact", pointer: operation.node.pointer };
    if (variant.pages < 1 || variant.perPage < 1) return { ok: false, reason: "pages and perPage must be at least 1", pointer: operation.node.pointer };
    const pages = pagesFor(operation, input, seed, fact, variant.pages, variant.perPage, `${trimBase(basePath ?? "")}${concretePath(operation, input)}`);
    if ("ok" in pages) return pages;
    // Later pages first: they ask for their cursor, the first page asks for nothing.
    const ordered = [...pages.slice(1).filter((page) => !page.afterPages).reverse(), ...pages.filter((page) => page.afterPages), pages[0]!];
    const steps = ordered.map((page): Step => ({ id: `page-${pages.indexOf(page) + 1}`, match: { ...match, ...page.match }, respond: [page.respond] }));
    return { ok: true, value: { name, steps }, built: none, seed, tags: [`pagination:${fact.scheme.kind}`] };
  }

  const base = successBody(operation, input, seed);
  if ("ok" in base) return base;

  if (variant.kind === "evolve") {
    const schema = base.pick.media?.schema;
    if (base.body === undefined || !schema || base.pick.media?.kind !== "json") return { ok: false, reason: `evolve ${variant.change} does not apply: the success response has no JSON schema`, pointer: operation.node.pointer };
    const changed = evolved(schema, base.body, variant.change);
    if (!changed) return { ok: false, reason: `evolve ${variant.change} does not apply: the success response has no place for it`, pointer: schema.pointer };
    const raw = variant.change === "int64-above-2p53" ? JSON.stringify(changed.body).replace(`"${INT64_MARK}"`, INT64_ABOVE_2P53) : undefined;
    return { ok: true, value: { name, steps: [{ id: "answer", match, respond: [respondOf(base.pick, changed.body, seed, raw)] }] }, built: base.built, seed, tags: [`evolve:${variant.change}`, `evolve-at:${changed.at}`] };
  }

  const answer: Step = { id: "answer", match, respond: [respondOf(base.pick, base.body, seed)] };
  if (variant.kind === "fault") {
    const steps: Step[] = variant.plan.map((fault, index): Step => {
      const id = `fault-${index + 1}`;
      const every = Array.from({ length: fault.times }, (_unused, attempt) => attempt);
      if (fault.kind === "status") {
        return { id, match, times: fault.times, respond: [{ status: fault.status, ...(fault.retryAfterS !== undefined ? { headers: { "retry-after": String(fault.retryAfterS) } } : {}), body: { json: { error: { message: `planted ${fault.status}` } } } }] };
      }
      if (fault.kind === "timeout") return { id, match, times: fault.times, respond: answer.respond, fault: { kind: "hang", ms: fault.ms }, faultOn: every };
      return { id, match, times: fault.times, respond: answer.respond, fault: { kind: "reset" }, faultOn: every };
    });
    return { ok: true, value: { name, steps: [...steps, answer] }, built: base.built, seed, tags: variant.plan.map((fault) => `fault:${fault.kind}`) };
  }
  return { ok: true, value: { name, steps: [answer] }, built: base.built, seed };
}
