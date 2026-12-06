import { describe, expect, it } from "vitest";
import type { JudgedReport } from "../src/org/report/model.js";
import { toJudgedJson } from "../src/org/report/model.js";
import { buildStory } from "../src/org/report/story.js";
import { deprecationReport, emptyLedgerReport, harborReport, inputLagReport, tooLittleReport } from "./fixtures/org-judged/report/harbor.js";

/** The report as a reader of report.json has it: every count below is taken from this, not from the builder. */
const fromJson = (report: JudgedReport): JudgedReport => JSON.parse(toJudgedJson(report)) as JudgedReport;
const numbers = (text: string): number[] => [...text.matchAll(/(?<![\w./{])\d+(?![\w/}])/g)].map((match) => Number(match[0]));
const shownOf = (report: JudgedReport) => report.findings.filter((row) => row.disposition === "shown");
const sdksOf = (report: JudgedReport, family = "") => report.facts.inventory.apis.find((api) => api.id === family)!.surfaces.filter((row) => row.kind === "sdk").length;

describe("judged report story", () => {
  it("template 1: an input-lag head, with the SDK count and the operations it lacks", () => {
    const report = fromJson(inputLagReport());
    expect(report.story.template).toBe(1);
    const head = shownOf(report).find((row) => row.kind === "api-version-lag")!;
    const lacks = report.findings.filter((row) => row.kind === "endpoint-missing-in-sdk" && row.cause === head.finding.fingerprint).length;
    const sdks = sdksOf(report);
    const behind = new Set(shownOf(report).filter((row) => row.kind === "api-version-lag" || row.kind === "generator-input-lag").map((row) => row.surface)).size;
    // The quoted artifact ("built from API version 2026-01-01") holds numbers of its own; the counts are the rest.
    expect(report.story.paragraph).toContain(head.staleArtifact!.what);
    expect(numbers(report.story.paragraph.replace(head.staleArtifact!.what, ""))).toEqual([sdks, sdks - behind, lacks]);
    expect(report.story.paragraph).toContain("node");
    expect(report.story.basedOn).toContain(head.finding.fingerprint);
  });

  it("template 2: a deprecation the docs mark, with no spec, and the SDKs that still call it", () => {
    const report = fromJson(deprecationReport());
    expect(report.story.template).toBe(2);
    expect(report.references[0]!.from.kind).toBe("user-docs");
    const rows = shownOf(report).filter((row) => row.kind === "deprecated-still-shipped");
    const operations = new Set(rows.map((row) => row.finding.operationKey)).size;
    const callers = new Set(rows.map((row) => row.surface)).size;
    expect(numbers(report.story.paragraph)).toEqual([operations, callers, Math.max(sdksOf(report), callers)]);
    expect(report.story.paragraph).toMatch(/^The docs mark 1 operation as deprecated, and 2 of 3 SDKs still call it: GET \/v1\/orders\/\{id\}\.$/);
    expect(report.story.basedOn).toEqual(rows.map((row) => row.finding.fingerprint).sort());
  });

  it("template 3: shown findings, and the surface that holds the most", () => {
    const report = fromJson(harborReport());
    expect(report.story.template).toBe(3);
    const rows = shownOf(report);
    const surfaces = new Set(rows.map((row) => row.surface));
    expect(numbers(report.story.paragraph)).toEqual([rows.length]);
    expect(surfaces.size).toBe(1);
    expect(report.story.paragraph).toBe(`We found ${rows.length} differences we can state with measured confidence, all in node.`);
  });

  it("template 4: nothing shown with the score measured", () => {
    const report = fromJson(emptyLedgerReport());
    expect(report.story.template).toBe(4);
    expect(report.score.value).not.toBeNull();
    const sdks = report.matrix.columns.filter((column) => column.kind === "sdk" && column.judged).length;
    // The candidates the show rule held back are counted too, so "no difference" never reads as agreement (review T3).
    const held = report.findings.filter((row) => row.disposition === "hidden" && (row.hiddenBecause === "kind-not-reliable" || row.hiddenBecause === "evidence-incomplete")).length;
    expect(held).toBeGreaterThan(0);
    expect(numbers(report.story.paragraph)).toEqual([report.matrix.rows.length, sdks, held]);
    expect(report.story.paragraph).toMatch(/so this report does not say the surfaces agree/);
    expect(report.story.basedOn).toEqual([]);
  });

  it("template 5: too little read, counted from the matrix columns and the surface index", () => {
    const report = fromJson(tooLittleReport());
    expect(report.story.template).toBe(5);
    expect(report.score.value).toBeNull();
    const read = report.facts.surfaces.filter((id) => report.matrix.columns.some((column) => column.surface === id && column.judged)).length;
    const held = report.findings.filter((row) => row.disposition === "hidden" && (row.hiddenBecause === "kind-not-reliable" || row.hiddenBecause === "evidence-incomplete")).length;
    expect(numbers(report.story.paragraph)).toEqual(held ? [read, report.facts.surfaces.length, held] : [read, report.facts.surfaces.length]);
    expect(report.story.basedOn).toEqual(["not-judged:dynamic-dispatch", "not-judged:unsupported-language"]);
  });

  it("template 5 never says the report states no difference while candidates are held back (review T3)", () => {
    const empty = fromJson(emptyLedgerReport());
    const story = buildStory({ ...empty, score: { ...empty.score, value: null } });
    expect(story.template).toBe(5);
    expect(story.paragraph).not.toMatch(/states no difference/);
    expect(story.paragraph).toMatch(/held back/);
  });

  it("is the same paragraph when rebuilt from the JSON", () => {
    for (const report of [harborReport(), inputLagReport(), deprecationReport(), emptyLedgerReport(), tooLittleReport()]) {
      expect(buildStory(fromJson(report))).toEqual(report.story);
    }
  });
});
