export const REPORT_SECTION_IDS = ["surface", "catalog", "tasks", "spec-wire", "coverage"] as const;

export type ReportSectionId = (typeof REPORT_SECTION_IDS)[number];

export interface ReportSectionSpec {
  id: ReportSectionId;
  title: string;
  claims: string;
  measured: string;
  source: string;
  doesNotClaim: string;
  reproduce: string;
}

const HEADING = /^RPT-([A-E])\s+(.+)$/;
const LETTER: Record<string, ReportSectionId> = {
  A: "surface",
  B: "catalog",
  C: "tasks",
  D: "spec-wire",
  E: "coverage",
};

const FIELD = /\*\*(Claims|Measured|Source|Does not claim|Reproduce)\.\*\*\s*([\s\S]*?)(?=\n\*\*|\n### |\n## |$)/gi;

const PRIVATE_DATA =
  /(?<!\bno\s)(?<!\bwithout\s)(?<!\bnot\s)\b(log[\s-]?in|sign[\s-]?in|paywall|password|private api key|customer account|oauth consent|write to their live|post to their production)\b/i;

export function parseReportSpec(markdown: string): ReportSectionSpec[] {
  const sections: ReportSectionSpec[] = [];
  for (const chunk of markdown.split(/^### /m).slice(1)) {
    const match = (chunk.split("\n")[0] ?? "").trim().match(HEADING);
    if (!match) continue;
    const id = LETTER[match[1]!];
    if (!id) continue;
    const fields: Record<string, string> = {};
    for (const field of chunk.matchAll(FIELD)) {
      fields[field[1]!.toLowerCase()] = field[2]!.trim();
    }
    const claims = fields.claims ?? "";
    const measured = fields.measured ?? "";
    const source = fields.source ?? "";
    const doesNotClaim = fields["does not claim"] ?? "";
    const reproduce = fields.reproduce ?? "";
    if (!claims || !measured || !source || !doesNotClaim || !reproduce) continue;
    sections.push({
      id,
      title: match[2]!.trim(),
      claims,
      measured,
      source,
      doesNotClaim,
      reproduce,
    });
  }
  return sections;
}

export function reportSpecIssues(markdown: string): string[] {
  const issues: string[] = [];
  const sections = parseReportSpec(markdown);
  const seen = new Set(sections.map((section) => section.id));
  for (const id of REPORT_SECTION_IDS) {
    if (!seen.has(id)) issues.push(`missing section ${id}`);
  }
  for (const section of sections) {
    if (PRIVATE_DATA.test(`${section.measured}\n${section.source}`)) {
      issues.push(`${section.id}: depends on private or write access`);
    }
    if (section.id === "tasks") {
      if (!/reference server/i.test(section.measured + section.claims + section.doesNotClaim)) {
        issues.push("tasks: must name the reference server");
      }
      if (!/not their production/i.test(section.claims + section.measured + section.doesNotClaim)) {
        issues.push("tasks: must say this is not their production API");
      }
    }
    if (section.id === "spec-wire" && !/\bGET only\b/i.test(section.measured + section.source + section.doesNotClaim)) {
      issues.push("spec-wire: must be GET only");
    }
  }
  if (/readiness score/i.test(markdown) && !/every component/i.test(markdown)) {
    issues.push("composite score without printed components");
  }
  return issues;
}
