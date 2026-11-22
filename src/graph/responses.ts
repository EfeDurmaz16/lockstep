import type { NodeCursor } from "../source/cursor.js";
import { cursorAt } from "../source/cursor.js";
import type { Dialect, SourceDocument } from "../source/document.js";
import { isRecord, type JsonObject, type JsonValue } from "../source/json.js";
import { pointerChild, pointerGet, type JsonPointer } from "../source/pointers.js";
import { unknownUse } from "./resolve.js";
import { breadcrumbName, type LoweringTypeTable } from "./schema.js";
import type {
  ErrorCase,
  HeaderDecl,
  MediaBody,
  MediaKind,
  NameHint,
  OperationNode,
  ResponseDecl,
  ResponseId,
  ResponseUse,
  StatusKey,
  StreamSpec,
  TypeSite,
  Use,
} from "./types.js";

/*
 * Responses (design-pr3 3.3, 4.4). A response declared under components is
 * lowered once and shared (id "c:<name>", inline shapes owned by "r:<name>");
 * a response written in place is its operation's (id "i:<owner>#<status>").
 * Every media type is kept. The success pick and the error list follow v1's
 * reading of the same responses, with one intended difference: a response
 * `$ref` is followed, so a referenced success or error body is typed.
 */

/** Shared by every operation of one lowering: the component responses and every response decl. */
export interface ResponseRegistry {
  readonly byId: Map<ResponseId, ResponseDecl>;
}

export interface ResponseContext {
  readonly table: LoweringTypeTable;
  readonly registry: ResponseRegistry;
  /** Swagger 2: the operation's `produces`, else the document's. */
  readonly produces?: readonly string[];
}

export interface LoweredResponses {
  uses: ResponseUse[];
  success?: OperationNode["success"];
  errors: ErrorCase[];
  /** Left undefined here: the wiring stage reads it with semantics/streams.ts. */
  stream?: StreamSpec;
  declared: ResponseDecl[];
}

const PREFERRED_SUCCESS = ["200", "201", "204"] as const;
/** 206 answers a Range request only; nothing sends one, so it is never the success response. */
const UNMODELED_SUCCESS = new Set(["206"]);
const ERROR_KEY = /^(default|[45](?:\d\d|XX))$/i;

/** The status keys of a responses map: numbers, ranges in upper case, "default". Undefined for anything else. */
export function statusKeyOf(key: string): StatusKey | undefined {
  if (/^\d{3}$/.test(key)) return Number(key);
  if (/^[1-5]xx$/i.test(key)) return `${key[0]}XX` as StatusKey;
  if (key.toLowerCase() === "default") return "default";
  return undefined;
}

/** What a media type is, from its base type. */
export function mediaKindOf(mediaType: string): MediaKind {
  const base = (mediaType.split(";")[0] ?? "").trim().toLowerCase();
  if (base === "text/event-stream") return "sse";
  if (base === "application/jsonl" || base === "application/x-ndjson" || base === "application/x-jsonlines" || base === "application/jsonlines" || base === "application/json-seq") return "jsonl";
  if (base === "application/json" || base.endsWith("+json")) return "json";
  if (base === "application/x-www-form-urlencoded") return "form";
  if (base === "multipart/form-data" || base.startsWith("multipart/")) return "multipart";
  if (base.startsWith("text/")) return "text";
  if (base === "application/octet-stream" || base.startsWith("image/") || base.startsWith("audio/") || base.startsWith("video/") || base === "application/pdf" || base === "application/zip") return "bytes";
  if (/json/.test(base)) return "json";
  return "other";
}

/** One media entry as the success reader sees it: its key as written and whether it declares a body schema. */
export interface MediaChoice {
  readonly mediaType: string;
  readonly schema: boolean;
}

/**
 * Which media of a success response a generated client reads, in v1's order:
 * `application/json` (or its charset spelling) with a schema; the newest
 * versioned `+json` type; `text/event-stream` with a schema or itemSchema; a
 * non-JSON type when the response declares no JSON at all. Swagger 2 has one
 * body, read when it has a schema. Undefined when nothing is readable.
 */
