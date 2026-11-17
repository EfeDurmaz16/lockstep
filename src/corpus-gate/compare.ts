import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { STAGES, type GateChange, type GateTable, type GateVerdict, type NotComparedKind, type SpecResult, type StageName, type StageResult } from "./types.js";

/** Share of the selected specs that may go uncompared (re-pinned or input unavailable) before the run is red. */
export const UNCOMPARED_SHARE = 0.05;

/** At least one spec may go uncompared, and at most 5% of the selection: 5 of 100, 1 of the 15 smoke specs. */
export function uncomparedAllowance(selected: number): number {
  return Math.max(1, Math.floor(selected * UNCOMPARED_SHARE));
}

/** The two tables cannot be compared at all. The command line turns this into exit 2, never a verdict. */
export class IncomparableError extends Error {}

export interface CompareOptions {
  /** Repository-relative path of the baseline, recorded in the verdict. */
  againstPath?: string;
  /** Overrides `uncomparedAllowance` for this selection. */
  maxUncompared?: number;
  /** Spec ids whose regressions are accepted on purpose. They are recorded in the verdict and not counted. */
  accept?: string[];
}

/**
 * Compare a fresh table with a baseline table, spec by spec.
 *
 * A spec is worse when a stage that passed now does not, when a stage that already
 * failed now crashes or times out, when the same check claim fails with more findings,
 * when it keeps fewer operations or omits more, when its kit has more strict type
 * errors, when it was measured before and is unmeasured now, or when the baseline
 * measured it and this selection no longer holds it. A stage merely skipped behind an
 * earlier regression is not counted again.
 *
 * Input events are not compiler changes. A spec whose pinned bytes differ from the
 * baseline's, or whose pinned bytes could not be fetched, is listed as not compared,
 * and each one costs coverage: more than the allowance (5% of the selection) turns the
 * run red, so the corpus cannot pass by shrinking, rotting or being re-pinned wholesale.
 */
export function compareTables(current: GateTable, baseline: GateTable | undefined, options: CompareOptions = {}): GateVerdict {
  if (current.results.length === 0) throw new IncomparableError("the table holds no specs; an empty selection measures nothing");
  const allowed = options.maxUncompared ?? uncomparedAllowance(current.results.length);
  const unavailableIds = current.results.filter(inputUnavailable).map((result) => result.id);
  const info = unavailableIds.length ? { inputUnavailable: unavailableIds } : {};
  if (!baseline) {
    const uncompared = { ids: unavailableIds, allowed };
    return { verdict: unavailableIds.length > allowed ? "red" : "baseline", regressions: [], improvements: [], changed: [], notCompared: [], ...info, uncompared };
  }
  if (baseline.runner.checkLimit !== current.runner.checkLimit) {
    throw new IncomparableError(
      `check --limit ${current.runner.checkLimit} cannot be compared with a baseline measured at --limit ${baseline.runner.checkLimit}`,
    );
  }
  const before = new Map(baseline.results.map((result) => [result.id, result]));
  const regressions: GateChange[] = [];
  const improvements: GateChange[] = [];
  const changed: GateChange[] = [];
  const notCompared: GateVerdict["notCompared"] = [];
  const lost: string[] = [];
  const skip = (id: string, kind: NotComparedKind, reason: string) => {
    notCompared.push({ id, kind, reason });
    if (kind === "re-pinned" || kind === "input-unavailable") lost.push(id);
  };
  for (const now of current.results) {
    const then = before.get(now.id);
    if (!then) skip(now.id, "new", "not in the baseline table");
    else if (then.sha256 !== now.sha256) skip(now.id, "re-pinned", "re-pinned: the spec bytes differ from the baseline");
    else if (isUnmeasured(then)) skip(now.id, "baseline-unmeasured", "the baseline never measured this spec");
    else if (inputUnavailable(now)) {
      skip(now.id, "input-unavailable", `input unavailable (${now.stages.input.class ?? "input"}): ${now.stages.input.detail ?? ""}`.trim());
    } else {
      const { worse, better, other } = compareSpec(then, now);
      regressions.push(...worse);
      improvements.push(...better);
      changed.push(...other);
    }
  }
  regressions.push(...removedSpecs(current, baseline));
  const acceptIds = new Set(options.accept ?? []);
  const accepted = regressions.filter((row) => acceptIds.has(row.id));
  const counted = regressions.filter((row) => !acceptIds.has(row.id));
  return {
    verdict: counted.length || lost.length > allowed ? "red" : "green",
    ...(options.againstPath ? { against: options.againstPath } : {}),
    ...(baseline.subject.gitCommit ? { againstCommit: baseline.subject.gitCommit } : {}),
    regressions: counted,
    improvements,
    changed,
    ...(accepted.length ? { accepted } : {}),
    notCompared,
    ...info,
    uncompared: { ids: lost, allowed },
  };
}

