// Truth: the matcher, the scorer's arithmetic, the label lock, and the shipped precision table.
// The exported cell checked by hand: `body-field` at executed-wire is the oracle's "required field
// missing from the request body" on the local check runs (regrade/check-engine.md section 4): 9 on
// bodies check built itself (Clerk POST /saml_connections, Whop POST /payouts, 7 on Intercom), all
// false, and 1 true (Intercom POST /data_attributes, the model lost the fields). So n 10, defect 1,
// false 9, and the lower bound is the Wilson lower bound of 1 in 10.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadPrecision, precisionFor } from "../../src/findings/index.js";
import { wilson, wilsonLower } from "../../src/stats/index.js";
import { benchEnv, repoRoot } from "../core/paths.js";
import { exportPrecision, precisionJson } from "../truth/export.js";
import { labelsDir, verifyLock } from "../truth/lock.js";
import { matches } from "../truth/match.js";
import { LabelsLockError, runTruth } from "../truth/run.js";
import { scoreTool } from "../truth/score.js";
import type { LabelFile, ScoredFinding, TruthOutput } from "../truth/types.js";

const finding = (over: Partial<ScoredFinding> = {}): ScoredFinding => ({
  tool: "diff",
  code: "LS-IMPACT-FIELD-REMOVED",
  kind: "field-removed",
  blame: "spec",
  subject: "spec",
  operationKey: "GET /v1/widgets",
  anchors: ["at:schema.Widget.size"],
  severity: "high",
  evidenceClass: "declared",
  fingerprint: "lsf_0000000000000001",
  ...over,
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("matches", () => {
  it("an empty match matches nothing, and every given field must agree", () => {
    expect(matches(finding(), {})).toBe(false);
    expect(matches(finding(), { kind: "field-removed" })).toBe(true);
    expect(matches(finding(), { kind: "field-removed", severity: "medium" })).toBe(false);
    expect(matches(finding(), { anchor: "at:schema.Widget.size" })).toBe(true);
    expect(matches(finding(), { anchor: "at:schema.Widget.name" })).toBe(false);
  });
});

describe("scoreTool", () => {
  const file: LabelFile = {
    schema: "bench.labels/v1",
    id: "test/set",
    level: "wire",
    tool: "diff",
    source: "test",
    cases: [
      {
        id: "a",
        input: { kind: "spec-pair", ref: "a" },
        expect: [{ id: "a/1", match: { kind: "field-removed" }, class: "defect", severity: "high" }],
        judged: [
          { match: { fingerprint: "lsf_0000000000000001", severity: "high" }, class: "defect", kind: "field-removed", evidenceClass: "declared" },
          { match: { fingerprint: "lsf_0000000000000002" }, class: "false", kind: "enum-removed", evidenceClass: "declared" },
        ],
        provenance: "planted",
        labeledBy: "t",
        labeledAt: "2026-11-17",
      },
      { id: "b", input: { kind: "spec-pair", ref: "b" }, expect: [{ id: "b/1", match: { kind: "nullable" }, class: "defect" }], judged: [], provenance: "planted", labeledBy: "t", labeledAt: "2026-11-17" },
      { id: "c", input: { kind: "spec-pair", ref: "c" }, expect: [{ id: "c/1", match: { kind: "x" }, class: "true-not-defect" }], judged: [], provenance: "planted", labeledBy: "t", labeledAt: "2026-11-17" },
    ],
  };

  it("counts recall over expectations, precision on defect over judged findings, unjudged apart, and cases with no output as not run", () => {
    const outputs = new Map<string, TruthOutput>([
      ["a", { findings: [finding(), finding({ kind: "enum-removed", fingerprint: "lsf_0000000000000002" }), finding({ kind: "other", fingerprint: "lsf_0000000000000003" })] }],
      ["b", { caught: { "b/1": false } }],
    ]);
    const score = scoreTool(file, outputs);
    expect(score.basis).toBe("mixed");
    expect([score.ran, score.cases, score.notRun]).toEqual([2, 3, ["c"]]);
    expect([score.found, score.expected, score.foundDefect, score.expectedDefect]).toEqual([1, 2, 1, 2]);
    expect([score.severityRight, score.severityLabeled]).toEqual([1, 1]);
    expect([score.judgedShown, score.defect, score.trueNotDefect, score.false, score.unjudged]).toEqual([2, 1, 0, 1, 1]);
    expect(score.precisionDefect.lower).toBeCloseTo(wilson(1, 2).lower, 4);
    expect(score.byKind.map((cell) => [cell.kind, cell.n, cell.defect, cell.false])).toEqual([
      ["enum-removed", 1, 0, 1],
      ["field-removed", 1, 1, 0],
    ]);
    expect(score.byKind[1]!.lowerBound).toBeCloseTo(wilsonLower(1, 1), 4);
  });

  it("a judged label for one severity does not judge the same finding at another severity", () => {
    const score = scoreTool(file, new Map([["a", { findings: [finding({ severity: "medium" })] }]]));
    expect([score.judgedShown, score.unjudged]).toEqual([0, 1]);
  });
});

describe("the committed truth", () => {
  it("every label file matches labels.lock.json", () => {
    const check = verifyLock(labelsDir());
    expect({ changed: check.changed, added: check.added, removed: check.removed }).toEqual({ changed: [], added: [], removed: [] });
    expect(check.ok).toBe(true);
  });

  it("a changed label file is refused before anything is scored", async () => {
    const root = mkdtempSync(join(tmpdir(), "bench-truth-"));
    dirs.push(root);
    cpSync(labelsDir(), join(root, "bench", "data", "labels"), { recursive: true });
    const path = join(root, "bench", "data", "labels", "wire", "change-impact", "observe.json");
    writeFileSync(path, readFileSync(path, "utf8").replace('"observedFailures": 7', '"observedFailures": 9'));
    expect(verifyLock(join(root, "bench", "data", "labels")).changed).toEqual(["wire/change-impact/observe.json"]);
    await expect(runTruth("all", { ...benchEnv(), repoRoot: root }, "recorded")).rejects.toBeInstanceOf(LabelsLockError);
  });

  it("recorded mode reproduces the regrade's own numbers", async () => {
    const run = await runTruth("all", benchEnv(), "recorded");
    const score = (dataset: string, tool: string) => run.scores.find((row) => row.dataset === dataset && row.tool === tool)!;
    // regrade/change-impact.md section 3: diff detects 24 of 40 singles, oasdiff 39 of 40.
    expect([score("wire/change-impact/singles", "diff").found, score("wire/change-impact/singles", "oasdiff").found]).toEqual([24, 39]);
    // regrade/check-engine.md 3a to 3c: 11 of the 20 kit mutants killed, plus the C1 control.
    expect(score("wire/check-engine/mutants", "check").found).toBe(12);
    // regrade/published-sdk-audit.md: 3 real npm findings, 3 real PyPI findings, 2 on the reviewed inputs.
    expect(score("wire/published-audit/findings", "audit").defect).toBe(8);
    // Every labeled fleet finding is found in its recorded run: 80 from the regrade fleets, 120 from the corpus hand checks.
    const fleet = score("wire/fleet/findings", "fleet");
    expect([fleet.judgedShown, fleet.defect + fleet.trueNotDefect + fleet.false]).toEqual([200, 200]);
  });

  it("src/data/precision.json is the export of the committed labels, byte for byte, and a cell checked by hand holds", async () => {
    const run = await runTruth("all", benchEnv(), "recorded");
    const table = exportPrecision(run.scores, run.corpusHash, run.date);
    expect(precisionJson(table)).toBe(readFileSync(join(repoRoot(), "src", "data", "precision.json"), "utf8"));
    // The newest labeledAt: surface/change-impact/compile-breaks.json after its surface-v2 relabel (ledger seq 544).
    expect(table.date).toBe("2026-11-26");
    const loaded = loadPrecision(repoRoot());
    expect(loaded.corpusHash).toBe(run.corpusHash);
    expect(precisionFor(loaded, "body-field", "executed-wire")).toEqual({ kind: "body-field", evidenceClass: "executed-wire", n: 10, defect: 1, trueNotDefect: 0, false: 9, lowerBound: Math.round(wilsonLower(1, 10) * 10_000) / 10_000 });
    expect(loaded.cells.some((cell) => cell.kind === "adapt-mapping")).toBe(false);
  });
});
