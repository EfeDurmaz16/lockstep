// py-sdk auth rows (security): A1 (buyer-first) credentials from the constructor, then an API-named env
// var, and a missing credential fails at construction naming both; A2 credential hygiene (no shared
// env names, no auth across origins, secrets kept out of errors, state and logs); A3 every declared
// scheme works and a callable credential rotates. All read by behavior through the Python host.
import { WirekitError, startRecordingServer, type Exchange } from "../../../src/wirekit/index.js";
import type { OwnedRunContext } from "../../core/context.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles } from "../../core/mutation.js";
import type { RoleBinding } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { describeRequest, wireCarries } from "../../core/wire.js";
import { credentialCandidates } from "../../facts/credential-env.js";
import { ref } from "./refs.js";
import { brandPrefix, NO_ARGS, pyBinding, pyPackage, pyWorker, rawSpecOperation, readText, runProbe, specDeref } from "./support.js";

/** Local proxies that refuse, so a request that ignores the scripted base URL never leaves the machine. */
export const NO_EGRESS: Record<string, string> = {
  HTTP_PROXY: "http://127.0.0.1:9",
  HTTPS_PROXY: "http://127.0.0.1:9",
  ALL_PROXY: "http://127.0.0.1:9",
  http_proxy: "http://127.0.0.1:9",
  https_proxy: "http://127.0.0.1:9",
  NO_PROXY: "127.0.0.1,localhost",
  no_proxy: "127.0.0.1,localhost",
};

function callRole(ctx: Pick<RunContext, "role">) {
  return ctx.role("get") ?? ctx.role("list");
}

/** Base URL env names the kit names: the manifest's, else any *_BASE_URL in its docs. */
function baseUrlEnvNames(ctx: RunContext): string[] {
  const names = new Set<string>();
  const declared = ctx.subject.manifest?.env.python?.baseUrl;
  if (declared) names.add(declared);
  for (const file of ["README.md", "AGENTS.md"]) for (const match of readText(`${ctx.subject.root}/${file}`)?.matchAll(/\b[A-Z][A-Z0-9_]*_BASE_URL\b/g) ?? []) names.add(match[0]);
  return [...names];
}

const ARGUMENT = /\b(api_key|token|auth|credential|apikey)\b/i;

