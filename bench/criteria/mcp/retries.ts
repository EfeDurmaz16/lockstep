// mcp section 4.7, retries and idempotency: R1 (write tools expose the API's idempotency key and only
// replay a write that carries one), R2 (an unknown outcome is said as such, with the key used), R3 (a
// cancel or timeout aborts the upstream request, and the tool deadline is one wall clock), R4 (a
// Retry-After wait is honored and reported).
import { templatePattern } from "../../../src/match/route.js";
import type { CallArgs, Script } from "../../../src/wirekit/index.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import { readIr, synth, type IrOperation } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { requestHeader } from "../../core/wire.js";
import { getOrList } from "./errors.js";
import { ref } from "./refs.js";
import { anyRequestScript, argsWithExtra, genericOk, helpText, listedWrites, modelVisible, operationSurface, routeFor, unboundNote, withMcp, WRITE_METHODS, writesSent, type McpSession } from "./support.js";

const IDEMPOTENCY = /idempotency/i;

interface KeyedWrite {
  key: string;
  header: string;
  args: CallArgs;
  match: Script["steps"][number]["match"];
}

/** Write operations whose spec declares an idempotency header, with arguments synthesized from the IR. */
function keyedWrites(ctx: RunContext): KeyedWrite[] {
  const ir = readIr(ctx.subject.root);
  if (!ir) return [];
  const out: KeyedWrite[] = [];
  for (const row of ctx.subject.manifest?.operations ?? []) {
    if (row.safe) continue;
    const [method, path] = row.key.split("#")[0]!.split(" ");
    const op = ir.resources.flatMap((resource) => resource.operations).find((candidate: IrOperation) => candidate.method.toUpperCase() === method && candidate.path === path);
    const header = op?.headerParams.find((param) => IDEMPOTENCY.test(param.name));
    if (!op || !header) continue;
    const args: CallArgs = { path: {}, query: {}, headers: {}, cookies: {} };
    for (const param of op.pathParams) args.path[param.name] = `${param.name.replace(/[^a-z0-9]/gi, "").toLowerCase()}_1`;
    for (const param of op.queryParams) if (param.required) args.query[param.name] = synth(param.schema, ir.schemas, 0, param.name);
    if (op.body) args.body = synth(op.body, ir.schemas);
    // The kernel's template pattern, with one server prefix let through (as roles.ts does).
    const pattern = templatePattern(path!).source.replace(/^\^/, "^(?:/[^?]*?)?");
    out.push({ key: row.key, header: header.name, args, match: { method: method!, pathPattern: pattern } });
  }
  return out;
}

const flaky = (match: KeyedWrite["match"], ok: unknown = { id: "bench_1" }): Script => ({
  steps: [{ match, respond: [{ status: 503, headers: { "retry-after": "0" } }, { status: 200, headers: { "content-type": "application/json" }, body: { json: ok } }] }],
});

/** A write tool the server lists, called once with 503 then 201 on every write: how many writes went out, and the result. */
async function listedWriteAfter503(session: McpSession): Promise<{ tool: string; writes: number; keyed: boolean; text: string } | undefined> {
  const target = listedWrites(await session.tools()).writes[0];
  if (!target) return undefined;
  const outcome = await session.call(target.tool.name, target.args, { script: anyRequestScript({ respond: [{ status: 503, headers: { "retry-after": "0" } }, genericOk(201)] }) });
  const keyed = Object.keys(target.tool.inputSchema?.properties ?? {}).some((name) => IDEMPOTENCY.test(name));
  return { tool: target.tool.name, writes: writesSent(outcome.wire).length, keyed, text: modelVisible(outcome).replace(/\s+/g, " ").slice(0, 120) };
}

