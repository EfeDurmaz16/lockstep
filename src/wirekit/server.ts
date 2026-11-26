/**
 * The only scripted HTTP server in Lockstep. A real node:http socket that answers
 * from a Script and records every attempt as an Exchange, faults included. HTTP is
 * the conformance oracle, so nothing here is a mock: an SDK under test opens a TCP
 * connection to this server like it would to the real API.
 *
 * Windows tie exchanges to calls: a WorkerClient opens a window named after the
 * callId, sends the call, and closes the window to collect what the call caused.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { performance } from "node:perf_hooks";
import type { Exchange, WireRequest, WireResponse } from "./exchange.js";
import { validateScript, type BodySpec, type Respond, type Script, type Step } from "./script.js";

export interface RecordingServer {
  /** "http://127.0.0.1:<port>" */
  readonly url: string;
  readonly port: number;
  /** Replace the script and reset step counters. Does not clear recorded exchanges. Throws on an invalid script. */
  load(script: Script): void;
  /** Requests that arrive from now on carry window = callId. Throws if a window is open. */
  openWindow(callId: string): void;
  /**
   * Waits until in-flight requests of the window have ended, then returns its exchanges in seq order.
   * With maxWaitMs, stops waiting after that long; a request still running then has no response yet.
   */
  closeWindow(options?: { maxWaitMs?: number }): Promise<Exchange[]>;
  /** Everything since start or reset. */
  exchanges(): Exchange[];
  /** Exchanges answered by the fallback. */
  unmatched(): Exchange[];
  /** Clear exchanges, script and counters. */
  reset(): void;
  /** Destroys open sockets. */
  close(): Promise<void>;
}

const DEFAULT_MAX_BODY = 8 * 1024 * 1024;
const DEFAULT_FALLBACK: Respond = { status: 501, headers: { "x-wirekit-unmatched": "1" } };

interface CompiledStep {
  step: Step;
  pathPattern?: RegExp;
  query: Array<[string, RegExp]>;
  header: Array<[string, RegExp]>;
}

interface Live {
  exchange: Exchange;
  /** Which openWindow call was active: two windows may share a callId, never a generation. */
  windowGeneration?: number;
  ended: boolean;
  fallback: boolean;
  done: Promise<void>;
  finish: () => void;
}

function compileStep(step: Step): CompiledStep {
  return {
    step,
    pathPattern: step.match.pathPattern === undefined ? undefined : new RegExp(step.match.pathPattern),
    query: Object.entries(step.match.query ?? {}).map(([key, source]) => [key, new RegExp(source)]),
    header: Object.entries(step.match.header ?? {}).map(([key, source]) => [key, new RegExp(source)]),
  };
}

function lowerPairs(raw: string[]): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (let i = 0; i + 1 < raw.length; i += 2) out.push([raw[i]!.toLowerCase(), raw[i + 1]!]);
  return out;
}

function matches(compiled: CompiledStep, method: string, path: string, query: URLSearchParams, headerPairs: Array<[string, string]>, body: Buffer): boolean {
  const match = compiled.step.match;
  if (match.method !== undefined && match.method !== method) return false;
  if (match.path !== undefined && match.path !== path) return false;
  if (compiled.pathPattern && !compiled.pathPattern.test(path)) return false;
  for (const [key, pattern] of compiled.query) {
    const values = query.getAll(key);
    if (!values.length || !values.some((value) => pattern.test(value))) return false;
  }
  for (const [name, pattern] of compiled.header) {
    const values = headerPairs.filter(([key]) => key === name).map(([, value]) => value);
    if (!values.length || !values.some((value) => pattern.test(value))) return false;
  }
  if (match.bodyContains !== undefined && !body.toString("utf8").includes(match.bodyContains)) return false;
  return true;
}

