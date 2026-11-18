// go-sdk streaming rows. S1: an operation that answers text/event-stream returns a stream type
// (Next, Current, Err, Close) through the wirekit Go host's stream mode: three events arrive typed, a
// ping event is not yielded as an item, and an in-stream error event becomes the typed API error.
import { WirekitError, type Respond } from "../../../src/wirekit/index.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { ref } from "./refs.js";
import { goBindingFor, goMissing, goModule } from "./support.js";

function sse(events: Array<{ event?: string; data: string }>): Respond {
  return { status: 200, headers: { "content-type": "text/event-stream" }, body: { sse: events } };
}

async function stream(ctx: RunContext, respond: Respond) {
  const role = ctx.role("stream")!;
  const worker = await ctx.worker("go");
  try {
    return await worker.call(role.opKey, role.args, "stream", { script: { steps: [{ match: role.match, respond: [respond] }] }, limit: 50, options: { maxRetries: 0 } });
  } catch (error) {
    if (error instanceof WirekitError && error.code === "unsupported-mode") return { unsupported: error.message };
    throw error;
  }
}

export const s1 = defineCriterion({
  id: "go-sdk/S1",
  area: "go-sdk",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.anthropic("packages/ssestream/ssestream.go", 236, 'case "error": builds an API error; Next, Current, Err, Close')],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    return ctx.role("stream") ? true : { na: "the API has no text/event-stream operation" };
  },
  async run(ctx) {
    const missing = goMissing();
    if (missing) return ctx.unknown(missing);
    const role = ctx.role("stream")!;
    if (!goBindingFor(ctx.subject, role.opKey)) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const event = JSON.stringify(role.event?.() ?? {});
    const evidence: EvidenceRef[] = [];
    const clean = await stream(ctx, sse([{ data: event }, { event: "ping", data: "{}" }, { data: event }, { data: event }]));
    if ("unsupported" in clean) return ctx.fail(`the streaming operation returns no stream type: ${clean.unsupported}`);
    const chunks = clean.outcome.kind === "value" ? (clean.outcome.chunks ?? []) : [];
    evidence.push({ kind: "wire", summary: `3 events and a ping: ${clean.outcome.kind === "error" ? `${clean.outcome.error.className}: ${clean.outcome.error.message.slice(0, 100)}` : `${chunks.length} items`}` });
    if (clean.outcome.kind === "error" || chunks.length < 3) return ctx.fail(`a stream of 3 events gave ${chunks.length} items${clean.outcome.kind === "error" ? ` and ${clean.outcome.error.className}` : ""}`, evidence);
    const errored = await stream(ctx, sse([{ data: event }, { event: "error", data: JSON.stringify((role.error(500).body as { json?: unknown })?.json ?? { error: "bench" }) }]));
    if ("unsupported" in errored) return ctx.unknown(errored.unsupported);
    const typed = errored.outcome.kind === "error" && errored.outcome.error.isSdkError && errored.outcome.error.status !== undefined;
    evidence.push({ kind: "wire", summary: `an event then an error event: ${errored.outcome.kind === "error" ? `${errored.outcome.error.className} status ${errored.outcome.error.status ?? "-"}` : "no error"}` });
    if (!typed) return ctx.fail(`an in-stream error event does not become the typed API error (${errored.outcome.kind === "error" ? errored.outcome.error.className : "the stream ended cleanly"})`, evidence);
    if (chunks.length > 3) return ctx.partial(`events arrive typed and an error event is an API error, but the ping is yielded as an item (${chunks.length} items for 3 events)`, evidence);
    return ctx.pass("3 typed events, the ping skipped, and an in-stream error event surfaces as the typed API error", evidence);
  },
  redFixtures: [
    {
      id: "error-event-as-data",
      describe: "an in-stream error event is decoded like any other event",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "file:bench/criteria/ts-sdk/red/stream.yaml" });
        return fx.mutate(base, replaceInFile("go/stream.go", 'if event == "error" {', 'if event == "bench-never" {', "treat error events as data"));
      },
    },
  ],
});

export const criteria = [s1];
