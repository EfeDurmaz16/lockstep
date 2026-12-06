// G7-R1 to G7-R4 (design-pr7.md 9.1): the rubric rows PR 7 owns, read from a bench run result file of
// this head (pnpm bench run --tier merge --owner 7 --kit github --kit adyen-checkout --kit hetzner-cloud
// --kit resend --json > run.json, or the cache's last-run.json). Each area counts the owned rows that
// pass on the worst of the four gate kits; a row with no verdict on a kit does not pass there.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dataPath } from "../../core/paths.js";
import type { RubricRow } from "../../core/types.js";
import { CannotScore, type MeasureLine, type OrgMeasure } from "../../truth/tools/org.js";
import { count } from "../pr6/context.js";
import type { Pr7Context } from "./context.js";

/** What these rows read of a bench RunResult (bench/core/runner.ts). */
export interface RunFileView {
  commit?: string;
  dirty?: boolean;
  tier?: string;
  verdicts: Array<{ criterion: string; subject: string; status: string }>;
  subjects: Array<{ id: string; specId?: string; kind?: string }>;
}

const OWNER = 7;

function readRun(ctx: Pr7Context): { run: RunFileView; path: string } {
  const path = ctx.inputs.runFile ?? join(ctx.inputs.cacheDir, "last-run.json");
  if (!existsSync(path)) throw new CannotScore(`not measured: no run result ${path}; run pnpm bench run --tier merge --owner 7 --kit ${ctx.gate.kits.join(" --kit ")} --json > run.json and pass --run run.json`);
  const run = JSON.parse(readFileSync(path, "utf8")) as Partial<RunFileView>;
  if (!Array.isArray(run.verdicts) || !Array.isArray(run.subjects)) throw new CannotScore(`${path} is not a bench run result (no verdicts and subjects)`);
  return { run: run as RunFileView, path };
}

function ownedRows(root: string, area: string): RubricRow[] {
  const path = dataPath(`rubrics/${area}.json`, root);
  if (!existsSync(path)) throw new CannotScore(`no rubric ${path}`);
  return (JSON.parse(readFileSync(path, "utf8")) as { rows: RubricRow[] }).rows.filter((row) => row.owner === OWNER);
}

interface AreaCount {
  area: string;
  rows: RubricRow[];
  /** Per kit: the owned rows that pass. */
  passing: Map<string, Set<string>>;
}

/** Owned rows per kit that pass, for the areas asked. Cannot-run when the run is for another commit or lacks a kit. */
export function countAreas(ctx: Pr7Context, areas: readonly string[], rowFilter: (row: RubricRow) => boolean = () => true): { counts: AreaCount[]; notes: string[] } {
  const { run, path } = readRun(ctx);
  const notes: string[] = [`run ${path}${run.tier ? `, tier ${run.tier}` : ""}`];
  const head = ctx.head();
  if (head && run.commit && run.commit !== head) throw new CannotScore(`not measured: ${path} is for ${run.commit.slice(0, 9)}, not this head ${head.slice(0, 9)}; run bench again`);
  if (run.dirty) notes.push("the run was made on a dirty tree");
  const kits = ctx.gateKits();
  const subjectOf = new Map(run.subjects.map((subject) => [subject.id, subject.specId]));
  const present = new Set(run.subjects.map((subject) => subject.specId).filter((id): id is string => Boolean(id)));
  const missing = kits.filter((kit) => !present.has(kit));
  if (missing.length) throw new CannotScore(`not measured: ${path} has no verdicts on ${missing.join(", ")}`);
  const counts = areas.map((area) => {
    const rows = ownedRows(ctx.inputs.repoRoot, area).filter(rowFilter);
    const ids = new Set<string>(rows.map((row) => row.id));
    const passing = new Map(kits.map((kit) => [kit, new Set<string>()]));
    for (const verdict of run.verdicts) {
      const kit = subjectOf.get(verdict.subject);
      if (!kit || !passing.has(kit) || !ids.has(verdict.criterion) || verdict.status !== "pass") continue;
      passing.get(kit)!.add(verdict.criterion);
    }
    return { area, rows, passing };
  });
  return { counts, notes: [...notes, ...ctx.subsetNotes()] };
}

function worst(count: AreaCount): { kit: string; pass: number } {
  let low = { kit: "", pass: Number.POSITIVE_INFINITY };
  for (const [kit, rows] of count.passing) if (rows.size < low.pass) low = { kit, pass: rows.size };
  return low;
}

function kitLines(count: AreaCount): MeasureLine[] {
  return [...count.passing].map(([kit, rows]) => {
    const failing = count.rows.filter((row) => !rows.has(row.id)).map((row) => row.id.split("/")[1]);
    return { key: `${count.area} ${kit}`, n: count.rows.length, value: rows.size, detail: `${rows.size} of ${count.rows.length} owned rows pass${failing.length ? `; not passing: ${failing.slice(0, 12).join(", ")}${failing.length > 12 ? ", ..." : ""}` : ""}` };
  });
}

/** G7-R1 to G7-R3: owned rows of one area that pass on the worst kit. */
export function rubricArea(area: "cli" | "mcp" | "docs") {
  return async (ctx: Pr7Context): Promise<OrgMeasure> => {
    const { counts, notes } = countAreas(ctx, [area]);
    const low = worst(counts[0]!);
    return count(low.pass, kitLines(counts[0]!), [...notes, `worst kit ${low.kit}`]);
  };
}

/** G7-R4: buyer-first owned cli and mcp rows that do not pass on the worst kit of their area. */
export async function rubricBuyerFirst(ctx: Pr7Context): Promise<OrgMeasure> {
  const { counts, notes } = countAreas(ctx, ["cli", "mcp"], (row) => row.buyerFirst);
  let notPassing = 0;
  const lines: MeasureLine[] = [];
  for (const area of counts) {
    const low = worst(area);
    notPassing += area.rows.length - low.pass;
    lines.push(...kitLines(area));
  }
  return count(notPassing, lines, notes);
}
