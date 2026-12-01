/**
 * TypeScript host entry. Compiled to dist and spawned with `node`. It imports the SDK
 * module once, builds the client from `client.export` (default: the first exported class
 * whose name ends in "Client", else the default export) with
 * `{ baseUrl, ...credentials, ...client.options }`, and for a `kind: "ts"` binding walks
 * `path` and spreads the ArgSlot values: path params in order, then body, query, headers,
 * cookies, the same order as generatedTsArgs in src/harness.ts; a `params` slot is one object
 * holding query, headers, cookies and the body under the SDK's names. CallOptions, when given,
 * go last as the SDK's own request options object.
 */
import { dirname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ArgSlot, CallArgs, CallMode, CallOptions, OpBinding, Outcome, TypedError, WireCallOptions } from "../protocol.js";
import { applyEnv, collect, hostFailure, jsonSafe, runHost, typedError, type CallReply, type CallRequest, type LoadRequest } from "./node-host.js";
import { isArgShapeError, paramsObject } from "../params.js";

type Fn = (...args: unknown[]) => unknown;

interface Adapter {
  invoke?: (ctx: { client: unknown; opKey: string; args: CallArgs; mode: CallMode; limit?: number; options?: CallOptions }) => Promise<unknown>;
  construct?: (ctx: { module: unknown; baseUrl: string; credentials: Record<string, string>; options?: Record<string, unknown> }) => unknown;
}

let client: unknown;
/** The client derived at load with the SDK's withOptions (load.client.derive), for calls via "derived". */
let derived: unknown;
/** What the client constructor threw: every call of this load answers it, marked at "construct". */
let constructError: TypedError | undefined;
let adapter: Adapter | undefined;
/** The SDK module's own stream-to-file helper (a Lockstep kit's fileFromStream), for "$file" inputs read as a stream. */
let fileFromStream: ((stream: ReadableStream<Uint8Array>, name: string, options?: { type?: string }) => unknown) | undefined;

// An SDK's default logger is the console. Warnings a call logs are recorded for its outcome and still reach stderr.
let warnings: string[] | undefined;
const consoleWarn = console.warn.bind(console);
console.warn = (...parts: unknown[]): void => {
  warnings?.push(parts.map((part) => (typeof part === "string" ? part : JSON.stringify(part))).join(" "));
  consoleWarn(...parts);
};
let bindings: Record<string, OpBinding> = {};
let missing = new Set<string>();

function moduleUrl(path: string, base?: string): string {
  if (/^[a-z]+:/i.test(path)) return path;
  return pathToFileURL(isAbsolute(path) || !base ? resolve(path) : resolve(base, path)).href;
}

function isClass(value: unknown): value is new (options: Record<string, unknown>) => unknown {
  return typeof value === "function" && typeof (value as { prototype?: unknown }).prototype === "object";
}

function pickClass(mod: Record<string, unknown>, name: string | undefined): new (options: Record<string, unknown>) => unknown {
  if (name) {
    const named = mod[name];
    if (!isClass(named)) throw new Error(`module does not export class ${name}. Exports: ${Object.keys(mod).join(", ") || "none"}`);
    return named;
  }
  const clientLike = Object.entries(mod).find(([key, value]) => key.endsWith("Client") && isClass(value));
  if (clientLike) return clientLike[1] as new (options: Record<string, unknown>) => unknown;
  if (isClass(mod.default)) return mod.default;
  throw new Error(`no exported class ending in Client and no default export. Exports: ${Object.keys(mod).join(", ") || "none"}`);
}

/** The function at `path` on the client, bound to its owner; undefined when any step is missing. */
function resolvePath(root: unknown, path: string[]): Fn | undefined {
  let owner: unknown;
  let current: unknown = root;
  for (const part of path) {
    if (current === null || current === undefined || (typeof current !== "object" && typeof current !== "function")) return undefined;
    owner = current;
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === "function" ? (current as Fn).bind(owner) : undefined;
}

/**
 * The vector file convention { $file: { base64, filename?, contentType?, as } } as the SDK's own file inputs: bytes,
 * a File, or a stream through the module's fileFromStream (a plain ReadableStream when it has none).
 */
function fileInputs(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(fileInputs);
  if (value === null || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const spec = record.$file as { base64?: unknown; filename?: string; contentType?: string; as?: string } | undefined;
  if (Object.keys(record).length === 1 && spec && typeof spec === "object" && typeof spec.base64 === "string") {
    const bytes = new Uint8Array(Buffer.from(spec.base64, "base64"));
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
      return fileFromStream ? fileFromStream(stream, spec.filename ?? "blob", { type }) : stream;
    }
    return new File([bytes], spec.filename ?? "blob", { type });
  }
  return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, fileInputs(item)]));
}

