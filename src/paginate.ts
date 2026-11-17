import { createHash } from "node:crypto";
import type { Pagination } from "./ir.js";
import { CURSOR_ENVELOPES, CURSOR_KEYS, ENVELOPE_SKIP, isAfterParam, LOOSE_ROW_KEYS, NESTED_CURSOR_KEYS } from "./schema.js";

export interface PageWalk {
  ids: string[];
  pages: number;
  items?: string[];
}

const MAX_PAGES = 5;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function itemsFromPage(value: unknown, itemsPath = "$"): unknown[] {
  if (itemsPath === "$" && Array.isArray(value)) return value;
  if (!isRecord(value)) return [];
  // A declared itemsPath is read strictly, mirroring the emitted pager's
  // `page?.content ?? []`: the loose fallbacks below fire only for `$`. Reading a
  // different key than the spec declares would let the harness find rows the shipped
  // pager cannot, false-redding an API that serves rows under an off-spec key.
  if (itemsPath !== "$") {
    const declared = readPath(value, itemsPath);
    return Array.isArray(declared) ? declared : [];
  }
  for (const key of LOOSE_ROW_KEYS) {
    const rows = value[key];
    if (Array.isArray(rows)) return rows;
  }
  // One array-valued field outside the error/meta envelope keys is unambiguous:
  // it is the rows, whatever the key is called (Jotform hangs them under `content`).
  // Mirrored by the emitted looseRows/_loose_rows so both readers count one page
  // the same way. Zero or several stay unreadable.
  const arrays = Object.entries(value).filter(([key, rows]) => !ENVELOPE_SKIP.has(key) && Array.isArray(rows));
  if (arrays.length === 1) return arrays[0]![1] as unknown[];
  return [];
}

export function itemId(item: unknown): string | undefined {
  if (!isRecord(item)) return undefined;
  if (typeof item.id === "string" || typeof item.id === "number") return String(item.id);
  if (typeof item.name === "string") return item.name;
  return undefined;
}

export function idsFromPages(pages: unknown[], itemsPath?: string): string[] {
  return pages.flatMap((page) => itemsFromPage(page, itemsPath).map(itemId).filter((id): id is string => Boolean(id)));
}

