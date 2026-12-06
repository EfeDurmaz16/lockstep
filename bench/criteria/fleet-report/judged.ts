// fleet-report rows PR 10 owns, read from the judged report (design PR 10 7.2): FR-02 version 2, FR-07 version 2,
// FR-12 version 3 and FR-13 version 2. Each drives the built CLI, `lockstep fleet <label=path>... --json --out <dir>`,
// on the pinned sources of the labeled orgs (local paths in the bench cache), and reads <dir>/report.json, which
// carries every candidate with its disposition. A docs reference is passed only as a recorded snapshot
// (bench/data/corpus/docs-sites.lock.json), never as a live URL. When the build writes no report.json (main before
// PR 10) the rows say unknown and name it. Scorers shared with the PR 10 gates live in truth/tools/org-judged.ts.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { defineCriterion, type FixtureContext, type RunContext } from "../../core/criterion.js";
import type { EvidenceRef, Subject } from "../../core/types.js";
import { subjectMapper, type FleetView, type PinnedOrgRow } from "../../truth/tools/fleet-json.js";
import {
  docsSnapshotOf,
  ENDPOINT_KINDS,
  judgedFleetArgs,
  judgedLabelId,
  labelsByOrg,
  namedClients,
  parseJudgedReport,
  precisionLines,
  precisionReading,
  reportMentions,
  REPORT_FILE,
  shownClaims,
  STRATA,
  type ClientSource,
  type DeprecatedCall,
  type DocsSite,
  type JudgedLabelFile,
  type JudgedRun,
  type OrgLabels,
  type Reading,
  type ShownClaim,
} from "../../truth/tools/org-judged.js";
import { cannedTree, criteriaFile, dataPathOf, exitLine, fixtureFile, jsonOf, labelsOf, runOnce, SYSTEM } from "../check-engine/support.js";
import { DEPRECATED_DOCS, fleetsLock, judgedShare, localFleet, pinnedFleetArgs, type FleetDoc, type FleetsLock } from "./fleet.js";

const TOOL = SYSTEM;

// ------------------------------------------------------------------------------------------------
// Runs and labels.
// ------------------------------------------------------------------------------------------------

/** Every claim-keyed judged label, per org, from the files of the given judged kinds. */
function judgedLabels(ctx: RunContext, kinds: Iterable<string>, lock: FleetsLock | undefined): Map<string, OrgLabels> {
  return labelsByOrg(
    [...kinds].map((kind) => labelsOf<JudgedLabelFile>(ctx, judgedLabelId(kind))),
    lock as unknown as { orgs: PinnedOrgRow[] } | undefined,
  );
}

function docsSites(ctx: RunContext): { sites?: DocsSite[] } | undefined {
  const path = dataPathOf(ctx, "corpus/docs-sites.lock.json");
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as { sites?: DocsSite[] }) : undefined;
}

/**
 * The docs snapshot of an org as a local path. A relative path resolves against the corpus dir (design D8:
 * BENCH_CORPUS_DIR, default <repo>/../lockstep-corpus/docs), or against the fixture's own root.
 */
function snapshotOf(ctx: RunContext, org: string): { path?: string; why: string } {
  const base = ctx.subject.kind === "fixture" ? ctx.subject.root : (process.env.BENCH_CORPUS_DIR ?? resolve(ctx.dataPath(""), "..", "..", "..", "lockstep-corpus", "docs"));
  return docsSnapshotOf(docsSites(ctx), org, base);
}

interface Runs {
  runs: JudgedRun[];
  /** Set when the build under test wrote no report.json: the rows cannot read the judged report at all. */
  noReport?: string;
}

/**
 * One `lockstep fleet ... --json --out <dir>` per pinned org, shared by the criteria of a run (one --out per run).
 * On a fixture the report is the tree's reports/<org>/report.json. The first run whose view came back with no
 * report.json stops the loop: the build does not write the judged report.
 */
