/**
 * Report v2: the judged report as one static HTML file and as terminal text (design PR 10 section 4.12). Both draw
 * one view, so they cannot list different findings or word them differently. The HTML follows PR 2's rules and
 * reuses its style sheet (src/org/report/html.ts): system fonts, one accent color for links, no script, no remote
 * asset, no image, no animation, tables that scroll inside their own box at 375 px, and noindex. The private banner is
 * the first line. The score is printed only with showScore (decision D2); it is always in the JSON.
 */
import { escapeHtml } from "../../html-escape.js";
import type { Evidence } from "../../findings/index.js";
import { isHttpsLink } from "../facts.js";
import { repoLink } from "../repo-view.js";
import { githubPage, type OrgSurface } from "../types.js";
import type { JudgedFinding, MatrixColumn, NotJudged } from "../judged/types.js";
import { CSS, linked, meta } from "./html.js";
import {
  causeLine,
  completeLine,
  evidenceHeldLine,
  evidenceText,
  findingSentence,
  fixLines,
  JUDGED_KIND_TITLES,
  JUDGED_LABELS,
  measuredLine,
  notJudgedSentence,
  notYetReliableLine,
  OMISSION_GROUPS,
  omissionGroup,
  omittedLine,
  precisionLine,
  scoreLine,
  SIDE_TITLES,
  staleSentence,
} from "./judged-wording.js";
import type { JudgedReport } from "./model.js";
import { judgedSourceCount } from "./story.js";
import { reportView, type Cell } from "./view.js";
import { LABELS, SECTION_TITLES } from "./wording.js";

export interface PageOptions {
  /** Print the score under the header (decision D2). Off by default. */
  showScore?: boolean;
}

interface ShownItem {
  sentence: string;
  severity: string;
  cause?: string;
  stale?: { sentence: string; links: Cell[] };
  evidence: Cell[];
  precision: string;
  fix: string[];
}

interface ListGroup {
  title: string;
  items: Array<{ sentence: string; links: Cell[]; curl?: string }>;
}

/** Everything both renderers print, in page order. */
interface JudgedView {
  banner: string;
  title: string;
  header: Array<{ label: string; value: string }>;
  repositories: Cell[];
  references: string[];
  status: string[];
  score?: string;
  story: string;
  found: ReturnType<typeof reportView>;
  factGroups: ListGroup[];
  shown: Array<{ title: string; items: ShownItem[] }>;
  notRead: Array<{ title: string; lines: string[] }>;
  notYetReliable: string[];
  matrix: Array<{ title: string; columns: string[]; rows: string[][] }>;
  method: JudgedReport["method"];
  probes: string[][];
  corrections: string[][];
  footer: Array<{ label: string; value: string }>;
}

function cell(text: string, link?: string): Cell {
  return isHttpsLink(link) ? { text, link } : { text };
}

/** The inventory surface behind a matrix column or an evidence source ("sdk:node", "acme/acme-node"). */
function surfaceFinder(report: JudgedReport): (family: string, name: string) => OrgSurface | undefined {
  const surfaces = new Map<string, OrgSurface>();
  for (const family of report.facts.inventory.apis) for (const surface of family.surfaces) surfaces.set(`${family.id}\0${surface.id}`, surface);
  const columns = new Map<string, MatrixColumn>();
  for (const column of report.matrix.columns) {
    columns.set(`${column.family}\0${column.viewId}`, column);
    columns.set(`${column.family}\0${column.surface}`, column);
  }
  return (family, name) => surfaces.get(`${family}\0${columns.get(`${family}\0${name}`)?.surface ?? name}`);
}

