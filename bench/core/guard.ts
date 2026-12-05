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

/**
 * The stick: everything that measures. All of bench except the moved lab code, bench's own tests,
 * the ledger (G2 has its own rule) and prose, plus the shipped precision table. The runner, the
 * roles, the facts and the kit builder are stick as much as the criteria: any of them can turn a
 * fail into a pass.
 */
export const STICK_EXCLUDE = ["bench/lab/**", "bench/test/**", "bench/ledger/**", "bench/**/*.md"];
export const STICK = ["bench/**", "src/data/precision.json"];
const PRODUCT = ["src/**", "examples/**", "scripts/**", "action/**"];
const LEDGER = "bench/ledger/ledger.jsonl";
const DEBT = "bench/data/kernel-debt.json";
/** The grade policy: after the freeze it changes only alone, with a new policy-freeze entry. */
const POLICY_FILES = ["bench/data/policy.json", "bench/core/policy.ts", "bench/core/scorecard.ts"];

export const isStick = (path: string): boolean => path === "src/data/precision.json" || (globMatch("bench/**", path) && !STICK_EXCLUDE.some((glob) => globMatch(glob, path)));
export const isProduct = (path: string): boolean => path !== "src/data/precision.json" && PRODUCT.some((glob) => globMatch(glob, path));
const isCriterionCode = (path: string): boolean => globMatch("bench/criteria/**/*.ts", path);
const isCriterionFile = (path: string): boolean => isCriterionCode(path) && !path.endsWith("/index.ts");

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

/** A commit's parents (none for a root commit). */
function parentsOf(repoRoot: string, commit: string): string[] {
  const result = git(["rev-list", "--parents", "-n", "1", commit], repoRoot);
  if (!result.ok) throw new Error(`git rev-list --parents ${commit} failed: ${result.stderr.trim()}`);
  return result.stdout.trim().split(/\s+/).slice(1);
}

/**
 * What one commit itself changed. A plain commit: its diff against its parent. A merge: only its resolution,
 * the paths whose merged content differs from every parent (`git diff-tree --cc` semantics), so content a
 * merge merely brings in from one side is judged where that side wrote it, not again in the merge.
 */
function ownChanges(repoRoot: string, commit: string, parents: readonly string[]): Change[] {
  if (parents.length < 2) return changes(repoRoot, `${commit}^`, commit);
  const perParent = parents.map((parent) => new Map(changes(repoRoot, parent, commit).map((change) => [change.path, change] as const)));
  return [...perParent[0]!.values()].filter((change) => perParent.every((table) => table.has(change.path)));
}

function show(repoRoot: string, ref: string, path: string): string | undefined {
  const result = git(["show", `${ref}:${path}`], repoRoot);
  return result.ok ? result.stdout : undefined;
}

function criterionIds(text: string | undefined): string[] {
  return criterionBlocks(text).blocks.map((block) => block.id);
}

export interface CriterionBlock {
  id: string;
  version: number;
  /** The text of the defineCriterion(...) or judgedCriterion(...) call. */
  text: string;
}

/**
 * The criterion calls of a file, each with its id and version (judged criteria without a version
 * field are version 1), and the rest of the file with those calls cut out (the helpers). A call is
 * a top-level `export const x = defineCriterion({` (or judgedCriterion) up to the next line that is
 * exactly `});`, which is how every criterion is written. A criterion written any other way counts as
 * helper code, so changing it needs a stick-change entry: the conservative side.
 */
