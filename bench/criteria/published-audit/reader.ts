// published-audit rows of PR 4 (design-pr4.md 9.2): PA-13 generated SDKs against their own answer
// key, PA-14 hand-written SDKs against the held-out route labels, PA-15 site precision and phantom
// operations, PA-16 languages at the recall bar. Each drives `lockstep read SOURCE --json` on pinned
// clones through the reader helpers of fleet-report/reader.ts; reads are shared across these rows.
//
// Held-out control: the hand-written labels (wire/reader/handwritten/**) are read here at run time and
// only counts leave this file. No operation key, file or line of a held-out label is printed.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { ensureSpec } from "../../core/kits.js";
import { repoRoot } from "../../core/paths.js";
import { readSpecModel } from "../../core/spec.js";
import type { EvidenceRef } from "../../core/types.js";
import { dataPathOf, labelsOf, SYSTEM } from "../check-engine/support.js";
import {
  corpusFile,
  countBy,
  fact,
  factRoute,
  isJudged,
  judgedFacts,
  keyRoute,
  labelFolder,
  probeRead,
  READ_ABSENT,
  readDoc,
  readFixture,
  readRows,
  routeOf,
  sameRoute,
  shareLine,
  type ReadFact,
  type ReadOutcome,
  type Route,
  type SourceRow,
} from "../fleet-report/reader.js";

const TOOL = SYSTEM;

/** Language ids as the reports print them: typescript and node read as ts, javascript as js. */
function languageId(text: string | undefined): string {
  const lower = (text ?? "").toLowerCase();
  const aliases: Record<string, string> = { typescript: "ts", node: "ts", javascript: "js", py: "python", golang: "go", "c#": "csharp", dotnet: "csharp", cs: "csharp", rb: "ruby" };
  return aliases[lower] ?? (lower || "unknown");
}

const matches = (facts: readonly ReadFact[], want: Route, basePaths: readonly string[] = []): ReadFact[] => facts.filter((item) => {
  const route = factRoute(item);
  return Boolean(route && sameRoute(route, want, basePaths));
});

const ratio = (ok: number, n: number): string => (n ? `${((ok / n) * 100).toFixed(1)}%` : "none");

// ------------------------------------------------------------------------------------------------
// Generated SDKs and their answer keys (PA-13, PA-16).
// ------------------------------------------------------------------------------------------------

interface GeneratedLock {
  schema?: string;
  pinnedAt?: string;
  seed?: string;
  sdks: Array<{ id: string; org?: string; repo: string; sha: string; language: string; generator?: string; generatorVersion?: string; heldOut?: boolean; subdir?: string; answerKey?: { kind?: string; file?: string } }>;
}
interface AnswerKeyLabel {
  sdk?: string;
  operations?: Array<{ verb?: string; method?: string; path: string; operationId?: string }>;
  endpointCount?: number;
}

export interface GeneratedScore {
  row: SourceRow;
  outcome: ReadOutcome;
  /** Undefined when the SDK has no answer key file or was not read. */
  recall?: number;
  keyRows: number;
  judged: boolean;
  missingKey: boolean;
  atBar: boolean;
}

const GENERATED_BAR = 0.95;
const MIN_GENERATED = 40;