function evidenceCell(row: Evidence, family: string, find: ReturnType<typeof surfaceFinder>): Cell {
  const text = `${row.source}: ${evidenceText(row)}`;
  if (row.file && /^https:\/\//i.test(row.file)) return cell(text, row.file);
  const surface = find(family, row.source);
  return surface?.repo.owner && row.file ? cell(text, repoLink(surface.repo, row.file, row.line)) : cell(text);
}

function shownItem(finding: JudgedFinding, find: ReturnType<typeof surfaceFinder>): ShownItem {
  const stale = finding.staleArtifact;
  return {
    sentence: findingSentence(finding),
    severity: finding.shownSeverity ?? finding.finding.severity,
    ...(finding.members?.length ? { cause: causeLine(finding.members.length) } : {}),
    ...(stale ? { stale: { sentence: staleSentence(stale), links: [cell(stale.what, stale.link), cell(stale.against.what, stale.against.link)].filter((row) => row.link) } } : {}),
    evidence: finding.finding.evidence.map((row) => evidenceCell(row, finding.family, find)),
    precision: precisionLine(finding.precision),
    fix: finding.fix ? fixLines(finding.fix) : [],
  };
}

function notReadBlocks(rows: readonly NotJudged[]): JudgedView["notRead"] {
  return (["source", "reader", "input"] as const).map((side) => ({ title: SIDE_TITLES[side], lines: [...new Set(rows.filter((row) => row.side === side).map(notJudgedSentence))] }));
}

function matrixTables(report: JudgedReport): JudgedView["matrix"] {
  const families = [...new Set(report.matrix.columns.map((column) => column.family))];
  return families.map((family) => {
    const columns = report.matrix.columns.filter((column) => column.family === family);
    const rows = report.matrix.rows
      .filter((row) => row.family === family)
      .map((row) => [
        `${row.verb} ${row.path}${row.deprecated ? " (deprecated)" : ""}`,
        ...columns.map((column) =>
          row.presentIn.includes(column.surface) ? JUDGED_LABELS.yes : row.missingIn.includes(column.surface) ? JUDGED_LABELS.lacks : row.notConfirmed.includes(column.surface) ? JUDGED_LABELS.notConfirmed : "",
        ),
      ]);
    const name = report.facts.inventory.apis.find((api) => api.id === family)?.name;
    return { title: `${LABELS.family}: ${name || report.facts.inventory.org}`, columns: ["Operation", ...columns.map((column) => column.label)], rows };
  });
}

/**
 * PR 2's surface table, with a fleet door folder ("local/<label>": no repository) shown as the folder it was read from.
 * PR 2's row builder links every surface to its GitHub repository; for a folder that link would be github.com//.
 */
function foundView(report: JudgedReport): ReturnType<typeof reportView> {
  const found = reportView(report.facts);
  return {
    ...found,
    families: found.families.map((family, index) => {
      const api = report.facts.inventory.apis[index];
      return {
        ...family,
        rows: family.rows.map((row, at) => {
          const surface = api?.surfaces[at];
          if (!surface || surface.repo.owner) return row;
          const source = report.matrix.columns.find((column) => column.family === api.id && column.surface === surface.id)?.source ?? "";
          return row.map((value, column) => (column === 3 ? { text: source } : value.link?.startsWith("https://github.com//") ? { text: value.text } : value));
        }),
      };
    }),
  };
}

/** The view both renderers draw. */
function judgedView(report: JudgedReport, options: PageOptions): JudgedView {
  const found = foundView(report);
  const find = surfaceFinder(report);
  const repositories = new Map<string, Cell>();
  for (const family of report.facts.inventory.apis) {
    for (const surface of family.surfaces) {
      if (!surface.repo.owner) continue;
      const name = `${surface.repo.owner}/${surface.repo.name}@${surface.repo.sha.slice(0, 7)}`;
      repositories.set(name, cell(name, surface.repo.sha ? `${githubPage(surface.repo.owner, surface.repo.name)}/tree/${surface.repo.sha}` : githubPage(surface.repo.owner, surface.repo.name)));
    }
  }
  for (const column of report.matrix.columns) if (column.kind !== "docs" && column.kind !== "spec" && !find(column.family, column.surface)?.repo.owner) repositories.set(`${column.label}\0${column.source}`, cell(`${column.label}: ${column.source}`));

  // PR 2's fact groups, unchanged, then the omission rows under their two headings.
  const factGroups: ListGroup[] = found.factGroups.map((group) => ({ title: group.title, items: group.facts }));
  const omitted = report.findings.filter((row) => row.disposition === "fact" && row.omission);
  for (const key of ["inNoSdk", "onPurpose"] as const) {
    const rows = omitted.filter((row) => omissionGroup(row.omission!.reason) === key);
    if (rows.length) factGroups.push({ title: OMISSION_GROUPS[key], items: rows.map((row) => ({ sentence: omittedLine(row), links: row.omission!.evidence.map((item) => evidenceCell(item, row.family, find)).filter((item) => item.link) })) });
  }

  const shown = new Map<string, ShownItem[]>();
  for (const row of report.findings.filter((finding) => finding.disposition === "shown")) shown.set(row.kind, [...(shown.get(row.kind) ?? []), shownItem(row, find)]);

  // Every candidate held back, so the page's count equals the JSON's: by the show rule per kind, then by the evidence check.
  const hiddenByKind = new Map<string, number>();
  const evidenceByKind = new Map<JudgedFinding["kind"], number>();
  for (const row of report.findings) {
    if (row.disposition !== "hidden") continue;
    if (row.hiddenBecause === "kind-not-reliable") hiddenByKind.set(row.kind, (hiddenByKind.get(row.kind) ?? 0) + 1);
    if (row.hiddenBecause === "evidence-incomplete") evidenceByKind.set(row.kind, (evidenceByKind.get(row.kind) ?? 0) + 1);
  }

  return {
    banner: JUDGED_LABELS.privateBanner,
    title: report.facts.inventory.org,
    header: [
      ...found.header,
      { label: JUDGED_LABELS.judgeVersion, value: String(report.tool.judgeVersion) },
      { label: JUDGED_LABELS.scoreAlgorithm, value: String(report.tool.scoreAlgorithm) },
      { label: JUDGED_LABELS.measured, value: measuredLine(report.score.measuredShare) },
      { label: JUDGED_LABELS.complete, value: report.limits.complete ? JUDGED_LABELS.yes : JUDGED_LABELS.no },
    ],
    repositories: [...repositories.values()],
    references: report.references.map((reference) => `${reference.family ? `${reference.family}: ` : ""}${reference.from.kind.replace(/-/g, " ")} ${reference.from.link}${reference.from.sha ? ` at ${reference.from.sha.slice(0, 7)}` : ""} (${reference.operations} operations${reference.deprecatedCount ? `, ${reference.deprecatedCount} marked deprecated` : ""})`),
    status: [completeLine(report.limits.complete, report.limits.stoppedBy, judgedSourceCount(report)), ...found.status.slice(1)],
    ...(options.showScore ? { score: scoreLine(report.score.value, report.score.measuredShare, report.score.nullBecause) } : {}),
    story: report.story.paragraph,
    found,
    factGroups,
    shown: [...shown.entries()].map(([kind, items]) => ({ title: JUDGED_KIND_TITLES[kind as keyof typeof JUDGED_KIND_TITLES], items })),
    notRead: notReadBlocks(report.notJudged),
    notYetReliable: [
      ...report.ledger.notYetReliable.map((row) => notYetReliableLine(row.kind, row.need, hiddenByKind.get(row.kind) ?? 0)),
      ...[...evidenceByKind.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([kind, count]) => evidenceHeldLine(kind, count)),
    ],
    matrix: matrixTables(report),
    method: report.method,
    probes: report.method.probes.map((probe) => [probe.question, probe.needs, probe.ran ? JUDGED_LABELS.ran : `${JUDGED_LABELS.notRan}: ${probe.why ?? ""}`.replace(/: $/, "")]),
    corrections: report.corrections.map((row) => [row.date, row.fingerprint ?? "", row.was, row.now, row.why, row.by ?? ""]),
    footer: [
      { label: JUDGED_LABELS.generated, value: `${report.generatedAt} by lockstep ${report.tool.version}` },
      { label: JUDGED_LABELS.digest, value: report.digest },
      ...found.footer.filter((row) => row.label === LABELS.command || row.label === LABELS.limits),
    ],
  };
}

// ------------------------------------------------------------------------------------------------
// HTML
// ------------------------------------------------------------------------------------------------

/** Three rules on top of PR 2's sheet, in its tokens: the banner, the story, and lists inside a finding. */
const PAGE_CSS = `
.private{margin:0 0 24px;padding:10px 12px;border:1px solid var(--seam);border-radius:8px;background:var(--wash);font-size:13px}
.story{font-size:17px;line-height:1.5;margin:0}
ul.lines{margin:4px 0 0;padding-left:18px;font-size:13px;color:var(--muted)}
`.trim();

const esc = escapeHtml;

function table(columns: readonly string[], rows: readonly string[][]): string {
  return [
    '<div class="scroll"><table>',
    `<thead><tr>${columns.map((name) => `<th scope="col">${esc(name)}</th>`).join("")}</tr></thead>`,
    `<tbody>${rows.map((row) => `<tr>${row.map((value) => `<td>${esc(value)}</td>`).join("")}</tr>`).join("")}</tbody>`,
    "</table></div>",
  ].join("");
}

function plainList(lines: readonly string[], empty?: string): string {
  if (!lines.length) return empty ? `<p>${esc(empty)}</p>` : "";
  return `<ul class="plain">${lines.map((line) => `<li>${esc(line)}</li>`).join("")}</ul>`;
}

export function renderJudgedHtml(report: JudgedReport, options: PageOptions = {}): string {
  const view = judgedView(report, options);
  const out: string[] = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex,nofollow">',
    '<meta name="referrer" content="no-referrer">',
    `<title>${esc(`${JUDGED_LABELS.eyebrow}: ${view.title}`)}</title>`,
    `<style>${CSS}\n${PAGE_CSS}</style>`,
    "</head>",
    "<body>",
    "<main>",
    `<p class="private" role="note">${esc(view.banner)}</p>`,
    "<header>",
    `<p class="eyebrow">${esc(JUDGED_LABELS.eyebrow)}</p>`,
    `<h1>${esc(view.title)}</h1>`,
    meta(view.header),
    ...(view.score ? [`<p class="status"><strong>${esc(JUDGED_LABELS.score)}</strong>: ${esc(view.score)}</p>`] : []),
    ...(view.references.length ? [`<h3>${esc(JUDGED_LABELS.references)}</h3>`, `<ul class="plain">${view.references.map((line) => `<li>${esc(line)}</li>`).join("")}</ul>`] : []),
    `<h3>${esc(JUDGED_LABELS.repositories)}</h3>`,
    `<ul class="plain">${view.repositories.map((row) => `<li>${linked(row)}</li>`).join("")}</ul>`,
    ...view.status.map((line) => `<p class="status">${esc(line)}</p>`),
    "</header>",
    `<section id="story"><h2>${esc(JUDGED_LABELS.story)}</h2><p class="story">${esc(view.story)}</p></section>`,
  ];

  out.push(`<section id="found"><h2>${esc(SECTION_TITLES.found)}</h2>`);
  if (view.found.emptyFound) out.push(`<p>${esc(view.found.emptyFound)}</p>`);
  for (const family of view.found.families) {
    out.push(`<h3>${esc(family.title)}</h3>`);
    if (family.rows.length) {
      out.push(
        '<div class="scroll"><table>',
        `<thead><tr>${LABELS.columns.map((name) => `<th scope="col">${esc(name)}</th>`).join("")}</tr></thead>`,
        `<tbody>${family.rows.map((row) => `<tr>${row.map((value) => `<td>${linked(value)}</td>`).join("")}</tr>`).join("")}</tbody>`,
        "</table></div>",
      );
    }
  }
  out.push("</section>");

  out.push(`<section id="facts"><h2>${esc(JUDGED_LABELS.facts)}</h2>`);
  if (!view.factGroups.length) out.push(`<p>${esc(LABELS.noFacts)}</p>`);
  for (const group of view.factGroups) {
    out.push(`<h3>${esc(group.title)}</h3>`, '<ol class="facts">');
    for (const fact of group.items) {
      out.push("<li>", `<p class="sentence">${esc(fact.sentence)}</p>`);
      if (fact.links.length) out.push(`<p class="check">${esc(SECTION_TITLES.check)}: ${fact.links.map(linked).join(" ")}</p>`);
      if (fact.curl) out.push(`<pre>${esc(fact.curl)}</pre>`);
      out.push("</li>");
    }
    out.push("</ol>");
  }
  if (view.found.hiddenFacts) out.push(`<p class="status">${esc(view.found.hiddenFacts)}</p>`);
  if (view.found.notCompared.length) out.push(`<details><summary>${esc(SECTION_TITLES.notCompared)}</summary>${plainList(view.found.notCompared)}</details>`);
  out.push("</section>");

  out.push(`<section id="fixes"><h2>${esc(JUDGED_LABELS.topFixes)}</h2>`);
  if (!view.shown.length) out.push(`<p>${esc(JUDGED_LABELS.noShown)}</p>`);
  for (const group of view.shown) {
    out.push(`<h3>${esc(group.title)}</h3>`, '<ol class="facts">');
    for (const item of group.items) {
      out.push("<li>", `<p class="sentence">${esc(item.sentence)}</p>`, `<p class="check">${esc(JUDGED_LABELS.severity)}: ${esc(item.severity)}. ${esc(item.precision)}</p>`);
      if (item.cause) out.push(`<p class="check">${esc(item.cause)}</p>`);
      if (item.stale) out.push(`<p class="check">${esc(JUDGED_LABELS.behind)}: ${esc(item.stale.sentence)} ${item.stale.links.map(linked).join(" ")}</p>`);
      if (item.evidence.length) out.push(`<p class="check">${esc(JUDGED_LABELS.evidence)}:</p><ul class="lines">${item.evidence.map((row) => `<li>${linked(row)}</li>`).join("")}</ul>`);
      if (item.fix.length) out.push(`<p class="check">${esc(JUDGED_LABELS.fix)}:</p>`, ...item.fix.map((line) => `<pre>${esc(line)}</pre>`));
      out.push("</li>");
    }
    out.push("</ol>");
  }
  out.push("</section>");

  out.push(`<section id="not-read"><h2>${esc(JUDGED_LABELS.notRead)}</h2>`);
  for (const block of view.notRead) out.push(`<h3>${esc(block.title)}</h3>`, plainList(block.lines, JUDGED_LABELS.nothing));
  out.push("</section>");

  out.push(`<section id="not-yet-reliable"><h2>${esc(JUDGED_LABELS.notYetReliable)}</h2><p class="status">${esc(JUDGED_LABELS.notYetReliableIntro)}</p>${plainList(view.notYetReliable, JUDGED_LABELS.nothing)}</section>`);

  out.push(`<section id="matrix"><h2>${esc(JUDGED_LABELS.matrix)}</h2>`);
  for (const family of view.matrix) out.push(`<details><summary>${esc(`${family.title}: ${JUDGED_LABELS.matrixSummary} (${family.rows.length})`)}</summary>${table(family.columns, family.rows)}</details>`);
  if (!view.matrix.length) out.push(`<p>${esc(JUDGED_LABELS.nothing)}</p>`);
  out.push("</section>");

  out.push(
    `<section id="method"><h2>${esc(JUDGED_LABELS.method)}</h2>`,
    `<h3>${esc(JUDGED_LABELS.probes)}</h3>`,
    table(["Question", "Needs", "Asked"], view.probes),
    `<h3>${esc(JUDGED_LABELS.showRule)}</h3>`,
    plainList(view.method.showRule),
    `<h3>${esc(JUDGED_LABELS.omissionRule)}</h3>`,
    plainList(view.method.omissionRule),
    `<h3>${esc(JUDGED_LABELS.scoreRule)}</h3>`,
    plainList(view.method.scoreRule),
    `<h3>${esc(JUDGED_LABELS.notReadRule)}</h3>`,
    plainList(view.method.notRead),
    `<h3>${esc(JUDGED_LABELS.limits)}</h3>`,
    plainList(view.method.limits),
    "</section>",
  );

  out.push(`<section id="corrections"><h2>${esc(JUDGED_LABELS.corrections)}</h2>`);
  out.push(view.corrections.length ? table(["Date", "Finding", "Was", "Now", "Why", "By"], view.corrections) : `<p>${esc(JUDGED_LABELS.noCorrections)}</p>`);
  out.push("</section>");

  out.push(`<footer><p class="eyebrow">${esc(JUDGED_LABELS.footer)}</p>${meta(view.footer)}</footer>`, "</main>", "</body>", "</html>", "");
  return out.join("\n");
}

