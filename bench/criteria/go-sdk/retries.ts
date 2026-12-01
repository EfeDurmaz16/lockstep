// go-sdk retry and idempotency rows (wire). Every attempt is counted and timed on the recording server.
// R1 (buyer-first): default retries on 5xx, 429 and a reset connection, with growing backoff; other
// 4xx never retry. R2: Retry-After (seconds and HTTP date), Retry-After-Ms and x-should-retry: false.
// R3: an unsafe write is keyed and the key is stable across retries, or it is not retried at all.
// R4: retries are configurable (off per call and per client), stop on a cancelled context, and
// replay the same body.
import type { Exchange, Respond } from "../../../src/wirekit/index.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { goCall, goRun, type GoCallResult } from "./gocall.js";
import type { GoPerCall } from "./goprobe.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { idempotentCreate } from "../../core/roles.js";
import { requestHeader } from "../../core/wire.js";
import { errorRole } from "./errors.js";
import { ref } from "./refs.js";
import { goBindingFor, goModule, goProbe, goReady, probeArgs, productWord, type GoReady } from "./support.js";

const ATTEMPT_HEADERS = ["x-stainless-retry-count", "x-retry-count", "retry-count", "x-retry-attempt", "x-attempt"];
const KEY_HEADERS = ["idempotency-key", "x-idempotency-key", "idempotency_key"];

function wireGaps(wire: Exchange[]): number[] {
  const out: number[] = [];
  for (let index = 1; index < wire.length; index += 1) out.push(Math.round(wire[index]!.startedMs - (wire[index - 1]!.startedMs + wire[index - 1]!.durationMs)));
  return out;
}

/**
 * The SDK's waits between attempts: read in the probe's own process (the end of one attempt to the
 * start of the next, stamped by the HTTP client bench hands the SDK), else from the recording server.
 * The server's clock shares an event loop with every criterion running in parallel, so its gaps are
 * evidence, not the measure, whenever the probe can stamp attempts itself.
 */
function gaps(result: GoCallResult): number[] {
  const attempts = result.probe.attempts ?? [];
  if (attempts.length >= 2 && attempts.length === result.wire.length) return attempts.slice(1).map((attempt, index) => Math.round(attempt.startMs - attempts[index]!.endMs));
  return wireGaps(result.wire);
}

function hasGoAndRole(ctx: { subject: Parameters<typeof goModule>[0] } & Parameters<typeof errorRole>[0]): true | { na: string } {
  if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
  return errorRole(ctx) ? true : { na: "the API has no get or list operation to call" };
}

// v2 (R1, R2; R3 v3): every call goes through the bench Go driver (gocall.ts) instead of the wirekit Go
// host, which builds only NewClient(opts ...sdk.Option) clients and so could not run on stripe-go or
// go-github. The client keeps the SDK's own default retries; per-call settings go through the method's
// option funcs or its params struct. R2 v2 also tries Retry-After on a 503 when a 429 is not retried,
// uses Retry-After-Ms 1700 (250 sat inside common first backoffs), and sends the should-retry header in
// the product's spelling too.
// Every scripted answer closes its connection, so a gap between attempts is the SDK's own wait and not a
// late write on an idle keep-alive socket (bench/AUTHORING.md, wire timing).
function closing(respond: Respond): Respond {
  return { ...respond, headers: { ...(respond.headers ?? {}), connection: "close" } };
}

async function callRole(ctx: RunContext, ready: GoReady, responds: Respond[], options: GoPerCall = {}, fault?: { kind: "reset" }) {
  const role = errorRole(ctx)!;
  const answers = responds.map(closing);
  const step = fault ? { match: role.match, fault, faultOn: [0], respond: answers } : { match: role.match, respond: answers };
  return goCall(ctx, ready, role.opKey, role.args, "call", { script: { steps: [step] }, options, timing: true });
}

