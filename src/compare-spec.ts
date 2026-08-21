export const COMPARE_FAMILIES = [
  "free-generator",
  "commercial-generator",
  "handwritten-mature",
  "handwritten-small",
  "no-sdk",
  "lockstep",
] as const;

export type CompareFamily = (typeof COMPARE_FAMILIES)[number];

export const COMPARE_OPPONENTS = [
  { id: "openapi-generator-ts", family: "free-generator" },
  { id: "openapi-generator-py", family: "free-generator" },
  { id: "polar", family: "commercial-generator" },
  { id: "openai", family: "commercial-generator" },
  { id: "cloudflare", family: "commercial-generator" },
  { id: "anthropic", family: "commercial-generator" },
  { id: "digitalocean", family: "commercial-generator" },
  { id: "stripe", family: "handwritten-mature" },
  { id: "slack", family: "handwritten-mature" },
  { id: "twilio", family: "handwritten-mature" },
  { id: "octokit", family: "handwritten-mature" },
  { id: "resend", family: "handwritten-small" },
  { id: "clerk", family: "handwritten-small" },
  { id: "plaid", family: "handwritten-small" },
  { id: "adyen", family: "handwritten-small" },
  { id: "raw-fetch", family: "no-sdk" },
  { id: "raw-requests", family: "no-sdk" },
  { id: "lockstep", family: "lockstep" },
] as const;

export type CompareOpponentId = (typeof COMPARE_OPPONENTS)[number]["id"];

export interface CompareOpponentSpec {
  id: CompareOpponentId;
  family: CompareFamily;
  artifact: string;
  version: string;
  command: string;
}

const HEADING = /^CMP-([a-z0-9-]+)\s*$/;
const FIELD = /\*\*(Family|Artifact|Version|Command)\.\*\*\s*([\s\S]*?)(?=\n\*\*|\n### |\n## |$)/gi;

const FLOATING =
  /\b(latest|newest|current npm|@latest|\*)\b/i;

export function parseCompareSpec(markdown: string): CompareOpponentSpec[] {
  const out: CompareOpponentSpec[] = [];
  for (const chunk of markdown.split(/^### /m).slice(1)) {
    const match = (chunk.split("\n")[0] ?? "").trim().match(HEADING);
    if (!match) continue;
    const id = match[1] as CompareOpponentId;
    const fields: Record<string, string> = {};
    for (const field of chunk.matchAll(FIELD)) {
      fields[field[1]!.toLowerCase()] = field[2]!.trim();
    }
    const family = fields.family as CompareFamily;
    const artifact = fields.artifact ?? "";
    const version = fields.version ?? "";
    const command = fields.command ?? "";
    if (!family || !artifact || !version || !command) continue;
    out.push({ id, family, artifact, version, command });
  }
  return out;
}

export function compareSpecIssues(markdown: string): string[] {
  const issues: string[] = [];
  const parsed = parseCompareSpec(markdown);
  const seen = new Set(parsed.map((row) => row.id));
  for (const frozen of COMPARE_OPPONENTS) {
    if (!seen.has(frozen.id)) issues.push(`missing opponent ${frozen.id}`);
  }
  for (const row of parsed) {
    const frozen = COMPARE_OPPONENTS.find((item) => item.id === row.id);
    if (!frozen) {
      issues.push(`undeclared opponent ${row.id}`);
      continue;
    }
    if (row.family !== frozen.family) issues.push(`${row.id}: family must be ${frozen.family}`);
    if (row.artifact.length < 12) issues.push(`${row.id}: artifact is too short`);
    if (row.command.length < 20) issues.push(`${row.id}: command is too short`);
    if (FLOATING.test(row.version) || FLOATING.test(row.command)) {
      issues.push(`${row.id}: version or command is not pinned`);
    }
    if (!COMPARE_FAMILIES.includes(row.family)) issues.push(`${row.id}: unknown family`);
  }
  if (!/C2/.test(markdown) || !/instrument/i.test(markdown)) {
    // C1 must not pretend instruments are frozen yet, but must say they wait for C2.
    if (!/wait for C2|C2 freezes|instruments wait/i.test(markdown)) {
      issues.push("must say instruments wait for C2");
    }
  }
  return issues;
}
