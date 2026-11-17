// `lockstep record`: a local reverse proxy that forwards to the real API and
// writes every exchange to a HAR file while the customer's own tests run.
//
// The tests point at http://127.0.0.1:<port> instead of the API. Each exchange
// is redacted once, when it is recorded, and appended as one line to a journal
// next to the HAR (<out>.journal.ndjson) with an async write, so a long test
// suite never waits on the disk and a killed run still leaves its exchanges.
// The HAR itself is written once, on close: every entry is checked again
// against the secrets learned after it was recorded, then the journal is
// removed. Writing the whole file per exchange made the recorder quadratic.
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server } from "node:http";
import { closeSync, createWriteStream, existsSync, openSync, renameSync, rmSync, writeSync, type WriteStream } from "node:fs";
import { harDocument, harEntry, type HarDocument, type HarEntry } from "./har.js";
import { AUTH_HEADERS, exchangeHits, isFormMedia, isJsonMedia, parseJsonText, redactExchange, REDACTED, type RedactOptions } from "./redact.js";
import { isCredentialName, isSessionCookie, looksLikePathSecret, namedValues, SecretMatcher } from "./secrets.js";
import type { Exchange, ExchangeBody } from "./types.js";

/** Bodies above this are forwarded but not stored, unless --max-body says otherwise. */
export const MAX_STORED_BODY = 64 * 1024;

const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "te", "trailer", "upgrade", "host", "content-length", "expect", "accept-encoding"]);
const RESPONSE_DROP = new Set(["connection", "keep-alive", "transfer-encoding", "content-encoding", "content-length", "trailer", "upgrade"]);

export interface RecorderOptions {
  /** The API to forward to, for example https://api.example.com or http://127.0.0.1:8788/api. */
  target: string;
  /** Local port; 0 picks a free one. */
  port?: number;
  /** HAR file to write. When absent nothing is written and close() returns the document. */
  out?: string;
  /** Largest request or response body kept in the HAR, in bytes. Larger bodies are forwarded, not stored. */
  maxBody?: number;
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
  /** Responses whose body names the target origin: a client that follows those links bypasses the recorder. */
  directLinks: number;
  /** Bodies forwarded but not stored because they were over maxBody. */
  oversized: number;
  /** The journal file the HAR is built from, while recording. */
  journal?: string;
  /** Stop listening, write the HAR once and return it. Safe to call twice. */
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
function multipartFields(body: Buffer, contentType: string): NonNullable<ExchangeBody["fields"]> {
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

function bodyOf(buffer: Buffer, contentType: string | undefined, maxBody: number): { body?: ExchangeBody; oversized: boolean } {
  if (buffer.length === 0) return { oversized: false };
  const type = media(contentType) || "application/octet-stream";
  if (type === "multipart/form-data") return { body: { mediaType: type, fields: multipartFields(buffer, contentType ?? "") }, oversized: false };
  if (buffer.length > maxBody) return { body: { mediaType: type }, oversized: true };
  // An unlabeled body is kept when it decodes as text: test clients often omit the type.
  if (!textual(type) && !(type === "application/octet-stream" && !contentType && isUtf8Text(buffer))) return { body: { mediaType: type }, oversized: false };
  return { body: { mediaType: type, text: buffer.toString("utf8") }, oversized: false };
}

function isUtf8Text(buffer: Buffer): boolean {
  const text = buffer.toString("utf8");
  return !text.includes("�") && !/[\u0000-\u0008\u000E-\u001F]/.test(text);
}

/** String values under credential names of a JSON value, whole subtrees under a credential key included. */
function credentialStrings(value: unknown, out: string[], keys: readonly string[], inside = false, key?: string, parent?: string): void {
  const secret = inside || (key !== undefined && (isCredentialName(key, keys) || (parent !== undefined && /card/i.test(parent) && /^(number|cvc|cvv2?)$/i.test(key))));
  if (typeof value === "string") {
    if (secret) out.push(value);
    return;
  }
  if (typeof value === "number") {
    if (secret) out.push(String(value));
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) credentialStrings(item, out, keys, secret, undefined, key ?? parent);
    return;
  }
  if (value && typeof value === "object") for (const [name, item] of Object.entries(value)) credentialStrings(item, out, keys, secret, name, key);
}

/** Credential values a body carries, read by content: JSON whatever its label, form pairs, XML elements, multipart fields. */
function bodySecrets(buffer: Buffer, contentType: string | undefined, keys: readonly string[], maxBody: number): string[] {
  if (!buffer.length || buffer.length > maxBody) return [];
  const out: string[] = [];
  const isSecret = (name: string): boolean => isCredentialName(name, keys);
  const type = media(contentType);
  if (type === "multipart/form-data") {
    for (const field of multipartFields(buffer, contentType ?? "")) if (field.value !== undefined && isSecret(field.name)) out.push(field.value);
    return out;
  }
  const text = buffer.toString("utf8");
  const json = parseJsonText(text);
  if (json.ok) {
    credentialStrings(json.value, out, keys);
    return out;
  }
  if (isFormMedia(type)) for (const [name, value] of new URLSearchParams(text)) if (isSecret(name)) out.push(value);
  out.push(...namedValues(text, isSecret));
  return out;
}

/** Raw credential values in a request, learned so an echo of them anywhere else is removed too. */
function requestSecrets(headers: Record<string, string>, url: URL, body: Buffer, keys: readonly string[], maxBody: number): string[] {
  const out = bodySecrets(body, headers["content-type"], keys, maxBody);
  for (const name of ["authorization", "proxy-authorization"]) {
    const value = headers[name];
    if (!value) continue;
    const credential = value.replace(/^\s*[A-Za-z][A-Za-z0-9_-]*\s+/, "");
    out.push(credential);
    if (/^\s*basic\s/i.test(value)) {
      // The decoded user:password and the password alone can be echoed back as text.
      const decoded = Buffer.from(credential, "base64").toString("utf8");
      const colon = decoded.indexOf(":");
      if (colon > 0) out.push(decoded, decoded.slice(colon + 1));
    }
  }
  for (const [name, value] of Object.entries(headers)) {
    if (name === "authorization" || name === "proxy-authorization" || name === "cookie") continue;
    if (AUTH_HEADERS.has(name) || isCredentialName(name, keys)) out.push(value);
  }
  if (headers.cookie) {
    for (const pair of headers.cookie.split(";")) {
      const [name = "", ...rest] = pair.split("=");
      const value = rest.join("=").trim();
      if (value && isSessionCookie(name.trim(), value)) out.push(value);
    }
  }
  for (const [name, value] of url.searchParams) if (isCredentialName(name, keys)) out.push(value);
  for (const segment of url.pathname.split("/")) {
    let decoded = segment;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      /* keep raw */
    }
    if (looksLikePathSecret(decoded)) out.push(decoded);
  }
  return out;
}

