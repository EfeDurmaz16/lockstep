// The one paragraph at the top of the judged report (design PR 10 sections 3.10 and 4.12): what an owner would want
// to hear first, built only from shown findings and facts, each sentence traceable to a fingerprint or a fact kind.
// The sentences are fixed templates in judged-wording.ts; this file only counts. Every number in the paragraph is a
// count over the report's own lists, and test/org-judged-report-story.test.ts recomputes each one from the JSON.
import type { JudgedKind } from "../judged/kinds.js";
import { isHeldBack } from "../judged/order.js";
import type { JudgedFinding } from "../judged/types.js";
import type { JudgedReport } from "./model.js";
import { storyConcentrated, storyDeprecation, storyInputLag, storyNothingShown, storyTooLittle } from "./judged-wording.js";

/**
 * The five fixed templates of design 4.12, in the order they are tried: 1 an input-lag head, 2 a deprecation with
 * callers, 3 shown findings concentrated in one surface, 4 nothing shown with at least 60 percent measured, 5 too
 * little could be read. Gate G10-08 reads which one was chosen.
 */
export type StoryTemplate = 1 | 2 | 3 | 4 | 5;

export interface Story {
  /** The template the paragraph was filled from. */
  template: StoryTemplate;
  paragraph: string;
  /** Fingerprints and fact kinds the paragraph rests on. */
  basedOn: string[];
}

/** What the story reads. Design 3.10 lists facts, findings, notJudged, checks and references; score and matrix are added (deviation) so templates 4 and 5 count from the stored score and matrix instead of recomputing them. */
export type StoryInput = Pick<JudgedReport, "facts" | "findings" | "notJudged" | "checks" | "references" | "score" | "matrix">;

const INPUT_LAG: readonly JudgedKind[] = ["api-version-lag", "generator-input-lag"];

const distinct = (values: Iterable<string>): string[] => [...new Set(values)].sort();

/** The SDK surfaces of one family, as the inventory lists them. */
export function familySdks(report: Pick<JudgedReport, "facts">, family: string): number {
  return report.facts.inventory.apis.find((api) => api.id === family)?.surfaces.filter((surface) => surface.kind === "sdk").length ?? 0;
}

/** How many of the report's sources were read and judged, against the surface index: the story and the page's status line both say it. */
export function judgedSourceCount(report: Pick<JudgedReport, "facts" | "matrix">): { judged: number; sources: number } {
  return { judged: report.facts.surfaces.filter((id) => report.matrix.columns.some((column) => column.surface === id && column.judged)).length, sources: report.facts.surfaces.length };
}

/** The operations an input-lag head's surface lacks: endpoint findings on it that are shown or grouped under the head. */
export function lacksUnder(report: Pick<JudgedReport, "findings">, head: JudgedFinding): string[] {
  const rows = report.findings.filter(
    (row) =>
      row.kind === "endpoint-missing-in-sdk" &&
      row.family === head.family &&
      row.surface === head.surface &&
      (row.disposition === "shown" || (row.hiddenBecause === "grouped-under-cause" && row.cause === head.finding.fingerprint)),
  );
  return rows.map((row) => row.finding.fingerprint);
}

/** Where a family's deprecations come from, as the story names it. */
function deprecationSource(report: StoryInput, family: string, rows: readonly JudgedFinding[]): "spec" | "docs" | "api" | "reference" {
  if (rows.every((row) => row.finding.kind === "endpoint-deprecated-live")) return "api";
  const from = report.references.find((reference) => reference.family === family)?.from.kind;
  if (from === "user-docs" || from === "org-docs") return "docs";
  if (from === "user-spec" || from === "org-spec" || from === "embedded-spec") return "spec";
  return "reference";
}

export function buildStory(report: StoryInput): Story {
  const shown = report.findings.filter((row) => row.disposition === "shown");

  // 1. An input-lag head: one SDK is generated from an older description of the API than its siblings.
  const head = shown.find((row) => INPUT_LAG.includes(row.kind));
  if (head) {
    const sdks = familySdks(report, head.family);
    const behind = distinct(shown.filter((row) => row.family === head.family && INPUT_LAG.includes(row.kind)).map((row) => row.surface));
    if (sdks >= 1) {
      const lacks = lacksUnder(report, head);
      const keys = distinct(report.findings.filter((row) => lacks.includes(row.finding.fingerprint)).map((row) => row.finding.operationKey ?? row.finding.fingerprint));
      return {
        template: 1,
        paragraph: storyInputLag({ sdks, same: Math.max(0, sdks - behind.length), surface: head.surface, ...(head.staleArtifact?.what ? { what: head.staleArtifact.what } : {}), lacks: keys.length }),
        basedOn: distinct([head.finding.fingerprint, ...lacks]),
      };
    }
  }

  // 2. A deprecation with callers, with or without a spec.
  const deprecated = shown.filter((row) => row.kind === "deprecated-still-shipped");
  if (deprecated.length) {
    const family = deprecated[0]!.family;
    const rows = deprecated.filter((row) => row.family === family);
    const operations = distinct(rows.map((row) => row.finding.operationKey ?? row.finding.fingerprint));
    const callers = distinct(rows.map((row) => row.surface)).length;
    return {
      template: 2,
      paragraph: storyDeprecation({ source: deprecationSource(report, family, rows), operations, callers, sdks: Math.max(familySdks(report, family), callers) }),
      basedOn: distinct(rows.map((row) => row.finding.fingerprint)),
    };
  }

  // 3. Shown findings: how many, and the surface that holds the most.
  if (shown.length) {
    const bySurface = new Map<string, number>();
    for (const row of shown) bySurface.set(row.surface, (bySurface.get(row.surface) ?? 0) + 1);
    const [top, inTop] = [...bySurface.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))[0]!;
    return { template: 3, paragraph: storyConcentrated({ shown: shown.length, surfaces: bySurface.size, top, inTop }), basedOn: distinct(shown.map((row) => row.finding.fingerprint)) };
  }

  // Candidates the show rule or the evidence check held back: templates 4 and 5 say they exist (review T3).
  const held = report.findings.filter(isHeldBack).length;

  // 4. Nothing shown, the score measured (at least 60 percent of the weight), and at least one SDK judged.
  const judgedSdks = report.matrix.columns.filter((column) => column.kind === "sdk" && column.judged).length;
  if (report.score.value !== null && judgedSdks > 0 && report.matrix.rows.length > 0) {
    return { template: 4, paragraph: storyNothingShown({ operations: report.matrix.rows.length, sdks: judgedSdks, held }), basedOn: [] };
  }

  // 5. Too little could be read.
  const { judged: read, sources } = judgedSourceCount(report);
  return { template: 5, paragraph: storyTooLittle({ read, sources, held }), basedOn: distinct(report.notJudged.map((row) => `not-judged:${row.code}`)) };
}
