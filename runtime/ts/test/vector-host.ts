// The `runtime` subject host (design 5.13): speaks the wirekit worker protocol (NDJSON on stdin and stdout),
// reads operation descriptors and kit constants from the descriptors file the runner names as load.entry, and
// calls BaseClient directly with no generated code. Bindings are all of kind "adapter". It never retries,
// never sleeps, and never changes an error: what the runtime threw is what the runner sees.
//
//   node --experimental-strip-types runtime/ts/test/vector-host.ts --scratch <dir>
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { BaseClient } from "../src/client.ts";
import type { CallInput, ClientOptions, KitConstants, OperationDescriptor, RequestOptions } from "../src/descriptor.ts";
import { fileFromStream } from "../src/multipart.ts";
import type { Stream } from "../src/streaming.ts";
import { nativeCredentials, paramsObject } from "../../../src/wirekit/params.ts";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
interface Message { v: 1; id: number; type: string; [key: string]: unknown }
interface CallArgs { path?: Record<string, unknown>; query?: Record<string, unknown>; headers?: Record<string, string>; cookies?: Record<string, unknown>; body?: unknown }
interface Outcome { kind: "value"; value: unknown; items?: unknown[]; pages?: number; chunks?: unknown[] }
interface Failure { kind: "error"; error: { className: string; isSdkError: boolean; message: string; status?: number; code?: string; requestId?: string; retryable?: boolean } }
interface DescriptorsFile { specs: Record<string, Record<string, { constants: KitConstants; operations: Record<string, OperationDescriptor> }>> }

const MAX_ITEMS = 10_000;
const NEUTRAL_OPTIONS: Record<string, keyof ClientOptions> = { maxRetries: "maxRetries", timeoutMs: "timeout", defaultHeaders: "defaultHeaders", defaultQuery: "defaultQuery", apiVersion: "apiVersion", logLevel: "logLevel" };
const OWN_CREDENTIALS = new Set(["apiKey", "username", "password", "clientId", "clientSecret"]);

class VectorClient extends BaseClient {
  constructor(options: ClientOptions, constants: KitConstants) {
    super(options, constants);
  }
}

const write = process.stdout.write.bind(process.stdout);
process.stdout.write = ((chunk: unknown, encoding?: unknown, callback?: unknown) => (process.stderr.write as (...args: unknown[]) => boolean)(chunk, encoding, callback)) as typeof process.stdout.write;
const reply = (message: Record<string, unknown>, flushed?: () => void): void => {
  write(`${JSON.stringify({ v: 1, ...message })}\n`, flushed);
};
process.on("unhandledRejection", (reason) => process.stderr.write(`vector host: unhandled rejection ${reason instanceof Error ? reason.message : String(reason)}\n`));

const startEnv: Record<string, string | undefined> = { ...process.env };
function applyEnv(env: Record<string, string | null> | undefined): void {
  for (const name of Object.keys(process.env)) if (!(name in startEnv)) delete process.env[name];
  for (const [name, value] of Object.entries(startEnv)) if (value !== undefined) process.env[name] = value;
  for (const [name, value] of Object.entries(env ?? {})) {
    if (value === null) delete process.env[name];
    else process.env[name] = value;
  }
}

const files = new Map<string, DescriptorsFile>();
let loaded: { constants: KitConstants; operations: Record<string, OperationDescriptor>; options: ClientOptions; env: Record<string, string | null> | undefined } | undefined;
let client: VectorClient | undefined;