async function judgedRuns(ctx: RunContext, lock: FleetsLock, orgs: readonly string[]): Promise<Runs> {
  const runs: JudgedRun[] = [];
  for (const org of orgs) {
    const pinned = lock.orgs.find((row) => row.org === org);
    if (!pinned) continue;
    const base = { org, stratum: pinned.stratum, heldOut: Boolean(pinned.heldOut) };
    const sources = await pinnedFleetArgs(ctx, pinned);
    if ("unread" in sources) {
      runs.push({ ...base, problem: sources.unread });
      continue;
    }
    const out = join(resolve(ctx.scratch, "..", ".."), "fleet-judged", org);
    const docs = snapshotOf(ctx, org).path;
    const result = await runOnce(ctx, "fleet", judgedFleetArgs(sources.args, out, docs), { timeoutMs: 600_000 });
    const view = jsonOf(result) as FleetView | undefined;
    const file = ctx.subject.kind === "fixture" ? fixtureFile(ctx, `reports/${org}/${REPORT_FILE}`) : join(out, REPORT_FILE);
    if (!file || !existsSync(file)) {
      const said = exitLine(`lockstep fleet (${org})`, result).summary;
      if (view) return { runs, noReport: `report.json is absent: lockstep fleet --out wrote no ${REPORT_FILE} for ${org} (${said}); the build under test does not write the judged report` };
      runs.push({ ...base, problem: said });
      continue;
    }
    try {
      runs.push({ ...base, ...(view ? { view } : {}), report: parseJudgedReport(readFileSync(file, "utf8"), file) });
    } catch (error) {
      runs.push({ ...base, ...(view ? { view } : {}), problem: error instanceof Error ? error.message : String(error) });
    }
  }
  return { runs };
}

/** Why runs measured nothing: undefined when at least one gave a report. */
function noneRead(runs: Runs): string | undefined {
  if (runs.noReport) return runs.noReport;
  if (runs.runs.some((run) => run.report)) return undefined;
  if (!runs.runs.length) return "no labeled org is pinned in fleets.lock.json";
  return `no labeled org gave a report.json (${runs.runs[0]!.org}: ${runs.runs[0]!.problem ?? "?"})`;
}

const pinnedOf = (lock: FleetsLock, org: string): PinnedOrgRow | undefined => lock.orgs.find((row) => row.org === org) as unknown as PinnedOrgRow | undefined;

/** The shown claims of the endpoint kinds on these runs, each with its label. */
function endpointClaims(runs: readonly JudgedRun[], labels: ReadonlyMap<string, OrgLabels>, lock: FleetsLock): ShownClaim[] {
  return runs.flatMap((run) => shownClaims(run, labels.get(run.org), subjectMapper(run.view, pinnedOf(lock, run.org)), (kind) => ENDPOINT_KINDS.has(kind)));
}

function verdict(ctx: RunContext, reading: Reading, evidence: EvidenceRef[]) {
  evidence.push(...reading.lines.map((summary) => ({ kind: "label" as const, summary })));
  return reading.status === "pass" ? ctx.pass(reading.note, evidence) : reading.status === "fail" ? ctx.fail(reading.note, evidence) : ctx.unknown(reading.note, evidence);
}

/** FR-02 version 2 on a set of orgs: shown endpoint findings matched to the claim-keyed labels, per stratum. */
async function endpointPrecision(ctx: RunContext, lock: FleetsLock, labels: ReadonlyMap<string, OrgLabels>, scope: string) {
  const runs = await judgedRuns(ctx, lock, [...labels.keys()]);
  const evidence: EvidenceRef[] = [{ kind: "result", summary: `${scope}: ${runs.runs.filter((run) => run.report).length} of ${labels.size} labeled orgs gave a report.json` }];
  const none = noneRead(runs);
  if (none) return { draft: ctx.unknown(none, evidence), runs };
  const claims = endpointClaims(runs.runs, labels, lock);
  const reading = precisionReading(precisionLines(claims, (claim) => claim.stratum, STRATA), scope);
  return { draft: verdict(ctx, reading, evidence), runs };
}