/**
 * Baseline specs this selection should hold and does not. A full table must hold every
 * baseline spec. Any selection must not lose a spec from the manifest itself. A smoke
 * run must hold the baseline's smoke subset. To retire a spec on purpose, commit a new
 * full table made with `--accept <id>`.
 */
export function removedSpecs(current: GateTable, baseline: GateTable): GateChange[] {
  const selected = new Set(current.results.map((result) => result.id));
  const inManifest = current.corpus.ids ? new Set(current.corpus.ids) : undefined;
  const baselineSmoke = new Set(baseline.corpus.smoke ?? []);
  const removed: GateChange[] = [];
  for (const then of baseline.results) {
    if (selected.has(then.id) || isUnmeasured(then)) continue;
    const row = (detail: string) => removed.push({ id: then.id, kind: "removed", before: "measured", after: "absent", detail });
    if (inManifest && !inManifest.has(then.id)) row("in the baseline table, gone from the manifest");
    else if (current.selection.mode === "full") row("in the baseline table, missing from this full table");
    else if (current.selection.mode === "smoke" && baselineSmoke.has(then.id)) row("in the baseline's smoke subset, not selected now");
  }
  return removed;
}

/** The pinned bytes could not be fetched or no longer match. A runner error is not this. */
export function inputUnavailable(result: SpecResult): boolean {
  return result.stages.input.status === "fail" && (result.stages.input.class === "input-fetch" || result.stages.input.class === "input-hash");
}

/** Failure classes that mean "never measured", not "measured and failed". */
export const UNMEASURED_CLASSES = new Set(["budget", "missing"]);

export function isUnmeasured(result: SpecResult): boolean {
  return UNMEASURED_CLASSES.has(result.failure?.class ?? "");
}

function describe(result: SpecResult, stage: StageName): string {
  const stageResult = result.stages[stage];
  return stageResult.status === "pass" ? "pass" : `${stageResult.status} (${stageResult.class ?? "unknown"})`;
}

/**
 * How bad a stage outcome is. 0 pass; 1 the tool refused or a claim failed; 2 the
 * runtime gave up (a crash or a timeout). A stage that moves up a rank got worse even if
 * it never passed. Two failures of the same rank are not ordered: a check that refused
 * because of omissions and now fails a claim is a different failure, not a worse one,
 * since the fix that removed the omissions is what let the claim run.
 */
export function severity(stage: StageResult): number {
  if (stage.status === "pass") return 0;
  if (stage.status === "timeout" || /crash|timeout/.test(stage.class ?? "")) return 2;
  return 1;
}

/** Findings under a failed check claim, from the metric or, for older tables, from the recorded detail. */
export function findingsOf(result: SpecResult): number | undefined {
  if (result.metrics.checkFindings !== undefined) return result.metrics.checkFindings;
  const count = /^(\d+) findings?\b/.exec(result.stages.check.detail ?? "")?.[1];
  return count === undefined ? undefined : Number(count);
}

