// fleet-report rows of PR 4 (design-pr4.md 9.2): FR-14 to FR-18. This file also holds the reader
// helpers the published-audit reader rows (PA-13 to PA-16) share. Every row drives
// `lockstep read SOURCE --json` (design-pr4.md 2.13) on pinned clones and reads the lockstep.read/v1
// JSON; measuring bench code never imports src/read. Clones are fetched by sha into the bench cache
// once (no hooks, no credentials, depth 1) and reused by every row and every run.
//
// Scope by tier. FR-15 and FR-16 are stage rows: on the 12-source smoke set
// (bench/data/corpus/reader-smoke.json) when the runner gives them the stage time, and on every
// pinned source of fleets.lock when it gives them more (merge, nightly). A run that reaches its
// deadline before every source was read says so: unknown with the count, never pass.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { parseOperationKey } from "../../../src/match/key.js";
import { asVerb, pathShape } from "../../../src/match/route.js";
import { stratifiedSample, wilson } from "../../../src/stats/index.js";
import { defineCriterion, type FixtureContext, type RunContext } from "../../core/criterion.js";
import { ensureSpec } from "../../core/kits.js";
import { listFiles, repoRoot } from "../../core/paths.js";
import { runProcess } from "../../core/proc.js";
import { loadTiers } from "../../core/tiers.js";
import type { ToolResult } from "../../core/tools.js";
import type { EvidenceRef, Subject } from "../../core/types.js";
import { absent, canned, cannedTree, crashed, dataPathOf, exitLine, jsonOf, labelsOf, lastLine, memoScope, printed, runOnce, SYSTEM } from "../check-engine/support.js";

const TOOL = SYSTEM;

// ------------------------------------------------------------------------------------------------
// The lockstep.read/v1 document (design-pr4.md 2.2 and 2.13), as bench reads it: every field optional,
// so a build that leaves one out is judged on what it printed, not refused by a parser.
// ------------------------------------------------------------------------------------------------

/** The typed reasons a source may be not judged (design-pr4.md 2.2 AbstainCode). */
export const ABSTAIN_CODES = [
  "generic-client",
  "graphql",
  "binary-distribution",
  "no-source-in-repo",
  "dynamic-dispatch",
  "build-time-generated",
  "unsupported-language",
  "call-style-unread",
  "no-http-sites",
  "timeout",
  "reader-failed",
] as const;

export interface ReadRef {
  file?: string;
  line?: number;
}
export interface ReadFact {
  id?: string;
  verb?: string;
  pathTemplate?: string;
  shape?: string;
  operationId?: string;
  method?: string;
  impl?: string;
  site?: ReadRef;
  via?: Array<{ at?: ReadRef; symbol?: string; rule?: string }>;
  provenance?: Record<string, string | undefined>;
  language?: string;
}
export interface ReadModel {
  schema?: string;
  kind?: string;
  languages?: string[];
  requests?: ReadFact[];
  methods?: Array<{ callPath?: string; impl?: string; requests?: string[] }>;
  unread?: unknown[];
  graphShare?: number;
  answerKeyRecall?: number;
  abstain?: { code?: string; detail?: string } | null;
}
export interface ReadDoc {
  schema?: string;
  model?: ReadModel;
  claims?: { judged?: boolean; claims?: Array<{ kind?: string; operationKey?: string }> };
  findings?: Array<{ kind?: string; severity?: string; operationKey?: string; operations?: string[] }>;
}

// ------------------------------------------------------------------------------------------------
// Data sets. A fixture carries its own corpus files under <root>/corpus/ and labels under
// <root>/labels/; a tool subject reads bench/data.
// ------------------------------------------------------------------------------------------------

export interface FleetsLock {
  orgs: Array<{
    org: string;
    stratum: string;
    heldOut?: boolean;
    docs?: string;
    sources: Array<{ label: string; repo: string; sha: string; subdir?: string }>;
  }>;
}
export interface ReaderSmoke {
  schema: string;
  seed: string;
  sources: Array<{ org: string; label: string; repo: string; sha: string; stratum: string; language: string; subdir?: string }>;
}
interface SdkTruthLock {
  sdks: Array<{ id: string; org?: string; language?: string; source?: string }>;
}

/** A file of bench/data/corpus (a fixture's own <root>/corpus/), parsed, or undefined. */
export function corpusFile<T>(ctx: RunContext, name: string): T | undefined {
  const path = dataPathOf(ctx, join("corpus", name));
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : undefined;
}

/** Every JSON label file under a label folder (glob <dir>/**\/*.json), with parse errors apart. */
export function labelFolder<T>(ctx: RunContext, dir: string, skip: (name: string) => boolean = () => false): { files: Array<{ rel: string; body: T }>; broken: string[] } | undefined {
  const base = ctx.subject.kind === "fixture" ? join(ctx.subject.root, "labels", dir) : ctx.dataPath(join("labels", dir));
  if (!existsSync(base)) return undefined;
  const files: Array<{ rel: string; body: T }> = [];
  const broken: string[] = [];
  for (const rel of listFiles(base).filter((name) => name.endsWith(".json") && !skip(name.split("/").at(-1)!))) {
    try {
      files.push({ rel, body: JSON.parse(readFileSync(join(base, rel), "utf8")) as T });
    } catch {
      broken.push(rel);
    }
  }
  return { files, broken };
}

/** The LanguageId (design-pr4.md 2.1) a fleets.lock label names, or undefined (cli, mcp, rust, kotlin...). */
export function languageOfLabel(label: string): string | undefined {
  const words = new Set(label.toLowerCase().split(/[-_]/));
  const any = (...names: string[]): boolean => names.some((name) => words.has(name));
  if (any("csharp", "dotnet")) return "csharp";
  if (any("python", "py")) return "python";
  if (any("go", "golang", "godo")) return "go";
  if (any("java")) return "java";
  if (any("php")) return "php";
  if (any("ruby", "rb", "gem")) return "ruby";
  if (any("js", "javascript")) return "js";
  if (any("ts", "typescript", "node")) return "ts";
  return undefined;
}

/**
 * The reader smoke set: 12 sources drawn once with stratifiedSample (stratum: the fleets.lock
 * stratum, then language) from the sources of the orgs that are not held out and whose label names a
 * LanguageId. The committed file was drawn by this function with seed reader-smoke-2026-11-18.
 */
export function drawReaderSmoke(lock: FleetsLock, seed: string, total = 12): ReaderSmoke {
  const items = lock.orgs
    .filter((org) => !org.heldOut)
    .flatMap((org) =>
      org.sources.flatMap((source) => {
        const language = languageOfLabel(source.label);
        return language ? [{ org: org.org, label: source.label, repo: source.repo, sha: source.sha, stratum: org.stratum, language, ...(source.subdir ? { subdir: source.subdir } : {}) }] : [];
      }),
    );
  const strata = stratifiedSample(items, (item) => `${item.stratum}/${item.language}`, { seed, total });
  return { schema: "bench.reader-smoke/v1", seed, sources: strata.flatMap((stratum) => stratum.sample) };
}

// ------------------------------------------------------------------------------------------------
// Sources, clones and reads.
// ------------------------------------------------------------------------------------------------

/** One source to read: a pinned clone (repo and sha) or a registry argument (npm:, pypi:, github:). */
export interface SourceRow {
  id: string;
  repo?: string;
  sha?: string;
  subdir?: string;
  /** Passed to lockstep read as is when there is no pinned clone. */
  arg?: string;
  org?: string;
  label?: string;
  stratum?: string;
  language?: string;
  heldOut: boolean;
}

