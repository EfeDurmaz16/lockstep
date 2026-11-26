// ts-sdk/S2: the stream lifecycle is safe. Driven over a real socket against a recorded event stream:
// a break after the first event closes the body (the server sees the client go before the stream ends),
// an AbortSignal stops a stream mid-way, the stream can be split with tee() into two readers that see
// every event, and an `event: error` mid-stream throws an SDK error class. Reconnecting with
// Last-Event-ID is judged only where the operation declares that header. The stream is the one the
// bound method gives; when that method buffers the whole stream into an array, a sibling method of the
// same resource that returns a lazy stream (stream, iterate) is used and the evidence says so.
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import type { OpBinding } from "../../../src/wirekit/index.js";
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { tsBinding } from "./probe.js";
import { ref } from "./refs.js";
import { constructPrelude, CONSTRUCT_EXPORT } from "./support.js";

const GENERIC = new Set(["Error", "TypeError", "SyntaxError", "DOMException", "AbortError", "Object", "?"]);

const S2_SOURCE = (prelude: string, binding: unknown) => `// bench ts-sdk/S2: stream lifecycle probes
${prelude}${CONSTRUCT_EXPORT}
const BINDING = ${JSON.stringify(binding)};
const SIBLINGS = ["stream", "iterate", "createStream", "streamEvents"];
let chosen;
const lazy = (value) => value != null && typeof value[Symbol.asyncIterator] === "function" && !Array.isArray(value);
function argsOf(args) { return BINDING.args.map((slot) => slot.slot === "path" ? args.path[slot.name] : args[slot.slot]); }
function owner(client) { let own; let fn = client; for (const key of BINDING.path.slice(0, -1)) { own = fn; fn = fn == null ? undefined : fn[key]; } return fn; }
async function start(ctx, name, opts) {
  const target = owner(ctx.client);
  const started = target[name](...argsOf(ctx.args), ...(opts ? [opts] : []));
  return lazy(started) ? started : await started;
}
async function open(ctx, opts) {
  if (chosen) return { stream: await start(ctx, chosen, opts), via: chosen };
  return { stream: await start(ctx, BINDING.path[BINDING.path.length - 1], opts), via: BINDING.path[BINDING.path.length - 1] };
}
function chainOf(error) {
  const chain = [];
  let proto = error == null ? undefined : Object.getPrototypeOf(error);
  while (proto && proto !== Object.prototype) { chain.push(proto.constructor && proto.constructor.name ? proto.constructor.name : "?"); proto = Object.getPrototypeOf(proto); }
  return chain;
}
async function drain(stream, cap = 50) {
  const items = [];
  for await (const item of stream) { items.push(item); if (items.length >= cap) break; }
  return items;
}
export async function invoke(ctx) {
  const mode = ctx.opKey.slice("probe:".length);
  try {
    if (mode === "shape") {
      const last = BINDING.path[BINDING.path.length - 1];
      const first = await start(ctx, last);
      if (lazy(first)) { chosen = last; await drain(first); return { via: last, buffered: false }; }
      const target = owner(ctx.client);
      for (const name of SIBLINGS) {
        if (name === last || !target || typeof target[name] !== "function") continue;
        chosen = name;
        return { via: name, buffered: true };
      }
      chosen = last;
      return { via: last, buffered: true, noLazy: true };
    }
    if (mode === "break") {
      const { stream, via } = await open(ctx);
      let seen = 0;
      for await (const item of stream) { void item; seen += 1; break; }
      return { via, seen };
    }
    if (mode === "abort") {
      const controller = new AbortController();
      const { stream, via } = await open(ctx, { signal: controller.signal });
      const iterator = stream[Symbol.asyncIterator]();
      const first = await iterator.next();
      controller.abort();
      try {
        const next = await iterator.next();
        return { via, first: !first.done, after: next.done ? "ended" : "continued" };
      } catch (error) {
        return { via, first: !first.done, after: "threw", name: error && error.constructor ? error.constructor.name : typeof error };
      }
    }
    if (mode === "tee") {
      const { stream, via } = await open(ctx);
      if (typeof stream.tee !== "function") { await drain(stream); return { via, tee: false }; }
      const [left, right] = stream.tee();
      const [a, b] = await Promise.all([drain(left), drain(right)]);
      return { via, tee: true, left: a.length, right: b.length, same: JSON.stringify(a) === JSON.stringify(b) };
    }
    if (mode === "error") {
      const { stream, via } = await open(ctx);
      try {
        const items = await drain(stream);
        return { via, threw: false, items: items.length, last: JSON.stringify(items[items.length - 1] ?? null).slice(0, 120) };
      } catch (error) {
        return { via, threw: true, name: error && error.constructor ? error.constructor.name : typeof error, chain: chainOf(error) };
      }
    }
    return { failed: "unknown probe " + mode };
  } catch (error) {
    return { failed: (error && error.constructor ? error.constructor.name : typeof error) + ": " + String(error && error.message).slice(0, 200) };
  }
}
`;

