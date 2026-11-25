/**
 * The facts report as terminal text: the same view and the same sentences as the HTML file, links written out.
 */
import type { OrgFactsReport } from "./facts.js";
import { LABELS, SECTION_TITLES } from "./wording.js";
import { reportView, type Cell } from "./view.js";

function plainCell(value: Cell): string {
  return value.text;
}

export function renderFactsText(report: OrgFactsReport): string {
  const view = reportView(report);
  const lines: string[] = [];
  lines.push(`${LABELS.eyebrow}: ${view.title}`);
  for (const row of view.header) lines.push(`  ${row.label}: ${row.value}`);
  lines.push(`  ${LABELS.logins}:`);
  for (const row of view.logins) lines.push(`    ${row.text}`);
  for (const line of view.status) lines.push(`  ${line}`);

  lines.push("", SECTION_TITLES.found);
  if (view.emptyFound) lines.push(`  ${view.emptyFound}`);
  for (const family of view.families) {
    lines.push(`  ${family.title}`);
    for (const row of family.rows) {
      const [surface, kind, language, repo, pkg, version, published, built, provenance] = row.map(plainCell);
      lines.push(`    ${surface} (${kind}, ${language})`);
      lines.push(`      ${repo}; ${pkg}${version ? ` ${version}` : ""}${published ? `, ${published}` : ""}; ${built}; ${provenance}`);
    }
    if (family.specs.length) {
      lines.push(`    ${LABELS.specs}:`);
      for (const spec of family.specs) lines.push(`      ${spec.text}${spec.link ? ` ${spec.link}` : ""}`);
    }
  }
  if (view.skipped.length) lines.push(`  ${view.skippedTitle}: see the JSON report or facts.html.`);

  lines.push("", SECTION_TITLES.facts);
  if (view.emptyFacts) lines.push(`  ${view.emptyFacts}`);
  for (const group of view.factGroups) {
    lines.push(`  ${group.title}`);
    for (const fact of group.facts) {
      lines.push(`    - ${fact.sentence}`);
      lines.push(`      ${SECTION_TITLES.check}:`);
      for (const link of fact.links) lines.push(`        ${link.link}`);
      if (fact.curl) lines.push(`        ${LABELS.curl}: ${fact.curl}`);
    }
  }
  if (view.hiddenFacts) lines.push(`  ${view.hiddenFacts}`);

  lines.push("", SECTION_TITLES.notCompared);
  if (!view.notCompared.length) lines.push(`  ${LABELS.nothingSkipped}`);
  for (const line of view.notCompared) lines.push(`  - ${line}`);

  lines.push("", SECTION_TITLES.notes);
  for (const line of view.notes) lines.push(`  - ${line}`);

  lines.push("", SECTION_TITLES.footer);
  for (const row of view.footer) lines.push(`  ${row.label}: ${row.value}`);
  return `${lines.join("\n")}\n`;
}
