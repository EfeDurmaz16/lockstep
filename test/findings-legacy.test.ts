// Each legacy adapter on a recorded output of its command. The recordings are trimmed copies of
// what the commands printed in the 2026-11-17 regrade (experiments/research/2026-11-17/regrade-evidence).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isFinding, makeFinding, type Finding } from "../src/findings/index.js";
// fromFleetJson moved to the bench in PR 10 with routes/fleet.ts: the recorded fleet views below are its input there.
import { fromFleetJson } from "../bench/truth/tools/fleet-json.js";
import { fromAuditJson, fromCheckJson, fromDocsCheckJson, fromImpactJson, fromTrustJson, fromVerifyJson } from "../src/findings/legacy/index.js";

const FIXTURES = join(import.meta.dirname, "fixtures", "legacy-findings");
const recorded = (name: string): unknown => JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));

function wellFormed(findings: Finding[]): void {
  expect(findings.length).toBeGreaterThan(0);
  for (const finding of findings) {
    expect(isFinding(finding)).toBe(true);
    expect(finding.claim.length).toBeGreaterThan(0);
  }
}

describe("fromCheckJson", () => {
  it("turns failed rows into one finding per client disagreement, with the surface and the category", () => {
    const findings = fromCheckJson(recorded("check-resend.json"));
    wellFormed(findings);
    expect(findings).toHaveLength(4);
    const first = findings.find((row) => row.operationKey === "GET /api-keys")!;
    expect(first).toMatchObject({ code: "LS-CHECK-MISMATCH", tool: "check", kind: "pagination", blame: "sdk", subject: "kit:go", evidenceClass: "executed-wire" });
    expect(first.anchors).toEqual(["scenario:list-api-keys-page-2", "step:list api-keys page 1"]);
  });

  it("reads raw-oracle violations once, from oracle.violations", () => {
    const findings = fromCheckJson(recorded("check-clerk-oracle.json"));
    wellFormed(findings);
    const oracle = findings.filter((row) => row.code.startsWith("LS-CHECK-ORACLE"));
    expect(oracle).toHaveLength(1);
    expect(oracle[0]).toMatchObject({ code: "LS-CHECK-ORACLE-BODY-FIELD", kind: "body-field", blame: "ambiguous", operationKey: "POST /saml_connections" });
  });

  it("refuses output that is not check --json", () => {
    expect(() => fromCheckJson({ schema: "lockstep.fleet/v1" })).toThrow(/lockstep.check\/v3 or lockstep.check\/v2/);
  });

  it("returns the findings of lockstep.check/v3 as they are: the engine already prints kernel findings", () => {
    const doc = recorded("check-v3-anyof.json") as { findings: Finding[] };
    const findings = fromCheckJson(doc);
    wellFormed(findings);
    expect(findings).toEqual(doc.findings);
    expect(findings.map((row) => row.code)).toEqual(Array.from({ length: 5 }, () => "LS-KIT-CONSTRUCT-DROPPED"));
    expect(findings.every((row) => row.operationKey === "POST /v1/connections")).toBe(true);
  });

  it("refuses a v3 document whose findings are not kernel findings, instead of dropping them", () => {
    expect(() => fromCheckJson({ schema: "lockstep.check/v3", findings: [{ code: "LS-X", claim: "not a finding" }] })).toThrow(/findings\[0\] is not a kernel finding/);
    expect(fromCheckJson({ schema: "lockstep.check/v3", findings: [] })).toEqual([]);
  });

  // F1 kernel review: the oracle adapter anchored a violation without a parameter on its message text.
  it("keeps an oracle violation's fingerprint when check rewords its message", () => {
    const doc = recorded("check-clerk-oracle.json") as { oracle: { violations: Array<{ message: string }> } };
    const before = fromCheckJson(doc).filter((finding) => finding.code.startsWith("LS-CHECK-ORACLE-")).map((finding) => finding.fingerprint);
    const reworded = structuredClone(doc);
    reworded.oracle.violations[0]!.message = "the request body has no domain and no domains";
    const after = fromCheckJson(reworded).filter((finding) => finding.code.startsWith("LS-CHECK-ORACLE-")).map((finding) => finding.fingerprint);
    expect(before.length).toBeGreaterThan(0);
    expect(after).toEqual(before);
  });
});

