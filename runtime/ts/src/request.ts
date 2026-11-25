import { CONSTANTS } from "./constants.ts";
import type { ClientOptions, RequestOptions } from "./descriptor.ts";
import { appendMultipartBody, formBodyPairs } from "./multipart.ts";
import { envValue } from "./platform.ts";

// Everything about one request that does not change between attempts: the URL with its query, the
// headers before auth, the body encoding, and the path guards that keep a parameter inside its segment.

/** The version of this package. */
export const VERSION = CONSTANTS.version;
export const USER_AGENT = CONSTANTS.userAgent;

/** The base URL a client uses when none is passed: the kit's base URL variable, then the API's first server. */
export function defaultBaseUrl(): string {
  return envValue(CONSTANTS.baseUrlEnv) ?? CONSTANTS.baseUrl;
}

export type HeaderBag = Record<string, string | number | boolean | undefined>;
export type BodyEncoding = "" | "form" | "multipart";

/** Build a request path. Each value fills exactly one segment: its slashes are encoded, so it cannot address another endpoint. */
export function urlPath(parts: TemplateStringsArray, ...values: Array<string | number | boolean>): string {
  // An empty segment changes the route: get("") would read the collection, delete_("")
  // would delete it. Refused before anything is sent, like a dot segment.
  for (const value of values as unknown[]) {
    if (value === undefined || value === null || value === "") throw new TypeError("path parameter cannot be empty, null or undefined");
  }
  return parts.reduce((out, part, index) => out + part + (index < values.length ? encodeURIComponent(String(values[index])) : ""), "");
}

/** A path parameter must never change the route: "." and ".." segments, plain or percent-encoded, are refused. */
export function refuseDotSegments(path: string): void {
  for (const segment of path.split("?")[0]!.split("/")) {
    const plain = segment.replace(/%2e/gi, ".");
    if (plain === "." || plain === "..") throw new TypeError("path parameter cannot be a dot segment");
  }
}

/** Base URL plus path, with exactly one slash between them. */
export function joinUrl(baseUrl: string, path: string): URL {
  const root = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  return new URL(root + (path.startsWith("/") ? path : `/${path}`));
}

/**
 * Serialize query values onto a URL. undefined and null are omitted (never the literal "null");
 * 0 and false are sent; an array is one key per item (OpenAPI form, explode true).
 */
export function appendQuery(url: URL, query: object | undefined): void {
  if (!query) return;
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined && item !== null) url.searchParams.append(key, String(item));
      }
    } else {
      url.searchParams.set(key, String(value));
    }
  }
}

/** Client default query, then the operation's query, then the per-request query: later wins. */
export function mergeQuery(defaultQuery: object | undefined, query: object | undefined, requestQuery: object | undefined): object | undefined {
  return defaultQuery || requestQuery ? { ...defaultQuery, ...query, ...requestQuery } : query;
}

export interface PreparedRequest {
  readonly url: URL;
  /** Lower-case header names, before auth and the attempt header. */
  readonly headers: Record<string, string>;
  /** Headers the caller set to undefined: removed again after auth. */
  readonly dropped: Set<string>;
  /** The JSON value to send, or the form fields; a GraphQL document wraps the caller's variables. */
  readonly payload: unknown;
  /** The encoded form or multipart body, built once and sent on every attempt. */
  readonly formBody: string | FormData | undefined;
}

export interface RequestParts {
  readonly method: string;
  readonly path: string;
  readonly body?: unknown;
  readonly query?: object | undefined;
  readonly extraHeaders?: HeaderBag | undefined;
  readonly extraCookies?: HeaderBag | undefined;
  readonly opts?: RequestOptions | undefined;
  readonly bodyEncoding: BodyEncoding;
  readonly accept?: string | undefined;
  readonly graphql?: { query: string; field: string } | undefined;
}

export function prepareRequest(options: ClientOptions & { baseUrl: string }, parts: RequestParts): PreparedRequest {
  const { method, path, body, query, extraHeaders, extraCookies, opts, bodyEncoding, accept, graphql } = parts;
  refuseDotSegments(path);
  const url = joinUrl(options.baseUrl, path);
  appendQuery(url, mergeQuery(options.defaultQuery, query, opts?.query));
  const headers: Record<string, string> = { accept: accept ?? "application/json", "user-agent": USER_AGENT };
  const bodyValue = method === "GET" || method === "HEAD" ? undefined : body;
  // A GraphQL request is a document; the caller's body is the variables.
  const payload = graphql ? { query: graphql.query, variables: bodyValue ?? {} } : bodyValue;
  // multipart lets fetch set its own Content-Type (with the boundary); we set the others.
  const formBody = payload === undefined ? undefined : bodyEncoding === "form" ? new URLSearchParams(formBodyPairs(payload)).toString() : bodyEncoding === "multipart" ? (() => { const fd = new FormData(); appendMultipartBody(fd, payload); return fd; })() : undefined;
  for (const [key, value] of Object.entries(options.headers ?? {})) headers[key.toLowerCase()] = value;
  if (payload !== undefined && bodyEncoding !== "multipart") headers["content-type"] = bodyEncoding === "form" ? "application/x-www-form-urlencoded" : "application/json";
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      // Header names are case-insensitive on the wire; a spec-declared
      // Content-Type must overwrite the transport default, not join it.
      if (value !== undefined) headers[key.toLowerCase()] = String(value);
    }
  }
  if (bodyEncoding === "multipart") {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === "content-type") delete headers[key];
    }
  }
  if (opts?.lastEventId !== undefined && !Object.keys(headers).some((key) => key.toLowerCase() === "last-event-id")) {
    headers["Last-Event-ID"] = opts.lastEventId;
  }
  // A header the caller set to undefined is removed, including one auth would add.
  const dropped = new Set<string>();
  if (opts?.headers) {
    for (const [key, value] of Object.entries(opts.headers)) {
      if (value === undefined) {
        delete headers[key.toLowerCase()];
        dropped.add(key.toLowerCase());
      } else headers[key.toLowerCase()] = value;
    }
  }
  if (extraCookies) {
    const cookieParts = Object.entries(extraCookies).filter(([, value]) => value !== undefined).map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    // Append: cookie-borne auth may already occupy the header.
    if (cookieParts.length) headers.cookie = [headers.cookie, ...cookieParts].filter(Boolean).join("; ");
  }
  return { url, headers, dropped, payload, formBody };
}