export const r1 = defineCriterion({
  id: "go-sdk/R1",
  area: "go-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("internal/requestconfig/requestconfig.go", 286, "MaxRetries: 2; retries 408, 409, 429, >=500 (416-419)"),
    ref.aws("aws/retry/standard.go", 27, "DefaultMaxAttempts 3, DefaultMaxBackoff 20s"),
  ],
  applies: hasGoAndRole,
  run: goRun(async (ctx) => {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const role = errorRole(ctx)!;
    if (!goBindingFor(ctx.subject, role.opKey)) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const evidence: EvidenceRef[] = [];
    const five = await callRole(ctx, ready, [role.error(503), role.error(503), role.ok()]);
    const fiveGaps = gaps(five);
    evidence.push({ kind: "timing", summary: `503, 503, success: ${five.wire.length} attempts, gaps ${fiveGaps.join(" ms, ")} ms, outcome ${five.outcome.kind}` });
    const attemptHeader = ATTEMPT_HEADERS.find((name) => five.wire.length > 1 && five.wire.every((exchange) => requestHeader(exchange, name) !== undefined));
    evidence.push({ kind: "wire", summary: attemptHeader ? `attempt number sent in ${attemptHeader}: ${five.wire.map((exchange) => requestHeader(exchange, attemptHeader)).join(", ")}` : "no attempt-number header (not gating: the rubric scores stripe-go PASS without one)" });
    if (five.wire.length === 1) return ctx.fail("a 503 is not retried by default", evidence);
    if (five.outcome.kind !== "value" || five.wire.length !== 3) return ctx.fail(`503, 503, success took ${five.wire.length} attempts and ended in ${five.outcome.kind}`, evidence);
    const reset = await callRole(ctx, ready, [role.ok()], {}, { kind: "reset" });
    evidence.push({ kind: "wire", summary: `connection reset, then success: ${reset.wire.length} attempts, outcome ${reset.outcome.kind}` });
    const limited = await callRole(ctx, ready, [role.error(429, { retryAfterS: 0 }), role.ok()]);
    evidence.push({ kind: "wire", summary: `429, then success: ${limited.wire.length} attempts, outcome ${limited.outcome.kind}` });
    const missingRow = await callRole(ctx, ready, [role.error(404), role.ok()]);
    evidence.push({ kind: "wire", summary: `404: ${missingRow.wire.length} attempts` });
    const problems: string[] = [];
    if (missingRow.wire.length > 1) problems.push("a 404 is retried");
    if (reset.wire.length < 2 || reset.outcome.kind !== "value") problems.push("a reset connection is not retried");
    if (limited.wire.length < 2 || limited.outcome.kind !== "value") problems.push("a 429 is not retried");
    if (!(fiveGaps.length === 2 && fiveGaps[0]! >= 100 && fiveGaps[1]! > fiveGaps[0]!)) problems.push(`the backoff does not grow (${fiveGaps.join(", ")} ms)`);
    if (problems.length) return ctx.partial(`5xx is retried by default, but ${problems.join("; ")}`, evidence);
    return ctx.pass(`two default retries with growing backoff (${fiveGaps.join(" ms, ")} ms) on 503, a reset and a 429; a 404 is not retried`, evidence);
  }),
  redFixtures: [
    {
      id: "no-default-retries",
      describe: "the client retries nothing unless told to",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/internal/runtime/constants.go", "\t\t\tMaxRetries:      2,\n", "\t\t\tMaxRetries:      0,\n", "default to zero retries"));
      },
    },
  ],
});