// ------------------------------------------------------------------------------------------------
// Red fixtures: canned trees under red/judged/<name>.json, { describe, files }. A file value that is not a
// string is written as JSON; a tool/<name>.json value may give stdout as JSON too.
// ------------------------------------------------------------------------------------------------

interface RedTree {
  describe: string;
  files: Record<string, unknown>;
}

function redTree(name: string): RedTree {
  return JSON.parse(readFileSync(criteriaFile(`fleet-report/red/judged/${name}.json`), "utf8")) as RedTree;
}

function redJudged(name: string): { id: string; describe: string; build: (fx: FixtureContext) => Promise<Subject> } {
  const tree = redTree(name);
  return {
    id: name,
    describe: tree.describe,
    build: (fx) => {
      const files: Record<string, string> = {};
      for (const [path, value] of Object.entries(tree.files)) {
        if (typeof value === "string") files[path] = value;
        else if (path.startsWith("tool/") && value && typeof value === "object" && typeof (value as { stdout?: unknown }).stdout !== "string") files[path] = JSON.stringify({ ...value, stdout: JSON.stringify((value as { stdout?: unknown }).stdout ?? "") });
        else files[path] = JSON.stringify(value);
      }
      return cannedTree(fx, "tree", files);
    },
  };
}

// ------------------------------------------------------------------------------------------------
// FR-02 version 2.
// ------------------------------------------------------------------------------------------------

export const fr02 = defineCriterion({
  id: "fleet-report/FR-02",
  area: "fleet-report",
  // v2 (design PR 10 7.2): reads report.json of lockstep fleet --out, findings with disposition shown and judged kind
  // endpoint-missing-in-sdk, verb-or-path-differs, params-differ or sdk-calls-undocumented, and matches each to the
  // claim-keyed labels (wire/fleet/judged/<kind>.json) by FindingMatch { kind, subject, operationKey } through
  // truth/match.ts. v1 keyed labels by kind plus the sorted operations of a grouped view row; the new engine emits one
  // finding per surface and operation, so v1's keys match almost nothing. Unlabeled shown findings count as not
  // defect when they exceed 10 percent of shown in a stratum, else they are reported as unjudged. Unknown when no
  // report.json is written (main before PR 10) or nothing is shown.
  version: 2,
  owner: 10,
  mode: "machine",
  buyerFirst: true,
  tier: "nightly",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const lock = fleetsLock(ctx);
    if (!lock) return ctx.unknown("the pinned fleets (bench/data/corpus/fleets.lock.json) are not committed yet");
    const labels = judgedLabels(ctx, ENDPOINT_KINDS, lock);
    if (!labels.size) return ctx.unknown("no claim-keyed judged label of an endpoint kind is committed yet (bench/data/labels/wire/fleet/judged/)");
    return (await endpointPrecision(ctx, lock, labels, "all orgs")).draft;
  },
  redFixtures: [redJudged("fr02-noise")],
});

// ------------------------------------------------------------------------------------------------
// FR-07 version 2.
// ------------------------------------------------------------------------------------------------

interface JotformMatrix {
  /** The org the matrix labels; Jotform when the file does not say (a fixture names its own). */
  org?: string;
  deprecations?: string[];
  deprecatedCalls?: DeprecatedCall[];
}

/** The labeled Jotform clients as pinned sources: the two Go clients share one repository, v2 in its own folder. */
const JOTFORM_CLIENTS: Record<string, Omit<ClientSource, "client">> = {
  nodejs: { label: "node" },
  "go-v1": { label: "go", notUnder: "v2/" },
  "go-v2": { label: "go", under: "v2/" },
};
const JOTFORM = "jotform";
const NAMED_MIN = 9;

