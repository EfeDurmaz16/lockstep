// The replay table (design 7.7) and the commit builder's inputs. The replay itself builds four old
// commits and takes about a minute; it runs as `pnpm bench replay`, not here.
import { describe, expect, it } from "vitest";
import { benchEnv } from "../core/paths.js";
import { journeyById } from "../journeys/defs.js";
import { FACTS } from "../facts/index.js";
import { resolveCommit } from "../train/build.js";
import { REPLAY_CASES } from "../train/replay.js";

describe("replay cases", () => {
  it("are the three campaign-1 contradictions, red and green where design 7.7 says", () => {
    const table = Object.fromEntries(REPLAY_CASES.map((item) => [item.id, { red: item.redAt, green: item.greenAt, check: item.check }]));
    expect(table).toEqual({
      "env-names": { red: ["9338690"], green: [], check: { fact: "credential.env", specId: "trap:title-api" } },
      "verify-after-bump": { red: ["9338690", "db41d66"], green: [], check: { journey: "J03" } },
      "pagerduty-compile": { red: ["3420336"], green: ["739b34f"], check: { fact: "kit.compiles", specId: "pagerduty" } },
    });
  });

  it("name checks that exist and commits this repo holds", () => {
    const env = benchEnv();
    for (const item of REPLAY_CASES) {
      if (item.check.journey) expect(journeyById(item.check.journey)).toBeDefined();
      if (item.check.fact) expect(FACTS.some((fact) => fact.id === item.check.fact)).toBe(true);
      for (const ref of [...item.redAt, ...item.greenAt, ...(item.record ?? [])]) expect(resolveCommit(ref, env.repoRoot)).toMatch(/^[0-9a-f]{40}$/);
    }
  });
});
