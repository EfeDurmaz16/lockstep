import type { JsonPointer } from "../../source/pointers.js";
import type { PaginationHint } from "../hints.js";
import { arrayOf, objectOf, sentMedia, successBodyOf, type GraphReader } from "../resolve.js";
import type {
  Fact,
  Field,
  OperationNode,
  PaginationFact,
  PaginationScheme,
  ParamDecl,
  ParamSlot,
  Shape,
  Use,
  ValuePath,
} from "../types.js";

/**
 * Pagination as graph semantics (design-pr3 4.5). In the graph only two
 * sources exist: an owner hint, then inference from the query parameters and
 * the success shape. `lockstep.yaml pagination:` outranks both and is applied
 * by the planner.
 *
 * The name lists below are the one copy the compiler reads at lowering time.
 * `src/schema.ts` re-exports the row and cursor lists and isAfterParam from
 * here for the legacy emitters and the harness walk; `src/parse.ts` keeps its
 * query lists until it is deleted. The runtimes the legacy emitters template
 * embed these lists as data.
 */

/** Query parameters that carry a continuation cursor. */
export const CURSOR_QUERY: ReadonlySet<string> = new Set([
  "cursor",
  "starting_after",
  "after",
  "page_token",
  "pageToken",
  "next_token",
  "nextToken",
  "next_cursor",
  "nextCursor",
  "continuation",
  "continuationToken",
  "next",
]);
/**
 * Timestamp-style continuation parameters. Only a cursor when no explicit
 * cursor, page or offset parameter exists, and only in this order, so a
 * `since` or `before` date filter on a page-numbered list (GitHub /user/repos)
 * never wins over `page`.
 */
export const TIME_CURSOR_QUERY: readonly string[] = ["until", "since", "before"];
export const PAGE_QUERY: ReadonlySet<string> = new Set(["page"]);
export const OFFSET_QUERY: ReadonlySet<string> = new Set(["offset"]);
export const LIMIT_QUERY: ReadonlySet<string> = new Set(["limit", "per_page", "page_size", "pageSize"]);

/** Envelope keys a list response keeps its rows under, most specific first. */
export const LIST_ITEM_KEYS: readonly string[] = ["items", "data", "results", "result", "objects"];
/** Envelope keys that are never the rows. */
export const ENVELOPE_SKIP: ReadonlySet<string> = new Set([
  "errors",
  "error",
  "warnings",
  "messages",
  "pagination",
  "meta",
  "metadata",
  "links",
  "cursors",
  "cursor",
  "next_cursor",
  "success",
  "has_more",
  "result_info",
]);
/** Cursor field names seen on the wire, most specific first, both casings. */
export const CURSOR_KEYS: readonly string[] = [
  "next_cursor",
  "nextCursor",
  "next_page_token",
  "nextPageToken",
  "next_page",
  "nextPage",
  "end_cursor",
  "endCursor",
  "cursor",
];
/** Objects a response hangs its `pagination` block under, outermost first. `""` is the body itself. */
export const CURSOR_ENVELOPES: readonly string[] = ["", "meta", "data"];
/** The block that holds the cursor: `pagination`, or a Relay connection's `page_info` (`end_cursor`, `has_next_page`: Whop, GitHub, Shopify). */
export const CURSOR_BLOCKS: readonly string[] = ["pagination", "page_info", "pageInfo"];
/** A nested `next` is a cursor. A top-level `next` is usually a link and is read as a next URL. */
export const NESTED_CURSOR_KEYS: readonly string[] = [...CURSOR_KEYS, "next"];
/** Page-number terminal pairs: the current page and the page count. */
export const PAGE_TERMINAL_PAIRS: readonly (readonly [current: string, total: string])[] = [
  ["currentPage", "totalPages"],
  ["current_page", "total_pages"],
  ["page", "totalPages"],
  ["page", "total_pages"],
  ["page", "pages"],
  ["page", "pageCount"],
  ["page", "page_count"],
  ["page", "lastPage"],
  ["page", "last_page"],
];
/** A boolean that is false on the last page. */
export const HAS_MORE_KEYS: readonly string[] = ["has_more", "hasMore", "has_next_page", "hasNextPage"];
/** A field that holds the URL of the next page. */
export const NEXT_URL_KEYS: readonly string[] = ["next", "next_url", "next_page_url"];
/** An integer that counts every row of the collection. */
export const TOTAL_KEYS: readonly string[] = ["total", "total_count", "totalCount", "count"];

