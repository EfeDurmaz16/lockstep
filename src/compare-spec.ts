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

export const COMPARE_INSTRUMENTS = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L"] as const;

export type CompareInstrumentId = (typeof COMPARE_INSTRUMENTS)[number];

export interface CompareInstrumentSpec {
  id: CompareInstrumentId;
  measures: string;
  computed: string;
  expectToLose: Array<CompareFamily | "none">;
}

export interface CompareOpponentSpec {
  id: CompareOpponentId;
  family: CompareFamily;
  artifact: string;
  version: string;
  command: string;
}

const HEADING = /^CMP-([a-z0-9-]+)\s*$/;
const INS_HEADING = /^INS-([A-L])\s*$/;
const FIELD = /\*\*(Family|Artifact|Version|Command)\.\*\*\s*([\s\S]*?)(?=\n\*\*|\n### |\n## |$)/gi;
const INS_FIELD = /\*\*(Measures|Computed|Expect to lose)\.\*\*\s*([\s\S]*?)(?=\n\*\*|\n### |\n## |$)/gi;

const FLOATING =
  /\b(latest|newest|current npm|@latest|\*)\b/i;

export function publishedInstall(command: string): { pkg: string; version: string } | undefined {
  const match = command.match(/((?:@[^\s/]+\/)?[A-Za-z0-9._-]+)@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/);
  if (!match?.[1] || !match[2]) return undefined;
  if (match[1].includes("openapi-generator")) return undefined;
  return { pkg: match[1], version: match[2] };
}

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

export function parseCompareInstruments(markdown: string): CompareInstrumentSpec[] {
  const out: CompareInstrumentSpec[] = [];
  for (const chunk of markdown.split(/^### /m).slice(1)) {
    const match = (chunk.split("\n")[0] ?? "").trim().match(INS_HEADING);
    if (!match) continue;
    const id = match[1] as CompareInstrumentId;
    const fields: Record<string, string> = {};
    for (const field of chunk.matchAll(INS_FIELD)) {
      fields[field[1]!.toLowerCase()] = field[2]!.trim();
    }
    const measures = fields.measures ?? "";
    const computed = fields.computed ?? "";
    const raw = fields["expect to lose"] ?? "";
    if (!measures || !computed || !raw) continue;
    const expectToLose = raw
      .split(/[,;]/)
      .map((part) => part.trim().toLowerCase().replace(/\s+/g, "-"))
      .filter(Boolean) as Array<CompareFamily | "none">;
    out.push({ id, measures, computed, expectToLose });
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
  const instruments = parseCompareInstruments(markdown);
  if (!instruments.length) {
    if (!/wait for C2|C2 freezes|instruments wait/i.test(markdown)) {
      issues.push("must say instruments wait for C2");
    }
    return issues;
  }
  const seenIns = new Set(instruments.map((row) => row.id));
  for (const id of COMPARE_INSTRUMENTS) {
    if (!seenIns.has(id)) issues.push(`missing instrument ${id}`);
  }
  let withLoss = 0;
  for (const row of instruments) {
    if (!COMPARE_INSTRUMENTS.includes(row.id)) issues.push(`undeclared instrument ${row.id}`);
    if (row.measures.length < 20) issues.push(`${row.id}: measures is too short`);
    if (row.computed.length < 20) issues.push(`${row.id}: computed is too short`);
    if (!row.expectToLose.length) issues.push(`${row.id}: missing expected losers`);
    for (const loser of row.expectToLose) {
      if (loser === "none") continue;
      if (loser === "lockstep") issues.push(`${row.id}: lockstep cannot be an expected loser`);
      else if (!COMPARE_FAMILIES.includes(loser)) issues.push(`${row.id}: unknown expected loser ${loser}`);
      else withLoss += 1;
    }
  }
  const panel = instruments.find((row) => row.id === "A");
  if (panel && !panel.expectToLose.includes("handwritten-mature")) {
    issues.push("A: must expect to lose to handwritten-mature");
  }
  if (instruments.length && withLoss < 3) {
    issues.push("instrument list must expect to lose on at least three axes");
  }
  return issues;
}
