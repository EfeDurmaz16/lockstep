// docs telemetry rows, read off the wire and the SDK's own output: D1 (the User-Agent names the SDK,
// its version and language, platform headers name OS, arch, runtime and its version, and a retry says
// which attempt it is), D2 (debug logging switched on by the API's own env var, a log-level option and
// an injectable logger, one line per attempt, the credential redacted), D3 (the raw response and the
// request id are reachable per call: 20 concurrent calls each read their own id).
import { arch, platform } from "node:os";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { header, type Exchange, type Respond } from "../../../src/wirekit/index.js";
import { pyBinding, pyWorker, runProbe } from "../py-sdk/support.js";
import { envNames, LABEL, scriptOf, sdkTargets, tryWorker, tsBinding, tsProbe, tsProbeWorker, type SdkTarget } from "./probe.js";
import { ref } from "./refs.js";

const GENERATORS = /\b(lockstep|stainless|speakeasy|fern|openapi-generator|swagger-codegen|autorest|kiota|oapi-codegen|ogen)\b/i;
const LANGUAGE: Record<SdkTarget, RegExp> = { ts: /\b(js|javascript|node(js)?|typescript|ts)\b/i, python: /\b(python|py|cpython)\b/i, go: /\b(go|golang)\b/i };
const RUNTIME: Record<SdkTarget, RegExp> = { ts: /\b(node|nodejs|deno|bun)\b/i, python: /\b(cpython|python|pypy)\b/i, go: /\bgo\d|\bgo(lang)?\b/i };
const RUNTIME_VERSION: Record<SdkTarget, RegExp> = { ts: new RegExp(`(?<![\\d.])${process.versions.node.replace(/\./g, "\\.")}(?![\\d.])`), python: /(?<![\d.])3\.\d{1,2}\.\d{1,2}(?![\d.])/, go: /\bgo1\.\d+(\.\d+)?\b/ };
const OS_WORDS = [platform(), platform() === "darwin" ? "macos" : platform(), platform() === "darwin" ? "mac os" : platform()].map((word) => word.toLowerCase());
const ARCH_WORDS = [arch(), arch() === "arm64" ? "aarch64" : arch() === "x64" ? "x86_64" : arch(), arch() === "x64" ? "amd64" : arch()].map((word) => word.toLowerCase());

