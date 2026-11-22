// go-sdk retry and idempotency rows (wire). Every attempt is counted and timed on the recording server.
// R1 (buyer-first): default retries on 5xx, 429 and a reset connection, with growing backoff; other
// 4xx never retry. R2: Retry-After (seconds and HTTP date), Retry-After-Ms and x-should-retry: false.
// R3: an unsafe write is keyed and the key is stable across retries, or it is not retried at all.
// R4: retries are configurable (off per call and per client), stop on a cancelled context, and
// replay the same body.
import type { Exchange, Respond } from "../../../src/wirekit/index.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { idempotentCreate } from "../../core/roles.js";
import { requestHeader } from "../../core/wire.js";
import { errorRole } from "./errors.js";
import { ref } from "./refs.js";
import { goBindingFor, goMissing, goModule, goProbe, goReady, probeArgs } from "./support.js";

const ATTEMPT_HEADERS = ["x-stainless-retry-count", "x-retry-count", "retry-count", "x-retry-attempt", "x-attempt"];
const KEY_HEADERS = ["idempotency-key", "x-idempotency-key", "idempotency_key"];

function gaps(wire: Exchange[]): number[] {
  const out: number[] = [];
  for (let index = 1; index < wire.length; index += 1) out.push(Math.round(wire[index]!.startedMs - (wire[index - 1]!.startedMs + wire[index - 1]!.durationMs)));
  return out;
}

function hasGoAndRole(ctx: { subject: Parameters<typeof goModule>[0] } & Parameters<typeof errorRole>[0]): true | { na: string } {
  if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
  return errorRole(ctx) ? true : { na: "the API has no get or list operation to call" };
}

async function callRole(ctx: RunContext, responds: Respond[], options: Record<string, unknown> = {}, fault?: { kind: "reset" }) {
  const role = errorRole(ctx)!;
  const worker = await ctx.worker("go");
  const step = fault ? { match: role.match, fault, faultOn: [0], respond: responds } : { match: role.match, respond: responds };
  return worker.call(role.opKey, role.args, "call", { script: { steps: [step] }, options });
}

export const r1 = defineCriterion({
  id: "go-sdk/R1",
  area: "go-sdk",
  version: 1,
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
  async run(ctx) {
    const missing = goMissing();
    if (missing) return ctx.unknown(missing);
    const role = errorRole(ctx)!;
    if (!goBindingFor(ctx.subject, role.opKey)) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const evidence: EvidenceRef[] = [];
    const five = await callRole(ctx, [role.error(503), role.error(503), role.ok()]);
    const fiveGaps = gaps(five.wire);
    evidence.push({ kind: "timing", summary: `503, 503, success: ${five.wire.length} attempts, gaps ${fiveGaps.join(" ms, ")} ms, outcome ${five.outcome.kind}` });
    const attemptHeader = ATTEMPT_HEADERS.find((name) => five.wire.length > 1 && five.wire.every((exchange) => requestHeader(exchange, name) !== undefined));
    evidence.push({ kind: "wire", summary: attemptHeader ? `attempt number sent in ${attemptHeader}: ${five.wire.map((exchange) => requestHeader(exchange, attemptHeader)).join(", ")}` : "no attempt-number header (not gating: the rubric scores stripe-go PASS without one)" });
    if (five.wire.length === 1) return ctx.fail("a 503 is not retried by default", evidence);
    if (five.outcome.kind !== "value" || five.wire.length !== 3) return ctx.fail(`503, 503, success took ${five.wire.length} attempts and ended in ${five.outcome.kind}`, evidence);
    const reset = await callRole(ctx, [role.ok()], {}, { kind: "reset" });
    evidence.push({ kind: "wire", summary: `connection reset, then success: ${reset.wire.length} attempts, outcome ${reset.outcome.kind}` });
    const limited = await callRole(ctx, [role.error(429, { retryAfterS: 0 }), role.ok()]);
    evidence.push({ kind: "wire", summary: `429, then success: ${limited.wire.length} attempts, outcome ${limited.outcome.kind}` });
    const missingRow = await callRole(ctx, [role.error(404), role.ok()]);
    evidence.push({ kind: "wire", summary: `404: ${missingRow.wire.length} attempts` });
    const problems: string[] = [];
    if (missingRow.wire.length > 1) problems.push("a 404 is retried");
    if (reset.wire.length < 2 || reset.outcome.kind !== "value") problems.push("a reset connection is not retried");
    if (limited.wire.length < 2 || limited.outcome.kind !== "value") problems.push("a 429 is not retried");
    if (!(fiveGaps.length === 2 && fiveGaps[0]! >= 100 && fiveGaps[1]! > fiveGaps[0]!)) problems.push(`the backoff does not grow (${fiveGaps.join(", ")} ms)`);
    if (problems.length) return ctx.partial(`5xx is retried by default, but ${problems.join("; ")}`, evidence);
    return ctx.pass(`two default retries with growing backoff (${fiveGaps.join(" ms, ")} ms) on 503, a reset and a 429; a 404 is not retried`, evidence);
  },
  redFixtures: [
    {
      id: "no-default-retries",
      describe: "the client retries nothing unless told to",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/client.go", "defaultMaxRetries = 2", "defaultMaxRetries = 0", "default to zero retries"));
      },
    },
  ],
});

