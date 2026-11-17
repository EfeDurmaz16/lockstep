// `lockstep record`: a local reverse proxy that forwards to the real API and
// writes every exchange to a HAR file while the customer's own tests run.
//
// The tests point at http://127.0.0.1:<port> instead of the API. Each exchange
// is redacted before it is kept in memory, and the HAR is rewritten (to a temp
// file, then renamed) shortly after every exchange, so a killed test run still
// leaves a usable recording and never a half-written one.
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server } from "node:http";
import { renameSync, writeFileSync } from "node:fs";
import { harDocument, harEntry, type HarDocument, type HarEntry } from "./har.js";
import { isSecretKey } from "../redact.js";
import { isFormMedia, isJsonMedia, redactBody, redactHeaders, redactUrl, REDACTED, type RedactOptions } from "./redact.js";
import type { Exchange, ExchangeBody } from "./types.js";

/** Bodies above this are forwarded but not stored. */
export const MAX_STORED_BODY = 512 * 1024;

const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "te", "trailer", "upgrade", "host", "content-length", "expect", "accept-encoding"]);
const RESPONSE_DROP = new Set(["connection", "keep-alive", "transfer-encoding", "content-encoding", "content-length", "trailer", "upgrade"]);

export interface RecorderOptions {
  /** The API to forward to, for example https://api.example.com or http://127.0.0.1:8788/api. */
  target: string;
  /** Local port; 0 picks a free one. */
  port?: number;
  /** HAR file to write. When absent nothing is written until close() returns the document. */
  out?: string;
  redact?: RedactOptions;
  version?: string;
  /** Called after each exchange is recorded (tests, progress output). */
  onExchange?: (exchange: Exchange) => void;
}

export interface Recorder {
  url: string;
  /** Exchanges recorded so far, redacted. */
  exchanges: Exchange[];
  /** Upstream failures that produced a 502 and no recording. */
  failures: number;
  /** Stop listening, write the HAR one last time and return it. */
  close(): Promise<HarDocument>;
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function flatHeaders(headers: IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    out[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
  }
  return out;
}

function media(contentType: string | undefined): string {
  return (contentType ?? "").split(";")[0]!.trim().toLowerCase();
}

function textual(type: string): boolean {
  return isJsonMedia(type) || isFormMedia(type) || type.startsWith("text/") || type === "application/xml" || type.endsWith("+xml");
}

/** Field names of a multipart body, with file parts marked. Values of text parts are kept for typing. */
function multipartFields(body: Buffer, contentType: string): ExchangeBody["fields"] {
  const boundary = /boundary="?([^";]+)"?/i.exec(contentType)?.[1];
  if (!boundary) return [];
  const text = body.toString("latin1");
  const fields: NonNullable<ExchangeBody["fields"]> = [];
  for (const part of text.split(`--${boundary}`)) {
    const headerEnd = part.indexOf("\r\n\r\n");
    if (headerEnd === -1) continue;
    const head = part.slice(0, headerEnd);
    const name = /name="([^"]*)"/i.exec(head)?.[1];
    if (!name) continue;
    if (/filename="/i.test(head)) fields.push({ name, file: true });
    else fields.push({ name, value: Buffer.from(part.slice(headerEnd + 4).replace(/\r\n$/, ""), "latin1").toString("utf8").slice(0, 1024) });
  }
  return fields;
}

function bodyOf(buffer: Buffer, contentType: string | undefined): ExchangeBody | undefined {
  if (buffer.length === 0) return undefined;
  const type = media(contentType) || "application/octet-stream";
  if (type === "multipart/form-data") return { mediaType: type, fields: multipartFields(buffer, contentType ?? "") };
  if (!textual(type) || buffer.length > MAX_STORED_BODY) return { mediaType: type };
  return { mediaType: type, text: buffer.toString("utf8") };
}

/** String values under secret-named keys of a JSON value (password, nested token). */
function secretStrings(value: unknown, out: string[], key?: string): void {
  if (typeof value === "string") {
    if (key !== undefined && isSecretKey(key)) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) secretStrings(item, out, key);
    return;
  }
  if (value && typeof value === "object") for (const [name, item] of Object.entries(value)) secretStrings(item, out, name);
}

/** Raw credential values in a request, so an echo of them anywhere else (a response body) is removed too. */
function credentialValues(headers: Record<string, string>, url: URL, body: Buffer): string[] {
  const out: string[] = [];
  const type = media(headers["content-type"]);
  if (body.length && body.length <= MAX_STORED_BODY) {
    if (isFormMedia(type)) for (const [name, value] of new URLSearchParams(body.toString("utf8"))) if (isSecretKey(name)) out.push(value);
    if (isJsonMedia(type)) {
      try {
        secretStrings(JSON.parse(body.toString("utf8")), out);
      } catch {
        /* not JSON after all */
      }
    }
  }
  const auth = headers.authorization ?? headers["proxy-authorization"];
  if (auth) out.push(auth, auth.replace(/^\s*\S+\s+/, ""));
  for (const name of ["x-api-key", "api-key", "apikey", "x-auth-token", "x-access-token"]) if (headers[name]) out.push(headers[name]!);
  if (headers.cookie) for (const pair of headers.cookie.split(";")) out.push(pair.split("=").slice(1).join("=").trim());
  for (const [name, value] of url.searchParams) if (/key|token|secret|sig|auth|password/i.test(name)) out.push(value);
  return out.filter((value) => value.length >= 6 && value !== REDACTED);
}