function canonicalJson(value: unknown): string {
  if (value === undefined) return "undefined";
  if (typeof value === "bigint") return `bigint:${value.toString()}`;
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function itemFingerprints(items: unknown[]): string[] {
  return items.map((item) => createHash("sha256").update(canonicalJson(item)).digest("hex"));
}

function fingerprintsFromPages(pages: unknown[], itemsPath?: string): string[] {
  return itemFingerprints(pages.flatMap((page) => itemsFromPage(page, itemsPath)));
}

export function duplicateIds(ids: string[]): string[] {
  const seen = new Set<string>();
  const dups: string[] = [];
  for (const id of ids) {
    if (seen.has(id) && !dups.includes(id)) dups.push(id);
    seen.add(id);
  }
  return dups;
}

function readPath(value: unknown, path: string): unknown {
  let current: unknown = value;
  for (const part of path.replace(/^\$\./, "").split(".").filter(Boolean)) {
    if (!isRecord(current)) return undefined;
    current = current[part];
  }
  return current;
}

function asCursor(value: unknown): string | undefined {
  if (typeof value === "string" && value) return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

export function cursorFromPage(body: unknown, cursorPath?: string): string | undefined {
  if (cursorPath) {
    return asCursor(readPath(body, cursorPath));
  }
  if (!isRecord(body)) return undefined;
  // The spec may not declare its cursor. CURSOR_KEYS is the one list of names we guess
  // from, shared with the parser, so a wire read and a spec read never disagree.
  for (const key of CURSOR_KEYS) {
    const value = asCursor(body[key]);
    if (value) return value;
  }
  // CURSOR_ENVELOPES is the one list of holders. A `meta.pagination.nextCursor` body is a
  // full list the walk would otherwise end after page one.
  for (const envelope of CURSOR_ENVELOPES) {
    const holder = envelope ? body[envelope] : body;
    if (!isRecord(holder) || !isRecord(holder.pagination)) continue;
    for (const key of NESTED_CURSOR_KEYS) {
      const value = asCursor(holder.pagination[key]);
      if (value) return value;
    }
  }
  return undefined;
}

/**
 * The continuation of a page that says `has_more: true` (or `hasMore`) and carries no
 * cursor field: Resend and Stripe continue from the last row's id, OpenAI and Anthropic
 * also write it beside the rows as `last_id`. An after-style parameter takes the id; so
 * does any cursor parameter when the spec declares no cursor path (`anyParam`), which is
 * the rule the generated TypeScript and Python pagers share.
 * Undefined when the page does not say there is more or nothing on it continues the
 * walk; the generated pagers throw in that second case, and the walk comparison reports it.
 */
export function hasMoreContinuation(body: unknown, itemsPath: string | undefined, param: string | undefined, anyParam = false): string | undefined {
  if (!isRecord(body) || (body.has_more !== true && body.hasMore !== true) || !(anyParam || isAfterParam(param))) return undefined;
  const last = itemsFromPage(body, itemsPath ?? "$").at(-1);
  const id = isRecord(last) ? last.id : undefined;
  if ((typeof id === "string" && id) || (typeof id === "number" && Number.isFinite(id))) return String(id);
  for (const key of ["last_id", "lastId"]) {
    const value = body[key];
    if (typeof value === "string" && value) return value;
  }
  return undefined;
}

/** A cursor pager with no declared cursor path: any cursor parameter takes a has_more id. */
function undeclaredCursor(pagination: Pagination | undefined): boolean {
  return Boolean(pagination) && (pagination?.style ?? "cursor") === "cursor" && !pagination?.cursorPath;
}

function nextLink(body: unknown, pagination?: Pagination): string | undefined {
  if (!isRecord(body) || typeof body.next !== "string" || !body.next) return undefined;
  // A bare token ("2", an opaque cursor) is not fetchable. Absolute and common
  // relative URL references are. They are resolved and origin-checked below.
  const lower = body.next.toLowerCase();
  if (lower.startsWith("http://") || lower.startsWith("https://") ||
    body.next.startsWith("/") || body.next.startsWith("?") ||
    body.next.startsWith("./") || body.next.startsWith("../")) return body.next;
  // A query separator only ever appears in a link: an opaque cursor does not carry one.
  if (body.next.includes("?")) return body.next;
  // A bare slash is ambiguous, and about a third of base64 cursors carry one. When the
  // spec declares this same field as the cursor, the spec is saying it is a token, and
  // reading it as a relative path walks a route that does not exist, which ends the
  // oracle walk at page one while the generated pager keeps going on the same token.
  if (!body.next.includes("/")) return undefined;
  return pagination?.cursorPath && readPath(body, pagination.cursorPath) === body.next ? undefined : body.next;
}

function limitFromUrl(current?: URL, pagination?: Pagination): number | undefined {
  if (!current) return undefined;
  const raw = current.searchParams.get(pagination?.limitParam ?? "limit");
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export function pageExhausted(body: unknown, itemsPath?: string, current?: URL, pagination?: Pagination): boolean {
  const items = itemsFromPage(body, itemsPath);
  if (items.length === 0) return true;
  if (nextLink(body, pagination)) return false;
  // With no declared cursor path, has_more: false ends the walk, as both generated pagers do.
  if (undeclaredCursor(pagination) && isRecord(body) && body.has_more === false) return true;
  if ((pagination?.style ?? "cursor") === "cursor") {
    return !cursorFromPage(body, pagination?.cursorPath) && !hasMoreContinuation(body, itemsPath ?? pagination?.itemsPath, pagination?.param, undeclaredCursor(pagination));
  }
  // An offset page that carries an explicit `next: null` (or "") is the wire saying
  // done. Absence says nothing: the arithmetic walk continues, so a page that omits
  // the field cannot end the walk early. Mirrored by the emitted offset pagers.
  if (pagination?.style === "offset" && isRecord(body) && "next" in body && (body.next === null || body.next === "")) {
    return true;
  }
  // A cursor or page continuation is authoritative. Servers often cap the page size
  // below the caller's requested limit, so a short page alone cannot end those walks.
  // Offset APIs without a continuation advance arithmetically and may use a short page
  // as their terminal signal, matching the emitted offset pagers.
  const limit = limitFromUrl(current, pagination);
  if (pagination?.style === "offset" && limit !== undefined && items.length < limit) return true;
  return false;
}

export function nextPageUrl(body: unknown, pagination?: Pagination, current?: URL, itemsPath = pagination?.itemsPath): string | undefined {
  const link = nextLink(body, pagination);
  if (link && current) return new URL(link, current).toString();
  if (link) return link;
  const cursor = cursorFromPage(body, pagination?.cursorPath);
  if (cursor && /^https?:\/\//.test(cursor)) return cursor;
  if (cursor && current) {
    const next = new URL(current.href);
    next.searchParams.set(pagination?.param ?? "cursor", cursor);
    return next.toString();
  }
  const after = (pagination?.style ?? "cursor") === "cursor" ? hasMoreContinuation(body, itemsPath, pagination?.param, undeclaredCursor(pagination)) : undefined;
  if (after && current && pagination?.param) {
    const next = new URL(current.href);
    next.searchParams.set(pagination.param, after);
    return next.toString();
  }
  if (pagination?.style === "page" && current) {
    const next = new URL(current.href);
    const page = Number(next.searchParams.get(pagination.param) ?? "1") + 1;
    next.searchParams.set(pagination.param, String(page));
    return next.toString();
  }
  if (pagination?.style === "offset" && current) {
    const next = new URL(current.href);
    const limit = limitFromUrl(current, pagination) ?? 20;
    const offset = Number(next.searchParams.get(pagination.param) ?? "0") + limit;
    next.searchParams.set(pagination.param, String(offset));
    return next.toString();
  }
  return undefined;
}

async function fetchPage(url: string, headers?: Record<string, string>): Promise<unknown | undefined> {
  const response = await fetch(url, {
    headers: { accept: "application/json", "user-agent": "lockstep/0.1", ...headers },
    // Pagination requests can carry caller credentials. Never let fetch follow a
    // server-controlled redirect, because a same-origin continuation can redirect
    // those headers to an unrelated origin before our next-link checks run.
    redirect: "manual",
  });
  if (!response.ok) return undefined;
  const text = await response.text();
  return text ? JSON.parse(text) : {};
}

export async function walkPagesFrom(
  firstUrl: string,
  firstBody: unknown,
  options?: { maxPages?: number; itemsPath?: string; pagination?: Pagination; headers?: Record<string, string> },
): Promise<PageWalk> {
  const maxPages = Math.min(options?.maxPages ?? 3, MAX_PAGES);
  const pages: unknown[] = [firstBody];
  let current = new URL(firstUrl);
  const seen = new Set<string>([current.href]);
  while (pages.length < maxPages) {
    const last = pages[pages.length - 1];
    if (pageExhausted(last, options?.itemsPath, current, options?.pagination)) break;
    const next = nextPageUrl(last, options?.pagination, current, options?.itemsPath);
    if (!next || seen.has(next)) break;
    const nextUrl = new URL(next);
    if (nextUrl.origin !== current.origin || nextUrl.pathname !== current.pathname) break;
    const body = await fetchPage(next, options?.headers);
    if (body === undefined) break;
    pages.push(body);
    current = nextUrl;
    seen.add(current.href);
  }
  return {
    ids: idsFromPages(pages, options?.itemsPath),
    pages: pages.length,
    items: fingerprintsFromPages(pages, options?.itemsPath),
  };
}

export async function walkGetPages(
  startUrl: string,
  options?: { maxPages?: number; itemsPath?: string; pagination?: Pagination; headers?: Record<string, string> },
): Promise<PageWalk> {
  const body = await fetchPage(startUrl, options?.headers);
  if (body === undefined) return { ids: [], pages: 0, items: [] };
  return walkPagesFrom(startUrl, body, options);
}

/** Letta-class client: next page uses last item id as after=, which duplicates on a descending list. */
export function lastIdAfterUrl(page: unknown, current: URL, itemsPath?: string): string | undefined {
  const items = itemsFromPage(page, itemsPath);
  const last = itemId(items.at(-1));
  if (!last) return undefined;
  const next = new URL(current.href);
  next.searchParams.set("after", last);
  return next.toString();
}

export async function walkLastIdAfter(
  startUrl: string,
  options?: { maxPages?: number; itemsPath?: string; headers?: Record<string, string> },
): Promise<PageWalk> {
  const maxPages = Math.min(options?.maxPages ?? 3, MAX_PAGES);
  const pages: unknown[] = [];
  let url: string | undefined = startUrl;
  for (let i = 0; i < maxPages && url; i += 1) {
    const body = await fetchPage(url, options?.headers);
    if (body === undefined) break;
    pages.push(body);
    const current: URL = new URL(url);
    const next = lastIdAfterUrl(body, current, options?.itemsPath);
    if (!next || next === current.href) break;
    url = next;
  }
  return {
    ids: idsFromPages(pages, options?.itemsPath),
    pages: pages.length,
    items: fingerprintsFromPages(pages, options?.itemsPath),
  };
}

export function compareWalks(http: PageWalk, client: PageWalk): string | undefined {
  const dups = duplicateIds(client.ids);
  if (dups.length) return `pagination: duplicate ids ${dups.join(", ")}`;
  if (http.ids.join("\0") !== client.ids.join("\0")) {
    return `pagination: expected ${http.ids.length} items [${http.ids.slice(0, 6).join(",")}], observed ${client.ids.length} [${client.ids.slice(0, 6).join(",")}]`;
  }
  if (http.pages !== client.pages) {
    return `pagination: expected ${http.pages} pages, observed ${client.pages}`;
  }
  if (http.items && client.items && http.items.join("\0") !== client.items.join("\0")) {
    return `pagination: expected ${http.items.length} row fingerprints, observed ${client.items.length}`;
  }
  return undefined;
}