export const r2 = defineCriterion({
  id: "go-sdk/R2",
  area: "go-sdk",
  version: 1,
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
  async run(ctx) {
    const missing = goMissing();
    if (missing) return ctx.unknown(missing);
    const role = errorRole(ctx)!;
    if (!goBindingFor(ctx.subject, role.opKey)) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];
    const seconds = await callRole(ctx, [role.error(429, { retryAfterS: 2 }), role.ok()]);
    const secondsGap = gaps(seconds.wire)[0];
    evidence.push({ kind: "timing", summary: `429 with Retry-After: 2: ${seconds.wire.length} attempts, gap ${secondsGap ?? "-"} ms` });
    if (seconds.wire.length < 2) return ctx.fail("a 429 with Retry-After is not retried, so the hint cannot be honored", evidence);
    if ((secondsGap ?? 0) < 1_800) problems.push(`Retry-After: 2 waited only ${secondsGap} ms`);
    const ms = await callRole(ctx, [{ ...role.error(503), headers: { ...(role.error(503).headers ?? {}), "retry-after-ms": "250" } }, role.ok()]);
    const msGap = gaps(ms.wire)[0];
    evidence.push({ kind: "timing", summary: `503 with Retry-After-Ms: 250: ${ms.wire.length} attempts, gap ${msGap ?? "-"} ms` });
    if (ms.wire.length < 2 || (msGap ?? 0) > 700 || (msGap ?? 0) < 200) problems.push(`Retry-After-Ms: 250 gave a gap of ${msGap ?? "no retry"} ms`);
    const date = new Date(Date.now() + 3_000).toUTCString();
    const dated = await callRole(ctx, [{ ...role.error(503), headers: { ...(role.error(503).headers ?? {}), "retry-after": date } }, role.ok()]);
    const dateGap = gaps(dated.wire)[0];
    evidence.push({ kind: "timing", summary: `503 with Retry-After as an HTTP date 3 s ahead: ${dated.wire.length} attempts, gap ${dateGap ?? "-"} ms` });
    if (dated.wire.length < 2 || (dateGap ?? 0) < 1_500) problems.push(`Retry-After as an HTTP date gave a gap of ${dateGap ?? "no retry"} ms`);
    const told = await callRole(ctx, [{ ...role.error(500), headers: { ...(role.error(500).headers ?? {}), "x-should-retry": "false" } }, role.ok()]);
    evidence.push({ kind: "wire", summary: `500 with x-should-retry: false: ${told.wire.length} attempts` });
    if (told.wire.length > 1) problems.push("x-should-retry: false is ignored");
    if (problems.length === 4) return ctx.fail(problems.join("; "), evidence);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass("Retry-After in seconds and as a date, Retry-After-Ms and x-should-retry: false are all honored", evidence);
  },
  redFixtures: [
    {
      id: "ignores-hints",
      describe: "the server's Retry-After, Retry-After-Ms and should-retry hints are ignored",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("go/errors.go", "func retryAfter(header http.Header) time.Duration {\n", "func retryAfter(header http.Header) time.Duration {\n\tif header != nil {\n\t\treturn 0\n\t}\n", "never read Retry-After"),
          replaceInFile("go/client.go", '!strings.EqualFold(res.Header.Get("X-Should-Retry"), "false")', "true", "never read x-should-retry"),
        );
      },
    },
  ],
});

