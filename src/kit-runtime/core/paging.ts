/**
 * Lists (design-pr7 5.4): collect() walks pages through the bridge, never asks for more rows than are still wanted,
 * stops inside a page when the API sent more than asked, and hands back a token that resumes exactly at the next row.
 * The token wraps the SDK's own page token (PR 6, runtime/ts/src/pagination.ts) with the operation, its page kind,
 * the rows of that page already used and a hash of the filters, so a token made with other filters is refused.
 * `--all` is bounded by maxAll and by the one deadline.
 *
 * The token is opaque and unsigned: a caller who edits it hurts only their own listing.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { createHash } from "node:crypto";
import type { Deadline } from "./deadline.js";
import { makeFailure } from "./errors.js";
import type { Failure } from "./result.js";
import type { InputRow, OperationRow, OpKey, PageKind } from "./row.js";
import type { SdkBridge, SdkCallInput, SdkCallOptions, SdkResponseMeta } from "./sdk-bridge.js";
import { canonicalJson, isPlainObject } from "./shapes.js";

export interface PageTokenV1 {
  v: 1;
  op: OpKey;
  kind: PageKind;
  /** The SDK's page token that reaches the page this token resumes in; "" for the first page. */
  state: string;
  /** Rows of that page already returned. */
  skip: number;
  filters: string;
  /** Page-numbered lists only: the page size the walk used, so a resumed walk keeps the same pages. */
  size?: number;
}

export interface PagingRequest { limit?: number; all?: boolean; pageSize?: number; next?: string; maxAll: number; onRows?(rows: unknown[]): void }
export interface Collected { data: unknown[]; next: string | null; fetched: number; pages: number; complete: boolean }

/** Rows a list returns when the caller names no limit. */
export const DEFAULT_LIMIT = 30;
/** The bound of --all when the caller names none. */
export const DEFAULT_MAX_ALL = 10_000;
/** With no default page size known, ask for at most this many rows at once. */
const FALLBACK_ASK = 100;
/** Empty pages in a row that still say there is more, before the walk gives up. */
const MAX_EMPTY_PAGES = 20;

const PAGING_ROLES = new Set<InputRow["role"]>(["page-size", "cursor", "page", "offset"]);
const PAGE_KINDS = new Set<PageKind>(["cursor", "afterId", "page", "offset", "linkHeader", "nextUrl"]);

export function encodePageToken(token: PageTokenV1): string {
  return Buffer.from(canonicalJson(token), "utf8").toString("base64url");
}

function refuse(message: string): { ok: false; failure: Failure } {
  return { ok: false, failure: makeFailure("usage", message, { next: [{ text: "run the list again without the token to start from the first page" }] }) };
}

export function decodePageToken(text: string, row: OperationRow, filters: string): { ok: true; token: PageTokenV1 } | { ok: false; failure: Failure } {
  let parsed: unknown;
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(text)) throw new Error("not base64url");
    parsed = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
  } catch {
    return refuse("this is not a cursor this tool made");
  }
  if (!isPlainObject(parsed)) return refuse("this is not a cursor this tool made");
  const { v, op, kind, state, skip, filters: made, size } = parsed;
  if (v !== 1 || typeof op !== "string" || typeof kind !== "string" || !PAGE_KINDS.has(kind as PageKind) || typeof state !== "string" || typeof made !== "string"
    || typeof skip !== "number" || !Number.isInteger(skip) || skip < 0 || (size !== undefined && (typeof size !== "number" || !Number.isInteger(size) || size < 1))) {
    return refuse("this is not a cursor this tool made");
  }
  if (op !== row.key || kind !== row.page?.kind) return refuse(`this cursor was made for another command, not ${row.key}`);
  if (made !== filters) return refuse("this cursor was made with other filters");
  return { ok: true, token: { v: 1, op, kind: kind as PageKind, state, skip, filters: made, ...(size !== undefined ? { size: size as number } : {}) } };
}

