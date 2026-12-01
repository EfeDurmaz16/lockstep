// go-sdk config rows. C1 (buyer-first): context.Context is the first parameter of every operation
// method (read from the source), and a context deadline aborts a call to a server that stalls (run by
// a consumer program against the recording server).
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles } from "../../core/mutation.js";
import { requestHeader } from "../../core/wire.js";
import type { EvidenceRef } from "../../core/types.js";
import { errorRole } from "./errors.js";
import { ref } from "./refs.js";
import { constructPlan } from "./construct.js";
import { goCall, goRun } from "./gocall.js";
import { bindingMethod, goBindingFor, goBindings, goModule, goProbe, goReady, probeArgs, serviceFields, typeDecl, type ScanDecl } from "./support.js";

const STALL_MS = 3_000;
const DEADLINE_MS = 200;

export const c1 = defineCriterion({
  id: "go-sdk/C1",
  area: "go-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("customer_service.go", 23, "func (c v1CustomerService) Create(ctx context.Context, params *CustomerCreateParams)"), ref.azure("sdk/azcore/runtime/request.go", undefined, "introduction.md:227 ctx first on every method that does I/O")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    return goBindings(ctx.subject).length ? true : { na: "the manifest binds no Go operation" };
  },
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const evidence: EvidenceRef[] = [];
    const without: string[] = [];
    let methods = 0;
    for (const { binding } of goBindings(ctx.subject)) {
      for (const name of [binding.method, binding.pager].filter((value): value is string => Boolean(value))) {
        const decl = bindingMethod(ready.scan, ready.clientType, { ...binding, method: name });
        if (!decl) continue;
        methods += 1;
        if (decl.params?.[0]?.type !== "context.Context") without.push(`${binding.service}.${name}`);
      }
    }
    evidence.push({ kind: "text", summary: `${methods - without.length} of ${methods} operation and pager methods take context.Context first` });
    if (methods === 0) return ctx.unknown("no manifest binding resolved to a method in the scanned package", evidence);
    if (without.length > methods / 2) return ctx.fail(`${without.length} of ${methods} operation methods take no context first: ${without.slice(0, 4).join(", ")}`, evidence);
    const role = errorRole(ctx);
    const binding = role ? goBindingFor(ctx.subject, role.opKey) : undefined;
    if (!role || !binding) return ctx.unknown("no get or list binding to run the deadline probe on", evidence);
    const server = await ctx.server();
    server.load({ steps: [{ match: role.match, delayMs: STALL_MS, respond: [role.ok()] }] });
    const probed = await goProbe(ctx, ready.mod, ready.scan, [{ id: "deadline", service: binding.service, method: binding.method, args: probeArgs(binding, role.args.path), baseUrl: server.url, apiKey: "bench-canary-c1", ctxTimeoutMs: DEADLINE_MS }]);
    if (!probed.results) return ctx.unknown(probed.error ?? "the probe did not run", evidence);
    const result = probed.results[0]!;
    if (result.setup) return /context\.Context/.test(result.setup) ? ctx.fail(`the deadline probe could not call the method: ${result.setup}`, evidence) : ctx.unknown(`the probe could not build the client: ${result.setup}`, evidence);
    evidence.push({ kind: "timing", summary: `ctx deadline ${DEADLINE_MS} ms against a ${STALL_MS} ms stall: returned after ${result.elapsedMs} ms, ${result.ok ? "no error" : `${result.err?.type}, errors.Is(DeadlineExceeded) ${result.err?.isDeadline}`}` });
    if (result.ok || result.elapsedMs > STALL_MS - 500) return ctx.fail(`a ${DEADLINE_MS} ms context deadline did not abort the call (returned after ${result.elapsedMs} ms)`, evidence);
    if (without.length) return ctx.partial(`the deadline aborts the call, but ${without.length} methods take no context: ${without.slice(0, 3).join(", ")}`, evidence);
    if (!result.err?.isDeadline) return ctx.partial(`the deadline aborts the call after ${result.elapsedMs} ms, but the error does not match context.DeadlineExceeded`, evidence);
    return ctx.pass(`every operation method takes ctx first, and a ${DEADLINE_MS} ms deadline returned after ${result.elapsedMs} ms with DeadlineExceeded`, evidence);
  },
  redFixtures: [
    {
      id: "request-ignores-context",
      describe: "requests are built with context.Background(), so the caller's deadline never applies",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/internal/runtime/client.go", "http.NewRequestWithContext(attemptCtx, strings.ToUpper(op.Method), p.url.String(), body)", "http.NewRequestWithContext(context.Background(), strings.ToUpper(op.Method), p.url.String(), body)", "drop the caller's context"));
      },
    },
  ],
});

