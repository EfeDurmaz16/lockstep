// checkDocs: the docs pipeline (design PR 9 section 4.8), and readDocsSite, the site reader stage F2's shim and
// the github scan reuse. In order: manifest and page stream; the spec (given, else at most 5 specs the site
// advertises); one PR 4 read per --sdk; the CLI inventory; the docs model; the target; the judges; claims and
// triangulation; findings with their caps, deduplicated and baselined; one row per block.
//
// Determinism (gate G9-17): pages in manifest order, findings sorted by (page, heading path, ordinal, code),
// rows in block order, no timestamp and no timing in the report body.
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import type { Evidence, Finding } from "../findings/types.js";
import type { ApiGraph } from "../graph/types.js";
import { contentDigest } from "../source/document.js";
import { openApi } from "../graph/lower.js";
import type { LanguageId } from "../lang.js";
import { claimsFor } from "../read/claims/claim.js";
import type { ReadResult } from "../read/index.js";
import { referenceFromSpec } from "../read/reference.js";
import { specView, type SpecView } from "../read/spec-view.js";
import type { RuntimeContext } from "../runtime/context.js";
import type { FactStore } from "../org/store.js";
import { memoryFactStore, openFactStore } from "../org/store.js";
import { applyBaseline, loadBaseline } from "../suppress/baseline.js";
import type { SurfaceInventory } from "../surface-audit/types.js";
import { triangulate, type Disagreement } from "../triangulate/blame.js";
import { claimKeyOf, claimsFromSpec, claimsFromSurface, type ArtifactClaim, type ClaimKey, type LineageFacts } from "../triangulate/claims.js";
import { disagreementToFinding } from "../triangulate/findings.js";
import { adapterFor } from "./adapters/index.js";
import type { FetchedPage } from "./adapters/types.js";
import { capSeverity, groupOfBlock, isError, issueToFinding } from "./findings.js";
import type { AgentDocsFacts } from "./judge/agent-docs.js";
import { cliJudge } from "./judge/cli.js";
import type { RunOptions } from "./judge/run.js";
import { sdkJudge } from "./judge/sdk.js";
import { sdkPyJudge } from "./judge/sdk-py.js";
import { specJudge } from "./judge/spec.js";
import { tabsJudge } from "./judge/tabs.js";
import { openDocsTarget, type DocsTarget } from "./judge/target.js";
import type { DocsIssue, Judge, JudgeInput, NotJudgedReason, Observation, OpenedSpec, RunTier } from "./judge/types.js";
import { probeSite, streamPages, type ManifestOptions } from "./manifest.js";
import { buildDocsModel } from "./model.js";
import { docsReportJson, type DocsCounts, type DocsReport, type ExampleRow } from "./report.js";
import { createPageFetcher, crawlBudget, type PageFetcher } from "./site/fetcher.js";
import { localPages, localSiteManifest } from "./site/local.js";
import type { CrawlBudget, DocBlock, DocsModel, SiteManifest, WireCall } from "./types.js";
import { NOTES } from "./wording.js";
import { docsCauses } from "./causes.js";

/* ------------------------------------------------------------------------------------------------ inputs */

export interface CheckDocsOptions {
  /** Folder, file or URL. */
  source: string;
  /** Files or URLs; absent: specs the site advertises, else none. */
  spec?: string[];
  /** "<lang>:<dir>" or "<dir>"; languages ts, js, py, go, java, php, ruby, csharp. */
  sdks: string[];
  cli?: { name: string; source?: string };
  hosts: string[];
  mode: "static" | "execute" | { live: string };
  /** --run: allow the ran and compiled tiers for SDK snippets. */
  run: boolean;
  budget?: Partial<CrawlBudget>;
  set: Record<string, string>;
  /** lockstep-baseline.json */
  baseline?: string;
  agentDocs: boolean;
  /** Added: where the site manifest is written (--site-out). */
  siteOut?: string;
}

/** An input that cannot be read: the command prints it and exits 2. */
export class DocsInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocsInputError";
  }
}

/** The judges in the order of design 4.8. run and live and agent-docs need inputs JudgeInput does not carry, so
 *  checkDocs calls them with their options; their Judge objects stay in their modules. */
export const JUDGES: readonly Judge[] = [tabsJudge, specJudge, sdkJudge, lazySdkTsJudge(), sdkPyJudge, cliJudge];

/**
 * The TypeScript compile tier (judge/sdk-ts.ts and the 9 MB compiler it imports) loads only when a TypeScript or
 * JavaScript SDK is given: a run with none never compiles, and the import cost every docs-check about 100 ms
 * (fix-review, the speed rule). prefetchSdkTs starts the import early, while the SDK reads wait on python3.
 */
let sdkTsModule: Promise<typeof import("./judge/sdk-ts.js")> | undefined;
function prefetchSdkTs(): Promise<typeof import("./judge/sdk-ts.js")> {
  return (sdkTsModule ??= import("./judge/sdk-ts.js"));
}
/** The languages an SDK's read lists. A TypeScript package often ships JavaScript (and a JavaScript one .d.ts files): both are read for either prefix. */
function readLanguages(language: LanguageId): LanguageId[] {
  return language === "ts" || language === "js" ? ["ts", "js"] : [language];
}
function compilesTs(language: LanguageId | undefined): boolean {
  return language === "ts" || language === "js";
}
function lazySdkTsJudge(): Judge {
  return {
    id: "sdk-ts",
    async run(input) {
      if (!input.sdks.some((sdk) => compilesTs(sdk.language) && sdk.root)) return { judge: "sdk-ts", judged: [], notJudged: [], issues: [], claims: [] };
      return (await prefetchSdkTs()).sdkTsJudge.run(input);
    },
  };
}

