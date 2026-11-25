import { APIPromise, type APIResponseHandle } from "./api-promise.ts";

// List calls: the page promise a list method returns, and the helpers the generated page walkers use to
// find the next cursor, follow a next link, detect a repeated page and read rows from an envelope.
// The key tables are generator-wide (src/graph/semantics/pagination.ts, src/schema.ts) and the same for
// every kit, so they are literal here. Stage R.2 replaces the walkers with one page type and six steppers.

/** Cursor field names seen on the wire, most specific first, both casings (CURSOR_KEYS). */
const CURSOR_KEYS: readonly string[] = ["next_cursor","nextCursor","next_page_token","nextPageToken","next_page","nextPage","end_cursor","endCursor","cursor"];
/** Objects a response hangs its pagination block under, outermost first; "" is the body itself (CURSOR_ENVELOPES). */
const CURSOR_ENVELOPES: readonly string[] = ["","meta","data"];
/** A nested next is a cursor (NESTED_CURSOR_KEYS). */
const NESTED_CURSOR_KEYS: readonly string[] = [...CURSOR_KEYS, "next"];
/** Envelope keys the rows of an undeclared page are read from, in order (LOOSE_ROW_KEYS). */
const LOOSE_ROW_KEYS: readonly string[] = ["data","items","results"];
/** Envelope keys that are never the rows (ENVELOPE_SKIP). */
const ENVELOPE_SKIP: readonly string[] = ["errors","error","warnings","messages","pagination","meta","metadata","links","cursors","cursor","next_cursor","success","has_more","result_info"];

/** One page of a list call: the response body as the API sent it, and the rows read from it. */
export interface ListPage<T, Item> {
  /** The whole response body, so a cursor or a total the API sends is still in reach. */
  readonly data: T;
  /** The rows of this page. */
  readonly items: Item[];
}

/**
 * A list call. Await it for the first page, iterate it with for await for every row
 * across pages, or walk it one page at a time with pages(). Nothing is sent until one of
 * those happens, and iterating never fetches a page twice.
 */
export class PagePromise<T, Item> extends APIPromise<T> {
  private readonly iteratePages: () => AsyncIterable<ListPage<T, Item>>;
  constructor(handlePromise: Promise<APIResponseHandle<T>>, iterate: () => AsyncIterable<Item>, pages: () => AsyncIterable<ListPage<T, Item>>) {
    super(handlePromise);
    this.iteratePages = pages;
    // Defined here, and typed by the interface below, so the emitted declaration names the iterator once.
    Object.defineProperty(this, Symbol.asyncIterator, { value: () => iterate()[Symbol.asyncIterator]() });
  }

  /** Every page, one request each, fetched as the loop asks for it. Break to stop paying for pages. */
  pages(): AsyncIterable<ListPage<T, Item>> {
    return this.iteratePages();
  }
}

export interface PagePromise<T, Item> extends AsyncIterable<Item> {}

export function pagedPromise<T, Item>(start: () => APIPromise<T>, iterate: () => AsyncIterable<Item>, pages: () => AsyncIterable<ListPage<T, Item>>): PagePromise<T, Item> {
  let started: Promise<APIResponseHandle<T>> | undefined;
  const run = (): Promise<APIResponseHandle<T>> => (started ??= start()._handle());
  const lazy = {
    then: (ok?: ((value: APIResponseHandle<T>) => unknown) | null, fail?: ((reason: unknown) => unknown) | null) => run().then(ok, fail),
    catch: (fail?: ((reason: unknown) => unknown) | null) => run().catch(fail),
    finally: (done?: (() => void) | null) => run().finally(done),
    [Symbol.toStringTag]: "Promise",
  };
  return new PagePromise<T, Item>(lazy as unknown as Promise<APIResponseHandle<T>>, iterate, pages);
}