function load(message: Message): { operations: number; missing: string[] } {
  const entry = String(message.entry);
  let file = files.get(entry);
  if (!file) {
    file = JSON.parse(readFileSync(entry, "utf8")) as DescriptorsFile;
    files.set(entry, file);
  }
  const spec = message.client as { options?: Record<string, unknown> } | undefined;
  const raw = { ...(spec?.options ?? {}) };
  const specName = String(raw.spec);
  const target = String(raw.target ?? "ts");
  delete raw.spec;
  delete raw.target;
  const kit = file.specs[specName]?.[target];
  if (!kit) throw new Error(`the descriptors file has no ${specName}/${target}`);
  const options: Record<string, unknown> = { baseUrl: String(message.baseUrl) };
  for (const [name, value] of Object.entries(raw)) {
    const mapped = NEUTRAL_OPTIONS[name];
    if (!mapped) throw new Error(`the runtime host does not know the client option ${name}`);
    options[mapped] = value;
  }
  // The one credential rule (src/wirekit/params.ts): the runner's own option names, every other key a scheme id.
  const given = (message.credentials ?? {}) as Record<string, string>;
  const schemes = Object.fromEntries(Object.entries(given).filter(([name]) => !OWN_CREDENTIALS.has(name)));
  Object.assign(options, nativeCredentials({
    token: given.apiKey,
    schemes,
    basic: given.username !== undefined ? { username: given.username, password: given.password ?? "" } : undefined,
    clientId: given.clientId,
    clientSecret: given.clientSecret,
  }));
  loaded = { constants: kit.constants, operations: kit.operations, options: options as ClientOptions, env: message.env as Record<string, string | null> | undefined };
  client = undefined;
  const bindings = Object.keys((message.bindings ?? {}) as Record<string, unknown>);
  const missing = bindings.filter((key) => !kit.operations[key]);
  return { operations: bindings.length - missing.length, missing };
}

function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(base64, "base64"));
}

/** The vector file convention { $file: { base64, filename?, contentType?, as } } in the runtime's own file inputs. */
function fileInputs(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(fileInputs);
  if (value === null || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const spec = record.$file as { base64?: string; filename?: string; contentType?: string; as?: string } | undefined;
  if (spec && typeof spec === "object" && typeof spec.base64 === "string") {
    const bytes = bytesOf(spec.base64);
    const type = spec.contentType ?? "application/octet-stream";
    if (spec.as === "bytes") return bytes;
    if (spec.as === "stream") {
      let offset = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (offset >= bytes.length) controller.close();
          else {
            controller.enqueue(bytes.slice(offset, offset + 65_536));
            offset += 65_536;
          }
        },
      });
      return fileFromStream(stream, spec.filename ?? "blob", { type });
    }
    return new File([bytes], spec.filename ?? "blob", { type });
  }
  return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, fileInputs(item)]));
}

function inputOf(op: OperationDescriptor, args: CallArgs): CallInput {
  const path = op.fields.filter((field) => field.in === "path").map((field) => args.path?.[field.wire]);
  // Keyed by wire name, through the one params rule: a wire name two locations supply is refused, not overwritten.
  const params = paramsObject({ fields: [] }, { query: args.query, headers: args.headers, cookies: args.cookies });
  return { path, params, ...(args.body !== undefined ? { body: fileInputs(args.body) } : {}) };
}

function requestOptions(options: Record<string, unknown> | undefined): RequestOptions {
  const out: RequestOptions = {};
  if (!options) return out;
  if (typeof options.idempotencyKey === "string") out.idempotencyKey = options.idempotencyKey;
  if (typeof options.maxRetries === "number") out.maxRetries = options.maxRetries;
  if (typeof options.timeoutMs === "number") out.timeout = options.timeoutMs;
  if (options.headers && typeof options.headers === "object") out.headers = options.headers as Record<string, string>;
  return out;
}

function jsonSafe(value: unknown): Json {
  const text = JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item === "bigint") return item.toString();
    if (item instanceof Uint8Array) return { base64: Buffer.from(item).toString("base64") };
    return item;
  });
  return text === undefined ? null : JSON.parse(text) as Json;
}

async function valueOf(result: unknown): Promise<unknown> {
  if (result instanceof Response) return { base64: Buffer.from(await result.arrayBuffer()).toString("base64") };
  return jsonSafe(result);
}

function failure(error: unknown, isSdkError: boolean): Failure {
  if (error === null || typeof error !== "object") return { kind: "error", error: { className: "Error", isSdkError, message: String(error) } };
  const record = error as Record<string, unknown>;
  const className = (error as { constructor?: { name?: string } }).constructor?.name || "Error";
  return {
    kind: "error",
    error: {
      className,
      isSdkError,
      message: typeof record.message === "string" ? record.message : String(error),
      ...(typeof record.status === "number" ? { status: record.status } : {}),
      ...(typeof record.code === "string" ? { code: record.code } : {}),
      ...(typeof record.requestId === "string" ? { requestId: record.requestId } : {}),
      ...(typeof record.retryable === "boolean" ? { retryable: record.retryable } : {}),
    },
  };
}

