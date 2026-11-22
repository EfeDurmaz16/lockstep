// A richer TypeScript probe adapter than support.ts writeProbeAdapter: it can construct the client
// with a function credential, record (and fast-forward) long timers an SDK sets during a call, capture
// console output, report page-object members of a list result, call sibling collect helpers, and dump
// the client's request/response debug state. Each probe is keyed like an operation and bound with
// { kind: "adapter" }. Nothing here names an operation; callers pass ts bindings from the manifest.
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CallArgs, CallOptions, Exchange, OpBinding, Script, WorkerClient } from "../../../src/wirekit/index.js";
import type { RunContext } from "../../core/criterion.js";
import type { Subject } from "../../core/types.js";
import { constructPrelude, optionDialect, tsPackage } from "./support.js";

export type TsBinding = Extract<OpBinding, { kind: "ts" }>;

export interface TsProbe {
  binding: TsBinding;
  /** Call this path instead of binding.path. */
  path?: string[];
  /** Timers longer than this run at once; their asked-for delay is reported. */
  fastForwardMs?: number;
  /** Report every timer of 50 ms to 30 s the SDK sets during the call (its retry waits), unchanged. */
  recordTimers?: boolean;
  /** Capture console output during the call. */
  console?: boolean;
  /** Report page members of the awaited result and of the returned promise. */
  pageApi?: boolean;
  /** Walk the first page walker found (iterPages, pages, byPage) and count its pages. */
  walkPages?: boolean;
  /** Call these sibling helpers on the binding's owner with no arguments and report what they return. */
  helpers?: string[];
  /** Run the call this many times in a row (errors caught) and report how many failed. */
  repeat?: number;
  /** Report JSON.stringify of the error and the client's debug state (members named like last*, request, response). */
  state?: boolean;
  /** Abort the call with an already-aborted signal. */
  abort?: boolean;
  /**
   * The argument index the declarations take request options at (decl.ts optionsIndex). Options go
   * there, with undefined for the optional parameters before it; without it they follow the binding's
   * arguments. stripe-node's retrieve(id, params?, options?) reads a second-argument object as params.
   */
  optionsAt?: number;
}

export interface TsAdapterConfig {
  probes: Record<string, TsProbe>;
  /** The client class export; tsWorker fills it from the manifest. */
  clientExport?: string;
  /** Real paths of the SDK package; a recorded timer must be set from code under one of them. */
  packageDirs?: string[];
  construct?: { clientExport: string; optionName: string; shape: "str" | "credential"; kind: string; tokenPrefix: string };
  /** The SDK's name for the retry-count request option (support.ts optionDialect); tsWorker fills it. */
  retries?: string;
}

export interface TsReport {
  ok: boolean;
  value?: unknown;
  name?: string;
  chain?: string[];
  message?: string;
  errorJson?: string;
  /** JSON.stringify(error) alone. */
  stringified?: string;
  status?: number;
  requestId?: string;
  retryable?: boolean;
  code?: string;
  timers?: number[];
  console?: string[];
  pageApi?: Record<string, boolean>;
  pages?: number;
  helpers?: Record<string, { ok: boolean; count?: number; name?: string; message?: string }>;
  failures?: number;
  state?: string;
  ms?: number;
}