/** Credentials a response hands out: a session cookie, a token field in a login response. */
function responseSecrets(cookies: string[], body: Buffer, keys: readonly string[], maxBody: number): string[] {
  const out: string[] = [];
  for (const cookie of cookies) {
    const [pair = ""] = cookie.split(";");
    const [name = "", ...rest] = pair.split("=");
    const value = rest.join("=").trim();
    if (value && isSessionCookie(name.trim(), value)) out.push(value);
  }
  if (body.length && body.length <= maxBody) {
    const json = parseJsonText(body.toString("utf8"));
    if (json.ok) credentialStrings(json.value, out, keys);
  }
  return out;
}

/** The HAR text, written once, entry by entry, to a temp file that is then renamed into place. */
function writeHar(file: string, entries: HarEntry[], version: string): void {
  const { log } = harDocument([], version);
  const temp = `${file}.tmp-${process.pid}`;
  const fd = openSync(temp, "w");
  try {
    writeSync(fd, `{\n  "log": {\n    "version": ${JSON.stringify(log.version)},\n    "creator": ${JSON.stringify(log.creator)},\n    "comment": ${JSON.stringify(log.comment)},\n    "entries": [\n`);
    entries.forEach((entry, index) => writeSync(fd, `      ${JSON.stringify(entry)}${index < entries.length - 1 ? "," : ""}\n`));
    writeSync(fd, "    ]\n  }\n}\n");
  } finally {
    closeSync(fd);
  }
  renameSync(temp, file);
}

/** A HAR document from a journal a killed recording left behind: one HAR entry per line. */
export function harFromJournal(text: string, version = "0"): HarDocument {
  const entries: HarEntry[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line) as HarEntry);
    } catch {
      // The last line of a killed run can be cut short.
    }
  }
  return harDocument(entries, version);
}

