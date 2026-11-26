// ts-sdk retry rows (wire): R1 a safe default retry policy (two retries on connection errors, timeouts,
// 408, 409, 429 and 5xx, growing jittered waits, maxRetries on the client and per request); R2 server
// retry signals win (Retry-After in seconds and as a date, retry-after-ms, x-should-retry, absurd waits
// bounded); R4 retry visibility and budget (an attempt header, a retry log line, a client-wide budget).
// Statuses, faults and headers are scripted on the recording server; waits are read off the wire.
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { optionsIndex } from "./decl.js";
import { gapsMs, tsBinding, tsProbe, tsWorker } from "./probe.js";
import { optionDialect } from "./support.js";
import { ref } from "./refs.js";

function safeRole(ctx: Pick<RunContext, "role">) {
  return ctx.role("get") ?? ctx.role("list");
}
type Role = NonNullable<ReturnType<typeof safeRole>>;
type Respond = ReturnType<Role["error"]>;

function withHeaders(respond: Respond, headers: Record<string, string>): Respond {
  return { ...respond, headers: { ...(respond.headers ?? {}), ...headers } };
}

// v3: "no jitter" is said only after eight equal first waits, not three: with a real 200 ms jitter range
// three samples fell within 5 ms on a kit (889, 885, 887 ms), so the row flapped between partial and pass
// from run to run. An SDK with a fixed wait still reads the same on all eight.
export const r1 = defineCriterion({
  id: "ts-sdk/R1",
  area: "ts-sdk",
  // v4: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 4,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.anthropic("src/client.ts", 1951, "shouldRetry and backoff 0.5 s doubling to 8 s with jitter"),
    ref.openai("README.md", 416, "Retries section"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return safeRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const role = safeRole(ctx)!;
    const binding = tsBinding(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for ${role.opKey}`);
    const worker = await ctx.worker("ts");
    // The waits are the timers the SDK sets (50 ms to 30 s), read unchanged: wire gaps also carry
    // connection effects of the scripted server (see the stage report), so they are evidence only.
    // The per-request options go where the declarations take them (decl.ts optionsIndex).
    const optionsAt = await optionsIndex(ctx, binding.path);
    const timed = await tsWorker(ctx, { probes: { "probe:timed": { binding, recordTimers: true, ...(optionsAt !== undefined ? { optionsAt } : {}) } } });
    const evidence: EvidenceRef[] = [];
    // Connection: close on each error answer keeps a stale keep-alive socket from adding seconds to every retry.
    const script = (...responds: Respond[]) => ({ steps: [{ match: role.match, respond: [...responds.map((respond) => withHeaders(respond, { connection: "close" })), role.ok()] }] });
    const bare503 = role.error(503, { requestId: "req_503" });

    const base = await tsProbe(timed, "probe:timed", role.args, { script: script(bare503, bare503) });
    const waits = base.report?.timers ?? [];
    evidence.push({ kind: "wire", summary: `GET 503, 503, 200: ${base.wire.length} requests, ${base.report?.ok ? "value" : base.report?.name ?? base.failure}, waits set ${waits.join(", ") || "none"} ms (wire gaps ${gapsMs(base.wire).join(", ")} ms)` });
    if (base.wire.length < 3 || !base.report?.ok) return ctx.fail(`a GET that meets two 503s makes ${base.wire.length} requests, not 3, by default`, evidence);

    const gaps: string[] = [];
    if (waits.length < 2) gaps.push("the waits between attempts could not be read (no timers seen)");
    else if (!(waits[1]! > waits[0]! * 1.3)) gaps.push(`the second wait (${waits[1]} ms) is not longer than the first (${waits[0]} ms)`);
    const firsts = waits.length ? [waits[0]!] : [];
    for (let run = 0; run < 2; run += 1) {
      const again = await tsProbe(timed, "probe:timed", role.args, { script: script(bare503) });
      const wait = again.report?.timers?.[0];
      if (wait !== undefined) firsts.push(wait);
    }
    const spreadOf = (values: number[]): number => (values.length ? Math.max(...values) - Math.min(...values) : 0);
    // Three equal first waits can be chance (a 200 ms jitter range lands three samples within 5 ms about
    // once in 500 runs, seen on a kit): only then five more are read before the row says "no jitter".
    for (let run = 0; run < 5 && firsts.length >= 2 && spreadOf(firsts) < 5; run += 1) {
      const again = await tsProbe(timed, "probe:timed", role.args, { script: script(bare503) });
      const wait = again.report?.timers?.[0];
      if (wait !== undefined) firsts.push(wait);
    }
    const spread = spreadOf(firsts);
    evidence.push({ kind: "timing", summary: `first wait over ${firsts.length} runs: ${firsts.join(", ")} ms (spread ${spread} ms)` });
    if (firsts.length >= 2 && spread < 5) gaps.push("the first wait is the same on every run (no jitter seen)");

    const count = async (label: string, steps: Parameters<typeof worker.call>[3], expect: (n: number) => boolean, problem: string, client = worker, key = role.opKey) => {
      const result = await client.call(key, role.args, "call", steps);
      evidence.push({ kind: "wire", summary: `${label}: ${result.wire.length} requests` });
      if (!expect(result.wire.length)) gaps.push(problem);
    };
    await count("400", { script: script(role.error(400)) }, (n) => n === 1, "a 400 is retried");
    for (const status of [408, 409, 429]) await count(String(status), { script: script(role.error(status, { retryAfterS: 0 })) }, (n) => n >= 2, `a ${status} is not retried`);
    // v2: per-request and client-level retry counts use the SDK's own option name (optionDialect:
    // maxRetries, or stripe-node's maxNetworkRetries); the per-request one goes through the probe
    // adapter, which passes it under that name, at the argument index the declarations take options at.
    const retries = optionDialect(ctx.subject).retries;
    await count(`503 with per-request ${retries} 0`, { script: script(bare503), options: { maxRetries: 0 } }, (n) => n === 1, `per-request ${retries} 0 does not disable retries`, timed, "probe:timed");
    await count("reset, then 200", { script: { steps: [{ match: role.match, fault: { kind: "reset" }, respond: [role.ok()] }] } }, (n) => n >= 2, "a reset connection is not retried");
    await count("timeout, then 200", { script: { steps: [{ match: role.match, fault: { kind: "hang", ms: 3_000 }, respond: [role.ok()] }] }, options: { timeoutMs: 300 } }, (n) => n >= 2, "a timed-out attempt is not retried");

    const pkg = ctx.subject.manifest?.packages.ts;
    const capped = await ctx.worker("ts", { client: { ...(pkg ? { export: pkg.clientExport } : {}), options: { [retries]: 0 } } }).catch(() => undefined);
    if (capped) await count(`client ${retries} 0, 503`, { script: script(bare503) }, (n) => n === 1, `client-level ${retries} 0 does not disable retries`, capped);
    else gaps.push(`the client does not take ${retries}`);

    if (gaps.length) return ctx.partial(`a GET is retried twice on 503; ${gaps.join("; ")}`, evidence);
    return ctx.pass("two retries by default on connection errors, timeouts, 408, 409, 429 and 5xx, growing jittered waits, maxRetries on the client and per request (the backoff cap is not measured)", evidence);
  },
  redFixtures: [
    {
      id: "no-default-retries",
      describe: "the default retry budget is 0",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/client.mjs", "const maxRetries = options.maxRetries ?? this.options.maxRetries ?? contract.retry.maxRetries;", "const maxRetries = options.maxRetries ?? this.options.maxRetries ?? 0;", "no retries by default"));
      },
    },
  ],
});

export const r2 = defineCriterion({
  id: "ts-sdk/R2",
  area: "ts-sdk",
  // v3: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.anthropic("src/client.ts", 1944, "x-should-retry true or false checked first"),
    ref.stripe("src/RequestSender.ts", 353, "stripe-should-retry"),
    ref.anthropic("src/client.ts", 1995, "Retry-After range check"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return safeRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const role = safeRole(ctx)!;
    const binding = tsBinding(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for ${role.opKey}`);
    const worker = await ctx.worker("ts");
    const evidence: EvidenceRef[] = [];
    const honored: string[] = [];
    const ignored: string[] = [];
    const twice = (first: Respond) => ({ steps: [{ match: role.match, respond: [withHeaders(first, { connection: "close" }), role.ok()] }] });
    const timed = await tsWorker(ctx, { probes: { "probe:timed": { binding, recordTimers: true } } });
    const waitFor = async (label: string, first: Respond, low: number, high: number) => {
      const result = await tsProbe(timed, "probe:timed", role.args, { script: twice(first) });
      const wait = result.report?.timers?.[0] ?? gapsMs(result.wire)[0];
      evidence.push({ kind: "timing", summary: `${label}: ${result.wire.length} requests, wait set ${wait ?? "none"} ms` });
      (result.wire.length >= 2 && wait !== undefined && wait >= low && wait <= high ? honored : ignored).push(label);
    };

    // v2: the should-retry signal goes out under both names the exemplars read (x-should-retry,
    // stripe-should-retry); an SDK honors the one its API sends. v1 sent x-should-retry only.
    const stop = await worker.call(role.opKey, role.args, "call", { script: twice(withHeaders(role.error(503, { retryAfterS: 0 }), { "x-should-retry": "false", "stripe-should-retry": "false" })) });
    evidence.push({ kind: "wire", summary: `503 with a should-retry header false: ${stop.wire.length} requests` });
    (stop.wire.length === 1 ? honored : ignored).push("should-retry: false");
    const go = await worker.call(role.opKey, role.args, "call", { script: twice(withHeaders(role.error(400), { "x-should-retry": "true", "stripe-should-retry": "true", "retry-after": "0" })) });
    evidence.push({ kind: "wire", summary: `400 with a should-retry header true: ${go.wire.length} requests` });
    (go.wire.length >= 2 ? honored : ignored).push("should-retry: true");

    await waitFor("Retry-After: 2", role.error(429, { retryAfterS: 2 }), 1_900, 2_600);
    await waitFor("Retry-After as an HTTP date 3 s ahead", withHeaders(role.error(429), { "retry-after": new Date(Date.now() + 3_000).toUTCString() }), 1_500, 3_200);
    await waitFor("retry-after-ms: 300", withHeaders(role.error(429), { "retry-after-ms": "300" }), 250, 450);

    // An absurd hint: timers longer than the 5 s request timeout run at once and their delay is read.
    const forward = await tsWorker(ctx, { probes: { "probe:absurd": { binding, fastForwardMs: 5_050 } } });
    const absurd = await tsProbe(forward, "probe:absurd", role.args, { script: twice(role.error(429, { retryAfterS: 86_400 })), options: { timeoutMs: 5_000 } });
    const longest = Math.max(0, ...(absurd.report?.timers ?? []));
    evidence.push({ kind: "timing", summary: `Retry-After: 86400: ${absurd.wire.length} requests, longest wait the SDK set ${longest} ms` });
    // Bounded only counts when Retry-After is read at all: an SDK that ignores the header waits briefly too.
    if (longest > 120_000) ignored.push("an absurd Retry-After bounded");
    else if (honored.includes("Retry-After: 2")) honored.push("an absurd Retry-After bounded");

    if (honored.length === 0) return ctx.fail(`no server retry signal is honored (${ignored.join(", ")})`, evidence);
    if (ignored.length) return ctx.partial(`honored: ${honored.join(", ")}; ignored: ${ignored.join(", ")}`, evidence);
    return ctx.pass(`honored: ${honored.join(", ")}`, evidence);
  },
  redFixtures: [
    {
      id: "signals-ignored",
      describe: "the SDK ignores x-should-retry and every Retry-After form",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("dist/sdk/core/errors.mjs", "const advice = headers.get(constants.contract.retry.headers.shouldRetry)?.toLowerCase();", "const advice = undefined;", "ignore x-should-retry"),
          // Ignoring every Retry-After form leaves the SDK's own waits; a fixed 1 s step keeps them clear of
          // the 250 to 450 ms window the retry-after-ms check reads, which the contract's jittered first
          // backoff (375 to 500 ms) overlaps.
          replaceInFile("dist/sdk/core/retry.mjs", "const asked = headers ? retryAfterMs(contract, headers, nowMs) : undefined;\n    return asked ?? backoffDelay(contract, attempt, random);", "return 1000 * (attempt + 1);", "ignore Retry-After"),
        );
      },
    },
  ],
});

