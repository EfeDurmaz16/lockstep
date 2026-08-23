import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { OperationKind } from "./ir.js";

export const PROVENANCE_FAMILIES = ["handwritten", "stainless-generated", "speakeasy-generated", "other"] as const;
export type ProvenanceFamily = (typeof PROVENANCE_FAMILIES)[number];

export const SEMANTIC_DOMAINS = [
  "payments",
  "communications",
  "infrastructure",
  "data",
  "devtools",
  "commerce",
  "AI",
  "other",
] as const;
export type SemanticDomain = (typeof SEMANTIC_DOMAINS)[number];

export const IMPLIED_ROLES = ["list", "get", "create", "update", "delete", "action"] as const;
export type ImpliedRole = (typeof IMPLIED_ROLES)[number];

export interface SemanticPair {
  vendor: string;
  npm: string;
  method: string;
  path: string;
  operationId: string;
  human: string;
  ours: string;
  oursKind: OperationKind;
  impliedRole: ImpliedRole;
  confidence: "high" | "medium";
  provenance: ProvenanceFamily;
  domain: SemanticDomain;
  split: "train" | "test";
}

export interface ProvenanceLabel {
  family: ProvenanceFamily;
  evidence: string[];
}

export interface VendorSplit {
  id: string;
  provenance: ProvenanceFamily;
  split: "train" | "test";
}

export interface ScoreRow {
  agree: boolean;
  vendor: string;
  provenance: ProvenanceFamily;
  split: "train" | "test";
}

export interface AgreementReport {
  overall: { agree: number; total: number; rate: number };
  byProvenance: Record<string, { agree: number; total: number; rate: number }>;
  byVendor: Record<string, { agree: number; total: number; rate: number }>;
  heldOut: { agree: number; total: number; rate: number };
}

export function normalizeName(value: string): string {
  return value.toLowerCase().replace(/[_\-./]/g, "");
}

export function impliedRoleFromMethod(human: string): ImpliedRole {
  const leaf = (human.split(".").at(-1) ?? human).replace(/_/g, "").toLowerCase();
  if (/^(list|listall|all)$/.test(leaf) || leaf.startsWith("list")) return "list";
  if (/^(get|retrieve|fetch|find|show|read)$/.test(leaf) || /^(get|retrieve|fetch|find)/.test(leaf)) return "get";
  if (/^(create|add|insert|new|post)$/.test(leaf) || leaf.startsWith("create")) return "create";
  if (/^(update|modify|replace|upsert|edit|patch|put)$/.test(leaf) || leaf.startsWith("update")) return "update";
  if (/^(delete|remove|destroy|del)$/.test(leaf) || leaf.startsWith("delete") || leaf.startsWith("remove")) return "delete";
  return "action";
}

export function rolesMatch(ours: OperationKind, implied: ImpliedRole): boolean {
  if (ours === implied) return true;
  if (ours === "get" && implied === "get") return true;
  return false;
}

/** Spelling after punctuation fold. Not quality. Word order is load-bearing. */
export function namesAgree(ours: string, human: string): boolean {
  return normalizeName(ours) === normalizeName(human);
}

export function rate(agree: number, total: number): number {
  return total === 0 ? 0 : Math.round((agree / total) * 1000) / 10;
}

export function scoreAgreement(rows: ScoreRow[]): AgreementReport {
  const bucket = (items: ScoreRow[]) => {
    const agree = items.filter((row) => row.agree).length;
    return { agree, total: items.length, rate: rate(agree, items.length) };
  };
  const byProvenance: AgreementReport["byProvenance"] = {};
  const byVendor: AgreementReport["byVendor"] = {};
  for (const row of rows) {
    byProvenance[row.provenance] ??= { agree: 0, total: 0, rate: 0 };
    byVendor[row.vendor] ??= { agree: 0, total: 0, rate: 0 };
  }
  for (const family of Object.keys(byProvenance)) {
    byProvenance[family] = bucket(rows.filter((row) => row.provenance === family));
  }
  for (const vendor of Object.keys(byVendor)) {
    byVendor[vendor] = bucket(rows.filter((row) => row.vendor === vendor));
  }
  return {
    overall: bucket(rows),
    byProvenance,
    byVendor,
    heldOut: bucket(rows.filter((row) => row.split === "test")),
  };
}

