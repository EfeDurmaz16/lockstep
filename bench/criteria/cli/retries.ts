// cli retry, idempotency, timeout and dry-run rows (wire). Every attempt is counted and timed on the
// recording server. RTY-1: reads retry on 5xx, 408 and 429 (honoring Retry-After) and never on other
// 4xx; --max-retries bounds it and --debug shows each attempt. RTY-2: a write is keyed when the API
// declares a key (minted per invocation, overridable, reused on retries), and an unkeyed write is never
// retried. RTY-3: --timeout ends a hung request, Ctrl+C exits 130, and the default is documented.
// RTY-4: --dry-run on a write sends nothing and prints the planned request, credentials redacted.
import type { Exchange } from "../../../src/wirekit/index.js";
import { defineCriterion, type ApplyContext } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { idempotentCreate } from "../../core/roles.js";
import { requestHeader } from "../../core/wire.js";
import { ref } from "./refs.js";
import { argvFor, CANARY, cliBindingFor, hasCli, jsonArgs, jsonDocuments, jsonError, rejectsOption, runCli, shellStatus } from "./support.js";

function gaps(wire: Exchange[]): number[] {
  const out: number[] = [];
  for (let index = 1; index < wire.length; index += 1) out.push(Math.round(wire[index]!.startedMs - (wire[index - 1]!.startedMs + wire[index - 1]!.durationMs)));
  return out;
}

const readRole = (ctx: ApplyContext) => ctx.role("get") ?? ctx.role("list");

