// cli error rows. ERR-2 (buyer-first): a human error has a headline, the API's own detail (field-level
// on a 422), the id involved, a recovery line that names a command, and the request id; under 8
// lines, no stack trace. 401 names the credential, 429 says when to retry, and a 5xx on a write says
// the outcome is unknown instead of "try again". Read on a real pseudo-terminal against the recording
// server answering each status in the API's own error shape.
import type { Respond } from "../../../src/wirekit/index.js";
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { RoleBinding } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { ref } from "./refs.js";
import { argvFor, cliBindingFor, cliTarget, hasCli, jsonArgs, jsonError, rejectsOption, runCli, runWithOptional, shellStatus, stripAnsi, ttyRunner, type CliRun } from "./support.js";

const REQUEST_ID = "req_bench_err2";

function withField(respond: Respond, field: string): Respond {
  const body = respond.body && "json" in respond.body ? respond.body.json : undefined;
  if (!body || typeof body !== "object" || Array.isArray(body)) return respond;
  return { ...respond, body: { json: { ...(body as Record<string, unknown>), field } } };
}

export const err2 = defineCriterion({
  id: "cli/ERR-2",
  area: "cli",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.supabase("docs/adr/0001-cli-dx-architecture-pillars.md", 215, "what failed, why, how to fix"), ref.vercel("packages/cli/.agents/skills/cli-ux/references/guidelines.md", undefined, "recovery names a command; a 5xx on a non-idempotent mutation is an unknown outcome")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return ctx.role("get") ? true : { na: "the API has no get-by-id operation to provoke a 404 on" };
  },
  async run(ctx) {
    if (!ttyRunner()) return ctx.unknown("no pseudo-terminal runner (python3 with pty) on this machine");
    const target = cliTarget(ctx)!;
    const get = ctx.role("get")!;
    const getBinding = cliBindingFor(ctx.subject, get.opKey);
    if (!getBinding) return ctx.unknown(`the manifest has no CLI binding for ${get.opKey}`);
    const evidence: EvidenceRef[] = [];
    const gaps: string[] = [];
    const human = async (role: RoleBinding, binding: NonNullable<typeof getBinding>, respond: Respond[]) => {
      const run = await runCli(ctx, argvFor(binding, role.args), { script: { steps: [{ match: role.match, respond }] }, tty: true, env: { TERM: "dumb", NO_COLOR: "1" } });
      return { run, text: stripAnsi(run.stdout).trim() };
    };
    const names = (text: string) => text.includes(`${target.bin} `);
    const stack = (text: string) => /^\s+at .+:\d+:\d+\)?$/m.test(text);
    const lines = (text: string) => text.split("\n").filter((line) => line.trim()).length;

    // 404 on get: the headline, the id, the request id and a next command.
    const id = String(Object.values(get.args.path)[0] ?? "");
    const notFound = await human(get, getBinding, [get.error(404, { requestId: REQUEST_ID })]);
    evidence.push({ kind: "text", summary: `404: exit ${notFound.run.exit}, ${JSON.stringify(notFound.text.slice(0, 240))}` });
    if (notFound.run.exit === 0) return ctx.fail("a 404 exits 0", evidence);
    // The headline is the first line that is not a note or warning (a deprecation note may come first).
    const first = notFound.text.split("\n").find((line) => line.trim() && !/^\s*(note|warning|warn|deprecated)\b/i.test(line)) ?? "";
    const headline = /\b404\b|not found/i.test(first);
    const hasRequestId = notFound.text.includes(REQUEST_ID);
    const hasNext = names(notFound.text.split("\n").slice(1).join("\n"));
    if (!headline || (!hasRequestId && !hasNext)) return ctx.fail(`a 404 prints ${headline ? "a headline" : "no 404 headline"}, ${hasRequestId ? "the request id" : "no request id"} and ${hasNext ? "a next command" : "no recovery command"}`, evidence);
    if (!hasRequestId) gaps.push("404: no request id");
    if (!hasNext) gaps.push("404: no recovery line naming a command");
    if (id && !notFound.text.includes(id)) gaps.push(`404: the id ${id} is not named`);
    if (lines(notFound.text) > 8) gaps.push(`404: ${lines(notFound.text)} lines`);
    if (stack(notFound.text)) gaps.push("404: a stack trace");

    // 401: names the credential env var or the login command.
    const unauth = await human(get, getBinding, [get.error(401, { requestId: REQUEST_ID })]);
    const credEnv = target.credentialEnv;
    evidence.push({ kind: "text", summary: `401: ${JSON.stringify(unauth.text.slice(0, 200))}` });
    if (!((credEnv && unauth.text.includes(credEnv)) || /auth login|login/i.test(unauth.text))) gaps.push("401: neither the credential env var nor a login command is named");

    // 429 with Retry-After: says when.
    // Every attempt answers 429 with Retry-After: 3, so a CLI that retries still ends on this error.
    const limited = await human(get, getBinding, [get.error(429, { requestId: REQUEST_ID, retryAfterS: 3 })]);
    evidence.push({ kind: "text", summary: `429: ${JSON.stringify(limited.text.slice(0, 200))}` });
    if (!/\b3\s*(s\b|sec|second)|after 3\b|in 3\b/i.test(limited.text)) gaps.push("429: the Retry-After delay is not shown");

    const create = ctx.role("create");
    const createBinding = create ? cliBindingFor(ctx.subject, create.opKey) : undefined;
    if (create && createBinding) {
      // 422 with a field-level error: the field is shown.
      const body = create.args.body && typeof create.args.body === "object" ? Object.keys(create.args.body as Record<string, unknown>) : [];
      const field = body[0] ?? "name";
      const invalid = await human(create, createBinding, [withField(create.error(422, { requestId: REQUEST_ID }), field)]);
      evidence.push({ kind: "text", summary: `422 with field ${field}: ${JSON.stringify(invalid.text.slice(0, 200))}` });
      if (!invalid.text.includes(field)) gaps.push(`422: the field ${field} from the API's error is dropped`);
      // 500 on a write: an unknown outcome, not "try again".
      const broken = await human(create, createBinding, [create.error(500, { requestId: REQUEST_ID })]);
      evidence.push({ kind: "text", summary: `500 on a write: ${JSON.stringify(broken.text.slice(0, 200))}` });
      if (!/unknown|may have|might have|check/i.test(broken.text)) gaps.push("500 on a write: the outcome is not called unknown");
      if (/\btry again\b|safe to retry/i.test(broken.text) && !/unknown|may have|check/i.test(broken.text)) gaps.push("500 on a write: it says to try again");
    }
    if (gaps.length) return ctx.partial(`human errors have a headline and recovery, but ${gaps.slice(0, 4).join("; ")}`, evidence);
    return ctx.pass("human errors name the status, the id, the request id and a next command; 401, 422, 429 and a failed write each get their own fix", evidence);
  },
  redFixtures: [
    {
      id: "headline-only",
      describe: "a human error prints only its headline: no detail, request id, hint or next command",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", 'err(lines.slice(0, 8).join("\\n") + "\\n");', 'err(lines.slice(0, 1).join("\\n") + "\\n");', "keep only the first error line"));
      },
    },
  ],
});