export const r2 = defineCriterion({
  id: "go-sdk/R2",
  area: "go-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("internal/requestconfig/requestconfig.go", 448, "prefers Retry-After-Ms, then Retry-After; x-should-retry at 409"),
    ref.stripe("stripe.go", 1628, "Stripe-Should-Retry"),
  ],
  applies: hasGoAndRole,
  run: goRun(async (ctx) => {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const role = errorRole(ctx)!;
    if (!goBindingFor(ctx.subject, role.opKey)) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];
    // Each hint rides on a status the SDK retries: Retry-After on a 429 first, and on a 503 when the
    // SDK does not retry 429 (R1 scores which statuses retry; this row scores the hints).
    let seconds = await callRole(ctx, ready, [role.error(429, { retryAfterS: 2 }), role.ok()]);
    let secondsOn = "429";
    if (seconds.wire.length < 2) {
      evidence.push({ kind: "wire", summary: "429 with Retry-After: 2 is not retried; the hint is tried on a 503" });
      seconds = await callRole(ctx, ready, [role.error(503, { retryAfterS: 2 }), role.ok()]);
      secondsOn = "503";
    }
    const secondsGap = gaps(seconds)[0];
    evidence.push({ kind: "timing", summary: `${secondsOn} with Retry-After: 2: ${seconds.wire.length} attempts, gap ${secondsGap ?? "-"} ms` });
    if (seconds.wire.length < 2) return ctx.fail("neither a 429 nor a 503 with Retry-After is retried, so no hint can be honored", evidence);
    if ((secondsGap ?? 0) < 1_800) problems.push(`Retry-After: 2 waited only ${secondsGap} ms`);
    // 1.7 s is far from common first backoffs (0.5 s, 1 s), so a backoff that ignores the hint does not
    // land in the window by chance.
    const ms = await callRole(ctx, ready, [{ ...role.error(503), headers: { ...(role.error(503).headers ?? {}), "retry-after-ms": "1700" } }, role.ok()]);
    const msGap = gaps(ms)[0];
    evidence.push({ kind: "timing", summary: `503 with Retry-After-Ms: 1700: ${ms.wire.length} attempts, gap ${msGap ?? "-"} ms` });
    if (ms.wire.length < 2 || (msGap ?? 0) > 2_400 || (msGap ?? 0) < 1_500) problems.push(`Retry-After-Ms: 1700 gave a gap of ${msGap ?? "no retry"} ms`);
    const date = new Date(Date.now() + 3_000).toUTCString();
    const dated = await callRole(ctx, ready, [{ ...role.error(503), headers: { ...(role.error(503).headers ?? {}), "retry-after": date } }, role.ok()]);
    const dateGap = gaps(dated)[0];
    evidence.push({ kind: "timing", summary: `503 with Retry-After as an HTTP date 3 s ahead: ${dated.wire.length} attempts, gap ${dateGap ?? "-"} ms` });
    if (dated.wire.length < 2 || (dateGap ?? 0) < 1_500) problems.push(`Retry-After as an HTTP date gave a gap of ${dateGap ?? "no retry"} ms`);
    // The should-retry header is the API's own: x-should-retry, or one named for the product
    // (Stripe-Should-Retry). The 500 carries both spellings.
    const brand = productWord(ctx.subject);
    const tell: Record<string, string> = { "x-should-retry": "false", ...(brand ? { [`${brand}-should-retry`]: "false" } : {}) };
    const told = await callRole(ctx, ready, [{ ...role.error(500), headers: { ...(role.error(500).headers ?? {}), ...tell } }, role.ok()]);
    evidence.push({ kind: "wire", summary: `500 with ${Object.keys(tell).join(" and ")}: false: ${told.wire.length} attempts` });
    if (told.wire.length > 1) problems.push(`${Object.keys(tell).join(" / ")}: false is ignored`);
    if (problems.length === 4) return ctx.fail(problems.join("; "), evidence);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass("Retry-After in seconds and as a date, Retry-After-Ms and the should-retry header are all honored", evidence);
  }),
  redFixtures: [
    {
      id: "ignores-hints",
      describe: "the server's Retry-After, Retry-After-Ms and should-retry hints are ignored",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("go/internal/runtime/retry.go", "\tif raw := strings.TrimSpace(header.Get(rc.Headers.RetryAfterMs)); raw != \"\" {", "\tif header != nil {\n\t\treturn backoff(rc, attempt, random)\n\t}\n\tif raw := strings.TrimSpace(header.Get(rc.Headers.RetryAfterMs)); raw != \"\" {", "never read Retry-After"),
          replaceInFile("go/internal/runtime/retry.go", "\tswitch strings.ToLower(res.Header.Get(contract.Retry.Headers.ShouldRetry)) {\n\tcase \"false\":\n\t\treturn false\n\tcase \"true\":\n\t\treturn true\n\t}\n\treturn statusRetryable(contract, res.StatusCode)", "\treturn statusRetryable(contract, res.StatusCode)", "never read x-should-retry"),
        );
      },
    },
  ],
});