const RACE_CALLS = 50;

export const c4 = defineCriterion({
  id: "go-sdk/C4",
  area: "go-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.azure("sdk/azcore/core.go", undefined, "introduction.md:122 safe for concurrent use; :124 no exported fields on clients; :134 no goroutines in calls")],
  applies(ctx) {
    return goModule(ctx.subject) ? true : { na: "the subject has no Go SDK" };
  },
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const client = typeDecl(ready.scan, ready.clientType);
    const services = new Set(serviceFields(ready.scan, ready.clientType).map((service) => service.field));
    const mutable = (client?.fields ?? []).filter((field) => field.exported && !services.has(field.name));
    // Goroutines and channels count only on a call's path: the bound operation methods and every func
    // or method of the package they reach by name (an interface call reaches every method of that
    // name). A buffer made once by the constructor is not inside a call.
    const byName = new Map<string, ScanDecl[]>();
    for (const decl of ready.scan.decls) if (decl.kind === "func" || decl.kind === "method") byName.set(decl.name, [...(byName.get(decl.name) ?? []), decl]);
    const queue = goBindings(ctx.subject).map(({ binding }) => bindingMethod(ready.scan, ready.clientType, binding)).filter((decl): decl is ScanDecl => Boolean(decl));
    const reached = new Set<ScanDecl>(queue);
    while (queue.length) {
      const decl = queue.shift()!;
      for (const name of decl.calls ?? []) for (const next of byName.get(name) ?? []) if (!reached.has(next)) (reached.add(next), queue.push(next));
    }
    const spawning = [...reached].filter((decl) => (decl.goStmts ?? 0) + (decl.chans ?? 0) > 0);
    const goroutines = spawning.reduce((sum, decl) => sum + (decl.goStmts ?? 0), 0);
    const channels = spawning.reduce((sum, decl) => sum + (decl.chans ?? 0), 0);
    const evidence: EvidenceRef[] = [
      { kind: "text", summary: `${ready.clientType} exported fields beyond service handles: ${mutable.map((field) => `${field.name} ${field.type}`).join(", ") || "none"}` },
      { kind: "text", summary: `${reached.size} funcs on the operations' call paths: ${goroutines} go statements, ${channels} make(chan)${spawning.length ? ` in ${spawning.slice(0, 4).map((decl) => `${decl.recv ? `${decl.recv}.` : ""}${decl.name}`).join(", ")}` : ""}` },
    ];
    if (mutable.length) return ctx.fail(`${ready.clientType} exports mutable fields: ${mutable.map((field) => field.name).join(", ")}`, evidence);
    // One client, ${RACE_CALLS} calls at once, in a consumer built with the race detector.
    const role = errorRole(ctx);
    const binding = role ? goBindingFor(ctx.subject, role.opKey) : undefined;
    if (!role || !binding) return ctx.unknown("no get or list binding to run the concurrent calls on", evidence);
    const server = await ctx.server();
    server.load({ steps: [{ match: role.match, respond: [role.ok()] }] });
    const probed = await goProbe(ctx, ready.mod, ready.scan, [{ id: "race", service: binding.service, method: binding.method, args: probeArgs(binding, role.args.path), baseUrl: server.url, apiKey: "bench-canary-c4", maxRetries: 0, concurrency: RACE_CALLS }], { race: true });
    if (!probed.results?.[0]) return ctx.unknown(probed.error ?? "the race probe did not run", evidence);
    const result = probed.results[0];
    if (result.setup) return ctx.unknown(`the probe could not build the client: ${result.setup}`, evidence);
    const races = (probed.stderr?.match(/WARNING: DATA RACE/g) ?? []).length;
    const first = /WARNING: DATA RACE[\s\S]*?\n {2}([^\n]+)\n/.exec(probed.stderr ?? "")?.[1]?.trim();
    evidence.push({ kind: "result", summary: `${RACE_CALLS} concurrent calls under -race: ${result.concurrent?.errors ?? "?"} errors${result.concurrent?.firstError ? ` (${result.concurrent.firstError.slice(0, 80)})` : ""}, ${races} data races${first ? `, first in ${first}` : ""}` });
    if (races) return ctx.fail(`${RACE_CALLS} concurrent calls on one client race (${races} reports${first ? `, first in ${first}` : ""})`, evidence);
    if (result.concurrent && result.concurrent.errors > 0) return ctx.unknown(`${result.concurrent.errors} of ${RACE_CALLS} concurrent calls failed, so the race run does not show a clean concurrent workload: ${result.concurrent.firstError?.slice(0, 120)}`, evidence);
    if (goroutines || channels) return ctx.partial(`race-free under ${RACE_CALLS} concurrent calls and no exported mutable fields, but the call path starts ${goroutines} goroutines and makes ${channels} channels`, evidence);
    return ctx.pass(`race-free under ${RACE_CALLS} concurrent calls on one client, no exported mutable fields, and no goroutine or channel on a call's path`, evidence);
  },
  redFixtures: [
    {
      id: "exported-config",
      describe: "the client exports its base URL and token as mutable fields",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/client.go", "type Client struct {\n", "type Client struct {\n\t// BaseURL is mutable.\n\tBaseURL string\n\t// Token is mutable.\n\tToken string\n", "export BaseURL and Token"));
      },
    },
  ],
});

