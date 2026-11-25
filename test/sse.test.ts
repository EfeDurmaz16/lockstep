import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compareEvents, parseSseEvents, REFERENCE_STREAM_EVENTS } from "../src/sse.js";
import { detectionRates } from "../src/detect.js";

describe("sse stream", () => {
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