export function successMedia(content: readonly MediaChoice[], dialect: Dialect): { index: number; mediaType?: string } | undefined {
  if (dialect === "swagger2") return content.length && content[0]!.schema ? { index: 0 } : undefined;
  const mediaIndexOf = (key: string): number => content.findIndex((entry) => entry.mediaType === key);
  const plain = mediaIndexOf("application/json");
  const json = plain >= 0 ? plain : mediaIndexOf("application/json; charset=utf-8");
  if (json >= 0 && content[json]!.schema) return { index: json };
  const versioned = content
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => {
      const base = (entry.mediaType.split(";")[0] ?? "").trim().toLowerCase();
      return base !== "application/json" && /\+json$/.test(base);
    });
  if (versioned.length) {
    const dateOf = (key: string): string => key.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? "";
    const newest = versioned.slice().sort((a, b) => dateOf(b.entry.mediaType).localeCompare(dateOf(a.entry.mediaType)))[0]!;
    return { index: newest.index, mediaType: newest.entry.mediaType };
  }
  const sse = mediaIndexOf("text/event-stream");
  if (sse >= 0 && content[sse]!.schema) return { index: sse };
  const nonJson = content.findIndex((entry) => {
    const base = (entry.mediaType.split(";")[0] ?? "").trim().toLowerCase();
    return base && !/json/.test(base) && base !== "text/event-stream";
  });
  if (nonJson >= 0 && !content.some((entry) => /json/i.test(entry.mediaType))) return { index: nonJson, mediaType: content[nonJson]!.mediaType };
  return undefined;
}

/** The JSON body of an error response, as v1 read it: `application/json` (or its charset spelling), or the Swagger 2 body. */
export function errorMedia(content: readonly MediaChoice[], dialect: Dialect): number | undefined {
  if (dialect === "swagger2") return content.length && content[0]!.schema ? 0 : undefined;
  const plain = content.findIndex((entry) => entry.mediaType === "application/json");
  const json = plain >= 0 ? plain : content.findIndex((entry) => entry.mediaType === "application/json; charset=utf-8");
  return json >= 0 && content[json]!.schema ? json : undefined;
}

export function mediaChoices(content: readonly MediaBody[]): MediaChoice[] {
  return content.map((entry) => ({ mediaType: entry.mediaType, schema: entry.type !== undefined }));
}

/** The success codes in the order v1 tried them: 200, 201, 204, then other 2xx codes; "default" when there are none. */
export function successOrder(responses: JsonObject): string[] {
  const preferred: string[] = PREFERRED_SUCCESS.filter((code) => isRecord(responses[code]));
  const rest = Object.keys(responses)
    .filter((code) => {
      if ((PREFERRED_SUCCESS as readonly string[]).includes(code) || UNMODELED_SUCCESS.has(code) || !isRecord(responses[code])) return false;
      const status = Number(code);
      return /^\d{3}$/.test(code) && status >= 200 && status <= 299;
    })
    .sort((a, b) => Number(a) - Number(b));
  return [...preferred, ...rest];
}

/**
 * Lowers every response declared under `components.responses` (Swagger 2: the
 * root `responses`) once, with id "c:<name>" and its inline shapes owned by "r:<name>".
 */
export function lowerComponentResponses(doc: SourceDocument, context: ResponseContext): void {
  const base = doc.dialect === "swagger2" ? ["responses"] : ["components", "responses"];
  const map = pointerGet(doc.root, pointerChild("#", ...base));
  if (!isRecord(map)) return;
  for (const name of Object.keys(map)) componentResponse(doc, context, name, base);
}

function componentResponse(doc: SourceDocument, context: ResponseContext, name: string, base: readonly string[]): ResponseId | undefined {
  const id = `c:${name}` as ResponseId;
  if (context.registry.byId.has(id)) return id;
  const pointer = pointerChild("#", ...base, name);
  const target = resolvedResponse(doc, pointer);
  if (!target) return undefined;
  const decl = lowerResponseNode(doc, context, cursorAt(doc, target, "response"), id, {
    owner: `r:${breadcrumbName(name)}`,
    first: "res",
    header: (wire) => `header.${breadcrumbName(wire)}`,
    role: "response",
  });
  return decl.id;
}

