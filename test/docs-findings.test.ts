// Docs issues as kernel findings (design PR 9 section 3.8): the codes, the three severity caps of decision 7 in
// capSeverity (gate G9-11), and blame that is never "docs" by default, with sentences that name both sides and no
// stale one on a two-voice disagreement or a tie (decision 6, gate G9-05).
import { describe, expect, it } from "vitest";
import { capSeverity, DOCS_CODES, docsCode, issueToFinding, strongestClass } from "../src/docs/findings.js";
import { docsClaim } from "../src/docs/judge/common.js";
import type { DocsIssue } from "../src/docs/judge/types.js";
import type { DocBlock, DocsModel, ExampleGroup } from "../src/docs/types.js";
import { issueSentence, otherSides } from "../src/docs/wording.js";
import { EVIDENCE_CLASSES } from "../src/findings/evidence.js";
import { fromDocsCheckJson } from "../src/findings/legacy/docs-check.js";
import type { Evidence, EvidenceClass, Severity } from "../src/findings/types.js";
import type { OperationKey } from "../src/match/key.js";
import { FORBIDDEN_WORDS } from "../src/org/report/wording.js";
import { triangulate, type Disagreement } from "../src/triangulate/blame.js";
import type { ArtifactClaim } from "../src/triangulate/claims.js";

const OPERATION: OperationKey = "POST /v1/orders";

function block(id: string, code = 'curl -X POST https://api.harbor.test/v1/orders -d \'{"stauts": "paid"}\''): DocBlock {
  return {
    id,
    legacyId: `orders.md:${id === "db_a" ? 6 : 20}`,
    anchor: { page: "orders.md", headingPath: ["Orders", "Create an order"], ordinal: 0, line: id === "db_a" ? 6 : 20, rendition: "local-file" },
    lang: "bash",
    syntax: "curl",
    code,
    kind: "api",
    hostClass: "api",
    holes: [],
    lowered: [],
    contract: { check: "auto", unknownKeys: [], source: "default" },
  };
}

function group(blocks: DocBlock[], options: { operation?: OperationKey; canGate: boolean }): ExampleGroup {
  return { id: "eg_1", ...(options.operation ? { operation: options.operation } : {}), binding: [], requests: blocks, responses: [], canGate: options.canGate };
}

function model(groups: ExampleGroup[], blocks: DocBlock[]): DocsModel {
  return {
    schema: "lockstep.docs-model/v1",
    site: { schema: "lockstep.site/v1", origin: "/docs", scope: "", platform: "generic", fingerprint: [], robots: { fetched: false, disallowed: 0 }, llms: { nested: [] }, sitemaps: [], specs: [], pages: [], budget: { maxPages: 1, maxBytes: 1, wallMs: 1, perHostConcurrency: 1, minIntervalMs: 0 }, skipped: [], complete: true },
    groups,
    blocks,
    params: [],
    endpoints: [],
    extraction: [],
    apiHosts: ["api.harbor.test"],
    stats: { pages: 1, blocks: blocks.length, apiRelevant: blocks.length, lowered: blocks.length, outOfScopeLanguage: 0, ms: 0 },
  };
}

const docsRow = (klass: EvidenceClass, anchor = "db_a"): Evidence => ({ class: klass, source: "docs", file: "orders.md", line: 6, anchor, excerpt: "curl ..." });
const specRow: Evidence = { class: "static-resolved", source: "spec", file: "openapi.yaml" };

function issue(kind: string, extra: Partial<DocsIssue> = {}): DocsIssue {
  return { kind, blocks: ["db_a"], operation: OPERATION, found: "stauts", expected: "status", evidence: [docsRow("static-resolved"), specRow], severity: "high", ...extra };
}

