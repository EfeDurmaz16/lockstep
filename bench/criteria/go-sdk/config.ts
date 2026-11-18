// go-sdk config rows. C1 (buyer-first): context.Context is the first parameter of every operation
// method (read from the source), and a context deadline aborts a call to a server that stalls (run by
// a consumer program against the recording server).
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles } from "../../core/mutation.js";
import { requestHeader } from "../../core/wire.js";
import type { EvidenceRef } from "../../core/types.js";
import { errorRole } from "./errors.js";
import { ref } from "./refs.js";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { bindingMethod, goBindingFor, goBindings, goModule, goProbe, goReady, probeArgs, serviceFields, typeDecl } from "./support.js";

const STALL_MS = 3_000;
const DEADLINE_MS = 200;

export const c1 = defineCriterion({
  id: "go-sdk/C1",
  area: "go-sdk",
  version: 1,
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
    if (result.setup) return ctx.fail(`the deadline probe could not call the method: ${result.setup}`, evidence);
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
        return fx.mutate(base, replaceInFile("go/client.go", "http.NewRequestWithContext(attemptCtx, r.method, target, reader)", "http.NewRequestWithContext(context.Background(), r.method, target, reader)", "drop the caller's context"));
      },
    },
  ],
});

export const c4 = defineCriterion({
  id: "go-sdk/C4",
  area: "go-sdk",
  version: 1,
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
    const source = readdirSync(ready.mod.dir).filter((name) => name.endsWith(".go") && !name.endsWith("_test.go")).map((name) => readFileSync(join(ready.mod.dir, name), "utf8")).join("\n");
    const goroutines = (source.match(/^\s*go (func\b|\w+[.(])/gm) ?? []).length;
    const channels = (source.match(/make\(chan\b/g) ?? []).length;
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `${ready.clientType} exported fields beyond service handles: ${mutable.map((field) => `${field.name} ${field.type}`).join(", ") || "none"}; go statements ${goroutines}, channels ${channels}` }];
    if (mutable.length) return ctx.fail(`${ready.clientType} exports mutable fields: ${mutable.map((field) => field.name).join(", ")}`, evidence);
    if (goroutines || channels) return ctx.partial(`no exported mutable fields, but calls start ${goroutines} goroutines and make ${channels} channels`, evidence);
    return ctx.unknown("no exported mutable fields and no goroutines or channels; the 50-goroutine race run is not built yet", evidence);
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

export const c2 = defineCriterion({
  id: "go-sdk/C2",
  area: "go-sdk",
  version: 1,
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
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const role = errorRole(ctx)!;
    const binding = goBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];
    const worker = await ctx.worker("go");
    const script = { steps: [{ match: role.match, respond: [role.ok()] }] };
    const withHeader = await worker.call(role.opKey, role.args, "call", { script, options: { headers: { "x-bench-percall": "1" }, maxRetries: 0 } });
    const without = await worker.call(role.opKey, role.args, "call", { script, options: { maxRetries: 0 } });
    const perCall = withHeader.wire.some((exchange) => requestHeader(exchange, "x-bench-percall") === "1") && !without.wire.some((exchange) => requestHeader(exchange, "x-bench-percall"));
    evidence.push({ kind: "wire", summary: `per-call header on one call only: ${perCall}${withHeader.outcome.kind === "error" ? ` (${withHeader.outcome.error.message.slice(0, 80)})` : ""}` });
    if (!perCall) problems.push("no per-call header option that stays on its call");
    const server = await ctx.server();
    server.load(script);
    const before = server.exchanges().length;
    const probed = await goProbe(ctx, ready.mod, ready.scan, [{ id: "default-header", service: binding.service, method: binding.method, args: probeArgs(binding, role.args.path), baseUrl: server.url, apiKey: "bench-canary-c2", maxRetries: 0, headers: { "X-Bench-Default": "d" } }]);
    const sent = server.exchanges().slice(before);
    const clientHeader = sent.some((exchange) => requestHeader(exchange, "x-bench-default") === "d");
    evidence.push({ kind: "wire", summary: `client-level default header: ${clientHeader}${probed.results?.[0]?.setup ? ` (${probed.results[0].setup})` : ""}` });
    if (!clientHeader) problems.push("no client-level default header");
    const options = ready.scan.decls.filter((decl) => decl.kind === "func" && /^With[A-Z]/.test(decl.name)).map((decl) => decl.name);
    for (const [want, pattern] of [["a base URL option", /BaseURL|Endpoint/], ["an HTTP client option", /HTTPClient|Transport|Doer/], ["a timeout option", /Timeout/], ["a max-retries option", /Retr/]] as const) if (!options.some((name) => pattern.test(name))) problems.push(`no ${want}`);
    evidence.push({ kind: "text", summary: `options: ${options.join(", ")}` });
    if ((!perCall && !clientHeader) || problems.length >= 3) return ctx.fail(problems.join("; "), evidence);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass("base URL, HTTP client, timeout and retries are options; a default header reaches every call and a per-call header only its own", evidence);
  },
  redFixtures: [
    {
      id: "headers-ignored",
      describe: "WithHeader is accepted and does nothing, at client level and per call",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/client.go", "\tfor name, values := range cfg.header {\n\t\theader[http.CanonicalHeaderKey(name)] = append([]string(nil), values...)\n\t}\n", "", "never apply configured headers"));
      },
    },
  ],
});

