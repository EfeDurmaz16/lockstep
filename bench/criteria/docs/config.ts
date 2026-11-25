// docs config rows, measured by calling every shipped SDK against the recording server:
// C1 (a client built with no arguments works from the API's own env vars, and a missing key fails
// before the network with a message that names the env var and the option), C2 (every client option
// can be overridden for one call, and a withOptions-style clone exists), C3 (the HTTP layer is
// injectable: a custom fetch sees every attempt, retries included).
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import { idempotentCreate } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import type { Exchange } from "../../../src/wirekit/index.js";
import { goBindingFor, goProbe, goReady, probeArgs } from "../go-sdk/support.js";
import { pyBinding, pyPackage, pyWorker, runProbe } from "../py-sdk/support.js";
import { credentialOptions, envNames, LABEL, scriptOf, sdkTargets, tryWorker, tsBinding, tsProbe, tsProbeWorker, type SdkTarget } from "./probe.js";
import { ref } from "./refs.js";

const CANARY = "bench-docs-c1-canary";

function carries(wire: readonly Exchange[], value: string): boolean {
  return wire.some((exchange) => exchange.request.headers.some(([, header]) => header.includes(value)) || decodeURIComponent(exchange.request.query).includes(value));
}

/** Credential option names an SDK commonly takes, besides the ones the host passes for this subject. */
const CREDENTIAL_OPTIONS = ["apiKey", "api_key", "token", "accessToken", "access_token", "bearerToken", "bearer_token", "authToken", "auth_token", "WithAPIKey", "WithToken", "WithAuthToken"];

function namesBoth(message: string, env: string, options: readonly string[]): { env: boolean; option: boolean } {
  return { env: message.includes(env), option: [...new Set([...options, ...CREDENTIAL_OPTIONS])].some((name) => new RegExp(`(^|[^A-Za-z0-9_])${name}([^A-Za-z0-9_]|$)`).test(message)) };
}

interface C1Result {
  target: SdkTarget;
  works?: boolean;
  quiet?: boolean;
  named?: { env: boolean; option: boolean };
  note: string;
  unknown?: string;
}

async function c1Ts(ctx: RunContext, cred: string, base: string | undefined): Promise<C1Result> {
  const role = (ctx.role("get") ?? ctx.role("list"))!;
  const binding = tsBinding(ctx.subject, role.opKey);
  if (!binding) return { target: "ts", note: "no TypeScript binding for the call", unknown: "no binding" };
  const server = await ctx.server();
  const env = (key: string | null): Record<string, string | null> => ({ [cred]: key, ...(base ? { [base]: server.url } : {}) });
  const set = await tsProbeWorker(ctx, { "probe:bare": { kind: "bare", binding } }, { env: env(CANARY) });
  if ("error" in set) return { target: "ts", note: `host did not start: ${set.error}`, unknown: set.error };
  const good = await tsProbe(set, "probe:bare", role.args, { script: scriptOf(role, [role.ok()]) });
  const unset = await tsProbeWorker(ctx, { "probe:bare": { kind: "bare", binding } }, { env: env(null) });
  if ("error" in unset) return { target: "ts", note: `host did not start: ${unset.error}`, unknown: unset.error };
  const bad = await tsProbe(unset, "probe:bare", role.args, { script: scriptOf(role, [role.ok()]) });
  const works = Boolean(good.report?.ok) && good.wire.length > 0 && carries(good.wire, CANARY);
  const message = `${bad.report?.message ?? ""} ${bad.report?.string ?? ""}`;
  const quiet = bad.wire.length === 0 && bad.report?.ok === false;
  const named = namesBoth(message, cred, credentialOptions(ctx, "ts"));
  return {
    target: "ts",
    works,
    quiet,
    named,
    note: `new Client() with ${cred}${base ? ` and ${base}` : ""} set: ${good.report?.ok ? `${good.wire.length} request(s), credential ${carries(good.wire, CANARY) ? "sent" : "not sent"}` : `failed (${good.report?.name ?? good.failure}: ${(good.report?.message ?? "").slice(0, 80)})`}; ${cred} unset: ${bad.report?.ok ? "the call succeeded" : `${bad.report?.phase ?? "call"} error after ${bad.wire.length} request(s): ${message.trim().slice(0, 120)}`}`,
  };
}

