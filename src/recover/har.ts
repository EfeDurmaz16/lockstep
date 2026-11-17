// HAR 1.2 in and out. HAR is what browsers (DevTools "Save all as HAR"),
// proxies (mitmproxy, Charles, Fiddler) and `lockstep record` write, so it is
// the one traffic format recovery reads. Reading drops browser noise (scripts,
// styles, images, fonts, documents) and redacts every exchange.
import type { Exchange, ExchangeBody } from "./types.js";
import { isFormMedia, isJsonMedia, redactBody, redactHeaders, redactUrl, type RedactOptions } from "./redact.js";

export class HarError extends Error {}

interface HarNameValue {
  name: string;
  value: string;
}

export interface HarEntry {
  startedDateTime: string;
  time: number;
  request: {
    method: string;
    url: string;
    httpVersion: string;
    cookies: HarNameValue[];
    headers: HarNameValue[];
    queryString: HarNameValue[];
    postData?: { mimeType: string; text?: string; params?: Array<{ name: string; value?: string; fileName?: string; contentType?: string }> };
    headersSize: number;
    bodySize: number;
  };
  response: {
    status: number;
    statusText: string;
    httpVersion: string;
    cookies: HarNameValue[];
    headers: HarNameValue[];
    content: { size: number; mimeType: string; text?: string; encoding?: string; comment?: string };
    redirectURL: string;
    headersSize: number;
    bodySize: number;
  };
  cache: Record<string, never>;
  timings: { send: number; wait: number; receive: number };
  comment?: string;
}