export function pinnedRows(lock: FleetsLock): SourceRow[] {
  return lock.orgs.flatMap((org) =>
    org.sources.map((source) => {
      const language = languageOfLabel(source.label);
      return {
        id: `${org.org}/${source.label}`,
        repo: source.repo,
        sha: source.sha,
        ...(source.subdir ? { subdir: source.subdir } : {}),
        org: org.org,
        label: source.label,
        stratum: org.stratum,
        ...(language ? { language } : {}),
        heldOut: Boolean(org.heldOut),
      };
    }),
  );
}

/** A slot gate: at most `size` holders; a released slot passes straight to the next waiter. */
class Gate {
  private active = 0;
  private readonly queue: Array<() => void> = [];
  constructor(private readonly size: number) {}
  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.active < this.size) this.active += 1;
    else await new Promise<void>((resolve) => this.queue.push(resolve));
    try {
      return await work();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.active -= 1;
    }
  }
}

/** Reads in one bench process share one gate (8 at most, design-pr4.md 9.3), clones another. */
const readGate = new Gate(Math.max(1, Math.min(8, availableParallelism() - 1)));
const cloneGate = new Gate(4);

/** The bench kills a read after 90 s: a read still going then is a hang (FR-16). */
export const READ_KILL_MS = 90_000;
/** The reader's deadline is 60 s; 5 s more covers process start and printing the JSON. */
export const ENDS_WITHIN_MS = 65_000;
const START_MARGIN_MS = READ_KILL_MS + 5_000;
const CLONE_MS = 300_000;
const MIN_FREE_BYTES = 10 * 1024 ** 3;
const CLONE_DONE = join(".git", "bench-clone-ok");
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA = /^[0-9a-f]{40}$/;
/** git never reads the user's config, a credential helper or a hook, and never prompts. */
const GIT_ENV = { GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_LFS_SKIP_SMUDGE: "1" };

type CloneResult = { path: string } | { stopped: string };
const clones = new Map<string, Promise<CloneResult>>();

/** A clone of repo at sha in the bench cache (a fixture: a path under its root that is never read). */
export function pinnedClone(ctx: RunContext, repo: string, sha: string): Promise<CloneResult> {
  if (!REPO.test(repo) || !SHA.test(sha)) return Promise.resolve({ stopped: `${repo}@${sha} is not a GitHub org/repo with a 40-hex sha` });
  const name = `${repo.replace("/", "__")}@${sha}`;
  if (ctx.subject.kind === "fixture") return Promise.resolve({ path: join(ctx.subject.root, "clones", name) });
  const dir = join(ctx.cacheDir, "reader-clones", name);
  if (existsSync(join(dir, CLONE_DONE))) return Promise.resolve({ path: dir });
  let hit = clones.get(dir);
  if (!hit) {
    hit = cloneGate.run(() => cloneInto(dir, repo, sha, ctx.deadline));
    clones.set(dir, hit);
    void hit.then((result) => {
      if ("stopped" in result) clones.delete(dir);
    });
  }
  return hit;
}

async function cloneInto(dir: string, repo: string, sha: string, deadline: number): Promise<CloneResult> {
  if (existsSync(join(dir, CLONE_DONE))) return { path: dir };
  const root = join(dir, "..");
  mkdirSync(root, { recursive: true });
  try {
    const disk = statfsSync(root);
    if (disk.bavail * disk.bsize < MIN_FREE_BYTES) return { stopped: `less than 10 GB free under the bench cache; ${repo} was not cloned` };
  } catch {
    // statfs is missing on this platform: clone anyway.
  }
  const timeoutMs = Math.min(CLONE_MS, deadline - Date.now() - START_MARGIN_MS);
  if (timeoutMs < 10_000) return { stopped: `no time left before the deadline to clone ${repo}` };
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  const part = `${dir}.part-${process.pid}-${Math.random().toString(16).slice(2, 8)}`;
  mkdirSync(part, { recursive: true });
  try {
    const steps: Array<{ args: string[]; ms: number }> = [
      { args: ["init", "--quiet"], ms: 30_000 },
      { args: ["fetch", "--quiet", "--depth", "1", "--no-tags", `https://github.com/${repo}.git`, sha], ms: timeoutMs },
      { args: ["checkout", "--quiet", "FETCH_HEAD"], ms: 120_000 },
    ];
    for (const step of steps) {
      const done = await runProcess("git", ["-c", "core.hooksPath=/dev/null", "-c", "credential.helper=", "-c", "advice.detachedHead=false", ...step.args], { cwd: part, env: GIT_ENV, timeoutMs: step.ms, maxBytes: 64 * 1024 });
      if (done.exit !== 0) return { stopped: `git ${step.args[0]} of ${repo}@${sha.slice(0, 12)} failed${done.timedOut ? " (timed out)" : ""}: ${lastLine(done.stderr) || `exit ${done.exit}`}` };
    }
    writeFileSync(join(part, CLONE_DONE), `${repo}@${sha}\n`);
    try {
      renameSync(part, dir);
    } catch {
      if (!existsSync(join(dir, CLONE_DONE))) throw new Error(`could not move the clone of ${repo} into the cache`);
    }
    return { path: dir };
  } catch (error) {
    return { stopped: error instanceof Error ? error.message : String(error) };
  } finally {
    rmSync(part, { recursive: true, force: true });
  }
}

export interface ReadOutcome {
  row: SourceRow;
  /** The argument lockstep read got (a clone path or a registry source). */
  arg?: string;
  result?: ToolResult;
  doc?: ReadDoc;
  model?: ReadModel;
  /** The source could not be read: clone failed, or the deadline came first (`late`). */
  stopped?: string;
  late?: boolean;
}

const reads = new Map<string, Promise<ToolResult | undefined>>();

/** lockstep read ARG --json EXTRA, through the read gate; undefined when the deadline came first. */
function readOnce(ctx: RunContext, args: string[]): Promise<ToolResult | undefined> {
  const key = ctx.subject.kind === "tool" ? `${memoScope(ctx)}\0${JSON.stringify(args)}` : "";
  const hit = key ? reads.get(key) : undefined;
  if (hit) return hit;
  const started = readGate.run(async () => (Date.now() + START_MARGIN_MS > ctx.deadline ? undefined : runOnce(ctx, "read", args, { timeoutMs: READ_KILL_MS })));
  if (key) {
    reads.set(key, started);
    void started.then((result) => {
      if (!result) reads.delete(key);
    });
  }
  return started;
}

/** Read one source; `extra` follows `--json` (--claims, --spec f, --kind cli, ...). */
export async function readRow(ctx: RunContext, row: SourceRow, extra: readonly string[] = []): Promise<ReadOutcome> {
  let arg = row.arg;
  if (!arg) {
    if (!row.repo || !row.sha) return { row, stopped: "no repo and sha to clone" };
    if (Date.now() + START_MARGIN_MS > ctx.deadline) return { row, stopped: "not read before the deadline", late: true };
    const clone = await pinnedClone(ctx, row.repo, row.sha);
    if ("stopped" in clone) return { row, stopped: clone.stopped, late: /deadline/.test(clone.stopped) };
    arg = row.subdir ? join(clone.path, row.subdir) : clone.path;
  }
  const result = await readOnce(ctx, [arg, "--json", ...extra]);
  if (!result) return { row, arg, stopped: "not read before the deadline", late: true };
  const doc = jsonOf(result) as ReadDoc | undefined;
  const model = doc && typeof doc.model === "object" && doc.model !== null ? doc.model : undefined;
  return { row, arg, result, ...(model ? { doc: doc!, model } : {}) };
}

