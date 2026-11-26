// ts-sdk telemetry rows, each read off one real call of the get (else list) role:
// O2 logging: a logLevel option, an <API>_LOG env switch, a pluggable logger that receives a request
//    line, and no credential in any log line (console included).
// O3 lifecycle hooks: some mechanism the client offers (an event emitter on the client, a fetch option,
//    a transport option) sees each attempt's request and response of a call that retries once, can
//    change the request (fetch and transport can), and sees the operation id.
// O4 OpenTelemetry: with a tracer provider registered in the global OpenTelemetry API slot (or passed as
//    tracerProvider), a call opens a span, sends a W3C traceparent, keeps request and response content
//    out of the span, and the package has no hard OpenTelemetry dependency.
// The client is always built as the subject is built (constructPrelude); an option the client refuses
// at construction counts as that mechanism being absent.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { OpBinding, WorkerClient } from "../../../src/wirekit/index.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { editJson, replaceInFile } from "../../core/mutation.js";
import type { RoleBinding } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { packageJson } from "./client.js";
import { tsBinding } from "./probe.js";
import { ref } from "./refs.js";
import { constructPrelude } from "./support.js";

function callRole(ctx: Pick<RunContext, "role">): RoleBinding | undefined {
  return ctx.role("get") ?? ctx.role("list");
}