/** A response pointer with `$ref` chains followed; undefined when one points at nothing. */
function resolvedResponse(doc: SourceDocument, pointer: JsonPointer): JsonPointer | undefined {
  let at = pointer;
  const seen = new Set<string>();
  for (;;) {
    const node = doc.get(at);
    if (!isRecord(node)) return undefined;
    if (typeof node.$ref !== "string") return at;
    if (!node.$ref.startsWith("#") || seen.has(node.$ref)) return undefined;
    seen.add(node.$ref);
    at = node.$ref as JsonPointer;
  }
}

/** The component response a `$ref` names: "#/components/responses/X" or Swagger 2 "#/responses/X". */
function componentResponseName(ref: string, dialect: Dialect): string | undefined {
  const prefix = dialect === "swagger2" ? "#/responses/" : "#/components/responses/";
  if (!ref.startsWith(prefix)) return undefined;
  const rest = ref.slice(prefix.length);
  if (!rest || rest.includes("/")) return undefined;
  return rest.replace(/~1/g, "/").replace(/~0/g, "~");
}

interface ResponseSite {
  owner: string;
  /** "res.200" for an operation's response, "res" for a component's. */
  first: string;
  header: (wire: string) => string;
  role: NameHint["role"];
}

/** One response object: description, headers, and every media type with its schema. */
function lowerResponseNode(doc: SourceDocument, context: ResponseContext, cursor: NodeCursor, id: ResponseId, site: ResponseSite): ResponseDecl {
  const { table } = context;
  const raw = doc.get(cursor.pointer) as JsonObject;
  const description = cursor.take<unknown>("description");
  const headers: HeaderDecl[] = [];
  const headerMap = cursor.take<unknown>("headers");
  if (isRecord(headerMap)) {
    for (const wire of Object.keys(headerMap)) {
      const header = lowerHeader(doc, table, pointerChild(cursor.pointer, "headers", wire), wire, { owner: site.owner, steps: [site.header(wire)], role: site.role, words: [wire] });
      if (header) headers.push(header);
    }
  }
  const content: MediaBody[] = [];
  if (doc.dialect === "swagger2") {
    if (raw.schema !== undefined) {
      const produces = context.produces ?? [];
      const mediaType = produces.find((entry) => /json/i.test(entry)) ?? produces[0] ?? "application/json";
      const schema = cursor.child("schema", "schema");
      const examples = cursor.take<unknown>("examples");
      const values = isRecord(examples) ? (Object.values(examples) as JsonValue[]) : undefined;
      content.push({
        mediaType,
        kind: mediaKindOf(mediaType),
        type: schema ? table.use(schema, { owner: site.owner, steps: [site.first], role: site.role, words: [] }) : unknownUse(pointerChild(cursor.pointer, "schema")),
        ...(values?.length ? { examples: values } : {}),
        pointer: pointerChild(cursor.pointer, "schema"),
      });
    } else {
      cursor.take("examples");
    }
  } else {
    const map = cursor.take<unknown>("content");
    if (isRecord(map)) {
      const keys = Object.keys(map);
      // The media the success reader picks names the site plainly; every other media type is "@<type>".
      const choices = keys.map((key): MediaChoice => {
        const media = map[key];
        return { mediaType: key, schema: isRecord(media) && Boolean(sequential(key) ? media.itemSchema ?? media.schema : media.schema) };
      });
      const primary = successMedia(choices, doc.dialect)?.index ?? 0;
      keys.forEach((key, index) => {
        const step = index === primary ? site.first : `${site.first}@${breadcrumbName(key)}`;
        const media = lowerMedia(doc, table, pointerChild(cursor.pointer, "content", key), key, { owner: site.owner, steps: [step], role: site.role, words: [] });
        if (media) content.push(media);
      });
    }
  }
  table.sink.rest(cursor);
  const decl: ResponseDecl = {
    id,
    ...(typeof description === "string" && description ? { description } : {}),
    headers,
    content,
    pointer: cursor.pointer,
  };
  context.registry.byId.set(id, decl);
  return decl;
}