// v2: no --json on the reads (the row reads the wire); a missing --max-retries, --timeout or --debug is
// read from the CLI's refusal, not exit 2.
export const rty1 = defineCriterion({
  id: "cli/RTY-1",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.vercel("packages/cli/src/util/client.ts", 810, "honors retryAfterMs plus skew, bails on other 4xx"), ref.wrangler("packages/wrangler/src/cfetch/internal.ts", 304, "parseRetryAfterMs")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return readRole(ctx) ? true : { na: "the API has no get or list operation" };
  },
  async run(ctx) {
    const role = readRole(ctx)!;
    const binding = cliBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${role.opKey}`);
    const argv = argvFor(binding, role.args);
    const once = (respond: ReturnType<typeof role.error>[], extra: string[] = []) => runCli(ctx, [...argv, ...extra], { script: { steps: [{ match: role.match, respond }] } });
    const evidence: EvidenceRef[] = [];
    const five = await once([role.error(503), role.error(503), role.ok()]);
    evidence.push({ kind: "timing", summary: `503, 503, success: exit ${five.exit}, ${five.wire.length} requests, gaps ${gaps(five.wire).join(", ")} ms` });
    if (five.wire.length === 1) return ctx.fail("a read that meets a 503 is not retried", evidence);
    if (five.exit !== 0 || five.wire.length !== 3) return ctx.fail(`503, 503, success took ${five.wire.length} requests and exited ${five.exit}`, evidence);
    const problems: string[] = [];
    const limited = await once([role.error(429, { retryAfterS: 1 }), role.ok()]);
    const limitedGap = gaps(limited.wire)[0];
    evidence.push({ kind: "timing", summary: `429 Retry-After: 1: ${limited.wire.length} requests, gap ${limitedGap ?? "-"} ms` });
    if (limited.wire.length < 2 || (limitedGap ?? 0) < 900) problems.push(`429 with Retry-After: 1 ${limited.wire.length < 2 ? "is not retried" : `waited only ${limitedGap} ms`}`);
    const timeout = await once([role.error(408), role.ok()]);
    evidence.push({ kind: "wire", summary: `408: ${timeout.wire.length} requests` });
    if (timeout.wire.length < 2) problems.push("a 408 is not retried");
    for (const status of [404, 409]) {
      const plain = await once([role.error(status), role.ok()]);
      evidence.push({ kind: "wire", summary: `${status}: ${plain.wire.length} requests, exit ${plain.exit}` });
      if (plain.wire.length > 1) problems.push(`a ${status} is retried`);
    }
    const bounded = await once([role.error(503), role.ok()], ["--max-retries", "0"]);
    evidence.push({ kind: "wire", summary: `--max-retries 0 on 503: exit ${bounded.exit}, ${bounded.wire.length} requests` });
    if (rejectsOption(bounded, "--max-retries")) problems.push("--max-retries is not a flag");
    else if (bounded.wire.length !== 1) problems.push(`--max-retries 0 still made ${bounded.wire.length} requests`);
    const timed = await once([role.ok()], ["--timeout", "5"]);
    if (rejectsOption(timed, "--timeout")) problems.push("--timeout is not a flag");
    else if (timed.exit !== 0) problems.push(`--timeout 5 exits ${timed.exit}`);
    const debug = await runCli(ctx, [...argvFor(binding, role.args), "--debug"], { script: { steps: [{ match: role.match, respond: [role.error(503), role.ok()] }] } });
    const shown = (debug.stderr.match(/\b503\b/g) ?? []).length >= 1 && /\b200\b|\b20\d\b/.test(debug.stderr);
    evidence.push({ kind: "text", summary: `--debug on 503 then success: exit ${debug.exit}, attempts shown ${shown}` });
    if (rejectsOption(debug, "--debug")) problems.push("--debug is not a flag");
    else if (!shown) problems.push("--debug does not show each attempt");
    if (problems.length) return ctx.partial(`reads retry 5xx (3 requests on 503, 503, success), but ${problems.join("; ")}`, evidence);
    return ctx.pass("reads retry 5xx, 408 and 429 (Retry-After honored), not 404 or 409; --max-retries and --timeout bound it; --debug shows each attempt", evidence);
  },
  redFixtures: [
    {
      id: "reads-never-retry",
      describe: "the bundled client retries nothing by default",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", '(retry || (unsafe && baseHeaders["idempotency-key"] !== undefined) ? 2 : 0)', "0", "default to zero retries"));
      },
    },
  ],
});

const KEY_HEADERS = ["idempotency-key", "x-idempotency-key"];

// v2: the write is idempotentCreate(), the POST that declares the idempotency header when there is one.
// v3: when the API declares no idempotency key the rule asks only that an unkeyed write is never
// retried; v2 also required an --idempotency-key flag there (a Lockstep feature, not the rule). A
// missing flag is read from the CLI's refusal, not exit 2. No --json on the runs.
export const rty2 = defineCriterion({
  id: "cli/RTY-2",
  area: "cli",
  version: 3,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("pkg/requests/base.go", 230, "--idempotency flag sets the Idempotency-Key header")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return idempotentCreate(ctx) ? true : { na: "the API has no create operation" };
  },
  async run(ctx) {
    const create = idempotentCreate(ctx)!;
    const binding = cliBindingFor(ctx.subject, create.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${create.opKey}`);
    const header = (create.idempotencyHeader ?? "idempotency-key").toLowerCase();
    const keyOf = (exchange: Exchange) => requestHeader(exchange, header) ?? KEY_HEADERS.map((name) => requestHeader(exchange, name)).find(Boolean);
    const script = () => ({ steps: [{ match: create.match, respond: [create.error(500), create.ok()] }] });
    const argv = argvFor(binding, create.args);
    const evidence: EvidenceRef[] = [];
    const bare = await runCli(ctx, argv, { script: script() });
    const bareKeys = bare.wire.map(keyOf);
    evidence.push({ kind: "wire", summary: `write with no key, 500 then success: exit ${bare.exit}, ${bare.wire.length} requests, keys ${JSON.stringify(bareKeys)}` });
    if (!bare.wire.length) return ctx.unknown(`the write sent no request (exit ${bare.exit}): ${bare.stderr.slice(0, 160)}`, evidence);
    if (bare.wire.length > 1 && (bareKeys.some((key) => !key) || new Set(bareKeys).size > 1)) return ctx.fail(`an unkeyed write was retried (${bare.wire.length} requests, keys ${JSON.stringify(bareKeys)})`, evidence);
    const keyed = await runCli(ctx, [...argv, "--idempotency-key", "bench-key-rty2"], { script: script() });
    const keyedKeys = keyed.wire.map(keyOf);
    const hasFlag = !rejectsOption(keyed, "--idempotency-key");
    evidence.push({ kind: "wire", summary: hasFlag ? `--idempotency-key bench-key-rty2: exit ${keyed.exit}, ${keyed.wire.length} requests, keys ${JSON.stringify(keyedKeys)}` : "--idempotency-key: refused as an unknown flag" });
    const keyedRetried = keyed.wire.length === 2 && keyedKeys.every((key) => key === "bench-key-rty2");
    if (!create.idempotencyHeader) {
      if (hasFlag && !keyedRetried) return ctx.partial(`the API declares no idempotency key and an unkeyed write is not retried, but --idempotency-key does not make the write retryable with one stable key (${JSON.stringify(keyedKeys)})`, evidence);
      return ctx.pass(`the API declares no idempotency key: an unkeyed write is not retried${hasFlag ? ", and --idempotency-key is reused across retries" : ""}`, evidence);
    }
    if (!hasFlag) return ctx.fail(`the API declares ${header} and the CLI has no --idempotency-key flag`, evidence);
    if (!keyedRetried) return ctx.fail(`a caller key does not make the write retryable with one stable key (${JSON.stringify(keyedKeys)})`, evidence);
    const minted = bare.wire.length === 2 && Boolean(bareKeys[0]) && bareKeys[0] === bareKeys[1];
    const second = await runCli(ctx, argv, { script: { steps: [{ match: create.match, respond: [create.ok()] }] } });
    const fresh = Boolean(second.wire[0] && keyOf(second.wire[0]) && keyOf(second.wire[0]) !== bareKeys[0]);
    if (!minted) return ctx.partial(`${header} is declared and --idempotency-key works, but no key is minted, so a write without one is not retried`, evidence);
    if (!fresh) return ctx.partial(`${header} is minted, but two invocations send the same key`, evidence);
    return ctx.pass(`${header} is minted per invocation, reused across retries, and --idempotency-key overrides it`, evidence);
  },
  redFixtures: [
    {
      id: "unkeyed-write-retried",
      describe: "the bundled client retries a write that carries no idempotency key",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("bin/harbor.mjs", 'const maxRetries = unsafe && !retry && baseHeaders["idempotency-key"] === undefined ? 0 : requested;', "const maxRetries = 2;", "retry every write"),
          replaceInFiles(["bin/harbor.mjs"], /const replayable = retry \|\| !unsafe \|\| baseHeaders\["idempotency-key"\] !== undefined;/g, "const replayable = true;", "treat every write as replayable"),
        );
      },
    },
  ],
});

