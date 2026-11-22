// docs streaming and files rows. S1 drives the stream role in every SDK against a recorded
// text/event-stream: the events come back as typed objects, stopping early closes the socket, and a
// stream cut after an event with an id is resumed with Last-Event-ID. S2 finds the operations the spec
// says take or return a file (a multipart or octet-stream body, a binary response) and drives them
// from TypeScript with native file values; when bench cannot bind such an operation it says unknown.
import { defineCriterion, type ApplyContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { RoleBinding } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import type { Respond, Script } from "../../../src/wirekit/index.js";
import { jsonBody, LABEL, sdkTargets, tryWorker } from "./probe.js";
import { ref } from "./refs.js";

const EVENTS = 3;

/** Events in the API's own event shape (the stream role's event, else its JSON answer). */
function events(role: RoleBinding): Array<Record<string, unknown>> {
  const sample = (role.event?.() ?? jsonBody(role.ok()) ?? {}) as Record<string, unknown>;
  return Array.from({ length: EVENTS }, (_, index) => {
    const event = structuredClone(sample);
    if (event && typeof event === "object" && "id" in event) event.id = `event-${index}`;
    return event;
  });
}

function sse(list: Array<Record<string, unknown>>, options: { ids?: boolean; delayMs?: number } = {}): Respond {
  return { status: 200, headers: { "content-type": "text/event-stream" }, body: { sse: list.map((event, index) => ({ data: JSON.stringify(event), ...(options.ids ? { id: `evt-${index}` } : {}), ...(options.delayMs && index > 0 ? { delayMs: options.delayMs } : {}) })) } };
}

export const s1 = defineCriterion({
  id: "docs/S1",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 233, "Streaming responses: for await over typed events, abort"), ref.openaiPy("README.md", 894, "with_streaming_response")],
  applies(ctx: ApplyContext) {
    if (!sdkTargets(ctx).length) return { na: "the subject ships no SDK" };
    return ctx.role("stream") ? true : { na: "the API has no streaming operation" };
  },
  async run(ctx) {
    const role = ctx.role("stream")!;
    const list = events(role);
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `events from ${role.event ? "the stream role's event shape" : "the operation's JSON answer (the stream role names no event shape)"}` }];
    const hard: string[] = [];
    const soft: string[] = [];
    let ran = 0;
    for (const target of sdkTargets(ctx)) {
      const worker = await tryWorker(ctx, target);
      if ("error" in worker) continue;
      ran += 1;
      const streamed = await worker.call(role.opKey, role.args, "stream", { script: { steps: [{ match: role.match, respond: [sse(list)] }] }, limit: 10 });
      const chunks = streamed.outcome.kind === "value" ? (streamed.outcome.chunks ?? []) : [];
      const typed = chunks.length === EVENTS && chunks.every((chunk, index) => chunk && typeof chunk === "object" && JSON.stringify(chunk).includes(JSON.stringify(Object.values(list[index]!)[0] ?? "")));
      // Stop after one event of a slow stream: the SDK must close the socket, not read on.
      const stopped = await worker.call(role.opKey, role.args, "stream", { script: { steps: [{ match: role.match, respond: [sse(list, { delayMs: 1_500 })] }] }, limit: 1 });
      const closed = stopped.wire.some((exchange) => exchange.clientAborted) || stopped.ms < 2_500;
      // Cut the stream after the second event; a resuming SDK reconnects with Last-Event-ID.
      const first = sse(list, { ids: true });
      const cut: Script = { steps: [{ match: role.match, fault: { kind: "truncate", afterBytes: sseBytes(list, 2) }, faultOn: [0], respond: [first, sse(list.slice(2), { ids: true })] }] };
      const resumed = await worker.call(role.opKey, role.args, "stream", { script: cut, limit: 10 });
      const lastId = resumed.wire.slice(1).map((exchange) => exchange.request.headers.find(([name]) => name === "last-event-id")?.[1]).find(Boolean);
      evidence.push({ kind: "wire", summary: `${LABEL[target]}: ${chunks.length} of ${EVENTS} events, ${typed ? "typed objects" : `as ${chunks.map((chunk) => typeof chunk).join(", ") || (streamed.outcome.kind === "error" ? streamed.outcome.error.className : "nothing")}`}; stop after one -> ${closed ? "socket closed" : "kept reading"} (${stopped.ms} ms); cut after event 2 -> ${resumed.wire.length} requests${lastId ? `, Last-Event-ID ${lastId}` : ", no resume"}` });
      if (!typed) hard.push(`${LABEL[target]}: the stream does not yield the events as objects`);
      if (!closed) soft.push(`${LABEL[target]}: stopping early does not close the stream`);
      if (!lastId) soft.push(`${LABEL[target]}: a cut stream is not resumed with Last-Event-ID`);
    }
    if (!ran) return ctx.unknown("no SDK host could start", evidence);
    if (hard.length) return ctx.fail([...hard, ...soft].join("; "), evidence);
    if (soft.length) return ctx.partial(soft.join("; "), evidence);
    return ctx.pass("every SDK yields typed events, closes the socket when the caller stops, and resumes a cut stream with Last-Event-ID", evidence);
  },
  redFixtures: [
    {
      id: "raw-event-strings",
      describe: "the TS stream yields the raw data strings instead of parsed events",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "file:bench/criteria/docs/red/stream.yaml" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/sse.mjs", "return JSON.parse(raw);", "return raw;", "do not parse event data"));
      },
    },
  ],
});

/** Bytes of the first n events of an SSE body as the recording server writes them (data and id lines). */
function sseBytes(list: Array<Record<string, unknown>>, n: number): number {
  return list.slice(0, n).reduce((total, event, index) => total + Buffer.byteLength(`id: evt-${index}\ndata: ${JSON.stringify(event)}\n\n`), 0);
}

export const streamingCriteria = [s1];
