// fleet-report rows. The labeled org fleets (bench/data/corpus/fleets.lock.json, labels fleet/*) need
// network and clones; until B3 commits them those parts are unknown. A local fleet of the
// hand-written Harbor SDKs (two readable, one unreadable) with known truth can fail a row: it shows
// how fleet treats an unread source, thin docs, deprecations, manifests and evidence.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { fleetSourceArgs } from "../../core/sources.js";
import type { ToolResult } from "../../core/tools.js";
import type { EvidenceRef } from "../../core/types.js";
import { findSurface, githubRestRemaining, isNameOnly, orgReportOf, readStoreIndex, replaySnapshots, surfaceCount, type OrgReplay, type OrgStoreEntry, type OrgStoreIndex } from "../../truth/tools/org.js";
import { absent, canned, cannedTree, crashed, dataPathOf, exitLine, fixtureFile, harborSpec, jsonOf, labelsOf, memoScope, runOnce, SYSTEM } from "../check-engine/support.js";
import { handSdks } from "../published-audit/support.js";

const TOOL = SYSTEM;

interface FleetSurface {
  id: string;
  label?: string;
  judged?: boolean;
  source?: string;
  package?: { name?: string; declaredVersion?: string; manifest?: string } | null;
  release?: Record<string, unknown> | null;
}
interface FleetFinding {
  id: string;
  kind: string;
  severity?: string;
  title?: string;
  operations?: string[];
  surfaces?: string[];
  evidence?: Array<{ surface?: string; file?: string; line?: number; where?: string }>;
  blame?: string;
  fingerprint?: string;
}
export interface FleetDoc {
  surfaces?: FleetSurface[];
  findings?: FleetFinding[];
  notes?: unknown[];
}

export interface LocalFleet {
  dir: string;
  sources: Record<string, string>;
  result: ToolResult;
  doc?: FleetDoc;
}

const fleets = new Map<string, Promise<LocalFleet>>();

/** fleet over local sources (label=path) with the Harbor spec and/or a docs dir, no registry. */
export function localFleet(ctx: RunContext, tag: string, sdks: Array<"ts" | "py" | "opaque">, extra: { docs?: Record<string, string>; spec?: boolean } = {}): Promise<LocalFleet> {
  const key = `${memoScope(ctx)}\0${tag}`;
  const hit = ctx.subject.kind === "tool" ? fleets.get(key) : undefined;
  if (hit) return hit;
  const started = (async (): Promise<LocalFleet> => {
    const dir = join(ctx.scratch, `fleet-${tag}`);
    mkdirSync(dir, { recursive: true });
    const paths = ctx.subject.kind === "fixture" ? ({} as Record<string, string>) : handSdks(dir, sdks);
    const labels: Record<string, string> = { ts: "node", py: "python", opaque: "opaque" };
    const sources = Object.fromEntries(sdks.map((sdk) => [labels[sdk]!, paths[sdk] ?? sdk]));
    const args = Object.entries(sources).map(([label, path]) => `${label}=${path}`);
    if (extra.spec !== false) args.push("--spec", harborSpec(ctx));
    if (extra.docs) {
      const docs = join(dir, "docs");
      mkdirSync(docs, { recursive: true });
      for (const [name, text] of Object.entries(extra.docs)) writeFileSync(join(docs, name), text);
      args.push("--docs", docs);
    }
    args.push("--no-registry", "--json", "--out", join(dir, "fleet-out"));
    const result = await runOnce(ctx, "fleet", args, { cwd: dir, timeoutMs: 300_000 });
    const doc = jsonOf(result) as FleetDoc | undefined;
    return { dir, sources, result, ...(doc ? { doc } : {}) };
  })();
  if (ctx.subject.kind === "tool") fleets.set(key, started);
  return started;
}

const DRIFT = (finding: FleetFinding): boolean => !/not-judged|info|release|not-published|unreleased|lag/i.test(`${finding.kind} ${finding.severity}`);

export interface FleetsLock {
  schema?: string;
  orgs: Array<{ org: string; stratum: "well-known" | "buyer"; heldOut?: boolean; sources: Array<{ label: string; repo: string; sha: string; kind?: string; dir?: string }>; docs?: string }>;
}
/**
 * fleet's source arguments for a pinned org. fleet clones github:org/repo#<ref> with --branch, which
 * refuses a commit sha, so on a real build each source is the local path of its pinned commit, fetched
 * once into the bench cache (core/sources.ts). A fixture replays canned output and keeps the github:
 * form. A source that cannot be fetched leaves the org unread, with the reason.
 */
export async function pinnedFleetArgs(ctx: RunContext, pinned: FleetsLock["orgs"][number]): Promise<{ args: string[] } | { unread: string }> {
  if (ctx.subject.kind === "fixture") return { args: pinned.sources.map((source) => `${source.label}=github:${source.repo}#${source.sha}`) };
  const { args, missing } = await fleetSourceArgs(ctx.cacheDir, pinned.sources);
  if (missing.length) return { unread: `could not fetch ${missing.length} pinned source(s): ${missing.slice(0, 2).join("; ")}` };
  return { args };
}

/** A run that never started: a pinned source could not be fetched. */
function notRun(why: string): ToolResult {
  return {
    exit: null,
    stdout: "",
    stderr: `${why}\n`,
    ms: 0,
    timedOut: false,
    json() {
      throw new Error("no output");
    },
  };
}

export function fleetsLock(ctx: RunContext): FleetsLock | undefined {
  const own = labelsOf<FleetsLock>(ctx, "corpus-fleets");
  if (own) return own;
  const path = dataPathOf(ctx, "corpus/fleets.lock.json");
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as FleetsLock) : undefined;
}

// ------------------------------------------------------------------------------------------------
// The committed org snapshots (bench/data/corpus/org-store, written by `lockstep org --record`):
// FR-01 and FR-08 replay them offline through the build under test. runOnce shares a replay between
// the two rows. A fixture carries its own corpus/org-store and a canned `org` answer.
// ------------------------------------------------------------------------------------------------