/**
 * A cursor parameter that takes the id of the last row seen (`after`,
 * `starting_after`, `after_id`). A `has_more` page without a cursor field is
 * continued through it.
 */
export function isAfterParam(name: string | undefined): boolean {
  return Boolean(name && /after/i.test(name));
}

/** What `paginationFor` reads: alias-following types and the response table. */
export type PaginationIndex = GraphReader;
type Node = Omit<OperationNode, "pagination">;
type ObjectShape = Extract<Shape, { kind: "object" }>;

/** An array or a tuple (v1 read prefixItems as an array). */
function isRowList(use: Use, index: PaginationIndex): boolean {
  const kind = index.resolve(use).decl?.shape.kind;
  return kind === "array" || kind === "tuple";
}

const field = (object: ObjectShape | undefined, wire: string): Field | undefined => object?.fields.find((candidate) => candidate.wire === wire);

/** An untyped field: no schema, `{}`, or a ref to nothing. */
function isUntyped(use: Use, index: PaginationIndex): boolean {
  const resolved = index.resolve(use);
  return resolved.decl === undefined && (resolved.scalar === undefined || resolved.scalar.kind === "unknown");
}

/** The field of the page that holds its rows (v1 `firstArrayKey` over graph shapes). */
function rowsField(object: ObjectShape, index: PaginationIndex): string | undefined {
  for (const key of LIST_ITEM_KEYS) {
    const found = field(object, key);
    if (found && isRowList(found.type, index)) return key;
  }
  for (const candidate of object.fields) {
    if (ENVELOPE_SKIP.has(candidate.wire)) continue;
    if (isRowList(candidate.type, index)) return candidate.wire;
  }
  // Arrays wrapped in unions. When several compete, rows of objects beat rows of scalars.
  const wrapped = object.fields
    .filter((candidate) => !ENVELOPE_SKIP.has(candidate.wire))
    .map((candidate) => [candidate.wire, arrayOf(candidate.type, index)] as const)
    .filter((entry): entry is readonly [string, Extract<Shape, { kind: "array" }>] => entry[1] !== undefined);
  const objectRows = wrapped.find(([, array]) => objectOf(array.items, index));
  return (objectRows ?? wrapped[0])?.[0];
}

/**
 * Where a page keeps its rows (v1 `listItemsPath` with `paginated`): `[]` for a
 * bare array, the one array field (list keys first, envelopes skipped), else
 * the sole untyped field of the page (Jotform's `content`), else `[]`.
 */
export function pageItemsPath(body: Use | undefined, index: PaginationIndex): ValuePath {
  if (!body || isRowList(body, index)) return [];
  const object = objectOf(body, index);
  if (!object) return [];
  const key = rowsField(object, index);
  if (key) return [key];
  const untyped = object.fields.filter((candidate) => !ENVELOPE_SKIP.has(candidate.wire) && isUntyped(candidate.type, index));
  return untyped.length === 1 ? [untyped[0]!.wire] : [];
}

/** The object each holder step reaches: the body, its `pagination` block, then each envelope and its block (v1 terminal order). */
function holders(object: ObjectShape, index: PaginationIndex): { object: ObjectShape; prefix: string[] }[] {
  const out: { object: ObjectShape; prefix: string[] }[] = [];
  for (const envelope of CURSOR_ENVELOPES) {
    const holder = envelope ? objectOf(field(object, envelope)?.type, index) : object;
    if (!holder) continue;
    const prefix = envelope ? [envelope] : [];
    out.push({ object: holder, prefix });
    for (const name of CURSOR_BLOCKS) {
      const block = objectOf(field(holder, name)?.type, index);
      if (block) out.push({ object: block, prefix: [...prefix, name] });
    }
  }
  return out;
}

/** The response field with the next cursor (v1 `listCursorPath`): a top-level cursor key, then a `pagination` block in an envelope. */
export function pageCursorPath(body: Use | undefined, index: PaginationIndex): { path: ValuePath; holder: ObjectShape; field: Field } | undefined {
  const object = objectOf(body, index);
  if (!object) return undefined;
  const top = CURSOR_KEYS.find((key) => field(object, key));
  if (top) return { path: [top], holder: object, field: field(object, top)! };
  for (const envelope of CURSOR_ENVELOPES) {
    const holder = envelope ? objectOf(field(object, envelope)?.type, index) : object;
    for (const name of CURSOR_BLOCKS) {
      const inner = objectOf(field(holder, name)?.type, index);
      const nested = inner ? NESTED_CURSOR_KEYS.find((key) => field(inner, key)) : undefined;
      if (inner && nested) return { path: [...(envelope ? [envelope] : []), name, nested], holder: inner, field: field(inner, nested)! };
    }
  }
  return undefined;
}

