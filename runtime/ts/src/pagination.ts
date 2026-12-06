import { APIPromise, type CallHandle } from "./api-promise.ts";
import type { DescriptorPage, DescriptorSlot, OperationDescriptor, ValuePath } from "./descriptor.ts";
import { RedirectRefusedError, ResponseDecodeError, ValidationError } from "./errors.ts";

const HAS_MORE_WITHOUT_ID = "the page says has_more, but its last item carries no id to continue from; the rest of the list cannot be requested";
/** A server that ignores the continuation answers the page just read again; the walk fails closed instead of looping. */
export const NO_PROGRESS = "pagination made no progress: repeated page";
/** A next request this walk already sent (a cursor cycle such as B, A, B): the walk fails closed instead of looping. */
export const REPEATED_REQUEST = "pagination made no progress: repeated request";

// Lists (design 5.4): one Page type and one stepper per page kind. A stepper answers one question: given the
// request that produced this page and its response, what edit makes the next request, or is this the last
// page. The edit is also the continuation token, so a list can resume from Page.nextPageToken().

/** The parts of a list request a stepper may change. `url` replaces the path and query (link and next URL pages). */
export interface PageRequest {
  readonly params: Readonly<Record<string, unknown>>;
  readonly body: unknown;
  readonly url?: string;
}

export type PageEdit =
  | { readonly kind: "set"; readonly slot: DescriptorSlot; readonly value: unknown }
  | { readonly kind: "url"; readonly url: string };

export type NextStep = { readonly done: true } | { readonly done: false; readonly edit: PageEdit } | { readonly done: false; readonly error: Error };

/** A value at a path; an array met before the path ends is read at its last element. */
export function pathValue(value: unknown, path: ValuePath): unknown {
  let at = value;
  for (const key of path) {
    if (Array.isArray(at) && typeof key === "string") at = at[at.length - 1];
    if (at === null || typeof at !== "object") return undefined;
    at = (at as Record<string | number, unknown>)[key];
  }
  return at;
}