// v2: calls go through the bench Go driver, and the client options are read from what construct.ts
// finds (an option func, a field of a config struct an option takes, a constructor parameter) instead of
// With* names only: stripe-go sets its base URL, HTTP client and retries on BackendConfig.
export const c2 = defineCriterion({
  id: "go-sdk/C2",
  area: "go-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("option/requestoption.go", 30, "WithBaseURL; WithHTTPClient at 61; WithMaxRetries at 114; WithRequestTimeout at 291")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    return errorRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  run: goRun(async (ctx) => {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const role = errorRole(ctx)!;
    const binding = goBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];
    const script = { steps: [{ match: role.match, respond: [role.ok()] }] };
    const withHeader = await goCall(ctx, ready, role.opKey, role.args, "call", { script, options: { headers: { "x-bench-percall": "1" } }, client: { maxRetries: 0 } });
    const without = await goCall(ctx, ready, role.opKey, role.args, "call", { script, client: { maxRetries: 0 } });
    const noPerCall = withHeader.perCallMissing.includes("headers");
    const perCall = !noPerCall && withHeader.wire.some((exchange) => requestHeader(exchange, "x-bench-percall") === "1") && !without.wire.some((exchange) => requestHeader(exchange, "x-bench-percall"));
    evidence.push({ kind: "wire", summary: `per-call header on one call only (${withHeader.probe.perCallVia?.headers ?? "no per-call header setting"}): ${perCall}${withHeader.outcome.kind === "error" ? ` (${withHeader.outcome.error.message.slice(0, 80)})` : ""}` });
    if (!perCall) problems.push(noPerCall ? "no per-call header setting" : "a per-call header does not stay on its call");
    const server = await ctx.server();
    server.load(script);
    const before = server.exchanges().length;
    const probed = await goProbe(ctx, ready.mod, ready.scan, [{ id: "default-header", service: binding.service, method: binding.method, args: probeArgs(binding, role.args.path), baseUrl: server.url, apiKey: "bench-canary-c2", maxRetries: 0, headers: { "X-Bench-Default": "d" } }]);
    const sent = server.exchanges().slice(before);
    const clientHeader = sent.some((exchange) => requestHeader(exchange, "x-bench-default") === "d");
    evidence.push({ kind: "wire", summary: `client-level default header: ${clientHeader}${probed.results?.[0]?.setup ? ` (${probed.results[0].setup})` : ""}` });
    if (!clientHeader) problems.push("no client-level default header");
    const via = constructPlan(ready.scan, ready.mod.constructorName).via;
    const set = (route: string | undefined) => (route && route !== "none" ? route : undefined);
    const settings: Array<[string, string | undefined]> = [
      ["base URL setting", set(via.baseURLSetting)],
      ["HTTP client setting", set(via.httpClient)],
      ["timeout setting", set(via.timeout)],
      ["max-retries setting", set(via.retries)],
    ];
    for (const [want, route] of settings) if (!route) problems.push(`no ${want}`);
    evidence.push({ kind: "text", summary: `client settings: ${settings.map(([want, route]) => `${want}: ${route ?? "none"}`).join("; ")}` });
    if ((!perCall && !clientHeader) || problems.length >= 3) return ctx.fail(problems.join("; "), evidence);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass("base URL, HTTP client, timeout and retries are settings of the client; a default header reaches every call and a per-call header only its own", evidence);
  }),
  redFixtures: [
    {
      id: "headers-ignored",
      describe: "WithHeader is accepted and does nothing, at client level and per call",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("go/internal/runtime/request.go", "\tapplyEdits(header, clientEdits)\n", "\t_ = clientEdits\n", "never apply configured headers"),
          replaceInFile("go/internal/runtime/client.go", "\t\tapplyEdits(req.Header, p.callEdits)\n", "", "never apply per-call headers"),
        );
      },
    },
  ],
});