/** What a call returned, for the runner: a binary answer as { base64 }, a first page as the body it decoded. */
async function resultValue(value: unknown): Promise<unknown> {
  if (value instanceof Response) return { base64: Buffer.from(await value.arrayBuffer()).toString("base64") };
  if (value instanceof Blob) return { base64: Buffer.from(await value.arrayBuffer()).toString("base64") };
  if (value instanceof ArrayBuffer) return { base64: Buffer.from(value).toString("base64") };
  const page = value as { body?: unknown; hasNextPage?: unknown } | null;
  if (page && typeof page === "object" && typeof page.hasNextPage === "function" && "body" in page) return jsonSafe(page.body);
  return jsonSafe(value);
}

function slotValues(slots: ArgSlot[], args: CallArgs): unknown[] {
  return slots.map((slot) => {
    switch (slot.slot) {
      case "params":
        return paramsObject(slot, args.body === undefined ? args : { ...args, body: fileInputs(args.body) });
      case "path":
        return args.path[slot.name];
      case "body":
        return fileInputs(args.body);
      case "query":
        return args.query;
      case "headers":
        return args.headers;
      case "cookies":
        return args.cookies;
    }
  });
}

/** The runtime's JSON null body: runtime/ts JSON_NULL is Symbol.for of this key, so any copy of the runtime agrees. */
const JSON_NULL = Symbol.for("lockstep.json-null");

/**
 * A body passed field by field cannot say `{}` or `null` through its fields. A call whose body is exactly one of
 * them sends it through the runtime's whole-body request option, so an omitted body stays omitted and the two
 * explicit bodies still reach the wire.
 */
function wholeBodyOption(slots: ArgSlot[], args: CallArgs): { body: Record<string, never> | typeof JSON_NULL } | undefined {
  if (!slots.some((slot) => slot.slot === "params" && slot.body?.mode === "fields")) return undefined;
  if (args.body === null) return { body: JSON_NULL };
  const empty = typeof args.body === "object" && args.body !== null && !Array.isArray(args.body) && Object.keys(args.body).length === 0;
  return empty ? { body: {} } : undefined;
}

function requestOptions(options: WireCallOptions | undefined, signal: AbortSignal | undefined): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  if (options?.idempotencyKey !== undefined) out.idempotencyKey = options.idempotencyKey;
  if (options?.maxRetries !== undefined) out.maxRetries = options.maxRetries;
  if (options?.timeoutMs !== undefined) out.timeout = options.timeoutMs;
  if (options?.headers !== undefined) out.headers = options.headers;
  if (options?.query !== undefined) out.query = options.query;
  if (signal) out.signal = signal;
  return Object.keys(out).length ? out : undefined;
}

async function load(request: LoadRequest): Promise<{ operations: number; missing: string[] }> {
  applyEnv(request.env);
  const base = dirname(resolve(request.entry));
  const entry = (await import(moduleUrl(request.entry))) as Record<string, unknown>;
  fileFromStream = typeof entry.fileFromStream === "function" ? (entry.fileFromStream as typeof fileFromStream) : undefined;
  const classModule = request.client?.module ? ((await import(moduleUrl(request.client.module, base))) as Record<string, unknown>) : entry;
  adapter = request.adapter ? ((await import(moduleUrl(request.adapter))) as Adapter) : undefined;
  client = undefined;
  derived = undefined;
  constructError = undefined;
  const Client = adapter?.construct ? undefined : pickClass(classModule, request.client?.export);
  try {
    if (adapter?.construct) {
      client = await adapter.construct({ module: classModule, baseUrl: request.baseUrl, credentials: request.credentials, options: request.client?.options });
    } else {
      client = new Client!({ baseUrl: request.baseUrl, ...request.credentials, ...(request.client?.options ?? {}) });
    }
  } catch (error) {
    // The SDK refused to build the client (a missing credential): that is its answer to every call of this load.
    constructError = { ...typedError(error, true), at: "construct" };
  }
  if (client !== undefined && request.client?.derive) {
    const withOptions = (client as { withOptions?: unknown }).withOptions;
    if (typeof withOptions !== "function") throw new Error("load.client.derive given, but the client has no withOptions()");
    derived = (withOptions as Fn).call(client, request.client.derive);
  }
  bindings = request.bindings;
  missing = new Set(
    Object.entries(bindings)
      .filter(([, binding]) => {
        if (binding.kind === "ts") return constructError === undefined && !resolvePath(client, binding.path);
        if (binding.kind === "adapter") return typeof adapter?.invoke !== "function";
        return true;
      })
      .map(([key]) => key),
  );
  return { operations: Object.keys(bindings).length - missing.size, missing: [...missing] };
}

async function rawResponse(result: unknown): Promise<unknown> {
  const response = (await (result as { asResponse: () => Promise<Response> }).asResponse()) as Response;
  return { status: response.status, headers: [...response.headers.entries()], body: await response.text() };
}

async function call(request: CallRequest): Promise<CallReply> {
  warnings = [];
  try {
    const answer = await callOnce(request);
    if ("protocolError" in answer || !warnings.length) return answer;
    return { outcome: { ...answer.outcome, warnings } };
  } finally {
    warnings = undefined;
  }
}

