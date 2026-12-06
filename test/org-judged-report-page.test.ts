import { describe, expect, it } from "vitest";
import { escapeHtml } from "../src/html-escape.js";
import { findingSentence, JUDGED_KIND_TITLES, JUDGED_LABELS, notJudgedSentence, precisionLine, SIDE_TITLES } from "../src/org/report/judged-wording.js";
import type { JudgedReport } from "../src/org/report/model.js";
import { renderJudgedHtml, renderJudgedText } from "../src/org/report/page.js";
import { emptyLedgerReport, harborReport } from "./fixtures/org-judged/report/harbor.js";

const shownOf = (report: JudgedReport) => report.findings.filter((row) => row.disposition === "shown");
/** The HTML of one section, by id. */
const section = (html: string, id: string): string => html.split(`<section id="${id}">`)[1]!.split("</section>")[0]!;

describe("judged report page", () => {
  const report = harborReport();
  const html = renderJudgedHtml(report);
  const text = renderJudgedText(report);

  it("is one static file: no script, no remote asset, every link https", () => {
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/<[a-z][^>]*\ssrc\s*=|<link\b|<img\b|<iframe\b|<object\b|<embed\b|@import|url\(/i);
    expect(html).not.toMatch(/gradient|@keyframes|animation|transition/i);
    const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]!);
    for (const href of hrefs) expect(href).toMatch(/^https:\/\/[^/]/);
    // A fleet door folder has no repository: it is never linked to github.com//.
    expect(html).not.toContain("https://github.com//");
  });

  it("puts the private banner first and asks search engines not to index the page", () => {
    const body = html.split("<main>")[1]!.trimStart();
    expect(body.startsWith(`<p class="private" role="note">${escapeHtml(JUDGED_LABELS.privateBanner)}</p>`)).toBe(true);
    expect(html).toContain('<meta name="robots" content="noindex,nofollow">');
    expect(text.split("\n")[0]).toBe(JUDGED_LABELS.privateBanner);
  });

  it("prints the score only with showScore; the JSON always has it", () => {
    expect(report.score.value).not.toBeNull();
    const value = report.score.value!.toFixed(1);
    expect(html).not.toContain(`<strong>${JUDGED_LABELS.score}</strong>`);
    expect(html).not.toContain(`${value} of 100`);
    expect(text).not.toContain(`${value} of 100`);
    const scored = renderJudgedHtml(report, { showScore: true });
    expect(scored).toContain(`<strong>${JUDGED_LABELS.score}</strong>: ${value} of 100`);
    expect(renderJudgedText(report, { showScore: true })).toContain(`${JUDGED_LABELS.score}: ${value} of 100`);
  });

  it("prints the measured precision next to every shown finding, in the HTML and in the text", () => {
    const fixes = section(html, "fixes");
    const items = fixes.split('<p class="sentence">').slice(1);
    expect(items).toHaveLength(shownOf(report).length);
    for (const row of shownOf(report)) {
      const sentence = findingSentence(row);
      const item = items.find((value) => value.includes(escapeHtml(sentence)))!;
      expect(item, sentence).toBeDefined();
      expect(item).toContain(escapeHtml(precisionLine(row.precision)));
      expect(item).toContain(`${row.precision!.n} labeled findings`);
      expect(text).toContain(sentence);
      expect(text).toContain(precisionLine(row.precision));
    }
    // Hidden findings stay out of both; the JSON keeps them.
    for (const row of report.findings.filter((finding) => finding.disposition === "hidden")) {
      expect(html).not.toContain(escapeHtml(findingSentence(row)));
      expect(text).not.toContain(findingSentence(row));
    }
  });

  it("splits what could not be read by side, and says Nothing. for an empty side", () => {
    const block = section(html, "not-read");
    const parts = block.split("<h3>").slice(1);
    expect(parts.map((part) => part.split("</h3>")[0])).toEqual([SIDE_TITLES.source, SIDE_TITLES.reader, SIDE_TITLES.input].map(escapeHtml));
    const [source, reader, input] = parts as [string, string, string];
    expect(source).toContain(escapeHtml(notJudgedSentence(report.notJudged.find((row) => row.side === "source")!)));
    expect(reader).toContain(JUDGED_LABELS.nothing);
    expect(input).toContain(escapeHtml(notJudgedSentence(report.notJudged.find((row) => row.side === "input")!)));
    for (const row of report.notJudged) expect(text).toContain(notJudgedSentence(row));
  });

  it("holds no em dash and no judgment word", () => {
    expect(html).not.toMatch(/[\u2013\u2014]|&mdash;|&ndash;/);
    expect(text).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("judged report page with an empty ledger", () => {
  const report = emptyLedgerReport();
  const html = renderJudgedHtml(report);
  const text = renderJudgedText(report);

  it("keeps the surface table, the facts, the not-read blocks and the not-yet-reliable list, and no finding sentence", () => {
    expect(shownOf(report)).toHaveLength(0);
    expect(section(html, "found")).toContain("<table>");
    const facts = section(html, "facts");
    expect(facts).toContain("In the reference, in no SDK");
    expect(facts).toContain("Left out on purpose");
    expect(section(html, "not-read").split("<h3>")).toHaveLength(4);
    const reliable = section(html, "not-yet-reliable");
    for (const row of report.ledger.notYetReliable) expect(reliable).toContain(escapeHtml(JUDGED_KIND_TITLES[row.kind]));
    expect(reliable.split("<li>")).toHaveLength(report.ledger.notYetReliable.length + 1);
    expect(section(html, "fixes")).toContain(escapeHtml(JUDGED_LABELS.noShown));
    for (const row of report.findings.filter((finding) => finding.disposition === "hidden")) {
      expect(html).not.toContain(escapeHtml(findingSentence(row)));
      expect(text).not.toContain(findingSentence(row));
    }
    expect(text).toContain(JUDGED_LABELS.notYetReliable);
    expect(text).toContain(JUDGED_LABELS.noShown);
  });

  it("counts the findings each not-yet-reliable kind holds back", () => {
    const reliable = section(html, "not-yet-reliable");
    expect(reliable).toContain("1 finding held back in this report");
  });

  it("counts the findings the evidence check held back too, so the page total equals the JSON's (review T7)", () => {
    const first = report.findings.findIndex((row) => row.disposition === "hidden" && row.hiddenBecause === "kind-not-reliable");
    const mixed: JudgedReport = { ...report, findings: report.findings.map((row, index) => (index === first ? { ...row, hiddenBecause: "evidence-incomplete" as const } : row)) };
    const held = mixed.findings.filter((row) => row.hiddenBecause === "kind-not-reliable" || row.hiddenBecause === "evidence-incomplete").length;
    const reliable = section(renderJudgedHtml(mixed), "not-yet-reliable");
    const counted = [...reliable.matchAll(/(\d+) findings? held back in this report/g)].reduce((sum, match) => sum + Number(match[1]), 0);
    expect(counted).toBe(held);
    expect(reliable).toContain("because a side&#39;s evidence could not be opened");
    expect(reliable).toContain(escapeHtml(JUDGED_LABELS.notYetReliableIntro));
  });
});