// v2: a missing --timeout is read from the CLI's refusal (v1 took any exit but 2 as a timeout that
// fired, so an unknown-flag error "ended the hung request in 41 ms"); --max-retries is dropped when
// the CLI has no such flag; a death by SIGINT counts as the 130 a shell reports. No --json on the runs.
export const rty3 = defineCriterion({
  id: "cli/RTY-3",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.clig("content/_index.md", 1027, "Ctrl-C exits promptly"), ref.vercel("packages/cli/.agents/skills/cli-ux/references/guidelines.md", undefined, "one root abort signal on SIGINT, SIGTERM, SIGHUP")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return readRole(ctx) ? true : { na: "the API has no get or list operation" };
  },
  async run(ctx) {
    const role = readRole(ctx)!;
    const binding = cliBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${role.opKey}`);
    const hang = { steps: [{ match: role.match, fault: { kind: "hang" as const, ms: 6_000 }, faultOn: [0, 1, 2, 3], respond: [role.ok()] }] };
    const argv = argvFor(binding, role.args);
    const evidence: EvidenceRef[] = [];
    let timed = await runCli(ctx, [...argv, "--timeout", "1", "--max-retries", "0"], { script: hang, timeoutMs: 20_000 });
    if (rejectsOption(timed, "--max-retries") && !rejectsOption(timed, "--timeout")) timed = await runCli(ctx, [...argv, "--timeout", "1"], { script: hang, timeoutMs: 20_000 });
    const reason = jsonError(timed.stderr)?.reason;
    evidence.push({ kind: "timing", summary: `--timeout 1 on a server that never answers: exit ${timed.exit} after ${Math.round(timed.ms)} ms, ${timed.wire.length} requests, reason ${JSON.stringify(reason)}` });
    if (rejectsOption(timed, "--timeout")) return ctx.fail("the CLI has no --timeout flag", evidence);
    if (timed.exit === 0 || timed.ms > 3_500) return ctx.fail(`--timeout 1 did not end the hung request in time (exit ${timed.exit} after ${Math.round(timed.ms)} ms)`, evidence);
    const problems: string[] = [];
    if (!/timeout|timed_out/i.test(String(reason ?? timed.stderr))) problems.push("the timeout is not reported as a timeout");
    const interrupted = await runCli(ctx, argv, { script: hang, signal: { name: "SIGINT", afterMs: 700 }, timeoutMs: 20_000 });
    evidence.push({ kind: "exit", summary: `SIGINT during a hung request: exit ${interrupted.exit}${interrupted.signal ? ` (signal ${interrupted.signal})` : ""}, shell status ${shellStatus(interrupted)} after ${Math.round(interrupted.ms)} ms` });
    if (shellStatus(interrupted) !== 130) problems.push(`SIGINT gives status ${shellStatus(interrupted) ?? interrupted.signal}, not 130`);
    const help = await runCli(ctx, [...binding.argv, "--help"]);
    const flags = await runCli(ctx, ["help", "flags"]);
    const documented = [help.stdout, flags.exit === 0 ? flags.stdout : ""].some((text) => /--timeout[^\n]*default[^\n]*\d|--timeout[^\n]*\(\d+\s*s/i.test(text));
    if (!documented) problems.push("the --timeout default is not documented in help");
    if (problems.length) return ctx.partial(`--timeout ends a hung request in ${Math.round(timed.ms)} ms, but ${problems.join("; ")}`, evidence);
    return ctx.pass(`--timeout 1 ends a hung request in ${Math.round(timed.ms)} ms as a timeout, SIGINT exits 130, the default is documented`, evidence);
  },
  redFixtures: [
    {
      id: "timeout-flag-ignored",
      describe: "--timeout is parsed but never handed to the client",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", "...(timeout !== undefined ? { timeout: Math.round(timeout * 1000) } : {}),", "...{},", "drop --timeout"));
      },
    },
  ],
});

// v2: a CLI with no --dry-run is read from its refusal and fails (the capability is absent); v1 counted
// the refusal's zero requests as "sends nothing". The planned-outcome run uses the command's own JSON
// form.
export const rty4 = defineCriterion({
  id: "cli/RTY-4",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("pkg/requests/base.go", 237, "--dry-run: preview the request without sending it")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return ctx.role("create") ?? ctx.role("update") ?? ctx.role("delete") ? true : { na: "the API has no write operation" };
  },
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];
    let writes = 0;
    for (const name of ["create", "update", "delete"] as const) {
      const role = ctx.role(name);
      const binding = role ? cliBindingFor(ctx.subject, role.opKey) : undefined;
      if (!role || !binding) continue;
      writes += 1;
      const script = { steps: [{ match: role.match, respond: [role.ok()] }] };
      const argv = [...argvFor(binding, role.args), "--dry-run", ...(name === "delete" ? ["--yes"] : [])];
      const human = await runCli(ctx, argv, { script });
      evidence.push({ kind: "wire", summary: `${binding.argv.join(" ")} --dry-run: exit ${human.exit}, ${human.wire.length} requests` });
      if (human.wire.length > 0) return ctx.fail(`${binding.argv.join(" ")} --dry-run sent ${human.wire.length} requests`, evidence);
      if (rejectsOption(human, "--dry-run")) return ctx.fail(`the CLI has no --dry-run: ${binding.argv.join(" ")} refuses it`, evidence);
      if (human.exit !== 0) {
        problems.push(`${binding.argv.join(" ")} --dry-run exits ${human.exit}`);
        continue;
      }
      const text = `${human.stdout}\n${human.stderr}`;
      const path = role.match.pathPattern ? Object.values(role.args.path).every((value) => text.includes(String(value))) : true;
      const method = new RegExp(`\\b${role.match.method ?? "POST"}\\b`).test(text);
      if (!method || !path) problems.push(`${binding.argv.join(" ")} --dry-run does not print the method and URL`);
      if (text.includes(CANARY)) problems.push(`${binding.argv.join(" ")} --dry-run prints the credential`);
      const body = role.args.body && typeof role.args.body === "object" ? Object.keys(role.args.body as Record<string, unknown>)[0] : undefined;
      if (body && !text.includes(body)) problems.push(`${binding.argv.join(" ")} --dry-run does not print the body`);
      const machine = await runCli(ctx, [...argv, ...(await jsonArgs(ctx, argv, script)).args], { script });
      const plan = jsonDocuments(machine.stdout)[0] as Record<string, unknown> | undefined;
      if (machine.wire.length > 0) return ctx.fail(`${binding.argv.join(" ")} --dry-run --json sent a request`, evidence);
      if (plan?.outcome !== "planned") problems.push(`${binding.argv.join(" ")} --dry-run --json does not report outcome: planned`);
    }
    if (writes === 0) return ctx.unknown("no write role has a CLI binding", evidence);
    if (problems.length) return ctx.partial(`--dry-run sends nothing, but ${problems.join("; ")}`, evidence);
    return ctx.pass(`--dry-run on ${writes} write commands sends nothing, prints the method, URL and body with credentials redacted, and --json reports outcome: planned`, evidence);
  },
  redFixtures: [
    {
      id: "dry-run-sends",
      describe: "--dry-run is accepted and ignored, so the write runs",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", 'dryRun: flagOn(parsed, "dry-run"),', "dryRun: false,", "ignore --dry-run"));
      },
    },
  ],
});

export const criteria = [rty1, rty2, rty3, rty4];
