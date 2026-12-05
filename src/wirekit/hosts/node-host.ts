/**
 * The protocol loop shared by the hosts that run on Node (ts, cli, mcp). Private to
 * wirekit/hosts: it keeps stdout for protocol lines only, applies `load.env` against
 * the environment the host started with, and turns thrown values into TypedError.
 */
import { createInterface } from "node:readline";
import {
  STDERR_MARK,
  decodeRequest,
  encodeMessage,
  type CallMode,
  type HostLanguage,
  type HostReply,
  type HostRequest,
  type Outcome,
  type ProtocolErrorCode,
  type TypedError,
} from "../protocol.js";

export type LoadRequest = Extract<HostRequest, { type: "load" }>;
export type CallRequest = Extract<HostRequest, { type: "call" }>;
export type CallReply = { outcome: Outcome } | { protocolError: { code: ProtocolErrorCode; message: string } };

export interface HostHandlers {
  language: HostLanguage;
  host: string;
  runtime?: string;
  modes: CallMode[];
  load(request: LoadRequest): Promise<{ operations: number; missing: string[] }>;
  call(request: CallRequest): Promise<CallReply>;
  close?(): Promise<void>;
}

/** No iterate or stream call collects more than this many items, whatever limit says. */
export const MAX_ITEMS = 10_000;

const startEnv: Record<string, string | undefined> = { ...process.env };

/** Restore the start environment, then set or unset what `load.env` names. */
export function applyEnv(env: Record<string, string | null> | undefined): void {
  for (const name of Object.keys(process.env)) if (!(name in startEnv)) delete process.env[name];
  for (const [name, value] of Object.entries(startEnv)) if (value !== undefined) process.env[name] = value;
  for (const [name, value] of Object.entries(env ?? {})) {
    if (value === null) delete process.env[name];
    else process.env[name] = value;
  }
}

/** The environment a child of this host should get after `load.env`, without touching process.env. */
export function childEnv(env: Record<string, string | null> | undefined, extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...startEnv };
  for (const [name, value] of Object.entries(env ?? {})) out[name] = value === null ? undefined : value;
  for (const [name, value] of Object.entries(extra)) if (value !== undefined && !(env && name in env)) out[name] = value;
  return out;
}

/** JSON-safe copy: bigint as a string, bytes as base64, cycles cut. */
export function jsonSafe(value: unknown): unknown {
  const seen = new WeakSet<object>();
  const text = JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item === "bigint") return item.toString();
    if (item instanceof Uint8Array) return { base64: Buffer.from(item).toString("base64") };
    if (item instanceof Map) return Object.fromEntries(item);
    if (item instanceof Set) return [...item];
    if (typeof item === "object" && item !== null) {
      if (seen.has(item)) return "[Circular]";
      seen.add(item);
    }
    return item;
  });
  return text === undefined ? null : (JSON.parse(text) as unknown);
}

function bodyBase64(body: unknown): string | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return Buffer.from(body).toString("base64");
  if (body instanceof Uint8Array) return Buffer.from(body).toString("base64");
  try {
    return Buffer.from(JSON.stringify(jsonSafe(body))).toString("base64");
  } catch {
    return undefined;
  }
}

/** What a thrown value says about itself, without changing it. */
export function typedError(error: unknown, isSdkError: boolean): TypedError {
  if (typeof error !== "object" || error === null) {
    return { className: "Error", isSdkError, message: String(error) };
  }
  const record = error as Record<string, unknown>;
  const ctor = (error as { constructor?: { name?: unknown } }).constructor;
  const className = typeof ctor?.name === "string" && ctor.name && ctor.name !== "Object" ? ctor.name : "Error";
  const status = typeof record.status === "number" ? record.status : typeof record.statusCode === "number" ? record.statusCode : undefined;
  const requestId = typeof record.requestId === "string" ? record.requestId : typeof record.request_id === "string" ? record.request_id : undefined;
  let retryable: boolean | undefined;
  try {
    retryable = typeof record.retryable === "boolean" ? record.retryable : undefined;
  } catch {
    retryable = undefined;
  }
  const encoded = bodyBase64(record.body);
  return {
    className,
    isSdkError,
    message: typeof record.message === "string" ? record.message : String(error),
    ...(status !== undefined ? { status } : {}),
    ...(typeof record.code === "string" ? { code: record.code } : {}),
    ...(requestId !== undefined ? { requestId } : {}),
    ...(retryable !== undefined ? { retryable } : {}),
    ...(encoded !== undefined ? { bodyBase64: encoded } : {}),
  };
}