const SOURCE = String.raw`// bench ts-sdk probe adapter (written by bench/criteria/ts-sdk/probe.ts)
__PRELUDE__
const CONFIG = JSON.parse(__CONFIG__);
let counter = 0;
function nextToken() {
  counter += 1;
  const token = CONFIG.construct.tokenPrefix + counter;
  return CONFIG.construct.shape === "credential" ? { kind: CONFIG.construct.kind, token, value: token } : token;
}
export function construct(ctx) {
  // Built as the subject is built (support.ts constructPrelude): an exemplar's own adapter, or the client export.
  if (!CONFIG.construct) return benchConstruct(ctx);
  if (BENCH_SUBJECT && typeof BENCH_SUBJECT.construct === "function") return benchConstruct({ ...ctx, credentials: { [CONFIG.construct.optionName]: () => nextToken() } });
  const Client = ctx.module[CONFIG.construct.clientExport];
  return new Client({ baseUrl: ctx.baseUrl, ...(ctx.options ?? {}), [CONFIG.construct.optionName]: () => nextToken() });
}
function chainOf(error) {
  const chain = [];
  let proto = error === null || error === undefined ? undefined : Object.getPrototypeOf(error);
  while (proto && proto !== Object.prototype) {
    chain.push(proto.constructor && proto.constructor.name ? proto.constructor.name : "?");
    proto = Object.getPrototypeOf(proto);
  }
  return chain;
}
function safeJson(value, depth = 6) {
  const seen = new WeakSet();
  const walk = (node, level) => {
    if (node === null || typeof node !== "object") return typeof node === "function" ? undefined : typeof node === "bigint" ? String(node) : node;
    if (seen.has(node) || level > depth) return "[seen]";
    seen.add(node);
    if (Array.isArray(node)) return node.slice(0, 50).map((item) => walk(item, level + 1));
    const out = {};
    for (const key of Object.keys(node).slice(0, 100)) out[key] = walk(node[key], level + 1);
    return out;
  };
  try { return JSON.stringify(walk(value, 0)); } catch (error) { return "<unserializable " + String(error) + ">"; }
}
function describeError(error) {
  let errorJson;
  try { errorJson = JSON.stringify(error); } catch { errorJson = undefined; }
  return {
    ok: false,
    name: error && error.constructor ? error.constructor.name : typeof error,
    chain: chainOf(error),
    message: String(error && error.message !== undefined ? error.message : error).slice(0, 2000),
    errorJson: (errorJson ?? "") + " " + safeJson(error),
    stringified: errorJson,
    status: error ? (error.status ?? error.statusCode) : undefined,
    requestId: error ? (error.requestId ?? error.requestID ?? error.request_id) : undefined,
    retryable: error && typeof error.retryable === "boolean" ? error.retryable : undefined,
    code: error && typeof error.code === "string" ? error.code : undefined,
  };
}
function argsOf(binding, args) {
  return binding.args.map((slot) => slot.slot === "path" ? args.path[slot.name] : args[slot.slot]);
}
function requestOptions(options, probe) {
  const opts = {};
  if (options && options.timeoutMs !== undefined) opts.timeout = options.timeoutMs;
  if (options && options.maxRetries !== undefined) opts[CONFIG.retries ?? "maxRetries"] = options.maxRetries;
  if (options && options.headers !== undefined) opts.headers = options.headers;
  if (options && options.idempotencyKey !== undefined) opts.idempotencyKey = options.idempotencyKey;
  if (probe.abort) { const controller = new AbortController(); controller.abort(); opts.signal = controller.signal; }
  return opts;
}
function resolve(root, path) {
  let owner;
  let fn = root;
  for (const key of path) { owner = fn; fn = fn == null ? undefined : fn[key]; }
  return { owner, fn };
}
const PAGE_MEMBERS = ["hasNextPage", "getNextPage", "nextPage", "iterPages", "pages", "byPage", "nextPageToken", "nextCursor", "nextPageInfo", "toArray", "autoPagingToArray"];
async function countPages(walker, cap) {
  let pages = 0;
  for await (const page of walker) { void page; pages += 1; if (pages >= cap) break; }
  return pages;
}
async function withHooks(probe, run) {
  const realTimeout = globalThis.setTimeout;
  const timers = [];
  const lines = [];
  const realConsole = {};
  if (probe.fastForwardMs || probe.recordTimers) {
    globalThis.setTimeout = function (fn, ms, ...rest) {
      if (probe.fastForwardMs && typeof ms === "number" && ms > probe.fastForwardMs) { timers.push(ms); ms = 0; }
      else if (probe.recordTimers && typeof ms === "number" && ms >= 50 && ms <= 30000) {
        // Only the SDK's own timers: the runtime's fetch keeps tick timers of its own.
        const stack = String(new Error().stack ?? "");
        if (!CONFIG.packageDirs || CONFIG.packageDirs.some((dir) => stack.includes(dir))) timers.push(Math.round(ms));
      }
      return realTimeout(fn, ms, ...rest);
    };
  }
  if (probe.console) {
    for (const level of ["log", "info", "warn", "error", "debug", "trace"]) {
      realConsole[level] = console[level];
      console[level] = (...parts) => { lines.push(level + " " + parts.map((part) => typeof part === "string" ? part : safeJson(part, 2)).join(" ").slice(0, 400)); };
    }
  }
  try {
    return { result: await run(), timers, lines };
  } finally {
    if (probe.fastForwardMs || probe.recordTimers) globalThis.setTimeout = realTimeout;
    if (probe.console) for (const [level, fn] of Object.entries(realConsole)) console[level] = fn;
  }
}
function debugState(client) {
  const out = {};
  for (const key of Object.keys(client ?? {})) if (/last|request|response|debug|trace|history/i.test(key)) out[key] = client[key];
  return safeJson(out);
}
export async function invoke(ctx) {
  const probe = CONFIG.probes[ctx.opKey];
  if (!probe) throw new Error("no probe for " + ctx.opKey);
  const { owner, fn } = resolve(ctx.client, probe.path ?? probe.binding.path);
  if (typeof fn !== "function") return { ok: false, name: "NotAFunction", message: (probe.path ?? probe.binding.path).join(".") + " does not resolve" };
  const args = argsOf(probe.binding, ctx.args);
  const opts = requestOptions(ctx.options, probe);
  const placed = () => {
    if (!Object.keys(opts).length) return args;
    if (typeof probe.optionsAt !== "number" || probe.optionsAt < args.length) return [...args, opts];
    const out = [...args];
    while (out.length < probe.optionsAt) out.push(undefined);
    return [...out, opts];
  };
  const call = () => fn.apply(owner, placed());
  const started = Date.now();
  const { result, timers, lines } = await withHooks(probe, async () => {
    if (probe.repeat) {
      let failures = 0;
      for (let index = 0; index < probe.repeat; index += 1) { try { await call(); } catch { failures += 1; } }
      return { ok: true, failures };
    }
    if (probe.helpers) {
      const helpers = {};
      for (const name of probe.helpers) {
        const helper = owner ? owner[name] : undefined;
        if (typeof helper !== "function") continue;
        try {
          const value = await helper.apply(owner, args.length ? [...args] : []);
          helpers[name] = { ok: true, count: Array.isArray(value) ? value.length : undefined };
        } catch (error) {
          helpers[name] = { ok: false, name: error && error.constructor ? error.constructor.name : typeof error, message: String(error && error.message).slice(0, 200) };
        }
      }
      const promised = call();
      for (const name of ["toArray", "autoPagingToArray", "collect"]) {
        if (promised && typeof promised[name] === "function") {
          try {
            const value = await promised[name]();
            helpers["list()." + name] = { ok: true, count: Array.isArray(value) ? value.length : undefined };
          } catch (error) {
            helpers["list()." + name] = { ok: false, name: error && error.constructor ? error.constructor.name : typeof error, message: String(error && error.message).slice(0, 200) };
          }
        }
      }
      if (promised && typeof promised.then === "function") await Promise.resolve(promised).catch(() => undefined);
      return { ok: true, helpers };
    }
    try {
      const promised = call();
      const value = await promised;
      const report = { ok: true, value: JSON.parse(safeJson(value)) };
      if (probe.pageApi) {
        const api = {};
        for (const name of PAGE_MEMBERS) api[name] = Boolean((value && value[name] !== undefined) || (promised && promised[name] !== undefined));
        report.pageApi = api;
        if (value && typeof value.hasNextPage === "function") { try { api.hasNextPageTrue = Boolean(await value.hasNextPage()); } catch { api.hasNextPageTrue = false; } }
        if (value && typeof value.getNextPage === "function") { try { const next = await value.getNextPage(); api.getNextPageWorks = JSON.stringify(next ?? null).includes("item-1-0"); } catch { api.getNextPageWorks = false; } }
      }
      if (probe.walkPages) {
        for (const holder of [call(), value]) {
          const walker = ["iterPages", "pages", "byPage"].map((name) => holder && typeof holder[name] === "function" ? holder[name].call(holder) : undefined).find((candidate) => candidate && (candidate[Symbol.asyncIterator] || candidate[Symbol.iterator]));
          if (walker) { report.pages = await countPages(walker, 20); break; }
        }
      }
      if (probe.state) report.state = debugState(ctx.client);
      return report;
    } catch (error) {
      const report = describeError(error);
      if (probe.state) report.state = debugState(ctx.client);
      return report;
    }
  });
  return { ...result, timers, console: lines, ms: Date.now() - started };
}
`;

