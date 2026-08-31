import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { discoverSdkQualityInputs, parseSdkQualityRegistry, runSdkQualityGate } from "../src/sdk-quality-gate.js";

describe("tracked SDK quality corpus", () => {
  it("equals the complete generated-kit discovery scope", () => {
    const root = resolve(".");
    const registry = parseSdkQualityRegistry(JSON.parse(readFileSync(resolve("test/fixtures/quality/kits.json"), "utf8")));
    expect(registry.scope).toBe("generated-kit-entrypoints");
    expect(registry.kits.map((entry) => entry.input).sort()).toEqual(discoverSdkQualityInputs(root));
    expect(registry.kits.map((entry) => entry.id)).toEqual([...registry.kits.map((entry) => entry.id)].sort());
  });

  it("replays every tracked golden with unchanged IDs and deterministic trees", () => {
    const report = runSdkQualityGate(resolve("."));
    const failures = report.kits.flatMap((kit) => kit.checks
      .filter((check) => check.status !== "passed")
      .map((check) => `${kit.id}:${check.id}:${check.evidence}`));
    expect(report.ok, failures.join("\n")).toBe(true);
    expect(report.corpus).toMatchObject({ registry: 7, golden: 7, addedIds: [], removedIds: [] });
    expect(report.corpus.unchangedIds).toHaveLength(7);
    expect(report.kits.reduce((count, kit) => count + kit.operationCount, 0)).toBe(36);
    expect(report.kits.reduce((count, kit) => count + kit.fileCount, 0)).toBe(286);
  }, 300_000);
});