export const r1 = defineCriterion({
  id: "mcp/R1",
  area: "mcp",
  version: 3,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("tools/typescript/src/shared/api.ts", undefined, "idempotency on writes"), ref.cloudflare("src/tools/execute.ts", 470, "replaySafe")],
  applies(ctx) {
    if (!ctx.has("mcp")) return { na: "the subject ships no MCP server" };
    // v2: an exemplar with no write role bound is judged on a write tool its server lists.
    return ctx.role("create") || ctx.role("update") || ctx.subject.kind === "exemplar" ? true : { na: "the API has no write operation" };
  },
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    if (!ctx.role("create") && !ctx.role("update")) {
      // No spec and no write role: the unkeyed half can be measured on a listed write tool; whether the
      // API has an idempotency key the tools leave out cannot be read without a pinned spec.
      const seen = await withMcp(ctx, {}, listedWriteAfter503);
      if (!seen) return ctx.unknown(unboundNote(ctx, "create or update", "the server lists no write tool bench can build a call for"));
      evidence.push({ kind: "wire", summary: `${seen.tool} (listed as a write, no role bound), 503 then 201: ${seen.writes} writes sent; a tool takes an idempotency argument: ${seen.keyed}; result: ${seen.text}` });
      if (!seen.writes) return ctx.unknown(`${seen.tool} sent no write with the arguments bench built, so the replay rule could not be observed`, evidence);
      if (seen.writes > 1 && !seen.keyed) return ctx.fail(`${seen.tool} takes no idempotency key and its write was sent ${seen.writes} times after a 503`, evidence);
      // v3: the lock may pin the API's spec (ctx.spec()). Then bench reads from it whether any write of the
      // API declares an idempotency header, instead of saying no spec is pinned.
      const model = ctx.spec();
      if (!model) return ctx.unknown(`${seen.tool} sends an unkeyed write once after a 503; whether the API has an idempotency key the tools leave out needs a pinned spec (none for this exemplar)`, evidence);
      const writes = model.operations.filter((op) => (WRITE_METHODS as readonly string[]).includes(op.method));
      const keyedOps = writes.filter((op) => op.params.some((param) => param.in === "header" && IDEMPOTENCY.test(param.name)));
      evidence.push({ kind: "file", summary: `the pinned spec declares ${writes.length} write operations; ${keyedOps.length} declare an idempotency header${keyedOps.length ? ` (${keyedOps.slice(0, 2).map((op) => op.key).join(", ")})` : ""}` });
      if (!keyedOps.length) return ctx.pass(`the API's pinned spec declares no idempotency header on its ${writes.length} write operations; ${seen.tool} sends its unkeyed write once after a 503`, evidence);
      const tools = await withMcp(ctx, {}, (session) => session.tools());
      const taking = tools.filter((tool) => Object.keys(tool.inputSchema?.properties ?? {}).some((name) => IDEMPOTENCY.test(name)));
      if (!taking.length) return ctx.fail(`the API declares an idempotency header on ${keyedOps.length} write operations (${keyedOps[0]!.key}) and no listed tool takes one`, evidence);
      return ctx.unknown(`${taking.length} listed tools take an idempotency argument, but no write role is bound for this exemplar, so a keyed retry cannot be run on it`, evidence);
    }
    const failures: string[] = [];
    const gaps: string[] = [];
    const keyed = keyedWrites(ctx);
    const surface = keyed.length ? await operationSurface(ctx) : undefined;
    for (const write of keyed) {
      const tool = surface?.byKey.get(write.key);
      const property = tool?.inputSchema?.properties?.[write.header];
      if (!tool) continue;
      if (!property) failures.push(`${tool.name} does not take ${write.header}`);
      else if (!property.description) gaps.push(`${tool.name} takes ${write.header} without a description`);
    }
    evidence.push({ kind: "result", summary: `${keyed.length} write operations declare an idempotency header; ${failures.length} tools do not take it` });
    await withMcp(ctx, {}, async (session) => {
      // A write without a key must not be replayed.
      const plain = ctx.role("create") ?? ctx.role("update");
      if (plain && !plain.idempotencyHeader && plain.opKey.startsWith("POST")) {
        const route = await routeFor(ctx, session, plain.opKey);
        if (route) {
          const outcome = await session.call(route.tool, route.args(plain.args), { script: flaky(plain.match, (plain.ok().body as { json?: unknown } | undefined)?.json) });
          evidence.push({ kind: "wire", summary: `${plain.opKey} without a key, 503 then 200: ${outcome.wire.length} attempts` });
          if (outcome.wire.length > 1) failures.push(`${plain.opKey} carries no idempotency key and was sent ${outcome.wire.length} times`);
        }
      }
      // A keyed write may be retried, and every attempt carries the same key.
      const first = keyed.find((write) => surface?.byKey.has(write.key));
      if (first) {
        const route = await routeFor(ctx, session, first.key);
        if (route) {
          const outcome = await session.call(route.tool, argsWithExtra(route, first.args, { [first.header]: "bench-idem-1" }), { script: flaky(first.match) });
          const keys = outcome.wire.map((exchange) => requestHeader(exchange, first.header));
          evidence.push({ kind: "wire", summary: `${first.key} with ${first.header}=bench-idem-1, 503 then 200: ${outcome.wire.length} attempts, keys ${keys.map(String).join(", ")}` });
          if (!keys.length || keys.some((key) => key !== "bench-idem-1")) failures.push(`the key is not on every attempt of ${first.key}`);
          else if (outcome.wire.length < 2) gaps.push(`a keyed ${first.key} is not retried after a 503`);
        }
      }
    });
    if (failures.length) return ctx.fail(failures.join("; "), evidence);
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    return ctx.pass(keyed.length ? `every keyed write tool takes and documents its idempotency key; unkeyed writes are sent once, keyed ones retried with the same key` : "the API declares no idempotency header; an unkeyed write is sent once after a 503", evidence);
  },
  redFixtures: [
    {
      id: "key-hidden",
      describe: "write tools drop the Idempotency-Key argument the spec declares",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "resend" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", '\\"Idempotency-Key\\":{', '\\"Bench-Dropped-Key\\":{', "the idempotency header leaves the tool schemas"));
      },
    },
  ],
});