/** Where an input's value sits in a call input. */
function valueOf(input: SdkCallInput, spec: InputRow): unknown {
  switch (spec.in) {
    case "path":
      return input.path[spec.wire];
    case "query":
      return input.query[spec.wire];
    case "header":
      return input.headers[spec.wire];
    case "cookie":
      return input.cookies[spec.wire];
    case "body": {
      const key = spec.bodyPath?.[0];
      return key !== undefined && isPlainObject(input.body) ? input.body[key] : undefined;
    }
  }
}

function pagingInputs(row: OperationRow): InputRow[] {
  return row.inputs.filter((spec) => (spec.role !== undefined && PAGING_ROLES.has(spec.role)) || spec.id === row.page?.limit);
}

/** First 16 hex of sha256 over the canonical JSON of every input that is not a paging role field. */
export function filtersHash(row: OperationRow, input: SdkCallInput): string {
  const copy: SdkCallInput = { path: { ...input.path }, query: { ...input.query }, headers: { ...input.headers }, cookies: { ...input.cookies }, ...(input.body !== undefined ? { body: isPlainObject(input.body) ? { ...input.body } : input.body } : {}) };
  for (const spec of pagingInputs(row)) {
    if (spec.in === "path") delete copy.path[spec.wire];
    else if (spec.in === "query") delete copy.query[spec.wire];
    else if (spec.in === "header") delete copy.headers[spec.wire];
    else if (spec.in === "cookie") delete copy.cookies[spec.wire];
    else if (spec.bodyPath?.[0] !== undefined && isPlainObject(copy.body)) delete copy.body[spec.bodyPath[0]];
  }
  return createHash("sha256").update(canonicalJson({ op: row.key, ...copy })).digest("hex").slice(0, 16);
}

export interface CollectDeps {
  sdk: SdkBridge;
  /** Options for one page, built per page so each page gets what is left of the budget. */
  options(): SdkCallOptions;
  deadline: Deadline;
  /** Each page's body as the API sent it, before its rows are taken: the caller checks the envelope. */
  onPage?(body: unknown): void;
}

export type CollectOutcome =
  | { ok: true; collected: Collected; meta: SdkResponseMeta | undefined; attempts: number; waitedMs: number; truncated: boolean }
  /** Refused before anything was sent (a token made elsewhere), or stopped by the deadline or the API between pages. */
  | { ok: false; failure: Failure; attempts: number; waitedMs: number }
  /** A page failed in the bridge: the caller classifies `error`. */
  | { ok: false; error: unknown; fetched: number; pages: number; resume: string | null; attempts: number; waitedMs: number };

function numberOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