/** The request id the SDK hands back with a result: withResponse() of a Lockstep or Stainless-style APIPromise. */
function hasWithResponse(value: unknown): value is { withResponse: () => Promise<{ data: unknown; requestId?: unknown; request_id?: unknown }> } {
  return typeof (value as { withResponse?: unknown } | undefined)?.withResponse === "function";
}

async function callOnce(request: CallRequest): Promise<CallReply> {
  const binding = bindings[request.opKey];
  if (!binding || missing.has(request.opKey)) {
    return { protocolError: { code: "unknown-op", message: `no resolved binding for ${request.opKey}` } };
  }
  if (constructError) return { outcome: { kind: "error", error: constructError } };
  const via = request.via ?? "client";
  if (via === "derived" && derived === undefined) return { outcome: hostFailure("call via derived, but the load named no client.derive") };
  const target = via === "derived" ? derived : client;
  const copies = Math.max(1, request.concurrent ?? 1);
  if (copies === 1) return one(request, binding, target);
  const all = await Promise.all(Array.from({ length: copies }, () => one(request, binding, target)));
  const bad = all.find((answer) => "protocolError" in answer || answer.outcome.kind === "error");
  if (bad) return bad;
  const outcomes = all.map((answer) => (answer as { outcome: Outcome }).outcome);
  return {
    outcome: {
      kind: "value",
      value: outcomes.map((outcome) => (outcome.kind === "value" ? outcome.value : null)),
      requestIds: outcomes.flatMap((outcome) => (outcome.requestId !== undefined ? [outcome.requestId] : [])),
    },
  };
}

async function one(request: CallRequest, binding: OpBinding, target: unknown): Promise<CallReply> {
  let started: unknown;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let signal: AbortSignal | undefined;
  if (request.abortAfterMs !== undefined) {
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), request.abortAfterMs);
    signal = controller.signal;
  }
  try {
    if (binding.kind === "adapter") {
      if (request.via === "alias") return { outcome: hostFailure("an adapter binding cannot call via alias") };
      started = adapter!.invoke!({ client: target, opKey: request.opKey, args: request.args, mode: request.mode, limit: request.limit, options: request.options as CallOptions | undefined });
    } else if (binding.kind === "ts") {
      const path = request.via === "alias" ? request.alias : binding.path;
      if (!path) return { outcome: hostFailure("call via alias, but the runner named no alias path") };
      const fn = resolvePath(target, path);
      if (!fn) return { outcome: hostFailure(`binding ${path.join(".")} does not resolve`) };
      const whole = wholeBodyOption(binding.args, request.args);
      const options = requestOptions(request.options, signal);
      const extra = whole ? { ...(options ?? {}), ...whole } : options;
      let values: unknown[];
      try {
        values = slotValues(binding.args, whole ? { ...request.args, body: undefined } : request.args);
      } catch (error) {
        if (isArgShapeError(error)) return { outcome: hostFailure(error.message, "ArgShapeError") };
        throw error;
      }
      started = fn(...values, ...(extra ? [extra] : []));
    } else {
      return { protocolError: { code: "unknown-op", message: `binding kind ${binding.kind} is not a TypeScript binding` } };
    }
    switch (request.mode) {
      case "call": {
        if (hasWithResponse(started)) {
          const answer = await started.withResponse();
          const id = typeof answer.requestId === "string" ? answer.requestId : typeof answer.request_id === "string" ? answer.request_id : undefined;
          return { outcome: { kind: "value", value: await resultValue(answer.data), ...(id !== undefined ? { requestId: id } : {}) } };
        }
        return { outcome: { kind: "value", value: await resultValue(await started) } };
      }
      case "iterate": {
        const items = await collect(started, request.limit);
        if (!items) return { outcome: hostFailure("the call returned nothing iterable", "NotIterable") };
        return { outcome: { kind: "value", value: null, items } };
      }
      case "stream": {
        const chunks = await collect(started, request.limit);
        if (!chunks) return { outcome: hostFailure("the call returned no stream", "NotIterable") };
        return { outcome: { kind: "value", value: null, chunks } };
      }
      case "raw": {
        if (typeof (started as { asResponse?: unknown } | undefined)?.asResponse !== "function") {
          await Promise.resolve(started).catch(() => undefined);
          return { protocolError: { code: "unsupported-mode", message: "the call result has no asResponse()" } };
        }
        return { outcome: { kind: "value", value: await rawResponse(started) } };
      }
    }
    return { protocolError: { code: "unsupported-mode", message: `mode ${String(request.mode)}` } };
  } catch (error) {
    // An adapter that could not hand an input over (the method takes no argument for it) says so: the host's failure, not the SDK's.
    if ((error as { lockstepHostArg?: unknown } | null)?.lockstepHostArg === true) return { outcome: hostFailure(error instanceof Error ? error.message : String(error), "HostArgError") };
    return { outcome: { kind: "error", error: typedError(error, true) } };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

runHost({ language: "ts", host: "wirekit-ts/1", modes: ["call", "iterate", "stream", "raw"], load, call });
