// The gold-exemplar control (PLAN section 3): the same criteria, through the same drivers, on
// published SDKs everyone agrees are good. A row a gold exemplar fails is a broken criterion until
// shown otherwise: it is fixed (version bump) or settled in writing (settlements.json and a ledger
// settlement entry). bench/data/exemplars/<id>/ holds bindings.json (a lockstep.surface/v2 manifest
// for the operations the roles use), roles.json (bench.roles/v1) and host.json (how the host loads
// this SDK: client export, credentials, a Python interpreter and its requirements).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PYTHON_HOST_SOURCE, type ClientSpec, type WorkerTarget } from "../../src/wirekit/index.js";
import { tierRank, type Criterion, type Tier } from "../core/criterion.js";
import { exemplarEntry, exemplarLock } from "../core/exemplars.js";
import { dataPath } from "../core/paths.js";
import { loadPolicy } from "../core/policy.js";
import { allCriteria } from "../core/registry.js";
import { loadRubric } from "../core/rubric.js";
import { pool, runCriterionOn } from "../core/runner.js";
import { scoreArea, type AreaScore } from "../core/scorecard.js";
import { resolveSubject } from "../core/subject.js";
import type { BenchEnv, HostHints, Subject, SurfaceArea, Verdict } from "../core/types.js";
import { exemplarSettlementFor, loadSettlements } from "./settle.js";

export interface ExemplarHostFile {
  schema: "bench.exemplar-host/v1";
  target: WorkerTarget;
  client?: ClientSpec;
  credentials?: Record<string, string>;
  /** Python exemplars: the interpreter and the requirements the wheel declares (uv resolves them once into its cache). */
  python?: { version: string; with: string[] };
  /** Why a surface of this exemplar cannot be driven yet (the rows that need the host are then unknown). */
  hostGap?: string;
}

export interface ExemplarRun {
  exemplar: string;
  area: SurfaceArea;
  loaded: boolean;
  note: string;
  verdicts: Array<Verdict & { settled?: string }>;
  score?: AreaScore;
  ms: number;
}

function hostFile(id: string, root: string): ExemplarHostFile | undefined {
  const path = dataPath(`exemplars/${id}/host.json`, root);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as ExemplarHostFile) : undefined;
}

/** Apply host.json to a loaded exemplar subject: client export, credentials, the Python launcher. */
export function applyHostFile(subject: Subject, host: ExemplarHostFile | undefined): Subject {
  if (!host) return subject;
  const hints: HostHints = { ...(subject.hosts?.[host.target] ?? {}) };
  if (host.client) hints.client = host.client;
  if (host.credentials) hints.credentials = host.credentials;
  if (host.python) {
    const file = join(subject.root, ".bench-python-host.py");
    if (!existsSync(file)) writeFileSync(file, PYTHON_HOST_SOURCE);
    hints.hostCommand = { command: "uv", args: ["run", "--no-project", "--python", host.python.version, ...host.python.with.flatMap((requirement) => ["--with", requirement]), "python", file] };
  }
  const hosts = { ...(subject.hosts ?? {}), [host.target]: hints };
  // python-async reaches the same process as python.
  if (host.target === "python") hosts["python-async"] = hints;
  return { ...subject, hosts };
}

export interface ExemplarOptions {
  tier?: Tier;
  ids?: string[];
  jobs?: number;
  log?: (line: string) => void;
  criteria?: readonly Criterion[];
}