async function c1Py(ctx: RunContext, cred: string, base: string | undefined): Promise<C1Result> {
  const role = (ctx.role("get") ?? ctx.role("list"))!;
  const pkg = pyPackage(ctx.subject);
  const binding = pyBinding(ctx, role.opKey);
  if (!pkg?.clientClass || !binding) return { target: "python", note: "no Python client class or binding", unknown: "no binding" };
  const server = await ctx.server();
  const run = async (key: string | null) => {
    try {
      const worker = await pyWorker(ctx, { probes: { "probe:env": { kind: "call", binding } }, construct: { clientClass: pkg.clientClass!, omitBaseUrl: true } }, { credentials: {}, env: { [cred]: key, ...(base ? { [base]: server.url } : {}) } });
      return await runProbe(worker, "probe:env", role.args, { script: scriptOf(role, [role.ok()]) });
    } catch (error) {
      return { wire: [] as Exchange[], failure: error instanceof Error ? error.message.split("\n").slice(0, 3).join(" ") : String(error) };
    }
  };
  const good = await run(CANARY);
  if (good.failure && /toolchain-missing/.test(good.failure)) return { target: "python", note: good.failure, unknown: good.failure };
  const bad = await run(null);
  const works = Boolean(good.report?.ok) && good.wire.length > 0 && carries(good.wire, CANARY);
  const message = `${bad.report?.str ?? ""} ${bad.failure ?? ""}`;
  const quiet = bad.wire.length === 0 && !bad.report?.ok;
  return {
    target: "python",
    works,
    quiet,
    named: namesBoth(message, cred, credentialOptions(ctx, "python")),
    note: `Client() with ${cred} set: ${good.report?.ok ? `${good.wire.length} request(s), credential ${carries(good.wire, CANARY) ? "sent" : "not sent"}` : `failed (${(good.report?.str ?? good.failure ?? "").slice(0, 100)})`}; unset: ${bad.report?.ok ? "the call succeeded" : `error after ${bad.wire.length} request(s): ${message.trim().slice(0, 120)}`}`,
  };
}

async function c1Go(ctx: RunContext, cred: string, base: string | undefined): Promise<C1Result> {
  const role = (ctx.role("get") ?? ctx.role("list"))!;
  const binding = goBindingFor(ctx.subject, role.opKey);
  if (!binding) return { target: "go", note: "no Go binding", unknown: "no binding" };
  const ready = await goReady(ctx);
  if ("unknown" in ready) return { target: "go", note: ready.unknown, unknown: ready.unknown };
  const server = await ctx.server();
  server.load(scriptOf(role, [role.ok()]));
  const before = server.exchanges().length;
  const env = (key: string | null): Record<string, string | null> => ({ [cred]: key, ...(base ? { [base]: server.url } : {}) });
  const probed = await goProbe(ctx, ready.mod, ready.scan, [
    { id: "set", service: binding.service, method: binding.method, args: probeArgs(binding, role.args.path), noBaseUrl: Boolean(base), ...(base ? {} : { baseUrl: server.url }), env: env(CANARY), maxRetries: 0 },
  ]);
  const goodWire = server.exchanges().slice(before);
  const mid = server.exchanges().length;
  const probedBad = await goProbe(ctx, ready.mod, ready.scan, [
    { id: "unset", service: binding.service, method: binding.method, args: probeArgs(binding, role.args.path), noBaseUrl: Boolean(base), ...(base ? {} : { baseUrl: server.url }), env: env(null), maxRetries: 0 },
  ]);
  const badWire = server.exchanges().slice(mid);
  if (!probed.results || !probedBad.results) return { target: "go", note: probed.error ?? probedBad.error ?? "the probe did not run", unknown: probed.error ?? probedBad.error ?? "probe" };
  const good = probed.results[0]!;
  const bad = probedBad.results[0]!;
  const message = `${bad.setup ?? ""} ${bad.err?.error ?? ""}`;
  return {
    target: "go",
    works: good.ok && goodWire.length > 0 && carries(goodWire, CANARY),
    quiet: !bad.ok && badWire.length === 0,
    named: namesBoth(message, cred, ["WithAPIKey", "APIKey", ...credentialOptions(ctx, "go")]),
    note: `NewClient() with ${cred} set: ${good.ok ? `${goodWire.length} request(s), credential ${carries(goodWire, CANARY) ? "sent" : "not sent"}` : `failed (${good.setup ?? good.err?.error ?? ""})`}; unset: ${bad.ok ? "the call succeeded" : `error after ${badWire.length} request(s): ${message.trim().slice(0, 120)}`}`,
  };
}

