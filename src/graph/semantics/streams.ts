import type { MediaBody, StreamSpec } from "../types.js";

/**
 * The stream an operation answers with, read from the content of its success
 * response. `text/event-stream` is SSE and `application/x-ndjson` is JSON
 * lines; the lowerer classifies each media type once (`MediaBody.kind`) and
 * this reads that verdict, never the media type string again. SSE wins when
 * both are declared.
 *
 * - `event`: the type of one event, as the lowerer typed that media entry
 *   (OpenAPI 3.2 `itemSchema`, or the `schema` 3.0 and 3.1 specs write there).
 *   Absent when the stream declares no schema, so a typed client says
 *   `unknown` instead of guessing.
 * - `alsoJson`: a JSON body sits beside the stream (OpenAI chat completions):
 *   the operation answers JSON unless the caller asks for the stream.
 * - `terminator`: no OpenAPI keyword declares one, so it is never set here.
 *   A sentinel such as `[DONE]` is not guessed from prose or examples.
 */
export function streamFor(content: readonly MediaBody[]): StreamSpec | undefined {
  const stream = content.find((media) => media.kind === "sse") ?? content.find((media) => media.kind === "jsonl");
  if (!stream) return undefined;
  return {
    framing: stream.kind === "sse" ? "sse" : "jsonl",
    ...(stream.type ? { event: stream.type } : {}),
    alsoJson: content.some((media) => media.kind === "json"),
  };
}