const URL_SOURCE = /^https?:\/\//i;

/* ------------------------------------------------------------------------------------------------ site */

interface OpenedSite {
  site: SiteManifest;
  pages: AsyncIterable<FetchedPage>;
  /** Present for a URL source: agent-docs fetches through the same polite fetcher. */
  fetcher?: PageFetcher;
}

async function openSite(source: string, ctx: RuntimeContext, options: ManifestOptions & { store?: FactStore } = {}): Promise<OpenedSite> {
  if (!URL_SOURCE.test(source)) {
    const site = localSiteManifest(source);
    return { site, pages: localPages(source, site) };
  }
  const fetcher = createPageFetcher(ctx, options.store ?? memoryFactStore(() => ctx.now()), crawlBudget(options.budget));
  const probe = await probeSite(source, fetcher, options);
  return { site: probe.manifest, pages: streamPages(probe, fetcher, (ref, site) => adapterFor(site.platform).wants(ref, site)), fetcher };
}

/** The manifest of a folder, a file or a URL, and its pages as a stream in manifest order. */
export async function readDocsSite(source: string, ctx: RuntimeContext, options: ManifestOptions & { store?: FactStore } = {}): Promise<{ site: SiteManifest; pages: AsyncIterable<FetchedPage> }> {
  const { site, pages } = await openSite(source, ctx, options);
  return { site, pages };
}

/* ------------------------------------------------------------------------------------------------ spec */

const MAX_SNIFFED_SPECS = 5;

interface LoadedSpec {
  view: SpecView;
  graphs: ApiGraph[];
  /** Local paths the view was loaded from (URLs are written to scratch first). */
  paths: string[];
  /** As the user gave them, for the report. */
  shown: string[];
  /** The parsed documents, one per path: the spec judge builds its contracts on them instead of parsing again. */
  opened: OpenedSpec[];
}