export function criterionBlocks(text: string | undefined): { blocks: CriterionBlock[]; rest: string } {
  if (!text) return { blocks: [], rest: "" };
  const lines = text.split("\n");
  const blocks: CriterionBlock[] = [];
  const rest: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!/^export const \w+ = (?:defineCriterion|judgedCriterion)\(\{/.test(lines[index]!)) {
      rest.push(lines[index]!);
      continue;
    }
    let end = index;
    while (end < lines.length && !/^\}\);\s*$/.test(lines[end]!)) end += 1;
    const body = lines.slice(index, end + 1).join("\n");
    const id = /\bid:\s*"([a-z-]+\/[A-Za-z0-9-]+)"/.exec(body)?.[1];
    if (!id || end >= lines.length) {
      rest.push(lines[index]!);
      continue;
    }
    const version = /^\s{2}version:\s*(\d+)/m.exec(body) ?? /\bversion:\s*(\d+)/.exec(body);
    blocks.push({ id, version: version ? Number(version[1]) : 1, text: body });
    rest.push(`<criterion ${id}>`);
    index = end;
  }
  return { blocks, rest: rest.join("\n") };
}

/**
 * Every token of before is in after, in order: code was only added (an index.ts that imports and
 * registers a new criterion, also when the criteria array is one line that gains an entry).
 */
function onlyAdded(before: string, after: string): boolean {
  const tokens = (text: string) => text.match(/[A-Za-z0-9_$]+|[^\sA-Za-z0-9_$]/g) ?? [];
  const old = tokens(before);
  let at = 0;
  for (const token of tokens(after)) if (at < old.length && token === old[at]) at += 1;
  return at === old.length;
}

/**
 * Wire truth is frozen: the head file must hold everything the base file held. Objects keep every
 * key with a frozen value; arrays keep every element (compared whole, anywhere in the array, so new
 * elements may be added). Returns the paths that lost or changed something.
 */