// v2: the raw response is read through the bench Go driver (a per-call response option, or the
// response a result carries: go-github's *Response, stripe-go's LastResponse), and a transport hook is
// any route that takes an *http.Client, an http.RoundTripper, an HTTP doer interface or a func, through
// an option, a config struct field or the constructor, not only a With* option.
// v3: the escape hatch is any exported method of the client package that takes the HTTP method and
// the path and carries the credential (the client type itself, a key or token parameter, or a receiver
// that holds a key, a backend or the client), not only a method of the client type whose first
// parameter is context.Context. v2 took Lockstep's Client.Do shape for the rule and missed stripe-go's
// BackendImplementation.RawRequest(method, path, key, content, params), which runs through the retrying
// request path and takes its context from RawParams.Params.Context.
export const c3 = defineCriterion({
  id: "go-sdk/C3",
  area: "go-sdk",
  version: 4,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("option/requestoption.go", 102, "WithMiddleware; WithResponseInto at 261; WithJSONSet at 207"), ref.openai("client.go", 183, "Execute, Get, Post")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    return errorRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  run: goRun(async (ctx) => {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const role = errorRole(ctx)!;
    if (!goBindingFor(ctx.subject, role.opKey)) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];
    let raw = false;
    let rawVia = "";
    try {
      const result = await goCall(ctx, ready, role.opKey, role.args, "raw", { script: { steps: [{ match: role.match, respond: [role.ok()] }] }, client: { maxRetries: 0 } });
      const value = result.outcome.kind === "value" ? (result.outcome.value as { status?: number; headers?: unknown[]; via?: string }) : undefined;
      raw = Boolean(value && Array.isArray(value.headers) && value.headers.length > 0);
      rawVia = value?.via ?? "";
    } catch (error) {
      rawVia = error instanceof Error ? error.message.slice(0, 120) : String(error);
      raw = false;
    }
    evidence.push({ kind: "result", summary: `raw response capture: ${raw}${rawVia ? ` (${rawVia})` : ""}` });
    if (!raw) problems.push("no way to capture the raw *http.Response");
    const interfaces = new Set(ready.scan.decls.filter((decl) => decl.kind === "type" && decl.typeKind === "interface").map((decl) => decl.name));
    const middleware = ready.scan.decls.find((decl) => decl.kind === "func" && /^With[A-Z]/.test(decl.name) && (decl.params ?? []).some((param) => interfaces.has(param.type.replace(/^\*/, "")) || /http\.RoundTripper|func\(/.test(param.type)));
    const via = constructPlan(ready.scan, ready.mod.constructorName).via;
    const hook = middleware ? `option ${middleware.name}` : via.httpClient && via.httpClient !== "none" ? via.httpClient : undefined;
    evidence.push({ kind: "text", summary: `middleware or transport hook: ${hook ?? "none"}` });
    if (!hook) problems.push("no middleware or transport hook");
    const escape = genericCall(ready.scan, ready.clientType);
    evidence.push({ kind: "text", summary: `escape hatch for undocumented endpoints: ${escape ? `${escape.recv}.${escape.name} (${escape.file}:${escape.line})` : "none"}` });
    if (!escape) problems.push("no generic call for undocumented endpoints");
    if (problems.length >= 2) return ctx.fail(problems.join("; "), evidence);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass(`raw response capture, ${hook} as a transport hook, and ${escape!.recv}.${escape!.name} for undocumented endpoints`, evidence);
  }),
  redFixtures: [
    {
      id: "no-extension-points",
      describe: "the raw-response option fills nothing and the generic Do call is gone",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("go/client.go", "func (c *Client) Do(ctx context.Context, method, path string, body, out any, opts ...Option) error {", "func (c *Client) do(ctx context.Context, method, path string, body, out any, opts ...Option) error {", "unexport Do"),
          replaceInFiles(["go/internal/runtime/client.go"], "\tif cfg.responseInto != nil {\n\t\t*cfg.responseInto = res\n\t}\n", "", "never fill the raw response"),
        );
      },
    },
  ],
});

