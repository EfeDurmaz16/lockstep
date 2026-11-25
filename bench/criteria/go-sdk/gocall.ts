// The Go SDK rows' own driver: what the wirekit Go host does (call, iterate, stream, a raw response),
// through the consumer probe instead, so one driver measures every subject. The wirekit Go host builds
// only clients shaped NewClient(opts ...sdk.Option) with WithBaseURL; the probe builds whatever
// construct.ts reads off the package's exported API (stripe-go's NewClient(key, ...ClientOption) with
// backends, go-github's NewClient(...ClientOptionsFunc) (*Client, error)), and reaches the operation
// by reflection from the manifest binding. One probe process per call; the wire is what the recording
// server saw while it ran.
//
// The spec check of bench/AUTHORING.md rule 10 holds here as in ctx.worker(): on a subject with a spec,
// every request a call sends on a spec operation is compared with the spec, and a mismatch fails the
// criterion whatever it concluded (goRun applies the cap).
import { WirekitError, type Exchange, type Script } from "../../../src/wirekit/index.js";
import type { RunContext, VerdictDraft } from "../../core/criterion.js";
import { checkRequest, specOperationFor } from "../../core/spec.js";
import type { GoPerCall, GoProbeCall, GoProbeResult } from "./goprobe.js";
import { goBindingFor, goProbe, type GoBinding, type GoReady } from "./support.js";

export interface GoCallArgs {
  path?: Record<string, unknown>;
  query?: Record<string, unknown>;
  headers?: Record<string, unknown>;
  cookies?: Record<string, unknown>;
  body?: unknown;
}

/** How the client is built for this call (client-level settings). */
export interface GoClientSettings {
  /** The credential; null builds a client with none. Default: the subject's host credential or a canary. */
  apiKey?: string | null;
  keyFunc?: string[];
  /** Client-level max retries; unset keeps the SDK's default. */
  maxRetries?: number;
  env?: Record<string, string | null>;
  noBaseUrl?: boolean;
  baseUrl?: string;
  /** Client-level default headers. */
  headers?: Record<string, string>;
  logger?: boolean;
  ctxTimeoutMs?: number;
  cancelAfterMs?: number;
}

export type GoMode = "call" | "iterate" | "stream" | "raw" | "construct";

export type GoOutcome =
  | { kind: "value"; value: unknown; items?: unknown[]; chunks?: unknown[] }
  | { kind: "error"; error: { className: string; message: string; isSdkError: boolean; status?: number } };

export interface GoCallResult {
  outcome: GoOutcome;
  wire: Exchange[];
  probe: GoProbeResult;
  /** Per-call settings the SDK has no way to take (the call ran without them). */
  perCallMissing: string[];
}

const problemsOf = new WeakMap<RunContext, string[]>();

function specProblems(ctx: RunContext): string[] {
  let list = problemsOf.get(ctx);
  if (!list) {
    list = [];
    problemsOf.set(ctx, list);
  }
  return list;
}

/** The status an error carries: a field named for a status (StatusCode, HTTPStatusCode, Response.StatusCode). */
export function errorStatus(result: GoProbeResult): number | undefined {
  const entry = Object.entries(result.err?.fields ?? {}).find(([name, value]) => /status/i.test(name.split(".").pop() ?? "") && /^\d+$/.test(value));
  return entry ? Number(entry[1]) : undefined;
}


/**
 * One call of an operation through the probe. Mirrors worker.call(opKey, args, mode, extra): mode call,
 * iterate (the SDK's own iterator, or the binding's pager), stream, raw (the success response's status
 * and headers, read from a per-call response option or the response the result carries) and construct
 * (call and never read the result). Throws WirekitError unsupported-mode when the result is no iterator
 * or stream (or raw finds no response), and an Error when the probe cannot build or call the client.
 */
