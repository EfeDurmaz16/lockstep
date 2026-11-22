/**
 * The report as rows of text and links, in the section order of design-pr2.md 5.7. The HTML and the text
 * renderers both draw this one view, so they cannot list different facts or word them differently.
 */
import { repoLink } from "../repo-view.js";
import { registryPageUrl } from "../registry.js";
import type { OrgSurface } from "../types.js";
import type { OrgFactsReport } from "./facts.js";
import {
  completeLine,
  factSentence,
  generatorWord,
  hiddenFactsLine,
  KIND_TITLES,
  LABELS,
  limitsLine,
  loginLine,
  notComparedSentence,
  probeLine,
  provenanceWord,
  skippedLine,
  skippedSummary,
} from "./wording.js";

export interface Cell {
  text: string;
  /** Only https links; anything else is shown as text. */
  link?: string;
}

export interface FactRow {
  sentence: string;
  links: Cell[];
  curl?: string;
}

export interface ReportView {
  title: string;
  header: Array<{ label: string; value: string }>;
  logins: Cell[];
  status: string[];
  families: Array<{ title: string; rows: Cell[][]; specs: Cell[] }>;
  emptyFound?: string;
  skippedTitle: string;
  skipped: string[];
  factGroups: Array<{ title: string; facts: FactRow[] }>;
  emptyFacts?: string;
  hiddenFacts?: string;
  notCompared: string[];
  notes: string[];
  footer: Array<{ label: string; value: string }>;
}

function https(url: string | undefined): string | undefined {
  return url && /^https:\/\//.test(url) ? url : undefined;
}

function viewCell(text: string, link?: string): Cell {
  const safe = https(link);
  return safe ? { text, link: safe } : { text };
}

function surfaceRow(surface: OrgSurface): Cell[] {
  const repoUrl = `https://github.com/${surface.repo.owner}/${surface.repo.name}`;
  const at = surface.repo.sha ? `${repoUrl}/tree/${surface.repo.sha}${surface.dir ? `/${surface.dir}` : ""}` : repoUrl;
  const registry = surface.registry;
  const pkg = surface.package;
  const page = pkg ? registryPageUrl({ system: pkg.system, name: pkg.name }, registry?.defaultVersion) : undefined;
  const marker = surface.generator.markers[0];
  const provenance = surface.because.find((row) => row.rule.startsWith("provenance:"));
  const provenanceLink = provenance?.file ? (/^https:\/\//.test(provenance.file) ? provenance.file : repoLink(surface.repo, provenance.file, provenance.line)) : undefined;
  return [
    viewCell(surface.id, `${repoUrl}${surface.dir ? `/tree/${surface.repo.sha || surface.repo.defaultBranch}/${surface.dir}` : ""}`),
    viewCell(surface.kind),
    viewCell(surface.language),
    viewCell(`${surface.repo.owner}/${surface.repo.name}@${surface.repo.sha.slice(0, 7)}`, at),
    pkg ? viewCell(`${pkg.system}:${pkg.name}`, page) : viewCell(LABELS.noPackage),
    viewCell(registry?.defaultVersion ?? "", page),
    viewCell(registry?.defaultPublishedAt?.slice(0, 10) ?? ""),
    viewCell(generatorWord(surface.generator), marker ? repoLink(surface.repo, marker.path, marker.line) : undefined),
    viewCell(provenanceWord(surface.provenance), provenanceLink),
  ];
}

export function reportView(report: OrgFactsReport): ReportView {
  const inventory = report.inventory;
  const input = inventory.input;
  const typed = input.kind === "org" ? input.login : input.kind === "domain" ? input.domain : input.kind === "package" ? `${input.system}:${input.name}` : input.url;
  const families = inventory.apis.map((family) => ({
    title: `${LABELS.family}: ${family.name || inventory.org}`,
    rows: family.surfaces.map(surfaceRow),
    specs: family.specs.map((spec) => viewCell(`${spec.repo ? `${spec.repo.owner}/${spec.repo.name}` : ""}${spec.path ? ` ${spec.path}` : ""}${spec.version ? `, version ${spec.version}` : ""}${spec.operations !== undefined ? `, ${spec.operations} operations` : ""}`.trim(), spec.repo && spec.path ? repoLink(spec.repo, spec.path) : spec.url)),
  }));
  const shown = report.facts.filter((fact) => fact.shown);
  const hidden = report.facts.length - shown.length;
  const groups = new Map<string, { title: string; facts: FactRow[] }>();
  for (const fact of shown) {
    const group = groups.get(fact.kind) ?? { title: KIND_TITLES[fact.kind], facts: [] };
    const links = fact.finding.evidence.map((row) => viewCell(row.file ?? "", row.file)).filter((row) => row.link);
    group.facts.push({ sentence: factSentence(fact), links, ...(fact.finding.repro?.curl ? { curl: fact.finding.repro.curl } : {}) });
    groups.set(fact.kind, group);
  }
  return {
    title: inventory.org,
    header: [
      { label: LABELS.scanned, value: inventory.scannedAt.slice(0, 10) },
      { label: LABELS.input, value: typed },
      { label: LABELS.version, value: report.tool.version },
    ],
    logins: (inventory.via?.length ? inventory.via : inventory.logins.map((login): { login: string; how: string; url?: string } => ({ login, how: "" }))).map((row) => viewCell(loginLine(row), row.url ?? `https://github.com/${row.login}`)),
    status: [completeLine(inventory.limits.complete, inventory.limits.stoppedBy, inventory.limits.networkErrors), probeLine(report.probe)],
    families: families.filter((family) => family.rows.length || family.specs.length),
    ...(families.some((family) => family.rows.length) ? {} : { emptyFound: LABELS.noSurfaces }),
    skippedTitle: skippedSummary(inventory.skipped.length),
    skipped: inventory.skipped.map(skippedLine),
    factGroups: [...groups.values()],
    ...(shown.length ? {} : { emptyFacts: LABELS.noFacts }),
    ...(hidden ? { hiddenFacts: hiddenFactsLine(hidden) } : {}),
    notCompared: report.notCompared.map(notComparedSentence),
    notes: report.notes,
    footer: [
      ...(report.command ? [{ label: LABELS.command, value: report.command }] : []),
      { label: LABELS.generated, value: `${report.generatedAt} by lockstep ${report.tool.version}` },
      { label: LABELS.limits, value: limitsLine(inventory.limits) },
    ],
  };
}