/**
 * The generic call of a client package: an exported method that takes the HTTP method and the path (or
 * URL) and reaches the API with the client's credential. On the client type itself (Lockstep's
 * Client.Do, go-github's Client.NewRequest, openai-go's Client.Execute), or on another exported type
 * when the credential travels with it: a key or token parameter, or a receiver holding a key, a backend
 * or the client.
 */
function genericCall(scan: Parameters<typeof typeDecl>[0], clientType: string): ScanDecl | undefined {
  const takesRoute = (decl: ScanDecl) => {
    const names = (decl.params ?? []).map((param) => param.name);
    return names.some((name) => /^method$/i.test(name)) && names.some((name) => /^(path|url|urlStr|endpoint|route)$/i.test(name));
  };
  const methods = scan.decls.filter((decl) => decl.kind === "method" && decl.exported && decl.recv !== undefined && /^[A-Z]/.test(decl.recv) && takesRoute(decl));
  const onClient = methods.find((decl) => decl.recv === clientType);
  if (onClient) return onClient;
  return methods.find((decl) => {
    if ((decl.params ?? []).some((param) => /^(key|apiKey|token)$/i.test(param.name) && param.type === "string")) return true;
    const fields = typeDecl(scan, decl.recv!)?.fields ?? [];
    return fields.some((field) => /key|token|backend/i.test(field.name) || /Backend|Client\b/.test(field.type));
  });
}

export const criteria = [c1, c2, c3, c4];