export function frozenLosses(before: unknown, after: unknown, path = "$"): string[] {
  if (Array.isArray(before)) {
    if (!Array.isArray(after)) return [`${path} is no longer an array`];
    const pool = after.map((element) => JSON.stringify(element));
    const lost: string[] = [];
    before.forEach((element, index) => {
      const text = JSON.stringify(element);
      const at = pool.indexOf(text);
      if (at >= 0) pool.splice(at, 1);
      else {
        const name = element && typeof element === "object" && !Array.isArray(element) ? ["id", "key", "fingerprint", "org", "name", "spec"].map((key) => (element as Record<string, unknown>)[key]).find((value) => typeof value === "string") : undefined;
        lost.push(`${path}[${index}]${name ? ` (${String(name)})` : ""}`);
      }
    });
    return lost;
  }
  if (before && typeof before === "object") {
    if (!after || typeof after !== "object" || Array.isArray(after)) return [`${path} is no longer an object`];
    return Object.entries(before as Record<string, unknown>).flatMap(([key, value]) =>
      key in (after as Record<string, unknown>) ? frozenLosses(value, (after as Record<string, unknown>)[key], `${path}.${key}`) : [`${path}.${key} was removed`],
    );
  }
  return before === after ? [] : [`${path} changed from ${JSON.stringify(before)} to ${JSON.stringify(after)}`];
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

/**
 * The kernel-debt file changed only by removing entries: every key other than `entries` is unchanged, and the
 * head entries are the base entries with some left out, in the same order and each unchanged.
 */
export function debtRemovalOnly(before: string | undefined, after: string | undefined): boolean {
  if (before === undefined || after === undefined) return false;
  let was: Record<string, unknown>;
  let now: Record<string, unknown>;
  try {
    was = JSON.parse(before) as Record<string, unknown>;
    now = JSON.parse(after) as Record<string, unknown>;
  } catch {
    return false;
  }
  if (!Array.isArray(was.entries) || !Array.isArray(now.entries)) return false;
  for (const key of new Set([...Object.keys(was), ...Object.keys(now)])) if (key !== "entries" && JSON.stringify(was[key]) !== JSON.stringify(now[key])) return false;
  const old = was.entries.map((entry) => JSON.stringify(entry));
  const next = now.entries.map((entry) => JSON.stringify(entry));
  if (next.length >= old.length) return false;
  let at = 0;
  for (const entry of next) {
    while (at < old.length && old[at] !== entry) at += 1;
    if (at === old.length) return false;
    at += 1;
  }
  return true;
}

export function guardDiff(input: GuardInput): GuardResult {
  const { repoRoot, base, head } = input;
  const reasons: string[] = [];
  const diff = changes(repoRoot, base, head);
  const appended = appendedEntries(repoRoot, base, head, reasons);
  const shaAt = (ref: string, path: string): string => {
    const text = show(repoRoot, ref, path);
    return text === undefined ? "" : sha256(text);
  };
  /** A stick-change entry in this diff names the file with its base and head sha256 ("" when deleted). */
  const stickChanged = (path: string): boolean =>
    appended.some((entry) => entry.kind === "stick-change" && entry.files.some((file) => file.path === path && file.before === shaAt(base, path) && file.after === shaAt(head, path)));
  const needsStickChange = (path: string, why: string): void => {
    if (!stickChanged(path)) reasons.push(`G9: ${path} ${why} with no stick-change ledger entry carrying its before and after sha256 (bench ledger stick-change --base ${base})`);
  };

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

  // G1: product and an existing stick file in one diff. One exception (founder decision 2026-12-01): a
  // kernel-debt.json change that only removes entries, because G8 requires an entry to leave in the same diff
  // as the product change that removes its symbol. An added or edited entry, or any other changed key, is G1.
  const product = diff.filter((change) => isProduct(change.path));
  const stickTouched = diff.filter((change) => change.status !== "A" && isStick(change.path) && !relabelled.has(change.path) && !(change.path === DEBT && change.status === "M" && debtRemovalOnly(show(repoRoot, base, DEBT), show(repoRoot, head, DEBT))));
  if (product.length && stickTouched.length) {
    reasons.push(`G1: the diff changes product files (${product.slice(0, 3).map((change) => change.path).join(", ")}${product.length > 3 ? ", ..." : ""}) and existing stick files (${stickTouched.slice(0, 3).map((change) => change.path).join(", ")}${stickTouched.length > 3 ? ", ..." : ""})`);
  }

  // G3: per criterion, not per file. A changed criterion call needs a higher version and a
  // criterion-change entry; a criterion that is gone needs a row-drop entry or a criterion-change
  // entry to version 0; changed helper code (outside every criterion call, or a file with none)
  // needs a stick-change entry. An index.ts that only gains lines (a new criterion registered) is free.
  // A criterion block that is new in a modified file is a rewrite when its row already had a criterion at
  // base (every rubric row not in pending-rows.json had one, through defineCriterion or a factory such as
  // wireCorrectness): its new version needs a criterion-change entry like any changed block. A block moved
  // unchanged from another file is free; a row newly implemented (pending at base) is free.
  const baseRubricIds = new Set<string>();
  const pendingAtBase = new Set<string>();
  const pendingText = show(repoRoot, base, "bench/criteria/pending-rows.json");
  if (pendingText !== undefined) {
    try {
      for (const row of (JSON.parse(pendingText) as { rows?: Array<{ id?: string; row?: string }> }).rows ?? []) pendingAtBase.add(row.id ?? row.row ?? "");
    } catch {
      // An unreadable pending list is treated as listing nothing.
    }
    for (const line of git(["ls-tree", "--name-only", base, "bench/data/rubrics/"], repoRoot).stdout.split("\n").filter((path) => path.endsWith(".json"))) for (const id of rubricRows(show(repoRoot, base, line)).keys()) baseRubricIds.add(id);
  }
  const baseBlockTexts = new Map<string, string>();
  for (const change of diff.filter((entry) => entry.status !== "A" && isCriterionCode(entry.path))) for (const block of criterionBlocks(show(repoRoot, base, change.path)).blocks) baseBlockTexts.set(block.id, block.text);
  for (const change of diff.filter((entry) => entry.status !== "A" && isCriterionCode(entry.path))) {
    const beforeText = show(repoRoot, base, change.path);
    const afterText = change.status === "D" ? undefined : show(repoRoot, head, change.path);
    const before = criterionBlocks(beforeText);
    const after = criterionBlocks(afterText);
    for (const block of before.blocks) {
      const next = after.blocks.find((candidate) => candidate.id === block.id);
      if (!next) {
        const dropped = appended.some((entry) => (entry.kind === "row-drop" && entry.row === block.id) || (entry.kind === "criterion-change" && entry.row === block.id && entry.toVersion === 0));
        if (!dropped) reasons.push(`G3: ${block.id} was removed${change.status === "D" ? ` (${change.path} deleted)` : ` from ${change.path}`} with no row-drop or criterion-change (to version 0) ledger entry`);
        continue;
      }
      if (next.text === block.text) continue;
      if (next.version <= block.version) {
        reasons.push(`G3: ${block.id} in ${change.path} changed but its version did not go up (${block.version} to ${next.version})`);
        continue;
      }
      if (!appended.some((entry) => entry.kind === "criterion-change" && entry.row === block.id && entry.toVersion === next.version)) {
        reasons.push(`G3: ${change.path} changed ${block.id} to version ${next.version} with no criterion-change ledger entry`);
      }
    }
    for (const next of after.blocks.filter((candidate) => !before.blocks.some((block) => block.id === candidate.id))) {
      if (!baseRubricIds.has(next.id) || pendingAtBase.has(next.id) || baseBlockTexts.get(next.id) === next.text) continue;
      if (!appended.some((entry) => entry.kind === "criterion-change" && entry.row === next.id && entry.toVersion === next.version)) {
        reasons.push(`G3: ${change.path} now defines ${next.id} (version ${next.version}) in place of the criterion it had at base, with no criterion-change ledger entry`);
      }
    }
    const helpersChanged = change.status === "D" ? before.rest.trim() !== "" : before.rest !== after.rest;
    const registryGrew = change.path.endsWith("/index.ts") && change.status === "M" && onlyAdded(beforeText ?? "", afterText ?? "");
    if (helpersChanged && !registryGrew) needsStickChange(change.path, change.status === "D" ? "(helper code) was deleted" : "changed outside its criterion calls (helper code)");
  }

  for (const change of diff.filter((entry) => entry.status === "A" && isCriterionCode(entry.path))) {
    for (const next of criterionBlocks(show(repoRoot, head, change.path)).blocks) {
      if (!baseRubricIds.has(next.id) || pendingAtBase.has(next.id) || baseBlockTexts.get(next.id) === next.text) continue;
      if (!appended.some((entry) => entry.kind === "criterion-change" && entry.row === next.id && entry.toVersion === next.version)) {
        reasons.push(`G3: ${change.path} (new) defines ${next.id} (version ${next.version}) in place of the criterion it had at base, with no criterion-change ledger entry`);
      }
    }
  }

  // G4: with --pr N, a commit that adds a criterion for a row PR N owns and also touches a product file. A merge
  // commit is judged by its resolution only (ownChanges).
  if (input.pr !== undefined) {
    const commits = git(["rev-list", "--reverse", `${base}..${head}`], repoRoot).stdout.split("\n").filter(Boolean);
    for (const commit of commits) {
      // Founder decision 2026-12-02 ("Check only resolutions"): a merge is judged by its resolution alone.
      const parents = parentsOf(repoRoot, commit);
      const touched = ownChanges(repoRoot, commit, parents);
      if (!touched.some((change) => isProduct(change.path))) continue;
      for (const change of touched.filter((entry) => entry.status !== "D" && isCriterionFile(entry.path))) {
        // A criterion counts as added only when no parent had it.
        const before = new Set((parents.length ? parents : [`${commit}^`]).flatMap((parent) => criterionIds(show(repoRoot, parent, change.path))));
        const added = criterionIds(show(repoRoot, commit, change.path)).filter((id) => !before.has(id));
        for (const id of added) {
          const area = id.split("/")[0]!;
          const row = rubricRows(show(repoRoot, commit, `bench/data/rubrics/${area}.json`)).get(id);
          if (row?.owner === input.pr) reasons.push(`G4: commit ${commit.slice(0, 9)} adds the criterion for ${id} (owned by PR ${input.pr}) together with a product change`);
        }
      }
    }
  }

  // G5: rubric rows are dropped only with a row-drop entry; rule, buyerFirst, mode, tags and
  // requiredBy never change; owner is frozen once that PR started. Titles may be reworded.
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
      if (next.mode !== row.mode) reasons.push(`G5: the mode of ${id} changed from ${row.mode} to ${next.mode}`);
      if (JSON.stringify(next.tags) !== JSON.stringify(row.tags)) reasons.push(`G5: the tags of ${id} changed`);
      if (next.requiredBy !== row.requiredBy) reasons.push(`G5: requiredBy of ${id} changed`);
      const started = input.pr !== undefined && (row.owner <= input.pr || next.owner <= input.pr);
      if (next.owner !== row.owner && (started || input.pr === undefined)) reasons.push(`G5: the owner of ${id} changed from PR ${row.owner} to PR ${next.owner}`);
    }
  }

  // G6: wire truth is frozen whatever key holds its items (cases, orgs, mutants, runs, rows...): the
  // head file must contain every value of the base file; new items may be added.
  for (const change of diff.filter((entry) => globMatch("bench/data/labels/wire/**", entry.path) && entry.status !== "A")) {
    if (change.status === "D") {
      reasons.push(`G6: ${change.path} (frozen wire truth) was deleted`);
      continue;
    }
    const beforeText = show(repoRoot, base, change.path) ?? "";
    const afterText = show(repoRoot, head, change.path) ?? "";
    if (!change.path.endsWith(".json")) {
      if (beforeText !== afterText) reasons.push(`G6: ${change.path} (frozen wire truth) changed`);
      continue;
    }
    let losses: string[];
    try {
      losses = frozenLosses(JSON.parse(beforeText), JSON.parse(afterText));
    } catch {
      losses = ["the file is not JSON at base or head"];
    }
    for (const loss of losses.slice(0, 5)) reasons.push(`G6: ${change.path}: ${loss}`);
    if (losses.length > 5) reasons.push(`G6: ${change.path}: ${losses.length - 5} more frozen values changed or removed`);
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

  // G9: every other existing stick file that changed (the runner, roles, facts, kits, tiers.json,
  // budgets.json, policy.json, judged results, corpus pins, criteria data and red fixtures, the
  // precision table) needs a stick-change entry carrying its before and after sha256.
  for (const change of diff.filter((entry) => entry.status !== "A" && isStick(entry.path))) {
    const path = change.path;
    if (isCriterionCode(path) || globMatch("bench/data/rubrics/*.json", path) || globMatch("bench/data/labels/wire/**", path) || globMatch("bench/data/labels/surface/**", path) || path === "bench/data/kernel-debt.json") continue;
    needsStickChange(path, change.status === "D" ? "was deleted" : "changed");
  }

  // G10: after the freeze the grade policy changes alone, with a new policy-freeze entry for its new sha256.
  const frozen = (() => {
    try {
      return (JSON.parse(show(repoRoot, base, "bench/data/policy.json") ?? "{}") as { frozen?: boolean }).frozen === true;
    } catch {
      return false;
    }
  })();
  const policyChanged = diff.filter((change) => POLICY_FILES.includes(change.path));
  if (frozen && policyChanged.length) {
    const others = diff.filter((change) => !POLICY_FILES.includes(change.path) && change.path !== LEDGER);
    if (others.length) reasons.push(`G10: the frozen grade policy (${policyChanged.map((change) => change.path).join(", ")}) changed together with ${others.slice(0, 3).map((change) => change.path).join(", ")}${others.length > 3 ? ", ..." : ""}; it changes alone`);
    const headSha = shaAt(head, "bench/data/policy.json");
    if (!appended.some((entry) => entry.kind === "policy-freeze" && entry.policySha256 === headSha && typeof entry.by === "string" && entry.by.length > 0)) {
      reasons.push(`G10: the frozen grade policy changed with no policy-freeze ledger entry (with by) for its new sha256 ${headSha.slice(0, 12)}`);
    }
  }

  return { ok: reasons.length === 0, reasons };
}

