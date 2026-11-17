import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { STAGES, type GateChange, type GateTable, type GateVerdict, type SpecResult, type StageName } from "./types.js";

/** How many specs may be unavailable as input before the corpus itself counts as broken. */
export const DEFAULT_MAX_UNAVAILABLE = 5;

/**
 * Compare a fresh table with a baseline table, spec by spec.
 *
 * A spec is worse when a stage that passed now does not, when it keeps fewer operations,
 * when it omits more operations, or when its kit has more strict type errors. A stage
 * that is merely skipped behind an earlier regression is not counted again: a parse that
 * now fails does not also count four downstream stages.
 *
 * Input events are not compiler changes. A spec whose pinned bytes differ from the
 * baseline's, or whose pinned bytes could not be fetched (a vendor republished a
 * content-pinned spec), is listed as not compared. More than `maxUnavailable` such inputs
 * turn the run red anyway, so a rotting corpus cannot pass by shrinking.
 */
export function compareTables(
  current: GateTable,
  baseline: GateTable | undefined,
  againstPath?: string,
  maxUnavailable = DEFAULT_MAX_UNAVAILABLE,
): GateVerdict {
  const unavailable = current.results.filter(inputUnavailable);
  const unavailableIds = unavailable.map((result) => result.id);
  const rotted = unavailableIds.length > maxUnavailable;
  const rot = rotted ? { inputUnavailable: unavailableIds, maxUnavailable } : unavailableIds.length ? { inputUnavailable: unavailableIds } : {};
  if (!baseline) return { verdict: rotted ? "red" : "baseline", regressions: [], improvements: [], notCompared: [], ...rot };
  const before = new Map(baseline.results.map((result) => [result.id, result]));
  const regressions: GateChange[] = [];
  const improvements: GateChange[] = [];
  const notCompared: { id: string; reason: string }[] = [];
  for (const now of current.results) {
    const then = before.get(now.id);
    if (!then) {
      notCompared.push({ id: now.id, reason: "not in the baseline table" });
      continue;
    }
    if (then.sha256 !== now.sha256) {
      notCompared.push({ id: now.id, reason: "re-pinned: the spec bytes differ from the baseline" });
      continue;
    }
    if (isUnmeasured(then)) {
      notCompared.push({ id: now.id, reason: "the baseline never measured this spec" });
      continue;
    }
    if (inputUnavailable(now)) {
      notCompared.push({ id: now.id, reason: `input unavailable (${now.stages.input.class ?? "input"}): ${now.stages.input.detail ?? ""}`.trim() });
      continue;
    }
    const { worse, better } = compareSpec(then, now);
    regressions.push(...worse);
    improvements.push(...better);
  }
  return {
    verdict: regressions.length || rotted ? "red" : "green",
    ...(againstPath ? { against: againstPath } : {}),
    ...(baseline.subject.gitCommit ? { againstCommit: baseline.subject.gitCommit } : {}),
    regressions,
    improvements,
    notCompared,
    ...rot,
  };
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

export function compareSpec(then: SpecResult, now: SpecResult): { worse: GateChange[]; better: GateChange[] } {
  const worse: GateChange[] = [];
  const better: GateChange[] = [];
  if (isUnmeasured(now)) {
    worse.push({ id: now.id, kind: "unmeasured", before: "measured", after: "unmeasured", detail: now.stages.input.detail ?? "this spec was not measured" });
    return { worse, better };
  }
  let flipped = false;
  for (const stage of STAGES) {
    const was = then.stages[stage].status === "pass";
    const is = now.stages[stage].status === "pass";
    // A stage skipped because an earlier stage broke is a consequence, not a second regression.
    if (was && !is && !(flipped && now.stages[stage].status === "skipped")) {
      flipped = true;
      worse.push({
        id: now.id,
        kind: "stage",
        stage,
        before: "pass",
        after: describe(now, stage),
        detail: now.stages[stage].detail ?? `${stage} no longer passes`,
      });
    } else if (!was && is) {
      better.push({ id: now.id, kind: "stage", stage, before: describe(then, stage), after: "pass", detail: `${stage} now passes` });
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
  return { worse, better };
}

export function readTable(path: string): GateTable {
  const table = JSON.parse(readFileSync(path, "utf8")) as GateTable;
  if (table.kind !== "lockstep.corpus-gate.table" || table.format !== 1 || !Array.isArray(table.results)) {
    throw new Error(`${path} is not a corpus gate table`);
  }
  return table;
}

/**
 * The newest committed full table whose own verdict was green or baseline. Smoke,
 * shard and partial tables are never baselines, and neither is a red table.
 */
export function latestGreen(resultsDir: string, root: string): { path: string; table: GateTable } | undefined {
  if (!existsSync(resultsDir)) return undefined;
  const tables = readdirSync(resultsDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => join(resultsDir, name))
    .map((path) => ({ path, table: readTable(path) }))
    .filter(({ table }) => table.selection.mode === "full" && (table.gate?.verdict === "green" || table.gate?.verdict === "baseline"))
    .sort((a, b) => a.table.runner.startedAt.localeCompare(b.table.runner.startedAt));
  const last = tables.at(-1);
  return last ? { path: relative(root, last.path), table: last.table } : undefined;
}