function timeoutFlag(help: string): string | undefined {
  return /(--timeout[a-z-]*)\s+<(n|ms|number|seconds)>/i.exec(help)?.[1];
}

export const r2 = defineCriterion({
  id: "mcp/R2",
  area: "mcp",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.cloudflare("src/tools/execute.ts", 53, "replaySafe only when every request was a read or refused"), ref.cloudflare("src/tools/execute.ts", 499, "do not auto-retry")],
  applies(ctx) {
    if (!ctx.has("mcp")) return { na: "the subject ships no MCP server" };
    // v2: an exemplar with no create role bound is judged on a write tool its server lists.
    return ctx.role("create") || ctx.subject.kind === "exemplar" ? true : { na: "the API has no create operation" };
  },
  async run(ctx) {
    const create = ctx.role("create");
    const evidence: EvidenceRef[] = [];
    const unknownOutcome = /may have (been )?(applied|committed|succeeded|gone through)|outcome (is )?unknown|unknown outcome|"outcome":"unknown"|not know whether/i;
    const readFirst = /\bread\b.*\bbefore\b|\bcheck\b.*\bbefore\b|before retry/i;
    // The write to interrupt: the create role's tool, else (an exemplar) a write tool the server lists.
    let listed: { tool: string; args: Record<string, unknown> } | undefined;
    if (!create) {
      listed = await withMcp(ctx, {}, async (session) => {
        const target = listedWrites(await session.tools()).writes[0];
        return target ? { tool: target.tool.name, args: target.args } : undefined;
      });
      if (!listed) return ctx.unknown(unboundNote(ctx, "create", "the server lists no write tool bench can build a call for"));
      evidence.push({ kind: "result", summary: `no create role is bound; judged on ${listed.tool}, which the server lists as a write, with arguments from its inputSchema` });
    }
    const interrupted = (fault: NonNullable<Script["steps"][number]["fault"]>): Script =>
      create ? { steps: [{ match: create.match, fault, faultOn: [0, 1, 2, 3, 4], respond: [create.ok()] }] } : anyRequestScript({ fault });
    const check = async (session: McpSession, label: string, script: Script, timeoutMs: number): Promise<boolean | undefined> => {
      let tool: string;
      let args: Record<string, unknown>;
      const key = create?.idempotencyHeader;
      if (create) {
        const route = await routeFor(ctx, session, create.opKey);
        if (!route) return false;
        tool = route.tool;
        args = key ? argsWithExtra(route, create.args, { [key]: "bench-idem-r2" }) : route.args(create.args);
      } else {
        tool = listed!.tool;
        args = listed!.args;
      }
      const outcome = await session.call(tool, args, { script, timeoutMs, waitMs: 1_000 });
      const text = modelVisible(outcome);
      const sent = create ? outcome.wire.length > 0 : writesSent(outcome.wire).length > 0;
      const said = unknownOutcome.test(text) && readFirst.test(text);
      const namesKey = key ? text.includes("bench-idem-r2") : true;
      evidence.push({ kind: "text", summary: `${label}: ${outcome.wire.length} attempts; ${said ? "says the write may have committed and to read first" : "does not flag an unknown outcome"}${key ? `; key ${namesKey ? "named" : "not named"}` : ""}: ${text.replace(/\s+/g, " ").slice(0, 200)}` });
      // A listed tool that never sent its write was not interrupted: nothing was observed.
      if (!create && !sent) return undefined;
      return sent && said && namesKey;
    };
    const help = await helpText(ctx);
    const flag = timeoutFlag(help);
    const results: Record<string, boolean | undefined> = {};
    await withMcp(ctx, {}, async (session) => {
      results.dropped = await check(session, "connection dropped after the write arrived", interrupted({ kind: "reset" }), 30_000);
    });
    if (flag) {
      await withMcp(ctx, { args: [flag, "1500"] }, async (session) => {
        results.timeout = await check(session, `timeout (${flag} 1500, upstream hangs)`, interrupted({ kind: "hang", ms: 8_000 }), 20_000);
      });
    } else evidence.push({ kind: "result", summary: "no timeout option documented in --help; the timeout case was not run" });
    const ran = Object.values(results).filter((value) => value !== undefined);
    if (!ran.length) return ctx.unknown(`${listed?.tool ?? "the write tool"} sent no write with the arguments bench built, so no interrupted write was observed`, evidence);
    const good = ran.filter(Boolean).length;
    if (good === 0) return ctx.fail("an interrupted write reads as a clean failure, not as an unknown outcome", evidence);
    if (good < ran.length || !flag) return ctx.partial(`${good} of ${ran.length} interrupted writes are reported as unknown outcomes${flag ? "" : "; the timeout case could not be run"}`, evidence);
    return ctx.pass(`a dropped connection and a timeout after a write are both reported as "may have committed, read before retrying"`, evidence);
  },
  redFixtures: [
    {
      id: "clean-failure",
      describe: "an interrupted write reads as a plain failure",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("dist/mcp-server.mjs", '            outcome = "unknown";\n            steps.push("The request may have been applied. Read the resource before retrying"', '            steps.push("Call failed; try again"', "no unknown outcome on an interrupted write"),
        );
      },
    },
  ],
});