describe("fromFleetJson", () => {
  it("emits one finding per surface on the wrong side, blamed by kind", () => {
    const findings = fromFleetJson(recorded("fleet-cli.json"));
    wellFormed(findings);
    // F01 1 surface, F02 to F04 3 each, F05, F06 1 each, F07 3, F08, F09 1 each.
    expect(findings).toHaveLength(1 + 9 + 2 + 3 + 2);
    const verb = findings.find((row) => row.kind === "verb-drift")!;
    expect(verb).toMatchObject({ code: "LS-FLEET-VERB-DRIFT", blame: "sdk", subject: "sdk:node", evidenceClass: "static-lexical" });
    expect(verb.anchors).toEqual(["route:PATCH /customers/{}", "route:PUT /customers/{}"]);
    const missing = findings.filter((row) => row.kind === "missing-in-sdk" && row.anchors?.includes("route:GET /health"));
    expect(missing.map((row) => row.subject).sort()).toEqual(["sdk:cli", "sdk:node", "sdk:python"]);
    expect(new Set(missing.map((row) => row.fingerprint)).size).toBe(3);
  });

  it("blames release facts on the SDK with registry evidence, and coverage gaps on the input", () => {
    const findings = fromFleetJson(recorded("fleet-postmark.json"));
    wellFormed(findings);
    const stale = findings.find((row) => row.kind === "stale-release")!;
    expect(stale).toMatchObject({ blame: "sdk", evidenceClass: "registry-fact", confidence: "high" });
    const notJudged = findings.filter((row) => row.kind === "not-judged");
    expect(notJudged.map((row) => row.blame)).toEqual(["input", "input"]);
    expect(notJudged.map((row) => row.subject).sort()).toEqual(["docs", "sdk:cli"]);
    expect(findings.find((row) => row.kind === "low-confidence")).toMatchObject({ blame: "input", confidence: "low" });
  });
});

describe("fromDocsCheckJson", () => {
  it("reads prose findings and keeps the endpoint as the operation", () => {
    const findings = fromDocsCheckJson(recorded("docs-check-activecampaign.json"));
    wellFormed(findings);
    expect(findings).toHaveLength(5);
    expect(findings[0]).toMatchObject({ code: "LS-DOCS-UNKNOWN-ENDPOINT", tool: "docs-check", blame: "docs", subject: "docs", operationKey: "GET /3/contacts", evidenceClass: "static-lexical", severity: "medium" });
  });

  it("reads example findings", () => {
    const json = recorded("docs-check-jotform.json") as { examples: Array<{ findings: unknown[] }> };
    const findings = fromDocsCheckJson(json);
    wellFormed(findings);
    expect(findings).toHaveLength(json.examples.reduce((sum, example) => sum + example.findings.length, 0));
    expect(findings[0]).toMatchObject({ code: "LS-DOCS-UNKNOWN-PARAM", kind: "unknown-param" });
    for (const row of findings) expect(row.evidence[0]!.line).toBeGreaterThan(0);
  });

  it("passes the kernel findings of a v2 report through unchanged, and refuses a row that is not one", () => {
    const finding = makeFinding({
      code: "LS-DOCS-UNKNOWN-PARAM", tool: "docs-check", kind: "unknown-param", claim: "The docs example sends stauts; the spec lists status.",
      blame: "ambiguous", subject: "docs", operationKey: "GET /orders", evidence: [{ class: "static-resolved", source: "docs", file: "orders.md", line: 4 }],
      severity: "medium", confidence: "medium", anchors: ["block:db_0000000000000000", "found:stauts"],
    });
    const report = { schema: "lockstep.docs-check/v2", version: 2, examples: [{ id: "orders.md:4", findings: [finding.fingerprint] }], findings: [finding] };
    expect(fromDocsCheckJson(report)).toEqual([finding]);
    expect(() => fromDocsCheckJson({ ...report, findings: [{ kind: "unknown-param" }] })).toThrow(/not a kernel finding/);
  });
});