export const a1 = defineCriterion({
  id: "py-sdk/A1",
  area: "py-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/openai/lib/_client_auth.py", 179, "reads OPENAI_API_KEY"),
    ref.openai("src/openai/lib/_client_auth.py", 200, "the missing-key error names the env var"),
    ref.stripe("stripe/_stripe_client.py", 163, "raises with a hint at construction"),
  ],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    if (!callRole(ctx)) return { na: "the API has no get or list operation to call" };
    return true;
  },
  async run(ctx) {
    const owned = ctx as OwnedRunContext;
    const role = callRole(ctx)!;
    const candidates = credentialCandidates(ctx);
    if (candidates.length === 0) return ctx.fail("no credential env name anywhere in the kit or its manifest");
    const unsetAll = Object.fromEntries(candidates.map((name) => [name, null]));
    const script = { steps: [{ match: role.match, respond: [role.ok()] }] };
    const evidence: EvidenceRef[] = [];

    // 1. Which env name puts the credential on the wire, one at a time, with no credential argument.
    const worker = await ctx.worker("python", { credentials: {}, env: { ...unsetAll, ...NO_EGRESS, [candidates[0]!]: "bench-canary-a1-0" } }).catch(() => ctx.worker("python"));
    const reached: string[] = [];
    for (const [index, name] of candidates.entries()) {
      const canary = `bench-canary-a1-${index}`;
      try {
        await worker.load(owned.loadSpec("python", { credentials: {}, env: { ...unsetAll, ...NO_EGRESS, [name]: canary } }));
      } catch {
        continue;
      }
      const result = await worker.call(role.opKey, role.args, "call", { script });
      if (result.wire.some((exchange) => wireCarries(exchange, canary))) {
        reached.push(name);
        evidence.push({ kind: "wire", summary: `${name}=<canary> put the canary on ${describeRequest(result.wire[0]!)}` });
      }
    }
    if (reached.length === 0) return ctx.fail(`no env name puts the credential on the wire (tried ${candidates.join(", ")})`, evidence);
    const envName = reached[0]!;
    const prefix = brandPrefix(ctx.subject);
    if (prefix && !envName.startsWith(`${prefix}_`)) return ctx.fail(`the credential env ${envName} is not named after the API (${prefix}_...)`, evidence);
    const doubled = /_API_API_KEY$/.test(envName);

    // 2. No argument, no env: construction should raise, naming the env var and the argument.
    let early = false;
    let late = false;
    let note = "";
    try {
      await worker.load(owned.loadSpec("python", { credentials: {}, env: { ...unsetAll, ...NO_EGRESS } }));
      const result = await worker.call(role.opKey, role.args, "call", { script });
      if (result.outcome.kind === "error" && result.wire.length === 0) {
        late = result.outcome.error.message.includes(envName) && ARGUMENT.test(result.outcome.error.message);
        note = `construction succeeds; the call raises before sending: ${result.outcome.error.className}: ${result.outcome.error.message.slice(0, 160)}`;
      } else note = `with no key the call went out (${result.wire.length} requests) and gave ${result.outcome.kind}`;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      early = error instanceof WirekitError && error.code === "load-failed" && message.includes(envName) && ARGUMENT.test(message);
      note = `construction raises: ${message.slice(0, 200)}`;
    }
    evidence.push({ kind: "result", summary: note });

    // 3. The base URL from its env var: the client is built without base_url, the env names the server.
    const pkg = pyPackage(ctx.subject);
    const baseNames = baseUrlEnvNames(ctx).filter((name) => !prefix || name.startsWith(`${prefix}_`));
    let baseFromEnv: boolean | undefined;
    if (pkg?.clientClass && baseNames.length) {
      const server = await ctx.server();
      const binding = pyBinding(ctx, role.opKey);
      if (binding) {
        const probes = { "probe:base-url": { kind: "call" as const, binding } };
        const base = await pyWorker(ctx, { probes, construct: { clientClass: pkg.clientClass, omitBaseUrl: true } }, { env: { ...NO_EGRESS, [baseNames[0]!]: server.url } }).catch(() => undefined);
        if (base) {
          const { report, wire } = await runProbe(base, "probe:base-url", role.args, { script, options: { maxRetries: 0, timeoutMs: 3_000 } });
          baseFromEnv = wire.length > 0;
          evidence.push({ kind: "wire", summary: `${baseNames[0]}=<server> with no base_url: ${wire.length} requests reached the server${report && !report.ok ? ` (${report.name}: ${String(report.str).slice(0, 100)})` : ""}` });
        }
      }
    }

    if (!early && !late) return ctx.fail(`a missing credential does not fail before sending with a message naming ${envName} and the argument: ${note}`, evidence);
    const gaps: string[] = [];
    if (!early) gaps.push("a missing key fails only at the first call, not at construction");
    if (doubled) gaps.push(`the env name ${envName} repeats API`);
    if (baseFromEnv === false) gaps.push(`${baseNames[0]} is not read for the base URL`);
    if (baseFromEnv === undefined) gaps.push("the base URL env var could not be checked (no client class or no *_BASE_URL name)");
    if (gaps.length) return ctx.partial(`${envName} is read; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`${envName} is read, ${baseNames[0]} sets the base URL, and a missing key raises at construction naming both the env var and the argument`, evidence);
  },
  redFixtures: [
    {
      id: "no-env-read",
      describe: "the SDK never reads its credential env var",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("src/harbor/_runtime/_auth.py", "            if value is None:\n                value = _env(env, scheme.env)\n", "", "do not read the credential env var"));
      },
    },
  ],
});

const GENERIC_ENV = ["LOCKSTEP_TOKEN", "API_KEY", "API_TOKEN", "TOKEN", "ACCESS_TOKEN", "AUTH_TOKEN", "BEARER_TOKEN", "SECRET_KEY", "CLIENT_SECRET"];

function credentialNames(ctx: RunContext): string[] {
  const spec = (ctx as OwnedRunContext).loadSpec("python");
  return Object.keys(spec.credentials ?? {});
}

function containsSecret(value: unknown, secret: string): boolean {
  return JSON.stringify(value ?? null).includes(secret);
}

export const a2 = defineCriterion({
  id: "py-sdk/A2",
  area: "py-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.httpx("httpx/_client.py", 546, "drops Authorization on a cross-origin redirect"),
    ref.azureGuide("docs/python/implementation.md", 155, "python-logging-sensitive-info"),
  ],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    if (!callRole(ctx)) return { na: "the API has no get or list operation to call" };
    return true;
  },
  async run(ctx) {
    const owned = ctx as OwnedRunContext;
    const role = callRole(ctx)!;
    const binding = pyBinding(ctx, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no python binding for ${role.opKey}`);
    const evidence: EvidenceRef[] = [];
    const failures: string[] = [];
    const partials: string[] = [];
    // The API's own names: the python surface's declared one and any candidate named after the API.
    // Every other name (a shared LOCKSTEP_TOKEN, a bare API_KEY) is someone else's credential.
    const prefix = brandPrefix(ctx.subject);
    const declared = ctx.subject.manifest?.env.python?.credential;
    const own = new Set([...credentialCandidates(ctx).filter((name) => prefix && name.startsWith(`${prefix}_`)), ...(declared ? [declared] : [])]);
    const generic = GENERIC_ENV.filter((name) => !own.has(name));
    const canary = "bench-generic-canary-a2";
    const okScript = { steps: [{ match: role.match, respond: [role.ok()] }] };

    // 1. A credential under a generic or another vendor's env name never reaches this API.
    const env: Record<string, string | null> = { ...NO_EGRESS, ...Object.fromEntries([...own].map((name) => [name, null])), ...Object.fromEntries(generic.map((name) => [name, canary])) };
    const isolated = await ctx.worker("python", { credentials: {}, env }).catch(() => undefined);
    if (isolated) {
      const result = await isolated.call(role.opKey, role.args, "call", { script: okScript, options: { maxRetries: 0 } });
      const leaked = result.wire.some((exchange) => wireCarries(exchange, canary));
      evidence.push({ kind: "wire", summary: `generic env names (${generic.slice(0, 4).join(", ")}, ...) set: ${result.wire.length} requests, canary ${leaked ? "sent" : "not sent"}` });
      if (leaked) failures.push("a credential from a generic env name reached the API");
    } else evidence.push({ kind: "result", summary: "with only generic env names set the client refused to construct (nothing sent)" });

    const secret = "bench-secret-a2-7f3c";
    const credentials = Object.fromEntries((credentialNames(ctx).length ? credentialNames(ctx) : ["api_key"]).map((name) => [name, secret]));
    const probes = {
      "probe:error": { kind: "call" as const, binding, logs: true, state: true },
    };
    const worker = await pyWorker(ctx, { probes }, { credentials, env: NO_EGRESS });

    // 2. A redirect to another origin never carries the credential.
    const other = await startRecordingServer();
    try {
      other.load({ steps: [], fallback: role.ok() });
      const redirect = { steps: [{ match: role.match, respond: [{ status: 302, headers: { location: `${other.url}/bench-redirected` } }] }] };
      const { report } = await runProbe(worker, "probe:error", role.args, { script: redirect, options: { maxRetries: 0 } });
      const crossed = other.exchanges();
      const sent = crossed.some((exchange: Exchange) => wireCarries(exchange, secret));
      evidence.push({ kind: "wire", summary: `302 to another origin: ${crossed.length} requests there, credential ${sent ? "sent" : "not sent"}; the call gave ${report?.ok ? "a value" : `${report?.name ?? "?"}`}` });
      if (sent) failures.push("the credential followed a redirect to another origin");
    } finally {
      await other.close();
    }

    // 3. An error the server does not echo: the secret is not in str, repr, attributes, client state or logs.
    const plain = await runProbe(worker, "probe:error", role.args, { script: { steps: [{ match: role.match, respond: [role.error(404, { requestId: "req_a2" })] }] }, options: { maxRetries: 0 } });
    if (!plain.report) return ctx.unknown(`the probe did not run: ${plain.failure}`, evidence);
    const where = (["str", "repr", "attrs", "state", "logs"] as const).filter((field) => containsSecret(plain.report![field], secret));
    evidence.push({ kind: "result", summary: `404: ${plain.report.name}; secret in ${where.length ? where.join(", ") : "none of str, repr, attrs, client state, logs"}; ${plain.report.logs?.length ?? 0} log records` });
    if (where.length) failures.push(`the credential shows in ${where.join(", ")} of an ordinary error`);

    // 4. A server that echoes the key in its error body: the SDK should still keep it out of str and repr.
    const echoed = role.error(401, { requestId: "req_a2e" });
    const echoBody = { error: { message: `invalid key ${secret}`, type: "authentication_error" }, message: `invalid key ${secret}` };
    const echo = await runProbe(worker, "probe:error", role.args, { script: { steps: [{ match: role.match, respond: [{ ...echoed, body: { json: echoBody } }] }] }, options: { maxRetries: 0 } });
    const echoWhere = (["str", "repr"] as const).filter((field) => containsSecret(echo.report?.[field], secret));
    evidence.push({ kind: "result", summary: `401 that echoes the key: secret in ${echoWhere.length ? echoWhere.join(", ") : "neither str nor repr"}` });
    if (echoWhere.length) partials.push(`a key the server echoes in its error body shows in ${echoWhere.join(" and ")} of the error`);
    void owned;

    if (failures.length) return ctx.fail(failures.join("; "), evidence);
    if (partials.length) return ctx.partial(`no generic env name, no cross-origin credential, nothing in errors, state or logs; but ${partials.join("; ")}`, evidence);
    return ctx.pass("no generic env name is read, no credential crosses origins, and the key stays out of errors, state and logs even when echoed", evidence);
  },
  redFixtures: [
    {
      id: "reads-a-generic-env",
      describe: "the SDK falls back to the shared LOCKSTEP_TOKEN env var",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("src/harbor/_runtime/_auth.py", "                value = _env(env, scheme.env)\n", '                value = _env(env, scheme.env) or _env(env, "LOCKSTEP_TOKEN")\n', "read the generic LOCKSTEP_TOKEN"),
        );
      },
    },
  ],
});

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** The spec's declared security schemes, refs resolved (OpenAPI 3 components or Swagger 2 securityDefinitions). */
function securitySchemes(ctx: Pick<RunContext, "spec">): Record<string, Json> | undefined {
  const root = ctx.spec()?.root;
  if (!isJson(root)) return undefined;
  const declared = isJson(root.components) && isJson(root.components.securitySchemes) ? root.components.securitySchemes : isJson(root.securityDefinitions) ? root.securityDefinitions : {};
  return Object.fromEntries(Object.entries(declared).flatMap(([name, raw]) => {
    const scheme = specDeref(root, raw);
    return isJson(scheme) ? [[name, scheme] as const] : [];
  }));
}

