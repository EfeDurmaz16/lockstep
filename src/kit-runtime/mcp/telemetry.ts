/**
 * Trace context and spans, with no dependency (design-pr7 4.7). A client's W3C trace context (`traceparent` and
 * `tracestate` in the request's _meta) is passed through to the API request, so one trace spans the agent, this
 * server and the API. A span per tool call is recorded only when an OpenTelemetry API is already loaded in the process
 * (the global the API registers); the kit never loads one itself.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { TsHooks } from "../core/ts-bridge.js";

export interface TraceContext { traceparent: string; tracestate?: string }

const TRACEPARENT = /^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;
const TRACESTATE = /^[\x20-\x7e]{1,512}$/;

/** The trace context a request's _meta carries, when it is well formed. */
export function traceContextOf(meta: unknown): TraceContext | undefined {
  if (typeof meta !== "object" || meta === null) return undefined;
  const record = meta as Record<string, unknown>;
  const parent = record.traceparent;
  if (typeof parent !== "string" || !TRACEPARENT.test(parent) || /^ff-|-0{32}-|-0{16}-/.test(parent)) return undefined;
  const state = record.tracestate;
  return { traceparent: parent, ...(typeof state === "string" && TRACESTATE.test(state) ? { tracestate: state } : {}) };
}

const current = new AsyncLocalStorage<TraceContext | undefined>();

/** Runs `fn` with `trace` as the context the API requests it makes carry. */
export function withTrace<T>(trace: TraceContext | undefined, fn: () => Promise<T>): Promise<T> {
  return current.run(trace, fn);
}

/** Hooks for the SDK bridge: each API request carries the current trace context, when there is one. */
export function traceHooks(): TsHooks {
  return {
    beforeRequest(_ctx, request) {
      const trace = current.getStore();
      if (!trace) return undefined;
      try {
        request.headers.set("traceparent", trace.traceparent);
        if (trace.tracestate) request.headers.set("tracestate", trace.tracestate);
      } catch {
        // A request whose headers cannot change is sent as it is.
      }
      return undefined;
    },
  };
}

interface SpanLike { setAttribute(key: string, value: string | number | boolean): unknown; setStatus(status: { code: number; message?: string }): unknown; end(): void }
interface TracerLike { startSpan(name: string, options?: { attributes?: Record<string, string | number | boolean> }): SpanLike }
interface ProviderLike { getTracer(name: string, version?: string): TracerLike }

/** The tracer of an OpenTelemetry API already loaded in this process, else undefined. */
function loadedTracer(): TracerLike | undefined {
  const registry = (globalThis as Record<symbol, unknown>)[Symbol.for("opentelemetry.js.api.1")] as { trace?: ProviderLike } | undefined;
  const provider = registry?.trace;
  if (!provider || typeof provider.getTracer !== "function") return undefined;
  try {
    return provider.getTracer("kit-mcp-server");
  } catch {
    return undefined;
  }
}

/** `fn` inside a span when an OpenTelemetry API is loaded; else just `fn`. A span never changes the outcome. */
export async function inSpan<T>(name: string, attributes: Record<string, string | number | boolean>, fn: () => Promise<T>, failed?: (value: T) => string | undefined): Promise<T> {
  const tracer = loadedTracer();
  let span: SpanLike | undefined;
  try {
    span = tracer?.startSpan(name, { attributes });
  } catch {
    span = undefined;
  }
  try {
    const value = await fn();
    const problem = failed?.(value);
    if (problem !== undefined) span?.setStatus({ code: 2, message: problem });
    return value;
  } catch (error) {
    span?.setStatus({ code: 2, message: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally {
    try {
      span?.end();
    } catch {
      // A broken exporter does not fail the call.
    }
  }
}
