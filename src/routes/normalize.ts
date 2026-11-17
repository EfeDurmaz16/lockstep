import type { HttpVerb } from "./types.js";
import { HTTP_VERBS } from "./types.js";

const VERB_SET = new Set<string>(HTTP_VERBS);
const VERB_ALIASES: Record<string, HttpVerb> = { DEL: "DELETE", DESTROY: "DELETE" };

export function asVerb(text: string | undefined): HttpVerb | undefined {
  if (!text) return undefined;
  const upper = text.toUpperCase();
  if (VERB_SET.has(upper)) return upper as HttpVerb;
  return undefined;
}

/** Split an identifier into lowercase words: executeGetRequest, post_form, HTTPGet. */
export function identWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

/**
 * Read a verb from a function name. The first word wins (postForm, getJSON);
 * otherwise the name must hold exactly one verb word (executeGetRequest, HttpDelete).
 * A name with two verb words (getOrPost) says nothing.
 */
export function verbFromName(name: string): HttpVerb | undefined {
  const words = identWords(name);
  const toVerb = (word: string): HttpVerb | undefined => asVerb(word) ?? VERB_ALIASES[word.toUpperCase()];
  const first = words[0] ? toVerb(words[0]) : undefined;
  if (first) return first;
  const found = words.map(toVerb).filter((verb): verb is HttpVerb => verb !== undefined);
  return found.length === 1 ? found[0] : undefined;
}

/** True when the name is nothing but a verb: get, Post, delete. */
export function isBareVerb(name: string): boolean {
  const words = identWords(name);
  return words.length === 1 && (asVerb(words[0]) !== undefined || words[0] === "del");
}

const TRANSPORT_WORDS = new Set([
  "request", "requests", "req", "fetch", "execute", "exec", "call", "send", "api", "http", "https", "rest",
  "invoke", "dispatch", "form", "json", "multipart", "url", "endpoint", "curl", "raw",
]);

const REQUEST_WORDS = new Set(["request", "requests", "req", "fetch", "execute", "exec", "call", "send", "http", "https", "rest", "invoke", "dispatch", "curl", "perform", "transmit"]);

/**
 * Stricter than isTransportName: the name says it sends a request (makeGetRequest, executeHttpRequest),
 * not only that it touches the API (get_api_mode, getApiKey, postJson).
 */
export function isRequestName(name: string): boolean {
  return identWords(name).some((word) => REQUEST_WORDS.has(word));
}

/** True when a multi-word name reads like a transport helper: executeGetRequest, postForm, api_call. */
export function isTransportName(name: string): boolean {
  return identWords(name).some((word) => TRANSPORT_WORDS.has(word));
}

// Receiver names are matched by whole words (identWords), never by substring: `apiCache`,
// `request_options` and `requestBody` must not read as transports because they contain one.
const TRANSPORT_RECEIVER_WORDS = new Set([
  "client", "http", "https", "httpx", "api", "request", "requests", "requester", "conn", "connection", "session",
  "rest", "axios", "transport", "transporter", "fetch", "fetcher", "agent", "resource", "service", "sdk", "faraday",
  "guzzle", "okhttp", "curl",
]);
/** A receiver whose last word is one of these holds data, whatever the words before it say. */
const DATA_RECEIVER_WORDS = new Set([
  "options", "option", "opts", "body", "headers", "header", "cache", "params", "param", "kwargs", "dict", "data", "map",
  "store", "query", "args", "config", "settings", "env", "attrs", "attributes", "meta", "metadata", "fields", "values",
  "payload", "context", "ctx", "state", "storage", "props", "info", "result", "response", "json", "hash", "list", "set",
]);
/** Words that mark a server-side router, where `get("/health", handler)` registers a route instead of calling one. */
const SERVER_RECEIVER_WORDS = new Set(["app", "router", "server", "routes", "route", "express", "fastify", "koa", "hono", "mux", "blueprint", "bp", "engine"]);

export function isTransportReceiver(receiver: string | undefined): boolean {
  if (receiver === undefined) return false;
  const words = identWords(receiver);
  const last = words[words.length - 1];
  if (last === undefined || DATA_RECEIVER_WORDS.has(last) || isServerReceiver(receiver)) return false;
  return words.some((word) => TRANSPORT_RECEIVER_WORDS.has(word));
}

/** True when the receiver's last word says it holds data: requestOptions, apiCache, kwargs. */
export function isDataReceiver(receiver: string | undefined): boolean {
  if (receiver === undefined) return false;
  const words = identWords(receiver);
  const last = words[words.length - 1];
  return last !== undefined && DATA_RECEIVER_WORDS.has(last);
}

/** True when the receiver names a server router: app, router, fastify, this.app. */
export function isServerReceiver(receiver: string | undefined): boolean {
  return receiver !== undefined && identWords(receiver).some((word) => SERVER_RECEIVER_WORDS.has(word));
}