/** Cursor field names seen on the wire, most specific first (CURSOR_KEYS in src/graph/semantics/pagination.ts). */
const CURSOR_KEYS: readonly string[] = ["next_cursor","nextCursor","next_page_token","nextPageToken","next_page","nextPage","end_cursor","endCursor","cursor"];
/** Objects a response hangs its pagination block under, outermost first; "" is the body itself (CURSOR_ENVELOPES). */
const CURSOR_ENVELOPES: readonly string[] = ["","meta","data"];
/** A nested next is a cursor (NESTED_CURSOR_KEYS). */
const NESTED_CURSOR_KEYS: readonly string[] = [...CURSOR_KEYS, "next"];
/** Envelope keys the rows of an undeclared page are read from, in order (LOOSE_ROW_KEYS). */
const LOOSE_ROW_KEYS: readonly string[] = ["data","items","results"];
/** Envelope keys that are never the rows (ENVELOPE_SKIP). */
const ENVELOPE_SKIP: readonly string[] = ["errors","error","warnings","messages","pagination","meta","metadata","links","cursors","cursor","next_cursor","success","has_more","result_info"];

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** The cursor of a response that names no cursor field (`next: []`), looked up by the generator-wide key tables. */
export function looseCursor(body: unknown): string | number | undefined {
  const read = (from: Record<string, unknown>, keys: readonly string[]): string | number | undefined => {
    for (const key of keys) {
      const value = from[key];
      if (typeof value === "string" && value) return value;
      if (typeof value === "number" && Number.isFinite(value)) return value;
    }
    return undefined;
  };
  const top = read(record(body), CURSOR_KEYS);
  if (top !== undefined) return top;
  for (const envelope of CURSOR_ENVELOPES) {
    const nested = read(record(record(envelope ? record(body)[envelope] : body).pagination), NESTED_CURSOR_KEYS);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

/** The rows of a page whose items path is undeclared, by the generator-wide envelope tables. */
export function looseRows(body: unknown): unknown[] | undefined {
  if (Array.isArray(body)) return body;
  const rec = record(body);
  for (const key of LOOSE_ROW_KEYS) if (Array.isArray(rec[key])) return rec[key] as unknown[];
  const arrays = Object.entries(rec).filter(([key, value]) => !ENVELOPE_SKIP.includes(key) && Array.isArray(value));
  return arrays.length === 1 ? arrays[0]![1] as unknown[] : undefined;
}

/** The rows of a page; undefined when the items path does not hold an array (the list then ends). */
export function itemsOf(body: unknown, items: ValuePath): unknown[] | undefined {
  const value = items.length ? pathValue(body, items) : body;
  if (Array.isArray(value)) return value;
  // An empty items path on an object body reads its one row array, as in Python and Go; none is an empty page.
  if (items.length || value === null || typeof value !== "object") return undefined;
  return looseRows(value) ?? [];
}

/** The value a request sent in a slot. */
export function sentValue(request: PageRequest, slot: DescriptorSlot): unknown {
  if (request.url !== undefined && slot.in === "query") return new URL(request.url).searchParams.get(slot.name) ?? undefined;
  if (slot.in === "body") return record(request.body)[slot.name];
  return request.params[slot.name];
}

export function applyEdit(request: PageRequest, edit: PageEdit): PageRequest {
  if (edit.kind === "url") return { ...request, url: edit.url };
  const { slot, value } = edit;
  if (slot.in === "body") return { ...request, body: { ...record(request.body), [slot.name]: value } };
  if (request.url !== undefined && slot.in === "query") {
    const url = new URL(request.url);
    url.searchParams.set(slot.name, String(value));
    return { ...request, url: url.toString() };
  }
  return { ...request, params: { ...request.params, [slot.name]: value } };
}

/** The rel="next" target of an RFC 8288 Link header. */
export function linkNext(header: string | null): string | undefined {
  if (!header) return undefined;
  for (const match of header.matchAll(/<([^>]*)>((?:\s*;\s*[^;,]*)*)/g)) {
    const rel = /;\s*rel\s*=\s*(?:"([^"]*)"|([^\s;,]+))/i.exec(match[2] ?? "");
    const names = (rel?.[1] ?? rel?.[2] ?? "").toLowerCase().split(/\s+/);
    if (names.includes("next")) return match[1];
  }
  return undefined;
}

/**
 * True when a next value is a link reference and not an opaque token (the check oracle's rule, src/paginate.ts
 * nextLink): an absolute http(s) URL, a path, a query, or a dot path; a value with a "?" (a token never carries
 * one); a value with a "/" only when it is not the declared cursor field (a third of base64 tokens carry one).
 */
export function isLinkReference(value: string, declaredCursor: boolean): boolean {
  const lower = value.toLowerCase();
  if (lower.startsWith("http://") || lower.startsWith("https://")) return true;
  if (value.startsWith("/") || value.startsWith("?") || value.startsWith("./") || value.startsWith("../") || value.includes("?")) return true;
  return value.includes("/") && !declaredCursor;
}

/**
 * The link a cursor page continues at, when its continuation is a link and not a token: a top-level `next` that is a
 * link reference, or a cursor value that is an absolute URL. Undefined when the cursor is a token.
 */
export function cursorLink(body: unknown, next: ValuePath): string | undefined {
  const top = record(body).next;
  if (typeof top === "string" && top && isLinkReference(top, next.length === 1 && next[0] === "next")) return top;
  const cursor = next.length ? pathValue(body, next) : looseCursor(body);
  return typeof cursor === "string" && /^https?:\/\//i.test(cursor) ? cursor : undefined;
}

/** A done flag at the cursor's done path: has_more and its kin end the list when not true; anything else when true. */
function cursorDone(body: unknown, path: ValuePath): boolean {
  const value = pathValue(body, path);
  const key = String(path[path.length - 1] ?? "").toLowerCase().replace(/[-_]/g, "");
  if (/^(has(more|next|nextpage)|more|hasmoreitems)$/.test(key)) return value !== true;
  return value === true;
}

export interface StepInput {
  readonly step: DescriptorPage;
  readonly request: PageRequest;
  /** The URL the page was fetched from. */
  readonly url: URL;
  readonly body: unknown;
  readonly headers: Headers;
  readonly items: readonly unknown[] | undefined;
  readonly warn: (message: string) => void;
}

/** The Link header's next: followed on this origin only, else the list ends with a warning. */
function linkHeaderStep(input: StepInput): NextStep {
  const target = linkNext(input.headers.get("link"));
  if (!target) return { done: true };
  const next = new URL(target, input.url);
  if (next.origin !== input.url.origin) {
    input.warn(`the next page link points at another origin (${next.origin}); the list stops here`);
    return { done: true };
  }
  return { done: false, edit: { kind: "url", url: next.toString() } };
}

/** The six steppers. */
export function nextStep(input: StepInput): NextStep {
  const { step, request, url, body, items } = input;
  const done: NextStep = { done: true };
  if (items === undefined) return done;
  const set = (slot: DescriptorSlot, value: unknown): NextStep => ({ done: false, edit: { kind: "set", slot, value } });
  switch (step.kind) {
    case "cursor": {
      if (step.done && cursorDone(body, step.done)) return done;
      const link = cursorLink(body, step.next);
      if (link !== undefined) {
        // A link continues the list at that URL, its query replacing the query. It must stay on this list's route.
        const next = new URL(link, url);
        if (next.origin !== url.origin || next.pathname !== url.pathname) {
          input.warn(`the next page link points at another ${next.origin !== url.origin ? `origin (${next.origin})` : `path (${next.pathname})`}; the list stops here`);
          return done;
        }
        return { done: false, edit: { kind: "url", url: next.toString() } };
      }
      const cursor = step.next.length ? pathValue(body, step.next) : looseCursor(body);
      if (cursor === undefined || cursor === null || cursor === "") {
        // A cursor the spec names no field for (GitHub's after, cursor and since lists) may go on in the Link header,
        // read as the linkHeader kind reads it: its next, on this origin only.
        return step.next.length ? done : linkHeaderStep(input);
      }
      return set(step.param, cursor);
    }
    case "afterId": {
      if (pathValue(body, step.hasMore) !== true || !items.length) return done;
      const id = pathValue(body, step.id);
      // has_more with no id to continue from: the rest of the list cannot be asked for, so say so instead of ending.
      if (id === undefined || id === null || id === "") return { done: false, error: new ResponseDecodeError({ message: HAS_MORE_WITHOUT_ID }) };
      return set(step.param, id);
    }
    case "page": {
      if (!items.length) return done;
      if (step.next) {
        // A declared next page: its value is the next request; null, absent, or the page just sent ends the list.
        const following = pathValue(body, step.next);
        if (following === undefined || following === null || following === "") return done;
        if (String(following) === String(sentValue(request, step.param) ?? step.start)) return done;
        return set(step.param, following);
      }
      const sent = Number(sentValue(request, step.param) ?? step.start);
      const n = Number.isFinite(sent) ? sent : step.start;
      const total = step.totalPages ? Number(pathValue(body, step.totalPages)) : Number.NaN;
      const current = step.current ? Number(pathValue(body, step.current)) : Number.NaN;
      if (Number.isFinite(total) && (n >= total || (Number.isFinite(current) && current >= total))) return done;
      return set(step.param, n + 1);
    }
    case "offset": {
      const sent = Number(sentValue(request, step.param) ?? 0);
      const offset = Number.isFinite(sent) ? sent : 0;
      if (!items.length) return done;
      const total = step.total ? Number(pathValue(body, step.total)) : Number.NaN;
      if (Number.isFinite(total) && offset + items.length >= total) return done;
      return set(step.param, offset + items.length);
    }
    case "linkHeader":
      return linkHeaderStep(input);
    case "nextUrl": {
      const target = pathValue(body, step.next);
      if (typeof target !== "string" || !target) return done;
      const next = new URL(target, url);
      if (next.origin !== url.origin) return { done: false, error: new RedirectRefusedError({ message: `the next page URL points at another origin (${next.origin}); it is not followed` }) };
      return { done: false, edit: { kind: "url", url: next.toString() } };
    }
  }
}

/** The first request of a list: a page list with a declared next page sends its start page when the caller sent none. */
export function firstRequest(step: DescriptorPage, request: PageRequest): PageRequest {
  if (step.kind !== "page" || !step.next || sentValue(request, step.param) !== undefined) return request;
  return applyEdit(request, { kind: "set", slot: step.param, value: step.start });
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record).sort().filter((key) => record[key] !== undefined).map((key) => JSON.stringify(key) + ":" + canonical(record[key]));
    return "{" + entries.join(",") + "}";
  }
  return JSON.stringify(value) ?? "null";
}