/** First word of the API name, upper case (OPENAI, HARBOR). */
function brand(ctx: RunContext): string | undefined {
  const name = ctx.subject.manifest?.api.name ?? ctx.subject.manifest?.packages.ts?.name;
  return name?.replace(/^@[^/]+\//, "").split(/[^A-Za-z0-9]+/).find(Boolean)?.toUpperCase();
}

const SAFE = `function benchSafe(value, depth = 4) {
  const seen = new WeakSet();
  const walk = (node, level) => {
    if (typeof node === "string") return node.slice(0, 2000);
    if (node === null || typeof node !== "object") return typeof node === "function" ? "[fn]" : typeof node === "bigint" ? String(node) : node;
    if (seen.has(node) || level > depth) return "[seen]";
    seen.add(node);
    if (typeof Headers !== "undefined" && node instanceof Headers) return Object.fromEntries(node.entries());
    if (typeof Request !== "undefined" && node instanceof Request) return { method: node.method, url: node.url, headers: Object.fromEntries(node.headers.entries()) };
    if (Array.isArray(node)) return node.slice(0, 30).map((item) => walk(item, level + 1));
    const out = {};
    for (const key of Object.keys(node).slice(0, 60)) { try { out[key] = walk(node[key], level + 1); } catch { out[key] = "[throws]"; } }
    return out;
  };
  try { return JSON.stringify(walk(value, 0)); } catch (error) { return String(error); }
}
`;

function callSource(binding: unknown): string {
  return `const BINDING = ${JSON.stringify(binding)};
async function benchCall(ctx) {
  let owner; let fn = ctx.client;
  for (const key of BINDING.path) { owner = fn; fn = fn == null ? undefined : fn[key]; }
  const values = BINDING.args.map((slot) => slot.slot === "path" ? ctx.args.path[slot.name] : ctx.args[slot.slot]);
  try { await fn.apply(owner, values); return { ok: true }; } catch (error) { return { ok: false, name: error && error.constructor ? error.constructor.name : typeof error, message: String(error && error.message).slice(0, 200) }; }
}
`;
}

/** Load a TS host with an adapter written from `source`; undefined when construction (or the load) fails. */
async function adapterWorker(ctx: RunContext, name: string, source: string, env?: Record<string, string | null>): Promise<{ worker?: WorkerClient; error?: string }> {
  const adapter = join(ctx.scratch, `${name}.mjs`);
  writeFileSync(adapter, source);
  try {
    return { worker: await ctx.worker("ts", { adapter, bindings: { "probe:call": { kind: "adapter" } as OpBinding }, ...(env ? { env } : {}) }) };
  } catch (error) {
    return { error: (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 200) };
  }
}

const LOG_SOURCE = (subject: RunContext["subject"], binding: unknown, mode: "option" | "env" | "console") => `// bench ts-sdk/O2 (${mode})
${constructPrelude(subject)}${SAFE}${callSource(binding)}
const lines = [];
const logger = {};
for (const level of ["trace", "debug", "info", "warn", "error", "log"]) logger[level] = (...parts) => lines.push("logger." + level + " " + parts.map((part) => typeof part === "string" ? part : benchSafe(part)).join(" "));
const consoleLines = [];
for (const level of ["log", "info", "warn", "error", "debug", "trace"]) { const real = console[level]; console[level] = (...parts) => { consoleLines.push("console." + level + " " + parts.map((part) => typeof part === "string" ? part : benchSafe(part)).join(" ")); void real; }; }
export function construct(ctx) {
  return benchConstruct(ctx, ${mode === "option" ? `{ logger, logLevel: "debug" }` : mode === "env" ? "{ logger }" : "{}"});
}
export async function invoke(ctx) {
  const outcome = await benchCall(ctx);
  return { ...outcome, lines: lines.slice(0, 200), console: consoleLines.slice(0, 200) };
}
`;

export const o2 = defineCriterion({
  id: "ts-sdk/O2",
  area: "ts-sdk",
  // v2: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 633, "log levels, OPENAI_LOG, custom logger, redaction"), ref.azure("docs/typescript/implementation.md", 169, "no sensitive data outside verbose")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return callRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const role = callRole(ctx)!;
    const binding = tsBinding(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for ${role.opKey}`);
    const prefix = brand(ctx);
    const envName = prefix ? `${prefix}_LOG` : undefined;
    const script = { steps: [{ match: role.match, respond: [role.ok()] }] };
    const secret = Object.values(ctx.subject.hosts?.ts?.credentials ?? { apiKey: "bench-canary-0" })[0] ?? "bench-canary-0";
    const evidence: EvidenceRef[] = [];
    const run = async (mode: "option" | "env" | "console", env?: Record<string, string | null>) => {
      const loaded = await adapterWorker(ctx, `o2-${mode}`, LOG_SOURCE(ctx.subject, binding, mode), env);
      if (!loaded.worker) return { refused: loaded.error, lines: [] as string[], console: [] as string[] };
      const result = await loaded.worker.call("probe:call", role.args, "call", { script });
      const value = result.outcome.kind === "value" ? (result.outcome.value as { lines: string[]; console: string[] }) : { lines: [], console: [] };
      return { refused: undefined, lines: value.lines ?? [], console: value.console ?? [] };
    };
    const option = await run("option");
    const viaEnv = envName ? await run("env", { [envName]: "debug" }) : undefined;
    const quiet = await run("console");
    const path = role.opKey.split("#")[0]!.split(" ")[1]!.replace(/\{[^}]+\}.*$/, "");
    const mentions = (lines: string[]): boolean => lines.some((line) => line.includes(path) || /\b(GET|POST|PUT|PATCH|DELETE)\b/.test(line));
    const all = [...option.lines, ...option.console, ...(viaEnv?.lines ?? []), ...(viaEnv?.console ?? []), ...quiet.console];
    const leaked = all.filter((line) => line.includes(secret));
    evidence.push({ kind: "text", summary: `logger + logLevel debug: ${option.refused ? `refused at construction (${option.refused})` : `${option.lines.length} logger lines, ${mentions(option.lines) ? "a request line among them" : "none about the request"}`}` });
    evidence.push({ kind: "text", summary: `logger + ${envName ?? "<API>_LOG"}=debug: ${!viaEnv ? "no API name to derive the env switch from" : viaEnv.refused ? `refused (${viaEnv.refused})` : `${viaEnv.lines.length} logger lines, ${viaEnv.console.length} console lines${mentions([...viaEnv.lines, ...viaEnv.console]) ? ", a request line among them" : ""}`}` });
    evidence.push({ kind: "text", summary: `default client: ${quiet.console.length} console lines; ${leaked.length} log lines in all carry the credential` });
    if (leaked.length) return ctx.fail(`a log line carries the credential: ${leaked[0]!.replace(secret, "<credential>").slice(0, 160)}`, evidence);
    const levelOption = !option.refused && mentions(option.lines);
    const envSwitch = Boolean(viaEnv && !viaEnv.refused && mentions([...viaEnv.lines, ...viaEnv.console]));
    if (!levelOption && !envSwitch) return ctx.fail(`no request is logged with a logger and logLevel debug${envName ? ` or with ${envName}=debug` : ""}`, evidence);
    const gaps: string[] = [];
    if (!levelOption) gaps.push("a logger with logLevel debug logs no request");
    if (!envSwitch) gaps.push(`${envName ?? "an <API>_LOG switch"} does not turn on request logging`);
    if (gaps.length) return ctx.partial(`${levelOption ? "logLevel and a custom logger work" : `${envName} works`}; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`a custom logger with logLevel debug and ${envName}=debug both log the request, and no line carries the credential`, evidence);
  },
  redFixtures: [
    {
      id: "logs-the-credential",
      describe: "every request is printed to the console with its authorization header",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile(
            "dist/sdk/core/client.mjs",
            "            const replaced = await this.options.hooks?.beforeRequest?.(context, request);",
            '            console.debug("bench request", request.method, request.url, JSON.stringify(Object.fromEntries(request.headers)));\n            const replaced = await this.options.hooks?.beforeRequest?.(context, request);',
            "requests are logged with their credential",
          ),
        );
      },
    },
  ],
});