export const err1 = defineCriterion({
  id: "cli/ERR-1",
  area: "cli",
  // v2 (F1): an API error that exits 0 fails the row whatever else holds. v1 counted it as one wrong
  // code of five, so a CLI reporting a 500 as success stayed partial.
  // v3: the matrix runs without --json (a success must not hinge on the JSON flag's spelling), the 500
  // case drops --max-retries when the CLI has no such flag, and a death by signal n counts as the
  // 128 + n a shell reports for it (the rule is what a script sees in $?).
  version: 3,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh("internal/ghcmd/cmd.go", 45, "exitError 1, exitCancel 2, exitAuth 4, exitPending 8"), ref.gh("pkg/cmd/root/help_topic.go", 310, "help exit-codes")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return ctx.role("get") ? true : { na: "the API has no get-by-id operation" };
  },
  async run(ctx) {
    const get = ctx.role("get")!;
    const binding = cliBindingFor(ctx.subject, get.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${get.opKey}`);
    const argv = argvFor(binding, get.args);
    const at = (respond: Respond[]) => ({ script: { steps: [{ match: get.match, respond }] } });
    const evidence: EvidenceRef[] = [];
    const wrong: string[] = [];
    const table = await runCli(ctx, ["help", "exit-codes"]);
    const documented = table.exit === 0 && /\b0\b/.test(table.stdout) && /\b1\b/.test(table.stdout) && /\b2\b/.test(table.stdout);
    evidence.push({ kind: "exit", summary: `help exit-codes: exit ${table.exit}, lists 0, 1 and 2 ${documented}` });
    const matrix: Array<[string, string[], Parameters<typeof runCli>[2], (exit: number | null) => boolean, string, string[]]> = [
      ["success", argv, at([get.ok()]), (exit) => exit === 0, "0", []],
      ["unknown flag", [...argv, "--bench-bogus"], at([get.ok()]), (exit) => exit === 2, "2", []],
      ["missing id", [...binding.argv], at([get.ok()]), (exit) => exit === 2, "2", []],
      ["404", argv, at([get.error(404)]), (exit) => exit === 1, "1", []],
      ["500", argv, at([get.error(500)]), (exit) => exit === 1, "1", ["--max-retries", "0"]],
    ];
    const create = ctx.role("create");
    const createBinding = create ? cliBindingFor(ctx.subject, create.opKey) : undefined;
    if (createBinding?.bodyFlag) matrix.push(["bad JSON body", [...createBinding.argv, ...createBinding.positionals.map(() => "id_1"), createBinding.bodyFlag, "{not json"], {}, (exit) => exit === 2, "2", []]);
    for (const [name, args, options, ok, want, optional] of matrix) {
      const run = await runWithOptional(ctx, args, optional, options);
      evidence.push({ kind: "exit", summary: `${name}: exit ${run.exit} (want ${want})` });
      if (!ok(run.exit)) wrong.push(`${name} exits ${run.exit}, not ${want}`);
    }
    const hang = { steps: [{ match: get.match, fault: { kind: "hang" as const, ms: 5_000 }, faultOn: [0, 1, 2], respond: [get.ok()] }] };
    for (const [signal, want] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
      const run = await runCli(ctx, argv, { script: hang, signal: { name: signal, afterMs: 600 }, timeoutMs: 15_000 });
      const status = shellStatus(run);
      evidence.push({ kind: "exit", summary: `${signal}: ${run.exit !== null ? `exit ${run.exit}` : `killed by ${run.signal}`}, shell status ${status} (want ${want})` });
      if (status !== want) wrong.push(`${signal} gives status ${status ?? run.signal}, not ${want}`);
    }
    if (!documented) wrong.push("no help exit-codes table");
    const usageWrong = wrong.filter((line) => / not 2$/.test(line)).length;
    // A failed API call reported as success is the one wrong code a script cannot survive.
    const silentFailure = wrong.some((line) => /^(404|500) exits 0,/.test(line));
    if (silentFailure || usageWrong >= 2 || wrong.length > 4) return ctx.fail(wrong.join("; "), evidence);
    if (wrong.length) return ctx.partial(wrong.join("; "), evidence);
    return ctx.pass("exit codes follow a documented table: 0 success, 1 API failure, 2 usage, 130 on SIGINT, 143 on SIGTERM", evidence);
  },
  redFixtures: [
    {
      id: "usage-exits-one",
      describe: "usage errors exit 1 like API failures",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", "const EXIT = { ok: 0, failure: 1, usage: 2,", "const EXIT = { ok: 0, failure: 1, usage: 1,", "usage exits 1"));
      },
    },
    {
      id: "api-failure-exits-zero",
      describe: "a failed API call (404, 500) exits 0, as if it worked",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", "const EXIT = { ok: 0, failure: 1,", "const EXIT = { ok: 0, failure: 0,", "API failures exit 0"));
      },
    },
  ],
});

// v2: the failures run in the command's own JSON form (jsonArgs: --json, or --json <fields>), and
// --max-retries 0 is dropped when the CLI has no such flag, so each case measures its failure.
export const err3 = defineCriterion({
  id: "cli/ERR-3",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.vercel("packages/cli/src/util/agent-output.ts", 21, "ActionRequiredPayload with status, reason, hint"), ref.stripe("pkg/errorcategory/category.go", undefined, "stable error categories")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return ctx.role("get") ? true : { na: "the API has no get-by-id operation" };
  },
  async run(ctx) {
    const get = ctx.role("get")!;
    const binding = cliBindingFor(ctx.subject, get.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${get.opKey}`);
    const base = argvFor(binding, get.args);
    const json = await jsonArgs(ctx, base, { steps: [{ match: get.match, respond: [get.ok()] }] });
    const argv = [...base, ...json.args];
    const cases: Array<[string, Respond[] | undefined, Parameters<typeof runCli>[2]]> = [
      ["404", [get.error(404, { requestId: "req_bench_err3" })], {}],
      ["429", [get.error(429, { requestId: "req_bench_err3", retryAfterS: 9 })], {}],
      ["500", [get.error(500, { requestId: "req_bench_err3" })], {}],
      ["refused connection", undefined, { baseUrl: "http://127.0.0.1:9" }],
    ];
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];
    let anyJson = false;
    for (const [name, respond, options] of cases) {
      const run = await runWithOptional(ctx, argv, ["--max-retries", "0"], { ...(respond ? { script: { steps: [{ match: get.match, respond }] } } : {}), ...options });
      const lines = run.stderr.trim().split("\n").filter(Boolean);
      const doc = jsonError(run.stderr);
      evidence.push({ kind: "text", summary: `${name}: stdout ${run.stdout.length} bytes, stderr ${JSON.stringify(run.stderr.slice(0, 160))}` });
      if (run.stdout.trim()) problems.push(`${name}: stdout is not empty`);
      if (!doc) {
        problems.push(`${name}: stderr is not a JSON document`);
        continue;
      }
      anyJson = true;
      if (lines.length !== 1) problems.push(`${name}: the JSON error is not one line`);
      if (typeof doc.reason !== "string" || !/^[a-z]+(_[a-z]+)*$/.test(doc.reason)) problems.push(`${name}: no snake_case reason`);
      if (typeof (doc.message ?? doc.error) !== "string") problems.push(`${name}: no message`);
      if (typeof doc.retryable !== "boolean") problems.push(`${name}: no retryable`);
      if (!Array.isArray(doc.next)) problems.push(`${name}: no next commands`);
      if (respond && doc.status === undefined) problems.push(`${name}: no status`);
      if (respond && (doc.request_id ?? doc.requestId) !== "req_bench_err3") problems.push(`${name}: no request id`);
      if (name === "429" && (doc.retry_after ?? doc.retryAfter) === undefined) problems.push("429: no retry_after");
    }
    if (!anyJson) return ctx.fail("with --json a failure writes no JSON error to stderr", evidence);
    if (problems.length) return ctx.partial(problems.slice(0, 4).join("; "), evidence);
    return ctx.pass("with --json every failure leaves stdout empty and writes one JSON line to stderr with reason, message, status, request id, retryable and next", evidence);
  },
  redFixtures: [
    {
      id: "text-errors-under-json",
      describe: "under --json a failure prints a plain text line",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", "        err(JSON.stringify({ error: failure.message, reason: failure.reason, exit_code: failure.exit, ...failure.detail }) + \"\\n\");", "        err(\"error: \" + failure.message + \"\\n\");", "plain text error"));
      },
    },
  ],
});

