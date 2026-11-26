import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { detectionRates } from "../src/detect.js";

// The wire-equality tests of the legacy compare moved onto the engine: query order is
// judge-request "the pairs the styles give for the input, in any order, pass"; a comma-joined
// array sent for an exploded one is contract-params "names an exploded array sent comma-joined,
// and a joined array sent exploded". The engine does not judge whether a client keeps the
// response headers it received (wd-065); see test/MIGRATION-pr5.md.
describe("detection headline", () => {
  it("counts wd-054 and wd-065 as full after wire equality", () => {
    const incidents = JSON.parse(readFileSync(resolve("experiments/research/incidents.json"), "utf8")) as Array<{
      id: string;
      detect_today: string;
    }>;
    expect(incidents.find((row) => row.id === "wd-054")?.detect_today).toBe("yes");
    expect(incidents.find((row) => row.id === "wd-065")?.detect_today).toBe("yes");
    expect(detectionRates(incidents, 70)).toMatchObject({ n: 70, full: 30, partial: 21, miss: 19, fullPct: 43, partialPct: 30 });
  });
});