export async function runExemplars(env: BenchEnv, options: ExemplarOptions = {}): Promise<ExemplarRun[]> {
  const log = options.log ?? (() => undefined);
  const lock = exemplarLock(env.repoRoot);
  const ids = options.ids?.length ? options.ids : lock.exemplars.map((entry) => entry.id);
  const tier = options.tier ?? "merge";
  const settlements = loadSettlements(env.repoRoot);
  const every = options.criteria ?? allCriteria();
  const policy = loadPolicy(env.repoRoot);
  const runs: ExemplarRun[] = [];
  for (const id of ids) {
    const started = performance.now();
    const entry = exemplarEntry(id, env.repoRoot);
    const area = entry.area;
    let subject: Subject;
    try {
      subject = applyHostFile(await resolveSubject({ kind: "exemplar", exemplar: id }, env), hostFile(id, env.repoRoot));
    } catch (error) {
      runs.push({ exemplar: id, area, loaded: false, note: `could not load: ${error instanceof Error ? error.message : String(error)}`, verdicts: [], ms: Math.round(performance.now() - started) });
      log(`exemplar ${id}: could not load`);
      continue;
    }
    if (!subject.manifest) {
      runs.push({ exemplar: id, area, loaded: false, note: `no bindings: bench/data/exemplars/${id}/bindings.json is not written`, verdicts: [], ms: Math.round(performance.now() - started) });
      log(`exemplar ${id}: no bindings.json`);
      continue;
    }
    const criteria = every.filter((criterion) => criterion.area === area && criterion.subjectKinds.includes("exemplar") && tierRank(criterion.tier) <= tierRank(tier));
    const scratchRoot = join(env.cacheDir, "runs", `exemplar-${id}-${Date.now()}`);
    mkdirSync(scratchRoot, { recursive: true });
    const verdicts: ExemplarRun["verdicts"] = [];
    await pool(criteria, options.jobs ?? env.jobs, async (criterion) => {
      const verdict = await runCriterionOn(criterion, subject, { env, timeoutMs: 180_000, scratchRoot, exemplarId: id });
      const settled = verdict.status === "pass" || verdict.status === "not-applicable" ? undefined : exemplarSettlementFor(settlements, verdict.criterion, id, verdict.status);
      verdicts.push(settled ? { ...verdict, settled: `${settled.ruling}: ${settled.why}` } : verdict);
      log(`exemplar ${id} ${verdict.status.padEnd(14)} ${criterion.id} (${verdict.ms} ms): ${verdict.note}`);
    });
    verdicts.sort((a, b) => a.criterion.localeCompare(b.criterion));
    const withCriterion = new Set(every.map((criterion) => criterion.id));
    const score = scoreArea(loadRubric(area, env.repoRoot), verdicts, [subject], policy, { withCriterion, ran: new Set(criteria.map((criterion) => criterion.id)) });
    runs.push({ exemplar: id, area, loaded: true, note: `${criteria.length} criteria of ${area} run`, verdicts, score, ms: Math.round(performance.now() - started) });
  }
  mkdirSync(env.cacheDir, { recursive: true });
  writeFileSync(join(env.cacheDir, "last-exemplars.json"), `${JSON.stringify(runs, null, 2)}\n`);
  return runs;
}

export function formatExemplars(runs: readonly ExemplarRun[]): string {
  const lines = ["bench exemplars: the gold control (the same criteria through the same drivers)", ""];
  for (const run of runs) {
    if (!run.loaded) {
      lines.push(`${run.exemplar} (${run.area}): not run: ${run.note}`);
      continue;
    }
    const count = (status: string) => run.verdicts.filter((verdict) => verdict.status === status).length;
    const unsettled = run.verdicts.filter((verdict) => (verdict.status === "fail" || verdict.status === "partial") && !verdict.settled);
    lines.push(`${run.exemplar} (${run.area}): ${count("pass")} pass, ${count("partial")} partial, ${count("fail")} fail, ${count("unknown")} unknown, ${count("not-applicable")} n/a of ${run.verdicts.length} run; score ${run.score ? (run.score.score * 100).toFixed(0) : "?"}% (grade ${run.score?.grade ?? "?"}); ${unsettled.length} failing rows unsettled`);
    for (const verdict of run.verdicts.filter((entry) => entry.status !== "pass" && entry.status !== "not-applicable")) {
      lines.push(`  ${verdict.status.padEnd(8)} ${verdict.criterion.padEnd(16)} ${verdict.note.slice(0, 150)}${verdict.settled ? `  [${verdict.settled.slice(0, 60)}]` : ""}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