export async function collect(row: OperationRow, input: SdkCallInput, req: PagingRequest, deps: CollectDeps): Promise<CollectOutcome> {
  const kind = row.page?.kind;
  if (!kind) return { ok: false, failure: makeFailure("usage", `${row.key} is not a list`), attempts: 0, waitedMs: 0 };
  const filters = filtersHash(row, input);
  let state = "";
  let skip = 0;
  let tokenSize: number | undefined;
  if (req.next !== undefined) {
    const decoded = decodePageToken(req.next, row, filters);
    if (!decoded.ok) return { ok: false, failure: decoded.failure, attempts: 0, waitedMs: 0 };
    state = decoded.token.state;
    skip = decoded.token.skip;
    tokenSize = decoded.token.size;
  }
  const want = req.all ? req.maxAll : (req.limit ?? DEFAULT_LIMIT);
  const limitSpec = row.page?.limit ? row.inputs.find((spec) => spec.id === row.page!.limit) : undefined;
  const cap = numberOf(row.page?.maxPageSize);
  const base = numberOf(req.pageSize) ?? (limitSpec ? numberOf(valueOf(input, limitSpec)) ?? numberOf(limitSpec.default) : undefined);
  // --all with no page size from the caller sends none: the API's own page size, as the SDK's walk does. A token
  // with no size came from such a walk, so the resumed walk sends none either.
  const apiSize = base === undefined && (Boolean(req.all) || req.next !== undefined);
  // A page-numbered list keeps one page size for the whole walk, or page n would mean other rows.
  const fixed = kind === "page" && limitSpec
    ? tokenSize ?? (base !== undefined ? Math.min(base, cap ?? base) : apiSize ? undefined : want <= (cap ?? FALLBACK_ASK) ? want : cap)
    : undefined;
  const sizeFor = (remaining: number): number | undefined => {
    if (!limitSpec) return undefined;
    if (kind === "page") return fixed;
    if (base === undefined && req.all) return undefined;
    let size = base !== undefined ? Math.min(base, remaining) : remaining <= (cap ?? FALLBACK_ASK) ? remaining : cap;
    if (size !== undefined && cap !== undefined) size = Math.min(size, cap);
    return size !== undefined && size >= 1 ? size : undefined;
  };
  const token = (at: string, used: number): string => encodePageToken({ v: 1, op: row.key, kind, state: at, skip: used, filters, ...(kind === "page" && fixed !== undefined ? { size: fixed } : {}) });

  const data: unknown[] = [];
  let pages = 0;
  let attempts = 0;
  let waitedMs = 0;
  let empty = 0;
  let meta: SdkResponseMeta | undefined;
  for (;;) {
    if (want - data.length <= 0) {
      return { ok: true, collected: { data, next: token(state, skip), fetched: data.length, pages, complete: false }, meta, attempts, waitedMs, truncated: Boolean(req.all) };
    }
    if (deps.deadline.expired()) {
      return {
        ok: false,
        failure: makeFailure("timeout", `the time budget ran out after ${data.length} rows`, { sent: pages ? "yes" : "none", retryable: true, detail: { fetched: data.length, pages, next: token(state, skip) } }),
        attempts,
        waitedMs,
      };
    }
    const size = sizeFor(want - data.length);
    let page;
    try {
      page = await deps.sdk.page(row.key, input, { ...deps.options(), ...(state ? { token: state } : {}), ...(size !== undefined ? { pageSize: size } : {}) });
    } catch (error) {
      return { ok: false, error, fetched: data.length, pages, resume: data.length ? token(state, skip) : null, attempts, waitedMs };
    }
    pages += 1;
    deps.onPage?.(page.body);
    attempts += page.meta.attempts;
    waitedMs += page.meta.waitedMs;
    meta = page.meta;
    const used = skip;
    const rows = page.items.slice(used);
    skip = 0;
    const take = rows.slice(0, want - data.length);
    data.push(...take);
    if (take.length) req.onRows?.(take);
    if (take.length < rows.length) {
      // The API sent more than asked: stop inside this page; the token reaches this page again and skips what was used.
      return { ok: true, collected: { data, next: token(state, used + take.length), fetched: data.length, pages, complete: false }, meta, attempts, waitedMs, truncated: Boolean(req.all) };
    }
    if (!page.hasNext) return { ok: true, collected: { data, next: null, fetched: data.length, pages, complete: true }, meta, attempts, waitedMs, truncated: false };
    if (!page.token) {
      return {
        ok: false,
        failure: makeFailure("api_error", `the API says ${row.key} has more rows but gives no way to ask for them; stopped after ${data.length} rows`, { sent: "yes", detail: { fetched: data.length, pages } }),
        attempts,
        waitedMs,
      };
    }
    empty = page.items.length ? 0 : empty + 1;
    if (empty > MAX_EMPTY_PAGES) {
      return { ok: false, failure: makeFailure("api_error", `the API sent ${empty} empty pages in a row that each said there was more; stopped`, { sent: "yes", detail: { fetched: data.length, pages } }), attempts, waitedMs };
    }
    state = page.token;
  }
}
