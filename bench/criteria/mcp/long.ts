// mcp section 4.9, streaming and long-running work: L1 (an accepted-for-later operation returns a
// handle and a way to poll it, or a task, with progress and a stated handle lifetime), L2 (a streaming
// endpoint is collected up to a budget with a marker, or handed out as a resource or handle, and never
// buffered past the tool's deadline).
import type { Respond, Script } from "../../../src/wirekit/index.js";
import { defineCriterion, type ApplyContext, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import { readIr, synth } from "../../core/roles.js";
import type { SpecOperation } from "../../core/spec.js";
import type { EvidenceRef } from "../../core/types.js";
import { ref } from "./refs.js";
import { synthCall } from "./scope.js";
import { helpText, modelVisible, resultText, routeFor, unboundNote, withMcp, type McpTool } from "./support.js";

/** Operations the spec says finish later: their first 2xx is 202 Accepted. */
function acceptedOperations(ctx: ApplyContext): SpecOperation[] {
  const bound = new Set((ctx.subject.manifest?.operations ?? []).map((row) => row.key.split("#")[0]!));
  return (ctx.spec()?.operations ?? []).filter((op) => op.success?.status === 202 && bound.has(op.key));
}

const JOB = "job_bench_42";
const LIFETIME = /\b(expire[sd]?|lifetime|valid for|kept for|available for|retain(ed)?|ttl)\b|\b\d+\s*(seconds?|minutes?|hours?|days?)\b/i;
const POLLER = /\b(status|poll|wait|job|operation|task|progress|check)\b/i;

/** The 202 body: the success schema synthesized, with the job id and a pending status where the schema has them. */
function acceptedBody(ctx: RunContext, opKey: string): Record<string, unknown> {
  const ir = readIr(ctx.subject.root);
  const op = ir?.resources.flatMap((resource) => resource.operations).find((candidate) => `${candidate.method.toUpperCase()} ${candidate.path}` === opKey.split("#")[0]);
  const value = op?.success && ir ? synth(op.success, ir.schemas) : undefined;
  const body = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return { ...body, id: JOB, ...("status" in body || !Object.keys(body).length ? { status: "pending" } : {}) };
}

export const l1 = defineCriterion({
  id: "mcp/L1",
  area: "mcp",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.spec("docs/specification/2026-07-28/server/tools.mdx", undefined, "Stateful Tools: handles, lifetime in the description"), ref.spec("docs/seps/2663-tasks-extension.mdx", undefined, "io.modelcontextprotocol/tasks")],
  applies(ctx) {
    if (!ctx.has("mcp")) return { na: "the subject ships no MCP server" };
    // With no spec (an exemplar's lock pins none) nothing says which operations answer 202, so the row
    // is unknown there, not not-applicable.
    if (!ctx.spec() && ctx.subject.kind === "exemplar") return true;
    return acceptedOperations(ctx).length ? true : { na: "no operation of the API answers 202 Accepted" };
  },
  async run(ctx) {
    if (!ctx.spec()) return ctx.unknown("no spec is pinned for this exemplar, so which of its operations answer 202 Accepted is not known");
    const op = acceptedOperations(ctx)[0];
    if (!op) return ctx.unknown("no bound operation of the spec answers 202 Accepted");
    const call = synthCall(ctx, op.key);
    if (!call) return ctx.unknown(`no arguments could be built for ${op.key}`);
    const server = await ctx.server();
    const body = acceptedBody(ctx, op.key);
    const json = { "content-type": "application/json" };
    const accepted: Respond = { status: 202, headers: { ...json, location: `${server.url}/bench-jobs/${JOB}` }, body: { json: body } };
    const done: Respond = { status: 200, headers: json, body: { json: { ...body, status: "succeeded" } } };
    const script: Script = { steps: [{ match: call.match, respond: [accepted] }, { match: { method: "GET" }, respond: [done] }] };
    const evidence: EvidenceRef[] = [];
    const seen = await withMcp(ctx, {}, async (session) => {
      const route = await routeFor(ctx, session, op.key);
      if (!route) return undefined;
      const tools = await session.tools();
      const discover = session.era === "modern" ? await session.request("server/discover", {}) : undefined;
      const capabilities = JSON.stringify((discover?.result?.capabilities ?? session.handshake?.capabilities ?? {}) as unknown);
      const before = session.serverRequests.length;
      const outcome = await session.call(route.tool, route.args(call.args), { script, meta: { progressToken: "bench-progress-1" } });
      const progress = session.serverRequests.slice(before).filter((request) => request.method === "notifications/progress" && request.params?.progressToken === "bench-progress-1").length;
      const text = modelVisible(outcome);
      const task = outcome.result?.resultType === "task" || Boolean(outcome.result && "task" in outcome.result) || /io\.modelcontextprotocol\/tasks|"tasks"/.test(capabilities);
      const handle = text.includes(JOB) || text.includes("bench-jobs/");
      // The poll tool: one the result names, else a read tool that says it checks status or waits.
      const named = tools.filter((tool) => tool.name !== route.tool && text.includes(tool.name));
      const poller: McpTool | undefined = named[0] ?? tools.find((tool) => tool.name !== route.tool && tool.annotations?.readOnlyHint === true && POLLER.test(`${tool.name} ${tool.description ?? ""}`) && (tool.inputSchema?.required ?? []).length <= 1);
      let polled = false;
      let pollNote = "no poll tool";
      if (poller && handle) {
        const required = (poller.inputSchema?.required ?? [])[0] ?? Object.keys(poller.inputSchema?.properties ?? {}).find((name) => /id|handle|job|operation|task/i.test(name));
        const pollOutcome = await session.call(poller.name, required ? { [required]: JOB } : {}, { script });
        const pollText = modelVisible(pollOutcome);
        polled = !pollOutcome.result?.isError && !pollOutcome.error && pollOutcome.wire.length > 0 && /succeeded/.test(pollText);
        pollNote = `${poller.name}${required ? `(${required}=${JOB})` : ""}: ${polled ? "reached succeeded" : `did not reach succeeded (${pollText.replace(/\s+/g, " ").slice(0, 100)})`}`;
      }
      const lifetime = [route.definition, ...(poller ? [poller] : [])].some((tool) => LIFETIME.test(tool.description ?? "")) || LIFETIME.test(text);
      return { tool: route.tool, error: Boolean(outcome.result?.isError || outcome.error), sent: outcome.wire.length, task, handle, polled, pollNote, progress, lifetime, text: text.replace(/\s+/g, " ").slice(0, 160) };
    });
    if (!seen) return ctx.unknown(`no tool runs ${op.key}`);
    evidence.push(
      { kind: "wire", summary: `${seen.tool} (${op.key}, answered 202 with job ${JOB}): ${seen.sent} requests, ${seen.error ? "an error result" : "a result"}: ${seen.text}` },
      { kind: "result", summary: `handle ${seen.handle ? "returned" : "not returned"}; task ${seen.task ? "yes" : "no"}; ${seen.pollNote}; progress notifications ${seen.progress}; lifetime ${seen.lifetime ? "stated" : "not stated"}` },
    );
    if (!seen.sent) return ctx.fail(`${seen.tool} sent no request for ${op.key}`, evidence);
    if (seen.error) return ctx.fail(`a 202 Accepted from ${op.key} comes back as an error result`, evidence);
    if (!seen.handle && !seen.task) return ctx.fail(`${seen.tool} returns no handle or task for the job the API accepted: the agent cannot follow the work`, evidence);
    const gaps = [...(seen.polled || seen.task ? [] : ["no poll tool reaches the finished job"]), ...(seen.progress ? [] : ["no progress notification for the progress token"]), ...(seen.lifetime ? [] : ["the handle lifetime is not stated"])];
    if (gaps.length) return ctx.partial(`the job handle is returned; ${gaps.join("; ")}`, evidence);
    return ctx.pass("the accepted operation returns a handle, a poll tool reaches the finished job, progress is reported and the handle lifetime is stated", evidence);
  },
  redFixtures: [
    {
      id: "handle-dropped",
      describe: "write results drop the API's response, so the accepted job's id never reaches the agent",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "file:bench/criteria/mcp/red/long.yaml" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", "const envelope = shapeResult(row, value, args, config, select);", 'const envelope = shapeResult(row, row.access === "read" ? value : null, args, config, select);', "write results lose their value"));
      },
    },
  ],
});