export const c1 = defineCriterion({
  id: "docs/C1",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/client.ts", 632, "missing key: names apiKey and OPENAI_API_KEY"), ref.openai("README.md", 25, "new OpenAI() reads OPENAI_API_KEY")],
  applies(ctx) {
    if (!sdkTargets(ctx).length) return { na: "the subject ships no SDK" };
    return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const results: C1Result[] = [];
    for (const target of sdkTargets(ctx)) {
      const { credential, baseUrl } = envNames(ctx.subject, target);
      if (!credential) {
        results.push({ target, note: "the subject declares no credential env var for this SDK", works: false, quiet: false, named: { env: false, option: false } });
        continue;
      }
      const result = target === "ts" ? await c1Ts(ctx, credential, baseUrl) : target === "python" ? await c1Py(ctx, credential, baseUrl) : await c1Go(ctx, credential, baseUrl);
      results.push(result);
      evidence.push({ kind: "wire", summary: `${LABEL[target]}: ${result.note}` });
    }
    const measured = results.filter((result) => !result.unknown);
    const unmeasured = results.filter((result) => result.unknown);
    if (!measured.length) return ctx.unknown(`no SDK could be driven: ${unmeasured.map((result) => `${LABEL[result.target]} ${result.unknown}`).join("; ")}`, evidence);
    const broken = measured.filter((result) => !result.works).map((result) => `${LABEL[result.target]}: a client built with no arguments does not work from the env vars`);
    const loud = measured.filter((result) => result.works && !result.quiet).map((result) => `${LABEL[result.target]}: a missing key does not fail before the network`);
    const vague = measured.filter((result) => result.works && result.quiet && !(result.named?.env && result.named?.option)).map((result) => `${LABEL[result.target]}: the missing-key message names ${result.named?.env ? "the env var but not the option" : result.named?.option ? "the option but not the env var" : "neither the env var nor the option"}`);
    if (broken.length || loud.length) return ctx.fail([...broken, ...loud, ...vague].join("; "), evidence);
    if (vague.length) return ctx.partial(vague.join("; "), evidence);
    if (unmeasured.length) return ctx.unknown(`${measured.map((result) => LABEL[result.target]).join(", ")} pass; ${unmeasured.map((result) => `${LABEL[result.target]} not measured (${result.unknown})`).join("; ")}`, evidence);
    return ctx.pass(`every shipped SDK builds with no arguments from its env vars, and a missing key fails before the network naming the env var and the option`, evidence);
  },
  redFixtures: [
    {
      id: "env-key-ignored",
      describe: "the TS client never reads the API key env var",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/client.mjs", "envValue(API_KEY_ENV) : undefined", "undefined : undefined", "do not read HARBOR_API_KEY"));
      },
    },
  ],
});