/** What a debug log lacks of the rule's parts: request line, each attempt's status, timing, request id. */
function debugGaps(text: string, method: string, statuses: number[], requestId: string): string[] {
  const problems: string[] = [];
  if (!new RegExp(`\\b${method}\\b`).test(text) || !/https?:\/\/|\s\/\S+/.test(text)) problems.push("no request line (method and URL)");
  if (!statuses.length || !statuses.every((status) => new RegExp(`\\b${status}\\b`).test(text))) problems.push("not every attempt's status is shown");
  if (!/\b\d+(\.\d+)?\s?(ms|µs|us|ns|s)\b/.test(text)) problems.push("no timing");
  if (!text.includes(requestId)) problems.push("no request id");
  return problems;
}

// v2: the rule accepts --debug and <PRODUCT>_DEBUG (=1 or =api); each is judged on its own output, so a
// CLI with only the env var (gh: GH_DEBUG=api) is partial, not "missing parts" read off an unknown-flag
// error. A missing --debug is read from the CLI's refusal, not exit 2. "Every attempt" means every
// request the run made (a CLI that does not retry shows one); timing in any unit counts (gh prints
// "took 854.7µs" for a fast local answer). No --json on the runs.
export const err4 = defineCriterion({
  id: "cli/ERR-4",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh("pkg/cmd/root/help_topic.go", 66, "GH_DEBUG=api logs HTTP traffic"), ref.wrangler("packages/wrangler/src/logger.ts", 30, "WRANGLER_LOG")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no get or list operation" };
  },
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const binding = cliBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${role.opKey}`);
    const secret = "bench-canary-SECRET-err4";
    const requestId = "req_bench_err4";
    const ok = role.ok();
    const script = () => ({ steps: [{ match: role.match, respond: [role.error(503, { requestId }), { ...ok, headers: { ...(ok.headers ?? {}), "x-request-id": requestId } }] }] });
    const method = role.match.method ?? "GET";
    const argv = argvFor(binding, role.args);
    const evidence: EvidenceRef[] = [];
    const statusesOf = (run: CliRun) => run.wire.map((exchange) => exchange.response?.status).filter((status): status is number => typeof status === "number");

    const flagRun = await runCli(ctx, [...argv, "--debug"], { script: script(), credential: secret });
    const hasFlag = !rejectsOption(flagRun, "--debug");
    const flagGaps = hasFlag ? debugGaps(flagRun.stderr, method, statusesOf(flagRun), requestId) : [];
    evidence.push({ kind: "text", summary: hasFlag ? `--debug on 503 then success: exit ${flagRun.exit}, ${flagRun.wire.length} requests, stderr ${JSON.stringify(flagRun.stderr.slice(0, 200))}` : "--debug: refused as an unknown flag" });

    const envHelp = await runCli(ctx, ["help", "environment"]);
    const debugName = envHelp.exit === 0 ? /\b[A-Z][A-Z0-9_]*_DEBUG\b/.exec(envHelp.stdout)?.[0] : undefined;
    let envRun: CliRun | undefined;
    let envGaps: string[] = [];
    let envValue = "";
    if (debugName) {
      for (const value of ["1", "api"]) {
        const run = await runCli(ctx, argv, { script: script(), credential: secret, env: { [debugName]: value } });
        const gaps = debugGaps(run.stderr, method, statusesOf(run), requestId);
        if (!envRun || gaps.length < envGaps.length) {
          envRun = run;
          envGaps = gaps;
          envValue = value;
        }
        if (!gaps.length) break;
      }
      evidence.push({ kind: "text", summary: `${debugName}=${envValue} on 503 then success: ${envRun!.wire.length} requests, stderr ${JSON.stringify(envRun!.stderr.slice(0, 200))}` });
    }
    if ([flagRun, envRun].some((run) => run && `${run.stdout}${run.stderr}`.includes(secret))) return ctx.fail("debug output prints the credential", evidence);
    const flagWorks = hasFlag && flagGaps.length < 3;
    const envWorks = Boolean(envRun) && envGaps.length < 3 && envRun!.stderr.trim().length > 0;
    if (!flagWorks && !envWorks) return ctx.fail(`neither --debug nor a documented <PRODUCT>_DEBUG logs the request: ${(hasFlag ? flagGaps : envGaps).join("; ") || (debugName ? `${debugName} prints nothing` : "no --debug flag and no _DEBUG variable")}`, evidence);
    const problems: string[] = [];
    if (!hasFlag) problems.push("there is no --debug flag");
    else problems.push(...flagGaps.map((gap) => `--debug: ${gap}`));
    if (!debugName) problems.push("no <PRODUCT>_DEBUG env var is documented");
    else if (!envWorks) problems.push(`${debugName} does not log the request`);
    else problems.push(...envGaps.map((gap) => `${debugName}=${envValue}: ${gap}`));
    if (problems.length) return ctx.partial(`debug output logs and redacts, but ${problems.join("; ")}`, evidence);
    return ctx.pass("--debug and <PRODUCT>_DEBUG print the request line, each attempt's status, timing and the request id, with the credential redacted", evidence);
  },
  redFixtures: [
    {
      id: "debug-silent",
      describe: "--debug is accepted and prints nothing",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", /verbose: flagOn\(parsed, "verbose"\) \|\| flagOn\(parsed, "debug"\) \|\| [^\n]*,\n/, "verbose: false,\n", "never log"));
      },
    },
  ],
});

export const criteria = [err1, err2, err3, err4];
