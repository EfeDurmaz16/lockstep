// Shared probes for the docs rows that judge every shipped SDK: which SDK targets a subject ships, a
// TypeScript probe adapter that reports what a call did (the error object as a caller sees it, the raw
// response, log lines, a client built with no arguments), and readers over the subject's docs tree.
// The adapter keeps the subject's own client construction: when the subject ships an adapter (an
// exemplar whose constructor is not `new Client({ baseUrl })`), construct() is delegated to it.
// Nothing here names an operation or a generator; callers pass role bindings and manifest rows.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { CallArgs, CallOptions, OpBinding, Respond, Script, WorkerClient, WorkerTarget } from "../../../src/wirekit/index.js";
import type { OwnedRunContext } from "../../core/context.js";
import type { ApplyContext, RunContext } from "../../core/criterion.js";
import { listFiles } from "../../core/paths.js";
import type { RoleBinding } from "../../core/roles.js";
import type { Subject } from "../../core/types.js";
import { tsPackage } from "./support.js";

export type SdkTarget = "ts" | "python" | "go";
export const SDK_TARGETS: readonly SdkTarget[] = ["ts", "python", "go"];
export type TsBinding = Extract<OpBinding, { kind: "ts" }>;

/** The SDK targets this subject ships. */
export function sdkTargets(ctx: ApplyContext): SdkTarget[] {
  return SDK_TARGETS.filter((target) => ctx.has(target));
}

/** The manifest binding of an operation on one surface. */
export function bindingFor(subject: Subject, opKey: string, surface: "ts" | "python" | "go" | "cli" | "mcp"): OpBinding | undefined {
  const row = subject.manifest?.operations.find((candidate) => candidate.key === opKey);
  return row ? ((row as unknown as Record<string, OpBinding | undefined>)[surface] ?? undefined) : undefined;
}

export function tsBinding(subject: Subject, opKey: string): TsBinding | undefined {
  const binding = bindingFor(subject, opKey, "ts");
  return binding?.kind === "ts" ? binding : undefined;
}

/** A worker, or why it did not start (toolchain-missing marks a missing interpreter). */
export async function tryWorker(ctx: RunContext, target: WorkerTarget, overrides: Parameters<RunContext["worker"]>[1] = {}): Promise<WorkerClient | { error: string }> {
  try {
    return await ctx.worker(target, overrides);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { error: message.split("\n")[0]!.slice(0, 300) };
  }
}

export const LABEL: Record<SdkTarget, string> = { ts: "TypeScript", python: "Python", go: "Go" };

/** The credential option names the host passes for a target (the SDK's own names for an exemplar). */
export function credentialOptions(ctx: RunContext, target: WorkerTarget): string[] {
  try {
    return Object.keys((ctx as OwnedRunContext).loadSpec(target).credentials ?? {});
  } catch {
    return [];
  }
}

/** The env names a surface reads its credential and base URL from, as the manifest declares them. */
export function envNames(subject: Subject, surface: "ts" | "python" | "go" | "cli" | "mcp"): { credential?: string; baseUrl?: string } {
  const env = subject.manifest?.env as Record<string, { credential?: string; baseUrl?: string } | undefined> | undefined;
  const own = env?.[surface];
  const any = Object.values(env ?? {}).find((entry) => entry?.credential);
  return { ...(own?.credential ?? any?.credential ? { credential: (own?.credential ?? any?.credential)! } : {}), ...(own?.baseUrl ?? any?.baseUrl ? { baseUrl: (own?.baseUrl ?? any?.baseUrl)! } : {}) };
}

/** A copy of a respond with these headers set (and the other request-id headers dropped). */
export function withHeaders(respond: Respond, set: Record<string, string>, drop: readonly string[] = []): Respond {
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(respond.headers ?? {})) if (!drop.includes(name.toLowerCase())) headers[name] = value;
  return { ...respond, headers: { ...headers, ...set } };
}

/** The JSON body of a respond, when it has one. */
export function jsonBody(respond: Respond): unknown {
  return respond.body && "json" in respond.body ? respond.body.json : undefined;
}

export function scriptOf(role: RoleBinding, respond: Respond[]): Script {
  return { steps: [{ match: role.match, respond }] };
}

// ---------------------------------------------------------------------------------------------
// TypeScript probe adapter

