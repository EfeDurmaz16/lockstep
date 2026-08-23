import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("cleanup C1 inventory", () => {
  it("freezes every sourced defect before cleanup starts", () => {
    const inventory = readFileSync(resolve("experiments/cleanup/INVENTORY.md"), "utf8");
    const rows = inventory
      .split("\n")
      .filter((line) => /^\| (GEN|HAR|DOC|EXT)-\d{2} \|/.test(line));
    const own = rows.filter((line) => !line.startsWith("| EXT-"));
    const external = rows.filter((line) => line.startsWith("| EXT-"));

    expect(rows).toHaveLength(27);
    expect(own).toHaveLength(24);
    expect(external).toHaveLength(3);
    expect(new Set(rows.map((line) => line.split("|")[1]?.trim())).size).toBe(27);
    expect(inventory).toContain("KNOWN baseline: **22**");
    expect(inventory).toContain("Discovered after C1: **2**");
    expect(inventory).toContain("Not ours: **3**");
    for (const row of rows) {
      expect(row).toMatch(
        /^\| (GEN|HAR|DOC|EXT)-\d{2} \| (generator|harness|docs|not-ours) \| .+ \| `[^`]+` \| .+ \| .+ \|$/,
      );
    }
  });
});
