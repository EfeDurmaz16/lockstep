// Annotations (design PR 10 section 3.7, D8 file name): every reason, expiry, the operation glob, YAML and JSON, the
// effect on findings and where the files are read from.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeFinding } from "../src/findings/index.js";
import { annotationActive, applyAnnotations, loadAnnotations, operationMatches, parseAnnotations, type AnnotationFile } from "../src/org/judged/annotations.js";
import type { JudgedFinding } from "../src/org/judged/types.js";
import { localRepoView } from "../src/org/repo-view.js";
import { harborFleet } from "./fixtures/org-judged/core/harbor.js";

const YAML = `version: 1
annotations:
  - reason: not-an-sdk
    surface: harbor/examples
  - reason: superseded-by
    surface: harbor/old-node
    supersededBy: harbor/node
  - reason: generic-client
    surface: harbor/http
  - reason: intentional
    surface: local/node
    operation: POST /v1/shipments
    note: shipping is Python only
  - reason: internal-endpoint
    operation: GET /v1/metrics
  - reason: deprecated-endpoint
    operation: GET /v1/orders/*/receipt
    expires: 2027-01-01
  - reason: false-positive
    fingerprint: lsf_0123456789abcdef
`;

function missing(surface: string, key: string): JudgedFinding {
  const finding = makeFinding({ tool: "fleet", code: "LS-FLEET-MISSING-IN-SDK", kind: "missing-in-sdk", claim: `no ${key}`, blame: "sdk", subject: "sdk:x", operationKey: key, evidence: [{ class: "absence-proof", source: "sdk:x" }], severity: "high", confidence: "high" });
  return { finding, kind: "endpoint-missing-in-sdk", family: "", surface, basis: "finding", disposition: "shown" };
}

describe("parseAnnotations", () => {
  it("reads every reason from YAML, an unquoted date as a date", () => {
    const file = parseAnnotations(YAML, ".lockstep/annotations.yml");
    expect(file.annotations.map((row) => row.reason)).toEqual(["not-an-sdk", "superseded-by", "generic-client", "intentional", "internal-endpoint", "deprecated-endpoint", "false-positive"]);
    expect(file.annotations[5]).toEqual({ reason: "deprecated-endpoint", operation: "GET /v1/orders/*/receipt", expires: "2027-01-01" });
    expect(file.from).toBe(".lockstep/annotations.yml");
  });

  it("reads the same file as JSON", () => {
    const json = JSON.stringify({ version: 1, annotations: [{ reason: "intentional", surface: "local/node", operation: "POST /v1/shipments" }] });
    expect(parseAnnotations(json, ".lockstep/annotations.json").annotations).toEqual([{ reason: "intentional", surface: "local/node", operation: "POST /v1/shipments" }]);
  });

  it("refuses what it cannot read, naming the allowed values", () => {
    expect(() => parseAnnotations("annotations:\n  - reason: maybe\n    surface: a/b\n", "f.yml")).toThrow(/reason "maybe" is not one of/);
    expect(() => parseAnnotations("annotations:\n  - reason: not-an-sdk\n    operation: GET /a\n", "f.yml")).toThrow(/needs a surface/);
    expect(() => parseAnnotations("annotations:\n  - reason: superseded-by\n    surface: a/b\n", "f.yml")).toThrow(/needs supersededBy/);
    expect(() => parseAnnotations("annotations:\n  - reason: intentional\n    owner: me\n    surface: a/b\n", "f.yml")).toThrow(/unknown key "owner"/);
    expect(() => parseAnnotations("annotations:\n  - reason: intentional\n    surface: a/b\n    expires: 2027-02-30\n", "f.yml")).toThrow(/not a date/);
    expect(() => parseAnnotations("version: 2\nannotations: []\n", "f.yml")).toThrow(/version must be 1/);
  });
});

describe("matching", () => {
  it("expires on its expiry day", () => {
    expect(annotationActive({ reason: "intentional", surface: "a", expires: "2027-01-01" }, "2026-12-31")).toBe(true);
    expect(annotationActive({ reason: "intentional", surface: "a", expires: "2027-01-01" }, "2027-01-01")).toBe(false);
  });

  it("globs one segment with * and the rest with **, hole names ignored", () => {
    expect(operationMatches("GET /v1/orders/*/receipt", "GET /v1/orders/{id}/receipt")).toBe(true);
    expect(operationMatches("GET /v1/orders/*", "GET /v1/orders/{id}/receipt")).toBe(false);
    expect(operationMatches("POST /v1/terminal/**", "POST /v1/terminal/readers/{id}/cancel")).toBe(true);
    expect(operationMatches("GET /v1/orders/{order_id}", "GET /v1/orders/{id}")).toBe(true);
    expect(operationMatches("POST /v1/orders/{id}", "GET /v1/orders/{id}")).toBe(false);
  });
});

describe("applyAnnotations", () => {
  const file = parseAnnotations(YAML, ".lockstep/annotations.yml");

  it("drops findings on out-of-scope surfaces, hides false positives and turns the rest into fact rows", () => {
    const shipments = missing("local/node", "POST /v1/shipments");
    const metrics = missing("local/python", "GET /v1/metrics");
    const receipt = missing("local/python", "GET /v1/orders/{id}/receipt");
    const scoped = missing("harbor/examples", "GET /v1/orders");
    const plain = missing("local/node", "GET /v1/orders");
    const exact: AnnotationFile = { version: 1, annotations: [{ reason: "false-positive", fingerprint: plain.finding.fingerprint }], from: "f.yml" };
    const { findings, outOfScope } = applyAnnotations([shipments, metrics, receipt, scoped], file, "2026-12-06");
    expect(outOfScope.map((row) => [row.surface, row.annotation.reason])).toEqual([["harbor/examples", "not-an-sdk"], ["harbor/old-node", "superseded-by"], ["harbor/http", "generic-client"]]);
    expect(findings.map((row) => [row.surface, row.disposition, row.annotation?.reason, row.omission?.reason])).toEqual([
      ["local/node", "fact", "intentional", "owner-annotation"],
      ["local/python", "fact", "internal-endpoint", "owner-annotation"],
      ["local/python", "fact", "deprecated-endpoint", "owner-annotation"],
    ]);
    expect(applyAnnotations([receipt], file, "2027-01-01").findings[0]!.disposition).toBe("shown");
    expect(applyAnnotations([plain], exact, "2026-12-06").findings[0]).toMatchObject({ disposition: "hidden", hiddenBecause: "annotation-false-positive" });
  });
});

describe("loadAnnotations", () => {
  it("reads .lockstep/annotations.yml from a surface's folder and scopes its rows to that surface", async () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-annotations-"));
    mkdirSync(join(root, ".lockstep"));
    writeFileSync(join(root, ".lockstep/annotations.yml"), "annotations:\n  - reason: intentional\n    operation: POST /v1/shipments\n");
    const { inventory } = harborFleet(["node", "python"]);
    const file = await loadAnnotations(inventory, async (id) => (id === "local/node" ? localRepoView(root) : undefined));
    expect(file?.annotations).toEqual([{ reason: "intentional", operation: "POST /v1/shipments", surface: "local/node" }]);
    expect(await loadAnnotations(inventory, async () => undefined)).toBeUndefined();
  });
});