export function hostFailure(message: string, className = "HostError"): Outcome {
  return { kind: "error", error: { className, isSdkError: false, message } };
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return typeof value === "object" && value !== null && typeof (value as Record<symbol, unknown>)[Symbol.asyncIterator] === "function";
}

function isSyncIterable(value: unknown): value is Iterable<unknown> {
  return typeof value === "object" && value !== null && typeof (value as Record<symbol, unknown>)[Symbol.iterator] === "function";
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (typeof value === "object" || typeof value === "function") && value !== null && typeof (value as { then?: unknown }).then === "function";
}

/**
 * Walk what an SDK call returned with the SDK's own iteration: `for await` first (a list call that is both
 * a promise and an async iterable iterates), else await it and walk an array or other iterable.
 * Undefined when the value cannot be walked.
 */
export async function collect(result: unknown, limit: number | undefined): Promise<unknown[] | undefined> {
  const cap = Math.min(limit ?? MAX_ITEMS, MAX_ITEMS);
  let value = result;
  if (!isAsyncIterable(value) && isThenable(value)) value = await value;
  const items: unknown[] = [];
  if (cap === 0) return items;
  if (isAsyncIterable(value)) {
    for await (const item of value) {
      items.push(jsonSafe(item));
      if (items.length >= cap) break;
    }
    return items;
  }
  if (isSyncIterable(value)) {
    for (const item of value) {
      items.push(jsonSafe(item));
      if (items.length >= cap) break;
    }
    return items;
  }
  return undefined;
}

/** Keep fd 1 for protocol lines: console.log and process.stdout.write from an SDK go to stderr. */
function guardStdout(): (line: string, flushed?: () => void) => void {
  const write = process.stdout.write.bind(process.stdout);
  const toStderr = ((chunk: unknown, encoding?: unknown, callback?: unknown) =>
    (process.stderr.write as (...args: unknown[]) => boolean)(chunk, encoding, callback)) as typeof process.stdout.write;
  process.stdout.write = toStderr;
  return (line: string, flushed?: () => void) => {
    write(line, flushed);
  };
}

/** How often a host checks that the process that started it is still its parent. */
const PARENT_CHECK_MS = 1000;
/** How long a host whose stdin ended may spend closing before it exits anyway. */
const CLOSE_GRACE_MS = 3000;