export type TsProbe =
  /** Call the binding on the host's client; report the value or the error as a caller sees it. */
  | { kind: "call"; binding: TsBinding; abort?: boolean; withResponse?: boolean }
  /** Build a fresh client with no arguments at all (`new Client()`), then call the binding. */
  | { kind: "bare"; binding: TsBinding }
  /** Set env (before construction) and extra constructor options, capture console output, call. */
  | { kind: "logs"; binding: TsBinding; env?: Record<string, string>; options?: Record<string, unknown>; injectLogger?: string }
  /** N concurrent calls through withResponse(), each reporting the request id it saw. */
  | { kind: "concurrent"; binding: TsBinding; n: number }
  /** A fresh client with a counting fetch (constructor option `fetch`); report what the fetch saw. */
  | { kind: "fetch"; binding: TsBinding }
  /** A clone through withOptions / with_options with a default header; call on clone and original. */
  | { kind: "clone"; binding: TsBinding; header: [string, string] }
  /** The client and module surface: exported class names, their prototype chains, client keys. */
  | { kind: "surface" };

export interface TsErrorReport {
  name?: string;
  chain?: string[];
  status?: number;
  code?: unknown;
  requestId?: string;
  message?: string;
  string?: string;
  inspect?: string;
  json?: string;
  keys?: string[];
  /** Own and prototype getter values of the error rendered as text, for a search. */
  fields?: Record<string, string>;
  hasHeaders?: boolean;
  hasBody?: boolean;
}

export interface TsProbeReport extends TsErrorReport {
  ok: boolean;
  phase?: "construct" | "call";
  value?: unknown;
  logs?: string[];
  raw?: { requestId?: string; headerId?: string; status?: number };
  ids?: Array<{ requestId?: string; headerId?: string; error?: string; via?: string }>;
  fetchCalls?: Array<{ url: string; method: string; headers: Record<string, string> }>;
  fetchHonored?: boolean;
  cloneMethod?: string;
  exports?: Array<{ name: string; chain: string[] }>;
  clientKeys?: string[];
}

