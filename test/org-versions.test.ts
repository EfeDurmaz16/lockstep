// The one version order the fact rules use (src/org/versions.ts). compareReleaseVersions compared prerelease text as
// a string, so 1.0.0-dev.13 sorted below 1.0.0-dev.3 (review of 2026-11-25).
import { describe, expect, it } from "vitest";
import { compareReleaseVersions, compareVersionsByParts, isPrereleaseVersion, rangeAdmits } from "../src/org/versions.js";
import { isPrereleaseVersion as fromRegistry } from "../src/org/registry.js";

describe("org versions", () => {
  it("orders prerelease identifiers as numbers where they are numbers", () => {
    expect(compareReleaseVersions("1.0.0-dev.13", "1.0.0-dev.3")).toBe(1);
    expect(compareReleaseVersions("2.0.0-beta.10", "2.0.0-beta.9")).toBe(1);
    expect(compareReleaseVersions("2.0.0-beta.9", "2.0.0-rc.1")).toBe(-1);
    expect(compareReleaseVersions("2.0.0", "2.0.0-rc.1")).toBe(1);
    expect(compareReleaseVersions("2.0.0b4", "2.0.0")).toBe(-1);
    expect(compareReleaseVersions("v1.2.3", "1.2.3")).toBe(0);
    for (const [a, b] of [["1.0.0-dev.13", "1.0.0-dev.3"], ["2.0.0-beta.10", "2.0.0-beta.9"], ["1.2.0", "1.10.0"]] as const) {
      expect(compareReleaseVersions(a, b)).toBe(compareVersionsByParts(a, b));
    }
  });

  it("keeps one prerelease rule, re-exported where the registry client used to own it", () => {
    expect(fromRegistry).toBe(isPrereleaseVersion);
    expect(["1.0.0-beta.1", "2.0.0b4", "1.0.0.dev3", "dev-master"].every(isPrereleaseVersion)).toBe(true);
    expect(isPrereleaseVersion("1.2.3")).toBe(false);
  });

  it("says whether a dependency range admits a version, and undefined for a form it does not read", () => {
    expect(rangeAdmits("^1.32.0", "1.41.1")).toBe(true);
    expect(rangeAdmits("^1.32.0", "2.0.0")).toBe(false);
    expect(rangeAdmits("^0.3.1", "0.3.9")).toBe(true);
    expect(rangeAdmits("^0.3.1", "0.4.0")).toBe(false);
    expect(rangeAdmits("~1.8.0", "1.9.0")).toBe(false);
    expect(rangeAdmits("~> 1.2", "1.9.0")).toBe(true);
    expect(rangeAdmits("~> 1.2.0", "1.3.0")).toBe(false);
    expect(rangeAdmits(">=1.2.0 <2", "1.9.0")).toBe(true);
    expect(rangeAdmits(">=1.2,<2", "2.0.0")).toBe(false);
    expect(rangeAdmits("1.4.0", "1.9.0")).toBe(false);
    expect(rangeAdmits("^1.0.0", "1.2.0-beta.1")).toBe(false);
    expect(rangeAdmits("^1.0.0 || ^2.0.0", "2.1.0")).toBe(true);
    expect(rangeAdmits("workspace:*", "1.0.0")).toBeUndefined();
  });
});