function brandOf(ctx: RunContext): string | undefined {
  const name = ctx.subject.manifest?.api.name ?? ctx.subject.manifest?.packages.ts?.name;
  return name?.replace(/^@[^/]+\//, "").split(/[^A-Za-z0-9]+/).find(Boolean)?.toLowerCase();
}

function allHeaderText(exchange: Exchange): string {
  return exchange.request.headers.map(([name, value]) => `${name}: ${value}`).join("\n").toLowerCase();
}

export const d1 = defineCriterion({
  id: "docs/D1",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("src/RequestSender.ts", 472, "X-Stripe-Client-User-Agent platform data"), ref.openai("src/internal/detect-platform.ts", 51, "OS, arch, runtime, runtime version headers")],
  applies(ctx) {
    if (!sdkTargets(ctx).length) return { na: "the subject ships no SDK" };
    return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const brand = brandOf(ctx);
    const evidence: EvidenceRef[] = [];
    const hard: string[] = [];
    const soft: string[] = [];
    let ran = 0;
    for (const target of sdkTargets(ctx)) {
      const worker = await tryWorker(ctx, target);
      if ("error" in worker) {
        evidence.push({ kind: "result", summary: `${LABEL[target]}: host did not start (${worker.error})` });
        continue;
      }
      const result = await worker.call(role.opKey, role.args, "call", { script: scriptOf(role, [{ status: 503 }, role.ok()]), options: { maxRetries: 2 } });
      const first = result.wire[0];
      if (!first) continue;
      ran += 1;
      const ua = header(first.request, "user-agent") ?? "";
      const text = allHeaderText(first);
      const second = result.wire[1];
      const retryHeader = second?.request.headers.find(([name, value]) => /retry|attempt/i.test(name) && /^\d+$/.test(value));
      const parts = {
        brand: Boolean(brand && ua.toLowerCase().includes(brand)),
        version: /\b\d+\.\d+\.\d+/.test(ua),
        language: LANGUAGE[target].test(ua) || first.request.headers.some(([name, value]) => /lang/i.test(name) && LANGUAGE[target].test(value)),
        os: OS_WORDS.some((word) => text.includes(word)),
        arch: ARCH_WORDS.some((word) => text.includes(word)),
        runtime: first.request.headers.some(([name, value]) => (name === "user-agent" || /runtime|platform|client-user-agent|lang/i.test(name)) && RUNTIME[target].test(value)),
        runtimeVersion: RUNTIME_VERSION[target].test(text),
        retry: Boolean(retryHeader),
      };
      evidence.push({ kind: "wire", summary: `${LABEL[target]}: User-Agent "${ua.slice(0, 120)}"; ${Object.entries(parts).map(([name, ok]) => `${name} ${ok ? "yes" : "no"}`).join(", ")}${retryHeader ? ` (${retryHeader[0]}: ${retryHeader[1]})` : ""}` });
      if (GENERATORS.test(ua)) hard.push(`${LABEL[target]}: the User-Agent names a generator`);
      if (!parts.brand || !parts.version) hard.push(`${LABEL[target]}: the User-Agent does not name the SDK${parts.brand ? "" : ` (${brand ?? "no brand"})`} and its version`);
      const missing = (["language", "os", "arch", "runtime", "runtimeVersion", "retry"] as const).filter((name) => !parts[name]);
      if (missing.length) soft.push(`${LABEL[target]}: no ${missing.join(", ")}`);
    }
    if (!ran) return ctx.unknown("no SDK host sent a request", evidence);
    if (hard.length) return ctx.fail([...hard, ...soft].join("; "), evidence);
    if (soft.length) return ctx.partial(soft.join("; "), evidence);
    return ctx.pass("every SDK's User-Agent names it, its version and language, platform headers name OS, arch, runtime and version, and a retry carries its count", evidence);
  },
  redFixtures: [
    {
      id: "generator-user-agent",
      describe: "the TS SDK sends a generator user agent with no version",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/options.mjs", 'export const USER_AGENT = "harbor/0.1.0";', 'export const USER_AGENT = "lockstep-generated";', "the generator's user agent"));
      },
    },
  ],
});

/** <PREFIX>_LOG from the credential env var (HARBOR_API_KEY gives HARBOR_LOG). */
function logEnv(ctx: RunContext, surface: "ts" | "python"): string | undefined {
  const credential = envNames(ctx.subject, surface).credential;
  const prefix = credential?.replace(/_(API_KEY|APIKEY|TOKEN|KEY|SECRET|ACCESS_TOKEN|AUTH_TOKEN|API_TOKEN)$/, "");
  return prefix && prefix !== credential ? `${prefix}_LOG` : undefined;
}

const CANARY = "bench-docs-d2-secret-91c";

/** Log lines that describe an HTTP attempt (a method, a path or a status). */
function attemptLines(lines: readonly string[], path: string): string[] {
  return lines.filter((line) => /\b(GET|POST|PUT|PATCH|DELETE)\b/.test(line) || line.includes(path) || /\b(503|200)\b/.test(line));
}