export const c2 = defineCriterion({
  id: "docs/C2",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 416, "client default plus per-request maxRetries and timeout"), ref.openai("src/client.ts", 1, "withOptions clone")],
  applies(ctx) {
    if (!sdkTargets(ctx).some((target) => target !== "go")) return { na: "the subject ships no TypeScript or Python SDK" };
    return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const evidence: EvidenceRef[] = [];
    const hard: string[] = [];
    const soft: string[] = [];
    let ran = 0;
    for (const target of sdkTargets(ctx).filter((candidate) => candidate !== "go")) {
      const worker = await tryWorker(ctx, target);
      if ("error" in worker) {
        evidence.push({ kind: "result", summary: `${LABEL[target]}: host did not start (${worker.error})` });
        continue;
      }
      ran += 1;
      const ok = scriptOf(role, [role.ok()]);
      // Per-request header: on that call only.
      const tagged = await worker.call(role.opKey, role.args, "call", { script: ok, options: { headers: { "x-bench-c2": "per-call" } } });
      const plain = await worker.call(role.opKey, role.args, "call", { script: ok });
      const headerOnce = tagged.wire.some((exchange) => exchange.request.headers.some(([name, value]) => name === "x-bench-c2" && value === "per-call")) && !plain.wire.some((exchange) => exchange.request.headers.some(([name]) => name === "x-bench-c2"));
      // Per-request retries: 0 retries sends once where the default retries.
      const flaky = scriptOf(role, [{ status: 503 }, { status: 503 }, role.ok()]);
      const noRetry = await worker.call(role.opKey, role.args, "call", { script: flaky, options: { maxRetries: 0 } });
      const defaults = await worker.call(role.opKey, role.args, "call", { script: flaky });
      const retriesOnce = noRetry.wire.length === 1 && defaults.wire.length > 1;
      // Per-request timeout: 400 ms on a 4 s response.
      const slow = { steps: [{ match: role.match, delayMs: 4_000, respond: [role.ok()] }] };
      const timed = await worker.call(role.opKey, role.args, "call", { script: slow, options: { timeoutMs: 400, maxRetries: 0 } });
      const timeoutOnce = timed.outcome.kind === "error" && timed.ms < 3_000;
      evidence.push({ kind: "wire", summary: `${LABEL[target]}: per-call header ${headerOnce ? "on that call only" : "not honored"}; maxRetries 0 -> ${noRetry.wire.length} attempt(s), default -> ${defaults.wire.length}; timeout 400 ms on a 4 s reply -> ${timed.outcome.kind === "error" ? `${timed.outcome.error.className} after ${timed.ms} ms` : `value after ${timed.ms} ms`}` });
      if (!headerOnce) hard.push(`${LABEL[target]}: per-request headers do not reach that call only${tagged.outcome.kind === "error" && !tagged.outcome.error.isSdkError ? ` (${tagged.outcome.error.message.slice(0, 80)})` : ""}`);
      if (!retriesOnce) hard.push(`${LABEL[target]}: per-request maxRetries is not honored (${noRetry.wire.length} attempts with 0, ${defaults.wire.length} by default)`);
      if (!timeoutOnce) hard.push(`${LABEL[target]}: a per-request timeout does not cut a slow call`);
      // Per-request idempotency key, where the API declares the header.
      const write = idempotentCreate(ctx);
      if (write?.idempotencyHeader) {
        const keyed = await worker.call(write.opKey, write.args, "call", { script: scriptOf(write, [write.ok()]), options: { idempotencyKey: "bench-docs-c2-key" } });
        const sent = keyed.wire.some((exchange) => exchange.request.headers.some(([, value]) => value === "bench-docs-c2-key"));
        evidence.push({ kind: "wire", summary: `${LABEL[target]}: per-call idempotency key ${sent ? "sent" : "not sent"} under ${write.idempotencyHeader}` });
        if (!sent) soft.push(`${LABEL[target]}: a per-request idempotency key is not sent`);
      }
      if (target === "ts") {
        const binding = tsBinding(ctx.subject, role.opKey);
        if (!binding) continue;
        const probe = await tsProbeWorker(ctx, { "probe:abort": { kind: "call", binding, abort: true }, "probe:clone": { kind: "clone", binding, header: ["x-bench-c2-clone", "clone"] }, "probe:plain": { kind: "call", binding } });
        if ("error" in probe) {
          soft.push(`TypeScript: the probe host did not start (${probe.error})`);
          continue;
        }
        const aborted = await tsProbe(probe, "probe:abort", role.args, { script: ok });
        const clone = await tsProbe(probe, "probe:clone", role.args, { script: ok });
        const original = await tsProbe(probe, "probe:plain", role.args, { script: ok });
        const cancelled = aborted.report?.ok === false && aborted.wire.length === 0;
        const cloneSent = clone.wire.some((exchange) => exchange.request.headers.some(([name]) => name === "x-bench-c2-clone"));
        const originalClean = !original.wire.some((exchange) => exchange.request.headers.some(([name]) => name === "x-bench-c2-clone"));
        evidence.push({ kind: "result", summary: `TypeScript: an aborted signal -> ${aborted.report?.ok ? "the call ran" : `${aborted.report?.name} with ${aborted.wire.length} request(s)`}; clone ${clone.report?.cloneMethod ?? "none"} ${cloneSent ? "sends its header" : "did not send its header"}, original ${originalClean ? "unchanged" : "changed"}` });
        if (!cancelled) soft.push("TypeScript: a per-request AbortSignal does not cancel the call");
        if (!clone.report?.cloneMethod) soft.push("TypeScript: the client has no withOptions-style clone");
        else if (!cloneSent || !originalClean) soft.push(`TypeScript: ${clone.report.cloneMethod}() does not give an independent client with its own defaults`);
      }
    }
    if (!ran) return ctx.unknown("no TypeScript or Python SDK host could start", evidence);
    // Five overrides per SDK (headers, retries, timeout, idempotency key, cancellation) plus the clone:
    // fail when an SDK misses two or more of the core three (headers, retries, timeout), else partial.
    const core = ["headers", "maxRetries", "timeout"];
    const bySdk = new Map<string, number>();
    for (const item of hard) {
      const sdk = item.split(":")[0]!;
      if (core.some((word) => item.includes(word === "headers" ? "headers" : word === "maxRetries" ? "maxRetries" : "timeout"))) bySdk.set(sdk, (bySdk.get(sdk) ?? 0) + 1);
    }
    if ([...bySdk.values()].some((count) => count >= 2)) return ctx.fail([...hard, ...soft].join("; "), evidence);
    if (hard.length || soft.length) return ctx.partial([...hard, ...soft].join("; "), evidence);
    return ctx.pass("headers, retries, timeout, idempotency key and cancellation can be set per request, and a withOptions clone keeps its own defaults", evidence);
  },
  redFixtures: [
    {
      id: "no-per-call-options",
      describe: "the TS SDK ignores per-request headers, maxRetries and timeout",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("dist/sdk/core/client.mjs", "if (opts?.headers) {", "if (false) {", "drop per-request headers"),
          replaceInFile("dist/sdk/core/client.mjs", "const requested = opts?.maxRetries ?? this.options.maxRetries", "const requested = this.options.maxRetries", "ignore per-request maxRetries"),
          replaceInFile("dist/sdk/core/client.mjs", "const timeoutMs = opts?.timeout ?? this.options.timeout ?? 80_000;", "const timeoutMs = this.options.timeout ?? 80_000;", "ignore per-request timeout"),
        );
      },
    },
  ],
});