interface OrgStore {
  dir: string;
  index?: OrgStoreIndex;
  problem?: string;
}
function orgStore(ctx: RunContext): OrgStore {
  const dir = dataPathOf(ctx, "corpus/org-store");
  try {
    const index = readStoreIndex(dir);
    return index ? { dir, index } : { dir, problem: "no org snapshots are committed yet (corpus/org-store/index.json)" };
  } catch (error) {
    return { dir, problem: error instanceof Error ? error.message : String(error) };
  }
}

function replayOrgs(ctx: RunContext, store: OrgStore, entries: readonly OrgStoreEntry[]): Promise<OrgReplay[]> {
  return replaySnapshots((args) => runOnce(ctx, "org", args, { timeoutMs: 120_000 }), store.dir, entries);
}

/** The org of the one live run FR-01 makes from the name alone, and the REST calls it waits for. */
const LIVE_ORG = "jotform";
const LIVE_MIN_REST = 10;

/** One live `lockstep org jotform` from the name alone; unknown when GitHub has fewer than 10 unauthenticated calls left. */
async function liveFromName(ctx: RunContext): Promise<{ status: "pass" | "fail" | "unknown"; note: string; evidence: EvidenceRef }> {
  const planted = fixtureFile(ctx, "rate_limit.json");
  const budget = ctx.subject.kind === "fixture" ? (planted ? (JSON.parse(readFileSync(planted, "utf8")) as { remaining: number; resetAt?: string }) : undefined) : await githubRestRemaining();
  if (!budget || budget.remaining < LIVE_MIN_REST) {
    const note = `the live run on ${LIVE_ORG} did not run: ${budget ? `GitHub allows ${budget.remaining} more unauthenticated REST calls${budget.resetAt ? ` until ${budget.resetAt}` : ""}` : "GitHub did not answer GET /rate_limit"} (it needs ${LIVE_MIN_REST})`;
    return { status: "unknown", note, evidence: { kind: "result", summary: note } };
  }
  const result = await runOnce(ctx, "org", [LIVE_ORG, "--json", "--cache-dir", join(ctx.scratch, "org-live-cache")], { timeoutMs: 300_000, fresh: true });
  const doc = orgReportOf(result.stdout);
  const surfaces = doc ? surfaceCount(doc) : 0;
  const evidence = exitLine(`lockstep org ${LIVE_ORG} --json (live, no token, ${budget.remaining} REST calls left before)`, result);
  if (result.exit === 0 && surfaces > 0) return { status: "pass", note: `a live run on ${LIVE_ORG} from the name alone gives ${surfaces} surfaces`, evidence };
  return { status: "fail", note: `a live run on ${LIVE_ORG} from the name alone ended with exit ${result.exit} and ${surfaces} surfaces`, evidence };
}

/** The release state the replays of an org's snapshots (name-only first) give a fleets.lock source; got is undefined when no replay ran. */
async function releaseStateOf(ctx: RunContext, lock: FleetsLock, store: OrgStore, row: { org: string; label: string }): Promise<{ got?: string; why: string }> {
  const source = lock.orgs.find((org) => org.org === row.org)?.sources.find((candidate) => candidate.label === row.label);
  if (!source) return { why: `${row.org} ${row.label} is not in fleets.lock` };
  const entries = (store.index?.entries ?? []).filter((entry) => entry.org === row.org).sort((a, b) => Number(!isNameOnly(a)) - Number(!isNameOnly(b)));
  if (!entries.length) return { why: `no snapshot of ${row.org}` };
  const replays = await replayOrgs(ctx, store, entries);
  if (!replays.some((replay) => replay.doc)) return { why: `no replay of ${row.org} gave a report (${replays[0]?.problem ?? "?"})` };
  for (const replay of replays) {
    const surface = replay.doc ? findSurface(replay.doc, source.repo, source.dir ?? "") : undefined;
    if (surface) return { got: surface.release?.state ?? "none", why: surface.release?.why ?? `${surface.id} has no release state` };
  }
  return { got: "not listed", why: `${source.repo} is not a surface of any ${row.org} snapshot` };
}

/** A fixture's store: one name-only snapshot entry (the file is a placeholder; the canned `org` answer is what replays). */
function orgStoreFixture(org: string): Record<string, string> {
  const entry = { org, file: `${org}.json.gz`, input: org, args: [], stratum: "buyer", heldOut: false, recordedAt: "2026-11-22T00:00:00.000Z", exit: 0, complete: true, wallMs: 1000 };
  return {
    "corpus/org-store/index.json": JSON.stringify({ schema: "lockstep.org-store-index/v1", recordedWith: "fixture", recordedAt: entry.recordedAt, entries: [entry] }),
    [`corpus/org-store/${org}.json.gz`]: "placeholder: the canned org answer replays this snapshot",
  };
}

/** A canned lockstep.org-facts/v1 report with these surfaces. */
function orgReportFixture(org: string, surfaces: Array<{ repo: string; release?: { state: string; why: string } }>): string {
  return JSON.stringify({
    schema: "lockstep.org-facts/v1",
    inventory: {
      org,
      apis: [{ id: "", specs: [], surfaces: surfaces.map((surface) => ({ id: surface.repo, kind: "sdk", language: "other", repo: { owner: surface.repo.split("/")[0], name: surface.repo.split("/")[1] }, dir: "", provenance: "first-party", ...(surface.release ? { release: surface.release } : {}) })) }],
      skipped: [],
      limits: { complete: true },
    },
    surfaces: surfaces.map((surface) => surface.repo),
    facts: [],
  });
}

// ------------------------------------------------------------------------------------------------
// FR-01 and FR-11: one command with only an org name.
// ------------------------------------------------------------------------------------------------