export const d2 = defineCriterion({
  id: "docs/D2",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 633, "OPENAI_LOG, logLevel and a custom logger"), ref.gh("pkg/cmd/root/help_topic.go", 42, "GH_DEBUG=api")],
  applies(ctx) {
    if (!sdkTargets(ctx).some((target) => target !== "go")) return { na: "the subject ships no TypeScript or Python SDK (go-sdk telemetry rows measure Go)" };
    return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const path = role.match.path ?? (role.match.pathPattern ?? "").replace(/^\^|\$$/g, "").replace(/\\\//g, "/").split("[")[0]!;
    const flaky = scriptOf(role, [{ status: 503 }, role.ok()]);
    const evidence: EvidenceRef[] = [];
    const none: string[] = [];
    const soft: string[] = [];
    const leaks: string[] = [];
    let ran = 0;
    for (const target of sdkTargets(ctx).filter((candidate): candidate is "ts" | "python" => candidate !== "go")) {
      const env = logEnv(ctx, target);
      if (target === "ts") {
        const binding = tsBinding(ctx.subject, role.opKey);
        if (!binding) continue;
        const credName = "apiKey";
        const worker = await tsProbeWorker(
          ctx,
          {
            "probe:env": { kind: "logs", binding, ...(env ? { env: { [env]: "debug" } } : {}) },
            "probe:off": { kind: "logs", binding },
            "probe:inject": { kind: "logs", binding, options: { logLevel: "debug" }, injectLogger: "logger" },
          },
          { credentials: { ...(ctx.subject.hosts?.ts?.credentials ? Object.fromEntries(Object.keys(ctx.subject.hosts.ts.credentials).map((name) => [name, CANARY])) : { [credName]: CANARY }) } },
        );
        if ("error" in worker) {
          evidence.push({ kind: "result", summary: `TypeScript: host did not start (${worker.error})` });
          continue;
        }
        ran += 1;
        const on = await tsProbe(worker, "probe:env", role.args, { script: flaky, options: { maxRetries: 2 } });
        const off = await tsProbe(worker, "probe:off", role.args, { script: flaky, options: { maxRetries: 2 } });
        const injected = await tsProbe(worker, "probe:inject", role.args, { script: flaky, options: { maxRetries: 2 } });
        const onLines = attemptLines(on.report?.logs ?? [], path);
        const offLines = attemptLines(off.report?.logs ?? [], path);
        const injectedLines = attemptLines(injected.report?.logs ?? [], path);
        const all = [...(on.report?.logs ?? []), ...(injected.report?.logs ?? [])];
        evidence.push({ kind: "result", summary: `TypeScript: ${env ?? "no env name"}=debug -> ${onLines.length} attempt lines (${on.wire.length} attempts), off -> ${offLines.length}; logger option with logLevel debug -> ${injectedLines.length}` });
        if (all.some((line) => line.includes(CANARY))) leaks.push("TypeScript: the credential is in a debug log line");
        if (!onLines.length && !injectedLines.length) none.push(`TypeScript: no debug log through ${env ?? "an env var"} or a logger option`);
        else {
          if (!onLines.length) soft.push(`TypeScript: ${env ?? "the env var"}=debug turns on no logging`);
          else if (offLines.length >= onLines.length) soft.push("TypeScript: logging is not opt-in (it logs without the env var)");
          if (onLines.length && onLines.length < on.wire.length) soft.push(`TypeScript: ${onLines.length} log lines for ${on.wire.length} attempts`);
          if (!injectedLines.length) soft.push("TypeScript: no injectable logger with a log level");
        }
      } else {
        const binding = pyBinding(ctx, role.opKey);
        if (!binding) continue;
        try {
          const worker = await pyWorker(ctx, { probes: { "probe:logs": { kind: "call", binding, logs: true, logsKeepLevel: true } } }, { ...(env ? { env: { [env]: "debug" } } : {}), credentials: Object.fromEntries(Object.keys(ctx.subject.hosts?.python?.credentials ?? { api_key: "" }).map((name) => [name, CANARY])) });
          ran += 1;
          const { report, wire } = await runProbe(worker, "probe:logs", role.args, { script: flaky, options: { maxRetries: 2 } });
          const lines = attemptLines(report?.logs ?? [], path);
          evidence.push({ kind: "result", summary: `Python: ${env ?? "no env name"}=debug, the SDK's own log level -> ${lines.length} attempt records for ${wire.length} attempts` });
          if ((report?.logs ?? []).some((line) => line.includes(CANARY))) leaks.push("Python: the credential is in a log record");
          if (!lines.length) none.push(`Python: ${env ?? "the env var"}=debug turns on no logging`);
          else if (lines.length < wire.length) soft.push(`Python: ${lines.length} log records for ${wire.length} attempts`);
        } catch (error) {
          evidence.push({ kind: "result", summary: `Python: host did not start (${error instanceof Error ? error.message.split("\n")[0] : String(error)})` });
        }
      }
    }
    if (!ran) return ctx.unknown("no SDK host could start", evidence);
    if (leaks.length || none.length) return ctx.fail([...leaks, ...none, ...soft].join("; "), evidence);
    if (soft.length) return ctx.partial(soft.join("; "), evidence);
    return ctx.pass("debug logging is opt-in through the API's env var, a log level and an injectable logger, one line per attempt, with the credential redacted", evidence);
  },
  redFixtures: [
    {
      id: "python-log-env-ignored",
      describe: "the Python SDK reads a log env var no user sets, and the TS SDK has no logger",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("src/harbor/_constants.py", '_LOG_ENV = "HARBOR_LOG"', '_LOG_ENV = "BENCH_NOBODY_SETS_THIS"', "the Python log switch moves to an unused name"));
      },
    },
  ],
});

