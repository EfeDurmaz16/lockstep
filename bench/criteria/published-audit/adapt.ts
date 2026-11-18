// published-audit rows on adapt, the reader that maps an SDK's methods to spec operations: PA-04
// precision and recall, PA-05 a reader that reaches a small share, PA-06 verbs in options and
// helpers, PA-07 unreadable SDKs, PA-12 correct rows marked for review. Local hand-written SDKs with
// known truth can fail a row; the labeled published SDKs (network) are needed to pass PA-04, PA-05,
// PA-06 and PA-12.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { ensureSpec, SpecNotPinned } from "../../core/kits.js";
import { repoRoot } from "../../core/paths.js";
import type { ToolResult } from "../../core/tools.js";
import type { EvidenceRef } from "../../core/types.js";
import { canned, cannedTree, exitLine, harborSpec, jsonOf, labelsOf, printed, runOnce, SYSTEM } from "../check-engine/support.js";
import { materialize } from "./support.js";

const TOOL = SYSTEM;

interface AdaptMapping {
  operationId?: string;
  method: string;
  path: string;
  target?: string;
  confidence?: string;
  evidence?: string;
}
interface AdaptCoverage {
  missing?: Array<{ method: string; path: string }>;
  readable?: { verdict?: string; ratio?: number };
}
export interface AdaptRun {
  result: ToolResult;
  mappings: AdaptMapping[];
  coverage?: AdaptCoverage;
  notes: string[];
}

/** adapt --json; the report is an array (one entry per SDK) or a single object. */
export function adaptDoc(result: ToolResult): Omit<AdaptRun, "result"> {
  const doc = jsonOf(result) as unknown;
  const first = (Array.isArray(doc) ? doc[0] : doc) as { mappings?: AdaptMapping[]; coverage?: AdaptCoverage; notes?: unknown[] } | undefined;
  return { mappings: first?.mappings ?? [], ...(first?.coverage ? { coverage: first.coverage } : {}), notes: (first?.notes ?? []).map((note) => String(typeof note === "string" ? note : JSON.stringify(note))) };
}

/** adapt a local hand-written SDK fixture from its dir against the Harbor spec. */
async function adaptLocal(ctx: RunContext, fixture: string, name: string): Promise<AdaptRun> {
  const dir = join(ctx.scratch, `adapt-${name}`);
  mkdirSync(dir, { recursive: true });
  const sdk = ctx.subject.kind === "fixture" ? dir : materialize(fixture, join(dir, name));
  const result = await runOnce(ctx, "adapt", [name, "--from-dir", sdk, "--spec", harborSpec(ctx), "--language", "ts", "--json"], { cwd: dir, timeoutMs: 120_000 });
  return { result, ...adaptDoc(result) };
}

const byRoute = (mapping: AdaptMapping): boolean => Boolean(mapping.target) && mapping.evidence === "route";
const key = (mapping: { method: string; path: string }): string => `${mapping.method.toUpperCase()} ${mapping.path}`;

/** Truth for the local fixtures: which method sends each Harbor operation (null: none does). */
const TRUTH: Record<string, Record<string, string | null>> = {
  "harbor-node": {
    "GET /v1/customers": "customers.list",
    "POST /v1/customers": "customers.create",
    "GET /v1/customers/{id}": "customers.retrieve",
    "GET /v1/orders": "orders.list",
    "POST /v1/orders": "orders.create",
    "GET /v1/orders/{id}": "orders.retrieve",
  },
  "harbor-indirect": {
    "GET /v1/customers": "customers.list",
    "POST /v1/customers": "customers.create",
    "GET /v1/customers/{id}": "customers.retrieve",
    "GET /v1/orders": "orders.list",
    "POST /v1/orders": "orders.create",
    "GET /v1/orders/{id}": "orders.retrieve",
  },
};

function score(run: AdaptRun, truth: Record<string, string | null>): { mapped: number; correct: number; sent: number; wrong: string[]; lost: string[] } {
  const mapped = run.mappings.filter(byRoute);
  const wrong = mapped.filter((mapping) => truth[key(mapping)] !== mapping.target).map((mapping) => `${key(mapping)} -> ${mapping.target}`);
  const sent = Object.values(truth).filter(Boolean).length;
  const lost = Object.entries(truth)
    .filter(([op, target]) => target && !mapped.some((mapping) => key(mapping) === op && mapping.target === target))
    .map(([op]) => op);
  return { mapped: mapped.length, correct: mapped.length - wrong.length, sent, wrong, lost };
}

// ------------------------------------------------------------------------------------------------
// PA-04: mapping precision at least 0.98 and recall at least 0.95 on the 806 labeled operations.
// ------------------------------------------------------------------------------------------------

interface AdaptOps {
  schema?: string;
  sdks: Array<{ id: string; package: string; spec: string; stripPrefix?: string; ops: Array<{ method: string; path: string; target: string | null; tag?: string }> }>;
}