async function fetchSpec(url: string, ctx: RuntimeContext, scratch: string, index: number): Promise<string> {
  let result;
  try {
    result = await ctx.http(url, { headers: { accept: "application/json, application/yaml, text/yaml, */*;q=0.5" }, policy: { mode: "read-only" } });
  } catch (error) {
    throw new DocsInputError(`--spec ${url}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (result.status >= 400) throw new DocsInputError(`--spec ${url}: HTTP ${result.status}`);
  const ext = /\.(ya?ml)(\?|$)/i.test(url) ? ".yaml" : /\.json(\?|$)/i.test(url) ? ".json" : result.text().trimStart().startsWith("{") ? ".json" : ".yaml";
  const path = join(scratch, `spec-${index}${ext}`);
  writeFileSync(path, result.body);
  return path;
}

async function loadSpecs(refs: readonly string[], ctx: RuntimeContext, scratch: string): Promise<LoadedSpec | undefined> {
  if (!refs.length) return undefined;
  const paths: string[] = [];
  for (const [index, ref] of refs.entries()) {
    if (URL_SOURCE.test(ref)) paths.push(await fetchSpec(ref, ctx, scratch, index));
    else {
      const path = resolve(ref);
      if (!existsSync(path)) throw new DocsInputError(`--spec ${ref}: ${path} not found`);
      paths.push(path);
    }
  }
  const loaded = paths.map((path, index) => {
    try {
      const { doc, graph, index } = openApi(path);
      return { doc, graph, index, file: path };
    } catch (error) {
      throw new DocsInputError(`--spec ${refs[index]}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  return { view: specView(loaded), graphs: loaded.map((item) => item.graph), paths, shown: [...refs], opened: loaded.map(({ doc, graph, index }) => ({ doc, graph, index })) };
}

/* ------------------------------------------------------------------------------------------------ SDKs */

const LANGUAGE_PREFIX: Readonly<Record<string, LanguageId>> = {
  ts: "ts", typescript: "ts", js: "js", javascript: "js", py: "python", python: "python", go: "go", java: "java", php: "php", ruby: "ruby", rb: "ruby", csharp: "csharp", cs: "csharp",
};

/** The language of an SDK folder, from its manifest files, else the commonest source extension. */
export function sdkLanguageOf(dir: string): LanguageId | undefined {
  if (statSync(dir).isFile()) {
    const ext = extname(dir);
    return ext === ".py" || ext === ".pyi" ? "python" : ext === ".go" ? "go" : ext === ".js" || ext === ".mjs" || ext === ".cjs" ? "js" : ext === ".ts" ? "ts" : undefined;
  }
  const has = (name: string) => existsSync(join(dir, name));
  if (has("package.json")) return has("tsconfig.json") || has("src/index.ts") || has("index.ts") || has("sdk.ts") ? "ts" : "js";
  if (has("go.mod")) return "go";
  if (has("pyproject.toml") || has("setup.py") || has("setup.cfg") || has("__init__.py")) return "python";
  if (has("pom.xml") || has("build.gradle") || has("build.gradle.kts")) return "java";
  if (has("composer.json")) return "php";
  if (has("Gemfile") || readdirSync(dir).some((file) => file.endsWith(".gemspec"))) return "ruby";
  if (readdirSync(dir).some((file) => file.endsWith(".csproj") || file.endsWith(".sln"))) return "csharp";
  const files = readdirSync(dir);
  if (files.some((file) => file.endsWith(".py"))) return "python";
  if (files.some((file) => file.endsWith(".ts"))) return "ts";
  if (files.some((file) => file.endsWith(".js") || file.endsWith(".mjs"))) return "js";
  if (files.some((file) => file.endsWith(".go"))) return "go";
  return undefined;
}

export interface SdkInput {
  artifact: `sdk:${string}`;
  language: LanguageId;
  root: string;
  read: ReadResult;
  /** Import names a snippet may use for it: the package name and the folder name. */
  names: string[];
}

/** Parses "<lang>:<dir>" or "<dir>". */
export function parseSdkRef(raw: string): { language?: LanguageId; path: string } {
  const match = /^([a-z]+):(.+)$/i.exec(raw);
  const language = match ? LANGUAGE_PREFIX[match[1]!.toLowerCase()] : undefined;
  return language ? { language, path: match![2]! } : { path: raw };
}

async function readSdks(refs: readonly string[], spec: LoadedSpec | undefined): Promise<SdkInput[]> {
  const planned: Array<{ root: string; language: LanguageId; label: string }> = [];
  const labels = new Set<string>();
  for (const raw of refs) {
    const parsed = parseSdkRef(raw);
    const root = resolve(parsed.path);
    if (!existsSync(root)) throw new DocsInputError(`--sdk ${raw}: ${root} not found`);
    const language = parsed.language ?? sdkLanguageOf(root);
    if (!language) throw new DocsInputError(`--sdk ${raw}: the language of ${root} is not clear; prefix it (ts:, py:, go:, java:, php:, ruby:, csharp:)`);
    let label = basename(root).replace(/\.[a-z]+$/i, "");
    for (let n = 2; labels.has(label); n += 1) label = `${basename(root)}-${n}`;
    labels.add(label);
    planned.push({ root, language, label });
  }
  if (!planned.length) return [];
  // The reader (src/read and its language frontends) loads only when an SDK is given.
  const { readSdkSized } = await import("../read/sized.js");
  // The reads run at the same time (small ones in process, others in the reader's worker pool); the result keeps the --sdk order.
  const readOne = async ({ root, language, label }: (typeof planned)[number]): Promise<SdkInput> => {
    const languages = readLanguages(language);
    const read = await readSdkSized(root, { label, languages, ...(spec ? { reference: referenceFromSpec(spec.view) } : {}) });
    const names = [...new Set([read.model.package?.name, basename(root), label].filter((name): name is string => Boolean(name)))];
    return { artifact: `sdk:${label}`, language, root, read, names };
  };
  // A Python read spawns python3 and waits on it, so Python reads start first and the others run in that wait.
  const order = [...planned.filter(({ language }) => language === "python"), ...planned.filter(({ language }) => language !== "python")];
  const started = new Map(order.map((plan) => [plan, readOne(plan)]));
  const reads = Promise.all(planned.map((plan) => started.get(plan)!));
  // The reads have started (a Python read has spawned python3): the compiler loads while they wait.
  if (planned.some(({ language }) => compilesTs(language))) prefetchSdkTs().catch(() => undefined);
  return reads;
}

/* ------------------------------------------------------------------------------------------------ helpers */

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** v1 language names for the row: curl, http, typescript, javascript, python, go, cli, json, other. */
const V1_LANGUAGE: Readonly<Partial<Record<LanguageId, string>>> = { ts: "typescript", js: "javascript", python: "python", go: "go", java: "java", php: "php", ruby: "ruby", csharp: "csharp" };

function rowLanguage(block: DocBlock): string {
  if (block.syntax === "curl") return "curl";
  if (block.syntax === "http") return "http";
  if (block.syntax === "json") return "json";
  if (block.lowered.some((call) => call.kind === "cli")) return "cli";
  if (block.lowered.some((call) => call.kind === "wire" && call.via === "curl")) return "curl";
  if (block.language) return V1_LANGUAGE[block.language] ?? block.language;
  if (block.syntax === "shell") return "shell";
  return block.lang || "other";
}

/** Non-overlapping edits applied last to first; overlaps keep the first edit seen. */
function applyBlockEdits(code: string, edits: ReadonlyArray<{ start: number; end: number; text: string }>): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = code;
  let floor = Number.POSITIVE_INFINITY;
  const seen = new Set<string>();
  for (const edit of sorted) {
    const key = `${edit.start}:${edit.end}:${edit.text}`;
    if (seen.has(key) || edit.end > floor) continue;
    seen.add(key);
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
    floor = edit.start;
  }
  return out;
}

function blockOrder(model: DocsModel): Map<string, number> {
  return new Map(model.blocks.map((block, index) => [block.id, index]));
}

/** Sort key (page, heading path, ordinal, code): the block's position, then the code; loose findings last by file. */
function sortFindings(findings: Finding[], model: DocsModel): Finding[] {
  const order = blockOrder(model);
  const pages = new Map(model.site.pages.map((page, index) => [page.url, index]));
  const position = (finding: Finding): [number, number, string] => {
    const block = finding.anchors?.find((anchor) => anchor.startsWith("block:"))?.slice(6);
    const at = block !== undefined ? order.get(block) : undefined;
    const file = finding.evidence[0]?.file ?? "";
    return [at ?? Number.MAX_SAFE_INTEGER, pages.get(file) ?? Number.MAX_SAFE_INTEGER, `${file}:${String(finding.evidence[0]?.line ?? 0).padStart(8, "0")}`];
  };
  return findings
    .map((finding) => ({ finding, at: position(finding) }))
    .sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1] || compareText(a.at[2], b.at[2]) || compareText(a.finding.code, b.finding.code) || compareText(a.finding.fingerprint, b.finding.fingerprint))
    .map((item) => item.finding);
}