export const c3 = defineCriterion({
  id: "docs/C3",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 734, "Customizing the fetch client"), ref.stripe("README.md", 362, "request and response events")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject ships no TypeScript SDK (this row measures the TypeScript transport; py-sdk/C5 and go-sdk rows measure theirs)" };
    return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const binding = tsBinding(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`no TypeScript binding for ${role.opKey}`);
    const worker = await tsProbeWorker(ctx, { "probe:fetch": { kind: "fetch", binding } });
    if ("error" in worker) return ctx.unknown(`the probe host did not start: ${worker.error}`);
    const result = await tsProbe(worker, "probe:fetch", role.args, { script: scriptOf(role, [{ status: 503 }, role.ok()]), options: { maxRetries: 2 } });
    if (!result.report) return ctx.unknown(`the probe failed: ${result.failure}`);
    const seen = result.report.fetchCalls ?? [];
    const attempts = result.wire.length;
    const numbered = seen.length > 1 && Object.entries(seen[1]!.headers).some(([name, value]) => /retry|attempt/i.test(name) && /^\d+$/.test(value));
    const evidence: EvidenceRef[] = [{ kind: "wire", summary: `custom fetch passed as \`fetch\`: it saw ${seen.length} of ${attempts} attempts on 503 then 200 (${result.report.ok ? "value" : `${result.report.name}`})${numbered ? "; the retry carries an attempt number header" : ""}` }];
    if (result.report.phase === "construct") return ctx.fail(`the client rejects a custom fetch: ${result.report.message?.slice(0, 160)}`, evidence);
    if (!seen.length) return ctx.fail("the HTTP layer is not injectable: a custom fetch passed to the client saw no request", evidence);
    if (seen.length < attempts) return ctx.partial(`a custom fetch sees ${seen.length} of ${attempts} attempts; retries bypass it`, evidence);
    if (!result.report.ok) return ctx.partial(`a custom fetch sees every attempt, but the call did not succeed after the retry (${result.report.name})`, evidence);
    return ctx.pass(`a custom fetch sees every attempt (${seen.length} of ${attempts}, the retry included), so a proxy, middleware or tracing can wrap each one`, evidence);
  },
  redFixtures: [
    {
      id: "custom-fetch-ignored",
      describe: "the TS SDK always uses the global fetch",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/client.mjs", "(this.options.fetch ?? globalThis.fetch)(request)", "(globalThis.fetch)(request)", "ignore the fetch option"));
      },
    },
  ],
});

export const configCriteria = [c1, c2, c3];

