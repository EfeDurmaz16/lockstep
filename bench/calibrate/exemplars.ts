// The gold-exemplar control (PLAN section 3): the same criteria, through the same drivers, on
// published SDKs everyone agrees are good. The control does not ask an exemplar to score A (the
// rubric asks more than the best public SDKs deliver; founder decision, 2026-11-23). It asks that
// the instrument reads the SDK correctly: every row below pass has a current written ruling in
// settlements.json, and the rows bench could not read (instrument-gap) stay within the ceiling of
// control.ts. A row a gold exemplar fails is a broken criterion until shown otherwise: it is fixed
// (version bump) or ruled with evidence. The exemplar's score is the area's reference line. bench/data/exemplars/<id>/ holds bindings.json (a lockstep.surface/v2 manifest
// for the operations the roles use), roles.json (bench.roles/v1) and host.json (how the host loads
// this SDK: client export, credentials, a Python interpreter and its requirements).
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PYTHON_HOST_SOURCE, type ClientSpec, type WorkerTarget } from "../../src/wirekit/index.js";
import { tierRank, type Criterion, type Tier } from "../core/criterion.js";
import { exemplarEntry, exemplarLock } from "../core/exemplars.js";
import { dataPath } from "../core/paths.js";
import { runProcess } from "../core/proc.js";
import { loadPolicy } from "../core/policy.js";
import { allCriteria } from "../core/registry.js";
import { loadRubric } from "../core/rubric.js";
import { pool, runCriterionOn } from "../core/runner.js";
import { scoreArea, type AreaScore } from "../core/scorecard.js";
import { resolveSubject } from "../core/subject.js";
import type { BenchEnv, HostHints, Subject, SurfaceArea, Verdict } from "../core/types.js";
import { controlLine, exemplarControl, type ExemplarControl } from "./control.js";
import { exemplarSettlementFor, loadSettlements, type ExemplarRuling, type SettlementsFile } from "./settle.js";

export interface ExemplarHostFile {
  schema: "bench.exemplar-host/v1";
  target: WorkerTarget;
  client?: ClientSpec;
  credentials?: Record<string, string>;
  /** Python exemplars: the interpreter and the requirements the wheel declares (uv resolves them once into its cache). */
  python?: { version: string; with: string[] };
  /** The env name the SDK reads its base URL from, when its constructor option is not `baseUrl`. */
  baseUrlEnv?: string;
  /** A TypeScript adapter (bench.exemplars/<id>/<file>, stored as .txt) whose construct builds the client. */
  adapter?: string;
  /** Why a surface of this exemplar cannot be driven yet (the rows that need the host are then unknown). */
  hostGap?: string;
}

/**
 * Exemplar hosts run with every non-local HTTP(S) request sent to a dead proxy, so an SDK that ignores
 * the base URL it was given fails locally instead of calling the real API with a canary key. Node
 * honors these with NODE_USE_ENV_PROXY=1; httpx and Go's net/http honor them by default.
 */
export const NO_EGRESS = ["HTTP_PROXY=http://127.0.0.1:9", "HTTPS_PROXY=http://127.0.0.1:9", "ALL_PROXY=http://127.0.0.1:9", "NO_PROXY=127.0.0.1,localhost,::1", "NODE_USE_ENV_PROXY=1"];

export interface ExemplarRun {
  exemplar: string;
  area: SurfaceArea;
  loaded: boolean;
  note: string;
  /** settled: the written ruling; open: a ruling not written yet; stale: a ruling written against another note. Only settled counts as settled. */
  verdicts: Array<Verdict & { settled?: string; open?: string; stale?: string; ruling?: ExemplarRuling | "open" }>;
  score?: AreaScore;
  /** The control rule on this run (control.ts): every below-pass row ruled, instrument gaps within the ceiling. */
  control: ExemplarControl;
  ms: number;
}

function hostFile(id: string, root: string): ExemplarHostFile | undefined {
  const path = dataPath(`exemplars/${id}/host.json`, root);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as ExemplarHostFile) : undefined;
}