/** The most common host of request examples that were left out as another company's, with counts (v1 unmatchedHost). */
function unmatchedHostOf(model: DocsModel): DocsReport["unmatchedHost"] {
  const requests = model.blocks.filter((block) => block.lowered.some((call) => call.kind === "wire"));
  const foreign = new Map<string, number>();
  for (const block of requests) {
    if (block.hostClass !== "third-party") continue;
    const call = block.lowered.find((item): item is WireCall => item.kind === "wire" && item.host !== undefined);
    const host = call?.host;
    if (host) foreign.set(host, (foreign.get(host) ?? 0) + 1);
  }
  const [host, skipped] = [...foreign.entries()].sort((a, b) => b[1] - a[1] || compareText(a[0], b[0]))[0] ?? [];
  if (!host || !skipped || skipped * 2 <= requests.length) return undefined;
  return { host, skipped, requests: requests.length };
}

/* ------------------------------------------------------------------------------------------------ pipeline */

/** The judged observations of one run, and the plan of the run tiers. */
interface Judged {
  observations: Observation[];
  tiers: Map<string, RunTier>;
  agentDocs?: AgentDocsFacts;
}

async function runJudges(input: JudgeInput, options: CheckDocsOptions, extra: { sdks: readonly SdkInput[]; fetcher?: PageFetcher; facts: LineageFacts; scratch: string; spec?: LoadedSpec }): Promise<Judged> {
  const observations: Observation[] = [];
  for (const judge of JUDGES) {
    if (judge.id === "cli" && !input.cli) continue;
    if ((judge.id === "sdk" || judge.id === "sdk-ts" || judge.id === "sdk-py") && !input.sdks.length) continue;
    observations.push(await judge.run(input));
  }
  const tiers = new Map<string, RunTier>();
  // The run, live, agent-docs and CLI-inventory modules load only when a run needs them: a static docs-check on a
  // local folder never does, and loading them doubled the command's start (fix-review, the speed rule).
  if (input.target || options.run) {
    const { judgeRun, networkSandbox, planRuns } = await import("./judge/run.js");
    const sandbox = options.run ? networkSandbox(input.ctx) : undefined;
    const runOptions: RunOptions = { run: options.run, runnable: extra.sdks.map((sdk) => sdk.artifact), scratch: join(extra.scratch, "run"), ...(sandbox ? { sandbox } : {}) };
    for (const plan of planRuns(input, runOptions)) tiers.set(plan.block, plan.tier);
    observations.push(await judgeRun(input, runOptions));
  }
  if (input.target?.kind === "live") observations.push(await (await import("./judge/live.js")).judgeLive(input));
  let agentDocs: AgentDocsFacts | undefined;
  if (options.agentDocs && extra.fetcher) {
    const { auditAgentDocs } = await import("./judge/agent-docs.js");
    const given = extra.spec;
    const givenSpecs = given?.paths.map((path, index) => ({
      ...(URL_SOURCE.test(given.shown[index] ?? "") ? { url: given.shown[index]! } : {}),
      digest: contentDigest(readFileSync(path)),
      operations: given.graphs[index]?.operations.size ?? 0,
    }));
    const audit = await auditAgentDocs(input.model, extra.fetcher, extra.facts, { ...(given ? { specOperations: given.view.operations.length, givenSpecs } : {}) });
    agentDocs = audit.facts;
    observations.push({ judge: "agent-docs", judged: [], notJudged: [], issues: audit.issues, claims: [] });
  }
  return { observations, tiers, ...(agentDocs ? { agentDocs } : {}) };
}

/** Claims of every judge, the spec's and each SDK's on the same keys, then triangulate. */
function triangulateClaims(observations: readonly Observation[], spec: LoadedSpec | undefined, sdks: readonly SdkInput[], facts: LineageFacts): Disagreement[] {
  const claims: ArtifactClaim[] = observations.flatMap((observation) => observation.claims);
  if (!claims.length) return [];
  const keys = new Map<string, ClaimKey>();
  for (const claim of claims) keys.set(claimKeyOf(claim), { operation: claim.operation, aspect: claim.aspect, ...(claim.name !== undefined ? { name: claim.name } : {}) });
  const asked = [...keys.values()];
  const all = [...claims];
  if (spec) all.push(...claimsFromSpec(spec.view, spec.graphs, asked, facts));
  if (spec) {
    const reference = referenceFromSpec(spec.view);
    for (const sdk of sdks) {
      if (sdk.read.model.abstain) continue;
      const surface = claimsFromSurface(sdk.artifact, sdk.read, claimsFor(sdk.read, reference), facts);
      all.push(...surface.filter((claim) => keys.has(claimKeyOf(claim))));
    }
  }
  const deprecated = new Set(spec?.view.operations.filter((operation) => operation.deprecated).map((operation) => operation.key) ?? []);
  return triangulate(all, { deprecated, facts }).disagreements;
}