export const fr07 = defineCriterion({
  id: "fleet-report/FR-07",
  area: "fleet-report",
  // v2 (design PR 10 7.1, 7.2): of the 11 clients the Jotform labels name as calling a deprecated folder operation
  // (wire/fleet/jotform-matrix.json deprecatedCalls), at least 9 are named by a deprecated-still-shipped finding
  // (shown or fact) of report.json. v1 counted the 5 labeled deprecated operations against a bar of 9, which no
  // build can reach. The local half is kept: a documented deprecation both Harbor SDKs call must be reported.
  // The Jotform half runs only on the recorded docs snapshot (never the live docs) and is unknown while
  // docs-sites.lock.json holds none.
  version: 2,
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
    evidence.push({ kind: "finding", summary: `the local report mentions the deprecation: ${said}` });
    if (!said) return ctx.fail("a documented deprecation of an endpoint both SDKs call is not reported", evidence);
    const truth = labelsOf<JotformMatrix>(ctx, "wire/fleet/jotform-matrix");
    const calls = truth?.deprecatedCalls ?? [];
    const clients = [...new Set(calls.flatMap((call) => call.calledBy))].sort();
    if (!truth?.deprecations?.length || !clients.length) return ctx.unknown("the local deprecation is reported; the labeled clients that call a deprecated operation (wire/fleet/jotform-matrix deprecatedCalls) are not committed yet", evidence);
    const org = truth.org ?? JOTFORM;
    const snapshot = snapshotOf(ctx, org);
    if (!snapshot.path) return ctx.unknown(`the local deprecation is reported; the ${org} half is not measured: ${snapshot.why}`, evidence);
    const lock = fleetsLock(ctx);
    if (!lock?.orgs.some((row) => row.org === org)) return ctx.unknown(`the local deprecation is reported; ${org} is not pinned in fleets.lock.json`, evidence);
    const runs = await judgedRuns(ctx, lock, [org]);
    const none = noneRead(runs);
    if (none) return ctx.unknown(`the local deprecation is reported; ${none}`, evidence);
    const run = runs.runs.find((candidate) => candidate.report)!;
    const pinned = pinnedOf(lock, org);
    const sources: ClientSource[] = clients.map((client) => ({ client, ...(JOTFORM_CLIENTS[client] ?? { label: client }) }));
    const { named, findings } = namedClients(run.report, truth.deprecations, sources, pinned, subjectMapper(run.view, pinned));
    evidence.push({ kind: "result", summary: `${named.length} of ${clients.length} clients named by ${findings} deprecated-still-shipped finding(s) on the ${truth.deprecations.length} labeled operations (not named: ${clients.filter((client) => !named.includes(client)).join(", ") || "none"})` });
    if (named.length >= NAMED_MIN) return ctx.pass(`${named.length} of ${clients.length} ${org} clients that call a deprecated operation are named`, evidence);
    return ctx.fail(`${named.length} of ${clients.length} ${org} clients that call a deprecated operation are named (at least ${NAMED_MIN})`, evidence);
  },
  redFixtures: [redJudged("fr07-five-clients")],
});

// ------------------------------------------------------------------------------------------------
// FR-12 version 3.
// ------------------------------------------------------------------------------------------------

const RECALL_MIN = 0.8;

