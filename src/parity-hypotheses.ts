export const HYPOTHESES_PATH = "experiments/parity/HYPOTHESES.md";

export const PARITY_CANDIDATES = [
  "named exported parameter interfaces per method",
  "full spec description in the doc comment, not only the summary line",
  "overloads for the common id-only call",
  "conventional method order rather than spec order",
  "no generator banner and no operationId comment in the visible surface",
  "named return types instead of generic wrappers",
  "one blank line and one doc block per method, no denser",
  "resource composition that reads like a property rather than a factory",
  "shorter identifiers where the domain word already carries the meaning",
] as const;

const FIELD = /\*\*(Claim|Change|Cost|Falsify)\.\*\*/gi;

export function hypothesisIssues(markdown: string): string[] {
  const issues: string[] = [];
  if (!/^# /m.test(markdown)) issues.push("missing title");
  if (!/^## Ranking/m.test(markdown)) issues.push("missing ranking");
  if (!/^## Cluster A/m.test(markdown)) issues.push("missing first cluster");
  if (/MB2.*[1-9]\/5/.test(markdown) && !/baseline 0\/5/.test(markdown)) {
    issues.push("must not claim an MB2 result this gate did not measure");
  }
  for (const candidate of PARITY_CANDIDATES) {
    if (!markdown.includes(candidate)) issues.push(`missing candidate: ${candidate}`);
  }
  const ranks = [...markdown.matchAll(/^\| (\d+) \|/gm)].map((row) => Number(row[1]));
  if (ranks.length < 3) issues.push("ranking must list at least three hypotheses");
  const expected = ranks.map((_, i) => i + 1);
  if (ranks.length && ranks.join(",") !== expected.join(",")) issues.push("ranks must be 1..n with no gaps");
  const headings = [...markdown.matchAll(/^### (H-[a-z0-9-]+)/gm)].map((row) => row[1]);
  if (new Set(headings).size !== headings.length) issues.push("duplicate hypothesis id");
  if (headings.length < 9) issues.push("every candidate needs a hypothesis heading");
  for (const heading of headings) {
    const start = markdown.indexOf(`### ${heading}`);
    const next = markdown.indexOf("\n### ", start + 1);
    const body = markdown.slice(start, next === -1 ? undefined : next);
    const fields = new Set([...body.matchAll(FIELD)].map((row) => row[1]!.toLowerCase()));
    for (const field of ["claim", "change", "cost", "falsify"]) {
      if (!fields.has(field)) issues.push(`${heading} missing **${field[0]!.toUpperCase()}${field.slice(1)}.**`);
    }
  }
  if (!/not observed/i.test(markdown)) issues.push("must mark candidates P1 did not observe");
  if (!/already ours/i.test(markdown)) issues.push("must mark candidates we already match");
  if (!/Do not (change|start) P3/i.test(markdown) && !/No emitter change/i.test(markdown)) {
    issues.push("must say the emitter does not change in this gate");
  }
  return issues;
}
