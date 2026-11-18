// The frozen grade policy (design-pr1.md 7.1), one test per rule.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sha256 } from "../core/paths.js";
import { buyerFirstRequired, gradeArea, loadPolicy } from "../core/policy.js";
import { rowVerdict, scoreArea } from "../core/scorecard.js";
import type { Rubric, RubricRow, Subject, Verdict, VerdictStatus } from "../core/types.js";

const policy = loadPolicy();
const row = (id: string, buyerFirst = false): RubricRow => ({ id: `ts-sdk/${id}`, title: id, rule: id, section: "s", buyerFirst, owner: 6, mode: "machine", tags: [], requiredBy: 1, source: "test" });
const verdict = (id: string, status: VerdictStatus, subject = "s-1"): Verdict => ({ criterion: `ts-sdk/${id}`, version: 1, subject, status, note: "", evidence: [], ms: 0 });
const real: Subject = { id: "s-1", kind: "kit", root: "/x", real: true };
const fixture: Subject = { id: "s-2", kind: "kit", root: "/y", real: false };

describe("grade policy", () => {
  it("rule 1: a row is the worst status over subjects, not-applicable only when every subject says so", () => {
    expect(rowVerdict([verdict("A", "pass"), verdict("A", "fail", "s-2")])).toBe("fail");
    expect(rowVerdict([verdict("A", "pass"), verdict("A", "unknown", "s-2")])).toBe("unknown");
    expect(rowVerdict([verdict("A", "pass"), verdict("A", "partial", "s-2")])).toBe("partial");
    expect(rowVerdict([verdict("A", "fail"), verdict("A", "unknown", "s-2")])).toBe("fail");
    expect(rowVerdict([verdict("A", "pass"), verdict("A", "not-applicable", "s-2")])).toBe("pass");
    expect(rowVerdict([verdict("A", "not-applicable"), verdict("A", "not-applicable", "s-2")])).toBe("not-applicable");
    expect(rowVerdict([])).toBe("unknown");
  });

  it("rule 2 and 3: a row with no criterion is unknown, and unknown stays in the denominator", () => {
    const rubric: Rubric = { schema: "bench.rubric/v1", area: "ts-sdk", rows: [row("A"), row("B"), row("C"), row("D")] };
    const score = scoreArea(rubric, [verdict("A", "pass"), verdict("B", "partial"), verdict("C", "unknown")], [real], policy, { withCriterion: new Set(["ts-sdk/A", "ts-sdk/B", "ts-sdk/C"]) });
    expect(score.missingCriteria).toEqual(["ts-sdk/D"]);
    expect(score.perRow["ts-sdk/D"]).toBe("unknown");
    expect(score.applicable).toBe(4);
    expect(score.score).toBeCloseTo((1 + 0.5) / 4);
  });

  it("not-applicable leaves the denominator", () => {
    const rubric: Rubric = { schema: "bench.rubric/v1", area: "ts-sdk", rows: [row("A"), row("B")] };
    const score = scoreArea(rubric, [verdict("A", "pass"), verdict("B", "not-applicable")], [real], policy, { withCriterion: new Set(["ts-sdk/A", "ts-sdk/B"]) });
    expect(score.applicable).toBe(1);
    expect(score.score).toBe(1);
    // rule 6: more than 20% not-applicable rows prints a warning
    expect(score.warnings.some((warning) => /not-applicable/.test(warning))).toBe(true);
  });

  it("rule 4: buyer-first needs ceil(0.9 x applicable) passes, and partial does not count", () => {
    expect(buyerFirstRequired(10, policy)).toBe(9);
    expect(buyerFirstRequired(9, policy)).toBe(9);
    expect(buyerFirstRequired(6, policy)).toBe(6);
    expect(buyerFirstRequired(5, policy)).toBe(5);
    expect(buyerFirstRequired(4, policy)).toBe(4);
    const rows = Array.from({ length: 10 }, (_, index) => row(`B${index}`, true));
    const all = new Set(rows.map((entry) => entry.id));
    const eightPassTwoPartial = rows.map((entry, index) => verdict(entry.id.split("/")[1]!, index < 8 ? "pass" : "partial"));
    const score = scoreArea({ schema: "bench.rubric/v1", area: "ts-sdk", rows }, eightPassTwoPartial, [real], policy, { withCriterion: all });
    expect(score.score).toBeCloseTo(0.9);
    expect(score.buyerFirst).toEqual({ pass: 8, applicable: 10, required: 9 });
    expect(score.grade).toBe("B");
    const ninePass = rows.map((entry, index) => verdict(entry.id.split("/")[1]!, index < 9 ? "pass" : "fail"));
    expect(scoreArea({ schema: "bench.rubric/v1", area: "ts-sdk", rows }, ninePass, [real], policy, { withCriterion: all }).grade).toBe("A");
  });

  it("rule 5: A needs a real subject; house fixtures alone give ungraded", () => {
    const rubric: Rubric = { schema: "bench.rubric/v1", area: "ts-sdk", rows: [row("A")] };
    const withCriterion = new Set(["ts-sdk/A"]);
    expect(scoreArea(rubric, [verdict("A", "pass", "s-2")], [fixture], policy, { withCriterion }).grade).toBe("ungraded");
    expect(scoreArea(rubric, [verdict("A", "pass")], [real], policy, { withCriterion }).grade).toBe("A");
    // A fixture can still fail a row that passes on the real subject.
    expect(scoreArea(rubric, [verdict("A", "pass"), verdict("A", "fail", "s-2")], [real, fixture], policy, { withCriterion }).perRow["ts-sdk/A"]).toBe("fail");
  });

  it("rule 7: bands B 0.75 (fitted once from calibration), C 0.40, D 0.20, F below; the policy is frozen", () => {
    const grade = (score: number) => gradeArea({ area: "ts-sdk", score, applicable: 10, buyerFirst: { pass: 0, applicable: 0, required: 0 } }, true, policy);
    expect(grade(0.9)).toBe("A");
    expect(grade(0.8)).toBe("B");
    expect(grade(0.75)).toBe("B");
    // cli and go-sdk regrades score 0.735 and 0.720 by this formula and were graded C+
    expect(grade(0.735)).toBe("C");
    expect(grade(0.48)).toBe("C");
    expect(grade(0.4)).toBe("C");
    expect(grade(0.2)).toBe("D");
    expect(grade(0.19)).toBe("F");
    expect(policy.a).toEqual({ minScore: 0.85, buyerFirstShare: 0.9 });
    expect(policy.frozen).toBe(true);
  });

  it("a filtered plan, or a row whose criterion was filtered out, is never graded", () => {
    const rubric: Rubric = { schema: "bench.rubric/v1", area: "ts-sdk", rows: [row("A"), row("B")] };
    const withCriterion = new Set(["ts-sdk/A", "ts-sdk/B"]);
    const score = scoreArea(rubric, [verdict("A", "pass")], [real], policy, { withCriterion, ran: new Set(["ts-sdk/A"]) });
    expect(score.notRun).toEqual(["ts-sdk/B"]);
    expect(score.grade).toBe("ungraded");
    expect(scoreArea(rubric, [verdict("A", "pass"), verdict("B", "pass")], [real], policy, { withCriterion, partialPlan: true }).grade).toBe("ungraded");
  });
});