export function readRows(ctx: RunContext, rows: readonly SourceRow[], extra: (row: SourceRow) => readonly string[] = () => []): Promise<ReadOutcome[]> {
  return Promise.all(rows.map((row) => readRow(ctx, row, extra(row))));
}

export interface ReadProbe {
  present: boolean;
  /** The help text, for flag checks (--kind, --sibling). */
  help: string;
  evidence: EvidenceRef;
}

/** Does the build have `lockstep read`? `<unknown> --help` exits 0 with "unknown command", so read the text. */
export async function probeRead(ctx: RunContext): Promise<ReadProbe> {
  const result = await runOnce(ctx, "read", ["--help"], { timeoutMs: 60_000 });
  const help = printed(result);
  return { present: !absent(result) && !/unknown command/i.test(help), help, evidence: exitLine("lockstep read --help", result) };
}

export const READ_ABSENT = "the build has no lockstep read command (capability absent; design-pr4.md 2.13)";

// ------------------------------------------------------------------------------------------------
// Requests and routes.
// ------------------------------------------------------------------------------------------------

/** A fact counts only when every field has a provenance and none is a name guess (design-pr4.md 0.2). */
export function isGuessed(fact: ReadFact): boolean {
  const values = Object.values(fact.provenance ?? {}).filter((value) => value !== undefined);
  return values.length === 0 || values.includes("name-guess");
}
export function judgedFacts(model: ReadModel | undefined): ReadFact[] {
  return (model?.requests ?? []).filter((fact) => !isGuessed(fact));
}
export function isJudged(model: ReadModel | undefined): boolean {
  return Boolean(model) && !model!.abstain;
}

export interface Route {
  verb: string;
  segments: string[];
}
function segmentsOf(path: string): string[] {
  return pathShape(path.split("?")[0]!).toLowerCase().split("/").filter(Boolean);
}
export function routeOf(verb: string | undefined, path: string | undefined): Route | undefined {
  const upper = asVerb(verb);
  return upper && path ? { verb: upper, segments: segmentsOf(path) } : undefined;
}
export function keyRoute(key: string): Route | undefined {
  const parsed = parseOperationKey(key.trim());
  return parsed ? routeOf(parsed.method, parsed.path) : undefined;
}
export function factRoute(fact: ReadFact): Route | undefined {
  const space = fact.shape?.indexOf(" ") ?? -1;
  return routeOf(fact.verb ?? (space > 0 ? fact.shape!.slice(0, space) : undefined), fact.pathTemplate ?? (space > 0 ? fact.shape!.slice(space + 1) : undefined));
}

/** A base path segment a reference may leave out or put in: /v1, /api, /rest, /2024-01-01. */
const BASE_SEGMENT = /^(v\d+([._]\d+)*|api|rest|public|latest|\d{4}-\d{2}(-\d{2})?)$/i;

/**
 * Same verb and the same path shape (holes anonymous, case ignored). One side may carry up to three
 * leading segments more when each is a base path segment or the other side's declared base path, or,
 * with `staticPrefix`, when they hold no hole (a phantom check: /admin/api/2024-01 in front of a
 * truth row that leaves its API prefix out is the same operation, not a phantom).
 */
export function sameRoute(a: Route, b: Route, basePaths: readonly string[] = [], options: { staticPrefix?: boolean } = {}): boolean {
  if (a.verb !== b.verb) return false;
  const [long, short] = a.segments.length >= b.segments.length ? [a.segments, b.segments] : [b.segments, a.segments];
  const extra = long.length - short.length;
  if (extra > 3) return false;
  for (let index = 0; index < short.length; index += 1) if (long[extra + index] !== short[index]) return false;
  if (extra === 0) return true;
  const prefix = long.slice(0, extra);
  if (prefix.every((segment) => BASE_SEGMENT.test(segment))) return true;
  if (options.staticPrefix && short.length > 0 && prefix.every((segment) => !segment.includes("{"))) return true;
  return basePaths.some((base) => segmentsOf(base).join("/") === prefix.join("/"));
}

// ------------------------------------------------------------------------------------------------
// Reporting.
// ------------------------------------------------------------------------------------------------

const pct = (value: number): string => `${(value * 100).toFixed(1)}%`;

/** "label: 12 of 20 (60.0%, Wilson 95% 38.7% to 78.1%)". */
export function shareLine(label: string, ok: number, n: number): string {
  if (n === 0) return `${label}: none measured`;
  const bounds = wilson(ok, n);
  return `${label}: ${ok} of ${n} (${pct(ok / n)}, Wilson 95% ${pct(bounds.lower)} to ${pct(bounds.upper)})`;
}

/** The reporting group of a source: its stratum, with held-out sources apart. */
export function groupOf(row: SourceRow): string {
  return `${row.stratum ?? "no stratum"}${row.heldOut ? " held-out" : ""}`;
}

export function countBy<T>(items: readonly T[], keyOf: (item: T) => string, okOf: (item: T) => boolean): Map<string, { ok: number; n: number }> {
  const out = new Map<string, { ok: number; n: number }>();
  for (const item of items) {
    const key = keyOf(item);
    const cell = out.get(key) ?? { ok: 0, n: 0 };
    cell.n += 1;
    if (okOf(item)) cell.ok += 1;
    out.set(key, cell);
  }
  return new Map([...out].sort(([a], [b]) => a.localeCompare(b)));
}

function stoppedLine(outcomes: readonly ReadOutcome[]): string | undefined {
  const stopped = outcomes.filter((outcome) => outcome.stopped);
  if (!stopped.length) return undefined;
  const late = stopped.filter((outcome) => outcome.late).length;
  const other = stopped.filter((outcome) => !outcome.late);
  return `${stopped.length} of ${outcomes.length} sources not read (${late} not reached before the deadline${other.length ? `, ${other.length} could not be fetched, for example ${other[0]!.row.id}: ${other[0]!.stopped}` : ""})`;
}

// ------------------------------------------------------------------------------------------------
// FR-15 and FR-16: the smoke set at stage, every pinned source when the runner gives more time.
// ------------------------------------------------------------------------------------------------

function widerThanStage(ctx: RunContext): boolean {
  let stageMs = 120_000;
  try {
    stageMs = loadTiers(repoRoot()).stage.criterionTimeoutMs;
  } catch {
    // tiers.json unreadable: keep the stage default.
  }
  return ctx.deadline - Date.now() > stageMs + 5_000;
}

function scopeOf(ctx: RunContext): { rows: SourceRow[]; scope: string } | { missing: string } {
  if (widerThanStage(ctx)) {
    const lock = corpusFile<FleetsLock>(ctx, "fleets.lock.json");
    if (lock) return { rows: pinnedRows(lock), scope: "every pinned source of fleets.lock" };
  }
  const smoke = corpusFile<ReaderSmoke>(ctx, "reader-smoke.json");
  if (!smoke) return { missing: "the reader smoke set (bench/data/corpus/reader-smoke.json)" };
  return {
    rows: smoke.sources.map((source) => ({ id: `${source.org}/${source.label}`, repo: source.repo, sha: source.sha, ...(source.subdir ? { subdir: source.subdir } : {}), org: source.org, label: source.label, stratum: source.stratum, language: source.language, heldOut: false })),
    scope: `the ${smoke.sources.length}-source reader smoke set`,
  };
}