export const d3 = defineCriterion({
  id: "docs/D3",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 470, "_request_id and .withResponse()"), ref.openaiPy("README.md", 862, "with_raw_response")],
  applies(ctx) {
    if (!sdkTargets(ctx).length) return { na: "the subject ships no SDK" };
    return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const evidence: EvidenceRef[] = [];
    const hard: string[] = [];
    const soft: string[] = [];
    let ran = 0;
    const N = 20;
    // Both common request-id headers carry the id: this row is about per-call isolation; E2 judges the header names.
    const responses: Respond[] = Array.from({ length: N }, (_, index) => ({ ...role.ok(), headers: { ...(role.ok().headers ?? {}), "x-request-id": `req_d3_${index}`, "request-id": `req_d3_${index}` } }));
    for (const target of sdkTargets(ctx)) {
      if (target === "ts") {
        const binding = tsBinding(ctx.subject, role.opKey);
        if (!binding) continue;
        const worker = await tsProbeWorker(ctx, { "probe:many": { kind: "concurrent", binding, n: N } });
        if ("error" in worker) continue;
        ran += 1;
        const { report } = await tsProbe(worker, "probe:many", role.args, { script: scriptOf(role, responses) });
        const ids = report?.ids ?? [];
        const own = ids.filter((id) => id.headerId && (!id.requestId || id.requestId === id.headerId));
        const distinct = new Set(own.map((id) => id.headerId)).size;
        const typedId = ids.filter((id) => id.requestId).length;
        evidence.push({ kind: "result", summary: `TypeScript: ${N} concurrent calls through ${ids.find((id) => id.via)?.via ?? "withResponse()"}: ${own.length} read their own response, ${distinct} distinct request ids, ${typedId} expose the id as a field${ids[0]?.error ? ` (${ids[0].error})` : ""}` });
        if (own.length < N || distinct < N) hard.push(`TypeScript: ${N - Math.min(own.length, distinct)} of ${N} concurrent calls cannot read their own raw response and request id`);
        else if (typedId < N) soft.push("TypeScript: the request id is only in the raw headers, not a field of the per-call result");
        continue;
      }
      const worker = await tryWorker(ctx, target);
      if ("error" in worker) continue;
      ran += 1;
      const got: string[] = [];
      let unsupported: string | undefined;
      for (let index = 0; index < 3; index += 1) {
        const result = await worker.call(role.opKey, role.args, "raw", { script: scriptOf(role, [responses[index]!]) }).catch((error: unknown) => {
          unsupported = error instanceof Error ? error.message : String(error);
          return undefined;
        });
        if (!result || result.outcome.kind !== "value") {
          unsupported ??= result?.outcome.kind === "error" ? result.outcome.error.message : "no raw form";
          break;
        }
        const value = result.outcome.value as { headers?: Array<[string, string]> | Record<string, string> };
        const headers = Array.isArray(value.headers) ? value.headers : Object.entries(value.headers ?? {});
        const id = headers.find(([name]) => name.toLowerCase() === "x-request-id")?.[1];
        if (id) got.push(id);
      }
      evidence.push({ kind: "result", summary: `${LABEL[target]}: per-call raw response ${unsupported ? `not available (${unsupported.slice(0, 100)})` : `gives ${got.length} of 3 request ids: ${got.join(", ")}`}` });
      if (unsupported || got.length < 3 || new Set(got).size < 3) soft.push(`${LABEL[target]}: no per-call raw response with the request id`);
    }
    if (!ran) return ctx.unknown("no SDK host could start", evidence);
    if (hard.length) return ctx.fail([...hard, ...soft].join("; "), evidence);
    if (soft.length) return ctx.partial(soft.join("; "), evidence);
    return ctx.pass(`every SDK gives each call its own raw response and request id; ${N} concurrent TypeScript calls each read their own`, evidence);
  },
  redFixtures: [
    {
      id: "no-with-response",
      describe: "the TS SDK's per-call raw response and request id are gone",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/api-promise.mjs", "    withResponse() {", "    benchWithoutResponse() {", "remove withResponse()"), replaceInFile("dist/sdk/core/api-promise.mjs", "    asResponse() {", "    benchWithoutAsResponse() {", "remove asResponse()"));
      },
    },
  ],
});

export const telemetryCriteria = [d1, d2, d3];