export const c3 = defineCriterion({
  id: "go-sdk/C3",
  area: "go-sdk",
  version: 1,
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
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const role = errorRole(ctx)!;
    if (!goBindingFor(ctx.subject, role.opKey)) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];
    const worker = await ctx.worker("go");
    let raw = false;
    try {
      const result = await worker.call(role.opKey, role.args, "raw", { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
      raw = result.outcome.kind === "value" && typeof (result.outcome.value as { status?: number }).status === "number";
    } catch {
      raw = false;
    }
    evidence.push({ kind: "result", summary: `raw *http.Response capture: ${raw}` });
    if (!raw) problems.push("no way to capture the raw *http.Response");
    const interfaces = new Set(ready.scan.decls.filter((decl) => decl.kind === "type" && decl.typeKind === "interface").map((decl) => decl.name));
    const middleware = ready.scan.decls.find((decl) => decl.kind === "func" && /^With[A-Z]/.test(decl.name) && (decl.params ?? []).some((param) => interfaces.has(param.type.replace(/^\*/, "")) || /http\.RoundTripper|func\(/.test(param.type)));
    evidence.push({ kind: "text", summary: `middleware or transport hook: ${middleware?.name ?? "none"}` });
    if (!middleware) problems.push("no middleware or transport hook");
    const escape = ready.scan.decls.find((decl) => decl.kind === "method" && decl.recv === ready.clientType && decl.exported && (decl.params ?? []).length >= 3 && decl.params![0]!.type === "context.Context" && decl.params!.some((param) => /^(method|path)$/i.test(param.name)));
    evidence.push({ kind: "text", summary: `escape hatch for undocumented endpoints: ${escape ? `${ready.clientType}.${escape.name}` : "none"}` });
    if (!escape) problems.push("no generic call for undocumented endpoints");
    if (problems.length >= 2) return ctx.fail(problems.join("; "), evidence);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass(`raw response capture, ${middleware!.name} as a transport hook, and ${ready.clientType}.${escape!.name} for undocumented endpoints`, evidence);
  },
  redFixtures: [
    {
      id: "no-extension-points",
      describe: "the raw-response option fills nothing and the generic Do call is gone",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("go/client.go", "func (c *Client) Do(ctx context.Context, method, path string, body, out any, opts ...Option) error {", "func (c *Client) do(ctx context.Context, method, path string, body, out any, opts ...Option) error {", "unexport Do"),
          replaceInFiles(["go/client.go"], /\t\t\tif cfg\.responseInto != nil \{\n\t\t\t\t\*cfg\.responseInto = res\n\t\t\t\}\n/g, "", "never fill the raw response"),
        );
      },
    },
  ],
});

export const criteria = [c1, c2, c3, c4];