const TS_ADAPTER = String.raw`// bench docs probe adapter (bench/criteria/docs/probe.ts)
import { inspect } from "node:util";
const PROBES = __PROBES__;
const OWN = __OWN__;
const CLIENT_EXPORT = __EXPORT__;
let own;
let made;
const isClass = (value) => typeof value === "function" && typeof value.prototype === "object";
function pickClass(mod) {
  if (CLIENT_EXPORT && isClass(mod[CLIENT_EXPORT])) return mod[CLIENT_EXPORT];
  const named = Object.entries(mod).find(([key, value]) => key.endsWith("Client") && isClass(value));
  if (named) return named[1];
  if (isClass(mod.default)) return mod.default;
  throw new Error("no client class in the module");
}
export async function construct(ctx) {
  made = ctx;
  if (OWN) {
    own = await import(OWN);
    if (typeof own.construct === "function") return own.construct(ctx);
  }
  const Client = pickClass(ctx.module);
  return new Client({ baseUrl: ctx.baseUrl, ...ctx.credentials, ...(ctx.options ?? {}) });
}
async function fresh(extra) {
  const options = { ...(made.options ?? {}), ...(extra ?? {}) };
  if (own && typeof own.construct === "function") return own.construct({ ...made, options });
  const Client = pickClass(made.module);
  return new Client({ baseUrl: made.baseUrl, ...made.credentials, ...options });
}
function chainOf(value) {
  const chain = [];
  let proto = value === null || value === undefined ? undefined : Object.getPrototypeOf(value);
  while (proto && proto !== Object.prototype && proto !== Function.prototype) {
    chain.push(proto.constructor && proto.constructor.name ? proto.constructor.name : "?");
    proto = Object.getPrototypeOf(proto);
  }
  return chain;
}
function text(value) {
  try { return typeof value === "string" ? value : JSON.stringify(value); } catch { return String(value); }
}
function safe(value) {
  try { return JSON.parse(JSON.stringify(value ?? null)); } catch { return String(value); }
}
function errorReport(error) {
  const out = { ok: false, phase: "call" };
  if (error === null || typeof error !== "object") { out.name = typeof error; out.message = String(error); out.string = String(error); return out; }
  out.name = error.constructor && error.constructor.name ? error.constructor.name : "Object";
  out.chain = chainOf(error);
  out.status = error.status ?? error.statusCode;
  out.code = error.code;
  out.requestId = error.requestId ?? error.requestID ?? error.request_id;
  out.message = String(error.message ?? "");
  try { out.string = String(error); } catch (e) { out.string = "<String() threw " + e + ">"; }
  try { out.inspect = inspect(error, { depth: 4, showHidden: false }); } catch (e) { out.inspect = "<inspect threw>"; }
  try { out.json = JSON.stringify(error); } catch (e) { out.json = "<JSON threw>"; }
  out.keys = Object.keys(error);
  const fields = {};
  const seen = new Set();
  let proto = error;
  while (proto && proto !== Object.prototype && proto !== Error.prototype) {
    for (const key of Object.getOwnPropertyNames(proto)) {
      if (seen.has(key) || key === "constructor" || key === "stack") continue;
      seen.add(key);
      try { const value = error[key]; if (typeof value !== "function") fields[key] = text(value).slice(0, 2000); } catch {}
    }
    proto = Object.getPrototypeOf(proto);
  }
  out.fields = fields;
  out.hasHeaders = Boolean(error.headers ?? error.responseHeaders ?? (error.response && error.response.headers));
  out.hasBody = error.body !== undefined || error.error !== undefined || error.raw !== undefined || error.data !== undefined;
  return out;
}
function resolve(root, path) {
  let owner;
  let fn = root;
  for (const key of path) { owner = fn; fn = fn == null ? undefined : fn[key]; }
  return typeof fn === "function" ? fn.bind(owner) : undefined;
}
function argsOf(binding, args) {
  return binding.args.map((slot) => (slot.slot === "path" ? args.path[slot.name] : args[slot.slot]));
}
function requestOptions(options, extra) {
  const out = { ...(extra ?? {}) };
  if (options && options.timeoutMs !== undefined) out.timeout = options.timeoutMs;
  if (options && options.maxRetries !== undefined) out.maxRetries = options.maxRetries;
  if (options && options.headers !== undefined) out.headers = options.headers;
  if (options && options.idempotencyKey !== undefined) out.idempotencyKey = options.idempotencyKey;
  return Object.keys(out).length ? [out] : [];
}
const CONSOLE = ["log", "info", "warn", "error", "debug", "trace"];
async function capture(run) {
  const lines = [];
  const saved = {};
  for (const name of CONSOLE) { saved[name] = console[name]; console[name] = (...args) => lines.push(args.map((arg) => (typeof arg === "string" ? arg : inspect(arg, { depth: 4 }))).join(" ")); }
  const write = process.stderr.write;
  process.stderr.write = (chunk, ...rest) => { lines.push(String(chunk)); const cb = rest.find((r) => typeof r === "function"); if (cb) cb(); return true; };
  try { return { result: await run(), lines }; }
  finally { for (const name of CONSOLE) console[name] = saved[name]; process.stderr.write = write; }
}
async function callOn(client, probe, args, options, extra) {
  const fn = resolve(client, probe.binding.path);
  if (!fn) return { ok: false, phase: "call", name: "NotAFunction", message: "binding " + probe.binding.path.join(".") + " does not resolve" };
  try {
    const value = await fn(...argsOf(probe.binding, args), ...requestOptions(options, extra));
    return { ok: true, value: safe(value) };
  } catch (error) {
    return errorReport(error);
  }
}
const HEADER_IDS = ["x-request-id", "request-id", "x-amzn-requestid", "cf-ray"];
export async function invoke(ctx) {
  const probe = PROBES[ctx.opKey];
  if (!probe) throw new Error("no probe for " + ctx.opKey);
  if (probe.kind === "surface") {
    const mod = made.module;
    // Exported classes, and one level into exported namespaces and static members (Stripe.errors.StripeError, OpenAI.APIError).
    const seen = new Set();
    const exports = [];
    const add = (name, value) => { if (isClass(value) && !seen.has(value)) { seen.add(value); exports.push({ name: value.name || name, chain: chainOf(value.prototype) }); } };
    for (const [name, value] of Object.entries(mod)) add(name, value);
    for (const value of Object.values(mod)) {
      if (!value || (typeof value !== "object" && typeof value !== "function")) continue;
      for (const key of Object.getOwnPropertyNames(value)) {
        if (key === "prototype" || key === "caller" || key === "arguments") continue;
        let inner;
        try { inner = value[key]; } catch { continue; }
        add(key, inner);
        if (inner && typeof inner === "object" && /error/i.test(key)) for (const [deep, item] of Object.entries(inner)) add(deep, item);
      }
    }
    return { ok: true, exports, clientKeys: Object.keys(ctx.client ?? {}) };
  }
  if (probe.kind === "call") {
    if (!probe.withResponse) {
      const extra = {};
      if (probe.abort) { const controller = new AbortController(); controller.abort(); extra.signal = controller.signal; }
      return callOn(ctx.client, probe, ctx.args, ctx.options, extra);
    }
    const fn = resolve(ctx.client, probe.binding.path);
    if (!fn) return { ok: false, name: "NotAFunction", message: "binding does not resolve" };
    try {
      const promise = fn(...argsOf(probe.binding, ctx.args), ...requestOptions(ctx.options));
      if (typeof promise.withResponse === "function") {
        const got = await promise.withResponse();
        const headers = got.response && got.response.headers;
        const headerId = headers ? HEADER_IDS.map((name) => headers.get(name)).find(Boolean) ?? undefined : undefined;
        return { ok: true, value: safe(got.data), raw: { requestId: got.request_id ?? got.requestId ?? got.requestID, headerId, status: got.response && got.response.status } };
      }
      if (typeof promise.asResponse === "function") {
        const response = await promise.asResponse();
        const headerId = HEADER_IDS.map((name) => response.headers.get(name)).find(Boolean) ?? undefined;
        return { ok: true, raw: { headerId, status: response.status } };
      }
      await promise;
      return { ok: true, raw: {} };
    } catch (error) { return errorReport(error); }
  }
  if (probe.kind === "bare") {
    let client;
    try {
      const Client = pickClass(made.module);
      client = own && typeof own.construct === "function" ? await own.construct({ ...made, baseUrl: undefined, credentials: {} }) : new Client();
    } catch (error) {
      const report = errorReport(error);
      report.phase = "construct";
      return report;
    }
    return callOn(client, probe, ctx.args, ctx.options);
  }
  if (probe.kind === "logs") {
    const saved = {};
    for (const [name, value] of Object.entries(probe.env ?? {})) { saved[name] = process.env[name]; process.env[name] = value; }
    const injected = [];
    const options = { ...(probe.options ?? {}) };
    if (probe.injectLogger) {
      const sink = (level) => (...args) => injected.push(level + " " + args.map((arg) => (typeof arg === "string" ? arg : inspect(arg, { depth: 4 }))).join(" "));
      options[probe.injectLogger] = { debug: sink("debug"), info: sink("info"), warn: sink("warn"), error: sink("error"), log: sink("log"), trace: sink("trace") };
    }
    try {
      const { result, lines } = await capture(async () => {
        let client;
        try { client = await fresh(options); } catch (error) { const report = errorReport(error); report.phase = "construct"; return report; }
        return callOn(client, probe, ctx.args, ctx.options);
      });
      return { ...result, logs: [...lines, ...injected] };
    } finally {
      for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    }
  }
  if (probe.kind === "concurrent") {
    const fn = resolve(ctx.client, probe.binding.path);
    if (!fn) return { ok: false, name: "NotAFunction", message: "binding does not resolve" };
    const one = async () => {
      try {
        const promise = fn(...argsOf(probe.binding, ctx.args), ...requestOptions(ctx.options));
        if (typeof promise.withResponse !== "function") {
          // No withResponse(): the raw response may ride on the result itself (stripe-node lastResponse, openai _request_id).
          const value = await promise;
          const raw = value && typeof value === "object" ? (value.lastResponse ?? value.$response ?? value._response) : undefined;
          const headers = raw && (raw.headers ?? (raw.response && raw.response.headers));
          const read = (name) => (headers ? (typeof headers.get === "function" ? headers.get(name) : headers[name] ?? headers[name.toLowerCase()]) : undefined);
          const headerId = HEADER_IDS.map(read).find(Boolean) ?? undefined;
          const requestId = value && typeof value === "object" ? (value._request_id ?? (raw && (raw.requestId ?? raw.request_id))) : undefined;
          if (!headerId && !requestId) return { error: "no withResponse() and no raw response on the result" };
          return { requestId, headerId: headerId ?? requestId, via: "result" };
        }
        const got = await promise.withResponse();
        const headers = got.response && got.response.headers;
        return { requestId: got.request_id ?? got.requestId ?? got.requestID, headerId: headers ? HEADER_IDS.map((name) => headers.get(name)).find(Boolean) ?? undefined : undefined, via: "withResponse()" };
      } catch (error) { return { error: String(error && error.message || error).slice(0, 200) }; }
    };
    const ids = await Promise.all(Array.from({ length: probe.n }, one));
    return { ok: true, ids };
  }
  if (probe.kind === "fetch") {
    const calls = [];
    const counting = async (input, init) => {
      const request = new Request(input, init);
      const headers = {};
      request.headers.forEach((value, name) => { headers[name] = name === "authorization" ? "<redacted>" : value; });
      calls.push({ url: request.url, method: request.method, headers });
      return fetch(input, init);
    };
    let client;
    try { client = await fresh({ fetch: counting }); } catch (error) { const report = errorReport(error); report.phase = "construct"; return report; }
    const result = await callOn(client, probe, ctx.args, ctx.options);
    return { ...result, fetchCalls: calls, fetchHonored: calls.length > 0 };
  }
  if (probe.kind === "clone") {
    const method = ["withOptions", "withConfig", "with_options", "copy"].find((name) => typeof ctx.client[name] === "function");
    if (!method) return { ok: false, name: "NoClone", message: "the client has no withOptions, withConfig or copy method" };
    let clone;
    try { clone = await ctx.client[method]({ defaultHeaders: { [probe.header[0]]: probe.header[1] }, headers: { [probe.header[0]]: probe.header[1] } }); }
    catch (error) { const report = errorReport(error); report.cloneMethod = method; return report; }
    const result = await callOn(clone, probe, ctx.args, ctx.options);
    return { ...result, cloneMethod: method };
  }
  throw new Error("unknown probe kind " + probe.kind);
}
`;

