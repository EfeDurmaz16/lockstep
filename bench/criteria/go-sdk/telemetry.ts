// go-sdk telemetry rows. TL1: the User-Agent names the product SDK, its version and the Go runtime.
// TL2: the request ID header is on errors and reachable on successes (raw response). TL3: opt-in
// slog logging of method, route, status and attempt, with credentials kept out. TL4: an optional
// OpenTelemetry module (a span recorder run is not built yet; absence is a fail).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion, type ApplyContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { requestHeader } from "../../core/wire.js";
import { errorRole, probeOnce } from "./errors.js";
import { ref } from "./refs.js";
import { goCall, goRun } from "./gocall.js";
import { GENERATOR_NAMES, goBindingFor, goModule, goReady, goVersion, productWord, sdkVersionConst, withoutRuntime } from "./support.js";

function applies(ctx: ApplyContext): true | { na: string } {
  if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
  return errorRole(ctx) ? true : { na: "the API has no get or list operation to call" };
}

// v2 also: the Go runtime counts in a structured platform header as well as in the User-Agent.
// v3: the SDK version is the value of the package's own version constant (sdkVersionConst), found in
// the User-Agent once the runtime token is taken out. v2 asked for any x.y.z, which the Go runtime's
// own version (go1.26.4) satisfies, so a User-Agent with no SDK version passed. The SDK's name and its
// version are the core of the rule (a missing one fails); the Go runtime alone missing is partial.
export const tl1 = defineCriterion({
  id: "go-sdk/TL1",
  area: "go-sdk",
  version: 4,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("internal/requestconfig/requestconfig.go", 38, '"User-Agent": fmt.Sprintf("OpenAI/Go %s", internal.PackageVersion)'), ref.github("github/github.go", 49, 'defaultUserAgent = "go-github" + "/" + Version')],
  applies: (ctx) => applies(ctx),
  async run(ctx) {
    // A consumer program built against the package sends one call; the User-Agent is read off the wire.
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const role = errorRole(ctx)!;
    const binding = goBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const server = await ctx.server();
    const before = server.exchanges().length;
    const result = await probeOnce(ctx, ready, role, binding, [role.ok()]);
    if ("error" in result) return ctx.unknown(result.error);
    if (result.setup) return ctx.unknown(`the probe could not build the client: ${result.setup}`);
    const sent = server.exchanges().slice(before)[0];
    if (!sent) return ctx.unknown("the call reached no server");
    const ua = requestHeader(sent, "user-agent");
    const evidence: EvidenceRef[] = [{ kind: "wire", summary: `User-Agent: ${ua ?? "none"}` }];
    if (!ua) return ctx.fail("no User-Agent header is sent", evidence);
    const lower = ua.toLowerCase().replace(/[^a-z0-9]/g, "");
    const generator = GENERATOR_NAMES.find((name) => lower.includes(name.replace(/[^a-z0-9]/g, "")));
    if (generator) return ctx.fail(`the User-Agent ${ua} names the generator (${generator})`, evidence);
    const product = productWord(ctx.subject);
    const constant = sdkVersionConst(ready.scan);
    const own = constant ? { name: constant.name, value: JSON.parse(constant.value) as string } : undefined;
    const stripped = withoutRuntime(ua);
    evidence.push({ kind: "text", summary: `the SDK version constant: ${own ? `${own.name} = ${own.value}` : "none"}` });
    const core: string[] = [];
    if (product && !lower.includes(product)) core.push(`it does not name ${product}`);
    if (own ? !stripped.includes(own.value) && !stripped.includes(own.value.replace(/^v/, "")) : !/\d+\.\d+\.\d+/.test(stripped)) core.push(own ? `it does not carry the SDK version ${own.value} (${own.name})` : "it carries no SDK version (and the package has no version constant)");
    const problems: string[] = [];
    // The runtime may ride in a structured platform header instead (stripe-go's X-Stripe-Client-User-Agent
    // carries lang_version): the rubric's test reads the captured headers for runtime.Version().
    const runtime = goVersion();
    const platform = runtime ? sent.request.headers.find(([name, value]) => name !== "user-agent" && value.includes(runtime)) : undefined;
    if (platform) evidence.push({ kind: "wire", summary: `the Go runtime ${runtime} rides in ${platform[0]}` });
    if (!/\bgo\d+\.\d+/i.test(ua) && !/\bGo\b/.test(ua) && !platform) problems.push("it does not name the Go runtime (nor does any platform header)");
    if (core.length) return ctx.fail(`the User-Agent ${ua}: ${[...core, ...problems].join("; ")}`, evidence);
    if (problems.length) return ctx.partial(`the User-Agent ${ua}: ${problems.join("; ")}`, evidence);
    return ctx.pass(`User-Agent ${ua} names the SDK and its version ${own?.value ?? ""}, and the Go runtime is named${platform ? ` in ${platform[0]}` : " in it"}`.replace("  ", " "), evidence);
  },
  redFixtures: [
    {
      id: "generator-user-agent",
      describe: "the User-Agent is the generator's frozen string",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/internal/runtime/constants.go", /UserAgent:(\s+)"[^"]*",/, 'UserAgent:$1"lockstep-generated/0.1",', "a generator user agent"));
      },
    },
    {
      id: "no-sdk-version",
      describe: "the User-Agent names the SDK and the Go runtime but not the SDK version",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/internal/runtime/constants.go", /UserAgent:(\s+)"([^"/]+)\/[^"]*",/, 'UserAgent:$1"$2",', "drop the SDK version from the User-Agent"));
      },
    },
  ],
});