// v2: the write is idempotentCreate(), the POST that declares the idempotency header when there is one.
export const r3 = defineCriterion({
  id: "go-sdk/R3",
  area: "go-sdk",
  version: 2,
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
  async run(ctx) {
    const missing = goMissing();
    if (missing) return ctx.unknown(missing);
    const create = idempotentCreate(ctx)!;
    if (!goBindingFor(ctx.subject, create.opKey)) return ctx.unknown(`the manifest has no Go binding for ${create.opKey}`);
    const header = (create.idempotencyHeader ?? "idempotency-key").toLowerCase();
    const keyOf = (exchange: Exchange): string | undefined => requestHeader(exchange, header) ?? KEY_HEADERS.map((name) => requestHeader(exchange, name)).find((value) => value !== undefined);
    const worker = await ctx.worker("go");
    const script = { steps: [{ match: create.match, respond: [create.error(503, { retryAfterS: 0 }), create.ok()] }] };
    const evidence: EvidenceRef[] = [];
    const bare = await worker.call(create.opKey, create.args, "call", { script });
    const bareKeys = bare.wire.map(keyOf);
    evidence.push({ kind: "wire", summary: `POST with no caller key, 503 then success: ${bare.wire.length} attempts, keys ${JSON.stringify(bareKeys)}` });
    if (bare.wire.length > 1 && (bareKeys.some((key) => !key) || new Set(bareKeys).size > 1)) return ctx.fail(`a POST was retried without one stable key (${JSON.stringify(bareKeys)})`, evidence);
    const keyed = await worker.call(create.opKey, create.args, "call", { script, options: { idempotencyKey: "bench-key-r3" } });
    const keyedKeys = keyed.wire.map(keyOf);
    evidence.push({ kind: "wire", summary: `POST with caller key bench-key-r3: ${keyed.wire.length} attempts, keys ${JSON.stringify(keyedKeys)}` });
    const callerOk = keyed.wire.length === 2 && keyedKeys.every((key) => key === "bench-key-r3");
    const get = errorRole(ctx);
    let getKey: string | undefined;
    if (get) {
      const read = await (await ctx.worker("go")).call(get.opKey, get.args, "call", { script: { steps: [{ match: get.match, respond: [get.ok()] }] } });
      getKey = read.wire.map(keyOf).find(Boolean);
      evidence.push({ kind: "wire", summary: `GET: key ${getKey ?? "none"}` });
    }
    if (getKey) return ctx.partial(`writes are keyed, but a GET also carries ${header}`, evidence);
    if (!create.idempotencyHeader) {
      if (!callerOk) return ctx.partial(`the API declares no idempotency header; an unkeyed POST is not retried, but a caller key does not make it retryable (${JSON.stringify(keyedKeys)})`, evidence);
      return ctx.pass(bare.wire.length > 1 ? "the SDK keys the POST itself and reuses the key on the retry; a caller key overrides it" : "the API declares no idempotency header: an unkeyed POST is not retried, and a caller key is reused across retries", evidence);
    }
    const generated = bare.wire.length === 2 && Boolean(bareKeys[0]) && bareKeys[0] === bareKeys[1];
    if (!callerOk) return ctx.fail(`a caller key is not sent on every attempt of a retried POST (${JSON.stringify(keyedKeys)})`, evidence);
    if (!generated) return ctx.partial(`${header} is declared: a caller key is reused across retries, but the SDK mints none, so the POST is not retried`, evidence);
    return ctx.pass(`${header} is declared: the SDK mints one key per call, reuses it on the retry, and a caller key overrides it`, evidence);
  },
  redFixtures: [
    {
      id: "unkeyed-post-retried",
      describe: "an unsafe POST with no key is retried after a 503",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/client.go", "\tif unsafe && !r.idempotent && key == \"\" {\n\t\tretries = 0\n\t}\n", "", "retry unkeyed writes"));
      },
    },
  ],
});

export const r4 = defineCriterion({
  id: "go-sdk/R4",
  area: "go-sdk",
  version: 2,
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
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const role = errorRole(ctx)!;
    const binding = goBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];
    const off = await callRole(ctx, [role.error(503), role.ok()], { maxRetries: 0 });
    evidence.push({ kind: "wire", summary: `per-call max retries 0 on 503: ${off.wire.length} attempts` });
    if (off.wire.length !== 1) problems.push(`per-call max retries 0 still made ${off.wire.length} attempts`);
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
    evidence.push({ kind: "timing", summary: `cancel 300 ms into a 4 s Retry-After backoff: returned after ${cancelled?.elapsedMs ?? "-"} ms, errors.Is(context.Canceled) ${cancelled?.err?.isCanceled ?? false}` });
    if (!cancelled || cancelled.ok || (cancelled.elapsedMs ?? 0) > 2_000 || !cancelled.err?.isCanceled) problems.push("a cancelled context does not stop the retry wait");
    const create = ctx.role("create");
    if (create && goBindingFor(ctx.subject, create.opKey)) {
      const worker = await ctx.worker("go");
      const replay = await worker.call(create.opKey, create.args, "call", { script: { steps: [{ match: create.match, respond: [create.error(503, { retryAfterS: 0 }), create.ok()] }] }, options: { idempotencyKey: "bench-key-r4" } });
      const bodies = replay.wire.map((exchange) => exchange.request.bodyBase64);
      evidence.push({ kind: "wire", summary: `keyed POST retried: ${replay.wire.length} attempts, ${new Set(bodies).size} distinct bodies` });
      if (replay.wire.length === 2 && new Set(bodies).size !== 1) problems.push("a retried write sent a different body");
    }
    if (problems.length >= 3) return ctx.fail(problems.join("; "), evidence);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass("retries turn off per call and per client, a cancelled context stops the backoff, and a retried write replays the same body", evidence);
  },
  redFixtures: [
    {
      id: "backoff-ignores-context",
      describe: "the retry sleep does not watch the context, and max retries cannot be turned off",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("go/client.go", "\tcase <-ctx.Done():\n\t\treturn ctx.Err()\n\tcase <-timer.C:", "\tcase <-timer.C:", "sleep through a cancel"),
          replaceInFile("go/client.go", "\tif retries < 0 {\n\t\tretries = defaultMaxRetries\n\t}\n", "\tif retries <= 0 {\n\t\tretries = defaultMaxRetries\n\t}\n", "zero means the default"),
        );
      },
    },
  ],
});

export const criteria = [r1, r2, r3, r4];
