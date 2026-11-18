import type { OperationKey } from "../match/key.js";
import type { NodeCursor } from "../source/cursor.js";
import { asString, isRecord } from "../source/json.js";
import { pointerChild, pointerTokens, type JsonPointer } from "../source/pointers.js";
import type { Diagnostic } from "./diagnostics.js";
import type {
  Fact,
  OperationHints,
  PaginationScheme,
  ParamSlot,
  StatusKey,
  TypeHints,
  ValuePath,
} from "./types.js";

/**
 * Owner hints: what the API owner wrote for another SDK generator in their own
 * document (design-pr3 decision 2: read by default). Each key is read as its
 * vendor documents it:
 *
 * - Fern, https://buildwithfern.com/learn/api-definitions/openapi/extensions/method-names:
 *   `x-fern-sdk-group-name` is a string or an array of strings (an array
 *   nests in order), `x-fern-sdk-method-name` a string; a method with no group
 *   sits at the client root. Cloudflare writes nesting as one dotted string
 *   (`zero-trust.access.applications`), so a string is split on dots.
 * - Fern, https://buildwithfern.com/learn/api-definitions/openapi/extensions/pagination:
 *   `x-fern-pagination` with `cursor` + `next_cursor`, `offset` (+ `step`),
 *   `next_uri`, `next_path`, `results` and `has-next-page`.
 * - Fern, https://buildwithfern.com/learn/api-definitions/openapi/extensions/schema-names:
 *   `x-fern-type-name` on a schema.
 * - Speakeasy, https://www.speakeasy.com/docs/customize/structure/namespaces:
 *   `x-speakeasy-group` is a dotted string for nesting; an array places the
 *   method in each namespace, so the first is the chain and the others are
 *   named in `why`.
 * - Speakeasy, https://www.speakeasy.com/docs/customize/methods: operation
 *   `x-speakeasy-name-override` is the method name (the document-root list of
 *   operationId patterns is not read here).
 * - Speakeasy, https://www.speakeasy.com/docs/customize/runtime/pagination:
 *   `x-speakeasy-pagination` types `offsetLimit`, `cursor` and `url`, inputs
 *   `page`, `offset`, `limit`, `cursor` in `parameters` or `requestBody`,
 *   outputs `results`, `numPages`, `nextCursor`, `nextUrl` as JSONPath.
 * - Speakeasy, https://www.speakeasy.com/docs/customize/runtime/retries:
 *   operation `x-speakeasy-retries` (`statusCodes` holds codes and `5XX` ranges).
 * - Redocly, https://redocly.com/docs-legacy/api-reference-docs/specification-extensions/x-code-samples:
 *   `x-codeSamples` (previously `x-code-samples`), a list of `lang`, `label`, `source`.
 * - Stainless keeps names in its own config file, not in the document
 *   (https://www.stainless.com/docs/openapi/extensions/, now offline). The keys
 *   that page documented (`x-stainless-skip`, `x-stainless-naming`,
 *   `x-stainless-deprecation-message`) only mark the vendor; any other
 *   `x-stainless-*` key on an operation is named with an info row
 *   `hint.stainless`.
 *
 * `x-lockstep-name` is ours, so its source is `declared`: it outranks every
 * vendor hint. Vendor hints have source `owner-hint` and confidence `high`.
 * Nothing here judges whether a name can be emitted; the planner does that and
 * ignores an unusable one with `hint.unusable`. A hint this reader cannot turn
 * into graph data (a pagination path that is not a plain path) is ignored here
 * with an info row `hint.unusable`.
 */

/**
 * An owner-declared pagination before it meets the operation. The items path
 * is absent when the hint does not name one, and a `parameters` slot reads as
 * `query`: `paginationFor` fills the first from the success shape and the
 * second from the declared parameter's location.
 */
export interface PaginationHint {
  readonly scheme: PaginationScheme;
  readonly itemsPath?: ValuePath;
  readonly limit?: ParamSlot;
}

/** A status class written as a range. */
export type StatusRange = Exclude<Extract<StatusKey, string>, "default">;

export interface RetryHint {
  /** Exact status codes. */
  readonly statuses: number[];
  /** Status classes written as ranges (`5XX`). */
  readonly ranges: StatusRange[];
  readonly connectionErrors?: boolean;
}

