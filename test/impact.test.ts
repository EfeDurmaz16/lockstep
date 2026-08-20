import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { loadScenarios } from "../src/audit.js";
import { diffIr, observeDiff } from "../src/impact.js";
import { generateSurfaces } from "../src/generate.js";

describe("change impact", () => {
  it("maps Harbor v1 → v2 onto published-client surfaces", () => {
    const before = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const after = parseOpenApi("harbor-v2", readFileSync(resolve("examples/harbor/openapi-v2.yaml"), "utf8"));
    const scenarios = loadScenarios(resolve("examples/harbor/scenarios/harbor.yaml")).scenarios;
    const report = diffIr(before, after, scenarios);

    expect(report.mode).toBe("predicted");
    expect(report.observedFailures).toBe(0);
    expect(report.breaking).toBeGreaterThanOrEqual(3);
    expect(report.changes.some((item) => item.category === "nullable" && item.kind === "breaking")).toBe(true);
    expect(report.changes.some((item) => item.category === "enum-removed" && item.before === "cancelled")).toBe(true);
    expect(report.changes.some((item) => item.category === "required-added" && item.after === "country")).toBe(true);
    expect(report.changes.some((item) => item.category === "added-operation" && item.after === "listShipments")).toBe(true);
    expect(report.changes.some((item) => item.category === "field-added" && item.after === "note")).toBe(true);

    const nullable = report.changes.find((item) => item.category === "nullable");
    expect(nullable?.surfaces.some((hit) => hit.surface === "sdk.ts")).toBe(true);
    expect(nullable?.surfaces.some((hit) => hit.surface === "sdk.py")).toBe(true);
    expect(nullable?.surfaces.some((hit) => hit.surface === "cli")).toBe(true);
    expect(nullable?.surfaces.some((hit) => hit.surface === "scenarios")).toBe(true);
  });

  it("types Harbor list query params instead of a bag of strings", () => {
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const ts = generateSurfaces(ir).files["sdk.ts"] ?? "";
    expect(ts).toContain("cursor?:");
    expect(ts).toContain("limit?:");
    expect(ts).not.toMatch(/listOrders\([^)]*Record<string, string/);
    expect(ts).toContain("async *listAllOrders");
    expect(ts).toContain('"listAll"');
  });

  it("observes Harbor required country and cancelled enum against the v2 reference API", async () => {
    const before = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const after = parseOpenApi("harbor-v2", readFileSync(resolve("examples/harbor/openapi-v2.yaml"), "utf8"));
    const scenarios = loadScenarios(resolve("examples/harbor/scenarios/harbor.yaml")).scenarios;
    const report = await observeDiff(before, after, scenarios);
    expect(report.mode).toBe("observed");
    expect(report.breaking).toBeGreaterThanOrEqual(3);
    expect(report.observedFailures).toBeGreaterThanOrEqual(2);
    const country = report.changes.find((item) => item.category === "required-added" && item.after === "country");
    const cancelled = report.changes.find((item) => item.category === "enum-removed" && item.before === "cancelled");
    const nullable = report.changes.find((item) => item.category === "nullable");
    expect(country?.observed).toBe(true);
    expect(cancelled?.observed).toBe(true);
    expect(nullable?.observed).toBe(false);
  });
});