export const fr12 = defineCriterion({
  id: "fleet-report/FR-12",
  area: "fleet-report",
  // v3 (design PR 10 7.1, 7.2): the denominator is the known-drift items that have an operation (53 of 76); an item
  // counts when its operation appears in a shown finding, a fact row or a not-judged row of its org's report.json.
  // v2 divided by all 76 items while only the 53 with an operation can ever match, so its ceiling was 53 of 76,
  // 69.7 percent, against a bar of 80. Unknown when no report.json is written.
  version: 3,
  owner: 10,
  mode: "machine",
  buyerFirst: false,
  tier: "nightly",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const known = labelsOf<{ items: Array<{ id: string; org: string; operation?: string }> }>(ctx, "wire/fleet/known-drift");
    if (!known) return ctx.unknown("the known-drift list (wire/fleet/known-drift) is not committed yet");
    const items = known.items.filter((item) => item.operation);
    if (!items.length) return ctx.unknown("no known-drift item names an operation");
    const lock = fleetsLock(ctx);
    if (!lock) return ctx.unknown("the pinned fleets are not committed yet");
    const runs = await judgedRuns(ctx, lock, [...new Set(items.map((item) => item.org))]);
    const none = noneRead(runs);
    if (none) return ctx.unknown(none);
    const reports = new Map(runs.runs.map((run) => [run.org, run.report]));
    const found = items.filter((item) => {
      const hit = reportMentions(reports.get(item.org), item.operation!);
      return hit.shown.length + hit.fact.length + hit.notJudged.length > 0;
    });
    const unread = items.filter((item) => !reports.get(item.org));
    const evidence: EvidenceRef[] = [
      { kind: "result", summary: `${found.length} of ${items.length} known-drift items with an operation appear in a shown, fact or not-judged row of their org's report.json` },
      { kind: "result", summary: `${unread.length} items have no report of their org (not pinned or not read)${unread.length ? `: ${[...new Set(unread.map((item) => item.org))].slice(0, 6).join(", ")}` : ""}` },
    ];
    if (found.length / items.length >= RECALL_MIN) return ctx.pass(`${found.length} of ${items.length} known-drift items with an operation reported`, evidence);
    return ctx.fail(`${found.length} of ${items.length} known-drift items with an operation reported (at least 80%)`, evidence);
  },
  redFixtures: [redJudged("fr12-missed")],
});

// ------------------------------------------------------------------------------------------------
// FR-13 version 2.
// ------------------------------------------------------------------------------------------------

export const fr13 = defineCriterion({
  id: "fleet-report/FR-13",
  area: "fleet-report",
  // v2 (design PR 10 7.2): FR-02 version 2 and FR-03 on the orgs fleets.lock.json marks heldOut true. v1 read heldOut
  // from wire/fleet/findings.json, where every org is false while the lock holds 18 held-out orgs, so it could only
  // say unknown. The FR-03 half reads the judged share of SDK sources from the view of the same runs.
  version: 2,
  owner: 10,
  mode: "machine",
  buyerFirst: false,
  tier: "nightly",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const lock = fleetsLock(ctx);
    if (!lock) return ctx.unknown("the pinned fleets (bench/data/corpus/fleets.lock.json) are not committed yet");
    const heldOut = lock.orgs.filter((row) => row.heldOut).map((row) => row.org);
    if (!heldOut.length) return ctx.unknown("fleets.lock.json marks no org held out");
    const labels = new Map([...judgedLabels(ctx, ENDPOINT_KINDS, lock)].filter(([org]) => heldOut.includes(org)));
    if (!labels.size) return ctx.unknown(`no claim-keyed judged label names one of the ${heldOut.length} held-out orgs yet (the reviewer's blind labels come after the cutover)`);
    const precision = await endpointPrecision(ctx, lock, labels, "held-out");
    if (precision.draft.status !== "pass") return precision.draft;
    const runs = await judgedRuns(ctx, lock, heldOut);
    const none = noneRead(runs);
    if (none) return ctx.unknown(none, precision.draft.evidence);
    const { judged, total } = judgedShare(runs.runs.map((run) => (run.view ? { doc: run.view as unknown as FleetDoc } : {})));
    const evidence = [...precision.draft.evidence, { kind: "result" as const, summary: `held-out: ${judged} of ${total} SDK sources judged` }];
    if (total === 0 || judged / total < 0.7) return ctx.fail(`held-out: ${judged} of ${total} SDK sources judged (at least 70%)`, evidence);
    return ctx.pass("FR-02 version 2 and FR-03 hold on the held-out orgs alone", evidence);
  },
  redFixtures: [redJudged("fr13-held-out-noise")],
});