export function writeTsAdapter(scratch: string, config: TsAdapterConfig, prelude = "const BENCH_SUBJECT = undefined;\nfunction benchConstruct(ctx) { const Client = Object.values(ctx.module).find((value) => typeof value === \"function\" && /Client$/.test(value.name)) ?? ctx.module.default; return new Client({ baseUrl: ctx.baseUrl, ...ctx.credentials, ...(ctx.options ?? {}) }); }\n"): string {
  const path = join(scratch, `ts-probe-${Math.random().toString(16).slice(2, 8)}.mjs`);
  writeFileSync(path, SOURCE.replace("__PRELUDE__", () => prelude).replace("__CONFIG__", () => JSON.stringify(JSON.stringify(config))));
  return path;
}

/** The manifest's ts binding of an operation. */
export function tsBinding(subject: Subject, opKey: string): TsBinding | undefined {
  const binding = subject.manifest?.operations.find((row) => row.key === opKey)?.ts;
  return binding?.kind === "ts" ? binding : undefined;
}

/** A TS host with the probe adapter and the manifest's own bindings. */
export async function tsWorker(ctx: RunContext, config: TsAdapterConfig, overrides: { credentials?: Record<string, string>; env?: Record<string, string | null>; options?: Record<string, unknown> } = {}): Promise<WorkerClient> {
  const pkg = tsPackage(ctx.subject);
  const dirs = pkg ? [...new Set([pkg.dir, realpathSync(pkg.dir)])] : undefined;
  const adapter = writeTsAdapter(ctx.scratch, { ...(pkg ? { clientExport: pkg.clientExport } : {}), ...(dirs ? { packageDirs: dirs } : {}), retries: optionDialect(ctx.subject).retries, ...config }, constructPrelude(ctx.subject));
  const bindings: Record<string, OpBinding> = {};
  for (const row of ctx.subject.manifest?.operations ?? []) if (row.ts) bindings[row.key] = row.ts;
  for (const key of Object.keys(config.probes)) bindings[key] = { kind: "adapter" };
  return ctx.worker("ts", {
    adapter,
    bindings,
    ...(overrides.credentials ? { credentials: overrides.credentials } : {}),
    ...(overrides.env ? { env: overrides.env } : {}),
    ...(overrides.options ? { client: { ...(pkg ? { export: pkg.clientExport } : {}), options: overrides.options } } : {}),
  });
}

export async function tsProbe(worker: WorkerClient, key: string, args: CallArgs, extra: { script?: Script; options?: CallOptions } = {}): Promise<{ report?: TsReport; wire: Exchange[]; failure?: string }> {
  const result = await worker.call(key, args, "call", { ...(extra.script ? { script: extra.script } : {}), ...(extra.options ? { options: extra.options } : {}) });
  if (result.outcome.kind === "error") return { wire: result.wire, failure: `${result.outcome.error.className}: ${result.outcome.error.message.slice(0, 300)}` };
  return { report: result.outcome.value as TsReport, wire: result.wire };
}

/** Gaps in ms between consecutive requests. */
export function gapsMs(wire: Exchange[]): number[] {
  return wire.slice(1).map((exchange, index) => Math.round(exchange.startedMs - wire[index]!.startedMs));
}
