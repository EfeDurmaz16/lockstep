import { describe, expect, it } from "vitest";
import { deriveFacts, FACT_KINDS, NOT_COMPARED_REASONS } from "../src/org/facts.js";
import { buildFactsReport, toJson } from "../src/org/report/facts.js";
import { renderFactsHtml } from "../src/org/report/html.js";
import { renderFactsText } from "../src/org/report/text.js";
import { factSentence, FORBIDDEN_WORDS, forbiddenWordIn, KIND_TITLES, LABELS, notComparedSentence, REPORT_NOTES, SECTION_TITLES, completeLine, probeLine, hiddenFactsLine, skippedSummary, limitsLine } from "../src/org/report/wording.js";
import { fixture, PROBE } from "./fixtures/org/facts/inventory.js";

describe("org report", () => {
  const inventory = fixture();
  const derived = deriveFacts(inventory, { probe: PROBE });
  const report = buildFactsReport(inventory, derived, { probe: PROBE, version: "0.3.0", now: new Date("2026-11-18T00:00:00Z"), command: "lockstep org acme --probe" });
  const html = renderFactsHtml(report);
  const text = renderFactsText(report);
  const shown = report.facts.filter((fact) => fact.shown);

  it("is one static file: no script, no remote asset, every URL an evidence or table link over https", () => {
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/<[a-z][^>]*\ssrc\s*=|<link\b|<img\b|<iframe\b|<object\b|<embed\b|@import|url\(/i);
    expect(html).not.toMatch(/gradient|@keyframes|animation|transition/i);
    expect(html).not.toContain("<img src=x>");
    const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]!);
    expect(hrefs.length).toBeGreaterThan(10);
    for (const href of hrefs) expect(href).toMatch(/^https:\/\//);
    // Every evidence link of every shown fact is a link a person can click.
    const linked = new Set(hrefs.map((href) => href.replace(/&amp;/g, "&")));
    for (const fact of shown) for (const row of fact.finding.evidence) expect(linked.has(row.file!)).toBe(true);
  });

  it("gives every shown fact two links, in the HTML and in the text", () => {
    const items = html.split('<ol class="facts">').slice(1).flatMap((block) => block.split("</ol>")[0]!.split("<li>").slice(1));
    expect(items).toHaveLength(shown.length);
    for (const item of items) expect((item.match(/<a href=/g) ?? []).length).toBeGreaterThanOrEqual(2);
    for (const fact of shown) {
      const sentence = factSentence(fact);
      expect(text).toContain(sentence);
      expect(html).toContain(sentence.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"));
    }
    for (const fact of report.facts.filter((row) => !row.shown)) expect(text).not.toContain(factSentence(fact));
  });

  it("holds no judgment word in any sentence it can print", () => {
    const sentences = [
      ...report.facts.map(factSentence),
      ...derived.notCompared.map(notComparedSentence),
      ...NOT_COMPARED_REASONS.flatMap((reason) => FACT_KINDS.map((what) => notComparedSentence({ family: "", surfaces: ["acme/a"], what, reason, detail: "request failed with a broken pipe" }))),
      ...REPORT_NOTES,
      ...Object.values(KIND_TITLES),
      ...Object.values(SECTION_TITLES),
      ...Object.values(LABELS).flat(),
      completeLine(true, undefined),
      completeLine(false, "rate-limit"),
      completeLine(false, undefined, 2),
      probeLine(undefined),
      probeLine({ sent: 25, baseUrl: "https://api.acme.test", stoppedBy: "budget" }),
      hiddenFactsLine(2),
      skippedSummary(3),
      limitsLine(inventory.limits),
    ];
    for (const sentence of sentences) expect(forbiddenWordIn(sentence), sentence).toBeUndefined();
    expect(forbiddenWordIn("the build failed")).toBe("fail");
    expect(text).not.toMatch(/\u2014/);
    expect(html).not.toMatch(/\u2014/);
  });

  it("orders shown facts first and serializes the same bytes twice, with sorted keys", () => {
    expect(report.facts.findIndex((fact) => !fact.shown)).toBe(shown.length);
    expect(report.surfaces).toContain("acme/acme-node");
    const json = toJson(report);
    expect(toJson(JSON.parse(json))).toBe(json);
    expect(json.endsWith("}\n")).toBe(true);
    const keys = Object.keys(JSON.parse(json) as object);
    expect(keys).toEqual([...keys].sort());
  });

  it("lists the six sections in order", () => {
    const order = [LABELS.eyebrow, SECTION_TITLES.found, SECTION_TITLES.facts, SECTION_TITLES.notCompared, SECTION_TITLES.notes, SECTION_TITLES.footer];
    for (const rendered of [html, text]) {
      const at = order.map((title) => rendered.indexOf(title));
      expect(at.every((index) => index >= 0)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
    }
  });

  it("has one sentence for every fact kind and every reason a comparison was not made", () => {
    expect(new Set(report.facts.map((fact) => fact.kind))).toEqual(new Set(FACT_KINDS));
    for (const kind of FACT_KINDS) expect(KIND_TITLES[kind], kind).toMatch(/\S/);
    for (const fact of report.facts) expect(factSentence(fact), fact.kind).toMatch(/^\S.*\.$/);
    for (const reason of NOT_COMPARED_REASONS) {
      const sentence = notComparedSentence({ family: "", surfaces: ["acme/a", "acme/b"], what: "manifest-endpoint-gap", reason, detail: "the detail" });
      expect(sentence, reason).toMatch(/^[A-Z].*\.$/);
    }
  });
});

describe("text from outside the report", () => {
  // Names (repositories, packages, files, versions, URLs) are shown as they are. Free text read from outside (a README
  // line, a repository description, an error, a probe answer, how a login was found) is shown only when it holds no
  // judgment word; otherwise the report points to the JSON, which keeps the text as it was read.
  const inventory = fixture();
  const family = inventory.apis[0]!;
  family.surfaces.push(
    { ...family.surfaces[4]!, id: "acme/acme-php", repo: { ...family.surfaces[4]!.repo, name: "acme-php" }, archived: false, provenance: "deprecated", because: [{ rule: "provenance:deprecated-readme", file: "README.md", line: 2, text: "This SDK is outdated and abandoned, use acme-node." }], package: { system: "packagist", name: "acme/acme-php", manifest: "composer.json" }, registry: { ...family.surfaces[4]!.registry!, ref: { system: "packagist", name: "acme/acme-php" }, sourceRepo: { url: "https://github.com/acme/acme-php" } } },
    { ...family.surfaces[4]!, id: "acme/acme-dart", repo: { ...family.surfaces[4]!.repo, name: "acme-dart" }, archived: false, provenance: "deprecated", because: [{ rule: "provenance:deprecated-description", file: "https://github.com/acme/acme-dart", text: "Deprecated: poor support, see acme-node" }], package: { system: "npm", name: "acme-dart", manifest: "package.json" }, registry: { ...family.surfaces[4]!.registry!, ref: { system: "npm", name: "acme-dart" }, sourceRepo: { url: "https://github.com/acme/acme-dart" } } },
  );
  family.surfaces[2]!.manifestFailures = [{ kind: "stats", path: ".stats.yml", error: "read failed: broken pipe" }];
  family.surfaces[3]!.registry = { ...family.surfaces[3]!.registry!, status: "unknown", detail: "deps.dev answered 502 Bad Gateway" };
  inventory.skipped.push({ repo: "acme/acme-old", reason: "unreadable", detail: "fetch failed (a network error; a second run may read it)" });
  inventory.via = [{ login: "acme", how: "a poor match on the domain", url: "https://github.com/acme" }];
  inventory.limits = { ...inventory.limits, complete: false, networkErrors: 1 };
  const probe = {
    ...PROBE,
    observations: [
      { ...PROBE.observations[0]!, text: "This endpoint is deprecated because it was broken.", replacement: "the bad old folders endpoint" },
      { ...PROBE.observations[0]!, operationKey: "GET /user/labels", url: "https://api.acme.test/user/labels", status: 200, signal: "deprecation-header" as const, text: "Deprecation: wrong client", replacement: undefined },
    ],
  };
  const derived = deriveFacts(inventory, { probe });
  const report = buildFactsReport(inventory, derived, { probe, version: "0.3.0", now: new Date("2026-11-18T00:00:00Z"), command: "lockstep org acme --probe" });
  const visible = (html: string): string => html.replace(/<style>[\s\S]*?<\/style>/, " ").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/g, " ");

  it("prints no judgment word in the HTML or the text, and keeps every outside text in the JSON", () => {
    const html = visible(renderFactsHtml(report));
    const text = renderFactsText(report);
    for (const [name, rendered] of [
      ["html", html],
      ["text", text],
    ] as const) {
      for (const word of FORBIDDEN_WORDS) expect(rendered.toLowerCase().split(/[^a-z]+/).filter((token) => token.startsWith(word)), `${name}: ${word}`).toEqual([]);
      expect(forbiddenWordIn(rendered), name).toBeUndefined();
    }
    const json = toJson(report);
    for (const raw of ["outdated and abandoned", "poor support", "broken pipe", "502 Bad Gateway", "fetch failed", "a poor match", "because it was broken", "the bad old folders endpoint", "wrong client"]) expect(json, raw).toContain(raw);
  });

  it("still states the facts, with a neutral word where the outside text was", () => {
    const text = renderFactsText(report);
    // A quote is the outside text or a part of it, never a word that is not there: the README line holds no
    // deprecation phrase that can be quoted, and the description's "Deprecated" is quoted as it is written.
    expect(text).toContain("The README of acme/acme-php has a deprecation notice (line 2); its text is in the JSON report");
    expect(text).toContain('The GitHub description of acme/acme-dart says "Deprecated"');
    expect(text).toContain('answered 400 with a body that says "deprecated". The answer points to another endpoint.');
    expect(text).toContain("answered 200 with a Deprecation header.");
    expect(text).toContain("An answer key of acme/acme-node could not be read (see the JSON report).");
  });
});