function renderBody(body: BodySpec | undefined): { bytes: Buffer; contentType?: string } {
  if (!body || "empty" in body) return { bytes: Buffer.alloc(0) };
  if ("json" in body) return { bytes: Buffer.from(JSON.stringify(body.json) ?? "null"), contentType: "application/json" };
  if ("text" in body) return { bytes: Buffer.from(body.text), contentType: "text/plain; charset=utf-8" };
  if ("base64" in body) return { bytes: Buffer.from(body.base64, "base64"), contentType: "application/octet-stream" };
  return { bytes: Buffer.alloc(0) };
}

function sseFrame(event: { event?: string; data: string; id?: string }): string {
  const lines: string[] = [];
  if (event.id !== undefined) lines.push(`id: ${event.id}`);
  if (event.event !== undefined) lines.push(`event: ${event.event}`);
  for (const line of event.data.split("\n")) lines.push(`data: ${line}`);
  return `${lines.join("\n")}\n\n`;
}

function hasHeader(headers: Record<string, string | string[]>, name: string): boolean {
  return Object.keys(headers).some((key) => key.toLowerCase() === name);
}

/**
 * Answers a request that no script step matched, before the fallback. A stateful double (a
 * GitHub REST fake that keeps repos in memory) or a forwarding proxy is written as a responder,
 * so it runs on this one server and every attempt is recorded the same way. Return undefined to
 * fall through to the fallback. A responder that throws, or returns an invalid Respond, answers
 * 500 with header x-wirekit-responder-error and the reason as text.
 */
export type Responder = (request: WireRequest) => Respond | undefined | Promise<Respond | undefined>;

export interface RecordingServerOptions {
  host?: string;
  port?: number;
  maxBodyBytes?: number;
  responder?: Responder;
}

/** stepIndex of an exchange the responder answered. */
export const RESPONDER_STEP = -2;