/**
 * The stick files changed from base to the working tree that need a stick-change entry (G9 and the
 * helper part of G3), with their before and after sha256. `bench ledger stick-change` appends them.
 */
export function stickChangesSince(repoRoot: string, base: string, read: (path: string) => string | undefined): Array<{ path: string; before: string; after: string }> {
  const listed = git(["diff", "--no-renames", "--name-status", base], repoRoot);
  if (!listed.ok) throw new Error(`git diff ${base} failed: ${listed.stderr.trim()}`);
  const out: Array<{ path: string; before: string; after: string }> = [];
  for (const line of listed.stdout.split("\n").filter(Boolean)) {
    const [status, path] = line.split("\t") as [string, string];
    if (status.startsWith("A") || !isStick(path)) continue;
    if (globMatch("bench/data/rubrics/*.json", path) || globMatch("bench/data/labels/wire/**", path) || globMatch("bench/data/labels/surface/**", path) || path === "bench/data/kernel-debt.json") continue;
    const beforeText = show(repoRoot, base, path);
    const afterText = read(path);
    if (isCriterionCode(path)) {
      const before = criterionBlocks(beforeText);
      const after = criterionBlocks(afterText);
      const registryGrew = path.endsWith("/index.ts") && afterText !== undefined && onlyAdded(beforeText ?? "", afterText);
      if (registryGrew || before.rest === after.rest) continue;
    }
    out.push({ path, before: beforeText === undefined ? "" : sha256(beforeText), after: afterText === undefined ? "" : sha256(afterText) });
  }
  return out;
}

