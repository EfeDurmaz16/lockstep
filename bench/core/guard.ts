// The guard (design-pr1.md 7.3): a diff may change the product or the stick that measures it, not
// both. It binds from the first commit after PR 1 merges.
import { parseLedger, LedgerBroken, type LedgerEntry } from "./ledger.js";
import { globMatch } from "./mutation.js";
import { git, sha256 } from "./paths.js";
import type { OwnerPr, Rubric } from "./types.js";

export interface GuardInput {
  base: string;
  head: string;
  pr?: OwnerPr;
  repoRoot: string;
}
export interface GuardResult {
  ok: boolean;
  reasons: string[];
}

export const STICK = [
  "bench/criteria/**",
  "bench/data/rubrics/**",
  "bench/data/labels/**",
  "bench/data/calibration/**",
  "bench/data/traps/**",
  "bench/data/corpus/**",
  "bench/data/exemplars/**",
  "bench/data/budgets.json",
  "bench/data/policy.json",
  "bench/data/tiers.json",
  "bench/data/kernel-debt.json",
  "bench/core/policy.ts",
  "bench/core/scorecard.ts",
  "bench/core/guard.ts",
  "bench/core/ledger.ts",
  "bench/core/selftest.ts",
  "bench/core/lint.ts",
  "src/data/precision.json",
];
const PRODUCT = ["src/**", "examples/**", "scripts/**", "action/**"];
const LEDGER = "bench/ledger/ledger.jsonl";

export const isStick = (path: string): boolean => STICK.some((glob) => globMatch(glob, path));
export const isProduct = (path: string): boolean => path !== "src/data/precision.json" && PRODUCT.some((glob) => globMatch(glob, path));
const isCriterionFile = (path: string): boolean => globMatch("bench/criteria/**/*.ts", path) && !path.endsWith("/index.ts");

interface Change {
  status: "A" | "M" | "D";
  path: string;
}

function changes(repoRoot: string, from: string, to: string): Change[] {
  const result = git(["diff", "--no-renames", "--name-status", `${from}..${to}`], repoRoot);
  if (!result.ok) throw new Error(`git diff ${from}..${to} failed: ${result.stderr.trim()}`);
  return result.stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [status, path] = line.split("\t");
      const kind = status!.startsWith("A") ? "A" : status!.startsWith("D") ? "D" : "M";
      return { status: kind, path: path! };
    });
}

function show(repoRoot: string, ref: string, path: string): string | undefined {
  const result = git(["show", `${ref}:${path}`], repoRoot);
  return result.ok ? result.stdout : undefined;
}

function criterionVersion(text: string | undefined): number | undefined {
  const match = text ? /\bversion:\s*(\d+)/.exec(text) : undefined;
  return match ? Number(match[1]) : undefined;
}
function criterionIds(text: string | undefined): string[] {
  return text ? [...text.matchAll(/\bid:\s*"([a-z-]+\/[A-Za-z0-9-]+)"/g)].map((match) => match[1]!) : [];
}

function appendedEntries(repoRoot: string, base: string, head: string, reasons: string[]): LedgerEntry[] {
  const before = show(repoRoot, base, LEDGER) ?? "";
  const after = show(repoRoot, head, LEDGER) ?? "";
  if (before === after) return [];
  if (!after.startsWith(before)) {
    reasons.push(`G2: ${LEDGER} changed other than by lines appended to the base content`);
    return [];
  }
  try {
    const all = parseLedger(after);
    const kept = before === "" ? 0 : parseLedger(before).length;
    return all.slice(kept);
  } catch (error) {
    reasons.push(`G2: ${LEDGER} chain is broken at head: ${error instanceof LedgerBroken ? error.message : String(error)}`);
    return [];
  }
}

function rubricRows(text: string | undefined): Map<string, Rubric["rows"][number]> {
  if (!text) return new Map();
  try {
    return new Map((JSON.parse(text) as Rubric).rows.map((row) => [row.id, row]));
  } catch {
    return new Map();
  }
}

function labelCases(text: string | undefined): Map<string, string> | undefined {
  if (!text) return undefined;
  try {
    const file = JSON.parse(text) as { cases?: Array<{ id: string }> };
    return new Map((file.cases ?? []).map((entry) => [entry.id, JSON.stringify(entry)]));
  } catch {
    return undefined;
  }
}

interface DebtEntry {
  symbol: string;
  file: string;
  ownerPr: number;
  why: string;
}
function debtEntries(text: string | undefined): DebtEntry[] {
  if (!text) return [];
  try {
    return (JSON.parse(text) as { entries?: DebtEntry[] }).entries ?? [];
  } catch {
    return [];
  }
}
const debtKey = (entry: DebtEntry): string => `${entry.symbol}\0${entry.file}`;