async function respondFrom(responder: Responder, request: WireRequest): Promise<Respond | undefined> {
  let answer: Respond | undefined;
  try {
    answer = await responder(structuredClone(request));
  } catch (error) {
    return responderError(`responder threw: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (answer === undefined) return undefined;
  const checked = validateScript({ steps: [{ match: {}, respond: [answer] }] });
  return checked.ok ? (checked.script.steps[0]!.respond[0] as Respond) : responderError(`responder returned an invalid Respond: ${checked.errors.join("; ")}`);
}

function responderError(message: string): Respond {
  return { status: 500, headers: { "x-wirekit-responder-error": "1" }, body: { text: message } };
}

/** The keep-alive timeout the recording server announces (see where it is set). */
export const KEEP_ALIVE_MS = 2000;

export function startRecordingServer(options: RecordingServerOptions = {}): Promise<RecordingServer> {
  const host = options.host ?? "127.0.0.1";
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY;
  const t0 = performance.now();
  const sockets = new Set<Socket>();
  const timers = new Set<NodeJS.Timeout>();
  let closing = false;

  let lives: Live[] = [];
  let nextSeq = 0;
  let script: Script | undefined;
  let compiled: CompiledStep[] = [];
  let served: number[] = [];
  let currentWindow: string | undefined;
  let windowGeneration = 0;
  // Attempt counters: per step, for the open window or for requests outside any window.
  let windowAttempts = new Map<number, number>();
  let looseAttempts = new Map<number, number>();

  const now = (): number => performance.now() - t0;

  const waking = new Set<() => void>();
  /** A timer that also ends when the server closes, so a caller never waits on a cleared timer. */
  const wait = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        timers.delete(timer);
        waking.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      timers.add(timer);
      waking.add(done);
    });

  const readBody = (req: IncomingMessage): Promise<{ kept: Buffer; total: number } | undefined> =>
    new Promise((resolve) => {
      const chunks: Buffer[] = [];
      let kept = 0;
      let total = 0;
      req.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (kept < maxBodyBytes) {
          const room = maxBodyBytes - kept;
          const part = chunk.length > room ? chunk.subarray(0, room) : chunk;
          chunks.push(part);
          kept += part.length;
        }
      });
      req.on("end", () => resolve({ kept: Buffer.concat(chunks), total }));
      req.on("error", () => resolve(undefined));
      req.on("close", () => {
        if (!req.complete) resolve(undefined);
      });
    });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const startedMs = now();
    const rawUrl = req.url ?? "/";
    const cut = rawUrl.indexOf("?");
    const path = cut < 0 ? rawUrl : rawUrl.slice(0, cut);
    const rawQuery = cut < 0 ? "" : rawUrl.slice(cut + 1);
    const method = (req.method ?? "GET").toUpperCase();
    const headerPairs = lowerPairs(req.rawHeaders);
    const exchange: Exchange = {
      seq: nextSeq++,
      ...(currentWindow !== undefined ? { window: currentWindow } : {}),
      attempt: 0,
      stepIndex: -1,
      request: { method, path, query: rawQuery, headers: headerPairs, bodyBase64: "", bodyBytes: 0, httpVersion: req.httpVersion },
      clientAborted: false,
      startedMs,
      durationMs: 0,
    };
    let finish = (): void => {};
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const live: Live = { exchange, ended: false, fallback: false, done, finish, ...(currentWindow !== undefined ? { windowGeneration } : {}) };
    lives.push(live);

    let intentional = false;
    let closed = false;
    let response: WireResponse | undefined;
    const written: Buffer[] = [];
    const gone = (): boolean => closed || res.destroyed;
    res.on("close", () => {
      closed = true;
      if (!res.writableFinished && !intentional) exchange.clientAborted = true;
      if (response) {
        const body = Buffer.concat(written);
        response.bodyBase64 = body.toString("base64");
        response.bodyBytes = body.length;
        exchange.response = response;
      }
      exchange.durationMs = now() - startedMs;
      live.ended = true;
      live.finish();
    });
    /** Resolves true after ms, or false as soon as the request is gone or the server closes. */
    const pause = (ms: number): Promise<boolean> =>
      new Promise((resolve) => {
        if (gone() || closing) {
          resolve(false);
          return;
        }
        if (ms <= 0) {
          resolve(true);
          return;
        }
        const onClose = (): void => {
          clearTimeout(timer);
          timers.delete(timer);
          resolve(false);
        };
        const timer = setTimeout(() => {
          timers.delete(timer);
          res.off("close", onClose);
          resolve(!gone() && !closing);
        }, ms);
        timers.add(timer);
        res.once("close", onClose);
      });
    const destroy = (reset: boolean): void => {
      intentional = true;
      const socket = req.socket as Socket & { resetAndDestroy?: () => Socket };
      if (reset && typeof socket.resetAndDestroy === "function") socket.resetAndDestroy();
      else socket.destroy();
    };

    const body = await readBody(req);
    if (!body) return;
    exchange.request.bodyBase64 = body.kept.toString("base64");
    exchange.request.bodyBytes = body.total;

    const head = (respond: Respond, bytes: Buffer, contentType: string | undefined, sse: boolean): boolean => {
      const out: Record<string, string | string[]> = { ...(respond.headers ?? {}) };
      const noBody = method === "HEAD" || respond.status === 204 || respond.status === 304 || respond.status < 200;
      if (sse) {
        if (!hasHeader(out, "content-type")) out["content-type"] = "text/event-stream";
        if (!hasHeader(out, "cache-control")) out["cache-control"] = "no-cache";
      } else {
        if (contentType && !hasHeader(out, "content-type") && !noBody) out["content-type"] = contentType;
        if (!hasHeader(out, "content-length") && respond.status !== 204 && respond.status !== 304 && respond.status >= 200) out["content-length"] = String(bytes.length);
      }
      const pairs: Array<[string, string]> = [];
      for (const [name, value] of Object.entries(out)) {
        for (const item of Array.isArray(value) ? value : [value]) pairs.push([name.toLowerCase(), item]);
      }
      try {
        res.writeHead(respond.status, out);
      } catch {
        destroy(false);
        return false;
      }
      response = { status: respond.status, headers: pairs, bodyBase64: "", bodyBytes: 0 };
      return !noBody;
    };
    const write = (chunk: Buffer | string): Promise<boolean> =>
      new Promise((resolve) => {
        if (gone()) {
          resolve(false);
          return;
        }
        const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        written.push(bytes);
        try {
          res.write(bytes, (error) => resolve(!error));
        } catch {
          resolve(false);
        }
      });

    if (body.total > maxBodyBytes) {
      const message = Buffer.from(`request body is ${body.total} bytes, over the ${maxBodyBytes} byte limit`);
      const withBody = head({ status: 413, headers: { "x-wirekit-too-large": "1" } }, message, "text/plain; charset=utf-8", false);
      if (withBody) written.push(message);
      res.end(withBody ? message : undefined);
      return;
    }

    const query = new URLSearchParams(rawQuery);
    let picked: { index: number; compiled: CompiledStep } | undefined;
    for (const [index, candidate] of compiled.entries()) {
      const times = candidate.step.times;
      if (times !== undefined && (served[index] ?? 0) >= times) continue;
      if (matches(candidate, method, path, query, headerPairs, body.kept)) {
        picked = { index, compiled: candidate };
        break;
      }
    }

    let respond: Respond;
    let delay = 0;
    let fault: Step["fault"];
    const answered = !picked && options.responder ? await respondFrom(options.responder, exchange.request) : undefined;
    if (answered) {
      exchange.stepIndex = RESPONDER_STEP;
      respond = answered;
      delay = respond.delayMs ?? 0;
    } else if (!picked) {
      live.fallback = true;
      respond = script?.fallback ?? DEFAULT_FALLBACK;
      delay = respond.delayMs ?? 0;
    } else {
      const step = picked.compiled.step;
      const n = served[picked.index] ?? 0;
      served[picked.index] = n + 1;
      const counters = exchange.window !== undefined ? windowAttempts : looseAttempts;
      const attempt = counters.get(picked.index) ?? 0;
      counters.set(picked.index, attempt + 1);
      exchange.attempt = attempt;
      exchange.stepIndex = picked.index;
      if (step.id !== undefined) exchange.stepId = step.id;
      respond = step.respond[Math.min(n, step.respond.length - 1)]!;
      delay = (step.delayMs ?? 0) + (respond.delayMs ?? 0);
      if (step.fault && (step.faultOn ?? [0]).includes(attempt)) fault = step.fault;
    }

    if (!(await pause(delay))) return;
    if (fault) exchange.fault = fault.kind;

    if (fault?.kind === "reset") {
      destroy(true);
      return;
    }
    if (fault?.kind === "hang") {
      await pause(fault.ms);
      if (!gone()) destroy(false);
      return;
    }

    const spec = respond.body;
    if (spec && "sse" in spec) {
      const withBody = head(respond, Buffer.alloc(0), undefined, true);
      if (withBody) {
        for (const event of spec.sse) {
          if (!(await pause(event.delayMs ?? 0))) return;
          if (!(await write(sseFrame(event)))) return;
        }
      }
      if (!gone()) res.end();
      return;
    }

    const { bytes, contentType } = renderBody(spec);
    const withBody = head(respond, bytes, contentType, false);
    if (gone()) return;
    if (fault?.kind === "truncate") {
      const part = withBody ? bytes.subarray(0, Math.min(fault.afterBytes, bytes.length)) : Buffer.alloc(0);
      if (part.length) await write(part);
      else res.flushHeaders();
      // end() lets the kernel deliver what was written before the FIN; destroy follows as a backstop.
      intentional = true;
      const socket = req.socket;
      socket.end();
      const backstop = setTimeout(() => {
        timers.delete(backstop);
        socket.destroy();
      }, 1000);
      timers.add(backstop);
      return;
    }
    if (fault?.kind === "slow-body" && withBody) {
      for (let offset = 0; offset < bytes.length; offset += fault.chunkBytes) {
        if (offset > 0 && !(await pause(fault.intervalMs))) return;
        if (!(await write(bytes.subarray(offset, offset + fault.chunkBytes)))) return;
      }
      if (!gone()) res.end();
      return;
    }
    if (withBody && bytes.length) written.push(bytes);
    res.end(withBody && bytes.length ? bytes : undefined);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      try {
        req.socket.destroy();
      } catch {
        /* already gone */
      }
    });
  });
  // Node 26.7's fetch (undici 8.9) holds a request to an origin with an idle kept-alive socket until
  // two seconds before the keep-alive timeout the server announced: with Node's default of 5 s a
  // retry sent 1 s after a 429 reached this server 3 s after the first request, and every subject
  // that runs on Node paid it. At 2 s there is nothing to hold for. A client on Node 22 is not affected.
  server.keepAliveTimeout = KEEP_ALIVE_MS;
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  // A client that uses this server as an https proxy sends "CONNECT host:port". Node closes such a
  // request unheard when nothing listens for it, so it left no exchange. It is recorded like any other
  // request (method CONNECT, the authority as the path) and refused with 502: the server writes down
  // where the client wanted to go and opens no tunnel.
  server.on("connect", (req: IncomingMessage, socket: Socket) => {
    const startedMs = now();
    const exchange: Exchange = {
      seq: nextSeq++,
      ...(currentWindow !== undefined ? { window: currentWindow } : {}),
      attempt: 0,
      stepIndex: -1,
      request: { method: "CONNECT", path: req.url ?? "", query: "", headers: lowerPairs(req.rawHeaders), bodyBase64: "", bodyBytes: 0, httpVersion: req.httpVersion },
      response: { status: 502, headers: [["connection", "close"], ["content-length", "0"]], bodyBase64: "", bodyBytes: 0 },
      clientAborted: false,
      startedMs,
      durationMs: 0,
    };
    lives.push({ exchange, ended: true, fallback: true, done: Promise.resolve(), finish: () => {}, ...(currentWindow !== undefined ? { windowGeneration } : {}) });
    socket.on("error", () => undefined);
    socket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, host, () => {
      server.off("error", reject);
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      const url = `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
      const snapshot = (live: Live): Exchange => structuredClone(live.exchange);
      resolve({
        url,
        port,
        load(next: Script): void {
          const checked = validateScript(next);
          if (!checked.ok) throw new Error(`invalid wirekit script: ${checked.errors.join("; ")}`);
          script = structuredClone(checked.script);
          compiled = script.steps.map(compileStep);
          served = script.steps.map(() => 0);
          windowAttempts = new Map();
          looseAttempts = new Map();
        },
        openWindow(callId: string): void {
          if (currentWindow !== undefined) throw new Error(`window ${currentWindow} is still open`);
          currentWindow = callId;
          windowGeneration += 1;
          windowAttempts = new Map();
        },
        async closeWindow(closeOptions = {}): Promise<Exchange[]> {
          if (currentWindow === undefined) throw new Error("no window is open");
          currentWindow = undefined;
          const inWindow = lives.filter((live) => live.windowGeneration === windowGeneration);
          const pending = inWindow.filter((live) => !live.ended).map((live) => live.done);
          if (pending.length) {
            if (closeOptions.maxWaitMs === undefined) await Promise.all(pending);
            else await Promise.race([Promise.all(pending), wait(closeOptions.maxWaitMs)]);
          }
          return inWindow.map(snapshot).sort((a, b) => a.seq - b.seq);
        },
        exchanges: () => lives.map(snapshot),
        unmatched: () => lives.filter((live) => live.fallback).map(snapshot),
        reset(): void {
          lives = [];
          nextSeq = 0;
          script = undefined;
          compiled = [];
          served = [];
          windowAttempts = new Map();
          looseAttempts = new Map();
        },
        close(): Promise<void> {
          closing = true;
          for (const timer of timers) {
            clearTimeout(timer);
            clearInterval(timer);
          }
          timers.clear();
          for (const wake of [...waking]) wake();
          return new Promise((done) => {
            server.close(() => done());
            for (const socket of sockets) socket.destroy();
            server.closeAllConnections();
          });
        },
      });
    });
  });
}
