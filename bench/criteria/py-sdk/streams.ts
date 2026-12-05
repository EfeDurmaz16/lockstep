// py-sdk streaming rows: S1 streams are read incrementally, the stream is a context manager with
// close(), a dropped stream resumes with Last-Event-ID, sync and async; S2 stream events are typed and
// public (Stream[EventModel]) and a stream=True call narrows its return type. The stream role's
// operation answers server-sent events from the recording server; the probe finds the SDK's stream
// for it (the bound method, else a sibling whose name says stream or iter) and reads it with timestamps.
import { Buffer } from "node:buffer";
import type { Exchange, Respond, Script } from "../../../src/wirekit/index.js";
import type { OwnedRunContext } from "../../core/context.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { RoleBinding } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { requestHeader } from "../../core/wire.js";
import { NO_EGRESS } from "./auth.js";
import { ref } from "./refs.js";
import { pyBinding, pyKwargsSource, pyPackage, pyWorker, respondJson, revealedTypes, runProbe, runPyright, type PyReport } from "./support.js";

const NOTEBOOK = "file:bench/criteria/py-sdk/red/notebook.yaml";
const GAP_MS = 1_500;

/** One event in the API's own event shape; an exemplar role without an event sample uses its 2xx body. */
function eventPayload(role: RoleBinding): unknown {
  return role.event?.() ?? respondJson(role.ok()) ?? { bench: "event" };
}