/** Write the TS probe adapter for these probes; returns its path. */
export function writeTsProbe(ctx: RunContext, probes: Record<string, TsProbe>): string {
  const ownAdapter = ctx.subject.hosts?.ts?.adapter;
  const clientExport = ctx.subject.hosts?.ts?.client?.export ?? ctx.subject.manifest?.packages.ts?.clientExport ?? null;
  const path = join(ctx.scratch, `docs-ts-probe-${Math.random().toString(16).slice(2, 8)}.mjs`);
  writeFileSync(
    path,
    TS_ADAPTER.replace("__PROBES__", () => JSON.stringify(probes))
      .replace("__OWN__", () => JSON.stringify(ownAdapter ? pathToFileURL(ownAdapter).href : null))
      .replace("__EXPORT__", () => JSON.stringify(clientExport)),
  );
  return path;
}

/** A TS host with the probe adapter and every probe bound (manifest bindings kept). */
export async function tsProbeWorker(ctx: RunContext, probes: Record<string, TsProbe>, overrides: { env?: Record<string, string | null>; credentials?: Record<string, string> } = {}): Promise<WorkerClient | { error: string }> {
  const adapter = writeTsProbe(ctx, probes);
  const bindings: Record<string, OpBinding> = {};
  for (const row of ctx.subject.manifest?.operations ?? []) if (row.ts) bindings[row.key] = row.ts;
  for (const key of Object.keys(probes)) bindings[key] = { kind: "adapter" };
  return tryWorker(ctx, "ts", { adapter, bindings, ...(overrides.env ? { env: overrides.env } : {}), ...(overrides.credentials ? { credentials: overrides.credentials } : {}) });
}