/**
 * The credential kinds of the API's declared schemes, from the spec (v2: bench's own reading of the
 * spec file, never the kit's ir.json; undefined when no spec is pinned). The scheme the role's operation
 * requires comes first. An OAuth2 or OpenID Connect access token goes out as a bearer token (RFC 6750).
 */
function declaredSchemes(ctx: Pick<RunContext, "spec">, role?: RoleBinding): Array<{ name: string; kind: string; in?: string; wire?: string }> | undefined {
  const schemes = securitySchemes(ctx);
  if (!schemes) return undefined;
  const out: Array<{ name: string; kind: string; in?: string; wire?: string }> = [];
  for (const name of Object.keys(schemes).sort()) {
    const scheme = schemes[name]!;
    const type = String(scheme.type ?? "").toLowerCase();
    const http = String(scheme.scheme ?? "").toLowerCase();
    if ((type === "http" && http === "bearer") || type === "oauth2" || type === "openidconnect") out.push({ name, kind: "bearer" });
    else if ((type === "http" && http === "basic") || type === "basic") out.push({ name, kind: "basic" });
    else if (type === "apikey" && typeof scheme.name === "string") out.push({ name, kind: "apiKey", in: scheme.in === "query" || scheme.in === "cookie" ? scheme.in : "header", wire: scheme.name });
  }
  const root = ctx.spec()!.root as Json;
  const op = rawSpecOperation(ctx, role);
  const requirements = Array.isArray(op?.security) ? op!.security : Array.isArray(root.security) ? root.security : [];
  const required = requirements.flatMap((entry) => (isJson(entry) ? Object.keys(entry) : [])).find((name) => out.some((scheme) => scheme.name === name));
  return required ? [...out.filter((scheme) => scheme.name === required), ...out.filter((scheme) => scheme.name !== required)] : out;
}