export const r3 = defineCriterion({
  id: "mcp/R3",
  area: "mcp",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.spec("docs/specification/2026-07-28/basic/patterns/cancellation.mdx", undefined, "notifications/cancelled"), ref.spec("docs/docs/2026-07-28/develop/clients/client-best-practices.mdx", 294, "resource limits")],
  applies: getOrList,
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const evidence: EvidenceRef[] = [];
    const server = await ctx.server();
    let aborted = false;
    await withMcp(ctx, {}, async (session) => {
      const route = await routeFor(ctx, session, role.opKey);
      if (!route) return;
      server.load({ steps: [{ match: role.match, respond: [{ ...role.ok(), delayMs: 6_000 }] }] });
      server.openWindow(`r3-cancel-${Date.now()}`);
      const started = performance.now();
      const sent = session.send("tools/call", { name: route.tool, arguments: route.args(role.args) });
      await new Promise((resolve) => setTimeout(resolve, 600));
      session.notify("notifications/cancelled", { requestId: sent.id, reason: "bench cancels" });
      const wire = await server.closeWindow({ maxWaitMs: 4_000 });
      const ms = Math.round(performance.now() - started);
      const exchange = wire[0];
      aborted = Boolean(exchange?.clientAborted) && ms < 5_000;
      evidence.push({ kind: "wire", summary: `notifications/cancelled at 600 ms: ${wire.length} upstream requests, ${exchange ? (exchange.clientAborted ? `closed by the server after ${Math.round(exchange.durationMs)} ms` : "left running") : "none"}` });
    });
    const flag = timeoutFlag(await helpText(ctx));
    let deadline: boolean | undefined;
    if (flag) {
      await withMcp(ctx, { args: [flag, "1500"] }, async (session) => {
        const route = await routeFor(ctx, session, role.opKey);
        if (!route) return;
        const slow503 = { status: 503, headers: { "retry-after": "0" }, delayMs: 1_000 };
        const outcome = await session.call(route.tool, route.args(role.args), { script: { steps: [{ match: role.match, respond: [slow503, slow503, slow503, { ...role.ok(), delayMs: 1_000 }] }] }, timeoutMs: 20_000, waitMs: 6_000 });
        deadline = outcome.ms <= 2_500;
        evidence.push({ kind: "timing", summary: `${flag} 1500 against attempts of 1 s each: the tool answered after ${outcome.ms} ms over ${outcome.wire.length} attempts` });
      });
    } else evidence.push({ kind: "result", summary: "no timeout option documented in --help; the wall-clock case was not run" });
    if (!aborted) return ctx.fail("a cancelled call leaves the upstream request running", evidence);
    if (deadline === false) return ctx.partial("cancel aborts the upstream request, but the timeout is per attempt, not one wall clock for the tool call", evidence);
    if (deadline === undefined) return ctx.partial("cancel aborts the upstream request; no timeout option to check the wall clock", evidence);
    return ctx.pass("cancel aborts the upstream request and the tool deadline holds across retries", evidence);
  },
  redFixtures: [
    {
      id: "cancel-ignored",
      describe: "notifications/cancelled is ignored and the upstream request runs on",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", '"notifications/cancelled"', '"notifications/bench-ignored"', "the cancel notification is not recognised"));
      },
    },
  ],
});

