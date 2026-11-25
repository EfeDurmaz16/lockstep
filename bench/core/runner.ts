// The runner: provision subjects, run every selected criterion on every subject it applies to,
// read the facts, score the 15 areas against their rubric files, time it against the tier budget.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FACTS } from "../facts/index.js";
import { createRunContext } from "./context.js";
import { tierRank, type Criterion, type Tier } from "./criterion.js";
import type { Fact, FactResult } from "./fact.js";
import { runFact } from "./fact.js";
import type { PerfResultLike, StickHashes, ToolScoreLike } from "./ledger.js";
import { benchPath, dataPath, sha256, treeHash } from "./paths.js";
import { loadPolicy } from "./policy.js";
import { referencesFor, type AreaReference } from "./reference.js";
import { allCriteria, criteriaFor } from "./registry.js";
import { loadRubric } from "./rubric.js";
import { scoreArea, type AreaScore } from "./scorecard.js";
import { GenerateFailed, producerOf, resolveSubject, subjectLabel, SubjectUnavailable } from "./subject.js";
import { budgetOk, loadTiers } from "./tiers.js";
import { AREAS, isSurfaceArea, type Area, type BenchEnv, type CriterionId, type OwnerPr, type Producer, type Subject, type SubjectSpec, type Verdict } from "./types.js";

export interface RunPlan {
  tier: Tier;
  areas?: Area[];
  ids?: CriterionId[];
  /** Only rows this PR owns. */
  owner?: OwnerPr;
  /** Default: the tier's kit set from data/tiers.json. Given here, they replace it for every surface area. */
  subjects?: SubjectSpec[];
  includeFacts: boolean;
  includeJourneys: boolean;
  includeTruth: boolean;
  includePerf: boolean;
}

export interface JourneyResultLike {
  journey: string;
  ok: boolean;
  note: string;
  ms: number;
}

export interface SubjectInfo {
  id: string;
  label: string;
  kind: Subject["kind"];
  real: boolean;
  specId?: string;
  producer?: Producer;
}

export interface RunResult {
  commit: string;
  dirty: boolean;
  tier: Tier;
  plan: { areas?: Area[]; ids?: CriterionId[]; owner?: OwnerPr; facts?: boolean; journeys?: boolean; perf?: boolean; /** Spec ids that replaced the tier's kit set (bench run --kit). */ subjects?: string[] };
  /** The PR this run judges (perf rule 2's due date); "unknown" fails rule 2 closed. */
  pr?: OwnerPr | "unknown";
  startedAt: string;
  wallMs: number;
  verdicts: Verdict[];
  areas: AreaScore[];
  facts: Array<FactResult & { subject: string }>;
  journeys: JourneyResultLike[];
  tools: ToolScoreLike[];
  perf: PerfResultLike[];
  budget: { limitMs: number; ok: boolean; slowest: Array<{ what: string; ms: number }> };
  hashes: StickHashes;
  subjects: SubjectInfo[];
  unresolved: Array<{ spec: string; reason: string }>;
  /** New entries in the system temp dir after the run (AR-13 reads this). */
  tmpLeftovers: string[];
  /** Per surface area in the run: what the best public SDK scores on the same rubric (core/reference.ts). */
  references: AreaReference[];
}

/** The measuring code that is not a criterion (its hash is the run's `instrument`). */
export const INSTRUMENT_DIRS = ["core", "facts", "journeys", "truth", "perf", "train", "calibrate"];

export function stickHashes(root: string): StickHashes {
  return {
    rubrics: treeHash(dataPath("rubrics", root)),
    criteria: treeHash(benchPath("criteria", root)),
    labels: treeHash(dataPath("labels", root)),
    budgets: treeHash(dataPath("budgets.json", root)),
    policy: sha256(treeHash(dataPath("policy.json", root)) + treeHash(benchPath("core/policy.ts", root)) + treeHash(benchPath("core/scorecard.ts", root))),
    corpus: treeHash(dataPath("corpus", root)),
    tiers: treeHash(dataPath("tiers.json", root)),
    instrument: sha256(INSTRUMENT_DIRS.map((dir) => treeHash(benchPath(dir, root))).join("\n")),
  };
}

/** The stable name of a subject in the ledger: its spec id for kits, else its kind. */
export function subjectKey(info: Pick<SubjectInfo, "kind" | "specId">): string {
  return info.specId ?? info.kind;
}

