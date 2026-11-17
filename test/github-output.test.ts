import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { diffIr } from "../src/impact.js";
import { annotationCommand, annotationCommands, appendJobSummary, fitSummary, SUMMARY_LIMIT_BYTES, toSarif, type Annotation } from "../src/github/output.js";
import { changeAnnotations, decideVerdict } from "../src/github/pr-check.js";
import { specLocator } from "../src/github/spec-lines.js";
import { harbor } from "./helpers/github-fixture.js";

const base: Annotation = { level: "error", file: "openapi.yaml", line: 19, title: "C01 breaking: now nullable", message: "email can be null", rule: "lockstep/nullable", key: "nullable:schema.Customer.email" };

describe("workflow annotations", () => {
  it("escapes newlines, commas and colons so a message cannot start a second command", () => {
    const line = annotationCommand({ ...base, file: "specs/a,b.yaml", title: "C01: a, b", message: "line one\n::error::injected\r\n100% sure" });
    expect(line).toBe("::error file=specs/a%2Cb.yaml,line=19,title=C01%3A a%2C b::line one%0A::error::injected%0D%0A100%25 sure");
    expect(line.split("\n")).toHaveLength(1);
  });

  it("stops at ten per level, the number GitHub shows, and says how many were cut", () => {
    const many = Array.from({ length: 14 }, (_, index) => ({ ...base, line: index + 1 }));
    const lines = annotationCommands([...many, { ...base, level: "warning" as const }]);
    expect(lines.filter((line) => line.startsWith("::error "))).toHaveLength(10);
    expect(lines.filter((line) => line.startsWith("::warning "))).toHaveLength(1);
    expect(lines.find((line) => line.startsWith("::notice "))).toContain("4 more error annotations were not shown");
  });
});

describe("job summary", () => {
  it("appends to the summary file and reports when there is none", () => {
    const path = join(mkdtempSync(join(tmpdir(), "lockstep-summary-")), "summary.md");
    expect(appendJobSummary(undefined, "x")).toBe(false);
    expect(appendJobSummary(path, "## one")).toBe(true);
    appendJobSummary(path, "## two");
    expect(readFileSync(path, "utf8")).toBe("## one\n\n## two\n\n");
  });

  it("cuts a summary over 1 MiB, which GitHub would otherwise drop whole", () => {
    const cut = fitSummary("é".repeat(700_000));
    expect(Buffer.byteLength(cut, "utf8")).toBeLessThanOrEqual(SUMMARY_LIMIT_BYTES);
    expect(cut).toContain("Cut to fit");
  });
});

describe("SARIF", () => {
  it("emits one result per finding with a line, a rule and a fingerprint that survives a line move", () => {
    const sarif = toSarif([base, { ...base, level: "notice", line: 22, rule: "lockstep/field-added", key: "field-added:schema.Customer.note", title: "C02 safe: field added" }]);
    const run = sarif.runs[0];
    expect(sarif.version).toBe("2.1.0");
    expect(run?.tool.driver.rules.map((rule) => rule.id)).toEqual(["lockstep/field-added", "lockstep/nullable"]);
    expect(run?.results.map((result) => [result.ruleId, result.level, result.locations[0]?.physicalLocation.region.startLine])).toEqual([
      ["lockstep/nullable", "error", 19],
      ["lockstep/field-added", "note", 22],
    ]);
    const moved = toSarif([{ ...base, line: 40 }]);
    expect(moved.runs[0]?.results[0]?.partialFingerprints).toEqual(run?.results[0]?.partialFingerprints);
  });
});

describe("spec line lookup", () => {
  const v1 = harbor(1);
  const v2 = harbor(2);
  const report = diffIr(v1.ir, v2.ir);
  const locator = specLocator(v2.text);
  const lines = v2.text.split("\n");

  it("puts each Harbor change on the spec line that caused it", () => {
    const at = (id: string): string => lines[(locator.lineOf(report.changes.find((change) => change.id === id)!) ?? 0) - 1]?.trim() ?? "";
    expect(at("C01")).toMatch(/^email: \{.*nullable: true/);
    expect(at("C06")).toBe("required: [order_id, carrier, country]");
    expect(at("C03")).toMatch(/^status:/);
    expect(at("C02")).toBe("note: { type: string }");
    // C20 is the new GET on /v1/shipments.
    const c20 = locator.lineOf(report.changes.find((change) => change.id === "C20")!) ?? 0;
    expect(lines[c20 - 1]?.trim()).toBe("get:");
    expect(lines[c20]?.trim()).toBe("operationId: listShipments");
  });

  it("falls back to the nearest parent that exists, never to an invented line", () => {
    const gone = { ...report.changes[0]!, path: "schema.Customer.no_such_field" };
    const line = locator.lineOf(gone) ?? 0;
    expect(lines[line - 1]?.trim()).toBe("properties:");
    expect(locator.lineOf({ ...report.changes[0]!, path: "schema.NoSuchSchema.x" })).toBe(locator.locate(["components", "schemas"])?.line);
  });

  it("reads JSON specs too", () => {
    const json = JSON.stringify({ openapi: "3.0.0", paths: { "/a": { get: { operationId: "getA" } } }, components: { schemas: { A: { properties: { x: { type: "string" } } } } } }, null, 2);
    const jsonLocator = specLocator(json);
    const line = jsonLocator.locate(["components", "schemas", "A", "properties", "x"])?.line ?? 0;
    expect(json.split("\n")[line - 1]?.trim()).toBe('"x": {');
  });

  it("marks breaking changes as errors only while the verdict is failing", () => {
    const failing = changeAnnotations(report, "openapi.yaml", locator, decideVerdict({ report, policy: "breaking", acknowledged: false }));
    expect(failing.filter((row) => row.level === "error")).toHaveLength(3);
    const accepted = changeAnnotations(report, "openapi.yaml", locator, decideVerdict({ report, policy: "breaking", acknowledged: true }));
    expect(accepted.filter((row) => row.level === "error")).toHaveLength(0);
    expect(accepted.filter((row) => row.level === "warning")).toHaveLength(3);
  });
});