export interface CriterionVersionChange {
  row: string;
  path: string;
  fromVersion: number;
  toVersion: number;
}

/**
 * The criterion calls changed from base to the working tree (G3): each call whose text differs from
 * base, with its base and working-tree version. New calls (no entry needed) and calls whose version did
 * not go up (a G3 failure the caller reports) are returned too, with fromVersion 0 for a new one.
 */
export function criterionChangesSince(repoRoot: string, base: string, read: (path: string) => string | undefined, keep: (path: string) => boolean = () => true): CriterionVersionChange[] {
  const listed = git(["diff", "--no-renames", "--name-status", base], repoRoot);
  if (!listed.ok) throw new Error(`git diff ${base} failed: ${listed.stderr.trim()}`);
  const untracked = git(["ls-files", "--others", "--exclude-standard", "bench/criteria"], repoRoot);
  const paths = new Set<string>([
    ...listed.stdout.split("\n").filter(Boolean).map((line) => line.split("\t")[1]!),
    ...(untracked.ok ? untracked.stdout.split("\n").filter(Boolean) : []),
  ]);
  const out: CriterionVersionChange[] = [];
  for (const path of [...paths].sort()) {
    if (!isCriterionCode(path) || !keep(path)) continue;
    const before = criterionBlocks(show(repoRoot, base, path));
    const after = criterionBlocks(read(path));
    for (const block of after.blocks) {
      const old = before.blocks.find((candidate) => candidate.id === block.id);
      if (old && old.text === block.text) continue;
      out.push({ row: block.id, path, fromVersion: old ? old.version : 0, toVersion: block.version });
    }
  }
  return out;
}