async function adaptPublished(ctx: RunContext, pkg: string, specId: string): Promise<AdaptRun | { stopped: string }> {
  const dir = join(ctx.scratch, `published-${pkg.replace(/[^a-z0-9]+/gi, "_")}`);
  mkdirSync(dir, { recursive: true });
  let spec = specId;
  if (ctx.subject.kind !== "fixture") {
    try {
      spec = await ensureSpec(specId, ctx.cacheDir, repoRoot());
    } catch (error) {
      return { stopped: `the ${specId} spec is not available: ${error instanceof SpecNotPinned ? error.message : String(error)}` };
    }
  }
  const result = await runOnce(ctx, "adapt", [pkg, "--spec", spec, "--json"], { cwd: dir, timeoutMs: 600_000 });
  return { result, ...adaptDoc(result) };
}

export const pa04 = defineCriterion({
  id: "published-audit/PA-04",
  area: "published-audit",
  version: 1,
  owner: 4,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const local = score(await adaptLocal(ctx, "hand/ts/harbor-node", "harbor-node"), TRUTH["harbor-node"]!);
    evidence.push({ kind: "result", summary: `local harbor-node: ${local.correct} of ${local.mapped} mapped rows right, ${local.sent - local.lost.length} of ${local.sent} sent routes found` });
    if (local.wrong.length || local.lost.length) return ctx.fail(`adapt maps the hand-written Harbor SDK wrong (${[...local.wrong, ...local.lost.map((op) => `${op} not found`)].slice(0, 4).join("; ")})`, evidence);
    const labels = labelsOf<AdaptOps>(ctx, "wire/published-audit/adapt-ops");
    if (!labels) return ctx.unknown("the local SDK maps right; the 806 labeled operations (wire/published-audit/adapt-ops) are not committed yet", evidence);
    let mapped = 0;
    let correct = 0;
    let sent = 0;
    for (const sdk of labels.sdks) {
      const run = await adaptPublished(ctx, sdk.package, sdk.spec);
      if ("stopped" in run) return ctx.unknown(`${sdk.id}: ${run.stopped}`, evidence);
      const truth = Object.fromEntries(sdk.ops.map((op) => [`${op.method.toUpperCase()} ${op.path}`, op.target]));
      const scored = score(run, truth);
      mapped += scored.mapped;
      correct += scored.correct;
      sent += scored.sent;
      evidence.push({ kind: "result", summary: `${sdk.id}: ${scored.correct} of ${scored.mapped} right, recall ${scored.sent - scored.lost.length} of ${scored.sent}` });
    }
    const precision = mapped ? correct / mapped : 0;
    const recall = sent ? correct / sent : 0;
    if (precision >= 0.98 && recall >= 0.95) return ctx.pass(`precision ${precision.toFixed(3)}, recall ${recall.toFixed(3)} on ${sent} labeled operations`, evidence);
    return ctx.fail(`precision ${precision.toFixed(3)} (0.98), recall ${recall.toFixed(3)} (0.95)`, evidence);
  },
  redFixtures: [
    {
      id: "name-similarity-mapping",
      describe: "adapt maps GET /v1/orders/{id} to customers.retrieve by name, and misses orders.create",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "tool/adapt.json": canned(0, JSON.stringify([{ coverage: {}, mappings: [{ method: "GET", path: "/v1/customers", target: "customers.list", evidence: "route" }, { method: "GET", path: "/v1/orders/{id}", target: "customers.retrieve", evidence: "route" }] }])),
        }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// PA-05: when the reader reaches only a small share, nothing is called missing and the exit is 2.
// ------------------------------------------------------------------------------------------------

function calledMissing(run: AdaptRun): number {
  return run.coverage?.missing?.length ?? 0;
}

export const pa05 = defineCriterion({
  id: "published-audit/PA-05",
  area: "published-audit",
  version: 1,
  owner: 4,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const local = await adaptLocal(ctx, "hand/partial/harbor-partial", "harbor-partial");
    const evidence: EvidenceRef[] = [exitLine("adapt harbor-partial (1 of 10 methods has a readable route)", local.result), { kind: "result", summary: `${calledMissing(local)} operations called missing; read verdict ${local.coverage?.readable?.verdict ?? "?"}` }];
    if (calledMissing(local) > 0 || local.result.exit !== 2) return ctx.fail(`a reader that reaches 1 of 10 sending methods calls ${calledMissing(local)} operations missing and exits ${local.result.exit} (0 missing and exit 2 expected)`, evidence);
    const stripe = await adaptPublished(ctx, "pypi:stripe==17.0.0", "stripe");
    if ("stopped" in stripe) return ctx.unknown(`the local partial SDK is handled; Stripe on PyPI could not run: ${stripe.stopped}`, evidence);
    evidence.push(exitLine("adapt pypi:stripe==17.0.0", stripe.result), { kind: "result", summary: `${calledMissing(stripe)} operations called missing` });
    if (calledMissing(stripe) > 0 || stripe.result.exit !== 2) return ctx.fail(`Stripe on PyPI: ${calledMissing(stripe)} operations called missing, exit ${stripe.result.exit}`, evidence);
    return ctx.pass("a reader that reaches a small share calls nothing missing and exits 2, locally and on Stripe PyPI", evidence);
  },
  redFixtures: [
    {
      id: "small-share-says-missing",
      describe: "adapt reads 1 of 10 methods, says 11 operations are missing and exits 0",
      build: (fx) => cannedTree(fx, "tree", { "tool/adapt.json": canned(0, JSON.stringify([{ coverage: { missing: Array.from({ length: 11 }, (_, index) => ({ method: "GET", path: `/v1/x${index}` })), readable: { verdict: "read", ratio: 1 } }, mappings: [] }])) }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// PA-06: a verb given in request options and a verb sent by a helper in another module are read.
// ------------------------------------------------------------------------------------------------

interface AdaptOpsTagged {
  sdks: Array<{ id: string; package: string; spec: string; ops: Array<{ method: string; path: string; target: string | null; tag?: string }> }>;
}

export const pa06 = defineCriterion({
  id: "published-audit/PA-06",
  area: "published-audit",
  version: 1,
  owner: 4,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const run = await adaptLocal(ctx, "hand/indirect/harbor-indirect", "harbor-indirect");
    const scored = score(run, TRUTH["harbor-indirect"]!);
    const indirect = ["POST /v1/customers", "POST /v1/orders"];
    const wrong = indirect.filter((op) => scored.lost.includes(op) || scored.wrong.some((row) => row.startsWith(op)));
    const evidence: EvidenceRef[] = [exitLine("adapt harbor-indirect", run.result), { kind: "result", summary: `verb in request options (POST /v1/customers): ${wrong.includes("POST /v1/customers") ? "missed" : "read"}; helper in another module (POST /v1/orders): ${wrong.includes("POST /v1/orders") ? "missed" : "read"}` }];
    if (wrong.length) return ctx.fail(`adapt misreads ${wrong.length} of 2 indirect verbs (${wrong.join(", ")})`, evidence);
    const labels = labelsOf<AdaptOpsTagged>(ctx, "wire/published-audit/adapt-ops");
    const tagged = labels?.sdks.flatMap((sdk) => sdk.ops.filter((op) => op.tag === "verb-in-options" || op.tag === "helper-module").map((op) => ({ sdk, op }))) ?? [];
    if (!tagged.length) return ctx.unknown("both local indirect verbs are read; the 16 labeled rows (tag verb-in-options or helper-module in adapt-ops) are not committed yet", evidence);
    let misses = 0;
    for (const sdk of [...new Set(tagged.map((row) => row.sdk))]) {
      const published = await adaptPublished(ctx, sdk.package, sdk.spec);
      if ("stopped" in published) return ctx.unknown(`${sdk.id}: ${published.stopped}`, evidence);
      for (const { op } of tagged.filter((row) => row.sdk === sdk)) if (!published.mappings.some((mapping) => byRoute(mapping) && key(mapping) === `${op.method.toUpperCase()} ${op.path}` && mapping.target === op.target)) misses += 1;
    }
    evidence.push({ kind: "result", summary: `${tagged.length - misses} of ${tagged.length} labeled indirect rows read right` });
    if (misses) return ctx.fail(`${misses} of ${tagged.length} labeled indirect rows are read wrong`, evidence);
    return ctx.pass(`all ${tagged.length} labeled indirect rows are read right`, evidence);
  },
  redFixtures: [
    {
      id: "options-verb-read-as-get",
      describe: "getAPIList(path, Page, { method: 'post' }) is read as GET and the helper module is not followed",
      build: (fx) => cannedTree(fx, "tree", { "tool/adapt.json": canned(0, JSON.stringify([{ coverage: {}, mappings: [{ method: "GET", path: "/v1/customers", target: "customers.list", evidence: "route" }] }])) }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// PA-07: an SDK that cannot be read gives could-not-read with the reason, and 0 drift findings.
// ------------------------------------------------------------------------------------------------

export const pa07 = defineCriterion({
  id: "published-audit/PA-07",
  area: "published-audit",
  version: 1,
  owner: 4,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const run = await adaptLocal(ctx, "hand/opaque/harbor-opaque", "harbor-opaque");
    const text = printed(run.result);
    const report = ctx.subject.kind === "fixture" ? "" : readReportMd(join(ctx.scratch, "adapt-harbor-opaque"));
    const couldNotRead = /could not read|unreadable|cannot read/i.test(text) || run.coverage?.readable?.verdict === "unreadable";
    const reason = /\b\d+ of \d+\b|no call site|not resolve|could not/i.test(text);
    const missing = calledMissing(run);
    const driftNotes = run.notes.filter((note) => /sends \w+ .* where the spec says/i.test(note)).length;
    const mdMissing = (report.match(/\|\s*missing\s*\|[^\n]*no SDK method sends this route/g) ?? []).length;
    const evidence: EvidenceRef[] = [exitLine("adapt harbor-opaque (routes built from config pieces)", run.result), { kind: "result", summary: `could-not-read: ${couldNotRead}; operations listed as missing in --json: ${missing}; drift notes: ${driftNotes}; report rows "missing, no SDK method sends this route": ${mdMissing}` }];
    const problems: string[] = [];
    if (!couldNotRead || !reason) problems.push("no could-not-read verdict with its reason");
    if (missing || driftNotes || mdMissing) problems.push(`the unreadable SDK still carries drift claims (${missing} missing in --json, ${mdMissing} missing rows in the written report, ${driftNotes} verb drifts)`);
    if (problems.length) return ctx.fail(problems.join("; "), evidence);
    return ctx.pass("an unreadable SDK gives could-not-read with the reason and no drift claim", evidence);
  },
  redFixtures: [
    {
      id: "unreadable-lists-missing",
      describe: "adapt says could not read this SDK and still lists 12 operations as missing",
      build: (fx) => cannedTree(fx, "tree", { "tool/adapt.json": canned(1, JSON.stringify([{ coverage: { missing: Array.from({ length: 12 }, (_, index) => ({ method: "GET", path: `/v1/x${index}` })), readable: { verdict: "unreadable" } }, mappings: [] }]), "adapt harbor-opaque (local): could not read this SDK. 0 of 0 public methods that send a request have a route the reader could read\n") }),
    },
  ],
});

function readReportMd(dir: string): string {
  const adaptDir = join(dir, ".lockstep", "adapt");
  const path = join(adaptDir, "harbor-opaque-ts.md");
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

// ------------------------------------------------------------------------------------------------
// PA-12: on the OpenAI SDK at most 10% of correct mappings are marked for review.
// ------------------------------------------------------------------------------------------------

export const pa12 = defineCriterion({
  id: "published-audit/PA-12",
  area: "published-audit",
  version: 1,
  owner: 4,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const reviewShare = (run: AdaptRun, truth: Record<string, string | null>): { correct: number; review: number } => {
      const correct = run.mappings.filter((mapping) => byRoute(mapping) && truth[key(mapping)] === mapping.target);
      return { correct: correct.length, review: correct.filter((mapping) => mapping.confidence !== "high").length };
    };
    const local = reviewShare(await adaptLocal(ctx, "hand/ts/harbor-node", "harbor-node"), TRUTH["harbor-node"]!);
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `local harbor-node: ${local.review} of ${local.correct} correct rows marked for review` }];
    if (local.correct && local.review / local.correct > 0.1) return ctx.fail(`${local.review} of ${local.correct} correct mappings of the hand-written SDK are marked for review`, evidence);
    const labels = labelsOf<AdaptOps>(ctx, "wire/published-audit/adapt-ops");
    const openai = labels?.sdks.find((sdk) => /openai/.test(sdk.package));
    if (!openai) return ctx.unknown("the OpenAI rows of wire/published-audit/adapt-ops are not committed yet", evidence);
    const run = await adaptPublished(ctx, openai.package, openai.spec);
    if ("stopped" in run) return ctx.unknown(run.stopped, evidence);
    const share = reviewShare(run, Object.fromEntries(openai.ops.map((op) => [`${op.method.toUpperCase()} ${op.path}`, op.target])));
    evidence.push({ kind: "result", summary: `${openai.package}: ${share.review} of ${share.correct} correct rows marked medium or low` });
    if (share.correct === 0) return ctx.unknown("no OpenAI mapping matched the labels", evidence);
    if (share.review / share.correct <= 0.1) return ctx.pass(`${share.review} of ${share.correct} correct OpenAI mappings are marked for review`, evidence);
    return ctx.fail(`${share.review} of ${share.correct} correct OpenAI mappings are marked for review (at most 10%)`, evidence);
  },
  redFixtures: [
    {
      id: "correct-rows-medium",
      describe: "every correct mapping is marked medium, so a buyer reviews all of them",
      build: (fx) => cannedTree(fx, "tree", { "tool/adapt.json": canned(0, JSON.stringify([{ coverage: {}, mappings: [{ method: "GET", path: "/v1/customers", target: "customers.list", evidence: "route", confidence: "medium" }, { method: "POST", path: "/v1/customers", target: "customers.create", evidence: "route", confidence: "medium" }] }])) }),
    },
  ],
});