/** The current page and page count (v1 `listPageTerminalPaths`). */
export function pageTerminalPaths(body: Use | undefined, index: PaginationIndex): { currentPath: ValuePath; totalPagesPath: ValuePath } | undefined {
  const object = objectOf(body, index);
  if (!object) return undefined;
  for (const { object: holder, prefix } of holders(object, index)) {
    const pair = PAGE_TERMINAL_PAIRS.find(([current, total]) => field(holder, current) && field(holder, total));
    if (pair) return { currentPath: [...prefix, pair[0]], totalPagesPath: [...prefix, pair[1]] };
  }
  return undefined;
}

/** The first field among `keys` in the page's holders whose type passes `accept`. */
function findField(body: Use | undefined, index: PaginationIndex, keys: readonly string[], accept: (use: Use) => boolean): { path: ValuePath; field: Field } | undefined {
  const object = objectOf(body, index);
  if (!object) return undefined;
  for (const { object: holder, prefix } of holders(object, index)) {
    for (const key of keys) {
      const found = field(holder, key);
      if (found && accept(found.type)) return { path: [...prefix, key], field: found };
    }
  }
  return undefined;
}

const isBoolean = (index: PaginationIndex) => (use: Use): boolean => index.resolve(use).scalar?.kind === "boolean";
const isInteger = (index: PaginationIndex) => (use: Use): boolean => index.resolve(use).scalar?.kind === "integer";
const isUri = (index: PaginationIndex) => (use: Use): boolean => {
  const scalar = index.resolve(use).scalar;
  return scalar?.kind === "string" && /^(uri|url|uri-reference)$/.test(scalar.format ?? "");
};

/** One candidate input: its slot and, for a declared parameter, the declaration. */
interface Input { slot: ParamSlot; param?: ParamDecl; field?: Field }

/**
 * The inputs v1 read pagination from: the query parameters when any of them
 * is a cursor, page, offset or time-cursor name, else the fields of a JSON
 * request body. Wire constants the operation always sends are not inputs.
 * Exported so the legacy view can reproduce v1's `param`, `location` and
 * `limitParam` for every scheme.
 */
export function continuationInputs(node: Node, index: PaginationIndex): {
  in: "query" | "body";
  cursor?: Input; page?: Input; offset?: Input; limit?: Input; timeCursor?: Input;
} {
  const constants = node.dispatch?.query ?? {};
  const query: Input[] = node.params
    .filter((param) => param.in === "query" && !Object.hasOwn(constants, param.wire))
    .map((param) => ({ slot: { in: "query", name: param.wire }, param }));
  const isContinuationName = (name: string): boolean => CURSOR_QUERY.has(name) || PAGE_QUERY.has(name) || OFFSET_QUERY.has(name) || TIME_CURSOR_QUERY.includes(name);
  let source = query;
  let location: "query" | "body" = "query";
  if (!query.some((input) => isContinuationName(input.slot.name))) {
    location = "body";
    // A GET body is never sent (fetch refuses one), so it holds no input.
    const chosen = sentMedia(node.body);
    const sendable = node.route.method !== "get" && (node.body?.encoding === undefined || node.body.encoding === "json");
    const json = sendable ? chosen?.type : undefined;
    source = (objectOf(json, index)?.fields ?? []).map((candidate) => ({ slot: { in: "body", name: candidate.wire }, field: candidate }));
  }
  const first = (names: ReadonlySet<string>): Input | undefined => source.find((input) => names.has(input.slot.name));
  const cursor = first(CURSOR_QUERY);
  const page = first(PAGE_QUERY);
  const offset = first(OFFSET_QUERY);
  const limit = first(LIMIT_QUERY);
  const timeCursor = cursor || page || offset
    ? undefined
    : TIME_CURSOR_QUERY.map((name) => source.find((input) => input.slot.name === name)).find((input) => input !== undefined);
  return {
    in: location,
    ...(cursor ? { cursor } : {}),
    ...(page ? { page } : {}),
    ...(offset ? { offset } : {}),
    ...(limit ? { limit } : {}),
    ...(timeCursor ? { timeCursor } : {}),
  };
}

/**
 * A page input typed as a string: with a response cursor field (next_page) it carries an opaque cursor, not a
 * page number. Exported so the legacy view plans the same style.
 */