async function generatedScores(ctx: RunContext): Promise<{ lock: GeneratedLock; scores: GeneratedScore[] } | undefined> {
  const lock = corpusFile<GeneratedLock>(ctx, "generated-sdks.lock.json");
  if (!lock) return undefined;
  const rows: SourceRow[] = lock.sdks.map((sdk) => ({ id: sdk.id, repo: sdk.repo, sha: sdk.sha, ...(sdk.subdir ? { subdir: sdk.subdir } : {}), ...(sdk.org ? { org: sdk.org } : {}), language: languageId(sdk.language), stratum: "generated", heldOut: Boolean(sdk.heldOut) }));
  const outcomes = await readRows(ctx, rows);
  const scores = outcomes.map((outcome): GeneratedScore => {
    const key = labelsOf<AnswerKeyLabel>(ctx, `wire/reader/answer-keys/${outcome.row.id}`);
    const judged = isJudged(outcome.model);
    if (!key || !outcome.result) return { row: outcome.row, outcome, keyRows: 0, judged, missingKey: !key, atBar: false };
    const facts = judgedFacts(outcome.model);
    const operations = (key.operations ?? []).flatMap((op) => {
      const route = routeOf(op.verb ?? op.method, op.path);
      return route ? [route] : [];
    });
    let recall: number;
    if (operations.length) recall = operations.filter((want) => matches(facts, want).length > 0).length / operations.length;
    else if (key.endpointCount) recall = Math.min(1, new Set(facts.map((item) => JSON.stringify(factRoute(item)))).size / key.endpointCount);
    else recall = 0;
    return { row: outcome.row, outcome, recall, keyRows: operations.length || key.endpointCount || 0, judged, missingKey: false, atBar: judged && recall >= GENERATED_BAR };
  });
  return { lock, scores };
}