function sse(events: Array<{ id?: string; delayMs?: number }>, payload: unknown): Respond {
  return { status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-cache" }, body: { sse: events.map((event) => ({ data: JSON.stringify(payload), ...event })) } };
}

function streamScript(role: RoleBinding, respond: Respond): Script {
  return { steps: [{ match: role.match, respond: [respond] }] };
}

/** The first top-level field of the event that is a Python identifier. */
function eventField(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  return Object.keys(payload).find((key) => /^[a-z_][a-z0-9_]*$/i.test(key));
}

function applies(ctx: Pick<RunContext, "has" | "role" | "subject">): true | { na: string } {
  if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
  return ctx.role("stream") ? true : { na: "the API has no streaming operation" };
}

type StreamReport = PyReport & {
  streamFound?: boolean;
  entry?: string[];
  tried?: Array<Record<string, unknown>>;
  times?: number[];
  closed?: boolean;
  closeMs?: number;
  hasClose?: boolean;
  hasEnter?: boolean;
  hasAsyncEnter?: boolean;
  resumeKwargs?: string[];
  lastIdOn?: string | null;
  streamClass?: { name: string; module: string; publicPath: string | null };
  itemClasses?: Array<{ name: string; module: string; publicPath: string | null }>;
  itemAccess?: Array<{ attr: string; ok: boolean }>;
  error?: PyReport;
};

const describeTried = (report: StreamReport | undefined): string =>
  (report?.tried ?? []).map((entry) => `${(entry.path as string[]).join(".")} ${entry.returned ? `returns ${String(entry.returned)}` : `raises ${String(entry.raised ?? "")}`}`).join("; ") || "no method";

export const s1 = defineCriterion({
  id: "py-sdk/S1",
  area: "py-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/openai/_streaming.py", 26, "Stream[_T] over response.iter_bytes()"), ref.openai("src/openai/_streaming.py", 121, "__enter__ and close()")],
  applies,
  async run(ctx) {
    const role = ctx.role("stream")!;
    const binding = pyBinding(ctx, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no python binding for ${role.opKey}`);
    const payload = eventPayload(role);
    const evidence: EvidenceRef[] = [];
    const probe = (extra: Record<string, unknown> = {}) => ({ "probe:stream": { kind: "stream" as const, binding, read: 5, ...extra } });

    // 1. Incremental: the first event comes at once, the second 1.5 s later; the first item must not wait for it.
    const timed = streamScript(role, sse([{ id: "ev-1" }, { id: "ev-2", delayMs: GAP_MS }, { id: "ev-3" }], payload));
    const worker = await pyWorker(ctx, { probes: probe() }, { env: NO_EGRESS });
    const sync = await runProbe(worker, "probe:stream", role.args, { script: timed });
    const report = sync.report as StreamReport | undefined;
    if (!report) return ctx.unknown(`the probe did not run: ${sync.failure}`);
    if (!report.ok) return ctx.unknown(`the stream probe could not call the binding: ${String(report.hostArg ?? report.str ?? "")}`);
    if (!report.streamFound) return ctx.fail(`no method returns a stream for ${binding.path.join(".")}: ${describeTried(report)}`, [{ kind: "result", summary: describeTried(report) }]);
    const times = report.times ?? [];
    evidence.push({ kind: "timing", summary: `${report.entry!.join(".")} -> ${report.streamClass?.name}: items at ${times.join(", ")} ms (second event sent ${GAP_MS} ms after the first)${report.error ? `; raised ${report.error.name}` : ""}` });
    if (times.length === 0) return ctx.fail(`the stream ${report.entry!.join(".")} yielded no event${report.error ? ` (${report.error.name}: ${String(report.error.str).slice(0, 120)})` : ""}`, evidence);
    if (times[0]! >= GAP_MS - 100) return ctx.fail(`the first event reached the caller after ${times[0]} ms, only when the body ended: the stream is buffered`, evidence);
    if (times.length < 3) return ctx.fail(`the stream yielded ${times.length} of 3 events`, evidence);

    const gaps: string[] = [];
    // 2. A context manager with close(): reading one event and closing ends the connection at once.
    const held = streamScript(role, sse([{ id: "ev-1" }, { id: "ev-2", delayMs: 4_000 }], payload));
    const closing = await pyWorker(ctx, { probes: probe({ closeAfter: 1 }) }, { env: NO_EGRESS });
    const closed = await runProbe(closing, "probe:stream", role.args, { script: held });
    const closeReport = closed.report as StreamReport | undefined;
    const aborted = closed.wire.some((exchange) => exchange.clientAborted);
    evidence.push({ kind: "result", summary: `context manager ${closeReport?.hasEnter || closeReport?.hasAsyncEnter ? "yes" : "no"}, close() ${closeReport?.hasClose ? "yes" : "no"}; after one event close() took ${closeReport?.closeMs ?? "?"} ms and the server saw the client ${aborted ? "hang up" : "stay"}` });
    if (!closeReport?.hasEnter) gaps.push("the stream is not a context manager");
    if (!closeReport?.hasClose) gaps.push("the stream has no close()");
    else if (!aborted) gaps.push("close() after one event leaves the connection open");

    // 3. Resume: the connection drops after two whole events; the next request carries Last-Event-ID.
    const frame = (id: string) => `id: ${id}\ndata: ${JSON.stringify(payload)}\n\n`;
    const whole = frame("ev-1") + frame("ev-2");
    const cut = `${whole}id: ev-3\ndata: {"bench_cut`;
    const dropped: Respond = { status: 200, headers: { "content-type": "text/event-stream" }, body: { text: `${cut}": 1}\n\n` } };
    const resumeScript: Script = {
      steps: [
        { id: "resumed", match: { ...role.match, header: { ...(role.match.header ?? {}), "last-event-id": "^ev-2$" } }, respond: [sse([{ id: "ev-3" }], payload)] },
        { id: "dropped", match: role.match, fault: { kind: "truncate", afterBytes: Buffer.byteLength(cut) }, faultOn: [0, 1, 2, 3, 4, 5], respond: [dropped] },
      ],
    };
    const resumer = await pyWorker(ctx, { probes: probe({ lastIdValue: "ev-2" }) }, { env: NO_EGRESS });
    const first = await runProbe(resumer, "probe:stream", role.args, { script: resumeScript, options: { maxRetries: 0 } });
    const firstReport = first.report as StreamReport | undefined;
    const carries = (wire: Exchange[]) => wire.some((exchange) => requestHeader(exchange, "last-event-id") === "ev-2");
    let resumed = carries(first.wire) ? "the SDK reconnects by itself with Last-Event-ID: ev-2" : undefined;
    if (!resumed && firstReport?.resumeKwargs?.length) {
      const keyword = firstReport.resumeKwargs[0]!;
      const again = await pyWorker(ctx, { probes: probe({ extraKwargs: { [keyword]: "ev-2" } }) }, { env: NO_EGRESS });
      const second = await runProbe(again, "probe:stream", role.args, { script: resumeScript, options: { maxRetries: 0 } });
      if (carries(second.wire) && firstReport.lastIdOn) resumed = `the last id shows as ${firstReport.lastIdOn} and ${keyword}= sends Last-Event-ID`;
      else if (carries(second.wire)) gaps.push(`${keyword}= sends Last-Event-ID, but the SDK does not expose the last id it saw`);
    }
    evidence.push({ kind: "wire", summary: `dropped after two events: ${firstReport?.items?.length ?? 0} items, ${first.wire.length} requests; ${resumed ?? "no request carried Last-Event-ID"}` });
    if (!resumed && !gaps.some((gap) => gap.includes("Last-Event-ID"))) gaps.push("a dropped stream is not resumed with Last-Event-ID (no reconnect and no resume keyword)");

    // 4. Async: the async client's stream is incremental too.
    if (ctx.has("python-async") && pyPackage(ctx.subject)?.asyncClientClass) {
      const asyncRun = await runProbe(worker, "probe:stream", role.args, { script: timed, variant: "async" });
      const asyncReport = asyncRun.report as StreamReport | undefined;
      const asyncTimes = asyncReport?.times ?? [];
      evidence.push({ kind: "timing", summary: `async: ${asyncReport?.streamFound ? `${asyncReport.entry!.join(".")} items at ${asyncTimes.join(", ")} ms` : `no stream (${describeTried(asyncReport)})`}` });
      if (!asyncReport?.streamFound || asyncTimes.length < 3 || asyncTimes[0]! >= GAP_MS - 100) gaps.push("the async client's stream is not read incrementally");
    } else gaps.push("there is no async client to stream with");

    if (gaps.length) return ctx.partial(`${report.entry!.join(".")} yields events as they arrive; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`${report.entry!.join(".")} yields events as they arrive, sync and async, closes its connection on close(), and resumes with Last-Event-ID`, evidence);
  },
  redFixtures: [
    {
      id: "buffered-stream",
      describe: "the stream reads the whole body before it yields the first event",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: NOTEBOOK });
        return fx.mutate(base, replaceInFile("src/notebook_api/_runtime/_sync/_streaming.py", "for line in self.response.iter_lines():", "for line in list(self.response.iter_lines()):", "read every line before the first event"),
          replaceInFile("src/notebook_api/_runtime/_async/_streaming.py", "async for line in self.response.aiter_lines():", "for line in [item async for item in self.response.aiter_lines()]:", "read every line before the first event (async)"));
      },
    },
  ],
});

export const s2 = defineCriterion({
  id: "py-sdk/S2",
  area: "py-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/openai/resources/chat/completions/completions.py", 740, "@overload with stream: Literal[True] returns Stream[ChatCompletionChunk]")],
  applies,
  async run(ctx) {
    const role = ctx.role("stream")!;
    const binding = pyBinding(ctx, role.opKey);
    const pkg = pyPackage(ctx.subject);
    if (!binding || !pkg) return ctx.unknown(`no python binding or package for ${role.opKey}`);
    const payload = eventPayload(role);
    const field = eventField(payload);
    const worker = await pyWorker(ctx, { probes: { "probe:stream": { kind: "stream", binding, read: 2, ...(field ? { itemAttrs: [field] } : {}) } } }, { env: NO_EGRESS });
    const run = await runProbe(worker, "probe:stream", role.args, { script: streamScript(role, sse([{ id: "ev-1" }, { id: "ev-2" }], payload)) });
    const report = run.report as StreamReport | undefined;
    if (!report?.ok) return ctx.unknown(`the stream probe did not run: ${run.failure ?? String(report?.hostArg ?? "")}`);
    if (!report.streamFound) return ctx.fail(`no method returns a stream for ${binding.path.join(".")}: ${describeTried(report)}`);
    const item = report.itemClasses?.[0];
    const stream = report.streamClass!;
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `${report.entry!.join(".")} -> ${stream.module}.${stream.name} (public as ${stream.publicPath ?? "nothing"}); items ${item ? `${item.module}.${item.name} (public as ${item.publicPath ?? "nothing"})` : "none"}; ${field ? `item.${field} ${report.itemAccess?.[0]?.ok ? "works" : "fails"}` : "no field to read"}` }];
    if (!item) return ctx.unknown(`the stream yielded no event${report.error ? `: ${report.error.name}` : ""}`, evidence);
    const untyped = ["dict", "str", "bytes", "list", "object", "tuple"].includes(item.name) || item.module === "builtins";
    const gaps: string[] = [];
    if (untyped) gaps.push(`events are ${item.name}, not an event model`);
    else if (field && !report.itemAccess?.[0]?.ok) gaps.push(`an event has no attribute ${field}`);
    if (!untyped && !item.publicPath) gaps.push(`the event class ${item.name} is not importable from a public module`);
    if (!stream.publicPath) gaps.push(`the stream class ${stream.name} is not public`);

    // Static: the stream call's type names the event model, and a stream=True call is not a union.
    const kwargs = pyKwargsSource(binding, role.args);
    const credential = Object.keys((ctx as OwnedRunContext).loadSpec("python").credentials ?? {})[0] ?? "api_key";
    let staticNote = "not type-checked";
    if (pkg.clientClass && kwargs !== undefined) {
      const consumer = [`from ${pkg.module} import ${pkg.clientClass}`, "", `client = ${pkg.clientClass}(${credential}="k")`, `stream = client.${report.entry!.join(".")}(${kwargs})`, "reveal_type(stream)", "for event in stream:", "    reveal_type(event)", "    break", ""].join("\n");
      const checked = await runPyright(ctx, pkg, ["--outputjson", "s2_consumer.py"], { "s2_consumer.py": consumer });
      if (!checked.ran) gaps.push(`the consumer could not be type-checked (${checked.why})`);
      else {
        const revealed = revealedTypes(checked);
        const streamType = revealed.stream ?? "?";
        const eventType = revealed.event ?? "?";
        staticNote = `pyright: stream is ${streamType}, an event is ${eventType}`;
        evidence.push({ kind: "typecheck", summary: staticNote });
        if (/^(object|Any|Unknown|dict\[.*\]|str|bytes|\?)$/.test(eventType) || /Unknown/.test(eventType)) gaps.push(`pyright types an event as ${eventType}`);
        else if (!untyped && !eventType.includes(item.name)) gaps.push(`pyright types an event as ${eventType}, not ${item.name}`);
        const flagged = [role.args.body, role.args.query].some((group) => group && typeof group === "object" && (group as Record<string, unknown>).stream === true);
        if (flagged && / \| /.test(streamType)) gaps.push(`stream=True does not narrow the return type (${streamType})`);
      }
    }
    const core = !untyped && (!field || report.itemAccess?.[0]?.ok);
    if (!core) return ctx.fail(`${report.entry!.join(".")} yields ${item.name} events, not a typed event model; ${gaps.filter((gap) => !gap.startsWith("events are")).join("; ") || staticNote}`, evidence);
    if (gaps.length) return ctx.partial(`events are ${item.name} models; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`${stream.publicPath} yields ${item.name} (public as ${item.publicPath}); ${staticNote}`, evidence);
  },
  redFixtures: [
    {
      id: "string-events",
      describe: "stream events are handed out as raw strings",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: NOTEBOOK });
        return fx.mutate(base, replaceInFile("src/notebook_api/_runtime/_sse.py", "        return json.loads(data)\n", "        return str(data)\n", "events are raw strings"));
      },
    },
  ],
});