export function pageInputIsCursor(input: { param?: ParamDecl; field?: Field } | undefined, index: PaginationIndex): boolean {
  const type = input?.param?.type ?? input?.field?.type;
  return type !== undefined && index.resolve(type).scalar?.kind === "string";
}

/** A page parameter whose declared default is 0 counts from 0; every other page counts from 1. */
function pageStart(input: Input | undefined): 0 | 1 {
  const declared = input?.param?.default ?? input?.field?.default;
  const type = input?.param?.type ?? input?.field?.type;
  const fromType = type && !("id" in type) ? type.default : undefined;
  return (declared ?? fromType) === 0 ? 0 : 1;
}

const inferred = (value: PaginationFact, confidence: Fact<PaginationFact>["confidence"], pointer: JsonPointer, why: string): Fact<PaginationFact> => ({
  value,
  source: "inferred",
  confidence,
  pointer,
  why,
});

const slotPointer = (node: Node, input: Input): JsonPointer => input.param?.pointer ?? input.field?.pointer ?? node.pointer;

/**
 * The operation's pagination. An owner hint wins and is completed from the
 * operation: an items path or page size it does not name is read the way
 * inference reads them, a `parameters` slot takes the declared parameter's
 * location, and a page slot counts from the parameter's declared default.
 *
 * Inference runs on list operations only (QUERY is an action and is never
 * paged: DECISIONS 2026-08-24), and never on a page with nowhere for rows (an
 * object that declares no fields: DECISIONS 2026-09-03). The first scheme that
 * fits wins:
 *
 * - linkHeader: the success response declares a `Link` header and has rows:
 *   an array, or an object with a list field (high).
 * - cursor: a cursor input and a response cursor field; `donePath` when a
 *   has-more boolean sits beside the field (high).
 * - afterId: an after-style cursor input, no response cursor field, and a
 *   has-more boolean; `idPath` is the items path then `id` (medium).
 * - nextUrl: a `next`, `next_url` or `next_page_url` field typed as a URI (medium).
 * - cursor with `nextPath: []`: any other cursor input (low). v1 paged these
 *   and its runtimes look the cursor up by key, then follow a Link header's
 *   next on the same origin (GitHub's after, cursor and since lists); `[]`
 *   stands for that until the contract names it.
 * - page: a page input; the terminal pair when the page declares one (medium),
 *   else `emptyPage` (low).
 * - offset: an offset input; `totalPath` when a total or count integer exists (medium).
 */
