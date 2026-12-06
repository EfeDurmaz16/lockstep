// The evidence check (design PR 10 section 4.5, bench FR-10): each side a finding names needs a file and a line that
// holds the operation's first path segment; a fact needs two links.
import { describe, expect, it } from "vitest";
import { makeFinding, type Evidence } from "../src/findings/index.js";
import { checkEvidence, firstSegment } from "../src/org/judged/evidence-check.js";

const LINES: Record<string, string> = { "index.js:18": 'update(id, p) { return this.req("PUT", `/v1/customers/${id}`, p); }', "index.js:9": "const r = await fetch(url, init);", "harbor.yaml:12": "  /v1/customers/{id}:" };
const lineText = (item: Evidence): string | undefined => LINES[`${item.file}:${item.line}`];

function finding(evidence: Evidence[]) {
  return makeFinding({ tool: "fleet", code: "LS-FLEET-VERB-DRIFT", kind: "verb-drift", claim: "PUT for PATCH", blame: "sdk", subject: "sdk:node", operationKey: "PATCH /v1/customers/{id}", evidence, severity: "high", confidence: "high" });
}

describe("firstSegment", () => {
  it("is the first static segment with holes removed", () => {
    expect(firstSegment("GET /v1/orders/{id}")).toBe("v1");
    expect(firstSegment("GET /{tenant}/items")).toBe("items");
    expect(firstSegment("GET /{id}")).toBeUndefined();
  });
});

describe("checkEvidence", () => {
  const sdk: Evidence = { class: "static-resolved", source: "sdk:node", file: "index.js", line: 18 };
  const spec: Evidence = { class: "static-resolved", source: "spec", file: "harbor.yaml", line: 12 };

  it("passes when every side has a line that holds the route", () => {
    expect(checkEvidence(finding([sdk, spec]), { operations: ["PATCH /v1/customers/{id}"], lineText })).toEqual({ ok: true, missing: [] });
  });

  it("fails a side whose only line does not hold the route, or that has no line", () => {
    const sink: Evidence = { ...sdk, line: 9 };
    expect(checkEvidence(finding([sink, spec]), { operations: ["PATCH /v1/customers/{id}"], lineText })).toMatchObject({ ok: false, missing: ["sdk:node"] });
    const noLine: Evidence = { class: "static-resolved", source: "spec", file: "harbor.yaml", excerpt: "/v1/customers/{id}" };
    expect(checkEvidence(finding([sdk, noLine]), { operations: ["PATCH /v1/customers/{id}"], lineText })).toMatchObject({ ok: false, missing: ["spec"] });
  });

  it("requires a side the caller names even when no item stands for it", () => {
    expect(checkEvidence(finding([sdk]), { operations: ["PATCH /v1/customers/{id}"], sides: ["spec"], lineText })).toMatchObject({ ok: false, missing: ["spec"] });
  });

  it("reads the excerpt only for a page fetched by URL", () => {
    const remote: Evidence = { class: "static-resolved", source: "spec", file: "https://example.test/spec.yaml", line: 40, excerpt: "PATCH /v1/customers/{id}" };
    expect(checkEvidence(finding([sdk, remote]), { operations: ["PATCH /v1/customers/{id}"], lineText }).ok).toBe(true);
  });

  it("does not take the excerpt of a local file it cannot open (review R2: an adapter's sentence is not the line)", () => {
    const unread: Evidence = { class: "static-resolved", source: "spec", file: "other.yaml", line: 40, excerpt: "PATCH /v1/customers/{id} is marked deprecated: true" };
    expect(checkEvidence(finding([sdk, unread]), { operations: ["PATCH /v1/customers/{id}"], lineText })).toMatchObject({ ok: false, missing: ["spec"] });
  });

  it("asks a fact for two https links instead", () => {
    const fact = (links: number) =>
      makeFinding({ tool: "org", code: "LS-ORG-RELEASE-LAG", kind: "release-lag", claim: "behind", blame: "sdk", subject: "sdk", evidence: Array.from({ length: links }, (_, index) => ({ class: "registry-fact" as const, source: `s${index}`, file: `https://example.test/${index}` })), severity: "info", confidence: "certain" });
    expect(checkEvidence(fact(2), { operations: [], lineText }).ok).toBe(true);
    expect(checkEvidence(fact(1), { operations: [], lineText })).toMatchObject({ ok: false, missing: ["two evidence links (have 1)"] });
  });
});