export async function startRecorder(options: RecorderOptions): Promise<Recorder> {
  const target = new URL(options.target);
  if (target.protocol !== "http:" && target.protocol !== "https:") throw new Error(`--target must be an http or https URL, got ${options.target}`);
  const prefix = target.pathname.replace(/\/$/, "");
  const exchanges: Exchange[] = [];
  const entries: HarEntry[] = [];
  const secrets = new Set<string>();
  let failures = 0;
  let flushTimer: NodeJS.Timeout | undefined;

  const serialize = (): string => {
    let text = `${JSON.stringify(harDocument(entries, options.version ?? "0"), null, 2)}\n`;
    // Last line of defense: a credential the request carried never reaches disk, wherever it was echoed.
    for (const secret of secrets) if (text.includes(secret)) text = text.split(secret).join(REDACTED);
    return text;
  };
  const flush = (): void => {
    flushTimer = undefined;
    if (!options.out) return;
    const temp = `${options.out}.tmp-${process.pid}`;
    writeFileSync(temp, serialize());
    renameSync(temp, options.out);
  };
  const scheduleFlush = (): void => {
    if (!flushTimer) flushTimer = setTimeout(flush, 100);
  };

  const server: Server = createServer(async (req, res) => {
    const started = new Date();
    const startedAt = performance.now();
    let upstreamUrl: URL;
    try {
      // Concatenate, never resolve: resolving "//other.host/x" against the target would send
      // the request, and its credentials, to another host.
      const path = req.url ?? "/";
      upstreamUrl = new URL(`${target.origin}${prefix}${path.startsWith("/") ? path : `/${path}`}`);
      if (upstreamUrl.origin !== target.origin) throw new Error("request left the target origin");
    } catch {
      res.statusCode = 400;
      res.end();
      return;
    }
    const requestHeaders = flatHeaders(req.headers);
    let requestBuffer: Buffer;
    try {
      requestBuffer = await readBody(req);
    } catch {
      res.statusCode = 400;
      res.end();
      return;
    }
    for (const value of credentialValues(requestHeaders, upstreamUrl, requestBuffer)) secrets.add(value);
    const forwardHeaders: Record<string, string> = {};
    for (const [name, value] of Object.entries(requestHeaders)) if (!HOP_BY_HOP.has(name)) forwardHeaders[name] = value;
    let response: Response;
    let responseBuffer: Buffer;
    try {
      response = await fetch(upstreamUrl, {
        method: req.method ?? "GET",
        headers: forwardHeaders,
        ...(requestBuffer.length && req.method !== "GET" && req.method !== "HEAD" ? { body: requestBuffer } : {}),
        redirect: "manual",
      });
      responseBuffer = Buffer.from(await response.arrayBuffer());
    } catch (error) {
      failures += 1;
      res.statusCode = 502;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: `lockstep record: could not reach ${target.origin}: ${error instanceof Error ? error.message : String(error)}` }));
      return;
    }
    const responseHeaders: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      if (name !== "set-cookie") responseHeaders[name] = value;
    });
    const cookies = response.headers.getSetCookie();
    for (const [name, value] of Object.entries(responseHeaders)) if (!RESPONSE_DROP.has(name)) res.setHeader(name, value);
    if (cookies.length) res.setHeader("set-cookie", cookies);
    res.statusCode = response.status;
    res.end(responseBuffer);

    const redact: RedactOptions = { ...options.redact, secrets: [...(options.redact?.secrets ?? []), ...secrets] };
    const requestBody = bodyOf(requestBuffer, requestHeaders["content-type"]);
    const responseBody = bodyOf(responseBuffer, responseHeaders["content-type"]);
    const exchange: Exchange = {
      source: "har:record",
      method: (req.method ?? "GET").toUpperCase(),
      url: redactUrl(upstreamUrl.href, redact),
      requestHeaders: redactHeaders(requestHeaders, redact),
      ...(requestBody ? { requestBody: redactBody(requestBody, redact) } : {}),
      status: response.status,
      responseHeaders: redactHeaders({ ...responseHeaders, ...(cookies.length ? { "set-cookie": cookies.join("\n") } : {}) }, redact),
      ...(responseBody ? { responseBody: redactBody(responseBody, redact) } : {}),
      where: `record#${exchanges.length + 1}`,
    };
    exchanges.push(exchange);
    entries.push(harEntry(exchange, started, performance.now() - startedAt));
    options.onExchange?.(exchange);
    scheduleFlush();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("lockstep record: failed to bind");
  if (options.out) flush();

  return {
    url: `http://127.0.0.1:${address.port}`,
    exchanges,
    get failures() {
      return failures;
    },
    close: async () => {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      // Keep-alive sockets from the test client would hold close() open forever.
      server.closeIdleConnections();
      await closed;
      if (flushTimer) clearTimeout(flushTimer);
      flush();
      return JSON.parse(serialize()) as HarDocument;
    },
  };
}