export function paginationFor(node: Node, index: PaginationIndex, hint?: Fact<PaginationHint>): Fact<PaginationFact> | undefined {
  const success = successBodyOf(node, index);
  if (hint) return completeHint(node, index, hint, success);
  if (node.kind.value !== "list") return undefined;
  const itemsPath = pageItemsPath(success, index);
  const envelope = objectOf(success, index);
  if (!itemsPath.length && envelope && envelope.fields.length === 0) return undefined;
  const inputs = continuationInputs(node, index);
  const limit = inputs.limit ? { limit: inputs.limit.slot } : {};
  const pageFact = (scheme: PaginationScheme): PaginationFact => ({ scheme, itemsPath, ...limit });

  const response = node.success ? index.response(node.success.response) : undefined;
  const link = response?.headers.find((header) => header.wire.toLowerCase() === "link");
  // A Link header pages rows: an object with no list field has none (GitHub declares the header on its usage
  // and SBOM reads as well, which answer one object).
  const rows = !envelope || itemsPath.length > 0;
  if (link && rows) return inferred(pageFact({ kind: "linkHeader", rel: "next" }), "high", link.pointer, "the success response declares a Link header");

  const continuation = inputs.cursor ?? inputs.timeCursor;
  if (continuation) {
    const next = pageCursorPath(success, index);
    if (next) {
      const done = HAS_MORE_KEYS.find((key) => {
        const candidate = field(next.holder, key);
        return candidate !== undefined && isBoolean(index)(candidate.type);
      });
      const donePath = done ? [...next.path.slice(0, -1), done] : undefined;
      return inferred(
        pageFact({ kind: "cursor", in: continuation.slot, nextPath: next.path, ...(donePath ? { donePath } : {}) }),
        "high",
        slotPointer(node, continuation),
        `${continuation.slot.in} input ${continuation.slot.name} and response field ${next.path.join(".")}`,
      );
    }
    const hasMore = isAfterParam(continuation.slot.name) ? findField(success, index, HAS_MORE_KEYS, isBoolean(index)) : undefined;
    if (hasMore) {
      return inferred(
        pageFact({ kind: "afterId", in: continuation.slot, idPath: [...itemsPath, "id"], hasMorePath: hasMore.path }),
        "medium",
        slotPointer(node, continuation),
        `${continuation.slot.in} input ${continuation.slot.name} takes the last row's id; ${hasMore.path.join(".")} says whether more pages exist`,
      );
    }
  }

  const nextUrl = findField(success, index, NEXT_URL_KEYS, isUri(index));
  if (nextUrl) return inferred(pageFact({ kind: "nextUrl", nextPath: nextUrl.path, sameOrigin: true }), "medium", nextUrl.field.pointer, `response field ${nextUrl.path.join(".")} is a URI`);

  // A cursor input with no field to read the next cursor from. v1 paged it and
  // its runtimes look the cursor up by key; `nextPath: []` stands for that, as
  // in graphFromLegacyIr (Resend, OpenAI and Cloudflare lists land here).
  if (continuation) {
    return inferred(
      pageFact({ kind: "cursor", in: continuation.slot, nextPath: [] }),
      "low",
      slotPointer(node, continuation),
      `${continuation.slot.in} input ${continuation.slot.name}; no response field holds the next cursor, and nextPath [] stands for a cursor the runtime looks up by key`,
    );
  }

  if (inputs.page) {
    const next = pageCursorPath(success, index);
    // A string page parameter with a next_page field is a cursor that happens to be named page (Anthropic).
    if (next && pageInputIsCursor(inputs.page, index)) {
      return inferred(
        pageFact({ kind: "cursor", in: inputs.page.slot, nextPath: next.path }),
        "high",
        slotPointer(node, inputs.page),
        `${inputs.page.slot.in} input ${inputs.page.slot.name} is a string and response field ${next.path.join(".")} holds the next one`,
      );
    }
    const terminal = pageTerminalPaths(success, index);
    const nextPath = next ? { nextPath: next.path } : {};
    return inferred(
      pageFact({ kind: "page", in: inputs.page.slot, start: pageStart(inputs.page), terminal: terminal ?? "emptyPage", ...nextPath }),
      terminal || next ? "medium" : "low",
      slotPointer(node, inputs.page),
      next
        ? `${inputs.page.slot.in} input ${inputs.page.slot.name}; ${next.path.join(".")} names the next page`
        : terminal
          ? `${inputs.page.slot.in} input ${inputs.page.slot.name}; ${terminal.totalPagesPath.join(".")} is the page count`
          : `${inputs.page.slot.in} input ${inputs.page.slot.name}; no page count, so an empty page ends the walk`,
    );
  }
  if (inputs.offset) {
    const total = findField(success, index, TOTAL_KEYS, isInteger(index));
    return inferred(
      pageFact({ kind: "offset", in: inputs.offset.slot, ...(total ? { totalPath: total.path } : {}) }),
      "medium",
      slotPointer(node, inputs.offset),
      `${inputs.offset.slot.in} input ${inputs.offset.slot.name}${total ? `; ${total.path.join(".")} counts the rows` : ""}`,
    );
  }
  return undefined;
}

/** A hint slot named under `parameters` takes the declared parameter's location; a body slot stays a body slot. */
function slotFor(node: Node, slot: ParamSlot): ParamSlot {
  if (slot.in === "body" || slot.in === "graphqlVariable") return slot;
  const param = node.params.find((candidate) => candidate.wire === slot.name && (candidate.in === "query" || candidate.in === "header"));
  return param ? { in: param.in as "query" | "header", name: slot.name } : slot;
}

function completeHint(node: Node, index: PaginationIndex, hint: Fact<PaginationHint>, body: Use | undefined): Fact<PaginationFact> {
  const declared = hint.value;
  let scheme = declared.scheme;
  if (scheme.kind === "page") {
    const slot = slotFor(node, scheme.in);
    const param = node.params.find((candidate) => candidate.wire === slot.name && candidate.in === slot.in);
    scheme = { ...scheme, in: slot, start: param ? pageStart({ slot, param }) : scheme.start };
  } else if (scheme.kind === "cursor" || scheme.kind === "afterId" || scheme.kind === "offset") {
    scheme = { ...scheme, in: slotFor(node, scheme.in) };
  }
  // A hint that names no page size takes the one inference would read (Fern without `step`).
  const size = declared.limit ? slotFor(node, declared.limit) : continuationInputs(node, index).limit?.slot;
  const limit = size ? { limit: size } : {};
  const value: PaginationFact = { scheme, itemsPath: declared.itemsPath ?? pageItemsPath(body, index), ...limit };
  return { ...hint, value };
}
