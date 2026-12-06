import { describe, expect, it } from "vitest";
import type { EvidenceClass } from "../src/findings/index.js";
import type { TestProof } from "../src/org/fix/plan.js";
import { KINDS, type JudgedKind } from "../src/org/judged/kinds.js";
import { OWN_CELL_RULE, SHOW_RULES } from "../src/org/judged/ledger.js";
import type { OmissionReason } from "../src/org/judged/omission.js";
import { NOT_JUDGED_SIDE, type NotJudgedCode } from "../src/org/judged/types.js";
import {
  causeLine,
  completeLine,
  evidenceHeldLine,
  DASHBOARD_TITLES,
  evidenceClassName,
  findingSentence,
  FIX_KIND_NAMES,
  fixLines,
  handEditedLine,
  healthyLine,
  JUDGED_FORBIDDEN_WORDS,
  JUDGED_KIND_TITLES,
  JUDGED_LABELS,
  judgedForbiddenWordIn,
  LIMIT_LINES,
  measuredLine,
  NOT_READ_LINES,
  notJudgedSentence,
  notYetReliableLine,
  OMISSION_GROUPS,
  OMISSION_RULE_LINES,
  omissionSentence,
  openFixLine,
  personWordIn,
  precisionLine,
  proofLine,
  SCORE_RULE_LINES,
  scoreLine,
  showRuleLines,
  SIDE_TITLES,
  staleSentence,
  storyConcentrated,
  storyDeprecation,
  storyInputLag,
  storyNothingShown,
  storyTooLittle,
  verdictReason,
  VIEW_NOTES,
} from "../src/org/report/judged-wording.js";
import { FORBIDDEN_WORDS } from "../src/org/report/wording.js";
import { kernel, shown } from "./fixtures/org-judged/report/harbor.js";

const CODES = Object.keys(NOT_JUDGED_SIDE) as NotJudgedCode[];
const REASONS: OmissionReason[] = ["absent-in-all-siblings", "marked-internal", "marked-beta-or-preview", "deprecated-in-reference", "absent-from-answer-key", "owner-annotation"];
const CLASSES: EvidenceClass[] = ["executed-wire", "executed-result", "compiled", "artifact-diff", "registry-fact", "static-resolved", "absence-proof", "static-lexical", "declared", "inferred"];
const PROOFS: TestProof["state"][] = ["not-run", "failed-as-expected", "passed-unexpectedly", "errored"];

/** One finding of every judged kind, with each anchor shape the sentences read, against each reference. */
function everyFinding(): ReturnType<typeof shown>[] {
  const out: ReturnType<typeof shown>[] = [];
  for (const row of KINDS) {
    for (const source of ["spec", "docs", "consensus", "api"]) {
      for (const anchors of [["verb:PUT"], ["path:/v2/customers/{id}"], ["field:created", "query:limit"], []]) {
        const finding = kernel({ kind: "k", surface: "local/node", operationKey: "GET /v1/orders/{id}", anchors, evidence: [{ class: "declared", source, file: "a", line: 1 }], blame: anchors.length ? "sdk" : "spec" });
        out.push(shown(row.kind, finding, row.kind === "release-lag" ? "harbor-labs/harbor-node" : "local/node"));
      }
    }
  }
  return out;
}