export async function startRecorder(options: RecorderOptions): Promise<Recorder> {
  const target = new URL(options.target);
  if (target.protocol !== "http:" && target.protocol !== "https:") throw new Error(`--target must be an http or https URL, got ${options.target}`);
  const prefix = target.pathname.replace(/\/$/, "");
  const maxBody = options.maxBody ?? MAX_STORED_BODY;
  const keys = options.redact?.keys ?? [];
  const matcher = new SecretMatcher(options.redact?.secrets ?? []);
  const redact: RedactOptions = { ...options.redact, matcher };
  const exchanges: Exchange[] = [];
  const entries: HarEntry[] = [];
  /** When each exchange started and how long it took, to rebuild its entry after a second redaction pass. */
  const timings: Array<{ started: Date; ms: number }> = [];
  /** The matcher generation each exchange was redacted at: later secrets need a second look on close. */
  const generations: number[] = [];
  let failures = 0;
  let directLinks = 0;
  let oversized = 0;
  let proxyOrigin = "";
  const journalPath = options.out ? `${options.out}.journal.ndjson` : undefined;
  const journal: WriteStream | undefined = journalPath ? createWriteStream(journalPath, { flags: "w" }) : undefined;
  journal?.on("error", () => {
    /* the HAR on close is the record of truth; a full disk shows up there */
  });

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
    for (const value of requestSecrets(requestHeaders, upstreamUrl, requestBuffer, keys, maxBody)) matcher.add(value);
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
    // A redirect back into the API goes through the recorder too; the HAR keeps the API's own Location.
    if (responseHeaders.location && proxyOrigin) {
      try {
        const location = new URL(responseHeaders.location, upstreamUrl);
        if (location.origin === target.origin) {
          const path = prefix && (location.pathname === prefix || location.pathname.startsWith(`${prefix}/`)) ? location.pathname.slice(prefix.length) || "/" : location.pathname;
          res.setHeader("location", `${proxyOrigin}${path}${location.search}${location.hash}`);
        }
      } catch {
        /* not a URL: forwarded as is */
      }
    }
    if (cookies.length) res.setHeader("set-cookie", cookies);
    res.statusCode = response.status;
    res.end(responseBuffer);

    for (const value of responseSecrets(cookies, responseBuffer, keys, maxBody)) matcher.add(value);
    const request = bodyOf(requestBuffer, requestHeaders["content-type"], maxBody);
    const reply = bodyOf(responseBuffer, responseHeaders["content-type"], maxBody);
    if (request.oversized) oversized += 1;
    if (reply.oversized) oversized += 1;
    if (reply.body?.text?.includes(target.origin)) directLinks += 1;
    const exchange = redactExchange({
      source: "har:record",
      method: (req.method ?? "GET").toUpperCase(),
      url: upstreamUrl.href,
      requestHeaders,
      ...(request.body ? { requestBody: request.body } : {}),
      status: response.status,
      responseHeaders: { ...responseHeaders, ...(cookies.length ? { "set-cookie": cookies.join("\n") } : {}) },
      ...(reply.body ? { responseBody: reply.body } : {}),
      where: `record#${exchanges.length + 1}`,
    }, redact);
    const ms = performance.now() - startedAt;
    const entry = harEntry(exchange, started, ms);
    exchanges.push(exchange);
    entries.push(entry);
    timings.push({ started, ms });
    generations.push(matcher.generation);
    journal?.write(`${JSON.stringify(entry)}\n`);
    options.onExchange?.(exchange);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("lockstep record: failed to bind");
  proxyOrigin = `http://127.0.0.1:${address.port}`;

  let closed: Promise<HarDocument> | undefined;
  const finish = async (): Promise<HarDocument> => {
    const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
    // Keep-alive sockets from the test client would hold close() open forever.
    server.closeIdleConnections();
    await stopped;
    // Secrets learned after an exchange was recorded (a token echoed before it was ever sent) get a second pass.
    exchanges.forEach((exchange, index) => {
      if (generations[index]! >= matcher.generation || !exchangeHits(exchange, matcher)) return;
      exchanges[index] = redactExchange(exchange, redact);
      entries[index] = harEntry(exchanges[index]!, timings[index]!.started, timings[index]!.ms);
    });
    if (journal) await new Promise<void>((resolve) => journal.end(() => resolve()));
    const document = harDocument(entries, options.version ?? "0");
    if (options.out) {
      writeHar(options.out, entries, options.version ?? "0");
      if (journalPath && existsSync(journalPath)) rmSync(journalPath, { force: true });
    }
    return document;
  };

  return {
    url: proxyOrigin,
    exchanges,
    get failures() {
      return failures;
    },
    get directLinks() {
      return directLinks;
    },
    get oversized() {
      return oversized;
    },
    ...(journalPath ? { journal: journalPath } : {}),
    close: () => (closed ??= finish()),
  };
}

export { REDACTED };