// v2: the write is idempotentCreate(), the POST that declares the idempotency header when there is one.
// v3: run through the bench Go driver; a caller key goes through the method's option func or its params
// struct (stripe-go Params.IdempotencyKey), and an SDK with neither is told apart from one that drops it.
// When the API declares no idempotency header, the row holds when an unkeyed write is never replayed:
// a caller key the API would ignore is not required (v2 asked every SDK for one).
export const r3 = defineCriterion({
  id: "go-sdk/R3",
  area: "go-sdk",
  version: 4,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.stripe("stripe.go", 892, "a user key, else NewIdempotencyKey() on write methods"),
    ref.aws("service/dynamodb/api_op_TransactWriteItems.go", 358, "OperationIdempotencyTokenAutoFill"),
  ],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    return idempotentCreate(ctx) ? true : { na: "the API has no create operation" };
  },
  run: goRun(async (ctx) => {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const create = idempotentCreate(ctx)!;
    if (!goBindingFor(ctx.subject, create.opKey)) return ctx.unknown(`the manifest has no Go binding for ${create.opKey}`);
    const header = (create.idempotencyHeader ?? "idempotency-key").toLowerCase();
    const keyOf = (exchange: Exchange): string | undefined => requestHeader(exchange, header) ?? KEY_HEADERS.map((name) => requestHeader(exchange, name)).find((value) => value !== undefined);
    const script = { steps: [{ match: create.match, respond: [create.error(503, { retryAfterS: 0 }), create.ok()] }] };
    const evidence: EvidenceRef[] = [];
    const bare = await goCall(ctx, ready, create.opKey, create.args, "call", { script });
    const bareKeys = bare.wire.map(keyOf);
    evidence.push({ kind: "wire", summary: `POST with no caller key, 503 then success: ${bare.wire.length} attempts, keys ${JSON.stringify(bareKeys)}` });
    if (bare.wire.length > 1 && (bareKeys.some((key) => !key) || new Set(bareKeys).size > 1)) return ctx.fail(`a POST was retried without one stable key (${JSON.stringify(bareKeys)})`, evidence);
    const keyed = await goCall(ctx, ready, create.opKey, create.args, "call", { script, options: { idempotencyKey: "bench-key-r3" } });
    const keyedKeys = keyed.wire.map(keyOf);
    const noCallerKey = keyed.perCallMissing.includes("idempotencyKey");
    evidence.push({ kind: "wire", summary: `POST with caller key bench-key-r3 (${keyed.probe.perCallVia?.idempotencyKey ?? "no way to pass it"}): ${keyed.wire.length} attempts, keys ${JSON.stringify(keyedKeys)}` });
    const callerOk = keyed.wire.length === 2 && keyedKeys.every((key) => key === "bench-key-r3");
    const get = errorRole(ctx);
    let getKey: string | undefined;
    if (get) {
      const read = await goCall(ctx, ready, get.opKey, get.args, "call", { script: { steps: [{ match: get.match, respond: [get.ok()] }] } });
      getKey = read.wire.map(keyOf).find(Boolean);
      evidence.push({ kind: "wire", summary: `GET: key ${getKey ?? "none"}` });
    }
    if (getKey) return ctx.partial(`writes are keyed, but a GET also carries ${header}`, evidence);
    const callerGap = noCallerKey ? "the SDK takes no caller key (no option func or params field for one)" : `a caller key is not sent on every attempt of a retried POST (${JSON.stringify(keyedKeys)})`;
    if (!create.idempotencyHeader) {
      // The API takes no idempotency key, so the key half of the row has nothing to send: what must hold is
      // that an unkeyed write is never replayed (checked above), and that a caller key, when the SDK takes
      // one, is on every attempt it makes.
      if (!noCallerKey && keyed.wire.length > 1 && !callerOk) return ctx.fail(`a keyed POST was retried without its key on every attempt (${JSON.stringify(keyedKeys)})`, evidence);
      if (bare.wire.length > 1) return ctx.pass("the SDK keys the POST itself and reuses the key on the retry", evidence);
      return ctx.pass(`the API declares no idempotency header and an unkeyed POST is not retried${callerOk ? "; a caller key is reused across retries" : ""}`, evidence);
    }
    const generated = bare.wire.length === 2 && Boolean(bareKeys[0]) && bareKeys[0] === bareKeys[1];
    if (!callerOk) return ctx.fail(`${header} is declared, but ${callerGap}`, evidence);
    if (!generated) return ctx.partial(`${header} is declared: a caller key is reused across retries, but the SDK mints none, so the POST is not retried`, evidence);
    return ctx.pass(`${header} is declared: the SDK mints one key per call, reuses it on the retry, and a caller key overrides it`, evidence);
  }),
  redFixtures: [
    {
      id: "unkeyed-post-retried",
      describe: "an unsafe POST with no key is retried after a 503",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/internal/runtime/client.go", "\tallowed := class == \"safe\" || class == \"idempotent\" || p.key != \"\"\n", "\tallowed := class != \"\" || p.key != \"\"\n", "retry unkeyed writes"));
      },
    },
  ],
});