describe("DOCS_CODES", () => {
  it("gives each v1 kind the code the PR 1 adapter emits for it today", () => {
    const v1 = Object.keys(DOCS_CODES).slice(0, 16);
    const legacy = fromDocsCheckJson({ examples: [{ findings: v1.map((kind) => ({ kind, severity: "error", file: "a.md", line: 1, message: `${kind}.` })) }] });
    expect(legacy.map((finding) => finding.code)).toEqual(v1.map((kind) => DOCS_CODES[kind]));
  });

  it("holds the new codes of design 3.8, and any other kind gets LS-DOCS-<KIND>", () => {
    for (const code of ["LS-DOCS-TAB-MISMATCH", "LS-DOCS-ROUTE-GONE-LIVE", "LS-DOCS-RESPONSE-FIELD-LIVE", "LS-DOCS-AUTH-LIVE", "LS-DOCS-SAMPLE-DOES-NOT-COMPILE", "LS-DOCS-SAMPLE-FAILS", "LS-DOCS-UNKNOWN-SDK-IMPORT", "LS-DOCS-EXPECTED-FAILURE-PASSED", "LS-DOCS-LLMS-DEAD-LINK", "LS-DOCS-TWIN-LOSSY", "LS-DOCS-SPEC-ADVERTISED-DIFFERS"]) {
      expect(Object.values(DOCS_CODES)).toContain(code);
    }
    expect(docsCode("auth-placement")).toBe("LS-DOCS-AUTH-PLACEMENT");
  });
});

describe("capSeverity (decision 7, gate G9-11)", () => {
  const STATIC: EvidenceClass[] = EVIDENCE_CLASSES.filter((klass) => !["executed-wire", "executed-result", "compiled"].includes(klass));
  const SEVERITIES: Severity[] = ["critical", "high", "medium", "low", "info"];

  it("never lets static evidence reach high, whatever the judge asked for", () => {
    for (const klass of STATIC) for (const severity of SEVERITIES) expect(["critical", "high"]).not.toContain(capSeverity(severity, [docsRow(klass), { ...specRow, class: klass }], undefined));
    expect(capSeverity("high", [docsRow("static-resolved")], undefined)).toBe("medium");
  });

  it("lets executed and compiled evidence reach high, never critical", () => {
    for (const klass of ["executed-wire", "executed-result", "compiled"] as const) {
      expect(capSeverity("high", [docsRow("static-resolved"), { class: klass, source: "api" }], undefined)).toBe("high");
      expect(capSeverity("critical", [{ class: klass, source: "api" }], undefined)).toBe("high");
    }
    expect(strongestClass([docsRow("static-lexical"), { class: "compiled", source: "sdk:a" }])).toBe("compiled");
  });

  it("caps a binding that cannot gate at low, and leaves a group bound to nothing alone", () => {
    const a = block("db_a");
    expect(capSeverity("high", [{ class: "executed-wire", source: "api" }], group([a], { operation: OPERATION, canGate: false }))).toBe("low");
    expect(capSeverity("high", [{ class: "compiled", source: "sdk:a" }], group([a], { canGate: false }))).toBe("high");
    expect(capSeverity("medium", [docsRow("static-resolved")], group([a], { operation: OPERATION, canGate: true }))).toBe("medium");
  });

  it("issueToFinding applies the caps", () => {
    const a = block("db_a");
    const weak = model([group([a], { operation: OPERATION, canGate: false })], [a]);
    expect(issueToFinding(issue("unknown-field"), { model: weak, disagreements: [] })).toMatchObject({ severity: "low", confidence: "low" });
    const strong = model([group([a], { operation: OPERATION, canGate: true })], [a]);
    expect(issueToFinding(issue("unknown-field"), { model: strong, disagreements: [] })).toMatchObject({ severity: "medium", confidence: "medium" });
  });
});

/** Two voices on one key: the docs say the body has stauts, the spec says it does not. */
function twoVoices(): Disagreement {
  const claims: ArtifactClaim[] = [
    docsClaim(OPERATION, "body-field", "stauts", true, docsRow("static-resolved")),
    { artifact: "spec", operation: OPERATION, aspect: "body-field", name: "stauts", value: false, evidenceClass: "static-resolved", evidence: specRow, lineage: "spec" },
  ];
  const [disagreement] = triangulate(claims).disagreements;
  return disagreement!;
}

/** A side named as stale: "X is out of date", "X are out of date". B1's "nothing decides which one is out of date" names none. */
const STALE_SIDE = /(?<!which one )\b(is|are) out of date\b/i;
const FORBIDDEN = new RegExp(`\\b(${FORBIDDEN_WORDS.join("|")})`, "i");