export function guardDiff(input: GuardInput): GuardResult {
  const { repoRoot, base, head } = input;
  const reasons: string[] = [];
  const diff = changes(repoRoot, base, head);
  const appended = appendedEntries(repoRoot, base, head, reasons);

  // G7 first: a surface label file with a matching relabel entry is exempt from G1.
  const relabelled = new Set<string>();
  for (const change of diff.filter((entry) => globMatch("bench/data/labels/surface/**", entry.path) && entry.status !== "A")) {
    const before = show(repoRoot, base, change.path);
    const after = show(repoRoot, head, change.path);
    const ok = appended.some(
      (entry) =>
        entry.kind === "relabel" &&
        entry.procedure === "surface-v1" &&
        entry.files.some((file) => file.path === change.path && file.before === sha256(before ?? "") && file.after === sha256(after ?? "")),
    );
    if (ok) relabelled.add(change.path);
    else reasons.push(`G7: ${change.path} changed with no relabel ledger entry (procedure surface-v1) carrying its before and after sha256`);
  }

  // G1: product and an existing stick file in one diff.
  const product = diff.filter((change) => isProduct(change.path));
  const stickTouched = diff.filter((change) => change.status !== "A" && isStick(change.path) && !relabelled.has(change.path));
  if (product.length && stickTouched.length) {
    reasons.push(`G1: the diff changes product files (${product.slice(0, 3).map((change) => change.path).join(", ")}${product.length > 3 ? ", ..." : ""}) and existing stick files (${stickTouched.slice(0, 3).map((change) => change.path).join(", ")}${stickTouched.length > 3 ? ", ..." : ""})`);
  }

  // G3: a modified criterion file needs a higher version and a criterion-change entry.
  for (const change of diff.filter((entry) => entry.status === "M" && isCriterionFile(entry.path))) {
    const before = show(repoRoot, base, change.path);
    const after = show(repoRoot, head, change.path);
    const from = criterionVersion(before);
    const to = criterionVersion(after);
    if (from === undefined || to === undefined || to <= from) {
      reasons.push(`G3: ${change.path} changed but its criterion version did not go up (${from ?? "?"} to ${to ?? "?"})`);
      continue;
    }
    for (const id of criterionIds(after)) {
      if (!appended.some((entry) => entry.kind === "criterion-change" && entry.row === id && entry.toVersion === to)) {
        reasons.push(`G3: ${change.path} changed ${id} to version ${to} with no criterion-change ledger entry`);
      }
    }
  }

  // G4: with --pr N, a commit that adds a criterion for a row PR N owns and also touches a product file.
  if (input.pr !== undefined) {
    const commits = git(["rev-list", "--reverse", `${base}..${head}`], repoRoot).stdout.split("\n").filter(Boolean);
    for (const commit of commits) {
      const touched = changes(repoRoot, `${commit}^`, commit);
      if (!touched.some((change) => isProduct(change.path))) continue;
      for (const change of touched.filter((entry) => entry.status !== "D" && isCriterionFile(entry.path))) {
        const added = criterionIds(show(repoRoot, commit, change.path)).filter((id) => !criterionIds(show(repoRoot, `${commit}^`, change.path)).includes(id));
        for (const id of added) {
          const area = id.split("/")[0]!;
          const row = rubricRows(show(repoRoot, commit, `bench/data/rubrics/${area}.json`)).get(id);
          if (row?.owner === input.pr) reasons.push(`G4: commit ${commit.slice(0, 9)} adds the criterion for ${id} (owned by PR ${input.pr}) together with a product change`);
        }
      }
    }
  }

  // G5: rubric rows are dropped only with a row-drop entry; rule and buyerFirst never change; owner is frozen once that PR started.
  for (const change of diff.filter((entry) => globMatch("bench/data/rubrics/*.json", entry.path) && entry.status !== "A")) {
    const before = rubricRows(show(repoRoot, base, change.path));
    const after = rubricRows(show(repoRoot, head, change.path));
    for (const [id, row] of before) {
      const next = after.get(id);
      if (!next) {
        if (!appended.some((entry) => entry.kind === "row-drop" && entry.row === id)) reasons.push(`G5: ${id} was removed from ${change.path} with no row-drop ledger entry`);
        continue;
      }
      if (next.rule !== row.rule) reasons.push(`G5: the rule of ${id} changed`);
      if (next.buyerFirst !== row.buyerFirst) reasons.push(`G5: buyerFirst of ${id} changed`);
      const started = input.pr !== undefined && (row.owner <= input.pr || next.owner <= input.pr);
      if (next.owner !== row.owner && (started || input.pr === undefined)) reasons.push(`G5: the owner of ${id} changed from PR ${row.owner} to PR ${next.owner}`);
    }
  }

  // G6: wire truth is frozen; new cases may be added.
  for (const change of diff.filter((entry) => globMatch("bench/data/labels/wire/**", entry.path) && entry.status !== "A")) {
    if (change.status === "D") {
      reasons.push(`G6: ${change.path} (frozen wire truth) was deleted`);
      continue;
    }
    const before = labelCases(show(repoRoot, base, change.path));
    const after = labelCases(show(repoRoot, head, change.path));
    if (!before || !after) {
      if (show(repoRoot, base, change.path) !== show(repoRoot, head, change.path)) reasons.push(`G6: ${change.path} (frozen wire truth) changed and is not a label file with cases`);
      continue;
    }
    for (const [id, text] of before) if (after.get(id) !== text) reasons.push(`G6: wire case ${id} in ${change.path} changed or was removed`);
  }

  // G8: kernel debt only shrinks, and an entry whose symbol is gone must be removed in the same diff.
  const debtBefore = debtEntries(show(repoRoot, base, "bench/data/kernel-debt.json"));
  const debtAfter = debtEntries(show(repoRoot, head, "bench/data/kernel-debt.json"));
  const beforeKeys = new Set(debtBefore.map(debtKey));
  if (show(repoRoot, base, "bench/data/kernel-debt.json") !== undefined) {
    for (const entry of debtAfter) if (!beforeKeys.has(debtKey(entry))) reasons.push(`G8: new kernel-debt entry ${entry.symbol} in ${entry.file}`);
  }
  for (const entry of debtAfter) {
    const text = show(repoRoot, head, entry.file);
    if (text === undefined || !new RegExp(`\\b${entry.symbol.replace(/[^A-Za-z0-9_]/g, "")}\\b`).test(text)) {
      reasons.push(`G8: kernel-debt entry ${entry.symbol} in ${entry.file} is stale (the symbol is gone); remove the entry in the same diff`);
    }
  }

  return { ok: reasons.length === 0, reasons };
}
