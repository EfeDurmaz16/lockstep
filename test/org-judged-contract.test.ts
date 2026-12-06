// The seam between the judged tier and the bench that measures it. Bench may not import src/org (design PR 10
// decision 9), so it keeps its own reader of report.json and its own copy of the producer-to-judged kind table. These
// checks pin both copies to the src contract: a type that drifts fails the typecheck, a kind that drifts fails here.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEPRECATION_KINDS,
  ENDPOINT_KINDS,
  FACT_KINDS as BENCH_FACT_KINDS,
  HEADLINE_KINDS as BENCH_HEADLINE_KINDS,
  judgedLabelId,
  normalizeOperation,
  OTHER_KINDS as BENCH_OTHER_KINDS,
  PRODUCER_KINDS,
  type JudgedLabelFile,
  type JudgedReportDoc,
  type ReportFinding,
  type ReportFix,
  type ReportNotJudged,
} from "../bench/truth/tools/org-judged.js";
import type { FixPlan } from "../src/org/fix/plan.js";
import { judgedKindOfName, KINDS, type JudgedKind } from "../src/org/judged/kinds.js";
import type { JudgedFinding, NotJudged } from "../src/org/judged/types.js";
import type { JudgedReport } from "../src/org/report/model.js";

// Compile-time: what src writes must be readable as what bench reads. `false` here is a type error under tsc.
type Assignable<From, To> = [From] extends [To] ? true : false;
const contract: Array<true> = [
  true satisfies Assignable<JudgedReport, JudgedReportDoc>,
  true satisfies Assignable<JudgedFinding, ReportFinding>,
  true satisfies Assignable<NotJudged, ReportNotJudged>,
  true satisfies Assignable<FixPlan, ReportFix>,
  true satisfies Assignable<JudgedReport["story"]["template"], NonNullable<JudgedReportDoc["story"]>["template"]>,
  true satisfies Assignable<Extract<FixPlan, { kind: "wireRepro" }>["checkExit"], ReportFix["checkExit"]>,
];

const LABELS = join(import.meta.dirname, "..", "bench", "data", "labels");
const JUDGED_DIR = join(LABELS, "wire", "fleet", "judged");
const FOUNDER_SAMPLE = "founder-sample.json";
const kindsWhere = (keep: (row: (typeof KINDS)[number]) => boolean): string[] => KINDS.filter(keep).map((row) => row.kind).sort();

describe("judged report contract between src and bench", () => {
  it("is checked at compile time", () => {
    expect(contract.every(Boolean)).toBe(true);
  });

  it("names the same fourteen kinds, headline and fact basis alike", () => {
    expect([...BENCH_HEADLINE_KINDS].sort()).toEqual(kindsWhere((row) => row.headline));
    expect([...BENCH_OTHER_KINDS].sort()).toEqual(kindsWhere((row) => !row.headline));
    expect([...BENCH_FACT_KINDS].sort()).toEqual(kindsWhere((row) => row.basis === "fact"));
    const known = new Set<string>(KINDS.map((row) => row.kind));
    for (const kind of [...ENDPOINT_KINDS, ...DEPRECATION_KINDS]) expect(known.has(kind), kind).toBe(true);
  });

  it("maps every tool-wide producer kind to the judged kind src gives it, both ways", () => {
    for (const [producer, judged] of Object.entries(PRODUCER_KINDS)) expect(judgedKindOfName(producer), producer).toBe(judged);
    // Members bound to one tool (docs-check, audit-surface) are read from the report row's own kind, not this table.
    const toolWide = KINDS.flatMap((row) => row.members.filter((member) => member.tool === undefined && typeof member.kind === "string").map((member) => [member.kind as string, row.kind] as const));
    for (const [producer, judged] of toolWide) expect(PRODUCER_KINDS[producer], producer).toBe(judged);
  });

  it("keys every carried label by a producer kind of its file's judged kind, holes written {}", () => {
    // Beside the kind files sit the gate sets of design 7.4. five-orgs.json holds cases of one kind under its own id;
    // known-drift-artifacts.json and abstain-orgs.json hold no cases, and founder-sample.json holds rows that point at
    // labels in the other files. Any other file must be a kind file.
    const SETS_WITHOUT_CASES = new Set(["known-drift-artifacts.json", "abstain-orgs.json", FOUNDER_SAMPLE]);
    const files = readdirSync(JUDGED_DIR).filter((name) => name.endsWith(".json") && !SETS_WITHOUT_CASES.has(name));
    expect(files.length).toBeGreaterThan(0);
    for (const name of files) {
      const file = JSON.parse(readFileSync(join(JUDGED_DIR, name), "utf8")) as JudgedLabelFile & { judgedKind: JudgedKind };
      expect(KINDS.some((row) => row.kind === file.judgedKind), name).toBe(true);
      expect(file.id, name).toBe(name === "five-orgs.json" ? "wire/fleet/judged/five-orgs" : judgedLabelId(file.judgedKind));
      for (const row of file.cases.flatMap((entry) => entry.judged ?? [])) {
        const match = row.match as { kind: string; operationKey?: string };
        expect(judgedKindOfName(match.kind), `${name}: ${match.kind}`).toBe(file.judgedKind);
        expect(match.operationKey, `${name}: ${match.operationKey}`).toBe(normalizeOperation(match.operationKey));
      }
    }
  });

  it("points every founder sample row at a label row that exists", () => {
    // The founder signs these rows against the files they name (design 7.4); a row that names no label cannot be signed.
    const sample = JSON.parse(readFileSync(join(JUDGED_DIR, FOUNDER_SAMPLE), "utf8")) as { rows: SampleRow[]; flagged: SampleRow[] };
    const ids = new Map<string, Set<string>>();
    const idsOf = (file: string): Set<string> => {
      if (!ids.has(file)) {
        const doc = JSON.parse(readFileSync(join(JUDGED_DIR, file), "utf8")) as { cases?: Array<{ id: string }>; items?: Array<{ id: string }>; orgs?: Array<{ org: string }> };
        ids.set(file, new Set([...(doc.cases ?? []).map((row) => row.id), ...(doc.items ?? []).map((row) => row.id), ...(doc.orgs ?? []).map((row) => row.org)]));
      }
      return ids.get(file)!;
    };
    expect(sample.rows.length).toBeGreaterThan(0);
    for (const row of [...sample.rows, ...sample.flagged]) {
      expect(row.file === FOUNDER_SAMPLE, row.id).toBe(false);
      expect(idsOf(row.file).has(row.id), `${row.file}: ${row.id}`).toBe(true);
    }
  });
});

interface SampleRow {
  file: string;
  id: string;
}