const HOOK_SOURCE = (subject: RunContext["subject"], binding: unknown, mode: "events" | "fetch" | "transport") => `// bench ts-sdk/O3 (${mode})
${constructPrelude(subject)}${SAFE}${callSource(binding)}
const events = [];
const record = (phase, payload) => events.push({ phase, payload: benchSafe(payload).slice(0, 1500) });
export function construct(ctx) {
  ${
    mode === "fetch"
      ? `return benchConstruct(ctx, { fetch: async (input, init) => { record("request", { input, method: init && init.method }); const headers = new Headers(input instanceof Request ? input.headers : (init && init.headers) || {}); headers.set("x-bench-hook", "1"); const changed = input instanceof Request ? new Request(input, { headers }) : input; const response = await globalThis.fetch(changed, input instanceof Request ? undefined : { ...(init || {}), headers }); record("response", { status: response.status }); return response; } });`
      : mode === "transport"
        ? `return benchConstruct(ctx, { transport: { send: async (request, context) => { record("request", { request, context }); const headers = new Headers(request.headers); headers.set("x-bench-hook", "1"); const response = await globalThis.fetch(new Request(request, { headers })); record("response", { status: response.status, context }); return response; } } });`
        : "return benchConstruct(ctx);"
  }
}
export async function invoke(ctx) {
  ${mode === "events" ? `if (typeof ctx.client.on !== "function") return { mechanism: false, events };\n  for (const name of ["request", "response", "error", "retry"]) { try { ctx.client.on(name, (event) => record(name, event)); } catch {} }` : ""}
  const outcome = await benchCall(ctx);
  return { mechanism: true, ...outcome, events };
}
`;

export const o3 = defineCriterion({
  id: "ts-sdk/O3",
  area: "ts-sdk",
  // v2: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("README.md", 362, "stripe.on('request') and on('response')"), ref.anthropic("src/core/middleware.ts", 11, "Middleware chain"), ref.vercelSdk("src/hooks/types.ts", 10, "BeforeRequestHook and AfterErrorHook")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return callRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const role = callRole(ctx)!;
    const binding = tsBinding(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for ${role.opKey}`);
    const row = ctx.subject.manifest?.operations.find((candidate) => candidate.key === role.opKey);
    const ids = [row?.operationId, binding.path.join("."), role.opKey.split("#")[0]].filter((id): id is string => Boolean(id));
    const retryOnce = { steps: [{ match: role.match, respond: [{ ...role.error(503, { retryAfterS: 0 }), headers: { ...(role.error(503, { retryAfterS: 0 }).headers ?? {}), connection: "close" } }, role.ok()] }] };
    const evidence: EvidenceRef[] = [];
    const seen: Array<{ mode: string; requests: number; responses: number; changed: boolean; opId: boolean }> = [];
    for (const mode of ["events", "fetch", "transport"] as const) {
      const loaded = await adapterWorker(ctx, `o3-${mode}`, HOOK_SOURCE(ctx.subject, binding, mode));
      if (!loaded.worker) {
        evidence.push({ kind: "result", summary: `${mode}: refused at construction (${loaded.error})` });
        continue;
      }
      const result = await loaded.worker.call("probe:call", role.args, "call", { script: retryOnce });
      if (result.outcome.kind !== "value") {
        evidence.push({ kind: "result", summary: `${mode}: ${result.outcome.error.className}: ${result.outcome.error.message.slice(0, 120)}` });
        continue;
      }
      const report = result.outcome.value as { mechanism: boolean; events: Array<{ phase: string; payload: string }> };
      if (!report.mechanism) {
        evidence.push({ kind: "result", summary: `${mode}: the client has no on() for events` });
        continue;
      }
      const requests = report.events.filter((event) => event.phase === "request").length;
      const responses = report.events.filter((event) => event.phase === "response" || event.phase === "error").length;
      const changed = result.wire.some((exchange) => exchange.request.headers.some(([name]) => name === "x-bench-hook"));
      const opId = report.events.some((event) => ids.some((id) => event.payload.includes(id)));
      evidence.push({ kind: "wire", summary: `${mode}: ${result.wire.length} attempts on the wire; the hook saw ${requests} requests and ${responses} responses${changed ? ", and its header change reached the wire" : ""}${opId ? ", with the operation id" : ""}` });
      if (requests > 0) seen.push({ mode, requests, responses, changed, opId });
    }
    const full = seen.find((entry) => entry.requests >= 2 && entry.responses >= 2 && entry.changed && entry.opId);
    if (full) return ctx.pass(`${full.mode} sees and changes every attempt's request and response of a retried call, with the operation id`, evidence);
    if (seen.length === 0) return ctx.fail("no mechanism of the client (events, a fetch option, a transport option) sees the requests a call sends", evidence);
    const best = seen.sort((a, b) => Number(b.requests >= 2) + Number(b.changed) + Number(b.opId) - (Number(a.requests >= 2) + Number(a.changed) + Number(a.opId)))[0]!;
    const gaps = [best.requests >= 2 && best.responses >= 2 ? "" : "not every attempt of a retried call is seen", best.changed ? "" : "the request cannot be changed", best.opId ? "" : "the operation id is not visible"].filter(Boolean);
    return ctx.partial(`${best.mode} observes requests; ${gaps.join("; ")}`, evidence);
  },
  redFixtures: [
    {
      id: "no-way-in",
      describe: "the client ignores its fetch and transport options",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile(
            "dist/sdk/core/client.mjs",
            "const fetcher = this.options.fetch ?? ((value) => globalThis.fetch(value));",
            "const fetcher = (value) => globalThis.fetch(value);",
            "fetch and transport options are ignored",
          ),
        );
      },
    },
  ],
});