export function splitVendors(vendors: { id: string; provenance: ProvenanceFamily }[]): VendorSplit[] {
  const groups = new Map<ProvenanceFamily, string[]>();
  for (const vendor of [...vendors].sort((a, b) => a.id.localeCompare(b.id))) {
    const list = groups.get(vendor.provenance) ?? [];
    list.push(vendor.id);
    groups.set(vendor.provenance, list);
  }
  const out: VendorSplit[] = [];
  for (const [provenance, ids] of groups) {
    const mid = Math.ceil(ids.length / 2);
    ids.forEach((id, index) => {
      out.push({ id, provenance, split: index < mid ? "train" : "test" });
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

function readText(path: string, limit = 80_000): string {
  try {
    return readFileSync(path, "utf8").slice(0, limit);
  } catch {
    return "";
  }
}

function walkFiles(root: string, depth = 0, out: string[] = []): string[] {
  if (depth > 3 || out.length > 80) return out;
  let entries: string[] = [];
  try {
    entries = readdirSync(root);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (name === "node_modules" || name === ".git") continue;
    const path = join(root, name);
    let stat;
    try {
      stat = statSync(path);
    } catch {
      continue;
    }
    if (stat.isDirectory()) walkFiles(path, depth + 1, out);
    else if (/\.(md|yml|yaml|json|ts|js|mjs|cjs)$/i.test(name) || name === ".stats.yml") out.push(path);
  }
  return out;
}

export function scanProvenance(pkgDir: string): ProvenanceLabel {
  const evidence: string[] = [];
  if (!existsSync(pkgDir)) return { family: "other", evidence: [`missing package dir ${pkgDir}`] };
  if (existsSync(join(pkgDir, ".stats.yml"))) {
    evidence.push(".stats.yml present (Stainless layout)");
  }
  if (existsSync(join(pkgDir, ".speakeasy"))) {
    evidence.push(".speakeasy/ present");
  }
  const first = [
    "README.md",
    "README",
    "package.json",
    "api.md",
    "StripeResource.d.ts",
    "esm/StripeResource.d.ts",
    "src/internal/detect-platform.ts",
    "internal/detect-platform.ts",
  ]
    .map((name) => join(pkgDir, name))
    .filter((path) => existsSync(path));
  const files = [...first, ...walkFiles(pkgDir).filter((path) => !first.includes(path))];
  const blob = files
    .slice(0, 60)
    .map((path) => `${path}\n${readText(path, 12_000)}`)
    .join("\n");
  const lower = blob.toLowerCase();
  if (
    existsSync(join(pkgDir, ".stats.yml")) ||
    /generated by stainless|generated with \[stainless\]|stainless-api|stainless sdk|x-stainless-/.test(lower)
  ) {
    if (!evidence.some((item) => /stainless/i.test(item))) evidence.push("README, headers, or .stats.yml name Stainless");
    return { family: "stainless-generated", evidence };
  }
  if (existsSync(join(pkgDir, ".speakeasy")) || /speakeasy/.test(lower)) {
    if (!evidence.some((item) => /speakeasy/i.test(item))) evidence.push("source or README names Speakeasy");
    return { family: "speakeasy-generated", evidence };
  }
  if (/microsoft\/kiota|generated by microsoft kiota|setup-kiota/.test(lower)) {
    evidence.push("Microsoft Kiota generator banner or workflow");
    return { family: "other", evidence };
  }
  if (/openapi-generator|openapitools|fern\.|generated by fern/.test(lower)) {
    evidence.push("generator banner names OpenAPI Generator or Fern");
    return { family: "other", evidence };
  }
  if (/(?:^|[^a-z])hand[ -]?written(?:[^a-z]|$)|(?:^|[^a-z])hand[ -]?maintained(?:[^a-z]|$)|manually maintained/.test(lower)) {
    evidence.push("README or docs say the SDK is hand written or hand maintained");
    return { family: "handwritten", evidence };
  }
  if (/class \w+ extends striperesource|export declare class \w+resource extends striperesource/.test(lower) || existsSync(join(pkgDir, "esm/StripeResource.d.ts"))) {
    evidence.push("StripeResource class layout (official Stripe Node resources)");
    return { family: "handwritten", evidence };
  }
  if (/docs\.slack\.dev\/reference\/methods\//.test(lower)) {
    evidence.push("Slack Web API method aliases declared in Methods");
    return { family: "handwritten", evidence };
  }
  evidence.push("no generator banner in README, package.json, or scanned source headers");
  return { family: "other", evidence };
}

export function assertSandboxOutsideRepo(sandbox: string, repo: string): void {
  const resolved = sandbox.replace(/\\/g, "/");
  const root = repo.replace(/\\/g, "/").replace(/\/$/, "");
  if (resolved === root || resolved.startsWith(`${root}/`)) {
    throw new Error(`sandbox must be outside the repo; got ${sandbox}`);
  }
}
