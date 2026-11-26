import { tsSdkSource } from "./helpers/kit-source.js";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compare, runHttp, runPython, runTs, type Observation, type Step } from "../src/harness.js";
import { compareEvents, parseSseEvents, REFERENCE_STREAM_EVENTS } from "../src/sse.js";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { writeGenerated } from "../src/write.js";
import { pythonEntryPath } from "../src/emit/python/layout.js";
import { startReferenceServer } from "../src/serve.js";
import { detectionRates } from "../src/detect.js";

const spec = readFileSync(resolve("test/fixtures/sse.yaml"), "utf8");

function lie(http: Observation[], error: string): Observation[] {
  const expected = http[0];
  if (!expected) throw new Error("missing http observation");
  return [
    {
      surface: "ts",
      step: expected.step,
      ok: false,
      error,
      request: expected.request,
      stream: true,
    },
  ];
}

function remap(http: Observation[], rewrite: (event: Record<string, unknown>) => Record<string, unknown>): Observation[] {
  const expected = http[0];
  if (!expected || !Array.isArray(expected.value)) throw new Error("missing events");
  const events = expected.value.map((item) =>
    typeof item === "object" && item !== null ? rewrite(item as Record<string, unknown>) : item,
  );
  return [{ ...expected, surface: "ts", value: events, stream: true }];
}

describe("sse stream", () => {
  it("stays quiet when generated TypeScript and Python match the HTTP event sequence", async () => {
    const ir = parseOpenApi("stream-slice", spec);
    const stream = ir.resources.flatMap((resource) => resource.operations).find((op) => op.id === "streamEvents");
    expect(stream?.stream).toBe(true);
    const dir = mkdtempSync(join(tmpdir(), "lockstep-sse-"));
    const files = generateSurfaces(ir).files;
    // The iterator lives on the resource; the client keeps the operation-id name as an alias of it.
    expect(tsSdkSource(files)).toMatch(/^  async \*iterate\(opts\?: RequestOptions\): AsyncIterable<[^\n]+> \{$/m);
    expect(tsSdkSource(files)).toMatch(/^  streamEventsIterator: \w+Resource\["iterate"\];$/m);
    // The package ships; the stream helpers are private on client.raw.
    const streaming = files["src/stream_slice/_streaming.py"] ?? "";
    expect(streaming).toContain("class _SseStream:");
    expect(streaming).toContain("def __enter__(self) -> _SseStream:");
    const events = files["src/stream_slice/resources/events.py"] ?? "";
    expect(events).toMatch(/class EventsResource:[\s\S]*?def stream\([\s\S]*?self\._client\.raw\._streamEvents_stream[\s\S]*?def iterate\([\s\S]*?self\._client\.raw\._streamEvents_iter/);
    expect(events).toMatch(/class AsyncEventsResource:[\s\S]*?def stream\([\s\S]*?self\._client\.raw\._streamEvents_stream[\s\S]*?def iterate\([\s\S]*?self\._client\.raw\._streamEvents_iter/);
    writeGenerated(dir, files);
    const server = await startReferenceServer(ir);
    try {
      const steps: Step[] = [{ name: "stream", operationId: "streamEvents", args: {} }];
      const http = await runHttp(ir, steps, server.url);
      const ts = await runTs(join(dir, "sdk.ts"), clientClassName(ir), ir, steps, server.url);
      const py = await runPython(pythonEntryPath(dir, files), clientClassName(ir), ir, steps, server.url);
      const report = compare(http, [...ts, ...py], ir.schemas);
      expect(http[0]?.stream).toBe(true);
      expect(http[0]?.value).toEqual(REFERENCE_STREAM_EVENTS);
      expect(report.ok).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("flags a required logprobs field the stream omitted (wd-011)", async () => {
    const ir = parseOpenApi("stream-slice", spec);
    const server = await startReferenceServer(ir);
    try {
      const http = await runHttp(ir, [{ name: "stream", operationId: "streamEvents", args: {} }], server.url);
      const events = http[0]?.value;
      expect(Array.isArray(events)).toBe(true);
      const delta = (events as Array<Record<string, unknown>>).find((item) => item.type === "response.output_text.delta");
      expect(delta).toBeDefined();
      expect(delta).not.toHaveProperty("logprobs");
      const report = compare(http, lie(http, "logprobs: missing required field"), ir.schemas);
      expect(report.ok).toBe(false);
      expect(report.mismatches[0]?.cause).toMatch(/failed while HTTP succeeded: logprobs/);
    } finally {
      await server.close();
    }
  });

  it("flags a required name field the stream omitted (wd-039)", async () => {
    const ir = parseOpenApi("stream-slice", spec);
    const server = await startReferenceServer(ir);
    try {
      const http = await runHttp(ir, [{ name: "stream", operationId: "streamEvents", args: {} }], server.url);
      const done = (http[0]?.value as Array<Record<string, unknown>>).find(
        (item) => item.type === "response.function_call_arguments.done",
      );
      expect(done).toBeDefined();
      expect(done).not.toHaveProperty("name");
      const report = compare(http, lie(http, "name: missing required field"), ir.schemas);
      expect(report.mismatches[0]?.cause).toMatch(/failed while HTTP succeeded: name/);
    } finally {
      await server.close();
    }
  });

  it("flags a client that remaps the live audio transcript event type (wd-067)", async () => {
    const ir = parseOpenApi("stream-slice", spec);
    const server = await startReferenceServer(ir);
    try {
      const http = await runHttp(ir, [{ name: "stream", operationId: "streamEvents", args: {} }], server.url);
      const client = remap(http, (event) =>
        event.type === "response.audio_transcript.delta" ? { ...event, type: "response.audio.delta" } : event,
      );
      const report = compare(http, client, ir.schemas);
      expect(report.mismatches[0]?.cause).toMatch(
        /sse: event 2 type expected response.audio_transcript.delta, observed response.audio.delta/,
      );
    } finally {
      await server.close();
    }
  });

  it("parses a bounded SSE body", () => {
    const events = parseSseEvents(encodeForTest(REFERENCE_STREAM_EVENTS));
    expect(events).toEqual(REFERENCE_STREAM_EVENTS);
    expect(compareEvents(events, events)).toBeUndefined();
  });
});

function encodeForTest(events: unknown[]): string {
  return `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`;
}

describe("detection headline", () => {
  it("counts wd-011, wd-039, and wd-067 as full after stream compare", () => {
    const incidents = JSON.parse(readFileSync(resolve("experiments/research/incidents.json"), "utf8")) as Array<{
      id: string;
      detect_today: string;
    }>;
    expect(incidents.find((row) => row.id === "wd-011")?.detect_today).toBe("yes");
    expect(incidents.find((row) => row.id === "wd-039")?.detect_today).toBe("yes");
    expect(incidents.find((row) => row.id === "wd-067")?.detect_today).toBe("yes");
    expect(incidents.find((row) => row.id === "wd-063")?.detect_today).toBe("no");
    expect(detectionRates(incidents, 70)).toMatchObject({
      n: 70,
      full: 30,
      partial: 21,
      miss: 19,
      fullPct: 43,
      partialPct: 30,
    });
  });
});