/** The spec declares an OAuth2 client-credentials flow. */
function declaresClientCredentials(ctx: Pick<RunContext, "spec">): boolean {
  return Object.values(securitySchemes(ctx) ?? {}).some((scheme) => String(scheme.type ?? "").toLowerCase() === "oauth2" && ((isJson(scheme.flows) && isJson(scheme.flows.clientCredentials)) || scheme.flow === "application"));
}

/** Credential options and return shapes bench tries for a rotating credential, most common first. */
const CALLABLE_FORMS: Array<{ kwarg: string; shape: "str" | "credential" }> = [
  { kwarg: "api_key", shape: "str" },
  { kwarg: "token", shape: "str" },
  { kwarg: "auth", shape: "str" },
  { kwarg: "auth", shape: "credential" },
];

export const a3 = defineCriterion({
  id: "py-sdk/A3",
  area: "py-sdk",
  // v2: the declared schemes are read from the spec (the operation's own requirement first), not the kit's ir.json.
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/openai/_client.py", 581, "api_key accepts a string or a callable"),
    ref.azureGuide("docs/python/design.md", 567, "python-auth-service-support"),
  ],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    if (!ctx.role("get") && !ctx.role("list")) return { na: "the API has no get or list operation to call" };
    const schemes = declaredSchemes(ctx, ctx.role("get") ?? ctx.role("list"));
    if (schemes && schemes.length === 0) return { na: "the API declares no security scheme" };
    return true;
  },
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const binding = pyBinding(ctx, role.opKey);
    const pkg = pyPackage(ctx.subject);
    if (!binding || !pkg?.clientClass) return ctx.unknown("no python binding or client class to construct");
    const evidence: EvidenceRef[] = [];
    const schemes = declaredSchemes(ctx, role);
    const kind = schemes?.[0]?.kind ?? "bearer";
    const probes = { "probe:call": { kind: "call" as const, binding } };

    // The declared scheme puts the default credential where the spec says.
    const placed = await pyWorker(ctx, { probes }, { env: NO_EGRESS });
    const first = await runProbe(placed, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
    const scheme = schemes?.[0];
    const where = first.wire[0];
    let placement: boolean | undefined;
    if (scheme && where) {
      const headerValue = (name: string) => where.request.headers.find(([key]) => key === name.toLowerCase())?.[1];
      if (scheme.kind === "bearer") placement = /^Bearer bench-canary/.test(headerValue("authorization") ?? "");
      else if (scheme.kind === "basic") placement = /^Basic /.test(headerValue("authorization") ?? "");
      else if (scheme.in === "query" && scheme.wire) placement = new URLSearchParams(where.request.query).get(scheme.wire)?.startsWith("bench-canary") ?? false;
      else if (scheme.in === "cookie" && scheme.wire) placement = (headerValue("cookie") ?? "").includes(`${scheme.wire}=bench-canary`);
      else if (scheme.wire) placement = (headerValue(scheme.wire) ?? "").startsWith("bench-canary");
      evidence.push({ kind: "wire", summary: `scheme ${scheme.name} (${scheme.kind}${scheme.in ? ` in ${scheme.in}` : ""}): credential ${placement ? "where the spec puts it" : "not where the spec puts it"}` });
    }

    // A callable credential is called again for every call and every attempt.
    let rotation: { form: string; calls: boolean; attempts: boolean } | undefined;
    for (const form of CALLABLE_FORMS) {
      const worker = await pyWorker(ctx, { probes, construct: { clientClass: pkg.clientClass, callableKwarg: form.kwarg, callableShape: form.shape, credentialKind: kind, tokenPrefix: "bench-rotate-" } }, { credentials: {}, env: NO_EGRESS }).catch(() => undefined);
      if (!worker) continue;
      const one = await runProbe(worker, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
      const two = await runProbe(worker, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
      const tokens = [...one.wire, ...two.wire].map((exchange) => /bench-rotate-\d+/.exec(JSON.stringify(exchange.request.headers) + exchange.request.query)?.[0]);
      if (!tokens[0]) continue;
      const retried = await runProbe(worker, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [role.error(503, { retryAfterS: 0 }), role.ok()] }] }, options: { maxRetries: 1 } });
      const attemptTokens = retried.wire.map((exchange) => /bench-rotate-\d+/.exec(JSON.stringify(exchange.request.headers) + exchange.request.query)?.[0]);
      rotation = { form: `${form.kwarg}=<function returning a ${form.shape === "str" ? "string" : "credential object"}>`, calls: Boolean(tokens[1]) && tokens[0] !== tokens[1], attempts: attemptTokens.length < 2 ? false : attemptTokens[0] !== attemptTokens[1] };
      evidence.push({ kind: "wire", summary: `${rotation.form}: calls sent ${JSON.stringify(tokens)}, a retried call sent ${JSON.stringify(attemptTokens)}` });
      break;
    }

    const oauth = declaresClientCredentials(ctx);
    if (oauth) evidence.push({ kind: "text", summary: "the spec declares an OAuth2 client-credentials flow; bench cannot route its absolute tokenUrl, so token fetch and refresh are not exercised" });
    if (placement === false) return ctx.fail("the credential does not reach the wire in the place the declared scheme names", evidence);
    if (!rotation) return ctx.fail(`no credential option takes a function (tried ${CALLABLE_FORMS.map((form) => form.kwarg).join(", ")})`, evidence);
    if (!rotation.calls) return ctx.fail(`${rotation.form} is accepted but called only once, so the credential cannot rotate`, evidence);
    const gaps: string[] = [];
    if (!rotation.attempts) gaps.push("a retry reuses the first attempt's credential");
    if (oauth) gaps.push("OAuth2 client credentials (token fetch, refresh) not exercised");
    if (placement === undefined) gaps.push(schemes ? "the scheme placement could not be read (no request reached the server)" : "the scheme placement could not be read (no pinned spec declares the API's schemes)");
    if (gaps.length) return ctx.partial(`${rotation.form} works; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`the declared scheme is placed as the spec says and ${rotation.form} is called per call and per attempt`, evidence);
  },
  redFixtures: [
    {
      id: "provider-called-once",
      describe: "a callable credential is resolved once and cached forever",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFiles(
            ["src/harbor/_runtime/_async/_client.py", "src/harbor/_runtime/_sync/_client.py"],
            "value = source() if callable(source) else source",
            'value = (self.__dict__.setdefault("_bench_cached", source()) if callable(source) else source)',
            "resolve a callable credential once",
          ),
        );
      },
    },
  ],
});

void NO_ARGS;
