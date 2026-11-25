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
import type { ArgSlot, CallArgs, CallMode, CallOptions, OpBinding } from "../protocol.js";
import { applyEnv, collect, hostFailure, jsonSafe, runHost, typedError, type CallReply, type CallRequest, type LoadRequest } from "./node-host.js";

type Fn = (...args: unknown[]) => unknown;

interface Adapter {
  invoke?: (ctx: { client: unknown; opKey: string; args: CallArgs; mode: CallMode; limit?: number; options?: CallOptions }) => Promise<unknown>;
  construct?: (ctx: { module: unknown; baseUrl: string; credentials: Record<string, string>; options?: Record<string, unknown> }) => unknown;
}

let client: unknown;
let adapter: Adapter | undefined;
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

/** A call whose arguments cannot be put in the binding's shape. The SDK was not called. */
class ArgShapeError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The one params object of a `params` slot: query, headers, cookies and the body, renamed through `fields`. */
function paramsObject(slot: Extract<ArgSlot, { slot: "params" }>, args: CallArgs): Record<string, unknown> {
  const rename = new Map(slot.fields.map((field) => [field.wire, field.name]));
  const out: Record<string, unknown> = {};
  const from = new Map<string, string>();
  const put = (where: string, wire: string, value: unknown): void => {
    if (value === undefined) return;
    const name = rename.get(wire) ?? wire;
    const earlier = from.get(name);
    if (earlier !== undefined) throw new ArgShapeError(`params field ${name} is given by both ${earlier} and ${where}`);
    from.set(name, where);
    out[name] = value;
  };
  for (const [wire, value] of Object.entries(args.query)) put("query", wire, value);
  for (const [wire, value] of Object.entries(args.headers)) put("headers", wire, value);
  for (const [wire, value] of Object.entries(args.cookies)) put("cookies", wire, value);
  if (slot.body && args.body !== undefined) {
    if (slot.body.mode === "value") put("body", slot.body.name, args.body);
    else if (isRecord(args.body)) for (const [wire, value] of Object.entries(args.body)) put("body", wire, value);
    else throw new ArgShapeError("params body mode fields needs a JSON object body");
  }
  return out;
}

function slotValues(slots: ArgSlot[], args: CallArgs): unknown[] {
  return slots.map((slot) => {
    switch (slot.slot) {
      case "params":
        return paramsObject(slot, args);
      case "path":
        return args.path[slot.name];
      case "body":
        return args.body;
      case "query":
        return args.query;
      case "headers":
        return args.headers;
      case "cookies":
        return args.cookies;
    }
  });
}

function requestOptions(options: CallOptions | undefined): Record<string, unknown> | undefined {
  if (!options) return undefined;
  const out: Record<string, unknown> = {};
  if (options.idempotencyKey !== undefined) out.idempotencyKey = options.idempotencyKey;
  if (options.maxRetries !== undefined) out.maxRetries = options.maxRetries;
  if (options.timeoutMs !== undefined) out.timeout = options.timeoutMs;
  if (options.headers !== undefined) out.headers = options.headers;
  return Object.keys(out).length ? out : undefined;
}

async function load(request: LoadRequest): Promise<{ operations: number; missing: string[] }> {
  applyEnv(request.env);
  const base = dirname(resolve(request.entry));
  const entry = (await import(moduleUrl(request.entry))) as Record<string, unknown>;
  const classModule = request.client?.module ? ((await import(moduleUrl(request.client.module, base))) as Record<string, unknown>) : entry;
  adapter = request.adapter ? ((await import(moduleUrl(request.adapter))) as Adapter) : undefined;
  if (adapter?.construct) {
    client = await adapter.construct({ module: classModule, baseUrl: request.baseUrl, credentials: request.credentials, options: request.client?.options });
  } else {
    const Client = pickClass(classModule, request.client?.export);
    client = new Client({ baseUrl: request.baseUrl, ...request.credentials, ...(request.client?.options ?? {}) });
  }
  bindings = request.bindings;
  missing = new Set(
    Object.entries(bindings)
      .filter(([, binding]) => {
        if (binding.kind === "ts") return !resolvePath(client, binding.path);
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
  const binding = bindings[request.opKey];
  if (!binding || missing.has(request.opKey)) {
    return { protocolError: { code: "unknown-op", message: `no resolved binding for ${request.opKey}` } };
  }
  let started: unknown;
  try {
    if (binding.kind === "adapter") {
      started = adapter!.invoke!({ client, opKey: request.opKey, args: request.args, mode: request.mode, limit: request.limit, options: request.options });
    } else if (binding.kind === "ts") {
      const fn = resolvePath(client, binding.path);
      if (!fn) return { outcome: hostFailure(`binding ${binding.path.join(".")} no longer resolves`) };
      const extra = requestOptions(request.options);
      let values: unknown[];
      try {
        values = slotValues(binding.args, request.args);
      } catch (error) {
        if (error instanceof ArgShapeError) return { outcome: hostFailure(error.message, "ArgShapeError") };
        throw error;
      }
      started = fn(...values, ...(extra ? [extra] : []));
    } else {
      return { protocolError: { code: "unknown-op", message: `binding kind ${binding.kind} is not a TypeScript binding` } };
    }
    switch (request.mode) {
      case "call":
        return { outcome: { kind: "value", value: jsonSafe(await started) } };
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
  } catch (error) {
    return { outcome: { kind: "error", error: typedError(error, true) } };
  }
}

runHost({ language: "ts", host: "wirekit-ts/1", modes: ["call", "iterate", "stream", "raw"], load, call });