export function requestKey(request: PageRequest): string {
  return canonical({ params: request.params, body: request.body, url: request.url });
}

function base64Url(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(token: string): string {
  const binary = atob(token.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

/** An opaque continuation token for an edit. */
export function encodePageToken(edit: PageEdit): string {
  return base64Url(JSON.stringify(edit));
}

export function decodePageToken(token: string): PageEdit {
  try {
    const edit = JSON.parse(fromBase64Url(token)) as PageEdit;
    if (edit && (edit.kind === "set" || edit.kind === "url")) return edit;
  } catch {
    /* refused below */
  }
  throw new ValidationError({ message: "pageToken is not a token this client issued" });
}

/** What a Page needs from the client: send one page request. */
export interface PageFetch {
  readonly op: OperationDescriptor;
  fetch(request: PageRequest): Promise<{ handle: CallHandle<unknown>; url: URL }>;
  warn(message: string): void;
}

export interface Page<Item, Body> extends AsyncIterable<Item> {}

/**
 * The requests a walk sent, newest first. `sent` is shared by the walk and may hold requests of a branch that is no
 * longer this page's (getNextPage called twice on one page), so a hit there is confirmed on the parent chain.
 */
export interface PageTrail {
  readonly key: string;
  readonly parent: PageTrail | undefined;
  readonly sent: Set<string>;
}

function onTrail(trail: PageTrail, key: string): boolean {
  if (!trail.sent.has(key)) return false;
  for (let at: PageTrail | undefined = trail; at; at = at.parent) if (at.key === key) return true;
  return false;
}

export class Page<Item, Body = unknown> {
  readonly items: Item[];
  readonly body: Body;
  readonly response: Response;
  readonly requestId: string | null;
  private readonly next: NextStep;
  private readonly context: PageFetch;
  private readonly request: PageRequest;
  private readonly trail: PageTrail;

  constructor(context: PageFetch, request: PageRequest, url: URL, body: Body, response: Response, requestId: string | null, trail?: PageTrail) {
    this.context = context;
    this.request = request;
    this.body = body;
    this.response = response;
    this.requestId = requestId;
    const page = context.op.page!;
    const items = itemsOf(body, page.items);
    this.items = (items ?? []) as Item[];
    let next = nextStep({ step: page.step, request, url, body, headers: response.headers, items, warn: (message) => context.warn(message) });
    const key = requestKey(request);
    this.trail = { key, parent: trail, sent: trail?.sent ?? new Set<string>() };
    this.trail.sent.add(key);
    if (!next.done && "edit" in next) {
      const nextKey = requestKey(applyEdit(request, next.edit));
      // A next request equal to the one just sent ends the list (repeat guard).
      if (nextKey === key) next = { done: true };
      // One this walk sent earlier is a cycle (B, A, B): fail closed after this page's items, as the legacy pagers did.
      else if (onTrail(this.trail, nextKey)) next = { done: false, error: new ResponseDecodeError({ message: REPEATED_REQUEST }) };
    }
    this.next = next;
    Object.defineProperty(this, Symbol.asyncIterator, { value: () => this.iterItems() });
  }

  hasNextPage(): boolean {
    return !this.next.done;
  }

  /** Opaque; pass it as RequestOptions.pageToken on the same list call to resume. null when this is the last page. */
  nextPageToken(): string | null {
    return !this.next.done && "edit" in this.next ? encodePageToken(this.next.edit) : null;
  }

  async getNextPage(): Promise<Page<Item, Body>> {
    const next = this.next;
    if ("error" in next) throw next.error;
    // Narrowed by "in", not by done: a consumer compiling the kit without strictNullChecks narrows only that way.
    if (!("edit" in next)) throw new ValidationError({ message: "this is the last page" });
    const page = await fetchPage<Item, Body>(this.context, applyEdit(this.request, next.edit), this.trail);
    // No progress: a full page equal to the one just read means the server ignored the continuation.
    if (page.items.length && canonical(page.items) === canonical(this.items)) throw new ResponseDecodeError({ message: NO_PROGRESS });
    return page;
  }

  async *iterPages(): AsyncGenerator<Page<Item, Body>> {
    let page: Page<Item, Body> = this;
    for (;;) {
      yield page;
      if (!page.hasNextPage()) return;
      page = await page.getNextPage();
    }
  }

  private async *iterItems(): AsyncGenerator<Item> {
    for await (const page of this.iterPages()) yield* page.items;
  }
}

export async function fetchPage<Item, Body>(context: PageFetch, request: PageRequest, trail?: PageTrail): Promise<Page<Item, Body>> {
  const { handle, url } = await context.fetch(request);
  const body = await handle.parse();
  return new Page<Item, Body>(context, request, url, body as Body, handle.response(), handle.requestId, trail);
}

export interface PagePromise<Item, Body> extends AsyncIterable<Item> {}

/** A list call: await it for the first page, iterate it for every item across pages. Nothing is sent before either. */
export class PagePromise<Item, Body = unknown> extends APIPromise<Page<Item, Body>> {
  constructor(start: () => Promise<CallHandle<Page<Item, Body>>>) {
    super(start, true);
    Object.defineProperty(this, Symbol.asyncIterator, { value: () => this.iterItems() });
  }

  async *iterPages(): AsyncGenerator<Page<Item, Body>> {
    const first = await this;
    yield* first.iterPages();
  }

  private async *iterItems(): AsyncGenerator<Item> {
    for await (const page of this.iterPages()) yield* page.items;
  }

  /** Bounded collect: a limit is required, so a list never loads an unbounded number of items by accident. */
  async toArray(options: { readonly limit: number }): Promise<Item[]> {
    if (!Number.isInteger(options.limit) || options.limit < 0) throw new ValidationError({ message: "toArray needs a non-negative integer limit" });
    const out: Item[] = [];
    if (options.limit === 0) return out;
    for await (const item of this) {
      out.push(item);
      if (out.length >= options.limit) break;
    }
    return out;
  }
}
