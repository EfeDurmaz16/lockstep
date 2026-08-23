import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { GITHUB_MLIE_CEILING } from "../src/cached-fetch.js";
import { GITHUB_MLIE_SLICE, runGithubMlie } from "../src/outside-mlie.js";

describe("O1 GitHub MLIE", () => {
  it("declares sixteen GET rows at or under the ceiling", () => {
    expect(GITHUB_MLIE_SLICE).toHaveLength(16);
    expect(GITHUB_MLIE_SLICE.length).toBeLessThanOrEqual(GITHUB_MLIE_CEILING);
  });

  it.skipIf(!process.env.OUTSIDE_MLIE)("runs the declared sixteen GET slice against the cached fetcher", async () => {
    const spec = resolve("experiments/corpus/snapshots/github.json");
    if (!existsSync(spec)) return;
    const report = await runGithubMlie();
    expect(GITHUB_MLIE_SLICE).toHaveLength(16);
    expect(report.rows).toHaveLength(16);
    expect(report.networkRequests).toBeLessThanOrEqual(GITHUB_MLIE_CEILING);
  }, 120_000);
});