async function collect<T>(source: AsyncIterable<T>, limit: number): Promise<unknown[]> {
  const out: unknown[] = [];
  if (limit <= 0) return out;
  for await (const item of source) {
    out.push(jsonSafe(item));
    if (out.length >= limit) break;
  }
  return out;
}

async function call(message: Message): Promise<Outcome | Failure | { protocolError: { code: string; message: string } }> {
  if (!loaded) return { protocolError: { code: "not-loaded", message: "call before load" } };
  const op = loaded.operations[String(message.opKey)];
  if (!op) return { protocolError: { code: "unknown-op", message: `no descriptor for ${String(message.opKey)}` } };
  const mode = String(message.mode);
  const limit = typeof message.limit === "number" ? Math.min(message.limit, MAX_ITEMS) : MAX_ITEMS;
  const input = inputOf(op, (message.args ?? {}) as CallArgs);
  const options = requestOptions(message.options as Record<string, unknown> | undefined);
  try {
    if (!client) {
      applyEnv(loaded.env);
      client = new VectorClient(loaded.options, loaded.constants);
    }
    const sdk = client;
    switch (mode) {
      case "call": {
        const pending = op.response.kind === "jsonOrSse" ? sdk.callOrStream(op, input, options) : op.response.kind === "sse" ? sdk.stream(op, input, options) : sdk.call(op, input, options);
        return { kind: "value", value: await valueOf(await pending) };
      }
      case "iterate": {
        if (limit === 0) return { kind: "value", value: null, items: [], pages: 0 };
        const items: unknown[] = [];
        let pages = 0;
        outer: for await (const page of sdk.list(op, input, options).iterPages()) {
          pages += 1;
          for (const item of page.items) {
            items.push(jsonSafe(item));
            if (items.length >= limit) break outer;
          }
        }
        return { kind: "value", value: null, items, pages };
      }
      case "stream": {
        const stream: Stream<unknown> = await sdk.stream<unknown>(op, input, options);
        return { kind: "value", value: null, chunks: await collect(stream, limit) };
      }
      case "raw": {
        const response = await sdk.call(op, input, options).asResponse();
        return { kind: "value", value: { status: response.status, headers: [...response.headers.entries()], body: await response.text() } };
      }
      default:
        return { protocolError: { code: "unsupported-mode", message: `mode ${mode}` } };
    }
  } catch (error) {
    return failure(error, true);
  }
}

async function handle(line: string): Promise<void> {
  let message: Message;
  try {
    message = JSON.parse(line) as Message;
  } catch {
    reply({ id: -1, type: "error", code: "bad-message", message: "not JSON" });
    return;
  }
  switch (message.type) {
    case "hello":
      reply({ id: message.id, type: "ready", language: "ts", runtime: `node ${process.versions.node}`, host: "lockstep-runtime-ts/1", modes: ["call", "iterate", "stream", "raw"] });
      return;
    case "load":
      try {
        reply({ id: message.id, type: "loaded", ...load(message) });
      } catch (error) {
        reply({ id: message.id, type: "error", code: "load-failed", message: error instanceof Error ? error.message : String(error) });
      }
      return;
    case "call": {
      const started = performance.now();
      const answer = await call(message);
      if ("protocolError" in answer) reply({ id: message.id, type: "error", ...answer.protocolError });
      else reply({ id: message.id, type: "result", callId: message.callId, outcome: answer, ms: Math.round(performance.now() - started) });
      return;
    }
    case "close":
      reply({ id: message.id, type: "closed" }, () => process.exit(0));
      return;
    default:
      reply({ id: message.id, type: "error", code: "bad-message", message: `unknown request type ${message.type}` });
  }
}

const queue: string[] = [];
let busy = false;
async function pump(): Promise<void> {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const line = queue.shift()!;
    if (line.trim()) await handle(line);
  }
  busy = false;
}
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  queue.push(line);
  void pump();
});
lines.on("close", () => process.exit(0));