export const r4 = defineCriterion({
  id: "go-sdk/R4",
  area: "go-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("option/requestoption.go", 114, "WithMaxRetries"),
    ref.stripe("stripe.go", 1612, "no retry on context.Canceled or DeadlineExceeded"),
  ],
  applies: hasGoAndRole,
  // v2: per-call max retries and the keyed replay go through the bench Go driver; an SDK with no
  // per-call retry setting is named as such instead of counted as a wrong attempt count; a part with
  // nothing to observe (no retry, so no backoff to cancel and no body to replay) is not counted, and a
  // subject failing every part it was measured on fails.
  run: goRun(async (ctx) => {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const role = errorRole(ctx)!;
    const binding = goBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];
    const off = await callRole(ctx, ready, [role.error(503), role.ok()], { maxRetries: 0 });
    const perCallOff = !off.perCallMissing.includes("maxRetries");
    evidence.push({ kind: "wire", summary: `per-call max retries 0 on 503 (${off.probe.perCallVia?.maxRetries ?? "no per-call retry setting"}): ${off.wire.length} attempts` });
    if (!perCallOff) problems.push("no per-call retry setting");
    else if (off.wire.length !== 1) problems.push(`per-call max retries 0 still made ${off.wire.length} attempts`);
    const server = await ctx.server();
    const before = server.exchanges().length;
    server.load({ steps: [{ match: role.match, respond: [role.error(503), role.ok()] }] });
    const probed = await goProbe(ctx, ready.mod, ready.scan, [
      { id: "client-off", service: binding.service, method: binding.method, args: probeArgs(binding, role.args.path), baseUrl: server.url, apiKey: "bench-canary-r4", maxRetries: 0 },
    ]);
    const clientOff = server.exchanges().length - before;
    evidence.push({ kind: "wire", summary: `client-level max retries 0 on 503: ${clientOff} attempts${probed.error ? ` (${probed.error})` : ""}` });
    if (!probed.results) return ctx.unknown(probed.error ?? "the probe did not run", evidence);
    if (probed.results[0]?.setup) return ctx.unknown(`the probe could not build the client: ${probed.results[0].setup}`, evidence);
    if (probed.results[0]?.notes?.some((note) => /max-retries/.test(note))) problems.push("no client-level retry setting");
    else if (clientOff !== 1) problems.push(`client-level max retries 0 still made ${clientOff} attempts`);
    server.load({ steps: [{ match: role.match, respond: [role.error(503, { retryAfterS: 4 }), role.ok()] }] });
    const cancel = await goProbe(ctx, ready.mod, ready.scan, [{ id: "cancel", service: binding.service, method: binding.method, args: probeArgs(binding, role.args.path), baseUrl: server.url, apiKey: "bench-canary-r4", cancelAfterMs: 300 }]);
    const cancelled = cancel.results?.[0];
    const cancelWire = server.exchanges().length - before - clientOff;
    evidence.push({ kind: "timing", summary: `cancel 300 ms into a 4 s Retry-After backoff: returned after ${cancelled?.elapsedMs ?? "-"} ms, errors.Is(context.Canceled) ${cancelled?.err?.isCanceled ?? false}` });
    // An SDK that returned the 503 before the cancel fired, after one attempt, never waited: there is
    // no retry wait to stop, and R1 scores the missing retry.
    const neverWaited = Boolean(cancelled && !cancelled.ok && cancelled.err && !cancelled.err.isCanceled && (cancelled.elapsedMs ?? 0) < 250 && cancelWire === 1);
    let measured = 2;
    if (neverWaited) evidence.push({ kind: "timing", summary: "the 503 was not retried, so there was no backoff to cancel (not counted)" });
    else {
      measured += 1;
      if (!cancelled || cancelled.ok || (cancelled.elapsedMs ?? 0) > 2_000 || !cancelled.err?.isCanceled) problems.push("a cancelled context does not stop the retry wait");
    }
    const create = ctx.role("create");
    if (create && goBindingFor(ctx.subject, create.opKey)) {
      const replay = await goCall(ctx, ready, create.opKey, create.args, "call", { script: { steps: [{ match: create.match, respond: [create.error(503, { retryAfterS: 0 }), create.ok()] }] }, options: { idempotencyKey: "bench-key-r4" } });
      const bodies = replay.wire.map((exchange) => exchange.request.bodyBase64);
      evidence.push({ kind: "wire", summary: `keyed POST retried: ${replay.wire.length} attempts, ${new Set(bodies).size} distinct bodies` });
      if (replay.wire.length === 2) {
        measured += 1;
        if (new Set(bodies).size !== 1) problems.push("a retried write sent a different body");
      }
    }
    if (problems.length >= 3 || problems.length === measured) return ctx.fail(problems.join("; "), evidence);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass("retries turn off per call and per client, a cancelled context stops the backoff, and a retried write replays the same body", evidence);
  }),
  redFixtures: [
    {
      id: "backoff-ignores-context",
      describe: "the retry sleep does not watch the context, and max retries cannot be turned off",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("go/internal/runtime/retry.go", "\tselect {\n\tcase <-ctx.Done():\n\t\treturn ctx.Err()\n\tcase <-timer.C:\n\t\treturn nil\n\t}", "\t<-timer.C\n\treturn nil", "sleep through a cancel"),
          replaceInFile("go/internal/runtime/client.go", "\tif maxRetries < 0 {\n\t\tmaxRetries = rc.MaxRetries\n\t}\n", "\tif maxRetries <= 0 {\n\t\tmaxRetries = rc.MaxRetries\n\t}\n", "zero means the default"),
        );
      },
    },
  ],
});

export const criteria = [r1, r2, r3, r4];