export function looseNext(page: unknown): string | number | undefined {
  if (!page || typeof page !== "object") return undefined;
  const rec = page as Record<string, unknown>;
  const obj = (value: unknown): Record<string, unknown> =>
    value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const read = (from: Record<string, unknown>, keys: readonly string[]): string | number | undefined => {
    for (const key of keys) {
      const value = from[key];
      if (typeof value === "string" && value) return value;
      if (typeof value === "number" && Number.isFinite(value)) return value;
    }
    return undefined;
  };
  const top = read(rec, CURSOR_KEYS);
  if (top !== undefined) return top;
  // A nested next is a cursor. A top-level next is usually a link.
  for (const envelope of CURSOR_ENVELOPES) {
    const nested = read(obj(obj(envelope ? rec[envelope] : rec).pagination), NESTED_CURSOR_KEYS);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

export function continuationQuery(
  next: unknown,
  baseUrl: string,
  path: string,
  currentQuery: Record<string, unknown>,
): Record<string, string | string[]> | undefined {
  if (typeof next !== "string" || !next) return undefined;
  const lower = next.toLowerCase();
  const isReference = lower.startsWith("http://") || lower.startsWith("https://") ||
    next.startsWith("/") || next.startsWith("?") || next.startsWith("./") || next.startsWith("../") ||
    next.includes("?") || next.includes("/");
  if (!isReference) return undefined;
  const root = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const expected = new URL(root + (path.startsWith("/") ? path : "/" + path));
  for (const [key, value] of Object.entries(currentQuery)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) for (const item of value) expected.searchParams.append(key, String(item));
    else expected.searchParams.set(key, String(value));
  }
  const linked = new URL(next, expected);
  if (linked.origin !== expected.origin || linked.pathname !== expected.pathname) return undefined;
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of linked.searchParams) {
    const prior = out[key];
    out[key] = prior === undefined ? value : Array.isArray(prior) ? [...prior, value] : [prior, value];
  }
  return out;
}

export function paginationPageKey(value: unknown): string {
  if (value === undefined) return "undefined";
  if (Array.isArray(value)) return "[" + value.map(paginationPageKey).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => JSON.stringify(key) + ":" + paginationPageKey(item))
      .join(",") + "}";
  }
  return JSON.stringify(value) ?? "undefined";
}

/**
 * The continuation of a page that says `has_more: true` and carries no cursor field
 * (Resend, Stripe, OpenAI lists): the last row's id, or a `last_id` beside the rows.
 * Only an after-style parameter takes an id, which the generator decides. Ending the
 * walk here would drop every remaining row without a word, so this throws instead.
 */
export function hasMoreNext(page: unknown, rows: readonly unknown[], byLastId: boolean): string | number | undefined {
  if (!page || typeof page !== "object" || Array.isArray(page)) return undefined;
  const rec = page as Record<string, unknown>;
  if (rec.has_more !== true && rec.hasMore !== true) return undefined;
  if (byLastId) {
    const last = rows[rows.length - 1];
    const id = last && typeof last === "object" && !Array.isArray(last) ? (last as Record<string, unknown>).id : undefined;
    if ((typeof id === "string" && id) || (typeof id === "number" && Number.isFinite(id))) return id;
    for (const key of ["last_id", "lastId"]) {
      const value = rec[key];
      if (typeof value === "string" && value) return value;
    }
  }
  throw new Error(byLastId
    ? "pagination: the page says has_more but carries no cursor and its last row has no id to continue after"
    : "pagination: the page says has_more but carries no cursor to continue with");
}

/** The rows of a page whose items path is undeclared ("$"). Shares LOOSE_ROW_KEYS with the harness itemsFromPage fallback. */
export function looseRows(page: unknown, strict = false): unknown[] {
  if (Array.isArray(page)) return page;
  if (!page || typeof page !== "object") return [];
  const rec = page as Record<string, unknown>;
  for (const key of LOOSE_ROW_KEYS) {
    const rows = rec[key];
    if (Array.isArray(rows)) return rows;
  }
  // One array-valued field outside the error/meta envelope keys is unambiguously the rows.
  const skip = ENVELOPE_SKIP;
  const arrays = Object.entries(rec).filter(([key, value]) => !skip.includes(key) && Array.isArray(value));
  const only = arrays.length === 1 ? arrays[0] : undefined;
  if (only) return only[1] as unknown[];
  // A paginated page whose rows cannot be located must not read as an empty API.
  if (strict) throw new Error("cannot locate rows in page; keys were [" + Object.keys(rec).join(", ") + "]");
  return [];
}
