// The criterion registry: every criterion of every area, from bench/criteria/index.ts.
import { CRITERIA } from "../criteria/index.js";
import { tierRank, type Criterion, type Tier } from "./criterion.js";
import { findRow, loadRubric } from "./rubric.js";
import { AREAS, type Area, type CriterionId, type OwnerPr, type RubricRow } from "./types.js";

export function allCriteria(): readonly Criterion[] {
  const seen = new Set<string>();
  for (const criterion of CRITERIA) {
    if (seen.has(criterion.id)) throw new Error(`bench: two criteria for ${criterion.id}`);
    seen.add(criterion.id);
  }
  return CRITERIA;
}

export interface CriteriaFilter {
  areas?: readonly Area[];
  ids?: readonly CriterionId[];
  /** Only rows this PR owns. */
  owner?: OwnerPr;
  /** Only criteria whose cheapest tier is at or below this tier. */
  tier?: Tier;
}

export function criteriaFor(filter: CriteriaFilter = {}, criteria: readonly Criterion[] = allCriteria()): Criterion[] {
  return criteria.filter((criterion) => {
    if (filter.areas && !filter.areas.includes(criterion.area)) return false;
    if (filter.ids && !filter.ids.includes(criterion.id)) return false;
    if (filter.owner !== undefined && findRow(criterion.id)?.owner !== filter.owner) return false;
    if (filter.tier && tierRank(criterion.tier) > tierRank(filter.tier)) return false;
    return true;
  });
}

/** Rubric rows with no criterion, optionally only those required by PR 1. */
export function rowsWithoutCriterion(options: { areas?: readonly Area[]; requiredBy1?: boolean } = {}, criteria: readonly Criterion[] = allCriteria()): RubricRow[] {
  const ids = new Set(criteria.map((criterion) => criterion.id));
  return (options.areas ?? AREAS)
    .flatMap((area) => loadRubric(area).rows)
    .filter((row) => !ids.has(row.id) && (!options.requiredBy1 || row.requiredBy === 1));
}