/** The media types whose schema types one item of a sequence, not the whole body. */
function sequential(mediaType: string): boolean {
  const kind = mediaKindOf(mediaType);
  return kind === "sse" || kind === "jsonl";
}

/** One media type of a request or response body. A `$ref` (OpenAPI 3.2) is followed. */
export function lowerMedia(doc: SourceDocument, table: LoweringTypeTable, pointer: JsonPointer, mediaType: string, site: TypeSite): MediaBody | undefined {
  const at = resolvedResponse(doc, pointer);
  if (!at) return undefined;
  const cursor = cursorAt(doc, at, "mediaType");
  const raw = doc.get(at) as JsonObject;
  if (at !== pointer) cursor.take("$ref");
  const kind = mediaKindOf(mediaType);
  let type: Use | undefined;
  // OpenAPI 3.2 types one event of a stream with itemSchema; 3.0 and 3.1 specs put it in schema.
  const key = sequential(mediaType) && raw.itemSchema !== undefined ? "itemSchema" : "schema";
  if (raw[key]) {
    const child = cursor.child(key, "schema");
    type = child ? table.use(child, site) : unknownUse(pointerChild(at, key));
  } else if (raw[key] !== undefined) {
    cursor.take(key);
  }
  const examples: JsonValue[] = [];
  if (raw.example !== undefined) examples.push(cursor.take("example") as JsonValue);
  const named = cursor.take<unknown>("examples");
  if (isRecord(named)) {
    for (const value of Object.values(named)) if (isRecord(value) && value.value !== undefined) examples.push(value.value as JsonValue);
  }
  table.sink.rest(cursor);
  // A JSON body the kit can only type as unknown says so (design-pr3 4.3): no schema, or one that says nothing.
  const untyped = type === undefined || (!("id" in type) && type.scalar.kind === "unknown" && type.scalar.reason === undefined);
  if (kind === "json" && untyped) {
    table.sink.semantic("media.untyped", `${mediaType} declares ${type === undefined ? "no schema" : "an empty schema"}; the kit types the value as unknown`, at);
  }
  return { mediaType, kind, ...(type ? { type } : {}), ...(examples.length ? { examples } : {}), pointer: at };
}

/** One response header. OpenAPI 3 headers carry a schema; a Swagger 2 header is its own schema. */
function lowerHeader(doc: SourceDocument, table: LoweringTypeTable, pointer: JsonPointer, wire: string, site: TypeSite): HeaderDecl | undefined {
  const at = resolvedResponse(doc, pointer);
  if (!at) return undefined;
  const cursor = cursorAt(doc, at, "header");
  const raw = doc.get(at) as JsonObject;
  if (at !== pointer) cursor.take("$ref");
  if (doc.dialect === "swagger2") {
    cursor.take("collectionFormat");
    // The header object is the schema; use() reads its keywords and reports the rest.
    const type = table.use(cursor, site);
    return { wire, type, required: false, pointer: at };
  }
  const required = cursor.take<unknown>("required") === true;
  cursor.take("style");
  cursor.take("explode");
  let type: Use;
  if (raw.schema !== undefined) {
    const child = cursor.child("schema", "schema");
    type = child ? table.use(child, site) : unknownUse(pointerChild(at, "schema"));
  } else if (isRecord(raw.content)) {
    // content stays untaken, so the registry names it; its first schema still types the header.
    const first = Object.keys(raw.content)[0];
    const schemaAt = first !== undefined ? pointerChild(at, "content", first, "schema") : undefined;
    type = schemaAt && isRecord(doc.get(schemaAt)) ? table.use(cursorAt(doc, schemaAt, "schema"), site) : { scalar: { kind: "string" }, nullable: false, origin: at };
  } else {
    type = { scalar: { kind: "string" }, nullable: false, origin: at };
  }
  table.sink.rest(cursor);
  return { wire, type, required, pointer: at };
}

/**
 * An operation's responses: one ResponseUse per status key, the success pick,
 * and the error cases (every 4xx, 5xx, 4XX, 5XX and default; default only when
 * it is not the success response). `owner` is the operation's breadcrumb owner.
 */