export const fr01 = defineCriterion({
  id: "fleet-report/FR-01",
  area: "fleet-report",
  // v2: every labeled org replays its committed name-only snapshot offline (corpus/org-store), because
  // v1's 110 live runs cannot finish inside GitHub's 60 unauthenticated REST calls an hour; a partial
  // report (exit 2) counts only when it says so and names why: a stop, or repositories a network error
  // kept out (v1 took exit 0 or 1); plus one
  // live run on Jotform from the name alone. An org with no snapshot is unknown, never a pass.
  version: 2,
  owner: 2,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  timeoutMs: 600_000,
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    // `lockstep <unknown> --help` exits 0 and prints "unknown command", so the probe reads the text.
    const probe = await runOnce(ctx, "org", ["--help"], { timeoutMs: 30_000 });
    const evidence: EvidenceRef[] = [exitLine("lockstep org --help", probe)];
    if (absent(probe) || probe.exit !== 0 || /unknown command/i.test(`${probe.stdout}\n${probe.stderr}`)) return ctx.fail("there is no command that takes only an org name (lockstep org is unknown); a human picks every repo and the docs URL (capability absent)", evidence);
    const lock = fleetsLock(ctx);
    if (!lock) return ctx.unknown("lockstep org exists; the labeled orgs (bench/data/corpus/fleets.lock.json) are not committed yet", evidence);
    const store = orgStore(ctx);
    if (!store.index) return ctx.unknown(`lockstep org exists; ${store.problem}`, evidence);
    const entries = lock.orgs.flatMap((row) => store.index!.entries.find((entry) => entry.org === row.org && isNameOnly(entry)) ?? []);
    const missing = lock.orgs.filter((row) => !entries.some((entry) => entry.org === row.org)).map((row) => row.org);
    const failed: string[] = [];
    for (const replay of await replayOrgs(ctx, store, entries)) {
      const exit = replay.result?.exit;
      const limits = replay.doc?.inventory.limits;
      // A partial report states why: a stop (budget, rate limit) or repositories a network error kept out (docs/org.md).
      const partial = exit === 2 && limits?.complete === false && (Boolean(limits.stoppedBy) || (limits.networkErrors ?? 0) > 0);
      const surfaces = replay.doc ? surfaceCount(replay.doc) : 0;
      if (!replay.doc) failed.push(`${replay.entry.org} (${replay.problem})`);
      else if (exit !== 0 && !partial) failed.push(`${replay.entry.org} (exit ${exit}${exit === 2 ? ", partial with no stated stop and no network error" : ""})`);
      else if (surfaces === 0) failed.push(`${replay.entry.org} (exit ${exit}, 0 surfaces)`);
    }
    evidence.push({ kind: "result", summary: `${entries.length - failed.length} of ${lock.orgs.length} labeled orgs give a report from the name alone (offline replay of the committed snapshot); ${missing.length} have no name-only snapshot` });
    if (failed.length) return ctx.fail(`no report from the org name alone for ${failed.slice(0, 5).join(", ")}${failed.length > 5 ? ` and ${failed.length - 5} more` : ""}`, evidence);
    const live = await liveFromName(ctx);
    evidence.push(live.evidence);
    if (live.status === "fail") return ctx.fail(live.note, evidence);
    if (missing.length) return ctx.unknown(`every replayed org gives a report from its name; ${missing.length} of ${lock.orgs.length} labeled orgs have no name-only snapshot (${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ", ..." : ""})`, evidence);
    if (live.status === "unknown") return ctx.unknown(`every one of ${lock.orgs.length} labeled orgs gives a report from its name (replayed); ${live.note}`, evidence);
    return ctx.pass(`every one of ${lock.orgs.length} labeled orgs gives a report from its name (replayed), and ${live.note}`, evidence);
  },
  redFixtures: [
    { id: "no-org-command", describe: "lockstep org is an unknown command", build: (fx) => cannedTree(fx, "tree", {}) },
    {
      id: "empty-report",
      describe: "the replay of a labeled org's name-only snapshot exits 0 with no surface",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "labels/corpus-fleets.json": JSON.stringify({ orgs: [{ org: "jotform", stratum: "buyer", sources: [{ label: "node", repo: "jotform/jotform-api-nodejs", sha: "0".repeat(40) }] }] }),
          ...orgStoreFixture("jotform"),
          "rate_limit.json": JSON.stringify({ remaining: 60 }),
          "tool/org.json": canned(0, orgReportFixture("jotform", [])),
        }),
    },
  ],
});