const OTEL_SOURCE = (subject: RunContext["subject"], binding: unknown, passProvider: boolean) => `// bench ts-sdk/O4 (${passProvider ? "tracerProvider option" : "global API slot"})
${SAFE}
const spans = [];
const ACTIVE = Symbol.for("bench.otel.active");
const hex = (bytes) => Array.from({ length: bytes }, () => Math.floor(Math.random() * 256).toString(16).padStart(2, "0")).join("");
function makeSpan(name, options, parent) {
  const context = { traceId: parent ? parent.traceId : hex(16), spanId: hex(8), traceFlags: 1 };
  const span = { name, attributes: { ...((options && options.attributes) || {}) }, events: [], ended: false, status: undefined };
  spans.push(span);
  return {
    spanContext: () => context,
    setAttribute(key, value) { span.attributes[key] = value; return this; },
    setAttributes(values) { Object.assign(span.attributes, values || {}); return this; },
    addEvent(name) { span.events.push(name); return this; },
    setStatus(status) { span.status = status; return this; },
    updateName(next) { span.name = next; return this; },
    recordException(error) { span.events.push("exception " + String(error && error.message)); },
    end() { span.ended = true; },
    isRecording: () => true,
  };
}
class BenchContext {
  constructor(values = new Map()) { this.values = values; }
  getValue(key) { return this.values.get(key); }
  setValue(key, value) { const next = new Map(this.values); next.set(key, value); return new BenchContext(next); }
  deleteValue(key) { const next = new Map(this.values); next.delete(key); return new BenchContext(next); }
}
const rootContext = new BenchContext();
let active = rootContext;
const contextManager = { active: () => active, with: (context, fn, thisArg, ...args) => { const prev = active; active = context; try { return fn.call(thisArg, ...args); } finally { active = prev; } }, bind: (context, target) => target, enable() { return this; }, disable() { return this; } };
const tracer = {
  startSpan: (name, options, context) => makeSpan(name, options, (context || active).getValue(ACTIVE)),
  startActiveSpan(name, ...rest) { const fn = rest[rest.length - 1]; const options = typeof rest[0] === "object" ? rest[0] : undefined; const span = makeSpan(name, options, active.getValue(ACTIVE)); return contextManager.with(active.setValue(ACTIVE, span.spanContext()), fn, undefined, span); },
};
const provider = { getTracer: () => tracer };
const propagator = { inject(context, carrier, setter) { const span = (context || active).getValue(ACTIVE); if (!span) return; const value = "00-" + span.traceId + "-" + span.spanId + "-01"; if (setter && typeof setter.set === "function") setter.set(carrier, "traceparent", value); else carrier.traceparent = value; }, extract: (context) => context, fields: () => ["traceparent"] };
globalThis[Symbol.for("opentelemetry.js.api.1")] = { version: "1.999.0", trace: provider, context: contextManager, propagation: propagator, diag: { debug() {}, info() {}, warn() {}, error() {}, verbose() {} } };
${constructPrelude(subject)}${callSource(binding)}
export function construct(ctx) { return benchConstruct(ctx, ${passProvider ? "{ tracerProvider: provider }" : "{}"}); }
export async function invoke(ctx) {
  const outcome = await benchCall(ctx);
  return { ...outcome, spans: spans.map((span) => ({ name: span.name, ended: span.ended, attributes: benchSafe(span.attributes).slice(0, 1500) })) };
}
`;

