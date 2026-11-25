// py-sdk retry rows (wire): R1 two retries by default with exponential backoff and jitter on connection
// errors, 408, 409, 429 and 5xx, a server hint (x-should-retry) wins, per-client and per-call settings;
// R2 (buyer-first) a write is retried only with one idempotency key reused on every attempt; R3 bounded
// waits: Retry-After and retry-after-ms honored up to a cap, above it no retry and retry_after set.
// Statuses and faults are scripted; the probe adapter records every sleep the SDK asks for.
import type { Exchange, Script } from "../../../src/wirekit/index.js";
import type { OwnedRunContext } from "../../core/context.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { requestHeader } from "../../core/wire.js";
import { NO_EGRESS } from "./auth.js";
import { ref } from "./refs.js";
import { idempotentCreate } from "../../core/roles.js";
import { errorWith, gaps, pyBinding, pyWorker, runProbe, type PyReport } from "./support.js";

function safeRole(ctx: Pick<RunContext, "role">) {
  return ctx.role("get") ?? ctx.role("list");
}

/** The waits between attempts: the sleeps the SDK asked for when the adapter saw them, else wire gaps in seconds. */
function waits(report: PyReport | undefined, wire: Exchange[]): number[] {
  const slept = report?.sleeps ?? [];
  if (slept.length >= wire.length - 1 && slept.length > 0) return slept;
  return gaps(wire).map((ms) => ms / 1000);
}

/** First waits sampled for the jitter check of R1. */
const JITTER_SAMPLES = 8;