/**
 * One SDK mistake is one issue. A TypeScript block is read by the method graph (judge/sdk.ts) and compiled
 * against the SDK (judge/sdk-ts.ts); when both name the same mistake on one block, the compiler's issue stays:
 * `automations.runs.cancel` from the graph and `cancel` from the compiler are one missing method.
 */
export function compilerFirst(observations: readonly Observation[]): Observation[] {
  const compiled = new Map<string, Set<string>>();
  for (const issue of observations.find((observation) => observation.judge === "sdk-ts")?.issues ?? []) {
    for (const block of issue.blocks) {
      const seen = compiled.get(`${block} ${issue.kind}`) ?? new Set<string>();
      if (issue.found !== undefined) seen.add(issue.found);
      if (issue.expected !== undefined) seen.add(`expected:${issue.expected}`);
      compiled.set(`${block} ${issue.kind}`, seen);
    }
  }
  if (!compiled.size) return [...observations];
  const repeats = (issue: DocsIssue): boolean =>
    issue.blocks.some((block) => {
      const seen = compiled.get(`${block} ${issue.kind}`);
      if (!seen) return false;
      if (issue.found !== undefined) return seen.has(issue.found) || seen.has(issue.found.split(".").at(-1)!);
      return issue.expected !== undefined && seen.has(`expected:${issue.expected}`);
    });
  return observations.map((observation) => (observation.judge === "sdk" ? { ...observation, issues: observation.issues.filter((issue) => !repeats(issue)) } : observation));
}

/** A block whose fence says it is meant to fail: its issues are expected and dropped; judged with none is a finding. */
function applyExpectedFailures(model: DocsModel, issues: DocsIssue[], judged: ReadonlySet<string>): DocsIssue[] {
  const expecting = new Map(model.blocks.filter((block) => block.contract.expect?.fails).map((block) => [block.id, block]));
  if (!expecting.size) return issues;
  const out = issues.filter((issue) => !issue.blocks.some((id) => expecting.has(id)));
  const flagged = new Set(issues.flatMap((issue) => issue.blocks));
  for (const [id, block] of expecting) {
    if (flagged.has(id) || !judged.has(id)) continue;
    const evidence: Evidence = { class: "static-resolved", source: "docs", file: block.anchor.page, ...(block.anchor.line !== undefined ? { line: block.anchor.line } : {}), anchor: id, excerpt: block.code.trim().slice(0, 240) };
    out.push({ kind: "expected-failure-passed", blocks: [id], evidence: [evidence], blame: "docs", severity: "low" });
  }
  return out;
}

/** checkedAgainst per judge, as v1 named it: spec, sdk:<label>, cli:<name>, plus api and stand-in. */
function checkedBy(observation: Observation, input: JudgeInput, block: DocBlock): string[] {
  switch (observation.judge) {
    case "spec":
      return ["spec"];
    case "sdk":
    case "sdk-ts": {
      const family = (language: LanguageId | undefined) => (language === "js" ? "ts" : language);
      const matching = input.sdks.filter((sdk) => family(sdk.language) === family(block.language));
      return (matching.length ? matching : input.sdks).map((sdk) => sdk.artifact);
    }
    case "cli":
      return input.cli ? [input.cli.artifact] : [];
    case "run":
      return [input.target?.kind === "live" ? "api" : "stand-in"];
    case "live":
      return ["api"];
    case "tabs":
      return ["tabs"];
    default:
      return [observation.judge];
  }
}

/** Gated languages: a block whose language has a LanguageId, or a request syntax (curl, HTTP, JSON). */
function gated(block: DocBlock): boolean {
  return !block.lowered.some((call) => call.kind === "none" && call.reason === "language-out-of-scope");
}

export async function checkDocs(options: CheckDocsOptions, ctx: RuntimeContext): Promise<DocsReport> {
  return (await checkDocsWithModel(options, ctx)).report;
}