export async function goCall(
  ctx: RunContext,
  ready: GoReady,
  opKey: string,
  args: GoCallArgs,
  mode: GoMode = "call",
  extra: { script?: Script; limit?: number; options?: GoPerCall; client?: GoClientSettings; binding?: GoBinding; pager?: string; deep?: boolean; timing?: boolean } = {},
): Promise<GoCallResult> {
  const binding = extra.binding ?? goBindingFor(ctx.subject, opKey);
  if (!binding) throw new WirekitError("unknown-op", `the manifest has no Go binding for ${opKey}`);
  const server = await ctx.server();
  if (extra.script) server.load(extra.script);
  const before = server.exchanges().length;
  const client = extra.client ?? {};
  const credential = client.apiKey === undefined ? (ctx.subject.hosts?.go?.credentials?.apiKey ?? "bench-canary-go") : client.apiKey;
  const path = args.path ?? {};
  const call: GoProbeCall = {
    id: "call",
    service: binding.service,
    method: binding.method,
    args: binding.pathArgs.map((arg) => {
      const value = path[arg.wire];
      return typeof value === "number" ? value : String(value ?? "");
    }),
    baseUrl: client.baseUrl ?? server.url,
    ...(client.noBaseUrl ? { noBaseUrl: true } : {}),
    ...(credential !== null ? { apiKey: credential } : {}),
    ...(client.keyFunc ? { keyFunc: client.keyFunc } : {}),
    ...(client.maxRetries !== undefined ? { maxRetries: client.maxRetries } : {}),
    ...(client.env ? { env: client.env } : {}),
    ...(client.headers ? { headers: client.headers } : {}),
    ...(client.logger ? { logger: true } : {}),
    ...(client.ctxTimeoutMs ? { ctxTimeoutMs: client.ctxTimeoutMs } : {}),
    ...(client.cancelAfterMs ? { cancelAfterMs: client.cancelAfterMs } : {}),
    mode: mode === "raw" ? "call" : mode,
    ...(mode === "raw" ? { capture: true } : {}),
    ...((extra.pager ?? binding.pager) ? { pager: extra.pager ?? binding.pager } : {}),
    ...(extra.limit !== undefined ? { limit: extra.limit } : {}),
    // The probe compares struct names: "*NewCustomer" in a binding is the struct NewCustomer.
    ...(binding.body?.type ? { bodyType: binding.body.type.replace(/^[*&]+/, "") } : {}),
    ...(binding.params?.type ? { paramsType: binding.params.type.replace(/^[*&]+/, "") } : {}),
    ...(args.query && Object.keys(args.query).length ? { query: args.query } : {}),
    ...(args.headers && Object.keys(args.headers).length ? { callHeaders: args.headers } : {}),
    ...(args.cookies && Object.keys(args.cookies).length ? { cookies: args.cookies } : {}),
    ...(args.body !== undefined ? { body: args.body } : {}),
    ...(extra.options && Object.keys(extra.options).length ? { perCall: extra.options } : {}),
    ...(extra.deep ? { deep: true } : {}),
    ...(extra.timing ? { timing: true } : {}),
  };
  const probed = await goProbe(ctx, ready.mod, ready.scan, [call]);
  const wire = server.exchanges().slice(before);
  if (!probed.results?.[0]) throw new Error(probed.error ?? "the Go probe printed no result");
  const result = probed.results[0];
  if (result.setup) throw new Error(`the Go probe could not call ${binding.service}.${binding.method}: ${result.setup}`);
  recordSpec(ctx, opKey, args, wire);
  if (result.unsupported) throw new WirekitError("unsupported-mode", result.unsupported);
  const perCallMissing = result.perCallMissing ?? [];
  let outcome: GoOutcome;
  if (result.argError) outcome = { kind: "error", error: { className: "HostArgError", isSdkError: false, message: result.argError } };
  else if (result.panic) outcome = { kind: "error", error: { className: "panic", isSdkError: true, message: result.panic } };
  else if (result.err) {
    const status = errorStatus(result);
    outcome = { kind: "error", error: { className: result.err.type.replace(/^\*/, "").replace(/^\w+\./, ""), isSdkError: true, message: result.err.error, ...(status !== undefined ? { status } : {}) } };
  } else if (mode === "iterate") outcome = { kind: "value", value: null, items: result.items ?? [] };
  else if (mode === "stream") outcome = { kind: "value", value: null, chunks: result.items ?? [] };
  else if (mode === "raw") {
    if (!result.response) throw new WirekitError("unsupported-mode", `the SDK exposes no response for ${binding.service}.${binding.method}: no per-call response option, and no result carries the *http.Response or its headers`);
    outcome = { kind: "value", value: { status: result.response.status, headers: result.response.headers, via: result.response.via, data: result.valueJson ?? null } };
  } else outcome = { kind: "value", value: result.accessors ? { value: result.valueJson ?? null, ...result.accessors } : (result.valueJson ?? null) };
  return { outcome, wire, probe: result, perCallMissing };
}

/** The spec check of a call's requests (AUTHORING.md rule 10), on subjects with a spec. */
function recordSpec(ctx: RunContext, opKey: string, args: GoCallArgs, wire: Exchange[]): void {
  const model = ctx.spec();
  if (!model) return;
  const base = opKey.split("#")[0]!;
  if (!model.operations.some((op) => op.key === base)) return;
  const keys = new Set((ctx.subject.manifest?.operations ?? []).map((row) => row.key.split("#")[0]!));
  const expected = specOperationFor(model, opKey, keys);
  const problems = specProblems(ctx);
  if (!expected) {
    const problem = `${base} is not an operation of the spec`;
    if (!problems.includes(problem)) problems.push(problem);
    return;
  }
  for (const exchange of wire) {
    for (const problem of checkRequest(model, expected, exchange.request, { ...(args.query ? { query: args.query } : {}) })) if (!problems.includes(problem)) problems.push(problem);
  }
}

/**
 * Wrap a run() that calls goCall: a request that differs from the spec fails the verdict, as the runner
 * does for ctx.worker() calls (runner.ts specCapped). A fail stands.
 */
export function goRun(run: (ctx: RunContext) => Promise<VerdictDraft>): (ctx: RunContext) => Promise<VerdictDraft> {
  return async (ctx) => {
    const verdict = await run(ctx);
    const problems = problemsOf.get(ctx) ?? [];
    if (problems.length === 0 || verdict.status === "fail") return verdict;
    const more = problems.length > 1 ? ` (and ${problems.length - 1} more)` : "";
    return {
      ...verdict,
      status: "fail",
      note: `spec check: ${problems[0]}${more}; the criterion said ${verdict.status}: ${verdict.note}`,
      evidence: [...verdict.evidence, { kind: "wire", summary: `the requests differ from the spec: ${problems.slice(0, 5).join("; ")}`.slice(0, 600) }],
    };
  };
}

/** The role's ok response with a request-id header, and other small script helpers. */
export function oneStep(match: Script["steps"][number]["match"], respond: Script["steps"][number]["respond"]): Script {
  return { steps: [{ match, respond }] };
}