/** Apply host.json to a loaded exemplar subject: client export, credentials, base URL env, the launcher behind NO_EGRESS. */
export function applyHostFile(subject: Subject, host: ExemplarHostFile | undefined, root: string, id: string): Subject {
  if (!host) return subject;
  const hints: HostHints = { ...(subject.hosts?.[host.target] ?? {}) };
  if (host.client) hints.client = host.client;
  if (host.credentials) hints.credentials = host.credentials;
  if (host.baseUrlEnv) hints.baseUrlEnv = host.baseUrlEnv;
  if (host.adapter) {
    const file = join(subject.root, `.bench-adapter-${host.adapter.replace(/\.txt$/, "")}`);
    writeFileSync(file, readFileSync(dataPath(`exemplars/${id}/${host.adapter}`, root), "utf8"));
    hints.adapter = file;
  }
  if (host.python) {
    const file = join(subject.root, ".bench-python-host.py");
    if (!existsSync(file)) writeFileSync(file, PYTHON_HOST_SOURCE);
    // --offline: the requirements were resolved by prepareExemplar() before the host starts behind NO_EGRESS.
    hints.hostCommand = { command: "/usr/bin/env", args: [...NO_EGRESS, "uv", "run", "--offline", "--no-project", "--python", host.python.version, ...pythonWith(host.python), "python", file] };
  } else if (host.target === "ts" || host.target === "cli" || host.target === "mcp") {
    hints.hostCommand = { command: "/usr/bin/env", args: [...NO_EGRESS, process.execPath, join(root, "dist", "src", "wirekit", "hosts", `${host.target}.js`), "--scratch", "."] };
  }
  const hosts = { ...(subject.hosts ?? {}), [host.target]: hints };
  // python-async reaches the same process as python.
  if (host.target === "python") hosts["python-async"] = hints;
  return { ...subject, hosts };
}

const pythonWith = (python: NonNullable<ExemplarHostFile["python"]>): string[] => python.with.flatMap((requirement) => ["--with", requirement]);

/**
 * Resolve what a host needs from the network once, before it runs behind NO_EGRESS: for a Python
 * exemplar, `uv run --with <requirements>` fills uv's cache so the host can start with --offline.
 */
export async function prepareExemplar(host: ExemplarHostFile | undefined): Promise<string | undefined> {
  if (!host?.python) return undefined;
  const run = await runProcess("uv", ["run", "--no-project", "--python", host.python.version, ...pythonWith(host.python), "python", "-c", "import sys; print(sys.version)"], { timeoutMs: 600_000 });
  return run.exit === 0 ? undefined : `uv could not resolve ${host.python.with.join(" ")} for Python ${host.python.version}: ${run.stderr.trim().split("\n").slice(-2).join(" ").slice(0, 200)}`;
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
      const host = hostFile(id, env.repoRoot);
      const prepared = await prepareExemplar(host);
      if (prepared) throw new Error(prepared);
      subject = applyHostFile(await resolveSubject({ kind: "exemplar", exemplar: id }, env), host, env.repoRoot, id);
    } catch (error) {
      runs.push(notRun(id, area, `could not load: ${error instanceof Error ? error.message : String(error)}`, started));
      log(`exemplar ${id}: could not load`);
      continue;
    }
    if (!subject.manifest) {
      runs.push(notRun(id, area, `no bindings: bench/data/exemplars/${id}/bindings.json is not written`, started));
      log(`exemplar ${id}: no bindings.json`);
      continue;
    }
    // One run per area the subject is a gold exemplar for (its own area first, then alsoAreas).
    for (const runArea of [area, ...(entry.alsoAreas ?? [])]) {
      const areaStarted = runArea === area ? started : performance.now();
      const criteria = every.filter((criterion) => criterion.area === runArea && criterion.subjectKinds.includes("exemplar") && tierRank(criterion.tier) <= tierRank(tier));
      const scratchRoot = join(env.cacheDir, "runs", `exemplar-${id}-${runArea}-${Date.now()}`);
      mkdirSync(scratchRoot, { recursive: true });
      const verdicts: ExemplarRun["verdicts"] = [];
      await pool(criteria, options.jobs ?? env.jobs, async (criterion) => {
        const verdict = await runCriterionOn(criterion, subject, { env, timeoutMs: 180_000, scratchRoot, exemplarId: id });
        verdicts.push(withRuling(verdict, id, settlements));
        log(`exemplar ${id} ${verdict.status.padEnd(14)} ${criterion.id} (${verdict.ms} ms): ${verdict.note}`);
      });
      verdicts.sort((a, b) => a.criterion.localeCompare(b.criterion));
      rmSync(scratchRoot, { recursive: true, force: true });
      const withCriterion = new Set(every.map((criterion) => criterion.id));
      const score = scoreArea(loadRubric(runArea, env.repoRoot), verdicts, [subject], policy, { withCriterion, ran: new Set(criteria.map((criterion) => criterion.id)) });
      const run = { exemplar: id, area: runArea, loaded: true, note: `${criteria.length} criteria of ${runArea} run`, verdicts, score };
      runs.push({ ...run, control: exemplarControl(run), ms: Math.round(performance.now() - areaStarted) });
    }
  }
  mkdirSync(env.cacheDir, { recursive: true });
  writeFileSync(join(env.cacheDir, "last-exemplars.json"), `${JSON.stringify(runs, null, 2)}\n`);
  return runs;
}

