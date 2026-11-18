// Selftest: every machine criterion must go red on each of its red fixtures, and every mutation a
// fixture makes must apply. A criterion that cannot fail measures nothing.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Criterion, FixtureContext } from "./criterion.js";
import { applyMutation, MutationNotApplied, type Mutation } from "./mutation.js";
import { allCriteria, criteriaFor } from "./registry.js";
import { runCriterionOn } from "./runner.js";
import { copySubject, refreshManifest, resolveSubject, subjectLabel } from "./subject.js";
import { loadTiers } from "./tiers.js";
import type { Area, BenchEnv, CriterionId, Subject, SubjectSpec, VerdictStatus } from "./types.js";

export interface SelftestRow {
  criterion: CriterionId;
  fixture: string;
  describe: string;
  got: VerdictStatus | "not-applied" | "error";
  note: string;
  ms: number;
}
export interface SelftestResult {
  ok: boolean;
  criteria: number;
  fixtures: number;
  notRed: Array<{ criterion: CriterionId; fixture: string; got: VerdictStatus | "error"; note: string }>;
  notApplied: Array<{ criterion: CriterionId; fixture: string; mutation: string }>;
  noFixture: CriterionId[];
  /** Reported, not gating: criteria with no passing base subject among their fixtures' bases. */
  neverGreen: CriterionId[];
  rows: SelftestRow[];
}

export interface SelftestOptions {
  areas?: readonly Area[];
  criteria?: readonly Criterion[];
  log?: (line: string) => void;
  /** Also run each criterion on the base subjects its fixtures started from (for neverGreen). Default true. */
  greenCheck?: boolean;
}

export async function selftest(ids: readonly CriterionId[] | "all", env: BenchEnv, options: SelftestOptions = {}): Promise<SelftestResult> {
  const log = options.log ?? (() => undefined);
  const every = options.criteria ?? allCriteria();
  // --area and --id add up: a criterion is chosen when its area or its id was named.
  const chosen =
    ids !== "all" && options.areas
      ? every.filter((criterion) => ids.includes(criterion.id) || options.areas!.includes(criterion.area))
      : criteriaFor({ ...(ids === "all" ? {} : { ids }), ...(options.areas ? { areas: options.areas } : {}) }, every);
  const config = loadTiers(env.repoRoot).nightly;
  const scratchRoot = join(env.cacheDir, "selftest", `${Date.now()}-${process.pid}`);
  mkdirSync(scratchRoot, { recursive: true });
  const result: SelftestResult = { ok: true, criteria: chosen.length, fixtures: 0, notRed: [], notApplied: [], noFixture: [], neverGreen: [], rows: [] };
  const baseCache = new Map<string, Promise<Subject>>();
  try {
    for (const criterion of chosen) {
      if (criterion.mode !== "machine") continue;
      if (criterion.redFixtures.length === 0) {
        result.noFixture.push(criterion.id);
        continue;
      }
      const bases: Subject[] = [];
      for (const fixture of criterion.redFixtures) {
        result.fixtures += 1;
        const started = performance.now();
        const scratch = join(scratchRoot, criterion.id.replace(/[^a-zA-Z0-9-]+/g, "_"), fixture.id);
        mkdirSync(scratch, { recursive: true });
        const ctx: FixtureContext = {
          scratch,
          base(spec: SubjectSpec) {
            const key = JSON.stringify(spec);
            let hit = baseCache.get(key);
            if (!hit) {
              hit = resolveSubject(spec, env);
              baseCache.set(key, hit);
            }
            return hit.then((subject) => {
              if (!bases.some((candidate) => candidate.id === subject.id)) bases.push(subject);
              return subject;
            });
          },
          async copy(subject) {
            return copySubject(subject, scratch);
          },
          async mutate(subject, ...mutations: Mutation[]) {
            const copy = copySubject(subject, scratch);
            for (const mutation of mutations) await applyMutation(copy.root, mutation);
            return refreshManifest(copy);
          },
          async canned(dir) {
            return resolveSubject({ kind: "fixture", dir }, env);
          },
        };
        let subject: Subject;
        try {
          subject = await fixture.build(ctx);
        } catch (error) {
          const ms = Math.round(performance.now() - started);
          if (error instanceof MutationNotApplied) {
            result.notApplied.push({ criterion: criterion.id, fixture: fixture.id, mutation: error.mutation });
            result.rows.push({ criterion: criterion.id, fixture: fixture.id, describe: fixture.describe, got: "not-applied", note: error.message, ms });
          } else {
            const note = error instanceof Error ? error.message.split("\n")[0]! : String(error);
            result.notRed.push({ criterion: criterion.id, fixture: fixture.id, got: "error", note: `fixture did not build: ${note}` });
            result.rows.push({ criterion: criterion.id, fixture: fixture.id, describe: fixture.describe, got: "error", note, ms });
          }
          log(`NOT BUILT ${criterion.id} / ${fixture.id}: ${error instanceof Error ? error.message : String(error)}`);
          continue;
        }
        const verdict = await runCriterionOn(criterion, subject, { env, timeoutMs: config.criterionTimeoutMs, scratchRoot: join(scratch, "run") });
        result.rows.push({ criterion: criterion.id, fixture: fixture.id, describe: fixture.describe, got: verdict.status, note: verdict.note, ms: verdict.ms });
        if (verdict.status !== "fail") result.notRed.push({ criterion: criterion.id, fixture: fixture.id, got: verdict.status, note: verdict.note });
        log(`${verdict.status === "fail" ? "red      " : "NOT RED  "} ${criterion.id} / ${fixture.id} (${verdict.ms} ms): ${verdict.note}`);
      }
      if (options.greenCheck !== false) {
        let green = false;
        for (const base of bases) {
          const verdict = await runCriterionOn(criterion, base, { env, timeoutMs: config.criterionTimeoutMs, scratchRoot: join(scratchRoot, "green") });
          log(`base     ${criterion.id} on ${subjectLabel(base)}: ${verdict.status}: ${verdict.note}`);
          if (verdict.status === "pass") green = true;
        }
        if (!green) result.neverGreen.push(criterion.id);
      }
    }
  } finally {
    rmSync(scratchRoot, { recursive: true, force: true });
  }
  result.ok = result.notRed.length === 0 && result.notApplied.length === 0 && result.noFixture.length === 0;
  return result;
}