/** What the ledger keeps of a run besides the area rows: per-kit cells, criterion versions, the kit set, facts and journeys. */
export function ledgerShapes(result: RunResult, tierKits: { kits: Record<string, string[]>; factKits: string[] }): {
  cells: Record<string, Verdict["status"]>;
  versions: Record<string, number>;
  kitSet: string[];
  facts: Array<{ key: string; ok: boolean }>;
  journeys: Array<{ journey: string; ok: boolean }>;
} {
  const keyOf = new Map(result.subjects.map((subject) => [subject.id, subjectKey(subject)]));
  const cells: Record<string, Verdict["status"]> = {};
  const versions: Record<string, number> = {};
  for (const verdict of result.verdicts) {
    cells[`${verdict.criterion}@${keyOf.get(verdict.subject) ?? verdict.subject}`] = verdict.status;
    versions[verdict.criterion] = verdict.version;
  }
  const kitSet = [...Object.entries(tierKits.kits).flatMap(([area, kits]) => kits.map((kit) => `${area}:${kit}`)), ...tierKits.factKits.map((kit) => `fact:${kit}`)].sort();
  const facts = result.facts.map((fact) => ({ key: `${fact.fact}@${keyOf.get(fact.subject) ?? fact.subject}`, ok: fact.ok })).sort((a, b) => a.key.localeCompare(b.key));
  const journeys = result.journeys.map((journey) => ({ journey: journey.journey, ok: journey.ok }));
  return { cells, versions, kitSet, facts, journeys };
}

/** A small promise pool. */
export async function pool<T>(items: readonly T[], jobs: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(jobs, items.length)) }, async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await work(item);
    }
  });
  await Promise.all(runners);
}

export interface CriterionRunOptions {
  env: BenchEnv;
  facts?: readonly Fact[];
  factCache?: Map<string, Promise<FactResult | undefined>>;
  timeoutMs: number;
  scratchRoot: string;
  exemplarId?: string;
}

/** Run one criterion on one subject: applies() then run() under a deadline. Never throws. */
export async function runCriterionOn(criterion: Criterion, subject: Subject, options: CriterionRunOptions): Promise<Verdict> {
  const started = performance.now();
  const base = { criterion: criterion.id, version: criterion.version, subject: subject.id };
  if (!criterion.subjectKinds.includes(subject.kind)) {
    return { ...base, status: "not-applicable", note: `the criterion judges ${criterion.subjectKinds.join(", ")} subjects, not ${subject.kind}`, evidence: [], ms: 0 };
  }
  const scratch = join(options.scratchRoot, criterion.id.replace(/[^a-zA-Z0-9-]+/g, "_"), subject.id);
  const deadline = Date.now() + options.timeoutMs;
  const ctx = createRunContext({
    env: options.env,
    subject,
    scratch,
    deadline,
    facts: options.facts ?? FACTS,
    factCache: options.factCache ?? new Map(),
    ...(options.exemplarId ? { exemplarId: options.exemplarId } : {}),
  });
  try {
    const applies = criterion.applies(ctx);
    if (applies !== true) return { ...base, status: "not-applicable", note: applies.na, evidence: [], ms: Math.round(performance.now() - started) };
    ctx.begin();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`deadline: still running after ${options.timeoutMs} ms`)), options.timeoutMs);
    });
    try {
      const draft = await Promise.race([criterion.run(ctx), timeout]);
      return specCapped({ ...base, status: draft.status, note: draft.note, evidence: draft.evidence, ms: Math.round(performance.now() - started) }, ctx.wireProblems());
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return specCapped({ ...base, status: "unknown", note: `could not run: ${message.split("\n")[0]}`, evidence: [{ kind: "text", summary: message.slice(0, 400) }], ms: Math.round(performance.now() - started) }, ctx.wireProblems());
  } finally {
    await ctx.dispose();
  }
}

/**
 * A request that is not what the spec describes, or a spec operation the subject does not serve,
 * fails the criterion whatever it concluded: the property it measured was measured on a call the
 * real API would answer differently (or could not be made). Not-applicable and fail stand.
 */
export function specCapped(verdict: Verdict, problems: readonly string[]): Verdict {
  if (problems.length === 0 || verdict.status === "fail" || verdict.status === "not-applicable") return verdict;
  const more = problems.length > 1 ? ` (and ${problems.length - 1} more)` : "";
  return {
    ...verdict,
    status: "fail",
    note: `spec check: ${problems[0]}${more}; the criterion said ${verdict.status}: ${verdict.note}`,
    evidence: [...verdict.evidence, { kind: "wire", summary: `the requests differ from the spec: ${problems.slice(0, 5).join("; ")}`.slice(0, 600) }],
  };
}

function tmpEntries(): Set<string> {
  try {
    return new Set(readdirSync(tmpdir()));
  } catch {
    return new Set();
  }
}

export interface RunOptions {
  criteria?: readonly Criterion[];
  facts?: readonly Fact[];
  log?: (line: string) => void;
}

