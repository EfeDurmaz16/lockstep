// Name heuristics for reading SDK source: which identifiers send requests, which receivers
// are transports. The generic path helpers (cleanPath, pathShape, routeShape, ...) live in
// src/match/route.ts, the one route matcher.
import { asVerb, type HttpVerb } from "../match/route.js";

const VERB_ALIASES: Record<string, HttpVerb> = { DEL: "DELETE", DESTROY: "DELETE" };

/** Split an identifier into lowercase words: executeGetRequest, post_form, HTTPGet. */
const WORDS = new Map<string, readonly string[]>();

/** The words of an identifier, lower case. Memoized: the reader asks for the same few thousand names again and again. */
export function identWords(name: string): readonly string[] {
  const known = WORDS.get(name);
  if (known) return known;
  const words = Object.freeze(
    name
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
      .split(/[^A-Za-z0-9]+/)
      .filter(Boolean)
      .map((word) => word.toLowerCase()),
  );
  if (WORDS.size > 50_000) WORDS.clear();
  WORDS.set(name, words);
  return words;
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
  "key", "keys",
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

const HOLE_NOISE = new Set(["to_s", "to_i", "tostring", "string", "value", "text", "str", "id_str", "this", "self", "strconv", "encodeuricomponent"]);

/** Pick a hole name from a dotted or arrowed access chain: this.form.id to id, formID.to_s to formID. */
export function holeFromChain(parts: string[]): string {
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index];
    if (part && !HOLE_NOISE.has(part.toLowerCase())) return part.replace(/[^A-Za-z0-9_]/g, "") || "param";
  }
  return "param";
}