export const o4 = defineCriterion({
  id: "ts-sdk/O4",
  area: "ts-sdk",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.anthropic("src/client.ts", 859, "openTelemetry option, propagation switch"), ref.vercelAi("packages/ai/src/telemetry/telemetry-options.ts", 29, "recordInputs and recordOutputs"), ref.azure("docs/typescript/implementation.md", 189, "general-tracing-support-opentelemetry")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return callRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const role = callRole(ctx)!;
    const binding = tsBinding(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for ${role.opKey}`);
    const evidence: EvidenceRef[] = [];
    const pkg = packageJson(ctx.subject);
    const hard = Object.keys((pkg?.json.dependencies as Record<string, string> | undefined) ?? {}).filter((name) => name.startsWith("@opentelemetry/"));
    evidence.push({ kind: "file", summary: `runtime dependencies on OpenTelemetry: ${hard.join(", ") || "none"}` });
    const ok = role.ok();
    const okJson = (ok.body as { json?: unknown } | undefined)?.json;
    const content = JSON.stringify(okJson ?? {}).match(/"[^"]{6,}"/g)?.map((text) => text.slice(1, -1)).filter((text) => !/^https?:/.test(text)).slice(0, 10) ?? [];
    let best: { spans: number; traceparent: boolean; leaked: boolean; via: string } | undefined;
    for (const passProvider of [false, true]) {
      const via = passProvider ? "the tracerProvider option" : "the global OpenTelemetry API";
      const adapter = join(ctx.scratch, `o4-${passProvider ? "option" : "global"}.mjs`);
      writeFileSync(adapter, OTEL_SOURCE(ctx.subject, binding, passProvider));
      let worker: WorkerClient;
      try {
        worker = await ctx.worker("ts", { adapter, bindings: { "probe:call": { kind: "adapter" } as OpBinding } });
      } catch (error) {
        evidence.push({ kind: "result", summary: `${via}: refused at construction (${(error instanceof Error ? error.message : String(error)).slice(0, 120)})` });
        continue;
      }
      const result = await worker.call("probe:call", role.args, "call", { script: { steps: [{ match: role.match, respond: [ok] }] } });
      const report = result.outcome.kind === "value" ? (result.outcome.value as { spans: Array<{ name: string; ended: boolean; attributes: string }> }) : { spans: [] };
      const traceparent = result.wire.some((exchange) => exchange.request.headers.some(([name, value]) => name === "traceparent" && /^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/.test(value)));
      const leaked = report.spans.some((span) => content.some((text) => span.attributes.includes(text)));
      evidence.push({ kind: "wire", summary: `${via}: ${report.spans.length} spans (${report.spans.slice(0, 3).map((span) => `${span.name}${span.ended ? "" : " not ended"}`).join(", ") || "none"}), traceparent ${traceparent ? "sent" : "not sent"}${leaked ? ", response content in span attributes" : ""}` });
      const entry = { spans: report.spans.length, traceparent, leaked, via };
      if (!best || entry.spans + Number(entry.traceparent) > best.spans + Number(best.traceparent)) best = entry;
    }
    if (hard.length) return ctx.fail(`the package depends on ${hard.join(", ")} at runtime`, evidence);
    if (!best || (best.spans === 0 && !best.traceparent)) return ctx.fail("with a tracer provider registered, a call opens no span and sends no traceparent", evidence);
    const gaps = [best.spans ? "" : "no span is opened", best.traceparent ? "" : "no traceparent is sent", best.leaked ? "response content is recorded on the span by default" : ""].filter(Boolean);
    if (gaps.length) return ctx.partial(`through ${best.via}: ${gaps.join("; ")}`, evidence);
    return ctx.pass(`through ${best.via}, a call opens a span, sends a W3C traceparent, keeps content out of the span, and OpenTelemetry is not a runtime dependency`, evidence);
  },
  redFixtures: [
    {
      id: "hard-otel-dependency",
      describe: "the package depends on @opentelemetry/api at runtime",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          editJson(
            "package.json",
            (value) => {
              const pkg = value as Record<string, unknown>;
              pkg.dependencies = { ...((pkg.dependencies as Record<string, string> | undefined) ?? {}), "@opentelemetry/api": "^1.9.0" };
              return pkg;
            },
            "a runtime OpenTelemetry dependency",
          ),
        );
      },
    },
  ],
});