export async function runBench(plan: RunPlan, env: BenchEnv, options: RunOptions = {}): Promise<RunResult> {
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const tmpBefore = tmpEntries();
  const log = options.log ?? (() => undefined);
  const tiers = loadTiers(env.repoRoot);
  const config = tiers[plan.tier];
  const policy = loadPolicy(env.repoRoot);
  const facts = options.facts ?? FACTS;
  const areas = plan.areas ?? [...AREAS];
  const every = options.criteria ?? allCriteria();
  const selected = criteriaFor({ areas, ...(plan.ids ? { ids: plan.ids } : {}), ...(plan.owner !== undefined ? { owner: plan.owner } : {}), tier: plan.tier }, every);
  const runId = `${startedAt.replace(/[:.]/g, "-")}-${process.pid}`;
  const scratchRoot = join(env.cacheDir, "runs", runId);
  mkdirSync(scratchRoot, { recursive: true });

  // Subjects: one per distinct spec, resolved once.
  const resolved = new Map<string, Promise<Subject | undefined>>();
  const unresolved: RunResult["unresolved"] = [];
  const timings: Array<{ what: string; ms: number }> = [];
  const resolve = (spec: SubjectSpec): Promise<Subject | undefined> => {
    const key = JSON.stringify(spec);
    let hit = resolved.get(key);
    if (!hit) {
      const begun = performance.now();
      hit = resolveSubject(spec, env).then(
        (subject) => {
          timings.push({ what: `subject ${subjectLabel(subject)}`, ms: Math.round(performance.now() - begun) });
          return subject;
        },
        (error: unknown) => {
          // A kit whose generate failed is judged, not dropped: its area's criteria fail on it.
          if (error instanceof GenerateFailed) {
            log(`subject ${subjectLabel(error.subject)}: ${error.message}`);
            return error.subject;
          }
          unresolved.push({ spec: key, reason: error instanceof Error ? error.message.split("\n")[0]! : String(error) });
          if (!(error instanceof SubjectUnavailable)) log(`subject ${key}: ${error instanceof Error ? error.message : String(error)}`);
          return undefined;
        },
      );
      resolved.set(key, hit);
    }
    return hit;
  };
  const specsFor = (area: Area): SubjectSpec[] => {
    if (!isSurfaceArea(area)) return [{ kind: "tool" }];
    if (plan.subjects) return plan.subjects;
    return config.kits[area].map((specId) => ({ kind: "kit", specId }) as SubjectSpec);
  };
  const areaSubjects = new Map<Area, Subject[]>();
  const needed = new Set(selected.map((criterion) => criterion.area));
  for (const area of areas) {
    if (!needed.has(area)) {
      areaSubjects.set(area, []);
      continue;
    }
    const subjects = (await Promise.all(specsFor(area).map(resolve))).filter((subject): subject is Subject => Boolean(subject));
    areaSubjects.set(area, subjects);
  }
  log(`subjects ready in ${Math.round(performance.now() - started)} ms`);

  // Criteria x subjects.
  const tasks = selected.flatMap((criterion) => (areaSubjects.get(criterion.area) ?? []).map((subject) => ({ criterion, subject })));
  const verdicts: Verdict[] = [];
  const factCache = new Map<string, Promise<FactResult | undefined>>();
  await pool(tasks, env.jobs, async ({ criterion, subject }) => {
    const verdict = subject.generateFailed && criterion.subjectKinds.includes("kit")
      ? { criterion: criterion.id, version: criterion.version, subject: subject.id, status: "fail" as const, note: `the build shipped no kit for this spec: ${subject.generateFailed}`, evidence: [{ kind: "exit" as const, summary: subject.generateFailed.slice(0, 400) }], ms: 0 }
      : await runCriterionOn(criterion, subject, { env, facts, factCache, timeoutMs: criterion.timeoutMs ?? config.criterionTimeoutMs, scratchRoot });
    verdicts.push(verdict);
    timings.push({ what: `${criterion.id} on ${subjectLabel(subject)}`, ms: verdict.ms });
    log(`${verdict.status.padEnd(14)} ${criterion.id} on ${subjectLabel(subject)} (${verdict.ms} ms): ${verdict.note}`);
  });

  // Facts on the tier's fact kits.
  const factResults: RunResult["facts"] = [];
  const factSubjects: Subject[] = [];
  if (plan.includeFacts && facts.length) {
    factSubjects.push(...(await Promise.all(config.factKits.map((specId) => resolve({ kind: "kit", specId })))).filter((subject): subject is Subject => Boolean(subject)));
    // kit.compiles also runs on every surface tier kit, the ones whose generate failed included, so a
    // kit that cannot be built is a false fact and not a silent gap.
    const compileOnly = [...new Map([...areaSubjects.entries()].filter(([area]) => isSurfaceArea(area)).flatMap(([, subjects]) => subjects).filter((subject) => subject.kind === "kit").map((subject) => [subject.id, subject])).values()].filter(
      (subject) => !factSubjects.some((candidate) => candidate.id === subject.id),
    );
    const plannedFacts: Array<{ subject: Subject; facts: readonly Fact[] }> = [
      ...factSubjects.map((subject) => ({ subject, facts: subject.generateFailed ? facts.filter((fact) => fact.id === "kit.compiles") : facts })),
      ...compileOnly.map((subject) => ({ subject, facts: facts.filter((fact) => fact.id === "kit.compiles") })),
    ];
    factSubjects.push(...compileOnly);
    for (const { subject, facts: subjectFacts } of plannedFacts) {
      for (const fact of subjectFacts) {
        const begun = performance.now();
        const ctx = createRunContext({ env, subject, scratch: join(scratchRoot, "facts", fact.id, subject.id), deadline: Date.now() + config.criterionTimeoutMs, facts, factCache });
        try {
          const result = await runFact(fact, ctx);
          factResults.push({ ...result, subject: subject.id });
          log(`fact ${result.ok ? "ok   " : "FALSE"} ${fact.id} on ${subjectLabel(subject)}: ${result.note}`);
        } catch (error) {
          factResults.push({ fact: fact.id, readings: [], ok: false, note: `could not read: ${error instanceof Error ? error.message : String(error)}`, subject: subject.id });
        } finally {
          await ctx.dispose();
          timings.push({ what: `fact ${fact.id} on ${subjectLabel(subject)}`, ms: Math.round(performance.now() - begun) });
        }
      }
    }
  }

  // Score every area in scope against its full rubric.
  // A row whose criterion this plan filtered out (by --id or --owner) is "not run" and the area is then
  // ungraded. A row whose criterion belongs to a later tier is simply unknown in this tier.
  const withCriterion = new Set(every.map((criterion) => criterion.id));
  const filtered = Boolean(plan.ids) || plan.owner !== undefined;
  const ran = new Set(every.filter((criterion) => selected.includes(criterion) || (!filtered && tierRank(criterion.tier) > tierRank(plan.tier))).map((criterion) => criterion.id));
  const scores = areas.map((area) =>
    scoreArea(
      loadRubric(area, env.repoRoot),
      verdicts.filter((verdict) => verdict.criterion.startsWith(`${area}/`)),
      areaSubjects.get(area) ?? [],
      policy,
      { withCriterion, ran, partialPlan: filtered },
    ),
  );

  const wallMs = Math.round(performance.now() - started);
  const subjects = [...new Map([...[...areaSubjects.values()].flat(), ...factSubjects].map((subject) => [subject.id, subject])).values()];
  const tmpAfter = tmpEntries();
  const hashes = stickHashes(env.repoRoot);
  const result: RunResult = {
    commit: env.commit,
    dirty: env.dirty,
    tier: plan.tier,
    plan: { ...(plan.areas ? { areas: plan.areas } : {}), ...(plan.ids ? { ids: plan.ids } : {}), ...(plan.owner !== undefined ? { owner: plan.owner } : {}), ...(plan.subjects ? { subjects: plan.subjects.map((spec) => (spec.kind === "kit" ? spec.specId : spec.kind)) } : {}), facts: plan.includeFacts, journeys: plan.includeJourneys, perf: plan.includePerf },
    startedAt,
    wallMs,
    verdicts: verdicts.sort((a, b) => a.criterion.localeCompare(b.criterion) || a.subject.localeCompare(b.subject)),
    areas: scores,
    facts: factResults,
    journeys: [],
    tools: [],
    perf: [],
    budget: { limitMs: config.budgetMs, ok: budgetOk(config, wallMs), slowest: timings.sort((a, b) => b.ms - a.ms).slice(0, 10) },
    hashes,
    subjects: subjects.map((subject) => ({ id: subject.id, label: subjectLabel(subject), kind: subject.kind, real: subject.real, ...(subject.specId ? { specId: subject.specId } : {}), ...(producerOf(subject) ? { producer: producerOf(subject)! } : {}) })),
    unresolved,
    tmpLeftovers: [...tmpAfter].filter((name) => !tmpBefore.has(name)).sort(),
    references: referencesFor(areas, env.repoRoot, hashes),
  };
  mkdirSync(env.cacheDir, { recursive: true });
  writeFileSync(join(env.cacheDir, "last-run.json"), `${JSON.stringify(result, null, 2)}\n`);
  writeFileSync(join(env.cacheDir, `last-run-${plan.tier}.json`), `${JSON.stringify(result, null, 2)}\n`);
  rmSync(scratchRoot, { recursive: true, force: true });
  return result;
}