// F1: frozen was a flag nothing read. A frozen policy must be the file the latest policy-freeze entry names.
describe("the policy freeze is enforced", () => {
  it("refuses a frozen policy.json whose sha256 is not the latest policy-freeze entry's", () => {
    const root = mkdtempSync(join(tmpdir(), "bench-policy-"));
    try {
      mkdirSync(join(root, "bench", "data"), { recursive: true });
      mkdirSync(join(root, "bench", "ledger"), { recursive: true });
      const text = readFileSync(join(process.cwd(), "bench", "data", "policy.json"), "utf8");
      writeFileSync(join(root, "bench", "data", "policy.json"), text);
      const ledger = (sha: string) => `${JSON.stringify({ kind: "genesis", seq: 0 })}\n${JSON.stringify({ kind: "policy-freeze", seq: 1, policySha256: sha })}\n`;
      writeFileSync(join(root, "bench", "ledger", "ledger.jsonl"), ledger(sha256(text)));
      expect(loadPolicy(root).frozen).toBe(true);
      const loosened = text.replace('"b": 0.75', '"b": 0.45');
      writeFileSync(join(root, "bench", "data", "policy.json"), loosened);
      expect(() => loadPolicy(root)).toThrow(/changed after the freeze/);
      writeFileSync(join(root, "bench", "ledger", "ledger.jsonl"), `${JSON.stringify({ kind: "genesis", seq: 0 })}\n`);
      expect(() => loadPolicy(root)).toThrow(/no policy-freeze entry/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