// v2: the fleet fallback reads each pinned source from the local path of its pinned commit (fleet
// refuses github:org/repo#<sha>, so v1 timed a refusal); an org whose source cannot be fetched is skipped.
export const fr11 = defineCriterion({
  id: "fleet-report/FR-11",
  area: "fleet-report",
  version: 2,
  owner: 2,
  mode: "machine",
  buyerFirst: false,
  tier: "nightly",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const lock = fleetsLock(ctx);
    if (!lock) return ctx.unknown("the pinned fleets (bench/data/corpus/fleets.lock.json) are not committed yet");
    const evidence: EvidenceRef[] = [];
    const slow: string[] = [];
    for (const row of lock.orgs.slice(0, 10)) {
      const org = await runOnce(ctx, "org", [row.org, "--json"], { timeoutMs: 120_000, measureRss: true, fresh: true });
      const sources = absent(org) ? await pinnedFleetArgs(ctx, row) : undefined;
      if (sources && "unread" in sources) {
        evidence.push({ kind: "timing", summary: `${row.org}: not run, ${sources.unread}` });
        continue;
      }
      const result = sources ? await runOnce(ctx, "fleet", [...sources.args, ...(row.docs ? ["--docs", row.docs] : []), "--json"], { timeoutMs: 120_000, measureRss: true, fresh: true }) : org;
      evidence.push({ kind: "timing", summary: `${row.org}: ${(result.ms / 1000).toFixed(1)} s, ${result.rssMb ?? "?"} MB, exit ${result.exit}` });
      if (crashed(result) || result.ms > 60_000 || (result.rssMb ?? 0) > 512) slow.push(row.org);
    }
    if (slow.length) return ctx.fail(`an org report takes more than 60 s or 512 MB on ${slow.join(", ")}`, evidence);
    return ctx.pass("every org report ends inside 60 s and 512 MB", evidence);
  },
  redFixtures: [
    {
      id: "slow-org",
      describe: "the org report on one pinned org is stopped after running too long",
      build: (fx) => cannedTree(fx, "tree", { "labels/corpus-fleets.json": JSON.stringify({ orgs: [{ org: "jotform", stratum: "buyer", sources: [{ label: "node", repo: "jotform/jotform-api-nodejs", sha: "0".repeat(40) }] }] }), "tool/org.json": canned(null, "", "killed\n") }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// FR-02, FR-03, FR-06, FR-07, FR-09, FR-12, FR-13: rows on the labeled fleets. FR-02, FR-07, FR-12 and FR-13
// below are the versions PR 10 replaced: index.ts registers their successors from judged.ts.
// ------------------------------------------------------------------------------------------------

interface FleetLabels {
  schema?: string;
  orgs: Array<{ org: string; stratum: "well-known" | "buyer"; heldOut?: boolean; findings: Array<{ key: string; class: "defect" | "true-not-defect" | "false" }>; notJudged?: Array<{ source: string; true: boolean }> }>;
}

/** A finding's label key: kind plus its sorted operations, the shape fleet --json gives. */
export function fleetKey(finding: FleetFinding): string {
  return `${finding.kind}:${[...(finding.operations ?? [])].sort().join(",")}`;
}

async function labeledOrgs(ctx: RunContext, filter: (org: FleetLabels["orgs"][number]) => boolean) {
  const labels = labelsOf<FleetLabels>(ctx, "wire/fleet/findings");
  const lock = fleetsLock(ctx);
  if (!labels || !lock) return undefined;
  const out: Array<{ org: FleetLabels["orgs"][number]; doc?: FleetDoc; result: ToolResult }> = [];
  for (const org of labels.orgs.filter(filter)) {
    const pinned = lock.orgs.find((row) => row.org === org.org);
    if (!pinned) continue;
    const sources = await pinnedFleetArgs(ctx, pinned);
    if ("unread" in sources) {
      out.push({ org, result: notRun(sources.unread) });
      continue;
    }
    // One --out per run (not per criterion), so the criteria of a run share one fleet run per org.
    const result = await runOnce(ctx, "fleet", [...sources.args, ...(pinned.docs ? ["--docs", pinned.docs] : []), "--json", "--out", join(resolve(ctx.scratch, "..", ".."), "fleet-labeled", org.org)], { timeoutMs: 600_000 });
    out.push({ org, result, ...(jsonOf(result) ? { doc: jsonOf(result) as FleetDoc } : {}) });
  }
  return out;
}

/**
 * Why a set of labeled fleet runs measured nothing: every run ended without fleet JSON (for example
 * fleet refused the pinned github:org/repo#<commit> sources). Undefined when at least one run read.
 */
function nothingRead(runs: NonNullable<Awaited<ReturnType<typeof labeledOrgs>>>): string | undefined {
  if (runs.length === 0 || runs.some((run) => run.doc)) return undefined;
  const line = `${runs[0]!.result.stderr}\n${runs[0]!.result.stdout}`.split("\n").map((text) => text.trim()).find(Boolean) ?? `exit ${runs[0]!.result.exit}`;
  return `fleet gave no JSON for any of the ${runs.length} pinned orgs (${runs[0]!.org.org}: ${line.slice(0, 220)})`;
}

function precisionCheck(ctx: RunContext, runs: NonNullable<Awaited<ReturnType<typeof labeledOrgs>>>, scope: string) {
  const evidence: EvidenceRef[] = [];
  const strata = new Map<string, { judged: number; defect: number }>();
  for (const { org, doc } of runs) {
    const classes = new Map(org.findings.map((row) => [row.key, row.class]));
    const row = strata.get(org.stratum) ?? { judged: 0, defect: 0 };
    for (const finding of (doc?.findings ?? []).filter(DRIFT)) {
      const label = classes.get(fleetKey(finding));
      if (!label) continue;
      row.judged += 1;
      if (label === "defect") row.defect += 1;
    }
    strata.set(org.stratum, row);
  }
  for (const [stratum, row] of strata) evidence.push({ kind: "label", summary: `${scope} ${stratum}: ${row.defect} of ${row.judged} judged endpoint findings are defects` });
  const thin = [...strata].filter(([, row]) => row.judged < 30);
  if (thin.length) return ctx.unknown(`fewer than 30 judged findings in stratum ${thin.map(([name]) => name).join(", ")}`, evidence);
  const low = [...strata].filter(([, row]) => row.defect / row.judged < 0.9);
  if (low.length) return ctx.fail(`precision on class defect under 0.9 in ${low.map(([name, row]) => `${name} (${(row.defect / row.judged).toFixed(2)})`).join(", ")}`, evidence);
  return ctx.pass(`precision on class defect at least 0.9 in every stratum (${scope})`, evidence);
}

export function judgedShare(runs: ReadonlyArray<{ doc?: FleetDoc }>): { judged: number; total: number } {
  let judged = 0;
  let total = 0;
  for (const { doc } of runs) {
    const sdks = (doc?.surfaces ?? []).filter((surface) => surface.id.startsWith("sdk:"));
    total += sdks.length;
    judged += sdks.filter((surface) => surface.judged).length;
  }
  return { judged, total };
}

const labeledFleetFixture = (findings: Array<Record<string, unknown>>, surfaces: Array<Record<string, unknown>> = []): Record<string, string> => ({
  "labels/corpus-fleets.json": JSON.stringify({ orgs: [{ org: "brevo", stratum: "buyer", sources: [{ label: "python", repo: "getbrevo/brevo-python", sha: "0".repeat(40) }] }] }),
  "labels/wire/fleet/findings.json": JSON.stringify({ orgs: [{ org: "brevo", stratum: "buyer", findings: findings.map((finding, index) => ({ key: fleetKey(finding as unknown as FleetFinding), class: index === 0 ? "defect" : "false" })) }] }),
  "tool/fleet.json": canned(1, JSON.stringify({ surfaces, findings })),
});
const thirtyUndocumented = Array.from({ length: 30 }, (_, index) => ({ id: `F${index + 1}`, kind: "undocumented", severity: "medium", operations: [`GET /loyalty/${index}`], surfaces: ["sdk:python"] }));

export const fr02 = defineCriterion({
  id: "fleet-report/FR-02",
  area: "fleet-report",
  version: 1,
  owner: 10,
  mode: "machine",
  buyerFirst: true,
  tier: "nightly",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const runs = await labeledOrgs(ctx, () => true);
    if (!runs) return ctx.unknown("the fleet labels (wire/fleet/findings) or the pinned fleets are not committed yet");
    return precisionCheck(ctx, runs, "all orgs");
  },
  redFixtures: [{ id: "brevo-undocumented", describe: "30 undocumented findings from reading one landing page, 1 of them a defect", build: (fx) => cannedTree(fx, "tree", labeledFleetFixture(thirtyUndocumented)) }],
});

export const fr03 = defineCriterion({
  id: "fleet-report/FR-03",
  area: "fleet-report",
  version: 1,
  owner: 4,
  mode: "machine",
  buyerFirst: true,
  tier: "nightly",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const runs = await labeledOrgs(ctx, () => true);
    if (!runs) return ctx.unknown("the fleet labels or the pinned fleets are not committed yet");
    const { judged, total } = judgedShare(runs);
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `${judged} of ${total} SDK sources judged` }];
    if (total === 0) return ctx.unknown("no SDK source in the pinned fleets was read", evidence);
    if (judged / total >= 0.7) return ctx.pass(`${judged} of ${total} SDK sources judged`, evidence);
    return ctx.fail(`${judged} of ${total} SDK sources judged (at least 70%)`, evidence);
  },
  redFixtures: [
    {
      id: "four-of-thirty-four",
      describe: "1 of 4 sources in a pinned fleet is judged (generated SDKs not read)",
      build: (fx) => cannedTree(fx, "tree", labeledFleetFixture([], [{ id: "sdk:python", judged: true }, { id: "sdk:node", judged: false }, { id: "sdk:php", judged: false }, { id: "sdk:go", judged: false }])),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// FR-04: an unread source gives 0 drift findings and every not-judged line is true.
// ------------------------------------------------------------------------------------------------

export const fr04 = defineCriterion({
  id: "fleet-report/FR-04",
  area: "fleet-report",
  // v2: when fleet reads none of the pinned orgs the labeled half is unknown, not a pass on no data.
  version: 2,
  owner: 4,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const fleet = await localFleet(ctx, "three", ["ts", "py", "opaque"]);
    const evidence: EvidenceRef[] = [exitLine("fleet node python opaque --spec harbor", fleet.result)];
    if (!fleet.doc) return ctx.unknown("fleet --json gave no JSON", evidence);
    const onOpaque = (fleet.doc.findings ?? []).filter((finding) => DRIFT(finding) && (finding.surfaces ?? []).includes("sdk:opaque"));
    const notJudged = (fleet.doc.findings ?? []).filter((finding) => /not-judged/.test(finding.kind));
    const wrongLines = notJudged.filter((finding) => !(finding.surfaces ?? []).includes("sdk:opaque"));
    evidence.push({ kind: "finding", summary: `${onOpaque.length} drift findings name the unread source; ${notJudged.length} not-judged lines, ${wrongLines.length} about a source that was read` });
    if (onOpaque.length) return ctx.fail(`${onOpaque.length} drift finding(s) are built from a source that could not be read`, evidence);
    if (wrongLines.length) return ctx.fail(`${wrongLines.length} not-judged line(s) are about a source that was read`, evidence);
    const runs = await labeledOrgs(ctx, () => true);
    if (!runs) return ctx.unknown("the local unread source gives no drift and a true not-judged line; the labeled fleets are not committed yet", evidence);
    const unread = nothingRead(runs);
    if (unread) return ctx.unknown(`the local unread source gives no drift and a true not-judged line; ${unread}`, evidence);
    const labels = labelsOf<FleetLabels>(ctx, "wire/fleet/findings")!;
    let falseLines = 0;
    for (const org of labels.orgs) falseLines += (org.notJudged ?? []).filter((row) => !row.true).length;
    if (falseLines) return ctx.fail(`${falseLines} not-judged lines are labeled false`, evidence);
    return ctx.pass("unread sources give no drift and every not-judged line is true", evidence);
  },
  redFixtures: [
    {
      id: "drift-from-unread",
      describe: "fleet reports GET /customers missing in opaque, a source it read 0 routes from",
      build: (fx) => cannedTree(fx, "tree", { "tool/fleet.json": canned(1, JSON.stringify({ surfaces: [{ id: "sdk:opaque", judged: false }], findings: [{ id: "F01", kind: "missing-in-sdk", severity: "high", operations: ["GET /customers"], surfaces: ["sdk:opaque"] }] })) }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// FR-05: no undocumented finding when the docs were barely read.
// ------------------------------------------------------------------------------------------------

const LANDING = `# Harbor API\n\nWelcome. Start with \`GET /v1/health\` to check the service, then read the reference.\n`;

export const fr05 = defineCriterion({
  id: "fleet-report/FR-05",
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
    const fleet = await localFleet(ctx, "landing", ["py"], { docs: { "index.md": LANDING }, spec: false });
    const evidence: EvidenceRef[] = [exitLine("fleet python --docs <a landing page naming one route>", fleet.result)];
    if (!fleet.doc) return ctx.unknown("fleet --json gave no JSON", evidence);
    const undocumented = (fleet.doc.findings ?? []).filter((finding) => /undocumented|not in the docs/i.test(`${finding.kind} ${finding.title}`));
    evidence.push({ kind: "finding", summary: `${undocumented.length} undocumented findings from docs that name 1 route` });
    if (undocumented.length) return ctx.fail(`${undocumented.length} undocumented finding(s) from docs that were barely read (one landing page)`, evidence);
    const brevo = labelsOf<FleetLabels>(ctx, "wire/fleet/findings")?.orgs.find((org) => org.org === "brevo");
    if (!brevo) return ctx.unknown("no undocumented finding from a barely read landing page; the labeled Brevo case is not committed yet", evidence);
    return ctx.pass("no undocumented finding when the docs were read below the threshold", evidence);
  },
  redFixtures: [
    {
      id: "landing-page-as-docs",
      describe: "fleet reads one landing page and calls 7 SDK routes undocumented",
      build: (fx) => cannedTree(fx, "tree", { "tool/fleet.json": canned(1, JSON.stringify({ findings: Array.from({ length: 7 }, (_, index) => ({ id: `F${index}`, kind: "undocumented", title: "called by python, not in the docs", operations: [`GET /v1/x${index}`] })) })) }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// FR-06, FR-07, FR-09: the Jotform rows.
// ------------------------------------------------------------------------------------------------

interface JotformMatrix {
  schema?: string;
  /** Docs operations covered per SDK label. */
  covered: Record<string, number>;
  deprecations?: string[];
  brokenSamples?: number;
}

export const fr06 = defineCriterion({
  id: "fleet-report/FR-06",
  area: "fleet-report",
  // v2: reads the matrix fleet --json really writes (an array of rows with presentIn), counting the
  // docs operations each SDK covers; v1 read a matrix.surfaces count map no fleet run writes, so it
  // failed every real run (B3 core request).
  version: 2,
  owner: 4,
  mode: "machine",
  buyerFirst: false,
  tier: "nightly",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const truth = labelsOf<JotformMatrix>(ctx, "wire/fleet/jotform-matrix");
    const runs = await labeledOrgs(ctx, (org) => org.org === "jotform");
    if (!truth || !runs?.length) return ctx.unknown("the Jotform matrix labels (wire/fleet/jotform-matrix) or the pinned Jotform fleet are not committed yet");
    const unread = nothingRead(runs);
    if (unread) return ctx.unknown(unread);
    const doc = runs[0]!.doc as unknown as { matrix?: Array<{ presentIn?: string[] }>; surfaces?: Array<{ id: string; label?: string }> } | undefined;
    const rows = Array.isArray(doc?.matrix) ? doc!.matrix : [];
    const docs = (doc?.surfaces ?? []).find((surface) => surface.id === "docs" || surface.id.startsWith("docs"));
    const got: Record<string, number> = {};
    // An SDK covers a docs operation when the matrix row of that route is present in the docs and in the SDK.
    for (const surface of doc?.surfaces ?? []) {
      if (!surface.label || !surface.id.startsWith("sdk:")) continue;
      got[surface.label] = docs ? rows.filter((row) => row.presentIn?.includes(docs.id) && row.presentIn.includes(surface.id)).length : Number.NaN;
    }
    const off = Object.entries(truth.covered).filter(([label, count]) => got[label] !== count);
    const evidence: EvidenceRef[] = [{ kind: "result", summary: Object.entries(truth.covered).map(([label, count]) => `${label} ${got[label] ?? "?"} (label ${count})`).join(", ") }];
    if (off.length) return ctx.fail(`the Jotform matrix differs from the labels on ${off.map(([label]) => label).join(", ")}`, evidence);
    return ctx.pass("the Jotform matrix equals the labels", evidence);
  },
  redFixtures: [
    {
      id: "matrix-off-by-one",
      describe: "node covers 46 docs operations where the label says 47",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "labels/wire/fleet/jotform-matrix.json": JSON.stringify({ covered: { node: 47 } }),
          "labels/corpus-fleets.json": JSON.stringify({ orgs: [{ org: "jotform", stratum: "buyer", sources: [{ label: "node", repo: "jotform/jotform-api-nodejs", sha: "0".repeat(40) }] }] }),
          "labels/wire/fleet/findings.json": JSON.stringify({ orgs: [{ org: "jotform", stratum: "buyer", findings: [] }] }),
          "tool/fleet.json": canned(1, JSON.stringify({ surfaces: [{ id: "docs", label: "docs" }, { id: "sdk:node", label: "node", judged: true }], matrix: Array.from({ length: 47 }, (_, index) => ({ verb: "GET", path: `/r${index}`, presentIn: index < 46 ? ["docs", "sdk:node"] : ["docs"], missingIn: index < 46 ? [] : ["sdk:node"] })), findings: [] })),
        }),
    },
  ],
});

export const DEPRECATED_DOCS = `# Orders\n\n## GET /v1/orders/{id}\n\nDeprecated: this endpoint answers 400 since 2026-01. Use GET /v1/orders?id= instead.\n\n\`\`\`bash\ncurl https://api.harbor.test/v1/orders/ord_1\n\`\`\`\n\n## GET /v1/orders\n\n\`\`\`bash\ncurl https://api.harbor.test/v1/orders\n\`\`\`\n`;

export const fr07 = defineCriterion({
  id: "fleet-report/FR-07",
  area: "fleet-report",
  version: 1,
  owner: 10,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const fleet = await localFleet(ctx, "notes", ["ts", "py"], { docs: { "orders.md": DEPRECATED_DOCS } });
    const evidence: EvidenceRef[] = [exitLine("fleet node python --docs <a page that deprecates GET /v1/orders/{id}>", fleet.result)];
    const said = (fleet.doc?.findings ?? []).some((finding) => /deprecat/i.test(JSON.stringify(finding)));
    evidence.push({ kind: "finding", summary: `the report mentions the deprecation: ${said}` });
    if (!said) return ctx.fail("a documented deprecation of an endpoint both SDKs call is not reported", evidence);
    const truth = labelsOf<JotformMatrix>(ctx, "wire/fleet/jotform-matrix");
    if (!truth?.deprecations) return ctx.unknown("the local deprecation is reported; the 11 labeled Jotform deprecations are not committed yet", evidence);
    const runs = await labeledOrgs(ctx, (org) => org.org === "jotform");
    const deprecations = (runs?.[0]?.doc?.findings ?? []).filter((finding) => /deprecat/i.test(JSON.stringify(finding)));
    const found = truth.deprecations.filter((op) => deprecations.some((finding) => JSON.stringify(finding).includes(op))).length;
    evidence.push({ kind: "result", summary: `${found} of ${truth.deprecations.length} labeled Jotform deprecations reported` });
    if (found >= 9) return ctx.pass(`${found} of ${truth.deprecations.length} labeled deprecations reported`, evidence);
    return ctx.fail(`${found} of ${truth.deprecations.length} labeled deprecations reported (at least 9)`, evidence);
  },
  redFixtures: [{ id: "no-deprecation", describe: "fleet reads the docs and says nothing about the deprecated endpoint", build: (fx) => cannedTree(fx, "tree", { "tool/fleet.json": canned(1, JSON.stringify({ findings: [{ id: "F01", kind: "verb-drift", operations: ["PUT /customers/{}"] }] })) }) }],
});

export const fr09 = defineCriterion({
  id: "fleet-report/FR-09",
  area: "fleet-report",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "nightly",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const truth = labelsOf<{ samples: Array<{ id: string; broken: boolean }>; docs: string }>(ctx, "wire/fleet/jotform-samples");
    if (!truth) return ctx.unknown("the 106 labeled broken Jotform samples (wire/fleet/jotform-samples) are not committed yet");
    const result = await runOnce(ctx, "docs-check", [truth.docs, "--format", "json"], { timeoutMs: 600_000 });
    const doc = jsonOf(result) as { examples?: Array<{ id: string; status: string }> } | undefined;
    const status = new Map((doc?.examples ?? []).map((example) => [example.id, example.status]));
    const broken = truth.samples.filter((sample) => sample.broken);
    const found = broken.filter((sample) => status.get(sample.id) === "drift").length;
    const falseFound = truth.samples.filter((sample) => !sample.broken && status.get(sample.id) === "drift").length;
    const evidence: EvidenceRef[] = [exitLine("docs-check on the Jotform docs", result), { kind: "result", summary: `${found} of ${broken.length} broken samples found, ${falseFound} false` }];
    if (found >= 80 && falseFound <= 5) return ctx.pass(`${found} of ${broken.length} broken samples found, ${falseFound} false`, evidence);
    return ctx.fail(`${found} of ${broken.length} broken samples found (80 needed), ${falseFound} false (at most 5)`, evidence);
  },
  redFixtures: [
    {
      id: "samples-skipped",
      describe: "docs-check skips every Jotform sample (0 of 106 found)",
      build: (fx) => cannedTree(fx, "tree", { "labels/wire/fleet/jotform-samples.json": JSON.stringify({ docs: "docs", samples: Array.from({ length: 106 }, (_, index) => ({ id: `s${index}`, broken: true })) }), "tool/docs-check.json": canned(2, JSON.stringify({ examples: [] })) }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// FR-08: release state; FR-10: evidence, blame and fingerprint on every finding.
// ------------------------------------------------------------------------------------------------

export const fr08 = defineCriterion({
  id: "fleet-report/FR-08",
  area: "fleet-report",
  // v2: reads the release state `lockstep org` gives on offline replays of the committed snapshots,
  // not `lockstep fleet`: fleet (src/routes/fleet.ts) belongs to PR 10, so PR 2 could not turn v1
  // green (design-pr2.md open question 1). Each labeled SDK is found through fleets.lock (org and
  // label) by repository and folder, and its surface.release.state must equal the label. The
  // no-manifest clause runs on the labeled manifest-less SDKs (notPublished): each must read
  // not-published. Unknown while too few labeled SDKs could be replayed to decide.
  version: 2,
  owner: 2,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    type Row = { org: string; label: string; state: string };
    const labels = labelsOf<{ sdks: Row[]; notPublished?: Row[] }>(ctx, "wire/fleet/release-state");
    if (!labels) return ctx.unknown("the 11 labeled SDKs (wire/fleet/release-state) are not committed yet");
    const lock = fleetsLock(ctx);
    if (!lock) return ctx.unknown("the pinned fleets (bench/data/corpus/fleets.lock.json) are not committed yet");
    const store = orgStore(ctx);
    if (!store.index) return ctx.unknown(store.problem!);
    const judged = async (rows: readonly Row[]) => Promise.all(rows.map(async (row) => ({ row, ...(await releaseStateOf(ctx, lock, store, row)) })));
    const sdks = await judged(labels.sdks);
    const clause = await judged(labels.notPublished ?? []);
    const right = sdks.filter((sdk) => sdk.got === sdk.row.state);
    const notRun = sdks.filter((sdk) => sdk.got === undefined);
    const off = sdks.filter((sdk) => sdk.got !== undefined && sdk.got !== sdk.row.state);
    const clauseRan = clause.filter((row) => row.got !== undefined);
    const clauseWrong = clauseRan.filter((row) => row.got !== "not-published");
    const evidence: EvidenceRef[] = [
      { kind: "result", summary: `${right.length} of ${labels.sdks.length} labeled release states right; ${notRun.length} not replayed${off.length ? `; off: ${off.slice(0, 4).map((sdk) => `${sdk.row.org} ${sdk.row.label} ${sdk.got} (label ${sdk.row.state})`).join(", ")}` : ""}` },
      { kind: "result", summary: `no-manifest clause: ${clauseRan.length - clauseWrong.length} of ${clauseRan.length} replayed manifest-less SDKs read not-published (${clause.length} labeled)` },
    ];
    if (clauseWrong.length) return ctx.fail(`a source with no package manifest is not reported as not-published: ${clauseWrong.slice(0, 3).map((row) => `${row.row.org} ${row.row.label} reads ${row.got} (${row.why.slice(0, 80)})`).join("; ")}`, evidence);
    if (right.length + notRun.length < 9) return ctx.fail(`release state right on ${right.length} of ${labels.sdks.length} labeled SDKs (at least 9)`, evidence);
    if (right.length < 9) return ctx.unknown(`release state right on ${right.length} of ${labels.sdks.length} labeled SDKs; ${notRun.length} could not be replayed (${notRun.slice(0, 3).map((sdk) => sdk.why).join("; ")})`, evidence);
    if (!clauseRan.length) return ctx.unknown(`release state right on ${right.length} of ${labels.sdks.length} labeled SDKs; no labeled manifest-less SDK could be replayed, so the not-published clause is not checked`, evidence);
    return ctx.pass(`release state right on ${right.length} of ${labels.sdks.length} labeled SDKs, and ${clauseRan.length} manifest-less SDKs read not-published`, evidence);
  },
  redFixtures: [
    {
      id: "no-manifest-unknown",
      describe: "a source with no manifest gets release unknown, not not-published",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "labels/wire/fleet/release-state.json": JSON.stringify({ sdks: [{ org: "jotform", label: "node", state: "released-no-code-since" }], notPublished: [{ org: "jotform", label: "java", state: "not-published" }] }),
          "labels/corpus-fleets.json": JSON.stringify({ orgs: [{ org: "jotform", stratum: "buyer", sources: [{ label: "node", repo: "jotform/jotform-api-nodejs", sha: "0".repeat(40) }, { label: "java", repo: "jotform/jotform-api-java", sha: "0".repeat(40) }] }] }),
          ...orgStoreFixture("jotform"),
          "tool/org.json": canned(
            0,
            orgReportFixture("jotform", [
              { repo: "jotform/jotform-api-nodejs", release: { state: "unknown", why: "no manifest found" } },
              { repo: "jotform/jotform-api-java", release: { state: "unknown", why: "no manifest found" } },
            ]),
          ),
        }),
    },
  ],
});

export const fr10 = defineCriterion({
  id: "fleet-report/FR-10",
  area: "fleet-report",
  version: 1,
  owner: 10,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const fleet = await localFleet(ctx, "three", ["ts", "py", "opaque"]);
    if (!fleet.doc) return ctx.unknown("fleet --json gave no JSON", [exitLine("fleet", fleet.result)]);
    const roots: Record<string, string> = { "sdk:node": fleet.sources.node ?? "", "sdk:python": fleet.sources.python ?? "", spec: join(fleet.dir, "..") };
    const shown = (fleet.doc.findings ?? []).filter(DRIFT);
    const problems: string[] = [];
    for (const finding of shown) {
      const sides = new Set([...(finding.surfaces ?? []), ...(finding.evidence ?? []).map((item) => item.surface ?? "")]);
      for (const side of sides) {
        const items = (finding.evidence ?? []).filter((item) => item.surface === side);
        const ok = items.some((item) => {
          if (!item.file || !item.line) return false;
          const file = side === "spec" ? harborSpec(ctx) : join(roots[side] ?? "", item.file);
          if (ctx.subject.kind === "fixture") return item.line > 0;
          if (!existsSync(file)) return false;
          const line = readFileSync(file, "utf8").split("\n")[item.line - 1] ?? "";
          return (finding.operations ?? []).some((op) => line.includes(op.split(" ")[1]!.replace(/\{\}/g, "").split("/").filter(Boolean)[0] ?? "\0"));
        });
        if (!ok) problems.push(`${finding.id} ${side}: no evidence whose file and line carry the route`);
      }
      if (!finding.blame) problems.push(`${finding.id}: no blame`);
      if (!finding.fingerprint) problems.push(`${finding.id}: no fingerprint`);
    }
    const evidence: EvidenceRef[] = [{ kind: "finding", summary: `${shown.length} shown findings; ${problems.length} problems${problems.length ? ` (${problems.slice(0, 4).join("; ")})` : ""}` }];
    if (!shown.length) return ctx.unknown("the local fleet showed no finding to judge", evidence);
    if (problems.length) return ctx.fail(`${problems.length} evidence, blame or fingerprint gaps on ${shown.length} shown findings`, evidence);
    const lock = fleetsLock(ctx);
    if (!lock) return ctx.unknown("every local finding carries evidence, blame and fingerprint; the pinned fleets are not committed yet", evidence);
    return ctx.pass("every shown finding carries per-side evidence, a blame and a fingerprint", evidence);
  },
  redFixtures: [
    {
      id: "spec-line-zero",
      describe: "a missing-in-sdk finding cites openapi.yaml line 0 and has no blame or fingerprint",
      build: (fx) => cannedTree(fx, "tree", { "tool/fleet.json": canned(1, JSON.stringify({ findings: [{ id: "F02", kind: "missing-in-sdk", severity: "high", operations: ["GET /orders/{}/items"], surfaces: ["sdk:node"], evidence: [{ surface: "spec", file: "openapi.yaml", line: 0 }] }] })) }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// FR-12, FR-13: known drift recall, and FR-02 with FR-03 on the held-out orgs alone.
// ------------------------------------------------------------------------------------------------

export const fr12 = defineCriterion({
  id: "fleet-report/FR-12",
  area: "fleet-report",
  // v2: when fleet reads none of the pinned orgs the row is unknown, not 0 of 76 reported.
  version: 2,
  owner: 10,
  mode: "machine",
  buyerFirst: false,
  tier: "nightly",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const known = labelsOf<{ items: Array<{ id: string; org: string; operation?: string; kind?: string }> }>(ctx, "wire/fleet/known-drift");
    if (!known) return ctx.unknown("the known-drift list (wire/fleet/known-drift) is not committed yet");
    const runs = await labeledOrgs(ctx, (org) => known.items.some((item) => item.org === org.org));
    if (!runs) return ctx.unknown("the pinned fleets are not committed yet");
    const unread = nothingRead(runs);
    if (unread) return ctx.unknown(unread);
    let found = 0;
    for (const item of known.items) {
      const text = JSON.stringify(runs.find((run) => run.org.org === item.org)?.doc ?? {});
      if (item.operation ? text.includes(item.operation) : false) found += 1;
    }
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `${found} of ${known.items.length} known drift items reported` }];
    if (found / known.items.length >= 0.8) return ctx.pass(`${found} of ${known.items.length} known drift items reported`, evidence);
    return ctx.fail(`${found} of ${known.items.length} known drift items reported (at least 80%)`, evidence);
  },
  redFixtures: [
    {
      id: "known-drift-missed",
      describe: "none of the known drift items is in the report",
      build: (fx) => cannedTree(fx, "tree", { ...labeledFleetFixture([]), "labels/wire/fleet/known-drift.json": JSON.stringify({ items: [{ id: "K1", org: "brevo", operation: "POST /whatsappCampaigns/template" }] }) }),
    },
  ],
});

export const fr13 = defineCriterion({
  id: "fleet-report/FR-13",
  area: "fleet-report",
  version: 1,
  owner: 10,
  mode: "machine",
  buyerFirst: false,
  tier: "nightly",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const runs = await labeledOrgs(ctx, (org) => Boolean(org.heldOut));
    if (!runs?.length) return ctx.unknown("the held-out orgs of the fleet labels are not committed yet");
    const precision = precisionCheck(ctx, runs, "held-out");
    if (precision.status !== "pass") return precision;
    const { judged, total } = judgedShare(runs);
    if (total === 0 || judged / total < 0.7) return ctx.fail(`held-out: ${judged} of ${total} SDK sources judged (at least 70%)`, precision.evidence);
    return ctx.pass("FR-02 and FR-03 hold on the held-out orgs alone", precision.evidence);
  },
  redFixtures: [
    {
      id: "held-out-noise",
      describe: "on a held-out org 29 of 30 endpoint findings are false",
      build: (fx) => {
        const files = labeledFleetFixture(thirtyUndocumented);
        files["labels/wire/fleet/findings.json"] = files["labels/wire/fleet/findings.json"]!.replace('"stratum":"buyer"', '"stratum":"buyer","heldOut":true');
        return cannedTree(fx, "tree", files);
      },
    },
  ],
});