export interface HintReading {
  operation: OperationHints;
  pagination?: Fact<PaginationHint>;
  retries?: Fact<RetryHint>;
  /** `hint.stainless` and `hint.unusable` rows, severity info. */
  diagnostics: Diagnostic[];
}

/** The `x-stainless-*` keys whose meaning was documented: they mark the vendor and carry nothing the graph keeps. */
const STAINLESS_KNOWN = new Set(["x-stainless-skip", "x-stainless-naming", "x-stainless-deprecation-message"]);

const ownerHint = <T>(value: T, pointer: JsonPointer, why?: string): Fact<T> => ({
  value,
  source: "owner-hint",
  confidence: "high",
  pointer,
  ...(why ? { why } : {}),
});

function infoRow(code: "hint.stainless" | "hint.unusable", message: string, pointer: JsonPointer, key: OperationKey): Diagnostic {
  return { code, severity: "info", message, pointer, operation: key };
}

/** Group levels from a dotted string or an array of strings; empty levels are dropped. */
function levels(raw: unknown): string[] | undefined {
  const parts = typeof raw === "string" ? raw.split(".") : Array.isArray(raw) && raw.every((part) => typeof part === "string") ? raw as string[] : undefined;
  const out = parts?.map((part) => part.trim()).filter(Boolean);
  return out?.length ? out : undefined;
}

const trimmed = (raw: unknown): string | undefined => (typeof raw === "string" && raw.trim() ? raw.trim() : undefined);

/**
 * Reads every owner hint on one operation. Each key is taken through the
 * cursor, so the lowerer's `rest()` never sees it. The vendor is the one whose
 * names were read (Fern before Speakeasy), else the first vendor with any key.
 *
 * `vendorHints: false` is the founder switch of decision 2 (`hints: off`, and
 * the bench control): only `x-lockstep-name`, which is ours, is read, and
 * vendor keys stay on the node like any other `x-` key.
 */