export const r1 = defineCriterion({
  id: "py-sdk/R1",
  area: "py-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/openai/_constants.py", 8, "DEFAULT_MAX_RETRIES = 2"),
    ref.openai("src/openai/_base_client.py", 922, "_should_retry reads x-should-retry"),
    ref.botocore("botocore/retries/standard.py", 463, "transient codes"),
  ],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return safeRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const owned = ctx as OwnedRunContext;
    const role = safeRole(ctx)!;
    const binding = pyBinding(ctx, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no python binding for ${role.opKey}`);
    const probes = { "probe:call": { kind: "call" as const, binding } };
    // Every sleep is recorded and run as 10 ms: the delays the SDK asks for are read, not waited out.
    const config = { probes, recordSleeps: true, fastForwardS: 0 };
    const worker = await pyWorker(ctx, config, { env: NO_EGRESS });
    const evidence: EvidenceRef[] = [];
    const respond503 = role.error(503, { requestId: "req_503" });
    const statusScript = (...responds: Array<ReturnType<typeof role.error>>) => ({ steps: [{ match: role.match, respond: [...responds, role.ok()] }] });

    const base = await runProbe(worker, "probe:call", role.args, { script: statusScript(respond503, respond503) });
    if (!base.report) return ctx.unknown(`the probe did not run: ${base.failure}`);
    const delays = waits(base.report, base.wire);
    evidence.push({ kind: "wire", summary: `GET 503, 503, 200: ${base.wire.length} requests, ${base.report.ok ? "value" : base.report.name}, waits ${delays.map((s) => s.toFixed(3)).join(", ")} s` });
    if (base.wire.length < 3 || !base.report.ok) return ctx.fail(`a GET that meets two 503s makes ${base.wire.length} requests, not 3, by default`, evidence);

    const gapsFound: string[] = [];
    if (!(delays[1]! > delays[0]! * 1.3)) gapsFound.push(`the second wait (${delays[1]?.toFixed(3)} s) is not longer than the first (${delays[0]?.toFixed(3)} s)`);
    // v3: eight first waits, not three. Three draws from a real jitter range fall within 5 ms of each
    // other about once in 200 runs (openai-python draws from a 125 ms range; one run measured 0.476,
    // 0.472, 0.475 s and was graded "no jitter"); eight draws do so less than once in a billion.
    const firsts = [delays[0]!];
    for (let run = 0; run < JITTER_SAMPLES - 1; run += 1) {
      const again = await runProbe(worker, "probe:call", role.args, { script: statusScript(respond503) });
      const wait = waits(again.report, again.wire)[0];
      if (wait !== undefined) firsts.push(wait);
    }
    const spread = Math.max(...firsts) - Math.min(...firsts);
    evidence.push({ kind: "timing", summary: `first wait over ${firsts.length} runs: ${firsts.map((s) => s.toFixed(3)).join(", ")} s (spread ${spread.toFixed(3)} s)` });
    if (spread < 0.005) gapsFound.push("the first wait is the same on every run (no jitter)");

    const count = async (label: string, script: Script, options: Record<string, number> = {}, client = worker): Promise<number> => {
      const result = await runProbe(client, "probe:call", role.args, { script, options });
      // v2: a per-call setting the method takes no keyword for is applied the SDK's documented per-request
      // way, client.with_options(...).<method>(...) (openai-python); the evidence says which way was used.
      const via = result.report?.optionsVia ? ` (per call through ${String(result.report.optionsVia)})` : "";
      evidence.push({ kind: "wire", summary: `${label}: ${result.wire.length} requests${via}` });
      return result.wire.length;
    };
    if ((await count("400", statusScript(role.error(400)))) !== 1) gapsFound.push("a 400 is retried");
    for (const status of [408, 409, 429]) if ((await count(String(status), statusScript(role.error(status, { retryAfterS: 0 })))) < 2) gapsFound.push(`a ${status} is not retried`);
    if ((await count("500 with x-should-retry: false", statusScript(errorWith(role, 500, { "x-should-retry": "false" })))) !== 1) gapsFound.push("x-should-retry: false does not stop the retry");
    if ((await count("503 with per-call max_retries=0", statusScript(respond503), { maxRetries: 0 })) !== 1) gapsFound.push("per-call max_retries=0 does not disable retries");
    const reset = { steps: [{ match: role.match, fault: { kind: "reset" as const }, respond: [role.ok()] }] };
    if ((await count("reset, then 200", reset)) < 2) gapsFound.push("a reset connection is not retried");
    const hang = { steps: [{ match: role.match, fault: { kind: "hang" as const, ms: 3_000 }, respond: [role.ok()] }] };
    if ((await count("timeout, then 200", hang, { timeoutMs: 300 })) < 2) gapsFound.push("a timed-out attempt is not retried");

    const spec = owned.loadSpec("python");
    const capped = await ctx.worker("python", { env: NO_EGRESS, client: { ...(spec.client ?? {}), options: { ...(spec.client?.options ?? {}), max_retries: 0 } } }).catch(() => undefined);
    if (capped) {
      const result = await capped.call(role.opKey, role.args, "call", { script: statusScript(respond503) });
      evidence.push({ kind: "wire", summary: `client max_retries=0, 503: ${result.wire.length} requests` });
      if (result.wire.length !== 1) gapsFound.push("client-level max_retries=0 does not disable retries");
    } else gapsFound.push("the client does not take max_retries");

    if (gapsFound.length) return ctx.partial(`a GET is retried twice on 503; ${gapsFound.join("; ")}`, evidence);
    return ctx.pass("two retries by default on connection errors, timeouts, 408, 409, 429 and 5xx, with growing jittered waits; x-should-retry and max_retries (client and call) are honored", evidence);
  },
  redFixtures: [
    {
      id: "no-default-retries",
      describe: "the default retry budget is 0",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("src/harbor/_base_client.py", "(2 if (retry or (unsafe and _IDEMPOTENCY_HEADER in headers)) else 0)", "0", "no retries by default"));
      },
    },
  ],
});

const KEY_HEADERS = ["idempotency-key", "x-idempotency-key"];

export const r2 = defineCriterion({
  id: "py-sdk/R2",
  area: "py-sdk",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.stripe("stripe/_api_requestor.py", 672, "Idempotency-Key on every POST by default"),
    ref.openai("src/openai/_base_client.py", 1149, "one key kept across retries"),
  ],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return idempotentCreate(ctx) ? true : { na: "the API has no create operation" };
  },
  async run(ctx) {
    // The create that declares an idempotency header when the API has one, else the create role.
    const create = idempotentCreate(ctx)!;
    const header = (create.idempotencyHeader ?? "idempotency-key").toLowerCase();
    const keyOf = (exchange: Exchange): string | undefined => requestHeader(exchange, header) ?? KEY_HEADERS.map((name) => requestHeader(exchange, name)).find((value) => value !== undefined);
    const script = { steps: [{ match: create.match, respond: [create.error(503, { retryAfterS: 0 }), create.ok()] }] };
    const worker = await ctx.worker("python", { env: NO_EGRESS });
    const evidence: EvidenceRef[] = [];

    const bare = await worker.call(create.opKey, create.args, "call", { script });
    const bareKeys = bare.wire.map(keyOf);
    evidence.push({ kind: "wire", summary: `POST with no caller key, 503 then success: ${bare.wire.length} requests, keys ${JSON.stringify(bareKeys)}` });
    if (bare.outcome.kind === "error" && !bare.outcome.error.isSdkError) return ctx.unknown(`the create call could not be made: ${bare.outcome.error.message}`, evidence);
    if (bare.wire.length > 1 && (bareKeys.some((key) => !key) || new Set(bareKeys).size > 1)) return ctx.fail(`a POST was retried without one stable idempotency key (${JSON.stringify(bareKeys)})`, evidence);

    if (!create.idempotencyHeader) {
      return ctx.pass(bare.wire.length > 1 ? "the API declares no idempotency header; the SDK keyed the POST itself and reused the key on the retry" : "the API declares no idempotency header and a POST without a key is not retried", evidence);
    }
    const keyed = await worker.call(create.opKey, create.args, "call", { script, options: { idempotencyKey: "bench-key-r2" } });
    const keyedKeys = keyed.wire.map(keyOf);
    evidence.push({ kind: "wire", summary: `POST with caller key bench-key-r2: ${keyed.wire.length} requests, keys ${JSON.stringify(keyedKeys)}` });
    const callerOk = keyed.wire.length >= 2 && keyedKeys.every((key) => key === "bench-key-r2");
    const generated = bare.wire.length >= 2 && Boolean(bareKeys[0]) && new Set(bareKeys).size === 1;
    if (!generated) return ctx.fail(`${header} is declared but the SDK sends a POST once with no key${callerOk ? " (a caller-supplied key is reused across retries)" : ""}`, evidence);
    if (!callerOk) return ctx.partial(`${header} is declared: the SDK generates one key and reuses it, but a caller key is not used on every attempt`, evidence);
    return ctx.pass(`${header} is declared: the SDK generates one key per call, reuses it on the retry, and a caller key overrides it`, evidence);
  },
  redFixtures: [
    {
      id: "unkeyed-post-retried",
      describe: "a POST with no idempotency key is retried after a 503",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("src/harbor/_base_client.py", "retries = 0 if (unsafe and not retry and _IDEMPOTENCY_HEADER not in headers) else requested", "retries = 2", "retry every call twice"),
          replaceInFile("src/harbor/_base_client.py", "replayable = retry or not unsafe or _IDEMPOTENCY_HEADER in headers", "replayable = True", "treat every call as safe to replay"),
        );
      },
    },
  ],
});

export const r3 = defineCriterion({
  id: "py-sdk/R3",
  area: "py-sdk",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/openai/_constants.py", 14, "MAX_RETRY_AFTER_DELAY = 2 * 60"),
    ref.botocore("botocore/retries/quota.py", 4, "RetryQuota, capacity 500"),
  ],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return safeRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const role = safeRole(ctx)!;
    const binding = pyBinding(ctx, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no python binding for ${role.opKey}`);
    // Waits over 5 s are recorded and run as 10 ms; the call also gives up after 30 s in a thread.
    const probes = { "probe:call": { kind: "call" as const, binding, waitS: 30 } };
    const worker = await pyWorker(ctx, { probes, recordSleeps: true, fastForwardS: 5 }, { env: NO_EGRESS });
    const evidence: EvidenceRef[] = [];
    const script = (respond: ReturnType<typeof role.error>) => ({ steps: [{ match: role.match, respond: [respond, role.ok()] }] });

    const long = await runProbe(worker, "probe:call", role.args, { script: script(role.error(429, { retryAfterS: 3600 })) });
    if (!long.report) return ctx.unknown(`the probe did not run: ${long.failure}`);
    const longest = Math.max(0, ...(long.report.sleeps ?? []));
    const retryAfter = long.report.attrs?.retry_after;
    evidence.push({ kind: "wire", summary: `429 with Retry-After: 3600: ${long.wire.length} requests, ${long.report.timedOut ? "still waiting after 30 s" : long.report.ok ? "value" : `${long.report.name}`}, longest wait asked ${longest.toFixed(1)} s, retry_after ${JSON.stringify(retryAfter ?? null)}` });
    if (long.report.timedOut || longest > 120) return ctx.fail(`a Retry-After of 3600 s makes the SDK wait ${long.report.timedOut ? "past 30 s" : `${longest.toFixed(0)} s`}`, evidence);

    const gapsFound: string[] = [];
    if (long.wire.length > 1) gapsFound.push(`above the cap the SDK still retries after waiting ${longest.toFixed(0)} s instead of raising`);
    else if (typeof retryAfter !== "number" || retryAfter <= 0) gapsFound.push("the raised error has no retry_after");

    const seconds = await runProbe(worker, "probe:call", role.args, { script: script(role.error(429, { retryAfterS: 1 })) });
    const secondsWait = waits(seconds.report, seconds.wire)[0];
    evidence.push({ kind: "timing", summary: `Retry-After: 1: ${seconds.wire.length} requests, wait ${secondsWait?.toFixed(3) ?? "none"} s` });
    if (seconds.wire.length < 2 || secondsWait === undefined || secondsWait < 0.9 || secondsWait > 2.5) gapsFound.push("Retry-After: 1 is not honored");

    const ms = await runProbe(worker, "probe:call", role.args, { script: script(errorWith(role, 429, { "retry-after-ms": "300" })) });
    const msWait = waits(ms.report, ms.wire)[0];
    evidence.push({ kind: "timing", summary: `retry-after-ms: 300: ${ms.wire.length} requests, wait ${msWait?.toFixed(3) ?? "none"} s` });
    if (ms.wire.length < 2 || msWait === undefined || msWait < 0.25 || msWait > 0.9) gapsFound.push("retry-after-ms: 300 is not honored");

    if (gapsFound.length) return ctx.partial(`no wait over 120 s; ${gapsFound.join("; ")}`, evidence);
    return ctx.pass("Retry-After and retry-after-ms are honored, and a hint over the cap raises at once with retry_after set", evidence);
  },
  redFixtures: [
    {
      id: "no-cap",
      describe: "a Retry-After of any size is slept through",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("src/harbor/_constants.py", "_MAX_RETRY_AFTER_SECONDS = 60.0", "_MAX_RETRY_AFTER_SECONDS = 1e9", "no cap on Retry-After"));
      },
    },
  ],
});