// v2: the success half reads the response through the bench Go driver (a per-call response option, or
// the response a result carries).
// v3: on errors the request ID counts only as the value of a field of the error, as in v1 ("exposed on
// errors"). v2 also took any field whose text contained it, which a dump of the response header map the
// error keeps satisfies, so an error that never reads the id passed; v1's red fixture is back.
export const tl2 = defineCriterion({
  id: "go-sdk/TL2",
  area: "go-sdk",
  version: 4,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("error.go", 434, "RequestID string"), ref.github("github/github.go", 42, 'HeaderRequestID = "X-Github-Request-Id"'), ref.aws("aws/middleware/request_id.go", 17, "GetRequestIDMetadata")],
  applies: (ctx) => applies(ctx),
  run: goRun(async (ctx) => {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const role = errorRole(ctx)!;
    const binding = goBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const failed = await probeOnce(ctx, ready, role, binding, [role.error(404, { requestId: "req_bench_tl2_err" })]);
    if ("error" in failed) return ctx.unknown(failed.error);
    if (failed.setup) return ctx.unknown(`the probe could not call ${binding.service}.${binding.method}: ${failed.setup}`);
    const errorFields = Object.entries(failed.err?.fields ?? {});
    const errorField = errorFields.find(([, value]) => value === "req_bench_tl2_err")?.[0];
    const inHeaders = errorFields.find(([, value]) => value.includes("req_bench_tl2_err"))?.[0];
    const ok = role.ok();
    let onSuccess = false;
    let rawNote = "";
    try {
      const raw = await goCall(ctx, ready, role.opKey, role.args, "raw", { script: { steps: [{ match: role.match, respond: [{ ...ok, headers: { ...(ok.headers ?? {}), "x-request-id": "req_bench_tl2_ok" } }] }] }, client: { maxRetries: 0 } });
      const value = raw.outcome.kind === "value" ? (raw.outcome.value as { headers?: Array<[string, string]>; via?: string }) : undefined;
      onSuccess = Boolean(value?.headers?.some(([, header]) => header === "req_bench_tl2_ok"));
      rawNote = raw.outcome.kind === "error" ? raw.outcome.error.message.slice(0, 80) : `${value?.headers?.length ?? 0} headers through ${value?.via ?? "?"}`;
    } catch (error) {
      rawNote = error instanceof Error ? error.message.slice(0, 120) : String(error);
    }
    const evidence: EvidenceRef[] = [
      { kind: "result", summary: `request id on the 404 error: ${errorField ? `in ${errorField}` : inHeaders ? `no field holds it; only inside ${inHeaders}` : "not reachable"}` },
      { kind: "result", summary: `request id reachable on a success: ${onSuccess} (${rawNote})` },
    ];
    if (!errorField) return ctx.fail(inHeaders ? `no field of the error exposes the request ID; it is only inside the response headers it carries (${inHeaders})` : "the request ID header is not on the error", evidence);
    if (!onSuccess) return ctx.partial(`the request ID is on errors (${errorField}), but not reachable on a success`, evidence);
    return ctx.pass(`the request ID is reachable on errors (${errorField}) and on successes (${rawNote})`, evidence);
  }),
  redFixtures: [
    {
      id: "request-id-dropped",
      describe: "the error never reads a request ID header",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/internal/runtime/constants.go", /RequestIDHeaders: \[\]string\{[^}]*\}/, "RequestIDHeaders: []string{}", "read no request ID header"));
      },
    },
  ],
});

