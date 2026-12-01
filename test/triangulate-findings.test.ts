import { describe, expect, it } from "vitest";
import { isFinding } from "../src/findings/index.js";
import { disagreementToFinding, triangulate, UNBLAMED_SUBJECT } from "../src/triangulate/index.js";
import { claim } from "./fixtures/triangulate/helpers.js";

describe("disagreementToFinding", () => {
  it("a tie gives blame ambiguous, subject api-contract, and text that names both sides and no stale one", () => {
    const { disagreements } = triangulate([claim("spec", false), claim("sdk:node", true)]);
    const finding = disagreementToFinding(disagreements[0]!, { tool: "triangulate" });
    expect(isFinding(finding)).toBe(true);
    expect(finding.blame).toBe("ambiguous");
    expect(finding.subject).toBe(UNBLAMED_SUBJECT);
    expect(finding.claim).toContain("the spec");
    expect(finding.claim).toContain("SDK node");
    expect(finding.claim).not.toMatch(/(spec|SDK node) (is|are) out of date/);
    expect(finding.severity).toBe("low");
  });

  it("a three-way tie names all three sides", () => {
    const { disagreements } = triangulate([claim("spec", "string", { aspect: "type" }), claim("docs", "integer", { aspect: "type" }), claim("sdk:node", "number", { aspect: "type" })]);
    const finding = disagreementToFinding(disagreements[0]!, { tool: "docs-check" });
    expect(disagreements[0]!.verdict.rule).toBe("tie");
    expect(finding.blame).toBe("ambiguous");
    for (const name of ["the spec", "the docs", "sdk node"]) expect(finding.claim.toLowerCase()).toContain(name);
  });

  it("a blamed disagreement: code, kind, subject, one evidence per voice, weakest class, anchors", () => {
    const { disagreements } = triangulate([claim("docs", true, { evidenceClass: "static-resolved" }), claim("api", true), claim("spec", false)]);
    const finding = disagreementToFinding(disagreements[0]!, { tool: "triangulate", severity: "high" });
    expect(finding.code).toBe("LS-TRI-RESPONSE-FIELD");
    expect(finding.kind).toBe("response-field-disagreement");
    expect(finding.blame).toBe("spec");
    expect(finding.subject).toBe("spec");
    expect(finding.operationKey).toBe("GET /emails/{email_id}");
    expect(finding.evidence).toHaveLength(3);
    expect(finding.evidenceClass).toBe("static-resolved");
    expect(finding.anchors).toEqual(["scheduled_at", "api", "docs", "spec"]);
    expect(finding.confidence).toBe("certain");
    expect(finding.severity).toBe("high");
    expect(finding.tool).toBe("triangulate");
  });

  it("the fingerprint does not depend on input order or claim text", () => {
    const claims = [claim("docs", true), claim("sdk:node", true), claim("spec", false)];
    const a = disagreementToFinding(triangulate(claims).disagreements[0]!, { tool: "triangulate" });
    const b = disagreementToFinding(triangulate([...claims].reverse()).disagreements[0]!, { tool: "triangulate" });
    expect(a).toEqual(b);
    expect(a.code).toBe("LS-TRI-RESPONSE-FIELD");
  });

  it("a multi-word aspect becomes a valid code", () => {
    const { disagreements } = triangulate([claim("spec", false, { aspect: "query-param", name: "limit" }), claim("sdk:node", true, { aspect: "query-param", name: "limit" })]);
    expect(disagreementToFinding(disagreements[0]!, { tool: "triangulate" }).code).toBe("LS-TRI-QUERY-PARAM");
  });
});