export function compareSpec(then: SpecResult, now: SpecResult): { worse: GateChange[]; better: GateChange[]; other: GateChange[] } {
  const worse: GateChange[] = [];
  const better: GateChange[] = [];
  const other: GateChange[] = [];
  if (isUnmeasured(now)) {
    worse.push({ id: now.id, kind: "unmeasured", before: "measured", after: "unmeasured", detail: now.stages.input.detail ?? "this spec was not measured" });
    return { worse, better, other };
  }
  // Once a stage got worse, the stages it now blocks are consequences, not more regressions.
  let flipped = false;
  for (const stage of STAGES) {
    const was = then.stages[stage];
    const is = now.stages[stage];
    const row = (kind: GateChange["kind"], detail: string): GateChange => ({ id: now.id, kind, stage, before: describe(then, stage), after: describe(now, stage), detail });
    if (was.status === "pass" && is.status === "pass") continue;
    if (was.status === "pass") {
      if (flipped && is.status === "skipped") continue;
      flipped = true;
      worse.push(row("stage", is.detail ?? `${stage} no longer passes`));
    } else if (is.status === "pass") {
      better.push(row("stage", `${stage} now passes`));
    } else if (was.status === "skipped" && is.status === "skipped") {
      continue;
    } else if (was.status === "skipped" || is.status === "skipped") {
      // A stage that was blocked now runs and fails, or one that failed is now blocked.
      if (!(flipped && is.status === "skipped")) other.push(row("class", is.status === "skipped" ? `${stage} is now blocked by an earlier stage` : `${stage} now runs and fails`));
    } else if (severity(is) > severity(was)) {
      flipped = true;
      worse.push(row("class", is.detail ?? `${stage} now ${is.status === "timeout" ? "times out" : "crashes"}`));
    } else if (severity(is) < severity(was)) {
      better.push(row("class", `${stage} no longer ${was.status === "timeout" ? "times out" : "crashes"}`));
    } else if (was.class !== is.class) {
      other.push(row("class", is.detail ?? `${stage} fails differently`));
    } else if (stage === "check" && is.class?.startsWith("check-claim-")) {
      const a = findingsOf(then);
      const b = findingsOf(now);
      if (a !== undefined && b !== undefined && a !== b) {
        const change: GateChange = { id: now.id, kind: "findings", stage, before: a, after: b, detail: `${is.class} findings ${a} -> ${b}` };
        (b > a ? worse : better).push(change);
      }
    }
  }
  const metric = (kind: GateChange["kind"], a: number | undefined, b: number | undefined, worseWhen: "lower" | "higher", label: string) => {
    if (a === undefined || b === undefined || a === b) return;
    const isWorse = worseWhen === "lower" ? b < a : b > a;
    (isWorse ? worse : better).push({ id: now.id, kind, before: a, after: b, detail: `${label} ${a} -> ${b}` });
  };
  metric("operations", then.metrics.operations, now.metrics.operations, "lower", "operations kept");
  metric("omitted", then.metrics.omitted, now.metrics.omitted, "higher", "operations omitted");
  // More type errors only counts when both kits failed; a pass that became a failure is already a stage regression.
  if (then.stages.typecheck.status === "fail" && now.stages.typecheck.status === "fail") {
    metric("type-errors", then.metrics.typeErrors, now.metrics.typeErrors, "higher", "strict type errors");
  }
  return { worse, better, other };
}

export function readTable(path: string): GateTable {
  const table = JSON.parse(readFileSync(path, "utf8")) as GateTable;
  if (table.kind !== "lockstep.corpus-gate.table" || table.format !== 1 || !Array.isArray(table.results)) {
    throw new Error(`${path} is not a corpus gate table`);
  }
  return table;
}

/** A table that may serve as the bar: its own verdict is green or baseline. Smoke, shard and red tables never are. */
export function isGreenTable(table: GateTable): boolean {
  return table.selection.mode === "full" && (table.gate?.verdict === "green" || table.gate?.verdict === "baseline");
}

/**
 * The newest committed full table that earned its verdict. A table's own verdict is not
 * trusted: a green table qualifies only when comparing it again with the table it names
 * as its baseline, inside the same directory, is still green; a baseline table qualifies
 * only when no older full table could have been its baseline. So editing a verdict by
 * hand, or stamping a table with `--baseline none`, never makes it the bar.
 */
export function latestGreen(resultsDir: string, root: string): { path: string; table: GateTable } | undefined {
  if (!existsSync(resultsDir)) return undefined;
  const tables = readdirSync(resultsDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => join(resultsDir, name))
    .map((path) => ({ path, table: readTable(path) }))
    .filter(({ table }) => table.selection.mode === "full")
    .sort((a, b) => a.table.runner.startedAt.localeCompare(b.table.runner.startedAt));
  const byPath = new Map(tables.map((entry) => [resolve(entry.path), entry.table]));
  for (let index = tables.length - 1; index >= 0; index -= 1) {
    const { path, table } = tables[index] as { path: string; table: GateTable };
    if (!isGreenTable(table)) continue;
    if (table.gate?.verdict === "baseline") {
      const older = tables.slice(0, index).some((entry) => isGreenTable(entry.table));
      if (older) continue;
    } else {
      const against = table.gate?.against ? byPath.get(resolve(root, table.gate.against)) : undefined;
      if (!against || against === table) continue;
      try {
        const accept = (table.gate?.accepted ?? []).map((row) => row.id);
        const again = compareTables(table, against, { accept, maxUncompared: table.gate?.uncompared?.allowed });
        if (again.verdict !== "green") continue;
      } catch {
        continue;
      }
    }
    return { path: relative(root, path), table };
  }
  return undefined;
}