// ------------------------------------------------------------------------------------------------
// Text
// ------------------------------------------------------------------------------------------------

function cellText(value: Cell): string {
  return value.link ? `${value.text} ${value.link}` : value.text;
}

export function renderJudgedText(report: JudgedReport, options: PageOptions = {}): string {
  const view = judgedView(report, options);
  const lines: string[] = [view.banner, "", `${JUDGED_LABELS.eyebrow}: ${view.title}`];
  for (const row of view.header) lines.push(`  ${row.label}: ${row.value}`);
  if (view.score) lines.push(`  ${JUDGED_LABELS.score}: ${view.score}`);
  if (view.references.length) {
    lines.push(`  ${JUDGED_LABELS.references}:`);
    for (const line of view.references) lines.push(`    ${line}`);
  }
  lines.push(`  ${JUDGED_LABELS.repositories}:`);
  for (const row of view.repositories) lines.push(`    ${cellText(row)}`);
  for (const line of view.status) lines.push(`  ${line}`);

  lines.push("", JUDGED_LABELS.story, `  ${view.story}`);

  lines.push("", SECTION_TITLES.found);
  if (view.found.emptyFound) lines.push(`  ${view.found.emptyFound}`);
  for (const family of view.found.families) {
    lines.push(`  ${family.title}`);
    for (const row of family.rows) lines.push(`    ${row[0]?.text ?? ""} (${row[1]?.text ?? ""}, ${row[2]?.text ?? ""}); ${row[3]?.text ?? ""}`);
  }

  lines.push("", JUDGED_LABELS.facts);
  if (!view.factGroups.length) lines.push(`  ${LABELS.noFacts}`);
  for (const group of view.factGroups) {
    lines.push(`  ${group.title}`);
    for (const fact of group.items) {
      lines.push(`    - ${fact.sentence}`);
      for (const link of fact.links) lines.push(`        ${link.link ?? link.text}`);
      if (fact.curl) lines.push(`        ${LABELS.curl}: ${fact.curl}`);
    }
  }
  if (view.found.hiddenFacts) lines.push(`  ${view.found.hiddenFacts}`);

  lines.push("", JUDGED_LABELS.topFixes);
  if (!view.shown.length) lines.push(`  ${JUDGED_LABELS.noShown}`);
  for (const group of view.shown) {
    lines.push(`  ${group.title}`);
    for (const item of group.items) {
      lines.push(`    - ${item.sentence}`, `      ${JUDGED_LABELS.severity}: ${item.severity}. ${item.precision}`);
      if (item.cause) lines.push(`      ${item.cause}`);
      if (item.stale) lines.push(`      ${JUDGED_LABELS.behind}: ${item.stale.sentence}`, ...item.stale.links.map((link) => `        ${link.link}`));
      if (item.evidence.length) lines.push(`      ${JUDGED_LABELS.evidence}:`, ...item.evidence.map((row) => `        ${cellText(row)}`));
      if (item.fix.length) lines.push(`      ${JUDGED_LABELS.fix}:`, ...item.fix.map((line) => `        ${line}`));
    }
  }

  lines.push("", JUDGED_LABELS.notRead);
  for (const block of view.notRead) {
    lines.push(`  ${block.title}`);
    if (!block.lines.length) lines.push(`    ${JUDGED_LABELS.nothing}`);
    for (const line of block.lines) lines.push(`    - ${line}`);
  }

  lines.push("", JUDGED_LABELS.notYetReliable, `  ${JUDGED_LABELS.notYetReliableIntro}`);
  if (!view.notYetReliable.length) lines.push(`  ${JUDGED_LABELS.nothing}`);
  for (const line of view.notYetReliable) lines.push(`  - ${line}`);

  lines.push("", JUDGED_LABELS.matrix);
  for (const family of view.matrix) lines.push(`  ${family.title}: ${family.rows.length} operations (the table is in the HTML report and the JSON).`);

  lines.push("", JUDGED_LABELS.method, `  ${JUDGED_LABELS.probes}:`);
  for (const [question, needs, asked] of view.probes) lines.push(`    - ${question} (${needs}; ${asked})`);
  for (const [title, rule] of [
    [JUDGED_LABELS.showRule, view.method.showRule],
    [JUDGED_LABELS.omissionRule, view.method.omissionRule],
    [JUDGED_LABELS.scoreRule, view.method.scoreRule],
    [JUDGED_LABELS.notReadRule, view.method.notRead],
    [JUDGED_LABELS.limits, view.method.limits],
  ] as const) {
    lines.push(`  ${title}:`);
    for (const line of rule) lines.push(`    - ${line}`);
  }

  lines.push("", JUDGED_LABELS.corrections);
  if (!view.corrections.length) lines.push(`  ${JUDGED_LABELS.noCorrections}`);
  for (const [date, fingerprint, was, now, why, by] of view.corrections) lines.push(`  - ${date}${fingerprint ? ` ${fingerprint}` : ""}: was "${was}", now "${now}". ${why}${by ? ` (${by})` : ""}`);

  lines.push("", JUDGED_LABELS.footer);
  for (const row of view.footer) lines.push(`  ${row.label}: ${row.value}`);
  return `${lines.join("\n")}\n`;
}