function everySentence(): string[] {
  const stale = { role: "sdk", surface: "local/node", what: "built from spec hash 3fa9c1", link: "https://example.test/a", against: { what: "the spec at main", link: "https://example.test/b" } };
  return [
    ...everyFinding().map(findingSentence),
    ...Object.values(JUDGED_KIND_TITLES),
    ...CODES.flatMap((code) => [
      notJudgedSentence({ family: "", surface: "local/opaque", probe: "read", code, side: NOT_JUDGED_SIDE[code], detail: "", evidence: [] }),
      notJudgedSentence({ family: "esign", probe: "live-deprecation", code, side: NOT_JUDGED_SIDE[code], detail: "timed out after 60 s", evidence: [] }),
      notJudgedSentence({ family: "", probe: "read", code, side: NOT_JUDGED_SIDE[code], detail: "", evidence: [] }),
    ]),
    ...REASONS.map((reason) => omissionSentence({ reason, detail: "x-internal: true", evidence: [] })),
    ...Object.values(OMISSION_GROUPS),
    ...Object.values(SIDE_TITLES),
    ...["sdk", "sdk-generator-input", "docs", "cli", "mcp", "spec", "other"].map((role) => staleSentence({ ...stale, role })),
    causeLine(1),
    causeLine(12),
    ...CLASSES.map(evidenceClassName),
    ...CLASSES.map((evidenceClass) => precisionLine({ n: 60, defect: 55, point: 0.917, lowerBound: 0.819, evidenceClass, pooled: [evidenceClass] })),
    precisionLine(undefined),
    ...PROOFS.flatMap((state) => [proofLine({ state }), proofLine({ state, package: { system: "npm", name: "harbor-node", version: "2.3.1" }, where: "host", error: "install did not finish" })]),
    ...fixLines({ kind: "regeneratePr", target: "harbor-node", command: "lockstep sync --target node", note: "rolling pull request" }),
    ...fixLines({ kind: "failingTest", language: "ts", shape: "call", file: "a.test.mjs", text: "", runsWith: "node --test a.test.mjs", expectation: { method: "GET", pathTemplate: "/v1/a", pathExample: "/v1/a", source: { class: "declared", source: "spec" } }, proof: { state: "not-run" }, prompt: "" }),
    ...fixLines({ kind: "failingTest", language: "python", shape: "presence", file: "a_test.py", text: "", runsWith: "pytest a_test.py", expectation: { method: "GET", pathTemplate: "/v1/a", pathExample: "/v1/a", source: { class: "declared", source: "spec" } }, proof: { state: "failed-as-expected" }, prompt: "" }),
    ...fixLines({ kind: "wireRepro", expectation: { method: "GET", pathTemplate: "/v1/a", pathExample: "/v1/a", source: { class: "declared", source: "spec" } }, curl: "curl -sS https://api.harbor.test/v1/a", check: "sh check.sh", prompt: "" }),
    ...fixLines({ kind: "edit", file: "docs/orders.md", start: 3, end: 5, text: "", prompt: "" }),
    ...fixLines({ kind: "none", why: "the surface is read from a registry only" }),
    ...Object.values(FIX_KIND_NAMES),
    storyInputLag({ sdks: 4, same: 3, surface: "harbor-labs/harbor-go", what: "built from spec hash 3fa9c1 (file .stats.yml)", lacks: 12 }),
    storyInputLag({ sdks: 1, same: 0, surface: "local/node", lacks: 0 }),
    ...(["spec", "docs", "api", "reference"] as const).flatMap((source) => [storyDeprecation({ source, operations: ["GET /v1/orders/{id}"], callers: 1, sdks: 3 }), storyDeprecation({ source, operations: ["GET /a", "GET /b", "GET /c", "GET /d"], callers: 2, sdks: 2 })]),
    storyConcentrated({ shown: 1, surfaces: 1, top: "local/node", inTop: 1 }),
    storyConcentrated({ shown: 7, surfaces: 3, top: "local/node", inTop: 4 }),
    storyNothingShown({ operations: 14, sdks: 2, held: 0 }),
    storyNothingShown({ operations: 14, sdks: 2, held: 1 }),
    storyNothingShown({ operations: 14, sdks: 2, held: 877 }),
    storyTooLittle({ read: 1, sources: 3, held: 0 }),
    storyTooLittle({ read: 3, sources: 3, held: 0 }),
    storyTooLittle({ read: 7, sources: 7, held: 1 }),
    storyTooLittle({ read: 1, sources: 4, held: 115 }),
    ...Object.values(JUDGED_LABELS),
    ...KINDS.map((row) => notYetReliableLine(row.kind, "60 labels; there are 31", 4)),
    ...KINDS.map((row) => evidenceHeldLine(row.kind, 762)),
    measuredLine(0.625),
    scoreLine(82.5, 0.8, undefined),
    scoreLine(null, 0.4, "less than 60 percent of the check weight was measured"),
    completeLine(true, undefined),
    completeLine(true, undefined, { judged: 4, sources: 4 }),
    completeLine(true, undefined, { judged: 1, sources: 4 }),
    completeLine(false, "rate-limit"),
    ...showRuleLines(SHOW_RULES, OWN_CELL_RULE),
    ...OMISSION_RULE_LINES,
    ...SCORE_RULE_LINES,
    ...NOT_READ_LINES,
    ...LIMIT_LINES,
    DASHBOARD_TITLES.title,
    DASHBOARD_TITLES.intro,
    DASHBOARD_TITLES.report,
    DASHBOARD_TITLES.durable,
    ...Object.values(DASHBOARD_TITLES.sections),
    ...Object.values(DASHBOARD_TITLES.commands),
    DASHBOARD_TITLES.more(1),
    DASHBOARD_TITLES.more(40),
    healthyLine({ family: "", sdks: 2, operations: 14 }),
    healthyLine({ family: "esign", sdks: 1, operations: 1 }),
    openFixLine({ title: "node lacks POST /v1/shipments.", repo: "harbor-labs/harbor-node", number: 12, ageDays: 3 }),
    handEditedLine({ surface: "local/node", files: 2 }),
    ...(["no-drift", "drift", "cannot-judge"] as const).flatMap((verdict) => [verdictReason({ verdict, complete: true, shown: 2, high: 1, held: 1 }), verdictReason({ verdict, complete: false, stoppedBy: "budget", shown: 1, high: 0, held: 3 })]),
    verdictReason({ verdict: "cannot-judge", complete: true, shown: 0, high: 0, held: 2, unread: ["local/opaque", "sdk:empty"] }),
    verdictReason({ verdict: "cannot-judge", complete: true, shown: 0, high: 0, held: 877, heldBack: 877 }),
    ...VIEW_NOTES,
  ];
}

