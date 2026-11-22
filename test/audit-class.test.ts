import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { formatAuditHeadline, renderExecutive, writeAuditFolder, type AuditFinding, type AuditResult } from "../src/audit.js";
import { classifyFindingClass } from "../src/harness.js";
import { parseOpenApi } from "./helpers/compat.js";

const TOY_SPEC = readFileSync(resolve("test/fixtures/adapt/toy.yaml"), "utf8");

function finding(partial: Partial<AuditFinding> & Pick<AuditFinding, "cause" | "observed">): AuditFinding {
  return {
    id: partial.id ?? "F01",
    title: partial.title ?? "Published client disagrees on list fortune",
    severity: partial.severity ?? "high",
    class: partial.class ?? classifyFindingClass(partial.cause, partial.observed),
    client: partial.client ?? "Published TypeScript (@solana/pay-kit)",
    step: partial.step ?? "list fortune",
    cause: partial.cause,
    expected: partial.expected ?? {},
    observed: partial.observed,
    impact: partial.impact ?? "Breaks integrations or creates support tickets.",
    reproduce: partial.reproduce ?? "lockstep audit --out ./lockstep-audit",
    confidence: partial.confidence ?? "high",
  };
}

function resultOf(findings: AuditFinding[]): AuditResult {
  const ir = parseOpenApi("toy", TOY_SPEC);
  return {
    name: "PayKit Playground",
    mode: "live",
    date: "2026-08-23",
    ir,
    operations: ir.source.operationCount,
    resources: ir.resources.length,
    auth: ir.auth,
    generated: false,
    tsCompile: true,
    pyCompile: true,
    packages: [],
    runs: [],
    findings,
  };
}

describe("classifyFindingClass", () => {
  it("labels import errors, empty adapters, and missing modules as harness (F20)", () => {
    expect(classifyFindingClass("ImportError: cannot import name Client")).toBe("harness");
    expect(classifyFindingClass("no adapter for fortune_list_1")).toBe("harness");
    expect(classifyFindingClass("published client did not execute: no adapter for fortune_list_1 (fortune.list)")).toBe(
      "harness",
    );
    expect(classifyFindingClass("ModuleNotFoundError: No module named 'solana_pay_kit'")).toBe("harness");
    expect(classifyFindingClass("published client did not execute: ModuleNotFoundError: No module named 'solana_pay_kit'")).toBe(
      "harness",
    );
    expect(classifyFindingClass("cannot load adapter")).toBe("harness");
    expect(classifyFindingClass("empty adapter")).toBe("harness");
    expect(
      classifyFindingClass(
        "AttributeError: adapter does not define class PayKitPlaygroundPublished; found: no classes. Set clients[].className in lockstep.yaml.",
      ),
    ).toBe("harness");
  });

  it("labels a request path lie as a client defect", () => {
    expect(classifyFindingClass("path: expected /v1/shipments, observed /v1/shipment")).toBe("client");
  });
});

describe("audit summary class split", () => {
  it("does not call harness-did-not-run findings client/API mismatches (F20)", () => {
    const result = resultOf([
      finding({
        id: "F01",
        cause: "published client did not execute: no adapter for fortune_list_1 (fortune.list)",
        observed: "no adapter for fortune_list_1 (fortune.list)",
      }),
      finding({
        id: "F02",
        client: "Published Python (solana-pay-kit)",
        cause: "published client did not execute: ModuleNotFoundError: No module named 'solana_pay_kit'",
        observed: "ModuleNotFoundError: No module named 'solana_pay_kit'",
      }),
    ]);
    expect(result.findings.every((item) => item.class === "harness")).toBe(true);
    const text = renderExecutive(result);
    expect(text).toContain("harness could not drive this client");
    expect(text).not.toContain("client/API mismatches");
    expect(text).toContain("0 client, 0 spec, 2 harness");
    expect(formatAuditHeadline(result)).toContain("harness could not drive this client");
    expect(formatAuditHeadline(result)).not.toMatch(/\d+ findings/);

    const out = mkdtempSync(join(tmpdir(), "lockstep-f20-"));
    writeAuditFolder(
      out,
      result,
      TOY_SPEC,
      {},
      { name: result.name, mode: "live", spec: resolve("test/fixtures/adapt/toy.yaml") },
    );
    const executive = readFileSync(join(out, "EXECUTIVE.md"), "utf8");
    expect(executive).toContain("harness could not drive this client");
    expect(executive).not.toContain("client/API mismatches");
  });

  it("still counts a live client wire mismatch as client", () => {
    const result = resultOf([
      finding({
        cause: "path: expected /v1/shipments, observed /v1/shipment",
        observed: { method: "GET", path: "/v1/shipment" },
      }),
    ]);
    expect(result.findings[0]?.class).toBe("client");
    const text = renderExecutive(result);
    expect(text).toContain("1 client/API mismatches");
    expect(text).toContain("1 client, 0 spec, 0 harness");
    expect(text).not.toContain("harness could not drive this client");
  });
});