/** A leading hole only stands for the host when its name says so: {baseUrl}, {self.api_base}, {BASE}. */
const HOST_HOLE = /base|url|uri|host|endpoint|origin|server|domain|root|api|prefix|address/i;

export interface CleanPath {
  path: string;
  /** Static query keys found after ? in the raw template. */
  query: string[];
  /** "absolute" paths started with / or a host; "relative" ones did not. */
  kind: "absolute" | "relative";
}

const RELATIVE_PATH = /^[A-Za-z0-9_.~{}-]+(\/[A-Za-z0-9_.~{}:-]*)*$/;

/**
 * Reduce a raw template to a comparable path, or undefined when the text is not
 * a path at all. Handles full URLs, a base-URL hole in front, query suffixes,
 * and a query hole glued to the last segment (`/templates{query}`).
 */
export function cleanPath(raw: string): CleanPath | undefined {
  let text = raw.trim();
  if (!text || /\s/.test(text)) return undefined;
  let kind: CleanPath["kind"] = "relative";
  const url = /^https?:\/\/[^/]+(\/.*)?$/i.exec(text);
  if (url) {
    text = url[1] ?? "/";
    kind = "absolute";
  } else if (/^(\{[^}]+\})+\//.test(text)) {
    // `${this.baseUrl}/notes/${id}`: the leading hole is the host, not a path parameter. Any other
    // leading hole (`Inbox::path($id) . '/drafts'`, `${cardId}/orders`) is a path prefix this
    // reader cannot see, so the path is unknown rather than shorter than it really is.
    const holes = /^(\{[^}]+\})+/.exec(text)![0];
    if (!HOST_HOLE.test(holes)) return undefined;
    text = text.slice(holes.length);
    kind = "absolute";
  } else if (text.startsWith("/")) {
    kind = "absolute";
  }
  const [beforeQuery, queryText] = splitOnce(text, "?");
  const query = queryText
    ? queryText
        .split("&")
        .map((pair) => pair.split("=")[0] ?? "")
        .filter((key) => /^[A-Za-z_][A-Za-z0-9_.[\]-]*$/.test(key))
    : [];
  let path = beforeQuery;
  // A hole glued to the end of a static segment is a query or suffix, not a path parameter.
  path = path.replace(/([A-Za-z0-9_-])\{[^}/]+\}$/, "$1");
  path = path.replace(/\/{2,}/g, "/");
  if (path.length > 1) path = path.replace(/\/+$/, "");
  if (kind === "relative") {
    if (!RELATIVE_PATH.test(path)) return undefined;
    path = `/${path}`;
  } else if (!/^\/[A-Za-z0-9_.~{}:@%/$+,;=*()!'-]*$/.test(path)) {
    return undefined;
  }
  // A path that is only holes says nothing about the route.
  if (!/[A-Za-z0-9]/.test(path.replace(/\{[^}]*\}/g, ""))) return undefined;
  return { path, query, kind };
}

function splitOnce(text: string, separator: string): [string, string | undefined] {
  const index = text.indexOf(separator);
  return index === -1 ? [text, undefined] : [text.slice(0, index), text.slice(index + 1)];
}

export function pathParams(path: string): string[] {
  return [...path.matchAll(/\{([^}]*)\}/g)].map((match) => match[1] ?? "");
}

/** Convert :id, <id>, [id] and {id} notations to {id}. */
export function unifyHoles(path: string): string {
  return path
    .replace(/\/:([A-Za-z_][A-Za-z0-9_]*)/g, "/{$1}")
    .replace(/<([A-Za-z_][A-Za-z0-9_ -]*)>/g, "{$1}")
    .replace(/\[([A-Za-z_][A-Za-z0-9_]*)\]/g, "{$1}");
}

/** Path with every hole anonymized: /form/{formID}/files to /form/{}/files. */
export function pathShape(path: string): string {
  const shaped = unifyHoles(path).replace(/\{[^}]*\}/g, "{}");
  return shaped.length > 1 ? shaped.replace(/\/+$/, "") : shaped;
}

export function routeShape(verb: HttpVerb, path: string): string {
  return `${verb} ${pathShape(path)}`;
}

/** Parameter names compare without case, underscores or dashes: order_by equals orderBy. */
export function paramKey(name: string): string {
  return name.replace(/\[\]$/, "").replace(/[_-]/g, "").toLowerCase();
}

const HOLE_NOISE = new Set(["to_s", "to_i", "tostring", "string", "value", "text", "str", "id_str", "this", "self", "strconv", "encodeuricomponent"]);

/** Pick a hole name from a dotted or arrowed access chain: this.form.id to id, formID.to_s to formID. */
export function holeFromChain(parts: string[]): string {
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index];
    if (part && !HOLE_NOISE.has(part.toLowerCase())) return part.replace(/[^A-Za-z0-9_]/g, "") || "param";
  }
  return "param";
}