/** checkDocs, plus the docs model the report was built from (the command plans --write and --patch edits on it). */
export async function checkDocsWithModel(options: CheckDocsOptions, ctx: RuntimeContext): Promise<{ report: DocsReport; model: DocsModel }> {
  const scratch = ctx.workspace.scratch("docs-check");
  try {
    return await checkInScratch(options, ctx, scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function checkInScratch(options: CheckDocsOptions, ctx: RuntimeContext, scratch: string): Promise<{ report: DocsReport; model: DocsModel }> {
  // The user's specs are loaded by loadSpecs, not by the site probe: a local path is not a site URL.
  // Start a reader worker now, while the site and the spec load (the CLI warms one only for readsSource rows).
  // Small local sources are read in process (read/sized.ts), so a worker is warmed only for a large one.
  if (options.sdks.length || options.cli?.source) {
    const sized = await import("../read/sized.js");
    // Each SDK is sized with the languages its read will use (readSdks), so the read finds the answer. A small
    // Python SDK is read in process; its python3 reader starts now and runs while the site and the spec load
    // (readSdk takes the running read).
    const roots: Array<{ root: string; languages?: LanguageId[] }> = [];
    for (const raw of options.sdks) {
      const parsed = parseSdkRef(raw);
      const root = resolve(parsed.path);
      const language = existsSync(root) ? (parsed.language ?? sdkLanguageOf(root)) : undefined;
      if (!language) {
        roots.push({ root });
        continue;
      }
      const languages = readLanguages(language);
      roots.push({ root, languages });
      if (language === "python" && sized.smallSource(root, languages)) (await import("../read/index.js")).prestartPythonRead(root, { languages });
    }
    sized.warmReaderFor([...roots, ...(options.cli?.source ? [{ root: resolve(options.cli.source) }] : [])]);
  }
  // A crawled site's pages go to the workspace's page store, so the next run sends conditional GETs (and, with
  // --reuse-pages, reads recent pages with no request at all).
  const store = /^https?:\/\//i.test(options.source) ? openFactStore({ dir: join(ctx.workspace.root, "docs-pages"), now: () => ctx.now() }) : undefined;
  const opened = await openSite(options.source, ctx, { ...(options.budget ? { budget: options.budget } : {}), ...(store ? { store } : {}) });
  const site = opened.site;
  if (options.siteOut) writeFileSync(options.siteOut, `${JSON.stringify(site, null, 2)}\n`);
  const notes: string[] = [];

  const specRefs = options.spec?.length ? options.spec : site.specs.filter((link) => link.sniffed === "openapi" || link.sniffed === "swagger").slice(0, MAX_SNIFFED_SPECS).map((link) => link.url);
  const spec = await loadSpecs(specRefs, ctx, scratch);
  if (spec && spec.paths.length > 1) notes.push(`${spec.paths.length} specs given: requests are sent and judged against the first, ${spec.shown[0]}`);
  // SDK reads and the CLI inventory are independent: they run together.
  const cliSource = options.cli?.source;
  const cliName = options.cli?.name ?? "";
  // The CLI inventory waits for the SDK reads only when there is a CLI source: a CLI that calls the API through
  // the vendor's SDK (resend-cli through resend-node) reaches its requests by delegation to the --sdk models.
  const sdkReads = readSdks(options.sdks, spec);
  const [sdks, inventory] = await Promise.all([
    sdkReads,
    (async (): Promise<SurfaceInventory | undefined> => {
      if (!cliSource) return undefined;
      const siblings = (await sdkReads).filter((sdk) => !sdk.read.model.abstain).map((sdk) => sdk.read.model);
      const root = resolve(cliSource);
      if (!existsSync(root)) throw new DocsInputError(`--cli-source ${cliSource}: ${root} not found`);
      const { buildInventory } = await import("../surface-audit/static.js");
      const built = await buildInventory({ kind: "cli", label: cliName, root, ...(siblings.length ? { siblings } : {}), ...(spec ? { reference: referenceFromSpec(spec.view) } : {}) });
      if (!built.inventory.entries.length) throw new DocsInputError(`--cli-source ${cliSource}: no command declarations found (cobra, urfave/cli, commander, oclif, click or typer)`);
      return built.inventory;
    })(),
  ]);

  const model = await buildDocsModel({
    site,
    pages: opened.pages,
    ...(spec ? { spec: spec.view } : {}),
    hosts: options.hosts,
    sdks: sdks.flatMap((sdk) => sdk.names.map((name) => ({ name, language: sdk.language, model: sdk.read.model }))),
    cliBins: options.cli ? [options.cli.name] : [],
    ...(inventory ? { cliInventory: inventory } : {}),
    scratch: join(scratch, "model"),
  });

  let target: DocsTarget | undefined;
  if (options.mode !== "static") {
    if (!spec) throw new DocsInputError("--execute and --base-url need a spec (--spec, or api.spec in lockstep.yaml)");
    const credential = ctx.creds.get("LOCKSTEP_TOKEN") ? "LOCKSTEP_TOKEN" : undefined;
    target = await openDocsTarget(ctx, {
      graphs: spec.graphs,
      apiHosts: model.apiHosts,
      mode: options.mode === "execute" ? "standin" : { live: options.mode.live },
      spec: spec.paths[0]!,
      ...(credential && options.mode !== "execute" ? { credential } : {}),
    });
  }

  const facts: LineageFacts = { built: {} };
  const input: JudgeInput = {
    model,
    ...(spec ? { spec: { view: spec.view, graphs: spec.graphs, paths: spec.paths, opened: spec.opened } } : {}),
    sdks: sdks.map((sdk) => ({ artifact: sdk.artifact, language: sdk.language, root: sdk.root, read: sdk.read })),
    ...(options.cli ? { cli: { artifact: `cli:${options.cli.name}` as const, bin: options.cli.name, ...(inventory ? { inventory } : {}) } } : {}),
    ...(target ? { target } : {}),
    ctx,
    set: options.set,
  };
  let judgedRun: Judged;
  try {
    judgedRun = await runJudges(input, options, { sdks, ...(opened.fetcher ? { fetcher: opened.fetcher } : {}), facts, scratch, ...(spec ? { spec } : {}) });
  } finally {
    await target?.close();
  }
  const { observations, tiers } = judgedRun;

  // The tabs judge compares a block with its siblings only, against no reference: alone it does not make a block judged.
  const referenced = observations.filter((observation) => observation.judge !== "tabs");
  const judgedBlocks = new Set(referenced.flatMap((observation) => observation.judged));
  const issues = applyExpectedFailures(model, compilerFirst(observations).flatMap((observation) => observation.issues), judgedBlocks);
  const disagreements = triangulateClaims(observations, spec, sdks, facts);

  // Findings: one per issue, plus one per disagreement the docs take part in that no issue covers.
  const byPrint = new Map<string, Finding>();
  const blocksOf = new Map<string, Set<string>>();
  for (const issue of issues) {
    const finding = issueToFinding(issue, { model, disagreements });
    if (!byPrint.has(finding.fingerprint)) byPrint.set(finding.fingerprint, finding);
    for (const id of issue.blocks) {
      const set = blocksOf.get(id) ?? new Set<string>();
      set.add(finding.fingerprint);
      blocksOf.set(id, set);
    }
  }
  const covered = new Set<string>(issues.filter((issue) => issue.operation).map((issue) => issue.operation!));
  // An endpoint named in prose has no block, so the block rule below cannot cover it: its unknown-endpoint issue
  // names the route it found, and the disagreement on that route is the same finding (Resend oauth/authorize).
  for (const issue of issues) if (issue.kind === "unknown-endpoint" && !issue.blocks.length && issue.found) covered.add(issue.found);
  // A block that already has an issue is not reported a second time as a disagreement, whether or not the issue
  // names an operation (an unknown-endpoint issue has none: fix-review found it reported twice).
  const blocksWithIssue = new Set(issues.flatMap((issue) => issue.blocks));
  for (const disagreement of disagreements) {
    if (!disagreement.voices.some((voice) => voice.artifacts.includes("docs"))) continue;
    if (covered.has(disagreement.key.operation)) continue;
    const docsBlocks = disagreement.voices.flatMap((voice) => voice.claims.filter((claim) => claim.artifact === "docs").map((claim) => claim.evidence.anchor)).filter((anchor): anchor is string => anchor !== undefined);
    if (docsBlocks.length && docsBlocks.every((block) => blocksWithIssue.has(block))) continue;
    const raw = disagreementToFinding(disagreement, { tool: "docs-check" });
    const group = groupOfBlock(model, docsBlocks[0]);
    const severity = capSeverity(raw.severity, raw.evidence, group);
    const finding = severity === raw.severity ? raw : { ...raw, severity };
    if (!byPrint.has(finding.fingerprint)) byPrint.set(finding.fingerprint, finding);
  }
  let findings = sortFindings([...byPrint.values()], model);
  let suppressed = 0;
  if (options.baseline) {
    const result = applyBaseline(findings, loadBaseline(options.baseline), ctx.now().toISOString().slice(0, 10));
    findings = result.active;
    suppressed = result.suppressed.length;
  }
  const active = new Map(findings.map((finding) => [finding.fingerprint, finding]));

  // Rows: one per block.
  const editsOf = new Map<string, Array<{ start: number; end: number; text: string }>>();
  for (const issue of issues) if (issue.edit) editsOf.set(issue.edit.block, [...(editsOf.get(issue.edit.block) ?? []), issue.edit]);
  const operationsOf = new Map<string, Set<string>>();
  for (const group of model.groups) {
    if (!group.operation) continue;
    for (const block of [...group.requests, ...group.responses]) operationsOf.set(block.id, (operationsOf.get(block.id) ?? new Set()).add(group.operation));
  }
  for (const issue of issues) if (issue.operation) for (const id of issue.blocks) operationsOf.set(id, (operationsOf.get(id) ?? new Set()).add(issue.operation));
  const notJudgedOf = new Map<string, { reason: NotJudgedReason; detail?: string }>();
  for (const observation of observations) for (const row of observation.notJudged) if (!notJudgedOf.has(row.block)) notJudgedOf.set(row.block, { reason: row.reason, ...(row.detail ? { detail: row.detail } : {}) });
  const extractionOk = new Map(model.extraction.map((row) => [row.page, row.ok]));

  const examples: ExampleRow[] = model.blocks.map((block) => {
    const prints = [...(blocksOf.get(block.id) ?? [])].filter((print) => active.has(print));
    prints.sort((a, b) => findings.indexOf(active.get(a)!) - findings.indexOf(active.get(b)!));
    const judgedHere = referenced.filter((observation) => observation.judged.includes(block.id));
    const drift = prints.some((print) => isError(active.get(print)!));
    let status: ExampleRow["status"];
    let reason: string | undefined;
    if (drift) status = "drift";
    else if (judgedHere.length || prints.length) status = "ok";
    else {
      status = "skipped";
      const why = extractionOk.get(block.anchor.page) === false ? { reason: "extraction-incomplete" as const } : (notJudgedOf.get(block.id) ?? notJudgedReasonOf(block));
      reason = why.detail ? `${why.reason}: ${why.detail}` : why.reason;
    }
    const tier: RunTier | "none" = observations.some((observation) => observation.judge === "live" && observation.judged.includes(block.id))
      ? "sent"
      : judgedHere.some((observation) => observation.judge === "run")
        ? (tiers.get(block.id) ?? "sent")
        : judgedHere.some((observation) => observation.judge === "sdk-ts")
          ? "compiled"
          : judgedHere.length
            ? "static"
            : "none";
    const edits = editsOf.get(block.id);
    const corrected = edits?.length ? applyBlockEdits(block.code, edits) : undefined;
    return {
      id: block.legacyId,
      file: block.anchor.page,
      line: block.anchor.line ?? 0,
      language: rowLanguage(block),
      ...(block.title !== undefined ? { title: block.title } : {}),
      status,
      ...(reason !== undefined ? { reason } : {}),
      operations: [...(operationsOf.get(block.id) ?? [])].sort(compareText),
      checkedAgainst: [...new Set(judgedHere.flatMap((observation) => checkedBy(observation, input, block)))].sort(compareText),
      code: block.code,
      ...(corrected !== undefined && corrected !== block.code ? { corrected } : {}),
      block: block.id,
      kind: block.kind,
      hostClass: block.hostClass,
      tier,
      findings: prints,
    };
  });

  const counts = countsOf(model, examples, findings, spec !== undefined);
  if (!spec) notes.push(NOTES.noSpec);
  if (!sdks.length) notes.push(NOTES.noSdk);
  if (site.stoppedBy === "pages") notes.push(NOTES.budget(site.budget.maxPages));
  else if (!site.complete && site.stoppedBy) notes.push(NOTES.incomplete(site.stoppedBy));
  const incomplete = model.extraction.filter((row) => !row.ok).length;
  if (incomplete) notes.push(NOTES.extraction(incomplete));
  if (!options.agentDocs || !opened.fetcher) notes.push(NOTES.agentDocsOff);
  else if (judgedRun.agentDocs?.llms.notChecked) notes.push(NOTES.llmsNotChecked(judgedRun.agentDocs.llms.notChecked));
  const unmatchedHost = unmatchedHostOf(model);
  if (unmatchedHost) notes.push(NOTES.unmatchedHost(unmatchedHost.host, unmatchedHost.skipped));

  const report: DocsReport = {
    schema: "lockstep.docs-check/v2",
    version: 2,
    source: options.source,
    ...(spec ? { spec: spec.shown } : {}),
    sdks: sdks.map((sdk) => sdk.artifact),
    ...(options.cli ? { cli: options.cli.name } : {}),
    site: {
      origin: site.origin,
      scope: site.scope,
      platform: site.platform,
      llms: site.llms,
      specs: site.specs,
      complete: site.complete,
      ...(site.stoppedBy ? { stoppedBy: site.stoppedBy } : {}),
      pages: site.pages.length,
      skipped: site.skipped.length,
    },
    counts,
    examples,
    findings,
    causes: docsCauses(findings),
    suppressed,
    disagreements,
    ...(judgedRun.agentDocs ? { agentDocs: judgedRun.agentDocs } : {}),
    ...(unmatchedHost ? { unmatchedHost } : {}),
    notes,
  };
  return { report, model };
}

/** The reason a block no judge looked at was left out, from the block itself. */
function notJudgedReasonOf(block: DocBlock): { reason: NotJudgedReason; detail?: string } {
  if (block.contract.check === "skip") return { reason: "skipped-by-contract" };
  if (block.kind !== "api" && block.kind !== "response-sample") return { reason: "not-api", detail: block.kind };
  if (block.hostClass === "localhost") return { reason: "host-localhost" };
  if (block.hostClass === "third-party") return { reason: "host-third-party" };
  const none = block.lowered.find((call) => call.kind === "none");
  if (none?.kind === "none") return none.reason === "language-out-of-scope" ? { reason: "language-out-of-scope", detail: none.detail } : { reason: "not-lowered", detail: none.detail };
  if (block.kind === "response-sample") return { reason: "unbound" };
  return { reason: "no-reference" };
}

function countsOf(model: DocsModel, examples: readonly ExampleRow[], findings: readonly Finding[], hasSpec: boolean): DocsCounts {
  const byBlock = new Map(model.blocks.map((block) => [block.id, block]));
  const api = examples.filter((row) => row.kind === "api");
  const gatedApi = api.filter((row) => gated(byBlock.get(row.block)!));
  const judged = gatedApi.filter((row) => row.status !== "skipped").length;
  const byTier: Record<RunTier, number> = { sent: 0, ran: 0, compiled: 0, static: 0 };
  for (const row of examples) if (row.tier !== "none") byTier[row.tier] += 1;
  const notJudged: Partial<Record<NotJudgedReason, number>> = {};
  for (const row of examples) {
    if (row.status !== "skipped" || !row.reason) continue;
    const reason = row.reason.split(":")[0] as NotJudgedReason;
    notJudged[reason] = (notJudged[reason] ?? 0) + 1;
  }
  const ok = examples.filter((row) => row.status === "ok").length;
  const drift = examples.filter((row) => row.status === "drift").length;
  return {
    pages: model.stats.pages,
    examples: examples.length,
    checked: ok + drift,
    ok,
    drift,
    skipped: examples.filter((row) => row.status === "skipped").length,
    paramDocs: hasSpec ? model.params.length : 0,
    findings: findings.length,
    errors: findings.filter(isError).length,
    warnings: findings.filter((finding) => finding.severity === "low").length,
    apiRelevant: api.length,
    judged,
    judgedShare: gatedApi.length ? Math.round((judged / gatedApi.length) * 10_000) / 10_000 : 0,
    outOfScopeLanguage: model.stats.outOfScopeLanguage,
    byTier,
    notJudged,
  };
}

export { docsReportJson };