/** Run one TS probe; its report and the wire, or the host's failure. */
export async function tsProbe(worker: WorkerClient, key: string, args: Partial<CallArgs>, extra: { script?: Script; options?: CallOptions } = {}): Promise<{ report?: TsProbeReport; wire: import("../../../src/wirekit/index.js").Exchange[]; failure?: string }> {
  const result = await worker.call(key, args, "call", { ...(extra.script ? { script: extra.script } : {}), ...(extra.options ? { options: extra.options } : {}) });
  if (result.outcome.kind === "error") return { wire: result.wire, failure: `${result.outcome.error.className}: ${result.outcome.error.message.slice(0, 300)}` };
  const report = result.outcome.value as TsProbeReport | null;
  if (!report || typeof report !== "object") return { wire: result.wire, failure: "the probe returned nothing" };
  return { report, wire: result.wire };
}

// ---------------------------------------------------------------------------------------------
// Docs tree readers

/** The dir that holds the subject's user docs: its root, or the one child dir with a README (an npm tarball's package/). */
export function docRoot(root: string): string {
  if (listFiles(root, (rel) => rel.includes("/")).some((file) => /^readme(\.md)?$/i.test(file))) return root;
  for (const name of ["package", "src"]) if (existsSync(join(root, name, "README.md"))) return join(root, name);
  return root;
}