describe("fromImpactJson", () => {
  it("reads diff --json changes, blamed on the spec, declared evidence", () => {
    const findings = fromImpactJson(recorded("diff-acme-observe.json"));
    wellFormed(findings);
    expect(findings).toHaveLength(14);
    for (const row of findings) expect(row).toMatchObject({ tool: "diff", blame: "spec", subject: "spec", evidenceClass: "declared" });
    const removed = findings.find((row) => row.kind === "removed-operation")!;
    expect(removed).toMatchObject({ code: "LS-IMPACT-REMOVED-OPERATION", operationKey: "POST /v1/legacy/export", severity: "high" });
    const enumRemoved = findings.find((row) => row.kind === "enum-removed")!;
    expect(enumRemoved.anchors).toContain("value:green");
    expect(findings.find((row) => row.kind === "added-operation")!.severity).toBe("info");
  });

  it("reads pr-check --json through its report, with the spec line, and keeps the diff fingerprint", () => {
    const pr = fromImpactJson(recorded("pr-check-acme.json"));
    wellFormed(pr);
    for (const row of pr) expect(row.tool).toBe("pr-check");
    const diff = fromImpactJson(recorded("diff-acme-observe.json"));
    const shared = pr.filter((row) => diff.some((other) => other.fingerprint === row.fingerprint));
    expect(shared.length).toBeGreaterThan(0);
    expect(pr.some((row) => typeof row.evidence[0]!.line === "number")).toBe(true);
  });
});

describe("fromTrustJson", () => {
  it("reads a spec-wire finding with the probed operation and the field", () => {
    const findings = fromTrustJson(recorded("trust-type.json"));
    wellFormed(findings);
    expect(findings[0]).toMatchObject({ code: "LS-TRUST-SPEC-WIRE", blame: "ambiguous", subject: "api", evidenceClass: "executed-wire", severity: "medium" });
    expect(findings[0]!.operationKey).toMatch(/^GET \//);
    expect(findings[0]!.anchors).toEqual(["op:listOrders", "field:$.data[0].total"]);
  });

  it("reads an auth-class finding, keyed on the outlier", () => {
    const findings = fromTrustJson({
      probed: [
        { operationId: "listOrders", method: "GET", path: "/orders", ok: true, status: 200 },
        { operationId: "getOrder", method: "GET", path: "/orders/{id}", ok: false, status: 401 },
      ],
      findings: [
        {
          kind: "auth-class",
          step: "getOrder",
          cause: "getOrder refused with 401 while listOrders in the same auth class was accepted",
          severity: "high",
          class: { rule: "bearer", operationIds: ["listOrders", "getOrder"] },
          conforming: [{ operationId: "listOrders", method: "GET", path: "/orders", ok: true }],
          outlier: { operationId: "getOrder", method: "GET", path: "/orders/{id}", ok: false },
        },
      ],
    });
    expect(findings[0]).toMatchObject({ code: "LS-TRUST-AUTH-CLASS", operationKey: "GET /orders/{id}", anchors: ["op:getOrder", "rule:bearer"] });
  });
});

describe("fromAuditJson", () => {
  it("blames the client, keys the fingerprint on the operation and the difference", () => {
    const findings = fromAuditJson(recorded("audit-ref.json"));
    wellFormed(findings);
    expect(findings).toHaveLength(6);
    expect(findings[0]).toMatchObject({
      code: "LS-AUDIT-CLIENT",
      tool: "audit",
      kind: "request.path",
      blame: "sdk",
      subject: "sdk:harbor-py",
      severity: "critical",
      confidence: "high",
      anchors: ["op:createShipment", "at:request.path"],
      repro: { command: "lockstep audit --out ./lockstep-audit" },
    });
  });
});

describe("fromVerifyJson", () => {
  it("emits one artifact-diff finding per drifted file", () => {
    const json = recorded("verify-b4.json") as { drift: unknown[] };
    const findings = fromVerifyJson(json);
    wellFormed(findings);
    expect(findings).toHaveLength(json.drift.length);
    expect(findings[0]).toMatchObject({ code: "LS-VERIFY-STALE", kind: "stale", blame: "sdk", evidenceClass: "artifact-diff", confidence: "certain", anchors: ["file:CHANGELOG.md"] });
    expect(findings[0]!.fix?.command).toBeTruthy();
    expect(new Set(findings.map((row) => row.fingerprint)).size).toBe(findings.length);
  });
});
