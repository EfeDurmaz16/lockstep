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
import { allCriteria, criteriaFor } from "./registry.js";
import { loadRubric } from "./rubric.js";
import { scoreArea, type AreaScore } from "./scorecard.js";
import { producerOf, resolveSubject, subjectLabel, SubjectUnavailable } from "./subject.js";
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
  plan: { areas?: Area[]; ids?: CriterionId[]; owner?: OwnerPr };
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
}

export function stickHashes(root: string): StickHashes {
  return {
    rubrics: treeHash(dataPath("rubrics", root)),
    criteria: treeHash(benchPath("criteria", root)),
    labels: treeHash(dataPath("labels", root)),
    budgets: treeHash(dataPath("budgets.json", root)),
    policy: sha256(treeHash(dataPath("policy.json", root)) + treeHash(benchPath("core/policy.ts", root)) + treeHash(benchPath("core/scorecard.ts", root))),
    corpus: treeHash(dataPath("corpus", root)),
  };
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
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`deadline: still running after ${options.timeoutMs} ms`)), options.timeoutMs);
    });
    try {
      const draft = await Promise.race([criterion.run(ctx), timeout]);
      return { ...base, status: draft.status, note: draft.note, evidence: draft.evidence, ms: Math.round(performance.now() - started) };
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ...base, status: "unknown", note: `could not run: ${message.split("\n")[0]}`, evidence: [{ kind: "text", summary: message.slice(0, 400) }], ms: Math.round(performance.now() - started) };
  } finally {
    await ctx.dispose();
  }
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
    const verdict = await runCriterionOn(criterion, subject, { env, facts, factCache, timeoutMs: config.criterionTimeoutMs, scratchRoot });
    verdicts.push(verdict);
    timings.push({ what: `${criterion.id} on ${subjectLabel(subject)}`, ms: verdict.ms });
    log(`${verdict.status.padEnd(14)} ${criterion.id} on ${subjectLabel(subject)} (${verdict.ms} ms): ${verdict.note}`);
  });

  // Facts on the tier's fact kits.
  const factResults: RunResult["facts"] = [];
  const factSubjects: Subject[] = [];
  if (plan.includeFacts && facts.length) {
    factSubjects.push(...(await Promise.all(config.factKits.map((specId) => resolve({ kind: "kit", specId })))).filter((subject): subject is Subject => Boolean(subject)));
    for (const subject of factSubjects) {
      for (const fact of facts) {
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
  const result: RunResult = {
    commit: env.commit,
    dirty: env.dirty,
    tier: plan.tier,
    plan: { ...(plan.areas ? { areas: plan.areas } : {}), ...(plan.ids ? { ids: plan.ids } : {}), ...(plan.owner !== undefined ? { owner: plan.owner } : {}) },
    startedAt,
    wallMs,
    verdicts: verdicts.sort((a, b) => a.criterion.localeCompare(b.criterion) || a.subject.localeCompare(b.subject)),
    areas: scores,
    facts: factResults,
    journeys: [],
    tools: [],
    perf: [],
    budget: { limitMs: config.budgetMs, ok: budgetOk(config, wallMs), slowest: timings.sort((a, b) => b.ms - a.ms).slice(0, 10) },
    hashes: stickHashes(env.repoRoot),
    subjects: subjects.map((subject) => ({ id: subject.id, label: subjectLabel(subject), kind: subject.kind, real: subject.real, ...(subject.specId ? { specId: subject.specId } : {}), ...(producerOf(subject) ? { producer: producerOf(subject)! } : {}) })),
    unresolved,
    tmpLeftovers: [...tmpAfter].filter((name) => !tmpBefore.has(name)).sort(),
  };
  mkdirSync(env.cacheDir, { recursive: true });
  writeFileSync(join(env.cacheDir, "last-run.json"), `${JSON.stringify(result, null, 2)}\n`);
  writeFileSync(join(env.cacheDir, `last-run-${plan.tier}.json`), `${JSON.stringify(result, null, 2)}\n`);
  rmSync(scratchRoot, { recursive: true, force: true });
  return result;
}