export function readOperationHints(cursor: NodeCursor, key: OperationKey, options?: { vendorHints?: boolean }): HintReading {
  const hintPointer = (name: string, ...more: Array<string | number>): JsonPointer => pointerChild(cursor.pointer, name, ...more);
  const diagnostics: Diagnostic[] = [];
  const operation: {
    -readonly [K in keyof OperationHints]: OperationHints[K];
  } = {};

  const lockstepName = trimmed(cursor.take("x-lockstep-name"));
  if (lockstepName) operation.lockstepName = { value: lockstepName, source: "declared", confidence: "high", pointer: hintPointer("x-lockstep-name") };
  if (options?.vendorHints === false) return { operation, diagnostics };

  const fernGroup = cursor.take("x-fern-sdk-group-name");
  const fernMethod = cursor.take("x-fern-sdk-method-name");
  const speakeasyGroup = cursor.take("x-speakeasy-group");
  const speakeasyMethod = cursor.take("x-speakeasy-name-override");
  const fernNames = fernGroup !== undefined || fernMethod !== undefined;
  const speakeasyNames = speakeasyGroup !== undefined || speakeasyMethod !== undefined;
  if (fernNames) {
    const chain = levels(fernGroup);
    const method = trimmed(fernMethod);
    if (chain) operation.group = ownerHint(chain, hintPointer("x-fern-sdk-group-name"));
    // Fern: without a group the method sits at the client root.
    else if (method && fernGroup === undefined) operation.group = ownerHint([], hintPointer("x-fern-sdk-method-name"), "no x-fern-sdk-group-name: the method sits at the client root");
    if (method) operation.method = ownerHint(method, hintPointer("x-fern-sdk-method-name"), speakeasyNames ? "x-speakeasy-group or x-speakeasy-name-override is also declared; Fern's names are read" : undefined);
  } else if (speakeasyNames) {
    const chain = Array.isArray(speakeasyGroup) ? levels(speakeasyGroup[0]) : levels(speakeasyGroup);
    const others = Array.isArray(speakeasyGroup) ? speakeasyGroup.slice(1).filter((entry): entry is string => typeof entry === "string") : [];
    if (chain) operation.group = ownerHint(chain, hintPointer("x-speakeasy-group"), others.length ? `also placed in ${others.join(", ")}` : undefined);
    const method = trimmed(speakeasyMethod);
    if (method) operation.method = ownerHint(method, hintPointer("x-speakeasy-name-override"));
  }

  const samples: { lang: string; label?: string; source: string; pointer: JsonPointer }[] = [];
  for (const name of ["x-codeSamples", "x-code-samples"]) {
    const raw = cursor.take(name);
    if (!Array.isArray(raw)) continue;
    raw.forEach((sample, index) => {
      if (!isRecord(sample) || typeof sample.lang !== "string" || typeof sample.source !== "string") return;
      const label = asString(sample.label);
      samples.push({ lang: sample.lang, ...(label ? { label } : {}), source: sample.source, pointer: hintPointer(name, index) });
    });
  }
  if (samples.length) operation.codeSamples = samples;

  let pagination: Fact<PaginationHint> | undefined;
  const fernPagination = cursor.take("x-fern-pagination");
  const speakeasyPagination = cursor.take("x-speakeasy-pagination");
  if (fernPagination !== undefined) {
    const read = fernPaginationHint(fernPagination);
    if (typeof read === "string") diagnostics.push(infoRow("hint.unusable", `x-fern-pagination is not read: ${read}`, hintPointer("x-fern-pagination"), key));
    else pagination = ownerHint(read.hint, hintPointer("x-fern-pagination"), read.why);
  }
  if (!pagination && speakeasyPagination !== undefined) {
    const read = speakeasyPaginationHint(speakeasyPagination);
    if (typeof read === "string") diagnostics.push(infoRow("hint.unusable", `x-speakeasy-pagination is not read: ${read}`, hintPointer("x-speakeasy-pagination"), key));
    else pagination = ownerHint(read.hint, hintPointer("x-speakeasy-pagination"), read.why);
  }

  let retries: Fact<RetryHint> | undefined;
  const rawRetries = cursor.take("x-speakeasy-retries");
  if (rawRetries !== undefined) {
    const read = retryHint(rawRetries);
    if (typeof read === "string") diagnostics.push(infoRow("hint.unusable", `x-speakeasy-retries is not read: ${read}`, hintPointer("x-speakeasy-retries"), key));
    else retries = ownerHint(read, hintPointer("x-speakeasy-retries"));
  }

  // `rest()` only reads which keys are left; the lowerer still calls it once when it is done with the node.
  let stainless = false;
  for (const name of cursor.rest()) {
    if (!name.startsWith("x-stainless-")) continue;
    cursor.take(name);
    stainless = true;
    if (!STAINLESS_KNOWN.has(name)) {
      diagnostics.push(infoRow("hint.stainless", `${name} is not read; Stainless keeps SDK names and settings in its own config, not in the spec`, hintPointer(name), key));
    }
  }

  const fern = fernNames || fernPagination !== undefined;
  const speakeasy = speakeasyNames || speakeasyPagination !== undefined || rawRetries !== undefined;
  const vendor = fernNames ? "fern" : speakeasyNames ? "speakeasy" : fern ? "fern" : speakeasy ? "speakeasy" : stainless ? "stainless" : undefined;
  if (vendor) operation.vendor = vendor;
  return {
    operation,
    ...(pagination ? { pagination } : {}),
    ...(retries ? { retries } : {}),
    diagnostics,
  };
}

/** `x-fern-type-name`, then `x-speakeasy-name-override`, on a schema. */
export function readTypeHints(cursor: NodeCursor): TypeHints | undefined {
  for (const name of ["x-fern-type-name", "x-speakeasy-name-override"]) {
    const value = trimmed(cursor.take(name));
    if (value) return { name: ownerHint(value, pointerChild(cursor.pointer, name)) };
  }
  return undefined;
}