/** A header present on retries whose values count attempts (0, 1, 2 or 1, 2). */
function attemptHeader(wire: Array<{ request: { headers: Array<[string, string]> } }>): string | undefined {
  const names = new Set(wire.flatMap((exchange) => exchange.request.headers.map(([name]) => name)));
  for (const name of names) {
    const values = wire.map((exchange) => exchange.request.headers.find(([key]) => key === name)?.[1]);
    const later = values.slice(1);
    if (later.length && later.every((value) => value !== undefined && /^\d+$/.test(value)) && new Set(later).size === later.length && (values[0] === undefined || /^\d+$/.test(values[0]))) return name;
  }
  return undefined;
}

export const r4 = defineCriterion({
  id: "ts-sdk/R4",
  area: "ts-sdk",
  // v2: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/client.ts", 2481, "X-Stainless-Retry-Count"),
    ref.smithy("packages/core/src/submodules/retry/util-retry/constants.ts", 30, "retry quota and attempt header"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return safeRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const role = safeRole(ctx)!;
    const binding = tsBinding(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for ${role.opKey}`);
    const evidence: EvidenceRef[] = [];
    const brand = (ctx.subject.manifest?.api.name ?? "").split(/[^A-Za-z0-9]+/).find(Boolean)?.toUpperCase();
    const logEnv = brand ? { [`${brand}_LOG`]: "debug", [`${brand}_LOG_LEVEL`]: "debug", DEBUG: "*" } : { DEBUG: "*" };
    const worker = await tsWorker(ctx, { probes: { "probe:logged": { binding, console: true }, "probe:storm": { binding, repeat: 200 } } }, { env: logEnv });
    const retried = await tsProbe(worker, "probe:logged", role.args, { script: { steps: [{ match: role.match, respond: [role.error(503, { retryAfterS: 0 }), role.error(503, { retryAfterS: 0 }), role.ok()] }] } });
    const header = attemptHeader(retried.wire);
    const retryLines = (retried.report?.console ?? []).filter((line) => /retr/i.test(line));
    evidence.push({ kind: "wire", summary: `503, 503, 200: ${retried.wire.length} requests; attempt header ${header ? `${header} (${retried.wire.map((exchange) => exchange.request.headers.find(([name]) => name === header)?.[1] ?? "-").join(", ")})` : "none"}` });
    evidence.push({ kind: "text", summary: `with ${Object.keys(logEnv).join(", ")} set: ${retried.report?.console?.length ?? 0} console lines, ${retryLines.length} about a retry` });

    // Connection: close on every answer, so a stale keep-alive socket of the scripted server never slows the storm.
    const storm = await tsProbe(worker, "probe:storm", role.args, { script: { steps: [{ match: role.match, respond: [withHeaders(role.error(503, { retryAfterS: 0 }), { connection: "close" })] }] } });
    const extra = storm.wire.length - 200;
    const finished = storm.report?.failures === 200;
    evidence.push({ kind: "wire", summary: `200 calls against a server that always answers 503: ${finished ? `${storm.wire.length} requests (${extra} retries)` : `did not finish (${storm.failure ?? `${storm.report?.failures} failures`}, ${storm.wire.length} requests seen)`}` });
    const budget: boolean | undefined = finished ? extra < 400 : undefined;
    if (retried.wire.length < 2) return ctx.unknown("the GET was not retried at all, so retry visibility cannot be read", evidence);

    const have = [header ? `attempt header ${header}` : "", retryLines.length ? "retry log lines" : "", budget ? "a retry budget" : ""].filter(Boolean);
    const lack = [header ? "" : "no attempt counter header", retryLines.length ? "" : "no retry log line", budget === false ? `no client-wide retry budget (${extra} retries for 200 failing calls)` : budget === undefined ? "the retry budget could not be measured" : ""].filter(Boolean);
    if (have.length === 0) return ctx.fail(lack.join("; "), evidence);
    if (lack.length) return ctx.partial(`${have.join(", ")}; ${lack.join("; ")} (the total retry time cap is not measured)`, evidence);
    return ctx.pass(`${have.join(", ")} (the total retry time cap is not measured)`, evidence);
  },
  redFixtures: [
    {
      id: "silent-retries",
      describe: "retries carry no attempt header, write no log line and meet no client-wide budget",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("dist/sdk/core/client.mjs", "                headers.set(this.constants.contract.retry.attemptHeader, String(attempt));", "                void attempt;", "no attempt counter header"),
          replaceInFile("dist/sdk/core/client.mjs", 'this.logger.log("info", `${op.id}: retrying after', 'void ("info", `${op.id}: retrying after', "no retry log line"),
          replaceInFile("dist/sdk/core/client.mjs", "&& slept + delay <= contract.retry.maxTotalDelayMs && this.shared.budget.take();", "&& slept + delay <= contract.retry.maxTotalDelayMs;", "no client-wide retry budget"),
        );
      },
    },
  ],
});