export interface HarDocument {
  log: {
    version: "1.2";
    creator: { name: string; version: string };
    entries: HarEntry[];
    comment?: string;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function baseMedia(mimeType: unknown): string {
  return typeof mimeType === "string" ? (mimeType.split(";")[0] ?? "").trim().toLowerCase() : "";
}

function headerMap(list: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    if (!isRecord(item) || typeof item.name !== "string") continue;
    const name = item.name.toLowerCase();
    // HTTP/2 pseudo headers (:authority, :path) restate the URL.
    if (name.startsWith(":")) continue;
    const value = typeof item.value === "string" ? item.value : String(item.value ?? "");
    out[name] = out[name] !== undefined ? `${out[name]}${name === "set-cookie" ? "\n" : ", "}${value}` : value;
  }
  return out;
}

const ASSET = /\.(js|mjs|css|map|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|otf|eot|mp4|webm|mp3|wasm|html?)$/i;
const BROWSER_TYPES = new Set(["document", "stylesheet", "image", "font", "script", "media", "manifest", "texttrack", "ping", "websocket", "eventsource", "other-preflight"]);

/** True when an entry is a page asset or browser plumbing rather than an API call. */
function isNoise(entry: Record<string, unknown>, request: Record<string, unknown>, responseMedia: string): string | undefined {
  const method = String(request.method ?? "").toUpperCase();
  if (method === "OPTIONS" || method === "CONNECT") return "preflight";
  const resourceType = typeof entry._resourceType === "string" ? entry._resourceType.toLowerCase() : "";
  if (BROWSER_TYPES.has(resourceType)) return resourceType;
  let pathname = "";
  try {
    pathname = new URL(String(request.url)).pathname;
  } catch {
    return "bad-url";
  }
  if (ASSET.test(pathname)) return "asset";
  if (/^(text\/(html|css|javascript)|image\/|font\/|application\/javascript|video\/|audio\/)/.test(responseMedia)) return "asset";
  return undefined;
}

function decodeContent(content: Record<string, unknown>): string | undefined {
  if (typeof content.text !== "string") return undefined;
  if (content.encoding === "base64") {
    try {
      return Buffer.from(content.text, "base64").toString("utf8");
    } catch {
      return undefined;
    }
  }
  return content.text;
}

function textual(media: string): boolean {
  return isJsonMedia(media) || isFormMedia(media) || media.startsWith("text/") || media === "";
}

export interface HarReadResult {
  exchanges: Exchange[];
  /** Entries skipped, by reason: asset, preflight, document. */
  skipped: Record<string, number>;
  notes: string[];
}

/** Read a HAR 1.2 document into redacted exchanges. Throws HarError when the shape is not HAR. */
export function readHar(raw: unknown, sourceId: string, redact: RedactOptions = {}): HarReadResult {
  if (!isRecord(raw) || !isRecord(raw.log) || !Array.isArray(raw.log.entries)) {
    throw new HarError("not a HAR file: expected { log: { entries: [...] } }");
  }
  const exchanges: Exchange[] = [];
  const skipped: Record<string, number> = {};
  const notes: string[] = [];
  let untypedBodies = 0;
  raw.log.entries.forEach((entry, index) => {
    if (!isRecord(entry) || !isRecord(entry.request) || !isRecord(entry.response)) {
      skipped.malformed = (skipped.malformed ?? 0) + 1;
      return;
    }
    const request = entry.request;
    const response = entry.response;
    const content = isRecord(response.content) ? response.content : {};
    const responseMedia = baseMedia(content.mimeType) || baseMedia(headerMap(response.headers)["content-type"]);
    const noise = isNoise(entry, request, responseMedia);
    if (noise) {
      skipped[noise] = (skipped[noise] ?? 0) + 1;
      return;
    }
    const status = typeof response.status === "number" ? response.status : Number(response.status);
    // Status 0 is a request the browser never completed (blocked, cancelled).
    if (!Number.isFinite(status) || status <= 0) {
      skipped.incomplete = (skipped.incomplete ?? 0) + 1;
      return;
    }
    let requestBody: ExchangeBody | undefined;
    if (isRecord(request.postData)) {
      const media = baseMedia(request.postData.mimeType) || baseMedia(headerMap(request.headers)["content-type"]);
      const params = Array.isArray(request.postData.params) ? request.postData.params.filter(isRecord) : [];
      requestBody = {
        mediaType: media || "application/octet-stream",
        ...(typeof request.postData.text === "string" && textual(media) ? { text: request.postData.text } : {}),
        ...(params.length
          ? { fields: params.map((param) => ({ name: String(param.name ?? ""), ...(typeof param.fileName === "string" ? { file: true } : typeof param.value === "string" ? { value: param.value } : {}) })) }
          : {}),
      };
    }
    const text = decodeContent(content);
    let responseBody: ExchangeBody | undefined;
    if (responseMedia || text) {
      responseBody = { mediaType: responseMedia || "application/octet-stream", ...(text !== undefined && textual(responseMedia) ? { text } : {}) };
      if (text === undefined && (Number(content.size) > 0 || Number(response.bodySize) > 0)) untypedBodies += 1;
    }
    const exchange: Exchange = {
      source: sourceId,
      method: String(request.method ?? "GET").toUpperCase(),
      url: redactUrl(String(request.url), redact),
      requestHeaders: redactHeaders(headerMap(request.headers), redact),
      ...(requestBody ? { requestBody: redactBody(requestBody, redact) } : {}),
      status,
      responseHeaders: redactHeaders(headerMap(response.headers), redact),
      ...(responseBody ? { responseBody: redactBody(responseBody, redact) } : {}),
      where: `${sourceId.replace(/^[a-z]+:/, "")}#${index + 1}`,
    };
    exchanges.push(exchange);
  });
  const dropped = Object.entries(skipped).map(([reason, count]) => `${count} ${reason}`).join(", ");
  if (dropped) notes.push(`Skipped HAR entries that are not API calls: ${dropped}.`);
  if (untypedBodies) notes.push(`${untypedBodies} response(s) had a body that the HAR did not store, so their schema is unknown. Export the HAR "with content".`);
  return { exchanges, skipped, notes };
}

function toList(headers: Record<string, string>): HarNameValue[] {
  return Object.entries(headers).flatMap(([name, value]) => (name === "set-cookie" ? value.split("\n").map((line) => ({ name, value: line })) : [{ name, value }]));
}

/** One recorded exchange as a HAR entry. The exchange must already be redacted. */
export function harEntry(exchange: Exchange, started: Date, durationMs: number): HarEntry {
  const url = new URL(exchange.url);
  const requestBody = exchange.requestBody;
  const responseBody = exchange.responseBody;
  return {
    startedDateTime: started.toISOString(),
    time: Math.max(0, Math.round(durationMs)),
    request: {
      method: exchange.method,
      url: exchange.url,
      httpVersion: "HTTP/1.1",
      cookies: [],
      headers: toList(exchange.requestHeaders),
      queryString: [...url.searchParams.entries()].map(([name, value]) => ({ name, value })),
      ...(requestBody
        ? {
          postData: {
            mimeType: requestBody.mediaType,
            ...(requestBody.text !== undefined ? { text: requestBody.text } : {}),
            ...(requestBody.fields ? { params: requestBody.fields.map((field) => ({ name: field.name, ...(field.file ? { fileName: "file" } : { value: field.value ?? "" }) })) } : {}),
          },
        }
        : {}),
      headersSize: -1,
      bodySize: requestBody?.text !== undefined ? Buffer.byteLength(requestBody.text) : requestBody ? -1 : 0,
    },
    response: {
      status: exchange.status ?? 0,
      statusText: "",
      httpVersion: "HTTP/1.1",
      cookies: [],
      headers: toList(exchange.responseHeaders),
      content: {
        size: responseBody?.text !== undefined ? Buffer.byteLength(responseBody.text) : 0,
        mimeType: responseBody?.mediaType ?? "",
        ...(responseBody?.text !== undefined ? { text: responseBody.text } : {}),
        ...(responseBody && responseBody.text === undefined ? { comment: "body not stored: binary or over the size limit" } : {}),
      },
      redirectURL: exchange.responseHeaders.location ?? "",
      headersSize: -1,
      bodySize: responseBody?.text !== undefined ? Buffer.byteLength(responseBody.text) : -1,
    },
    cache: {},
    timings: { send: 0, wait: Math.max(0, Math.round(durationMs)), receive: 0 },
  };
}

export function harDocument(entries: HarEntry[], creatorVersion: string): HarDocument {
  return {
    log: {
      version: "1.2",
      creator: { name: "lockstep record", version: creatorVersion },
      entries,
      comment: "Recorded by lockstep record. Authorization, cookies, API keys and secret-named fields are redacted.",
    },
  };
}