export const s2 = defineCriterion({
  id: "ts-sdk/S2",
  area: "ts-sdk",
  // v2: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/core/streaming.ts", 82, "Cannot iterate over a consumed stream, use .tee(); controller abort on early exit")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return ctx.role("stream") ? true : { na: "the API has no streaming operation" };
  },
  async run(ctx) {
    const stream = ctx.role("stream")!;
    const binding = tsBinding(ctx.subject, stream.opKey);
    if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for ${stream.opKey}`);
    const sample = stream.event?.() ?? { id: "event" };
    const event = (index: number): string => {
      const value = structuredClone(sample) as Record<string, unknown>;
      if (value && typeof value === "object" && "id" in value) value.id = `event-${index}`;
      return JSON.stringify(value);
    };
    const sse = (events: Array<{ data: string; event?: string; delayMs?: number }>) => ({ steps: [{ match: stream.match, respond: [{ status: 200, headers: { "content-type": "text/event-stream" }, body: { sse: events } }] }] });
    const slow = sse(Array.from({ length: 10 }, (_, index) => ({ data: event(index), delayMs: index === 0 ? 0 : 150 })));
    const quick = sse(Array.from({ length: 3 }, (_, index) => ({ data: event(index) })));
    const errorBody = JSON.stringify((stream.error(500).body as { json?: unknown } | undefined)?.json ?? { error: { message: "bench stream error" } });
    const broken = sse([{ data: event(0) }, { event: "error", data: errorBody }, { data: event(2) }]);
    const body = stream.args.body && typeof stream.args.body === "object" ? { ...(stream.args.body as Record<string, unknown>), ...(stream.streamJson ? { stream: true } : {}) } : stream.args.body;
    const args = { ...stream.args, body };

    const adapter = join(ctx.scratch, "s2-adapter.mjs");
    writeFileSync(adapter, S2_SOURCE(constructPrelude(ctx.subject), binding));
    const keys = ["probe:shape", "probe:break", "probe:abort", "probe:tee", "probe:error"];
    const worker = await ctx.worker("ts", { adapter, bindings: Object.fromEntries(keys.map((key) => [key, { kind: "adapter" } as OpBinding])) });
    const probe = async (key: string, script: ReturnType<typeof sse>) => {
      const result = await worker.call(key, args, "call", { script });
      const value = result.outcome.kind === "value" ? (result.outcome.value as Record<string, unknown>) : { failed: `${result.outcome.error.className}: ${result.outcome.error.message.slice(0, 160)}` };
      return { value, wire: result.wire };
    };
    const evidence: EvidenceRef[] = [];
    const shape = await probe("probe:shape", quick);
    if (shape.value.failed) return ctx.unknown(`the stream could not be opened: ${String(shape.value.failed)}`);
    const via = String(shape.value.via);
    evidence.push({ kind: "result", summary: `stream from ${binding.path.slice(0, -1).concat(via).join(".")}()${shape.value.buffered ? `, because ${binding.path.join(".")}() buffers the whole stream into an array` : ""}` });

    const broke = await probe("probe:break", slow);
    const exchange = broke.wire[broke.wire.length - 1];
    const closed = Boolean(exchange?.clientAborted) && (exchange?.durationMs ?? Infinity) < 1_200;
    evidence.push({ kind: "wire", summary: `break after the first of 10 events (150 ms apart): ${broke.value.failed ? String(broke.value.failed) : `the client ${exchange?.clientAborted ? "closed the connection" : "kept reading"} after ${Math.round(exchange?.durationMs ?? 0)} ms`}` });

    const aborted = await probe("probe:abort", slow);
    const abortExchange = aborted.wire[aborted.wire.length - 1];
    const stopped = !aborted.value.failed && aborted.value.after !== "continued" && Boolean(abortExchange?.clientAborted);
    evidence.push({ kind: "wire", summary: `AbortSignal aborted after the first event: ${aborted.value.failed ? String(aborted.value.failed) : `the next read ${String(aborted.value.after)}${aborted.value.name ? ` (${String(aborted.value.name)})` : ""}, the connection ${abortExchange?.clientAborted ? "closed" : "stayed open"}`}` });

    const teed = await probe("probe:tee", quick);
    const tee = teed.value.tee === true && teed.value.same === true && teed.value.left === 3;
    evidence.push({ kind: "result", summary: `tee(): ${teed.value.failed ? String(teed.value.failed) : teed.value.tee ? `two readers saw ${String(teed.value.left)} and ${String(teed.value.right)} events, ${teed.value.same ? "the same" : "different"}` : "no tee() on the stream"}` });

    const errored = await probe("probe:error", broken);
    const chain = (errored.value.chain as string[] | undefined) ?? [];
    const typedError = errored.value.threw === true && !GENERIC.has(String(errored.value.name)) && chain.some((name) => !GENERIC.has(name));
    evidence.push({ kind: "result", summary: `event: error mid-stream: ${errored.value.failed ? String(errored.value.failed) : errored.value.threw ? `threw ${String(errored.value.name)} (${chain.join(" < ")})` : `no throw; ${String(errored.value.items)} items, the last ${String(errored.value.last)}`}` });

    const declaresResume = Boolean(stream.spec?.params.some((param) => param.in === "header" && /^last-event-id$/i.test(param.name))) || Object.keys(stream.args.headers).some((name) => /^last-event-id$/i.test(name));
    const core: string[] = [];
    if (!closed) core.push("a break does not close the body");
    if (!stopped) core.push("an AbortSignal does not stop the stream");
    if (core.length) return ctx.fail(core.join("; "), evidence);
    const gaps: string[] = [];
    if (!tee) gaps.push("the stream cannot be split with tee()");
    if (!typedError) gaps.push("an error event mid-stream does not throw an SDK error class");
    if (declaresResume) gaps.push("the operation declares Last-Event-ID, and reconnecting with it is not measured");
    if (gaps.length) return ctx.partial(`a break closes the body and an AbortSignal stops the stream; ${gaps.join("; ")}`, evidence);
    return ctx.pass("a break closes the body, an AbortSignal stops the stream, tee() gives two full readers, and an error event throws an SDK error class", evidence);
  },
  redFixtures: [
    {
      id: "break-keeps-reading",
      describe: "leaving the stream loop no longer closes the response body",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "file:bench/criteria/ts-sdk/red/stream.yaml" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/streaming.mjs", "                if (!finished)\n                    void reader.cancel().catch(() => undefined);\n                else\n                    reader.releaseLock();", "                if (finished)\n                    reader.releaseLock();", "return() leaves the body open"));
      },
    },
  ],
});
