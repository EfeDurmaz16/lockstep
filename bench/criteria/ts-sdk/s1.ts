// ts-sdk/S1 (buyer-first): streaming works, is typed, and the non-stream form still works. The stream
// role's binding is called in stream mode against a recorded text/event-stream of three events; each
// chunk must be the event the server sent, as an object. When the operation also answers JSON, the
// same method without the stream flag must return the JSON model. tsc checks the chunk type is not
// unknown and that a field of the JSON form compiles.
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { ref } from "./refs.js";
import { clientImport, tscCheck, tsPackage } from "./support.js";

const EVENTS = 3;
const access = (path: readonly string[]): string => path.map((part) => `[${JSON.stringify(part)}]`).join("");

export const s1 = defineCriterion({
  id: "ts-sdk/S1",
  area: "ts-sdk",
  // v2: the consumer imports the client as its declarations export it (clientImport).
  // v3: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/core/streaming.ts", 85, "Stream<Item> implements AsyncIterable"), ref.openai("README.md", 233, "Streaming responses")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    if (!ctx.role("stream")) return { na: "the API has no streaming operation" };
    return true;
  },
  async run(ctx) {
    const stream = ctx.role("stream")!;
    const binding = ctx.subject.manifest?.operations.find((row) => row.key === stream.opKey)?.ts;
    if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for ${stream.opKey}`);
    const sample = stream.event?.() ?? {};
    const events = Array.from({ length: EVENTS }, (_, index) => {
      const event = structuredClone(sample) as Record<string, unknown>;
      if (event && typeof event === "object" && "id" in event) event.id = `event-${index}`;
      return event;
    });
    const sse = { status: 200, headers: { "content-type": "text/event-stream" }, body: { sse: events.map((event) => ({ data: JSON.stringify(event) })) } };
    const streamBody = stream.args.body && typeof stream.args.body === "object" ? { ...(stream.args.body as Record<string, unknown>), ...(stream.streamJson ? { stream: true } : {}) } : stream.args.body;
    const worker = await ctx.worker("ts");
    const evidence: EvidenceRef[] = [];

    const streamed = await worker.call(stream.opKey, { ...stream.args, body: streamBody }, "stream", { script: { steps: [{ match: stream.match, respond: [sse] }] }, limit: 10 });
    const chunks = streamed.outcome.kind === "value" ? (streamed.outcome.chunks ?? []) : [];
    const same = chunks.length === EVENTS && chunks.every((chunk, index) => JSON.stringify(chunk) === JSON.stringify(events[index]));
    evidence.push({ kind: "wire", summary: `stream: ${streamed.outcome.kind === "error" ? `${streamed.outcome.error.className}: ${streamed.outcome.error.message.slice(0, 100)}` : `${chunks.length} chunks, first ${JSON.stringify(chunks[0])?.slice(0, 80)}`}` });
    if (!same) return ctx.fail(`the stream does not yield the ${EVENTS} events the server sent as objects`, evidence);

    let jsonOk = true;
    if (stream.streamJson) {
      const plainBody = streamBody && typeof streamBody === "object" ? { ...(streamBody as Record<string, unknown>), stream: false } : streamBody;
      const ok = stream.ok();
      const plain = await worker.call(stream.opKey, { ...stream.args, body: plainBody }, "call", { script: { steps: [{ match: stream.match, respond: [ok] }] } });
      const expected = ok.body && "json" in ok.body ? ok.body.json : undefined;
      jsonOk = plain.outcome.kind === "value" && JSON.stringify(plain.outcome.value) === JSON.stringify(expected);
      evidence.push({ kind: "wire", summary: `without the stream flag: ${plain.outcome.kind === "error" ? `${plain.outcome.error.className}: ${plain.outcome.error.message.slice(0, 100)}` : JSON.stringify(plain.outcome.value)?.slice(0, 100)}` });
      if (!jsonOk) return ctx.fail("the same operation without the stream flag does not return the JSON model", evidence);
    }

    const pkg = tsPackage(ctx.subject);
    if (!pkg) return ctx.partial("the stream works; no TypeScript entry to type-check", evidence);
    const okBody = stream.ok().body;
    const field = okBody && "json" in okBody && okBody.json && typeof okBody.json === "object" ? Object.keys(okBody.json as object)[0] : undefined;
    const imported = await clientImport(ctx.scratch, ctx.subject);
    if (!imported) return ctx.unknown(`the client class ${pkg.clientExport} cannot be imported from the declarations`, evidence);
    const lines = [
      imported.line,
      "type C = InstanceType<typeof Client>;",
      `type R = Awaited<ReturnType<C${access(binding.path)}>>;`,
      "type Item<T> = T extends AsyncIterable<infer E> ? E : T extends readonly (infer E)[] ? E : T;",
      "type IsLoose<T> = 0 extends 1 & T ? true : unknown extends T ? true : false;",
      "declare function typed<T>(check: IsLoose<T> extends true ? never : true): void;",
      `typed<Item<R>>(true);`,
    ];
    if (stream.streamJson && field) lines.push(`declare const r: R;`, `void (r as Exclude<R, AsyncIterable<unknown> | readonly unknown[]>)[${JSON.stringify(field)}];`);
    const result = await tscCheck(ctx.scratch, `${lines.join("\n")}\n`);
    if (!result.ran) return ctx.unknown(result.output, evidence);
    evidence.push({ kind: "typecheck", summary: result.errors.length ? `tsc: ${result.errors.map((error) => error.message).slice(0, 2).join(" | ")}` : "tsc: chunk type and JSON form are typed", data: result.errors.slice(0, 5) });
    if (result.errors.length) return ctx.partial("the stream and the JSON form work at runtime, but their types are loose", evidence);
    return ctx.pass(`the stream yields ${EVENTS} typed events${stream.streamJson ? " and the JSON form returns the model" : ""}`, evidence);
  },
  redFixtures: [
    {
      id: "events-as-text",
      describe: "the SSE reader hands each event's data over as raw text",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "file:bench/criteria/ts-sdk/red/stream.yaml" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/streaming.mjs", "        return parseJson(data);\n", "        return data;\n", "do not parse event data"));
      },
    },
  ],
});
