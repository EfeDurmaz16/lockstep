import { describe, expect, it } from "vitest";
import type { JsonPointer } from "../src/source/pointers.js";
import { streamFor } from "../src/graph/semantics/streams.js";
import type { MediaBody, MediaKind, TypeId, TypeRef } from "../src/graph/types.js";

const event: TypeRef = { id: "c:ChatCompletionChunk" as TypeId, nullable: false, origin: "#/e" };
const media = (mediaType: string, kind: MediaKind, type?: TypeRef): MediaBody => ({
  mediaType,
  kind,
  ...(type ? { type } : {}),
  pointer: `#/content/${mediaType.replace("/", "~1")}` as JsonPointer,
});

describe("streamFor", () => {
  it("reads an SSE stream with its event type and a JSON body beside it", () => {
    expect(streamFor([media("application/json", "json", event), media("text/event-stream", "sse", event)]))
      .toEqual({ framing: "sse", event, alsoJson: true });
  });

  it("reads JSON lines, and a stream with no schema has no event type", () => {
    expect(streamFor([media("application/x-ndjson", "jsonl")])).toEqual({ framing: "jsonl", alsoJson: false });
  });

  it("prefers SSE when both framings are declared", () => {
    expect(streamFor([media("application/x-ndjson", "jsonl", event), media("text/event-stream", "sse")])).toEqual({ framing: "sse", alsoJson: false });
  });

  it("states nothing for content that is not a stream", () => {
    expect(streamFor([media("application/json", "json", event), media("application/octet-stream", "bytes")])).toBeUndefined();
    expect(streamFor([])).toBeUndefined();
  });
});