describe("judged wording", () => {
  const sentences = everySentence();

  it("holds no word of either forbidden list and never speaks of a person", () => {
    expect(sentences.length).toBeGreaterThan(400);
    for (const sentence of sentences) {
      expect(sentence.trim(), "empty sentence").not.toBe("");
      expect(judgedForbiddenWordIn(sentence), sentence).toBeUndefined();
      expect(personWordIn(sentence), sentence).toBeUndefined();
      expect(sentence, sentence).not.toMatch(/[\u2013\u2014]/);
      expect(sentence, sentence).not.toMatch(/undefined|NaN|\[object/);
    }
  });

  it("checks the facts tier's list too, as whole words and word starts", () => {
    for (const word of [...JUDGED_FORBIDDEN_WORDS, ...FORBIDDEN_WORDS]) {
      expect(judgedForbiddenWordIn(`The SDK is ${word}.`)).toBe(word);
      expect(judgedForbiddenWordIn(`The SDK is ${word.toUpperCase()}ish.`)).toBe(word);
    }
    expect(judgedForbiddenWordIn("The docs mark it as deprecated.")).toBeUndefined();
    expect(personWordIn("Your team should fix it.")).toBe("your");
  });

  it("keeps one title per judged kind, in the order of the kind table", () => {
    expect(Object.keys(JUDGED_KIND_TITLES)).toEqual(KINDS.map((row) => row.kind));
    expect(new Set(Object.values(JUDGED_KIND_TITLES)).size).toBe(KINDS.length);
  });

  it("drops outside text that holds a judgment word instead of quoting it", () => {
    const row = { family: "", surface: "local/opaque", probe: "read", code: "reader-failed" as const, side: "reader" as const, evidence: [] };
    expect(notJudgedSentence({ ...row, detail: "parser is broken" })).not.toContain("broken");
    expect(notJudgedSentence({ ...row, detail: "parse error at line 3" })).toContain("(parse error at line 3)");
  });

  it("writes one finding sentence per kind that names the surface and the operation", () => {
    const seen = new Set<JudgedKind>();
    for (const row of everyFinding()) {
      const sentence = findingSentence(row);
      // A capital first letter, or the surface name as it is written.
      expect(sentence.startsWith("node ") || sentence.startsWith("harbor-labs/") || sentence.charAt(0) === sentence.charAt(0).toUpperCase(), sentence).toBe(true);
      expect(sentence.endsWith(".")).toBe(true);
      seen.add(row.kind);
    }
    expect(seen.size).toBe(KINDS.length);
    const verb = everyFinding().find((row) => row.kind === "verb-or-path-differs" && row.finding.anchors?.[0] === "verb:PUT")!;
    expect(findingSentence(verb)).toBe("For GET /v1/orders/{id}, node sends the verb PUT, which differs from the spec.");
  });
});
