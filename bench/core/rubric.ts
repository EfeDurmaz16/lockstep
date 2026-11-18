// Rubric row files: bench/data/rubrics/<area>.json. They are the denominator of every grade.
import { existsSync, readFileSync } from "node:fs";
import { AREAS, isArea, type Area, type CriterionId, type Rubric, type RubricRow } from "./types.js";
import { dataPath, sha256, treeHash } from "./paths.js";

const cache = new Map<string, Rubric>();

function check(rubric: Rubric, path: string): Rubric {
  if (rubric.schema !== "bench.rubric/v1") throw new Error(`${path}: schema is not bench.rubric/v1`);
  if (!isArea(rubric.area)) throw new Error(`${path}: unknown area ${String(rubric.area)}`);
  const seen = new Set<string>();
  for (const row of rubric.rows) {
    if (!row.id.startsWith(`${rubric.area}/`)) throw new Error(`${path}: row ${row.id} is not in area ${rubric.area}`);
    if (seen.has(row.id)) throw new Error(`${path}: row ${row.id} appears twice`);
    seen.add(row.id);
    if (row.mode !== "machine" && row.mode !== "judged") throw new Error(`${path}: row ${row.id} has mode ${String(row.mode)}`);
    if (!Number.isInteger(row.owner) || row.owner < 1 || row.owner > 10) throw new Error(`${path}: row ${row.id} has owner ${String(row.owner)}`);
  }
  return rubric;
}

export function rubricPath(area: Area, root?: string): string {
  return dataPath(`rubrics/${area}.json`, root);
}

export function loadRubric(area: Area, root?: string): Rubric {
  const path = rubricPath(area, root);
  const key = `${path}`;
  const hit = cache.get(key);
  if (hit) return hit;
  if (!existsSync(path)) throw new Error(`bench: no rubric file for ${area} at ${path}`);
  const rubric = check(JSON.parse(readFileSync(path, "utf8")) as Rubric, path);
  cache.set(key, rubric);
  return rubric;
}

export function allRows(root?: string): RubricRow[] {
  return AREAS.flatMap((area) => loadRubric(area, root).rows);
}

export function findRow(id: string, root?: string): RubricRow | undefined {
  const area = id.split("/")[0] ?? "";
  if (!isArea(area)) return undefined;
  return loadRubric(area, root).rows.find((row) => row.id === id);
}

export function areaOf(id: CriterionId | string): Area {
  const area = id.split("/")[0] ?? "";
  if (!isArea(area)) throw new Error(`bench: ${id} does not start with an area`);
  return area;
}

/** sha256 over every rubric file (the ledger's comparability hash). */
export function rubricSha256(root?: string): string {
  return treeHash(dataPath("rubrics", root));
}

export function rowSha256(row: RubricRow): string {
  return sha256(JSON.stringify([row.id, row.rule, row.buyerFirst, row.owner, row.mode]));
}