const EVENTS = 10_000;
const TOKEN_CEILING = 25_000;
const MARKED = /truncat|omitted|more events|were cut|was cut|remaining|dropped|last_?event_?id|resume|stopped after|limit/i;

export const l2 = defineCriterion({
  id: "mcp/L2",
  area: "mcp",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.cloudflare("src/truncate.ts", 1, "budgeted collection with a marker")],
  applies(ctx) {
    if (!ctx.has("mcp")) return { na: "the subject ships no MCP server" };
    // An exemplar's roles.json may bind no stream although the API streams: unknown, not not-applicable.
    return ctx.role("stream") || ctx.subject.kind === "exemplar" ? true : { na: "the API has no streaming operation" };
  },
  async run(ctx) {
    if (!ctx.role("stream")) return ctx.unknown(unboundNote(ctx, "stream"));
    const stream = ctx.role("stream")!;
    const sample = (stream.event?.() ?? {}) as Record<string, unknown>;
    const events = Array.from({ length: EVENTS }, (_, index) => ({ data: JSON.stringify({ ...sample, ...("id" in sample || !Object.keys(sample).length ? { id: `evt-${index}` } : {}) }), id: `evt-${index}` }));
    const sse: Respond = { status: 200, headers: { "content-type": "text/event-stream" }, body: { sse: events } };
    const stalled: Respond = { status: 200, headers: { "content-type": "text/event-stream" }, body: { sse: [...events.slice(0, 3), { ...events[3]!, delayMs: 15_000 }] } };
    const steps = (respond: Respond): Script["steps"] => (stream.streamJson ? [{ match: { ...stream.match, bodyContains: '"stream":true' }, respond: [respond] }, { match: stream.match, respond: [stream.ok()] }] : [{ match: stream.match, respond: [respond] }]);
    const evidence: EvidenceRef[] = [];
    const full = await withMcp(ctx, {}, async (session) => {
      const route = await routeFor(ctx, session, stream.opKey);
      if (!route) return undefined;
      const outcome = await session.call(route.tool, route.args(stream.args), { script: { steps: steps(sse) }, timeoutMs: 90_000 });
      return { route, outcome };
    });
    if (!full) return ctx.unknown(`no tool runs ${stream.opKey}`);
    const { route, outcome } = full;
    const exchange = outcome.wire[0];
    if (!exchange) return ctx.fail(`${route.tool} sent no request for ${stream.opKey}`, evidence);
    if (stream.streamJson && exchange.stepIndex === 1) {
      evidence.push({ kind: "wire", summary: `${route.tool} calls the JSON form of ${stream.opKey}; no stream is read` });
      return ctx.pass(`${route.tool} reads the JSON form of the dual endpoint, so no stream is buffered`, evidence);
    }
    const text = resultText(outcome.result);
    const all = text.length + (outcome.result?.structuredContent ? JSON.stringify(outcome.result.structuredContent).length : 0);
    const tokens = Math.ceil(all / 4);
    const handed = (outcome.result?.content ?? []).some((part) => part.type === "resource_link" || part.type === "resource");
    const marked = MARKED.test(text) || MARKED.test(JSON.stringify(outcome.result?.structuredContent ?? {}));
    const kept = (text.match(/evt-\d+/g) ?? []).length;
    evidence.push({ kind: "result", summary: `${EVENTS} events (${exchange.response?.bodyBytes ?? 0} bytes upstream) came back as ${all} chars (about ${tokens} tokens), ${kept} event ids; ${outcome.result?.isError ? "isError, " : ""}marker ${marked}, resource or handle ${handed}` });
    if (!outcome.result) return ctx.fail(`no result for a ${EVENTS}-event stream: ${outcome.error?.message ?? "no reply"}`, evidence);
    if (tokens > TOKEN_CEILING) return ctx.fail(`the stream came back as about ${tokens} tokens, over the ${TOKEN_CEILING}-token ceiling: it was buffered with no budget`, evidence);
    if (outcome.result.isError && !kept && !handed) return ctx.fail(`the stream cannot be read through ${route.tool}: ${text.replace(/\s+/g, " ").slice(0, 160)}`, evidence);
    // A stream that stalls must not hold the call past the tool's deadline.
    const flag = /(--timeout[a-z-]*)\s+<(n|ms|number|seconds)>/i.exec(await helpText(ctx))?.[1];
    let stallOk: boolean | undefined;
    if (flag) {
      await withMcp(ctx, { args: [flag, "1500"] }, async (session) => {
        const stall = await session.call(route.tool, route.args(stream.args), { script: { steps: steps(stalled) }, timeoutMs: 25_000, waitMs: 500 });
        stallOk = Boolean(stall.reply) && stall.ms < 6_000;
        evidence.push({ kind: "timing", summary: `${flag} 1500 with a stream that stalls after 3 events: answered after ${stall.ms} ms, ${(resultText(stall.result).match(/evt-\d+/g) ?? []).length} events kept` });
      });
    } else evidence.push({ kind: "result", summary: "no timeout option documented in --help; the stall case was not run" });
    if (stallOk === false) return ctx.fail("a stream that stalls holds the tool call past its deadline", evidence);
    const gaps = [...(marked || handed ? [] : ["the cut is not marked"]), ...(stallOk === undefined ? ["the stall case could not be run"] : [])];
    if (gaps.length) return ctx.partial(`the stream fits a budget (${tokens} tokens); ${gaps.join("; ")}`, evidence);
    return ctx.pass(`the stream is ${handed ? "handed out as a resource" : `collected to about ${tokens} tokens and marked`}, and a stalled stream ends at the deadline`, evidence);
  },
  redFixtures: [
    {
      id: "unbudgeted-stream",
      describe: "the result budget is off, so a long stream is buffered whole",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "file:bench/criteria/mcp/red/stream.yaml" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", "export function fitsBudget(payload, config) {\n", "export function fitsBudget(payload, config) {\n    return true;\n", "every result fits"));
      },
    },
  ],
});

export const longCriteria = [l1, l2];