/**
 * The bench's own witness that a source sends HTTP, independent of the reader: a transport call in a source
 * file outside tests, examples and vendored code (fetch(, axios, requests.get, httpx., http.NewRequest,
 * Net::HTTP, curl_init, HttpClient and the like). Lexical and cheap; at most 4000 files of at most 1 MB.
 */
const TRANSPORT_CALL =
  /\bfetch\s*\(|\baxios\b|\bgot\s*\(|\bXMLHttpRequest\b|\bhttps?\.request\s*\(|\brequests\.(?:get|post|put|patch|delete|head|request|Session)\b|\bhttpx\.|\burllib\.request\b|\baiohttp\.|\bhttp\.(?:NewRequest|NewRequestWithContext|Get|Post|Head|PostForm)\s*\(|\bNet::HTTP\b|\bFaraday\b|\bHTTParty\b|\bRestClient\b|\bcurl_init\s*\(|\bGuzzleHttp\\|\bHttpClient\b|\bOkHttpClient\b|\bHttpURLConnection\b|\bRestTemplate\b/;
const WITNESS_SOURCE = /\.(?:[cm]?[jt]sx?|py|go|rb|php|java|kt|cs)$/;
const WITNESS_SKIP = /(^|\/)(?:vendor|dist|build|out|target|tests?|__tests__|spec|specs|examples?|samples?|docs?|fixtures|testdata|e2e|\.[^/]+)(\/|$)|(\.test|\.spec|_test)\.[a-z]+$|(^|\/)test_[^/]*\.py$|\.d\.ts$|\.min\.js$/;

export function transportWitness(dir: string): string | undefined {
  if (!existsSync(dir)) return undefined;
  const files = listFiles(dir, (rel) => WITNESS_SKIP.test(rel)).filter((rel) => WITNESS_SOURCE.test(rel)).slice(0, 4000);
  for (const rel of files) {
    let text: string;
    try {
      text = readFileSync(join(dir, rel), "utf8");
    } catch {
      continue;
    }
    if (text.length > 1_000_000) continue;
    const match = TRANSPORT_CALL.exec(text);
    if (match) return `${rel}:${text.slice(0, match.index).split("\n").length} ${match[0].trim()}`;
  }
  return undefined;
}

/**
 * A silent zero: nothing read and nothing unread, with no reason at all, or with no-http-sites ("nothing that
 * sends a request was found") while the bench's own witness finds a transport call in the source. The second
 * half is what lets the row go red: the reader always names a reason when it reads nothing, so a row that
 * accepted any reason could never fail (PagerDuty/pdjs read no-http-sites over src/common.ts:47 fetch(url, options)).
 */
function silentZeroOf(outcome: ReadOutcome): string | undefined {
  const model = outcome.model;
  if (!model || (model.requests ?? []).length > 0 || (model.unread ?? []).length > 0) return undefined;
  if (!model.abstain) return "no abstain";
  if (String(model.abstain.code) !== "no-http-sites" || !outcome.arg) return undefined;
  const witness = transportWitness(outcome.arg);
  return witness ? `no-http-sites, but ${witness}` : undefined;
}

export const fr15 = defineCriterion({
  id: "fleet-report/FR-15",
  area: "fleet-report",
  version: 1,
  owner: 4,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const probe = await probeRead(ctx);
    if (!probe.present) return ctx.fail(READ_ABSENT, [probe.evidence]);
    const scope = scopeOf(ctx);
    if ("missing" in scope) return ctx.unknown(`${scope.missing} is not committed yet`, [probe.evidence]);
    const outcomes = await readRows(ctx, scope.rows);
    const read = outcomes.filter((outcome) => outcome.result);
    const why = new Map(read.map((outcome) => [outcome, silentZeroOf(outcome)] as const));
    const silent = read.filter((outcome) => why.get(outcome) !== undefined);
    const nothing = read.filter((outcome) => outcome.model && String(outcome.model.abstain?.code) === "no-http-sites");
    const noModel = read.filter((outcome) => !outcome.model);
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `${scope.scope}: ${read.length} of ${outcomes.length} read, ${silent.length} silent zero reads (${nothing.length} said no-http-sites, each checked for a transport call), ${noModel.length} without a model` }];
    for (const [group, cell] of countBy(read, (outcome) => groupOf(outcome.row), (outcome) => why.get(outcome) !== undefined)) evidence.push({ kind: "result", summary: `${group}: ${cell.ok} silent zero reads of ${cell.n} read` });
    for (const outcome of silent.slice(0, 5)) evidence.push({ kind: "text", summary: `${outcome.row.id}: ${why.get(outcome)}` });
    const stopped = stoppedLine(outcomes);
    if (stopped) evidence.push({ kind: "text", summary: stopped });
    if (silent.length) return ctx.fail(`${silent.length} source(s) end with 0 requests and 0 unread sites while they send HTTP: ${silent.slice(0, 5).map((outcome) => `${outcome.row.id} (${why.get(outcome)})`).join(", ")}`, evidence);
    if (stopped) return ctx.unknown(`no silent zero read on the sources read; ${stopped}`, evidence);
    if (noModel.length) return ctx.unknown(`no silent zero read; ${noModel.length} source(s) gave no model (FR-16 judges those), for example ${noModel[0]!.row.id}`, evidence);
    return ctx.pass(`no silent zero read on ${scope.scope} (${read.length} sources)`, evidence);
  },
  redFixtures: [
    {
      id: "silent-zero",
      describe: "read gives a model with 0 requests, 0 unread sites and no abstain on a smoke source",
      build: (fx) => readFixture(fx, { "corpus/reader-smoke.json": smokeOf(2) }, readDoc({ requests: [], unread: [], graphShare: 0 }), 0),
    },
    {
      id: "no-http-sites-over-fetch",
      describe: "read says no-http-sites with 0 requests and 0 unread sites on a source whose src/common.ts calls fetch(url, options)",
      build: (fx) =>
        readFixture(
          fx,
          {
            "corpus/reader-smoke.json": smokeOf(1),
            [`clones/org0__sdk-node@${"0".repeat(40)}/src/common.ts`]: "export function request(url: string, options: RequestInit = {}) {\n  return new Promise((resolve) => {\n    fetch(url, options).then(resolve);\n  });\n}\n",
          },
          readDoc({ requests: [], unread: [], graphShare: 0, abstain: { code: "no-http-sites", detail: "1 file read and nothing that sends a request was found" } }),
          0,
        ),
    },
  ],
});

export const fr16 = defineCriterion({
  id: "fleet-report/FR-16",
  area: "fleet-report",
  version: 1,
  owner: 4,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const probe = await probeRead(ctx);
    if (!probe.present) return ctx.fail(READ_ABSENT, [probe.evidence]);
    const scope = scopeOf(ctx);
    if ("missing" in scope) return ctx.unknown(`${scope.missing} is not committed yet`, [probe.evidence]);
    const outcomes = await readRows(ctx, scope.rows);
    const read = outcomes.filter((outcome): outcome is ReadOutcome & { result: ToolResult } => Boolean(outcome.result));
    const crash = read.filter((outcome) => crashed(outcome.result));
    const slow = read.filter((outcome) => !crashed(outcome.result) && outcome.result.ms > ENDS_WITHIN_MS);
    const noModel = read.filter((outcome) => !crashed(outcome.result) && !outcome.model);
    const untyped = read.filter((outcome) => outcome.model?.abstain && !(ABSTAIN_CODES as readonly string[]).includes(String(outcome.model.abstain.code)));
    const bad = new Set([...crash, ...slow, ...noModel, ...untyped]);
    const slowest = [...read].sort((a, b) => b.result.ms - a.result.ms).slice(0, 3);
    // A read that hit the reader's own deadline or memory cap ends in time with a typed abstain, which is what
    // this row asks; how many could not be read at all is said next to it, since that number moves with load.
    const cutOff = read.filter((outcome) => ["timeout", "reader-failed"].includes(String(outcome.model?.abstain?.code)));
    const evidence: EvidenceRef[] = [
      { kind: "timing", summary: `${scope.scope}: ${read.length} of ${outcomes.length} read; ${crash.length} crash exits, ${slow.length} over ${ENDS_WITHIN_MS / 1000} s, ${noModel.length} without a model, ${untyped.length} with an untyped abstain; slowest ${slowest.map((outcome) => `${outcome.row.id} ${(outcome.result.ms / 1000).toFixed(1)} s`).join(", ") || "none"}` },
      { kind: "result", summary: `${cutOff.length} read(s) stopped by the reader's deadline or memory cap (abstain timeout or reader-failed)${cutOff.length ? `: ${cutOff.slice(0, 5).map((outcome) => `${outcome.row.id} ${String(outcome.model?.abstain?.code)}`).join(", ")}` : ""}` },
    ];
    for (const [group, cell] of countBy(read, (outcome) => groupOf(outcome.row), (outcome) => !bad.has(outcome))) evidence.push({ kind: "result", summary: `${group}: ${cell.ok} of ${cell.n} end in time with a model or a typed abstain` });
    for (const outcome of crash.slice(0, 4)) evidence.push(exitLine(`read ${outcome.row.id}`, outcome.result));
    const stopped = stoppedLine(outcomes);
    if (stopped) evidence.push({ kind: "text", summary: stopped });
    const problems = [
      crash.length ? `${crash.length} crash exit(s) (${crash.slice(0, 3).map((outcome) => `${outcome.row.id} ${outcome.result.timedOut ? "killed after 90 s" : outcome.result.exit === null ? "signal" : `exit ${outcome.result.exit}`}`).join(", ")})` : "",
      slow.length ? `${slow.length} over ${ENDS_WITHIN_MS / 1000} s (${slow.slice(0, 3).map((outcome) => outcome.row.id).join(", ")})` : "",
      noModel.length ? `${noModel.length} ended with no model (${noModel.slice(0, 3).map((outcome) => outcome.row.id).join(", ")})` : "",
      untyped.length ? `${untyped.length} abstain with no AbstainCode (${untyped.slice(0, 3).map((outcome) => `${outcome.row.id}: ${String(outcome.model?.abstain?.code)}`).join(", ")})` : "",
    ].filter(Boolean);
    if (problems.length) return ctx.fail(problems.join("; "), evidence);
    if (stopped) return ctx.unknown(`every source read ends in time with a model or a typed abstain; ${stopped}`, evidence);
    return ctx.pass(`all ${read.length} sources of ${scope.scope} end inside ${ENDS_WITHIN_MS / 1000} s with a model or a typed abstain, 0 crash exits; ${cutOff.length} of them stopped by the reader's deadline or memory cap`, evidence);
  },
  redFixtures: [
    {
      id: "heap-crash",
      describe: "read dies with exit 134 (heap limit) on a smoke source",
      build: (fx) => readFixture(fx, { "corpus/reader-smoke.json": smokeOf(1) }, "", 134, "FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n"),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// FR-14: judged share per stratum, and every not-judged source's AbstainCode equals its label.
// ------------------------------------------------------------------------------------------------

interface AbstainLabels {
  sources: Array<{ org: string; label: string; repo: string; sha: string; stratum?: string; heldOut?: boolean; expect: string; evidence?: string[] }>;
  notLabeled?: unknown[];
}

const JUDGED_BAR: Record<string, number> = { "well-known": 0.75, buyer: 0.6 };

export const fr14 = defineCriterion({
  id: "fleet-report/FR-14",
  area: "fleet-report",
  version: 1,
  owner: 4,
  mode: "machine",
  buyerFirst: false,
  tier: "nightly",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const probe = await probeRead(ctx);
    if (!probe.present) return ctx.fail(READ_ABSENT, [probe.evidence]);
    const lock = corpusFile<FleetsLock>(ctx, "fleets.lock.json");
    if (!lock) return ctx.unknown("the pinned fleets (bench/data/corpus/fleets.lock.json) are not committed yet", [probe.evidence]);
    const rows = pinnedRows(lock);
    const outcomes = await readRows(ctx, rows);
    const evidence: EvidenceRef[] = [];
    const failures: string[] = [];
    const open: string[] = [];
    for (const [stratum, bar] of Object.entries(JUDGED_BAR)) {
      const inStratum = outcomes.filter((outcome) => outcome.row.stratum === stratum);
      if (!inStratum.length) {
        open.push(`no pinned source in stratum ${stratum}`);
        continue;
      }
      const judged = inStratum.filter((outcome) => isJudged(outcome.model)).length;
      // Not read (deadline, or the pin could not be fetched): unmeasured, neither judged nor not.
      const pending = inStratum.filter((outcome) => outcome.stopped).length;
      evidence.push({ kind: "result", summary: `${shareLine(`${stratum} judged`, judged, inStratum.length)}; bar ${pct(bar)}${pending ? `; ${pending} not read` : ""}` });
      const heldOut = inStratum.filter((outcome) => outcome.row.heldOut);
      if (heldOut.length) evidence.push({ kind: "result", summary: shareLine(`${stratum} held-out judged`, heldOut.filter((outcome) => isJudged(outcome.model)).length, heldOut.length) });
      if ((judged + pending) / inStratum.length < bar) failures.push(`${stratum}: ${judged} of ${inStratum.length} judged (${pct(judged / inStratum.length)}, at least ${pct(bar)})`);
      else if (judged / inStratum.length < bar) open.push(`${stratum}: the share depends on ${pending} sources not read`);
    }
    const labels = labelsOf<AbstainLabels>(ctx, "wire/reader/abstain");
    const labelOf = (row: SourceRow) => labels?.sources.find((label) => label.repo === row.repo && label.sha === row.sha) ?? labels?.sources.find((label) => label.org === row.org && label.label === row.label);
    const notJudged = outcomes.filter((outcome) => !outcome.stopped && !isJudged(outcome.model));
    const untyped = notJudged.filter((outcome) => !(ABSTAIN_CODES as readonly string[]).includes(String(outcome.model?.abstain?.code)));
    const typed = notJudged.filter((outcome) => !untyped.includes(outcome));
    const mismatch = labels ? typed.filter((outcome) => labelOf(outcome.row) && labelOf(outcome.row)!.expect !== outcome.model!.abstain!.code) : [];
    const unconfirmed = labels ? typed.filter((outcome) => !labelOf(outcome.row)) : typed;
    const judgedAgainstLabel = labels ? outcomes.filter((outcome) => isJudged(outcome.model) && labelOf(outcome.row) && labelOf(outcome.row)!.expect !== "judged").length : 0;
    // Held-out labels stay out of the output: their sources are counted, never named with their label.
    const named = mismatch.filter((outcome) => !outcome.row.heldOut).slice(0, 5).map((outcome) => `${outcome.row.id}: ${outcome.model!.abstain!.code}, label ${labelOf(outcome.row)!.expect}`);
    evidence.push({
      kind: "label",
      summary: `${notJudged.length} not judged: ${untyped.length} with no AbstainCode, ${mismatch.length} whose code differs from the label (${mismatch.filter((outcome) => outcome.row.heldOut).length} held-out)${named.length ? ` [${named.join("; ")}]` : ""}, ${unconfirmed.length} with no label; ${judgedAgainstLabel} judged where the label names an abstain (reported, not graded)`,
    });
    const stopped = stoppedLine(outcomes);
    if (stopped) evidence.push({ kind: "text", summary: stopped });
    if (untyped.length) failures.push(`${untyped.length} not-judged source(s) carry no AbstainCode (${untyped.filter((outcome) => !outcome.row.heldOut).slice(0, 3).map((outcome) => outcome.row.id).join(", ") || "held-out only"})`);
    if (mismatch.length) failures.push(`${mismatch.length} not-judged source(s) carry an AbstainCode the label does not confirm`);
    if (failures.length) return ctx.fail(failures.join("; "), evidence);
    if (stopped) open.push(stopped);
    if (!labels) open.push("the abstain labels (wire/reader/abstain) are not committed yet");
    else if (unconfirmed.length) open.push(`${unconfirmed.length} not-judged source(s) have no abstain label`);
    if (open.length) return ctx.unknown(`judged shares hold where measured; ${open.join("; ")}`, evidence);
    return ctx.pass("both strata reach their judged share and every not-judged source carries the AbstainCode its label names", evidence);
  },
  redFixtures: [
    {
      id: "few-judged",
      describe: "every well-known source abstains no-http-sites, so 0 of 4 are judged",
      build: (fx) =>
        readFixture(
          fx,
          {
            "corpus/fleets.lock.json": JSON.stringify({
              orgs: [{ org: "acme", stratum: "well-known", heldOut: false, sources: ["node", "python", "go", "java"].map((label, index) => ({ label, repo: `acme/acme-${label}`, sha: String(index).repeat(40) })) }],
            }),
          },
          readDoc({ requests: [], unread: [], graphShare: 0, abstain: { code: "no-http-sites", detail: "nothing sends a request" } }),
          2,
        ),
    },
    {
      id: "abstain-code-wrong",
      describe: "a source labeled graphql ends not judged with call-style-unread (its stratum has no share bar, so only the code check can fail)",
      build: (fx) =>
        readFixture(
          fx,
          {
            "corpus/fleets.lock.json": JSON.stringify({ orgs: [{ org: "acme", stratum: "tuning-only", heldOut: false, sources: [{ label: "node", repo: "acme/acme-node", sha: "a".repeat(40) }] }] }),
            "labels/wire/reader/abstain.json": JSON.stringify({ sources: [{ org: "acme", label: "node", repo: "acme/acme-node", sha: "a".repeat(40), stratum: "tuning-only", heldOut: false, expect: "graphql", evidence: ["src/client.ts:12 posts every query to /graphql"] }], notLabeled: [] }),
          },
          readDoc({ requests: [], unread: [{}], graphShare: 0, abstain: { code: "call-style-unread", detail: "1 site, 0 read" } }),
          2,
        ),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// FR-17: false missing-in-sdk, and no absent claim from a weak model.
// ------------------------------------------------------------------------------------------------

interface MissingLabels {
  cases: Array<{ id: string; source: string; operationKey: string; class: "defect" | "true-not-defect" | "false"; note?: string; from?: string; spec?: string; docs?: string }>;
}

/**
 * The source a label names, as a row to read. Tolerant (the label files name sources in more than
 * one way): npm:pkg or pypi:pkg as is; github:org/repo#SHA or org/repo@SHA as a pinned clone; an
 * org/label, a repo or a label of fleets.lock; an id of sdk-truth.lock (its source).
 */
export function resolveSourceText(ctx: RunContext, text: string, depth = 0): SourceRow | undefined {
  const lock = corpusFile<FleetsLock>(ctx, "fleets.lock.json");
  const rows = lock ? pinnedRows(lock) : [];
  const trimmed = text.trim();
  if (/^(npm|pypi):/.test(trimmed)) return { id: trimmed, arg: trimmed, heldOut: false };
  const pinned = /^(?:github:)?([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:[#@]([0-9a-f]{7,40}|[A-Za-z0-9._/-]+))?$/.exec(trimmed);
  if (pinned) {
    const [, repo, ref] = pinned;
    const byOrgLabel = rows.find((row) => row.id === trimmed);
    if (byOrgLabel) return byOrgLabel;
    const byRepo = rows.filter((row) => row.repo?.toLowerCase() === repo!.toLowerCase());
    // A short sha (the labels write owner/repo@sha12) names the lock pin it starts.
    const bySha = ref ? byRepo.filter((row) => row.sha?.startsWith(ref)) : [];
    if (bySha.length) return bySha[0]!;
    if (ref && SHA.test(ref)) return { id: `${repo}@${ref.slice(0, 12)}`, repo: repo!, sha: ref, heldOut: false };
    if (byRepo.length === 1 && !ref) return byRepo[0]!;
    if (trimmed.startsWith("github:")) return { id: trimmed, arg: trimmed, heldOut: false };
  }
  const byName = rows.filter((row) => row.repo?.split("/")[1]?.toLowerCase() === trimmed.toLowerCase() || row.id === trimmed.replace(":", "/"));
  if (byName.length === 1) return byName[0]!;
  if (depth === 0) {
    const truth = corpusFile<SdkTruthLock>(ctx, "sdk-truth.lock.json")?.sdks.find((sdk) => sdk.id === trimmed);
    if (truth?.source) {
      const row = resolveSourceText(ctx, truth.source, 1);
      return row ? { ...row, id: truth.id, ...(truth.org ? { org: truth.org } : {}) } : undefined;
    }
  }
  return undefined;
}

/** The org a source text names: the package of npm:pkg@v or pypi:pkg==v (scope dropped), or the org of org/repo. */
export function orgOfText(text: string): string | undefined {
  const registry = /^(?:npm|pypi):(?:@([^/]+)\/)?([^@=<>~ ]+)/.exec(text.trim());
  if (registry) return registry[1] ?? registry[2];
  return /^(?:github:)?([A-Za-z0-9_.-]+)\//.exec(text.trim())?.[1];
}

/** --spec or --docs for a source: the label's own spec or docs, a pinned spec named by the org, the org's docs in fleets.lock. */
export async function referenceArgs(ctx: RunContext, refs: { spec?: string | undefined; docs?: string | undefined }, org: string | undefined): Promise<string[] | undefined> {
  if (ctx.subject.kind === "fixture") return ["--spec", join(ctx.subject.root, "spec.json")];
  const lowered = org?.toLowerCase();
  for (const id of [refs.spec, lowered, lowered ? `s53-${lowered}` : undefined].filter((value): value is string => Boolean(value))) {
    try {
      return ["--spec", await ensureSpec(id, ctx.cacheDir, repoRoot())];
    } catch {
      // not a pinned spec id: try the next.
    }
  }
  if (refs.docs) return ["--docs", refs.docs];
  const docs = corpusFile<FleetsLock>(ctx, "fleets.lock.json")?.orgs.find((row) => row.org.toLowerCase() === lowered)?.docs;
  return docs ? ["--docs", docs] : undefined;
}

/** The operation keys a read shows as missing in the SDK: missing-in-sdk findings, else absent claims. */
function shownMissing(doc: ReadDoc | undefined): string[] {
  const findings = (doc?.findings ?? []).filter((finding) => finding.kind === "missing-in-sdk");
  if (doc?.findings) return findings.flatMap((finding) => (finding.operationKey ? [finding.operationKey] : finding.operations ?? []));
  return (doc?.claims?.claims ?? []).filter((claim) => claim.kind === "absent" && claim.operationKey).map((claim) => claim.operationKey!);
}
function absentClaims(doc: ReadDoc | undefined): number {
  const claims = (doc?.claims?.claims ?? []).filter((claim) => claim.kind === "absent").length;
  return claims || (doc?.findings ?? []).filter((finding) => finding.kind === "missing-in-sdk").length;
}

export const fr17 = defineCriterion({
  id: "fleet-report/FR-17",
  area: "fleet-report",
  version: 1,
  owner: 4,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const probe = await probeRead(ctx);
    if (!probe.present) return ctx.fail(READ_ABSENT, [probe.evidence]);
    const labels = labelsOf<MissingLabels>(ctx, "wire/reader/missing");
    if (!labels) return ctx.unknown("the missing-in-sdk labels (wire/reader/missing) are not committed yet", [probe.evidence]);
    const lock = corpusFile<FleetsLock>(ctx, "fleets.lock.json");
    const bySource = new Map<string, MissingLabels["cases"]>();
    for (const item of labels.cases) bySource.set(item.source, [...(bySource.get(item.source) ?? []), item]);
    const unresolved: string[] = [];
    const jobs: Array<{ text: string; row: SourceRow; extra: string[] }> = [];
    for (const [text, cases] of bySource) {
      const row = resolveSourceText(ctx, text);
      const refs = { spec: cases.find((item) => item.spec)?.spec, docs: cases.find((item) => item.docs)?.docs };
      const reference = row ? await referenceArgs(ctx, refs, row.org ?? orgOfText(text)) : undefined;
      if (!row || !reference) {
        unresolved.push(`${text} (${row ? "no spec or docs to compare with" : "source not found"})`);
        continue;
      }
      const heldOut = Boolean(lock?.orgs.find((entry) => entry.org === row.org)?.heldOut) || row.heldOut;
      jobs.push({ text, row: { ...row, heldOut }, extra: ["--claims", ...reference] });
    }
    const outcomes = await Promise.all(jobs.map(async (job) => ({ job, outcome: await readRow(ctx, job.row, job.extra) })));
    let shown = 0;
    let falseShown = 0;
    let unjudged = 0;
    const weak: string[] = [];
    const groups = new Map<string, { shown: number; false: number; unjudged: number }>();
    for (const { job, outcome } of outcomes) {
      if (!outcome.result) continue;
      const cases = bySource.get(job.text)!;
      const group = job.row.heldOut ? "held-out" : "labeled";
      const cell = groups.get(group) ?? { shown: 0, false: 0, unjudged: 0 };
      for (const key of shownMissing(outcome.doc)) {
        const route = keyRoute(key);
        const label = route ? cases.find((item) => keyRoute(item.operationKey) && sameRoute(route, keyRoute(item.operationKey)!)) : undefined;
        shown += 1;
        cell.shown += 1;
        if (!label) {
          unjudged += 1;
          cell.unjudged += 1;
        } else if (label.class === "false") {
          falseShown += 1;
          cell.false += 1;
        }
      }
      groups.set(group, cell);
      const model = outcome.model;
      if (absentClaims(outcome.doc) > 0 && (model?.graphShare ?? 0) < 0.8 && !((model?.answerKeyRecall ?? 0) >= 0.9)) weak.push(`${job.row.id} (graphShare ${model?.graphShare ?? "none"}, answer key ${model?.answerKeyRecall ?? "none"}, ${absentClaims(outcome.doc)} absent)`);
    }
    const evidence: EvidenceRef[] = [{ kind: "label", summary: `${labels.cases.length} labeled cases on ${bySource.size} sources; ${jobs.length} read with a reference${unresolved.length ? `; not run: ${unresolved.slice(0, 4).join(", ")}` : ""}` }];
    for (const [group, cell] of groups) evidence.push({ kind: "finding", summary: `${group}: ${cell.shown} missing-in-sdk shown, ${cell.false} labeled false, ${cell.unjudged} not labeled${cell.shown ? `; ${shareLine("false", cell.false, cell.shown)}` : ""}` });
    const stopped = stoppedLine(outcomes.map((entry) => entry.outcome));
    if (stopped) evidence.push({ kind: "text", summary: stopped });
    if (weak.length) evidence.push({ kind: "finding", summary: `absent claims from a model under the proof bar: ${weak.slice(0, 4).join("; ")}` });
    const problems: string[] = [];
    if (shown && falseShown / shown > 0.05) problems.push(`${falseShown} of ${shown} shown missing-in-sdk are labeled false (${pct(falseShown / shown)}, at most 5%)`);
    if (weak.length) problems.push(`${weak.length} source(s) give absent claims with graphShare under 0.8 and no answer key at 0.9`);
    if (problems.length) return ctx.fail(problems.join("; "), evidence);
    const open: string[] = [];
    if (shown && (falseShown + unjudged) / shown > 0.05) open.push(`${unjudged} of ${shown} shown missing-in-sdk have no label, so the false share may be up to ${pct((falseShown + unjudged) / shown)}`);
    if (stopped) open.push(stopped);
    if (!jobs.length) open.push("no labeled source could be read with a reference");
    else if (unresolved.length) open.push(`${unresolved.length} labeled source(s) were not run`);
    if (open.length) return ctx.unknown(`no failure measured; ${open.join("; ")}`, evidence);
    return ctx.pass(`${falseShown} of ${shown} shown missing-in-sdk labeled false, and no absent claim from a model under the proof bar`, evidence);
  },
  redFixtures: [
    {
      id: "false-missing-weak-model",
      describe: "read --claims calls GET /v1/orders missing (labeled false) from a model with graphShare 0.3 and no answer key",
      build: (fx) =>
        readFixture(
          fx,
          {
            "labels/wire/reader/missing.json": JSON.stringify({ cases: [{ id: "M1", source: "npm:acme@1.0.0", operationKey: "GET /v1/orders", class: "false", note: "orders.list sends it through a helper", from: "fixture" }] }),
            "spec.json": JSON.stringify({ openapi: "3.0.0", info: { title: "acme", version: "1" }, paths: { "/v1/orders": { get: { responses: { "200": { description: "ok" } } } } } }),
          },
          readDoc({ requests: [], unread: [{}, {}], graphShare: 0.3 }, { claims: { judged: true, claims: [{ kind: "absent", operationKey: "GET /v1/orders" }] }, findings: [{ kind: "missing-in-sdk", severity: "high", operationKey: "GET /v1/orders" }] }),
          1,
        ),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// FR-18: CLI commands and MCP tools mapped to the right operation.
// ------------------------------------------------------------------------------------------------

interface CliMcpLabels {
  sources: Array<{
    org: string;
    kind: "cli" | "mcp";
    repo: string;
    sha: string;
    heldOut?: boolean;
    sibling?: { repo: string; sha: string; package?: string };
    commands: Array<{ name: string; operationKey: string | null; file?: string; line?: number; skeptic?: unknown }>;
  }>;
}

const MIN_CLI_MCP_SOURCES = 25;

/** "ldcli flags list", "flags.list", "flags_list" all read as [flags, list]. */
function nameWords(name: string): string[] {
  return name.toLowerCase().split(/[\s._:/-]+/).filter(Boolean);
}
/** The same words, or one extra leading word on one side (the binary or server name). */
function sameName(a: string[], b: string[]): boolean {
  const [long, short] = a.length >= b.length ? [a, b] : [b, a];
  if (!short.length || long.length - short.length > 1) return false;
  return short.every((word, index) => long[long.length - short.length + index] === word);
}

/** The judged facts a model attributes to one command or tool: by method node or by the fact's public name. */
export function factsOfCommand(model: ReadModel | undefined, name: string): ReadFact[] {
  const words = nameWords(name);
  const requests = model?.requests ?? [];
  const byId = new Map(requests.filter((fact) => fact.id).map((fact) => [fact.id!, fact]));
  const out = new Set<ReadFact>();
  for (const method of model?.methods ?? []) {
    if (!method.callPath || !sameName(nameWords(method.callPath), words)) continue;
    for (const id of method.requests ?? []) if (byId.has(id)) out.add(byId.get(id)!);
  }
  for (const fact of requests) if (fact.method && sameName(nameWords(fact.method), words)) out.add(fact);
  return [...out].filter((fact) => !isGuessed(fact));
}

export const fr18 = defineCriterion({
  id: "fleet-report/FR-18",
  area: "fleet-report",
  version: 1,
  owner: 4,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const probe = await probeRead(ctx);
    if (!probe.present) return ctx.fail(READ_ABSENT, [probe.evidence]);
    const labels = labelsOf<CliMcpLabels>(ctx, "wire/reader/cli-mcp");
    if (!labels) return ctx.unknown("the CLI and MCP labels (wire/reader/cli-mcp) are not committed yet", [probe.evidence]);
    const takesKind = /--kind\b/.test(probe.help);
    const takesSibling = /--sibling\b/.test(probe.help);
    const lock = corpusFile<FleetsLock>(ctx, "fleets.lock.json");
    const outcomes = await Promise.all(
      labels.sources.map(async (source) => {
        const stratum = lock?.orgs.find((org) => org.org === source.org)?.stratum;
        const row: SourceRow = { id: `${source.org}/${source.kind}:${source.repo.split("/")[1] ?? source.repo}`, repo: source.repo, sha: source.sha, org: source.org, ...(stratum ? { stratum } : {}), heldOut: Boolean(source.heldOut) };
        const extra = takesKind ? ["--kind", source.kind] : [];
        if (source.sibling && takesSibling) {
          const sibling = await pinnedClone(ctx, source.sibling.repo, source.sibling.sha);
          if ("path" in sibling) extra.push("--sibling", sibling.path);
        }
        return { source, outcome: await readRow(ctx, row, extra) };
      }),
    );
    const rows: Array<{ group: string; right: boolean }> = [];
    let wrongExtra = 0;
    for (const { source, outcome } of outcomes) {
      if (!outcome.result) continue;
      for (const command of source.commands) {
        const facts = factsOfCommand(outcome.model, command.name);
        const want = command.operationKey ? keyRoute(command.operationKey) : undefined;
        const right = command.operationKey === null ? facts.length === 0 : Boolean(want && facts.some((fact) => factRoute(fact) && sameRoute(factRoute(fact)!, want)));
        if (want && right) wrongExtra += facts.filter((fact) => !(factRoute(fact) && sameRoute(factRoute(fact)!, want))).length;
        rows.push({ group: groupOf(outcome.row), right });
      }
    }
    const right = rows.filter((row) => row.right).length;
    const evidence: EvidenceRef[] = [
      { kind: "label", summary: `${labels.sources.length} labeled sources (${labels.sources.filter((source) => source.kind === "cli").length} cli, ${labels.sources.filter((source) => source.kind === "mcp").length} mcp); read ${takesKind ? "with" : "without"} --kind, ${takesSibling ? "with" : "without"} --sibling (the build's read help)` },
      { kind: "result", summary: `${shareLine("commands and tools mapped right", right, rows.length)}; ${wrongExtra} extra operations on commands mapped right` },
    ];
    for (const [group, cell] of countBy(rows, (row) => row.group, (row) => row.right)) evidence.push({ kind: "result", summary: shareLine(group, cell.ok, cell.n) });
    const stopped = stoppedLine(outcomes.map((entry) => entry.outcome));
    if (stopped) evidence.push({ kind: "text", summary: stopped });
    if (stopped) return ctx.unknown(`${right} of ${rows.length} mapped right so far; ${stopped}`, evidence);
    if (labels.sources.length < MIN_CLI_MCP_SOURCES) return ctx.unknown(`${labels.sources.length} CLI and MCP sources are labeled (at least ${MIN_CLI_MCP_SOURCES} needed); ${right} of ${rows.length} commands mapped right on those`, evidence);
    if (!rows.length) return ctx.unknown("the labels name no command", evidence);
    if (right / rows.length < 0.8) return ctx.fail(`${right} of ${rows.length} labeled commands and tools mapped to the right operation (${pct(right / rows.length)}, at least 80%)`, evidence);
    return ctx.pass(`${right} of ${rows.length} labeled commands and tools mapped to the right operation`, evidence);
  },
  redFixtures: [
    {
      id: "wrong-verb-commands",
      describe: "every labeled create command is read as GET, so 0 of 25 commands map to their POST operation",
      build: (fx) =>
        readFixture(
          fx,
          {
            "labels/wire/reader/cli-mcp.json": JSON.stringify({
              sources: Array.from({ length: MIN_CLI_MCP_SOURCES }, (_, index) => ({
                org: `org${index}`,
                kind: index % 2 ? "mcp" : "cli",
                repo: `org${index}/tool${index}`,
                sha: String(index % 10).repeat(40),
                heldOut: false,
                commands: [{ name: "customers create", operationKey: "POST /v1/customers", file: "cmd/customers.go", line: 10 }],
              })),
            }),
          },
          readDoc({ kind: "cli", requests: [fact("GET", "/v1/customers", { method: "customers create" })], unread: [], graphShare: 1, methods: [{ callPath: "customers create", requests: ["rq_1"] }] }),
          0,
        ),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// Red fixture builders, shared with published-audit/reader.ts.
// ------------------------------------------------------------------------------------------------

/** A canned lockstep.read/v1 document. */
export function readDoc(model: Partial<ReadModel>, rest: Omit<ReadDoc, "schema" | "model"> = {}): string {
  return JSON.stringify({ schema: "lockstep.read/v1", model: { schema: "lockstep.sdk-model/v1", kind: "sdk", languages: ["ts"], methods: [], producers: ["legacy-extractor"], ...model }, ...rest });
}

/** One request fact with literal provenance on every field. */
export function fact(verb: string, path: string, more: Partial<ReadFact> = {}): ReadFact {
  return {
    id: "rq_1",
    verb,
    pathTemplate: path,
    shape: `${verb} ${path.replace(/\{[^}]*\}/g, "{}")}`,
    impl: "Client.send",
    site: { file: "src/client.ts", line: 10 },
    via: [{ at: { file: "src/client.ts", line: 10 }, rule: "fixture" }],
    provenance: { verb: "literal", path: "literal" },
    language: "ts",
    ...more,
  };
}

/** N smoke sources (fake pins) for a fixture tree. */
export function smokeOf(count: number): string {
  return JSON.stringify({
    schema: "bench.reader-smoke/v1",
    seed: "fixture",
    sources: Array.from({ length: count }, (_, index) => ({ org: `org${index}`, label: "node", repo: `org${index}/sdk-node`, sha: String(index % 10).repeat(40), stratum: index % 2 ? "buyer" : "well-known", language: "ts" })),
  });
}

/** A fixture tree whose `lockstep read` answers every call with the same canned output. */
export function readFixture(fx: FixtureContext, files: Record<string, string>, stdout: string, exit: number | null, stderr = ""): Promise<Subject> {
  return cannedTree(fx, "tree", { ...files, "tool/read.json": canned(exit, stdout, stderr) });
}