describe("blame is never docs by default (decision 5) and a tie names no stale side (decision 6, gate G9-05)", () => {
  const a = block("db_a");
  const bound = model([group([a], { operation: OPERATION, canGate: true })], [a]);

  it("every kind with no blame of its own and no disagreement is ambiguous, and no fix is offered", () => {
    for (const kind of Object.keys(DOCS_CODES)) {
      const finding = issueToFinding(issue(kind, { edit: { block: "db_a", start: 0, end: 4, text: "curl" } }), { model: bound, disagreements: [] });
      expect([kind, finding.blame]).toEqual([kind, "ambiguous"]);
      expect(finding.fix).toBeUndefined();
      expect(finding.subject).toBe("docs");
      expect(finding.tool).toBe("docs-check");
    }
  });

  it("a rule-fixed blame is kept, and only then is the edit a fix", () => {
    const finding = issueToFinding(issue("tab-mismatch", { blame: "docs", edit: { block: "db_a", start: 0, end: 4, text: "curl" } }), { model: bound, disagreements: [] });
    expect(finding).toMatchObject({ blame: "docs", fix: { edit: { file: "db_a", start: 0, end: 4, text: "curl" } } });
  });

  it("a two-voice disagreement covers the issue, stays ambiguous, and its sentence names both sides and no stale one", () => {
    const disagreement = twoVoices();
    expect(disagreement.verdict).toMatchObject({ rule: "two-voices", blamed: [], blame: "ambiguous" });
    const finding = issueToFinding(issue("unknown-field"), { model: bound, disagreements: [disagreement] });
    expect(finding.blame).toBe("ambiguous");
    expect(finding.claim).toContain("the spec");
    expect(finding.claim).toMatch(/the docs|The example/);
    expect(finding.claim).not.toMatch(STALE_SIDE);
  });

  it("a blamed verdict carries its blame into the finding", () => {
    const disagreement = twoVoices();
    const blamed: Disagreement = { ...disagreement, verdict: { ...disagreement.verdict, rule: "minority-of-three", blamed: ["spec"], blame: "spec", why: "Two voices agree, and only the spec says otherwise, so the spec is out of date." } };
    expect(issueToFinding(issue("unknown-field"), { model: bound, disagreements: [blamed] }).blame).toBe("spec");
  });

  it("every template, with blame ambiguous, names the docs and the other side, no stale side and no forbidden word", () => {
    for (const kind of [...Object.keys(DOCS_CODES), "auth-placement"]) {
      const sentence = issueSentence(issue(kind), { block: a, blame: "ambiguous" });
      expect([kind, FORBIDDEN.test(sentence)]).toEqual([kind, false]);
      expect([kind, STALE_SIDE.test(sentence)]).toEqual([kind, false]);
      expect(sentence).toMatch(/^(The example at orders\.md:6|The llms\.txt index|The markdown twin|The spec the docs advertise)/);
      if (!["tab-mismatch", "expected-failure-passed", "llms-dead-link", "twin-lossy", "spec-advertised-differs"].includes(kind)) expect([kind, sentence.includes("the spec")]).toEqual([kind, true]);
      expect(sentence).not.toContain(String.fromCharCode(0x2014));
    }
  });

  it("names the other side from the evidence", () => {
    expect(otherSides({ evidence: [docsRow("compiled"), { class: "compiled", source: "sdk:harbor-node" }, { class: "executed-wire", source: "api" }] })).toEqual(["SDK harbor-node", "the live API"]);
  });

  it("the fingerprint holds no line: moving a block keeps the finding's identity", () => {
    const moved = { ...a, anchor: { ...a.anchor, line: 40 }, legacyId: "orders.md:40" };
    const one = issueToFinding(issue("unknown-field"), { model: bound, disagreements: [] });
    const two = issueToFinding(issue("unknown-field", { evidence: [{ ...docsRow("static-resolved"), line: 40 }, specRow] }), { model: model([group([moved], { operation: OPERATION, canGate: true })], [moved]), disagreements: [] });
    expect(two.fingerprint).toBe(one.fingerprint);
    expect(one.evidence[0]).toMatchObject({ file: "orders.md", line: 6, anchor: "Orders > Create an order" });
  });
});
