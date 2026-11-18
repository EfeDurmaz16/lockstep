import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  API_CHANGELOG,
  FRESH_RULE,
  formatCompareFresh,
  median,
  namesChange,
  parseDatedEntries,
  pairLags,
  runCompareFresh,
  tokensOf,
  writeCompareFresh,
} from "../../lab/compare-fresh.js";
import { COMPARE_OPPONENTS } from "../../lab/compare-spec.js";

describe("compare freshness", () => {
  it("pairs only when the release names the change and needs two lags for a median", () => {
    expect(tokensOf("Added Customers search filter")).toContain("customers");
    expect(
      namesChange(
        { date: "2026-01-01", title: "Customers search filter" },
        { date: "2026-01-10", title: "22.6.0", notes: "adds customers search" },
      ),
    ).toBe(true);
    expect(
      namesChange(
        { date: "2026-01-01", title: "Customers search filter" },
        { date: "2026-01-10", title: "22.6.0", notes: "typo fix" },
      ),
    ).toBe(false);
    const lags = pairLags(
      [
        { date: "2026-01-01", title: "Customers search filter" },
        { date: "2026-02-01", title: "Quotes accept" },
      ],
      [
        { date: "2026-01-08", title: "22.6.0", notes: "customers search" },
        { date: "2026-02-04", title: "22.7.0", notes: "quotes accept" },
      ],
    );
    expect(lags).toEqual([7, 3]);
    expect(median(lags)).toBe(5);
    expect(median([4])).toBeUndefined();
    expect(parseDatedEntries("Posted 2026-03-15 New webhook event\n2026-03-16 another")).toHaveLength(2);
  });

  it("covers every frozen opponent and prints no number when live fetch is off", async () => {
    const report = await runCompareFresh({ fetchLive: false });
    expect(report.rule).toBe(FRESH_RULE);
    expect(report.rows).toHaveLength(COMPARE_OPPONENTS.length);
    expect(Object.keys(API_CHANGELOG)).toHaveLength(COMPARE_OPPONENTS.length);
    const lockstep = report.rows.find((row) => row.opponent === "lockstep");
    expect(lockstep?.generateMs).toBeGreaterThan(0);
    expect(lockstep?.medianDays).toBeUndefined();
    expect(formatCompareFresh(report)).toContain("no number");
    expect(formatCompareFresh(report)).toContain("Limits.");
    expect(formatCompareFresh(report)).toContain("stripe");
    expect(report.rows.every((row) => row.medianDays === undefined || row.paired >= 2)).toBe(true);
    const dir = join(tmpdir(), `lockstep-fresh-${Date.now()}`);
    expect(writeCompareFresh(process.cwd(), report, dir)).toBe(dir);
    expect(readFileSync(join(dir, "REPORT.md"), "utf8")).toContain("no number");
  });
});