const PLAIN_SEGMENT = /^[^.[\]*?@()'"$\s]+/;

/**
 * A response value path from a hint expression, or undefined when the text is
 * not a plain path:
 *
 * - JSONPath: `$`, `$.pagination.max_page`, `$.data[0].id`, `$['next page']`.
 *   Wildcards, filters, recursive descent and negative indexes are not plain.
 * - OpenAPI runtime expressions: `$response.body`, `$response.body#/next`
 *   (a JSON pointer into the body). A header or the status code is not a body path.
 * - Fern's `$response.result_info.next_page_token`, a dotted path into the body.
 *
 * Request expressions (`$request.cursor`) name an input, not a value path.
 */
export function hintPath(expression: string): ValuePath | undefined {
  const text = expression.trim();
  const body = /^\$response\.body(?:#(.*))?$/.exec(text);
  if (body) {
    if (body[1] === undefined || body[1] === "") return [];
    return pointerTokens(`#${body[1]}`);
  }
  if (text.startsWith("$response.")) {
    const rest = text.slice("$response.".length);
    if (rest === "statusCode" || rest.startsWith("header.") || rest.startsWith("headers.")) return undefined;
    return dottedBodyPath(rest);
  }
  if (text === "$") return [];
  if (!text.startsWith("$.") && !text.startsWith("$[")) return undefined;
  return jsonPath(text.slice(1));
}

/** `a.b.c` with plain segments only. */
function dottedBodyPath(text: string): ValuePath | undefined {
  const parts = text.split(".");
  return parts.every((part) => PLAIN_SEGMENT.exec(part)?.[0] === part) ? parts : undefined;
}

/** The part of a JSONPath after `$`: `.name`, `[n]` and `['name']` steps only. */
function jsonPath(text: string): ValuePath | undefined {
  const out: (string | number)[] = [];
  let rest = text;
  while (rest) {
    if (rest.startsWith(".")) {
      const name = PLAIN_SEGMENT.exec(rest.slice(1))?.[0];
      if (!name) return undefined;
      out.push(name);
      rest = rest.slice(1 + name.length);
      continue;
    }
    const index = /^\[(0|[1-9]\d*)\]/.exec(rest);
    if (index) {
      out.push(Number(index[1]));
      rest = rest.slice(index[0].length);
      continue;
    }
    const quoted = /^\[(?:'([^']*)'|"([^"]*)")\]/.exec(rest);
    if (quoted) {
      out.push(quoted[1] ?? quoted[2]!);
      rest = rest.slice(quoted[0].length);
      continue;
    }
    return undefined;
  }
  return out;
}

/**
 * The input a request expression names: Fern's `$request.page_token`, or the
 * OpenAPI forms `$request.query.x`, `$request.header.x`, `$request.body#/x`.
 * A bare name reads as `query`; `paginationFor` corrects it from the declared
 * parameter's location.
 */
function requestSlot(expression: unknown): ParamSlot | undefined {
  if (typeof expression !== "string") return undefined;
  const text = expression.trim();
  const body = /^\$request\.body#\/([^/]+)$/.exec(text);
  if (body) return { in: "body", name: pointerTokens(`#/${body[1]}`)![0]! };
  const located = /^\$request\.(query|header)\.([^.\s]+)$/.exec(text);
  if (located) return { in: located[1] as "query" | "header", name: located[2]! };
  const bare = /^\$request\.([^.\s#/]+)$/.exec(text);
  if (bare) return { in: "query", name: bare[1]! };
  return undefined;
}

type HintRead = { hint: PaginationHint; why?: string } | string;

function fernPaginationHint(raw: unknown): HintRead {
  if (raw === true) return "true refers to a document-level default, which is not read";
  if (!isRecord(raw)) return "not a map";
  const results = raw.results === undefined ? undefined : hintPath(asString(raw.results));
  if (raw.results !== undefined && !results) return `results ${JSON.stringify(raw.results)} is not a plain response path`;
  const items = results ? { itemsPath: results } : {};
  const notes: string[] = [];
  const hasNext = raw["has-next-page"] === undefined ? undefined : hintPath(asString(raw["has-next-page"]));
  if (raw["has-next-page"] !== undefined && !hasNext) return `has-next-page ${JSON.stringify(raw["has-next-page"])} is not a plain response path`;
  if (raw.cursor !== undefined || raw.next_cursor !== undefined) {
    const slot = requestSlot(raw.cursor);
    const next = hintPath(asString(raw.next_cursor));
    if (!slot) return `cursor ${JSON.stringify(raw.cursor)} is not a request input`;
    if (!next) return `next_cursor ${JSON.stringify(raw.next_cursor)} is not a plain response path`;
    return { hint: { scheme: { kind: "cursor", in: slot, nextPath: next, ...(hasNext ? { donePath: hasNext } : {}) }, ...items } };
  }
  if (raw.offset !== undefined) {
    const slot = requestSlot(raw.offset);
    if (!slot) return `offset ${JSON.stringify(raw.offset)} is not a request input`;
    if (hasNext) notes.push("has-next-page is not carried by an offset or page scheme");
    // Fern advances `offset` by one page unless `step` names the page size, so
    // without `step` the input is a page number.
    if (raw.step !== undefined) {
      const step = requestSlot(raw.step);
      if (!step) return `step ${JSON.stringify(raw.step)} is not a request input`;
      return { hint: { scheme: { kind: "offset", in: slot }, limit: step, ...items }, ...(notes.length ? { why: notes.join("; ") } : {}) };
    }
    notes.unshift("offset without step advances by one page: a page number");
    return { hint: { scheme: { kind: "page", in: slot, start: 1, terminal: "emptyPage" }, ...items }, why: notes.join("; ") };
  }
  for (const name of ["next_uri", "next_path"]) {
    if (raw[name] === undefined) continue;
    const next = hintPath(asString(raw[name]));
    if (!next) return `${name} ${JSON.stringify(raw[name])} is not a plain response path`;
    return { hint: { scheme: { kind: "nextUrl", nextPath: next, sameOrigin: true }, ...items } };
  }
  return "no cursor, offset, next_uri or next_path";
}

function speakeasyPaginationHint(raw: unknown): HintRead {
  if (!isRecord(raw)) return "not a map";
  const outputs = isRecord(raw.outputs) ? raw.outputs : {};
  const results = outputs.results === undefined ? undefined : hintPath(asString(outputs.results));
  if (outputs.results !== undefined && !results) return `outputs.results ${JSON.stringify(outputs.results)} is not a plain response path`;
  const items = results ? { itemsPath: results } : {};
  const inputs = Array.isArray(raw.inputs) ? raw.inputs.filter(isRecord) : [];
  const input = (type: string): ParamSlot | undefined => {
    const found = inputs.find((entry) => entry.type === type && typeof entry.name === "string" && entry.name);
    if (!found) return undefined;
    return { in: found.in === "requestBody" ? "body" : "query", name: found.name as string };
  };
  const limit = input("limit");
  const limitSlot = limit ? { limit } : {};
  if (raw.type === "offsetLimit") {
    const page = input("page");
    if (page) {
      const total = outputs.numPages === undefined ? undefined : hintPath(asString(outputs.numPages));
      if (outputs.numPages !== undefined && !total) return `outputs.numPages ${JSON.stringify(outputs.numPages)} is not a plain response path`;
      return { hint: { scheme: { kind: "page", in: page, start: 1, terminal: total ? { totalPagesPath: total } : "emptyPage" }, ...items, ...limitSlot } };
    }
    const offset = input("offset");
    if (offset) return { hint: { scheme: { kind: "offset", in: offset }, ...items, ...limitSlot } };
    return "offsetLimit names no page or offset input";
  }
  if (raw.type === "cursor") {
    const slot = input("cursor");
    if (!slot) return "cursor names no cursor input";
    const next = hintPath(asString(outputs.nextCursor));
    if (!next) return `outputs.nextCursor ${JSON.stringify(outputs.nextCursor)} is not a plain response path`;
    return { hint: { scheme: { kind: "cursor", in: slot, nextPath: next }, ...items, ...limitSlot } };
  }
  if (raw.type === "url") {
    const next = hintPath(asString(outputs.nextUrl));
    if (!next) return `outputs.nextUrl ${JSON.stringify(outputs.nextUrl)} is not a plain response path`;
    return { hint: { scheme: { kind: "nextUrl", nextPath: next, sameOrigin: true }, ...items, ...limitSlot } };
  }
  return `type ${JSON.stringify(raw.type)} is not offsetLimit, cursor or url`;
}

function retryHint(raw: unknown): RetryHint | string {
  if (!isRecord(raw)) return "not a map";
  if (!Array.isArray(raw.statusCodes)) return "statusCodes is not a list";
  const statuses: number[] = [];
  const ranges: StatusRange[] = [];
  for (const code of raw.statusCodes) {
    const text = String(code).trim().toUpperCase();
    if (/^[1-5]XX$/.test(text)) ranges.push(text as StatusRange);
    else if (/^[1-5]\d\d$/.test(text)) statuses.push(Number(text));
    else return `status code ${JSON.stringify(code)} is not a code or a range`;
  }
  return {
    statuses: [...new Set(statuses)].sort((a, b) => a - b),
    ranges: [...new Set(ranges)].sort(),
    ...(typeof raw.retryConnectionErrors === "boolean" ? { connectionErrors: raw.retryConnectionErrors } : {}),
  };
}