export const pa13 = defineCriterion({
  id: "published-audit/PA-13",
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
    const probe = await probeRead(ctx);
    if (!probe.present) return ctx.fail(READ_ABSENT, [probe.evidence]);
    const generated = await generatedScores(ctx);
    if (!generated) return ctx.unknown("the generated SDK pins (bench/data/corpus/generated-sdks.lock.json) are not committed yet", [probe.evidence]);
    const { lock, scores } = generated;
    const measured = scores.filter((score) => score.recall !== undefined);
    const below = measured.filter((score) => !score.atBar);
    // The held-out pins are the headline: the dialect rules were written on the others, which are a tuning number.
    const held = measured.filter((score) => score.row.heldOut);
    const tuning = measured.filter((score) => !score.row.heldOut);
    const evidence: EvidenceRef[] = [
      { kind: "result", summary: `held-out: ${held.filter((score) => score.atBar).length} of ${held.length} at the bar; tuning set (rules written on it): ${tuning.filter((score) => score.atBar).length} of ${tuning.length}` },
      { kind: "result", summary: `${lock.sdks.length} pinned generated SDKs; ${measured.length} measured; ${measured.length - below.length} judged at ${GENERATED_BAR * 100}% recall or more; ${scores.filter((score) => score.missingKey).length} with no answer key file; ${scores.filter((score) => !score.outcome.result).length} not read` },
    ];
    for (const [language, cell] of countBy(measured, (score) => `${score.row.language}${score.row.heldOut ? " held-out" : ""}`, (score) => score.atBar)) evidence.push({ kind: "result", summary: `${language}: ${cell.ok} of ${cell.n} SDKs at the bar` });
    const named = below.filter((score) => !score.row.heldOut).slice(0, 6).map((score) => `${score.row.id} ${ratio(Math.round((score.recall ?? 0) * score.keyRows), score.keyRows)}${score.judged ? "" : ` not judged (${score.outcome.model?.abstain?.code ?? "no model"})`}`);
    if (named.length) evidence.push({ kind: "result", summary: `below the bar: ${named.join(", ")}` });
    if (below.length) return ctx.fail(`held-out: ${held.filter((score) => score.atBar).length} of ${held.length} generated SDKs at ${GENERATED_BAR * 100}% answer-key recall (tuning set ${tuning.filter((score) => score.atBar).length} of ${tuning.length}); ${below.length} of ${measured.length} below the bar`, evidence);
    const open: string[] = [];
    if (lock.sdks.length < MIN_GENERATED) open.push(`${lock.sdks.length} generated SDKs are pinned (at least ${MIN_GENERATED} needed)`);
    if (scores.some((score) => score.missingKey)) open.push(`${scores.filter((score) => score.missingKey).length} pinned SDKs have no answer key file under wire/reader/answer-keys`);
    if (scores.some((score) => !score.outcome.result)) open.push(`${scores.filter((score) => !score.outcome.result).length} SDKs not read (${scores.find((score) => !score.outcome.result)!.outcome.stopped})`);
    if (open.length) return ctx.unknown(`every measured SDK is at the bar; ${open.join("; ")}`, evidence);
    return ctx.pass(`all ${measured.length} pinned generated SDKs are judged at ${GENERATED_BAR * 100}% answer-key recall or more`, evidence);
  },
  redFixtures: [
    {
      id: "answer-key-ignored",
      describe: "read finds 1 of the 20 operations its own embedded spec lists",
      build: (fx) =>
        readFixture(
          fx,
          {
            "corpus/generated-sdks.lock.json": JSON.stringify({ schema: "bench.generated-sdks-lock/v1", pinnedAt: "fixture", seed: "fixture", sdks: [{ id: "acme-go", org: "acme", repo: "acme/acme-go", sha: "b".repeat(40), language: "go", generator: "openapi-generator", heldOut: false, answerKey: { kind: "embedded-spec", file: "api/openapi.yaml" } }] }),
            "labels/wire/reader/answer-keys/acme-go.json": JSON.stringify({ sdk: "acme-go", operations: Array.from({ length: 20 }, (_, index) => ({ verb: "GET", path: `/v1/things${index}/{id}` })) }),
          },
          readDoc({ languages: ["go"], requests: [fact("GET", "/v1/things0/{id}")], unread: [], graphShare: 1 }),
          0,
        ),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// Hand-written SDKs and their held-out route labels (PA-14, PA-15, PA-16).
// ------------------------------------------------------------------------------------------------

interface HandLabelFile {
  sdk: { id: string; org?: string; repo: string; sha: string; language: string; subdir?: string; truth?: { kind?: string; file?: string } };
  seed?: unknown;
  cases: Array<{ id: string; operationKey: string; expect: { sends: true; file?: string; line?: number } | { sends: false; ruling?: string }; note?: string; skeptic?: unknown }>;
}

export interface HandScore {
  row: SourceRow;
  outcome: ReadOutcome;
  /** Routes labeled sends: true, and how many of them a judged request matches. */
  sends: number;
  matched: number;
  /** Labeled cases a judged request matches, for site precision: right (sent, from the labeled file) or wrong. */
  claimed: { right: number; wrong: number };
}

const HAND_BAR = 0.9;
const MIN_HAND_SDKS = 20;

/** The same file: equal, or one path ends with the other on whole segments. */
function sameFile(a: string | undefined, b: string | undefined): boolean {
  const clean = (path: string): string => path.replace(/^\.?\/+/, "");
  if (!a || !b) return false;
  const [x, y] = [clean(a), clean(b)];
  return x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`);
}

async function handScores(ctx: RunContext): Promise<{ files: number; broken: string[]; scores: HandScore[] } | undefined> {
  const folder = labelFolder<HandLabelFile>(ctx, "wire/reader/handwritten", (name) => name === "selection.json");
  if (!folder) return undefined;
  const valid = folder.files.filter((file) => file.body?.sdk?.repo && Array.isArray(file.body.cases));
  const rows: SourceRow[] = valid.map(({ rel, body }) => ({
    id: body.sdk.id,
    repo: body.sdk.repo,
    sha: body.sdk.sha,
    ...(body.sdk.subdir ? { subdir: body.sdk.subdir } : {}),
    ...(body.sdk.org ? { org: body.sdk.org } : {}),
    language: languageId(body.sdk.language),
    stratum: rel.includes("/") ? rel.split("/")[0]! : "unknown",
    heldOut: true,
  }));
  const outcomes = await readRows(ctx, rows);
  const scores = outcomes.map((outcome, index): HandScore => {
    const cases = valid[index]!.body.cases;
    const facts = judgedFacts(outcome.model);
    let sends = 0;
    let matched = 0;
    const claimed = { right: 0, wrong: 0 };
    for (const item of cases) {
      const want = keyRoute(item.operationKey);
      const hits = want && outcome.result ? matches(facts, want) : [];
      if (item.expect.sends) {
        sends += 1;
        if (hits.length) matched += 1;
      }
      if (!hits.length) continue;
      const file = item.expect.sends ? item.expect.file : undefined;
      const atFile = hits.some((hit) => sameFile(hit.site?.file, file) || (hit.via ?? []).some((step) => sameFile(step.at?.file, file)));
      if (item.expect.sends && atFile) claimed.right += 1;
      else claimed.wrong += 1;
    }
    return { row: outcome.row, outcome, sends, matched, claimed };
  });
  return { files: valid.length, broken: [...folder.broken, ...folder.files.filter((file) => !valid.includes(file)).map((file) => file.rel)], scores };
}

export const pa14 = defineCriterion({
  id: "published-audit/PA-14",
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
    const probe = await probeRead(ctx);
    if (!probe.present) return ctx.fail(READ_ABSENT, [probe.evidence]);
    const hand = await handScores(ctx);
    if (!hand) return ctx.unknown("the hand-written route labels (wire/reader/handwritten) are not committed yet", [probe.evidence]);
    const read = hand.scores.filter((score) => score.outcome.result);
    const sends = read.reduce((sum, score) => sum + score.sends, 0);
    const matched = read.reduce((sum, score) => sum + score.matched, 0);
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `${hand.files} hand-written SDK label files (all held out), ${read.length} read; ${shareLine("routes labeled sent and read", matched, sends)}` }];
    const cells = (keyOf: (score: HandScore) => string): void => {
      const groups = new Map<string, { ok: number; n: number; sdks: number }>();
      for (const score of read) {
        const cell = groups.get(keyOf(score)) ?? { ok: 0, n: 0, sdks: 0 };
        cell.ok += score.matched;
        cell.n += score.sends;
        cell.sdks += 1;
        groups.set(keyOf(score), cell);
      }
      for (const [key, cell] of [...groups].sort(([a], [b]) => a.localeCompare(b))) evidence.push({ kind: "result", summary: `${shareLine(key, cell.ok, cell.n)} on ${cell.sdks} SDKs` });
    };
    cells((score) => `language ${score.row.language}`);
    cells((score) => `stratum ${score.row.stratum}`);
    if (hand.broken.length) evidence.push({ kind: "text", summary: `${hand.broken.length} label files could not be read` });
    const notRead = hand.scores.filter((score) => !score.outcome.result);
    if (notRead.length) return ctx.unknown(`${matched} of ${sends} labeled routes read so far; ${notRead.length} SDKs not read (${notRead[0]!.outcome.stopped})`, evidence);
    if (hand.files < MIN_HAND_SDKS) return ctx.unknown(`${hand.files} hand-written SDKs are labeled (at least ${MIN_HAND_SDKS} needed); recall on those is ${ratio(matched, sends)}`, evidence);
    if (!sends) return ctx.unknown("the labels hold no route labeled sends: true", evidence);
    if (matched / sends < HAND_BAR) return ctx.fail(`${matched} of ${sends} labeled routes read (${ratio(matched, sends)}, at least ${HAND_BAR * 100}%)`, evidence);
    return ctx.pass(`${matched} of ${sends} labeled routes read (${ratio(matched, sends)})`, evidence);
  },
  redFixtures: [
    {
      id: "wrapper-routes-unread",
      describe: "read sees 1 of the 2 routes each of 20 hand-written SDKs sends (the second goes through a helper)",
      build: (fx) => {
        const files: Record<string, string> = {};
        for (let index = 0; index < MIN_HAND_SDKS; index += 1) {
          const folder = index % 2 ? "buyer" : "well-known";
          files[`labels/wire/reader/handwritten/${folder}/sdk${index}.json`] = JSON.stringify({
            schema: "bench.labels/v1",
            sdk: { id: `sdk${index}`, org: `org${index}`, repo: `org${index}/sdk${index}`, sha: String(index % 10).repeat(40), language: "ts", truth: { kind: "vendor-spec", file: "openapi.json" } },
            seed: "fixture",
            cases: [
              { id: `sdk${index}-1`, operationKey: "GET /v1/customers", expect: { sends: true, file: "src/client.ts", line: 10 } },
              { id: `sdk${index}-2`, operationKey: "POST /v1/customers", expect: { sends: true, file: "src/customers.ts", line: 20 } },
            ],
          });
        }
        files["labels/wire/reader/handwritten/well-known/selection.json"] = JSON.stringify({ selected: [] });
        return readFixture(fx, files, readDoc({ requests: [fact("GET", "/v1/customers")], unread: [{}], graphShare: 0.5 }), 0);
      },
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// PA-15: site precision on the hand-written labels, and 0 phantom operations on the named SDKs.
// ------------------------------------------------------------------------------------------------

type TruthOperation = string | { verb?: string; method?: string; path: string };
interface PhantomTruth {
  kind?: string;
  file?: string;
  /** The truth rows inline ("DELETE /api.xro/2.0/Accounts/{AccountID}" or { verb, path }), when the label carries them. */
  operations?: TruthOperation[];
  basePaths?: string[];
}
interface PhantomLabels {
  sdks: Array<{ id: string; repo: string; sha: string; language?: string; subdir?: string; truth: PhantomTruth; phantomsToday?: number; note?: string }>;
}

const MIN_PHANTOM_SDKS = 4;
const SITE_PRECISION_BAR = 0.98;

function truthRoutes(operations: readonly TruthOperation[]): Route[] {
  return operations.flatMap((op) => {
    const route = typeof op === "string" ? keyRoute(op) : routeOf(op.verb ?? op.method, op.path);
    return route ? [route] : [];
  });
}

/**
 * The truth operations: inline in the label when it carries them, else a pinned spec id, or a spec or
 * operations file next to the labels, in bench/data or in the clone.
 */
async function truthOf(ctx: RunContext, truth: PhantomTruth, clone: string | undefined): Promise<{ routes: Route[]; basePaths: string[] } | { missing: string }> {
  if (Array.isArray(truth.operations) && truth.operations.length) return { routes: truthRoutes(truth.operations), basePaths: truth.basePaths ?? [] };
  if (!truth.file) return { missing: "the label names no truth operations and no truth file" };
  const candidates: string[] = [];
  if (ctx.subject.kind !== "fixture") {
    try {
      candidates.push(await ensureSpec(truth.file, ctx.cacheDir, repoRoot()));
    } catch {
      // not a pinned spec id: look for a file.
    }
  }
  candidates.push(dataPathOf(ctx, join("labels", "wire", "reader", truth.file)), dataPathOf(ctx, truth.file));
  if (clone) candidates.push(join(clone, truth.file));
  for (const path of candidates.filter((candidate) => existsSync(candidate))) {
    const spec = readSpecModel(path);
    if (spec) return { routes: spec.operations.flatMap((op) => (routeOf(op.method, op.path) ? [routeOf(op.method, op.path)!] : [])), basePaths: spec.basePaths };
    try {
      const listed = JSON.parse(readFileSync(path, "utf8")) as { operations?: TruthOperation[]; basePaths?: string[] };
      if (Array.isArray(listed.operations)) return { routes: truthRoutes(listed.operations), basePaths: listed.basePaths ?? [] };
    } catch {
      // neither a spec nor an operations list: try the next.
    }
  }
  return { missing: `truth file ${truth.file} not found or not readable` };
}

export const pa15 = defineCriterion({
  id: "published-audit/PA-15",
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
    const probe = await probeRead(ctx);
    if (!probe.present) return ctx.fail(READ_ABSENT, [probe.evidence]);
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];
    const open: string[] = [];

    const phantoms = labelsOf<PhantomLabels>(ctx, "wire/reader/phantoms");
    if (!phantoms) open.push("the phantom labels (wire/reader/phantoms) are not committed yet");
    else {
      if (phantoms.sdks.length < MIN_PHANTOM_SDKS) open.push(`${phantoms.sdks.length} phantom SDKs are labeled (the ${MIN_PHANTOM_SDKS} named ones needed)`);
      const rows: SourceRow[] = phantoms.sdks.map((sdk) => ({ id: sdk.id, repo: sdk.repo, sha: sdk.sha, ...(sdk.subdir ? { subdir: sdk.subdir } : {}), language: languageId(sdk.language), heldOut: false }));
      const outcomes = await readRows(ctx, rows);
      for (const [index, outcome] of outcomes.entries()) {
        const sdk = phantoms.sdks[index]!;
        if (!outcome.result) {
          open.push(`${sdk.id} not read (${outcome.stopped})`);
          continue;
        }
        const clone = outcome.arg && existsSync(outcome.arg) ? outcome.arg : undefined;
        const truth = await truthOf(ctx, sdk.truth, clone);
        if ("missing" in truth) {
          open.push(`${sdk.id}: ${truth.missing}`);
          continue;
        }
        const routes = new Map<string, Route>();
        for (const item of judgedFacts(outcome.model)) {
          const route = factRoute(item);
          if (route && !truth.routes.some((want) => sameRoute(route, want, truth.basePaths, { staticPrefix: true }))) routes.set(`${route.verb} /${route.segments.join("/")}`, route);
        }
        evidence.push({ kind: "result", summary: `${sdk.id}: ${routes.size} phantom operations (today ${sdk.phantomsToday ?? "?"})${routes.size ? `, for example ${[...routes.keys()].slice(0, 3).join(", ")}` : ""}` });
        if (routes.size) problems.push(`${sdk.id} has ${routes.size} phantom operations`);
      }
    }

    const hand = await handScores(ctx);
    if (!hand) open.push("the hand-written route labels (wire/reader/handwritten) are not committed yet");
    else {
      const read = hand.scores.filter((score) => score.outcome.result);
      const right = read.reduce((sum, score) => sum + score.claimed.right, 0);
      const wrong = read.reduce((sum, score) => sum + score.claimed.wrong, 0);
      evidence.push({ kind: "result", summary: `${shareLine("site precision on hand-written labels", right, right + wrong)} over ${read.length} of ${hand.scores.length} SDKs read` });
      const byLanguage = new Map<string, { right: number; wrong: number; sdks: number }>();
      for (const score of read) {
        const cell = byLanguage.get(score.row.language ?? "unknown") ?? { right: 0, wrong: 0, sdks: 0 };
        cell.right += score.claimed.right;
        cell.wrong += score.claimed.wrong;
        cell.sdks += 1;
        byLanguage.set(score.row.language ?? "unknown", cell);
      }
      for (const [language, cell] of [...byLanguage].sort(([a], [b]) => a.localeCompare(b))) evidence.push({ kind: "result", summary: `${shareLine(`language ${language}`, cell.right, cell.right + cell.wrong)} on ${cell.sdks} SDKs` });
      if (right + wrong && right / (right + wrong) < SITE_PRECISION_BAR) problems.push(`site precision ${ratio(right, right + wrong)} on the hand-written labels (at least ${SITE_PRECISION_BAR * 100}%)`);
      else if (!(right + wrong)) open.push("no request matched a hand-written label, so site precision is not measured");
      if (read.length < hand.scores.length) open.push(`${hand.scores.length - read.length} hand-written SDKs not read`);
    }
    if (problems.length) return ctx.fail(problems.join("; "), evidence);
    if (open.length) return ctx.unknown(`no failure measured; ${open.join("; ")}`, evidence);
    return ctx.pass(`site precision at least ${SITE_PRECISION_BAR * 100}% and 0 phantom operations on all ${phantoms!.sdks.length} named SDKs`, evidence);
  },
  redFixtures: [
    {
      id: "name-guess-phantoms",
      describe: "read reports GET /v1/ghosts, an operation the SDK's truth spec does not have",
      build: (fx) =>
        readFixture(
          fx,
          {
            "labels/wire/reader/phantoms.json": JSON.stringify({ sdks: [{ id: "acme-python", repo: "acme/acme-python", sha: "c".repeat(40), language: "python", truth: { kind: "vendor-spec", file: "truth/acme.json" }, phantomsToday: 34, note: "fixture" }] }),
            "labels/wire/reader/truth/acme.json": JSON.stringify({ openapi: "3.0.0", info: { title: "acme", version: "1" }, paths: { "/v1/customers": { get: { responses: { "200": { description: "ok" } } } } } }),
          },
          readDoc({ languages: ["python"], requests: [fact("GET", "/v1/customers"), fact("GET", "/v1/ghosts", { id: "rq_2" })], unread: [], graphShare: 1 }),
          0,
        ),
    },
    {
      id: "inline-truth-phantom",
      describe: "read reports PUT /v2.1/accounts/{id}/ghosts on an SDK whose label lists its 2 real operations inline",
      build: (fx) =>
        readFixture(
          fx,
          {
            "labels/wire/reader/phantoms.json": JSON.stringify({
              sdks: [{ id: "acme-php", repo: "acme/acme-php", sha: "d".repeat(40), language: "php", truth: { kind: "generated-call-sites", file: "src/Api/*.php", count: 2, operations: ["GET /v2.1/accounts/{accountId}", "POST /v2.1/accounts"] }, phantomsToday: 274 }],
            }),
          },
          readDoc({ languages: ["php"], requests: [fact("GET", "/restapi/v2.1/accounts/{account_id}"), fact("PUT", "/v2.1/accounts/{account_id}/ghosts", { id: "rq_2" })], unread: [], graphShare: 1 }),
          0,
        ),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// PA-16: languages at the recall bar on at least 3 pinned SDKs each.
// ------------------------------------------------------------------------------------------------

const REQUIRED_LANGUAGES = ["ts", "python", "go", "java", "php", "ruby", "csharp"] as const;
const SDKS_PER_LANGUAGE = 3;

export const pa16 = defineCriterion({
  id: "published-audit/PA-16",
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
    const probe = await probeRead(ctx);
    if (!probe.present) return ctx.fail(READ_ABSENT, [probe.evidence]);
    const generated = await generatedScores(ctx);
    const hand = await handScores(ctx);
    if (!generated && !hand) return ctx.unknown("neither the generated SDK pins (generated-sdks.lock.json) nor the hand-written labels (wire/reader/handwritten) are committed yet", [probe.evidence]);
    const merged = (language: string | undefined): string => (language === "js" ? "ts" : language ?? "unknown");
    const tally = new Map<string, { generated: number; hand: number; pinned: number }>();
    const add = (language: string | undefined, kind: "generated" | "hand", atBar: boolean): void => {
      const cell = tally.get(merged(language)) ?? { generated: 0, hand: 0, pinned: 0 };
      cell.pinned += 1;
      if (atBar) cell[kind] += 1;
      tally.set(merged(language), cell);
    };
    for (const score of generated?.scores ?? []) add(score.row.language, "generated", score.atBar);
    for (const score of hand?.scores ?? []) add(score.row.language, "hand", score.sends > 0 && score.matched / score.sends >= HAND_BAR);
    const atBar = REQUIRED_LANGUAGES.filter((language) => {
      const cell = tally.get(language);
      return Boolean(cell && cell.generated + cell.hand >= SDKS_PER_LANGUAGE);
    });
    const evidence: EvidenceRef[] = [
      // The held-out SDKs (every hand-written label, and the held-out generated pins) first; the rest is a tuning number.
      {
        kind: "result",
        summary: `held-out SDKs at the bar: ${(generated?.scores ?? []).filter((score) => score.row.heldOut && score.atBar).length} of ${(generated?.scores ?? []).filter((score) => score.row.heldOut).length} generated, ${(hand?.scores ?? []).filter((score) => score.sends > 0 && score.matched / score.sends >= HAND_BAR).length} of ${(hand?.scores ?? []).length} hand-written`,
      },
      { kind: "result", summary: `languages at the bar (${SDKS_PER_LANGUAGE} SDKs each): ${atBar.length} of ${REQUIRED_LANGUAGES.length}${atBar.length ? ` (${atBar.join(", ")})` : ""}` },
      { kind: "result", summary: REQUIRED_LANGUAGES.map((language) => { const cell = tally.get(language); return `${language} ${cell ? `${cell.generated} generated + ${cell.hand} hand-written of ${cell.pinned}` : "none pinned"}`; }).join("; ") },
    ];
    if (atBar.length === REQUIRED_LANGUAGES.length) return ctx.pass(`all ${REQUIRED_LANGUAGES.length} languages are at the bar on at least ${SDKS_PER_LANGUAGE} pinned SDKs`, evidence);
    const open: string[] = [];
    if (!generated) open.push("the generated SDK pins are not committed yet");
    if (!hand) open.push("the hand-written labels are not committed yet");
    const notRead = [...(generated?.scores ?? []).map((score) => score.outcome), ...(hand?.scores ?? []).map((score) => score.outcome)].filter((outcome) => !outcome.result);
    if (notRead.length) open.push(`${notRead.length} pinned SDKs not read (${notRead[0]!.stopped})`);
    const missing = REQUIRED_LANGUAGES.filter((language) => !atBar.includes(language));
    if (open.length) return ctx.unknown(`${atBar.length} of ${REQUIRED_LANGUAGES.length} languages at the bar so far (not yet: ${missing.join(", ")}); ${open.join("; ")}`, evidence);
    return ctx.fail(`${atBar.length} of ${REQUIRED_LANGUAGES.length} languages at the bar on ${SDKS_PER_LANGUAGE} pinned SDKs each; not yet: ${missing.join(", ")}`, evidence);
  },
  redFixtures: [
    {
      id: "one-language-short",
      describe: "three pinned TypeScript SDKs read none of their answer key, and one hand-written Go SDK is short of the bar",
      build: (fx) =>
        readFixture(
          fx,
          {
            "corpus/generated-sdks.lock.json": JSON.stringify({
              schema: "bench.generated-sdks-lock/v1",
              pinnedAt: "fixture",
              seed: "fixture",
              sdks: [0, 1, 2].map((index) => ({ id: `gen${index}`, org: `org${index}`, repo: `org${index}/gen${index}`, sha: String(index + 3).repeat(40), language: "ts", generator: "speakeasy", heldOut: false, answerKey: { kind: "endpoint-table", file: "src/endpoints.ts" } })),
            }),
            ...Object.fromEntries([0, 1, 2].map((index) => [`labels/wire/reader/answer-keys/gen${index}.json`, JSON.stringify({ sdk: `gen${index}`, operations: [{ verb: "DELETE", path: "/v1/things/{id}" }] })])),
            "labels/wire/reader/handwritten/buyer/hand0.json": JSON.stringify({ sdk: { id: "hand0", repo: "org9/hand0", sha: "9".repeat(40), language: "go" }, seed: "fixture", cases: [{ id: "h1", operationKey: "PATCH /v1/things/{id}", expect: { sends: true, file: "things.go", line: 3 } }] }),
          },
          readDoc({ requests: [fact("GET", "/v1/customers")], unread: [], graphShare: 1 }),
          0,
        ),
    },
  ],
});