export function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * The metadata file of a built Python distribution under the root (a wheel's *.dist-info/METADATA, an
 * sdist's PKG-INFO): its headers and its body, the long description PyPI shows as the README.
 */
export function distMetadata(root: string): { file: string; headers: string; body: string } | undefined {
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return undefined;
  }
  const candidates = [...names.filter((name) => name.endsWith(".dist-info")).map((name) => join(root, name, "METADATA")), join(root, "PKG-INFO")];
  const file = candidates.find((path) => existsSync(path));
  if (!file) return undefined;
  const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const split = text.indexOf("\n\n");
  return { file, headers: split === -1 ? text : text.slice(0, split), body: split === -1 ? "" : text.slice(split + 2) };
}

/**
 * The README of the docs root; for a built Python distribution with no README file, the markdown long
 * description in its metadata (what the package index shows as the README).
 */
export function readmeOf(root: string): { file: string; text: string } | undefined {
  const dir = docRoot(root);
  const name = listFiles(dir, (rel) => rel.includes("/")).find((file) => /^readme\.md$/i.test(file));
  if (name) return { file: join(dir, name), text: readFileSync(join(dir, name), "utf8") };
  const meta = distMetadata(root);
  if (meta && /^Description-Content-Type:\s*text\/markdown/im.test(meta.headers) && meta.body.trim()) return { file: meta.file, text: meta.body };
  return undefined;
}

/** Whether the subject carries its source repository: a kit is its own repository; a published package carries none. */
export function carriesRepo(subject: Subject): boolean {
  if (subject.kind !== "exemplar") return true;
  const dir = docRoot(subject.root);
  return [".git", ".github", ".gitlab-ci.yml", ".circleci"].some((name) => existsSync(join(subject.root, name)) || existsSync(join(dir, name)));
}

/** Why a row about the source repository cannot be judged on a published package. */
export const REPO_SCOPE = "the subject is the published package; this part of the row is about its source repository, which the exemplar lock does not pin (pin the repo commit beside the package)";
/** Why a row about the docs site cannot be judged on an exemplar that ships no such page. */
export const DOCS_SCOPE = "the subject is a published SDK whose docs site is not pinned, and the package and repository ship no such page";

const SKIP_DIRS = /(^|\/)(node_modules|\.git|dist|build|vendor|_vendor|ecosystem-tests|\.venv|venv|__pycache__)(\/|$)/;

/** Markdown files under the docs root (relative paths), outside build and vendored dirs. */
export function markdownFiles(root: string): string[] {
  const dir = docRoot(root);
  return listFiles(dir, (rel) => SKIP_DIRS.test(rel)).filter((file) => /\.(md|mdx)$/i.test(file));
}

export interface Heading {
  level: number;
  text: string;
  line: number;
}

/** ATX headings outside fenced code. */
export function headingsOf(markdown: string): Heading[] {
  const out: Heading[] = [];
  let fenced = false;
  for (const [index, line] of markdown.split("\n").entries()) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) continue;
    const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (match) out.push({ level: match[1]!.length, text: match[2]!.replace(/[`*_]/g, "").trim(), line: index + 1 });
  }
  return out;
}

/** The text of the section a heading opens, up to the next heading of the same or a higher level. */
export function sectionText(markdown: string, heading: Heading): string {
  const lines = markdown.split("\n");
  const rest = headingsOf(markdown).find((other) => other.line > heading.line && other.level <= heading.level);
  return lines.slice(heading.line, rest ? rest.line - 1 : undefined).join("\n");
}

/** The TypeScript package entry and client class, when the subject ships one. */
export function tsEntry(subject: Subject): { entry: string; clientExport: string; dir: string } | undefined {
  return tsPackage(subject);
}