/** One exemplar verdict with its ruling from settlements.json: settled, open or stale; a pass or a not-applicable row needs none. */
export function withRuling(verdict: Verdict, exemplar: string, settlements: SettlementsFile): ExemplarRun["verdicts"][number] {
  const match = verdict.status === "pass" || verdict.status === "not-applicable" ? undefined : exemplarSettlementFor(settlements, verdict.criterion, exemplar, verdict.status, verdict.note);
  if (!match) return verdict;
  const text = `${match.entry.ruling}: ${match.entry.why}`;
  const ruled = { ...verdict, ruling: match.entry.ruling };
  return match.state === "settled" ? { ...ruled, settled: text } : match.state === "open" ? { ...ruled, open: text } : { ...ruled, stale: `${text} (written against: ${match.entry.note ?? "no stored note"})` };
}

function notRun(exemplar: string, area: SurfaceArea, note: string, started: number): ExemplarRun {
  const run = { exemplar, area, loaded: false, note, verdicts: [] };
  return { ...run, control: exemplarControl(run), ms: Math.round(performance.now() - started) };
}

/** The control over a whole run: every exemplar that was asked for passes it. An exemplar that could not be run does not. */
export function controlPasses(runs: readonly ExemplarRun[]): boolean {
  return runs.length > 0 && runs.every((run) => run.control.ok);
}

export function formatExemplars(runs: readonly ExemplarRun[]): string {
  const lines = ["bench exemplars: the gold control (the same criteria through the same drivers)", "passes for an exemplar when every below-pass row has a current ruling and instrument gaps stay within the ceiling; the score is the area's reference line, not a bar", ""];
  for (const run of runs) {
    if (!run.loaded) {
      lines.push(`${run.exemplar} (${run.area}): ${controlLine(run.control)}`);
      continue;
    }
    const count = (status: string) => run.verdicts.filter((verdict) => verdict.status === status).length;
    lines.push(`${run.exemplar} (${run.area}): ${count("pass")} pass, ${count("partial")} partial, ${count("fail")} fail, ${count("unknown")} unknown, ${count("not-applicable")} n/a of ${run.verdicts.length} run; reference score ${run.score ? (run.score.score * 100).toFixed(1) : "?"}% (grade ${run.score?.grade ?? "?"})`);
    lines.push(`  ${controlLine(run.control)}`);
    for (const row of run.control.unruled.filter((id) => !run.verdicts.some((verdict) => verdict.criterion === id))) lines.push(`  unknown  ${row.padEnd(16)} not run on this exemplar  [NO ruling]`);
    for (const verdict of run.verdicts.filter((entry) => entry.status !== "pass" && entry.status !== "not-applicable")) {
      const tag = verdict.settled ? `  [${verdict.settled.slice(0, 60)}]` : verdict.open ? "  [OPEN]" : verdict.stale ? "  [STALE ruling]" : "  [NO ruling]";
      lines.push(`  ${verdict.status.padEnd(8)} ${verdict.criterion.padEnd(16)} ${verdict.note.slice(0, 150)}${tag}`);
    }
  }
  const failed = runs.filter((run) => !run.control.ok);
  lines.push("");
  lines.push(controlPasses(runs) ? `exemplar control: PASS on ${runs.length} of ${runs.length} runs` : `exemplar control: FAIL on ${failed.length} of ${runs.length} runs (${failed.map((run) => `${run.exemplar}/${run.area}`).join(", ")})`);
  return `${lines.join("\n")}\n`;
}