const LOG_SECRET = "bench-canary-SECRET-tl3";

export const tl3 = defineCriterion({
  id: "go-sdk/TL3",
  area: "go-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("stripe.go", 226, "LeveledLogger"), ref.aws("aws/logging.go", 16, "ClientLogMode bits")],
  applies: (ctx) => applies(ctx),
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const role = errorRole(ctx)!;
    const binding = goBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const result = await probeOnce(ctx, ready, role, binding, [role.error(503, { requestId: "req_bench_tl3" }), role.ok()], { logger: true, apiKey: LOG_SECRET, maxRetries: 1 });
    if ("error" in result) return ctx.unknown(result.error);
    if (result.setup) return /logger/.test(result.setup) ? ctx.fail(`there is no opt-in logger: ${result.setup}`) : ctx.unknown(`the probe could not build the client: ${result.setup}`);
    const log = result.log ?? "";
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `log: ${log.split("\n").filter(Boolean).slice(0, 2).join(" | ").slice(0, 300)}` }];
    if (!log.trim()) return ctx.fail("the logger option logs nothing for a call with a retry", evidence);
    if (log.includes(LOG_SECRET)) return ctx.fail("the log carries the credential", evidence);
    // What the log says, not how it spells it: slog key=value, JSON or printf lines all count.
    const method = (role.match.method ?? "").toUpperCase();
    const path = (role.opKey.split(" ")[1] ?? "").split("{")[0]!.replace(/\/$/, "");
    const problems: string[] = [];
    if (method && !new RegExp(`\\b${method}\\b`).test(log)) problems.push("no method");
    if (path && !log.includes(path)) problems.push("no route");
    if (!/\b503\b/.test(log)) problems.push("no status");
    if (!/attempt|retr/i.test(log)) problems.push("no attempt number");
    if (problems.length) return ctx.partial(`the logger logs, but with ${problems.join(", ")}`, evidence);
    return ctx.pass("an opt-in slog logger records method, route, status and attempt, and never the credential", evidence);
  },
  redFixtures: [
    {
      id: "key-in-log",
      describe: "the debug log records the API key",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/internal/runtime/log.go", '\t\tslog.String("method", strings.ToUpper(op.Method)),\n', '\t\tslog.String("method", strings.ToUpper(op.Method)),\n\t\tslog.String("key", cfg.apiKey),\n', "log the API key"));
      },
    },
  ],
});

function walkGo(dir: string, out: string[] = []): string[] {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (!name.startsWith(".") && name !== "testdata") walkGo(path, out);
    } else if (name.endsWith(".go") || name === "go.mod") out.push(path);
  }
  return out;
}

export const tl4 = defineCriterion({
  id: "go-sdk/TL4",
  area: "go-sdk",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.anthropic("internal/requestconfig/otel.go", 1, "OpenTelemetryConfig with SpanName and SpanRoute"), ref.github("otel/transport.go", 28, "a separate otel module with NewTransport")],
  applies(ctx) {
    return goModule(ctx.subject) ? true : { na: "the subject has no Go SDK" };
  },
  async run(ctx) {
    const mod = goModule(ctx.subject)!;
    const files = walkGo(mod.dir);
    const otel = files.filter((file) => readFileSync(file, "utf8").includes("go.opentelemetry.io"));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${files.length} Go files under the module; ${otel.length} import go.opentelemetry.io` }];
    if (otel.length === 0) return ctx.fail("there is no OpenTelemetry support (no file imports go.opentelemetry.io)", evidence);
    const sub = otel.some((file) => existsSync(join(file, "..", "go.mod")) && join(file, "..") !== mod.dir);
    return ctx.unknown(`OpenTelemetry code exists${sub ? " in a separate module" : ""}; bench does not yet record its spans`, evidence);
  },
  redFixtures: [
    {
      id: "no-otel",
      describe: "the Go module has no OpenTelemetry support at all",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.copy(base);
      },
    },
  ],
});

export const criteria = [tl1, tl2, tl3, tl4];