export function runHost(handlers: HostHandlers): void {
  const send = guardStdout();
  const reply = (message: HostReply, flushed?: () => void): void => {
    // The stderr mark first (ready.stderrMarks): whatever the call wrote to stderr, console.log included, is ahead
    // of it in the pipe. A reply to a line with no id (-1) answers no waiting call and gets none.
    if (message.id >= 0 && !process.stderr.destroyed) process.stderr.write(`\n${STDERR_MARK}${message.id}\n`);
    send(encodeMessage(message), flushed);
  };
  // A host lives as long as the process that started it. When that process is gone (killed, so no
  // close message ever comes) stdin ends, stdout and stderr break, and the parent pid changes; any one
  // of them ends the host. Before, a host whose parent was killed wrote to its broken stderr, the
  // write failed, the failure reached the uncaught-exception handler, which wrote to stderr again:
  // a loop that held a core for hours (two MCP hosts, five hours, 2026-11-26).
  let dying = false;
  const die = (code: number): void => {
    if (dying) return;
    dying = true;
    process.exit(code);
  };
  const brokenPipe = (error: unknown): boolean => {
    const code = (error as { code?: unknown } | null)?.code;
    return code === "EPIPE" || code === "ERR_STREAM_DESTROYED" || code === "ERR_STREAM_WRITE_AFTER_END" || code === "ECONNRESET";
  };
  process.stdout.on("error", () => die(0));
  process.stderr.on("error", () => die(0));
  const parent = process.ppid;
  setInterval(() => {
    if (process.ppid !== parent) die(0);
  }, PARENT_CHECK_MS).unref();
  let reporting = false;
  const report = (text: string): void => {
    if (reporting || dying || process.stderr.destroyed) return;
    reporting = true;
    try {
      process.stderr.write(text);
    } catch {
      die(0);
    } finally {
      reporting = false;
    }
  };
  process.on("uncaughtException", (error) => {
    if (brokenPipe(error)) {
      die(0);
      return;
    }
    report(`wirekit host: uncaught ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  });
  process.on("unhandledRejection", (reason) => {
    if (brokenPipe(reason)) {
      die(0);
      return;
    }
    report(`wirekit host: unhandled rejection ${reason instanceof Error ? reason.message : String(reason)}\n`);
  });
  let loaded = false;
  let closing = false;
  const queue: string[] = [];
  let busy = false;

  const finish = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    try {
      await handlers.close?.();
    } catch (error) {
      process.stderr.write(`wirekit host: close failed ${error instanceof Error ? error.message : String(error)}\n`);
    }
  };

  const handle = async (line: string): Promise<void> => {
    const request = decodeRequest(line);
    if ("error" in request) {
      let id = -1;
      try {
        const parsed = JSON.parse(line) as { id?: unknown };
        if (typeof parsed.id === "number") id = parsed.id;
      } catch {
        /* not JSON */
      }
      reply({ v: 1, id, type: "error", code: "bad-message", message: request.error });
      return;
    }
    switch (request.type) {
      case "hello":
        reply({ v: 1, id: request.id, type: "ready", language: handlers.language, runtime: handlers.runtime ?? `node ${process.versions.node}`, host: handlers.host, modes: handlers.modes, stderrMarks: true });
        return;
      case "load":
        try {
          const result = await handlers.load(request);
          loaded = true;
          reply({ v: 1, id: request.id, type: "loaded", operations: result.operations, missing: result.missing });
        } catch (error) {
          loaded = false;
          reply({ v: 1, id: request.id, type: "error", code: "load-failed", message: error instanceof Error ? error.message : String(error) });
        }
        return;
      case "call": {
        if (!loaded) {
          reply({ v: 1, id: request.id, type: "error", code: "not-loaded", message: "call before a successful load" });
          return;
        }
        const started = performance.now();
        let answer: CallReply;
        try {
          answer = await handlers.call(request);
        } catch (error) {
          answer = { outcome: hostFailure(`host failed: ${error instanceof Error ? error.message : String(error)}`) };
        }
        if ("protocolError" in answer) {
          reply({ v: 1, id: request.id, type: "error", code: answer.protocolError.code, message: answer.protocolError.message });
          return;
        }
        reply({ v: 1, id: request.id, type: "result", callId: request.callId, outcome: answer.outcome, ms: Math.round(performance.now() - started) });
        return;
      }
      case "close":
        await finish();
        reply({ v: 1, id: request.id, type: "closed" }, () => process.exit(0));
        return;
    }
  };

  const pump = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    while (queue.length) {
      const line = queue.shift()!;
      if (line.trim()) await handle(line);
    }
    busy = false;
  };

  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on("line", (line) => {
    queue.push(line);
    void pump();
  });
  lines.on("close", () => {
    // stdin ended: the parent closed it or is gone. Close what the host holds, but never wait on it longer than CLOSE_GRACE_MS.
    setTimeout(() => die(0), CLOSE_GRACE_MS);
    void finish().then(() => die(0));
  });
}