export function lowerResponses(doc: SourceDocument, context: ResponseContext, owner: string, cursor: NodeCursor): LoweredResponses {
  const responsesAt = pointerChild(cursor.pointer, "responses");
  const raw = cursor.take<unknown>("responses");
  const out: LoweredResponses = { uses: [], errors: [], declared: [] };
  if (!isRecord(raw)) return out;
  const byKey = new Map<string, ResponseDecl>();
  const hasSuccess = successOrder(raw).length > 0;
  for (const key of Object.keys(raw)) {
    const status = statusKeyOf(key);
    if (status === undefined) continue;
    const entry = raw[key];
    if (!isRecord(entry)) continue;
    const at = pointerChild(responsesAt, key);
    const decl = responseFor(doc, context, owner, status, entry, at, hasSuccess);
    byKey.set(key, decl);
    out.declared.push(decl);
    out.uses.push({ status, response: decl.id, pointer: at });
  }
  out.success = successOf(raw, byKey, doc.dialect);
  for (const key of Object.keys(raw).sort()) {
    if (!ERROR_KEY.test(key)) continue;
    if (key.toLowerCase() === "default" && !hasSuccess) continue;
    const decl = byKey.get(key);
    const status = statusKeyOf(key);
    if (!decl || status === undefined) continue;
    out.errors.push({ status, response: decl.id });
  }
  return out;
}

function responseFor(doc: SourceDocument, context: ResponseContext, owner: string, status: StatusKey, entry: JsonObject, at: JsonPointer, hasSuccess: boolean): ResponseDecl {
  const role: NameHint["role"] = typeof status === "number" ? (status >= 400 ? "error" : "response")
    : status === "4XX" || status === "5XX" ? "error" : status === "default" && hasSuccess ? "error" : "response";
  const label = typeof status === "number" ? String(status) : status;
  const inlineId = `i:${owner}#${label}` as ResponseId;
  if (typeof entry.$ref === "string") {
    const name = componentResponseName(entry.$ref, doc.dialect);
    if (name !== undefined) {
      const base = doc.dialect === "swagger2" ? ["responses"] : ["components", "responses"];
      const id = componentResponse(doc, context, name, base);
      const decl = id ? context.registry.byId.get(id) : undefined;
      if (decl) return decl;
    }
    const target = entry.$ref.startsWith("#") ? resolvedResponse(doc, entry.$ref as JsonPointer) : undefined;
    if (target) {
      return lowerResponseNode(doc, context, cursorAt(doc, target, "response"), inlineId, {
        owner, first: `res.${label}`, header: (wire) => `header.${label}.${breadcrumbName(wire)}`, role,
      });
    }
    // A reference to nothing: a response with no body, named once.
    context.table.sink.add({ code: /^https?:\/\//i.test(entry.$ref) ? "ref.remote" : entry.$ref.startsWith("#") ? "ref.unresolved" : "ref.file", pointer: at, detail: entry.$ref });
    const empty: ResponseDecl = { id: inlineId, headers: [], content: [], pointer: at };
    context.registry.byId.set(inlineId, empty);
    return empty;
  }
  return lowerResponseNode(doc, context, cursorAt(doc, at, "response"), inlineId, {
    owner, first: `res.${label}`, header: (wire) => `header.${label}.${breadcrumbName(wire)}`, role,
  });
}

/** v1's success reading over the resolved responses: the first code with a readable body, else the first without one. */
function successOf(raw: JsonObject, byKey: ReadonlyMap<string, ResponseDecl>, dialect: Dialect): OperationNode["success"] {
  const order = successOrder(raw);
  const codes = order.length ? order : ["default"];
  let fallback: OperationNode["success"];
  for (const code of codes) {
    const decl = byKey.get(code);
    if (!decl) continue;
    const status = code === "default" ? 200 : Number(code);
    if (status === 204 || status === 205) return { status, response: decl.id, empty: true };
    const pick = successMedia(mediaChoices(decl.content), dialect);
    if (pick) {
      const media = decl.content[pick.index]!;
      return { status, response: decl.id, media: media.kind, ...(pick.mediaType ? { mediaType: pick.mediaType } : {}), empty: false };
    }
    fallback ??= { status, response: decl.id, empty: decl.content.length === 0 };
  }
  return fallback;
}