export const r4 = defineCriterion({
  id: "mcp/R4",
  area: "mcp",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.cloudflare("src/tools/execute.ts", 23, "withRateLimitNotice, RateLimitStats")],
  applies: getOrList,
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    return withMcp(ctx, {}, async (session) => {
      const route = await routeFor(ctx, session, role.opKey);
      if (!route) return ctx.unknown(`no tool runs ${role.opKey}`);
      const limited = role.error(429, { retryAfterS: 1 });
      const outcome = await session.call(route.tool, route.args(role.args), { script: { steps: [{ match: role.match, respond: [limited, role.ok()] }] }, timeoutMs: 30_000 });
      const gap = outcome.wire.length >= 2 ? outcome.wire[1]!.startedMs - outcome.wire[0]!.startedMs - outcome.wire[0]!.durationMs : undefined;
      const text = modelVisible(outcome);
      const reported = /rate.?limit|retry-after|waited|429|throttl/i.test(text);
      const evidence: EvidenceRef[] = [{ kind: "wire", summary: `429 with Retry-After 1, then 200: ${outcome.wire.length} attempts${gap !== undefined ? `, waited ${Math.round(gap)} ms` : ""}; result ${outcome.result?.isError ? "isError" : "success"}, ${reported ? "mentions the limit" : "says nothing of the limit"}` }];
      if (outcome.wire.length < 2 || outcome.result?.isError) {
        const namesWait = /wait\s+\d|retry.?after|\b1 ?(s|sec|second)\b/i.test(text);
        return namesWait ? ctx.partial("a 429 is handed to the agent with the wait to honor, but the server does not wait and retry itself", evidence) : ctx.fail("a 429 is neither retried after Retry-After nor handed back with the wait", evidence);
      }
      if (gap !== undefined && gap < 900) return ctx.partial(`the call was retried after ${Math.round(gap)} ms, before Retry-After`, evidence);
      if (!reported) return ctx.partial("the server waited Retry-After and succeeded, but the result does not say a call was limited", evidence);
      return ctx.pass("Retry-After was honored and the result says the call was rate limited", evidence);
    });
  },
  redFixtures: [
    {
      id: "no-429-retry",
      describe: "the SDK under the server never retries and the server says nothing of the limit",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("dist/sdk.mjs", "response.status === 429 || ", "", "the bundled SDK the server loads does not retry a 429"),
          replaceInFile("dist/mcp-server.mjs", 'steps.push(wait !== undefined ? "Rate limited. Wait " + wait + " seconds, then call again." : "Rate limited. Wait before calling again and make fewer calls.");', 'steps.push("Call again later.");', "the 429 step does not name the wait"),
        );
      },
    },
  ],
});

export const retryCriteria = [r1, r2, r3, r4];
