// The change engine's contract (src/change/model.ts): levels, the default release policy, the ChangeSet format.
import { describe, expect, it } from "vitest";
import { CHANGESET_FORMAT, DEFAULT_POLICY, LEVEL_ORDER, maxLevel, type Level, type ReleasePolicy } from "../src/change/model.js";

describe("levels and the default policy", () => {
  it("orders none < patch < minor < major and maxLevel picks the higher", () => {
    const levels: Level[] = ["none", "patch", "minor", "major"];
    expect(levels.map((level) => LEVEL_ORDER[level])).toEqual([0, 1, 2, 3]);
    for (const a of levels) for (const b of levels) {
      expect(maxLevel(a, b)).toBe(LEVEL_ORDER[a] >= LEVEL_ORDER[b] ? a : b);
      expect(maxLevel(a, b)).toBe(maxLevel(b, a));
    }
  });

  it("defaults to compile mode, no wire-only bump, behavioral minor, the pre-1.0 shift, failing on breaking", () => {
    const expected: ReleasePolicy = { mode: "compile", wireOnlyBreak: "none", behavioral: "minor", preOneShift: true, rules: {}, failOn: "breaking" };
    expect(DEFAULT_POLICY).toEqual(expected);
    expect(Object.isFrozen(DEFAULT_POLICY)).toBe(true);
    expect(Object.isFrozen(DEFAULT_POLICY.rules)).toBe(true);
    expect(CHANGESET_FORMAT).toBe("lockstep.changeset/1");
  });

});
