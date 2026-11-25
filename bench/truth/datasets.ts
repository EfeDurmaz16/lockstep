// The labeled data sets under bench/data/labels and how each is scored. On disk every file has the
// common envelope (LabelEnvelope) and the body the bench criteria read (their contract); each
// entry here turns that body into the normalized LabelFile per scored tool, and says where the
// tool's outputs come from: the recorded regrade outputs, or a live run where the input is on disk.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { EvidenceClass } from "../../src/findings/index.js";
import { fromAuditJson, fromCheckJson } from "../../src/findings/legacy/index.js";
import { cliToolRunner } from "../core/tools.js";
import type { BenchEnv, Verdict } from "../core/types.js";
import { adaptFindings, ADAPT_MAPPING, ADAPT_MISSING, mappingKey, type AdaptReport } from "./tools/adapt.js";
import { adaptLive, auditLive, bumpLive, checkSpecsLive, fleetLive, knownDriftLive, mutantsLive, releaseStateLive, type KitMutant, type PinnedOrg } from "./tools/live.js";
import { fleetUnits } from "./tools/fleet.js";
import { diffFindings, oasdiffFindings, type OasdiffRow } from "./tools/impact.js";
import type { ExpectedFinding, JudgedFinding, LabelCase, LabelClass, LabelEnvelope, LabelFile, ScoredFinding, TruthOutput, TruthTool } from "./types.js";

export interface ScoredSet {
  file: LabelFile;
  /** false: the set re-scores truth another set exports already, so it stays out of precision.json. */
  inPrecision?: false;
  recorded(): Map<string, TruthOutput>;
  live?(env: BenchEnv, run?: TruthRunContext): Promise<Map<string, TruthOutput>>;
  /**
   * Tiers whose bench run scores this set live (default: every tier that runs truth). A set whose
   * live run is too slow for the merge budget (a full check of the 389-operation Whop spec takes
   * about 6 minutes) is live at nightly and scored from its recorded outputs at merge.
   */
  liveTiers?: ReadonlyArray<"merge" | "nightly">;
}
/** What the bench run that asked for truth measured already (the drift-matrix criteria re-plant the regrade's plants). */
export interface TruthRunContext {
  verdicts?: ReadonlyArray<Verdict>;
  /** The tier of the bench run (undefined for bench truth --live). */
  tier?: "merge" | "nightly";
}
export interface Dataset {
  id: string;
  /** Path under bench/data/labels. */
  path: string;
  /** What the set is for when it scores no tool (count labels read by criteria). */
  purpose?: string;
  sets(labelsDir: string): ScoredSet[];
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

export function envelopeOf<Body = Record<string, unknown>>(dir: string, path: string): LabelEnvelope & Body {
  const raw = readJson<LabelEnvelope & Body>(join(dir, path));
  if (raw.schema !== "bench.labels/v1") throw new Error(`${path}: schema must be bench.labels/v1`);
  return raw;
}

function labelFile(envelope: LabelEnvelope, tool: TruthTool, cases: LabelCase[], suffix = ""): LabelFile {
  return { schema: "bench.labels/v1", id: `${envelope.id}${suffix}`, level: envelope.level, tool, source: envelope.source, cases };
}

function labelCase(envelope: LabelEnvelope, id: string, input: LabelCase["input"], expect: ExpectedFinding[], judged: JudgedFinding[], extra: Partial<LabelCase> = {}): LabelCase {
  return { id, input, expect, judged, provenance: envelope.provenance, labeledBy: envelope.labeledBy, labeledAt: envelope.labeledAt, ...extra };
}

function recordedFrom(dir: string, rows: ReadonlyArray<{ id: string; file: string }>, read: (json: unknown) => ScoredFinding[]): () => Map<string, TruthOutput> {
  return () => {
    const out = new Map<string, TruthOutput>();
    for (const row of rows) {
      const path = join(dir, row.file);
      if (existsSync(path)) out.set(row.id, { findings: read(readJson(path)) });
    }
    return out;
  };
}

/** Live outputs, and for a case the live run cannot reach (no input on disk), the recorded output with a note. */
function withRecorded(live: Map<string, TruthOutput>, recorded: Map<string, TruthOutput>, why: string): Map<string, TruthOutput> {
  const out = new Map(live);
  for (const [id, output] of recorded) if (!out.has(id)) out.set(id, { ...output, note: `recorded at 9338690: ${why}` });
  return out;
}

function verdicts(rows: ReadonlyArray<{ id: string; caught?: boolean }>): () => Map<string, TruthOutput> {
  return () => new Map(rows.filter((row) => row.caught !== undefined).map((row) => [row.id, { caught: { [`${row.id}/reported`]: row.caught === true } }]));
}

const reported = (id: string, note?: string, defect = true): ExpectedFinding => ({ id: `${id}/reported`, match: { kind: id }, class: defect ? "defect" : "true-not-defect", ...(note ? { note } : {}) });

// ------------------------------------------------------------------------------------------------
// change impact
// ------------------------------------------------------------------------------------------------

interface SinglesBody {
  base: string;
  cases: Array<LabelCase & { change: string; bucket: string; spec: string }>;
}

const singles: Dataset = {
  id: "wire/change-impact/singles",
  path: "wire/change-impact/singles.json",
  sets(dir) {
    const raw = envelopeOf<SinglesBody>(dir, this.path);
    const root = join(dir, "wire", "change-impact");
    const rows = (suffix: string) => raw.cases.map((row) => ({ id: row.id, file: join("recorded", `${row.id}.${suffix}.json`) }));
    return [
      {
        file: labelFile(raw, "diff", raw.cases),
        recorded: recordedFrom(root, rows("diff"), diffFindings),
        async live(env) {
          const tool = cliToolRunner(env.lockstepCli);
          const out = new Map<string, TruthOutput>();
          for (const row of raw.cases) {
            const result = await tool.run("diff", [join(root, raw.base), join(root, row.spec), "--json"], { timeoutMs: 120_000 });
            try {
              out.set(row.id, { findings: diffFindings(result.json()) });
            } catch {
              out.set(row.id, { note: `diff exit ${result.exit}, no JSON` });
            }
          }
          return out;
        },
      },
      { file: labelFile(raw, "oasdiff", raw.cases), recorded: recordedFrom(root, rows("oasdiff"), (json) => oasdiffFindings(json as OasdiffRow[])) },
    ];
  },
};

interface RealPairsBody {
  pairs: Array<{ id: string; base: string; head: string; changes?: Array<{ key: string; class: LabelClass }> }>;
}

const realPairs: Dataset = {
  id: "wire/change-impact/real-pairs",
  path: "wire/change-impact/real-pairs.json",
  sets(dir) {
    const raw = envelopeOf<RealPairsBody>(dir, this.path);
    const root = join(dir, "wire", "change-impact");
    const cases = raw.pairs.map((pair) => {
      const rows = (pair.changes ?? []).map((row) => {
        const at = row.key.indexOf(":");
        return { ...row, match: { kind: row.key.slice(0, at), anchor: `at:${row.key.slice(at + 1)}` } };
      });
      return labelCase(
        raw,
        pair.id,
        { kind: "spec-pair", ref: `${pair.base}..${pair.head}` },
        rows.flatMap((row, index): ExpectedFinding[] => (row.class === "false" ? [] : [{ id: `${pair.id}/${index}`, match: row.match, class: row.class === "defect" ? "defect" : "true-not-defect" }])),
        rows.map((row) => ({ match: row.match, class: row.class, kind: row.match.kind, evidenceClass: "declared" })),
      );
    });
    return [
      {
        file: labelFile(raw, "diff", cases),
        // The combined Acme rows are the 40 single labels again: scored, not exported twice.
        inPrecision: false,
        recorded: recordedFrom(root, raw.pairs.map((pair) => ({ id: pair.id, file: join("recorded", `${pair.id}.diff.json`) })), diffFindings),
        async live(env) {
          const tool = cliToolRunner(env.lockstepCli);
          const out = new Map<string, TruthOutput>();
          for (const pair of raw.pairs) {
            const result = await tool.run("diff", [join(root, pair.base), join(root, pair.head), "--json"], { timeoutMs: 120_000 });
            try {
              out.set(pair.id, { findings: diffFindings(result.json()) });
            } catch {
              out.set(pair.id, { note: `diff exit ${result.exit}, no JSON` });
            }
          }
          return out;
        },
      },
    ];
  },
};

interface CompileBody {
  cases: Array<{ id: string; typescript: number | null; python: number | null; go: number | null; recordedBump: Record<string, string> }>;
}

const compileBreaks: Dataset = {
  id: "surface/change-impact/compile-breaks",
  path: "surface/change-impact/compile-breaks.json",
  sets(dir) {
    const raw = envelopeOf<CompileBody>(dir, this.path);
    const LANGS = ["typescript", "python", "go"] as const;
    const cases = raw.cases.map((row) =>
      labelCase(
        raw,
        row.id,
        { kind: "spec-pair", ref: `wire/change-impact/specs/acme-v1.yaml..wire/change-impact/specs/${row.id}.yaml` },
        LANGS.filter((lang) => (row[lang] ?? 0) > 0).map((lang) => ({ id: `${row.id}/${lang}`, match: { kind: `major:${lang}` }, class: "defect", note: `${row[lang]} compile errors in the v1 caller` })),
        [],
      ),
    );
    const singlesRoot = join(dir, "wire", "change-impact");
    const singlesBody = envelopeOf<SinglesBody>(dir, "wire/change-impact/singles.json");
    const pairs = raw.cases.flatMap((row) => {
      const single = singlesBody.cases.find((entry) => entry.id === row.id);
      return single ? [{ id: row.id, base: join(singlesRoot, singlesBody.base), head: join(singlesRoot, single.spec) }] : [];
    });
    return [
      {
        file: labelFile(raw, "bump", cases),
        recorded: () => new Map(raw.cases.map((row) => [row.id, { caught: Object.fromEntries(LANGS.map((lang) => [`${row.id}/${lang}`, row.recordedBump[lang] === "major"])) }])),
        live: (env) => bumpLive(env, pairs, LANGS),
      },
    ];
  },
};

const observe: Dataset = {
  id: "wire/change-impact/observe",
  path: "wire/change-impact/observe.json",
  purpose: "count labels for diff --observe (change-impact/CH-12); no finding list to score",
  sets: () => [],
};

// ------------------------------------------------------------------------------------------------
// check engine
// ------------------------------------------------------------------------------------------------

interface MutantsBody {
  mutants: Array<{ id: string; class: string; spec: string; operation: string; describe: string; recorded: { caught: boolean } }>;
  irMutants: Array<{ id: string; class: string; spec: string; operation: string; describe: string; recorded: { caught: boolean } }>;
}

const mutants: Dataset = {
  id: "wire/check-engine/mutants",
  path: "wire/check-engine/mutants.json",
  sets(dir) {
    const raw = envelopeOf<MutantsBody>(dir, this.path);
    const all = [...raw.mutants, ...raw.irMutants];
    const cases = all.map((row) => labelCase(raw, row.id, { kind: "kit-mutation", ref: `${row.spec}: ${row.describe}` }, [reported(row.id, `${row.class} on ${row.operation}`)], []));
    const recorded = verdicts(all.map((row) => ({ id: row.id, caught: row.recorded.caught })));
    return [
      {
        file: labelFile(raw, "check", cases),
        recorded,
        // The kit mutants re-run live (CE-02's kill rule); the three model mutants edit the IR, which
        // no live run can plant through generate, so they keep their recorded verdicts.
        live: async (env) => withRecorded(await mutantsLive(env, raw.mutants as unknown as KitMutant[]), new Map([...recorded()].filter(([id]) => raw.irMutants.some((row) => row.id === id))), "a model mutant, not a kit edit"),
      },
    ];
  },
};

interface FalseRedsBody {
  rows: Array<{ spec: string; operation: string; cause: string; class: LabelClass }>;
}

const falseReds: Dataset = {
  id: "wire/check-engine/false-reds",
  path: "wire/check-engine/false-reds.json",
  sets(dir) {
    const raw = envelopeOf<FalseRedsBody>(dir, this.path);
    const specs = [...new Set(raw.rows.map((row) => row.spec))];
    const root = join(dir, "wire", "check-engine");
    const extraSpecs = ["adyen-checkout", "paypal-orders"].filter((spec) => existsSync(join(root, "recorded", `${spec}.check.json`)) && !specs.includes(spec));
    const cases = [...specs, ...extraSpecs].map((spec) => {
      const rows = raw.rows.filter((row) => row.spec === spec);
      return labelCase(
        raw,
        spec,
        { kind: "spec", ref: spec },
        rows.filter((row) => row.class === "defect").map((row) => ({ id: `${spec}/${row.operation}`, match: { operationKey: row.operation }, class: "defect" })),
        rows.map((row) => ({ match: { operationKey: row.operation }, class: row.class, kind: row.cause === "check-built" ? "oracle-on-check-built-body" : row.cause, evidenceClass: "executed-wire" })),
      );
    });
    const read = (json: unknown): ScoredFinding[] => fromCheckJson(json).map((finding) => ({ ...finding, tool: "check" as const }));
    const recordedOf = recordedFrom(root, cases.map((row) => ({ id: row.id, file: join("recorded", `${row.id}.check.json`) })), read);
    return [
      {
        file: labelFile(raw, "check", cases),
        recorded: recordedOf,
        // At merge every spec but Whop runs live (about 35 s for the other four); the full check of the
        // 389-operation Whop spec takes about 6 minutes, so at merge it keeps its recorded output.
        live: async (env, run) => {
          const slow = run?.tier === "merge" ? new Set(["whop"]) : new Set<string>();
          const live = await checkSpecsLive(env, cases.map((row) => row.id).filter((id) => !slow.has(id)), read);
          return withRecorded(live, new Map([...recordedOf()].filter(([id]) => slow.has(id))), "the Whop spec's full check takes about 6 minutes: live at nightly only");
        },
      },
    ];
  },
};

// ------------------------------------------------------------------------------------------------
// published-SDK audit
// ------------------------------------------------------------------------------------------------

interface AdaptOpsBody {
  sdks: Array<{ id: string; package: string; spec: string; ops: Array<{ method: string; path: string; target: string | null; tag?: string }> }>;
}
/** Routes the SDK does not send because the API moved them: real drift, not a legacy alias. */
const MOVED_ROUTES = /^\w+ \/audiences(\/|$)/;

const adaptOps: Dataset = {
  id: "wire/published-audit/adapt-ops",
  path: "wire/published-audit/adapt-ops.json",
  sets(dir) {
    const raw = envelopeOf<AdaptOpsBody>(dir, this.path);
    const root = join(dir, "wire", "published-audit");
    const cases = raw.sdks.map((sdk) => {
      const expect: ExpectedFinding[] = [];
      const judged: JudgedFinding[] = [];
      for (const op of sdk.ops) {
        const key = `${op.method.toUpperCase()} ${op.path}`;
        if (op.target) {
          expect.push({ id: `${sdk.id}/${key}`, match: { kind: ADAPT_MAPPING, anchor: mappingKey(key, op.target) }, class: "true-not-defect" });
          judged.push({ match: { kind: ADAPT_MAPPING, anchor: mappingKey(key, op.target) }, class: "true-not-defect", kind: ADAPT_MAPPING, evidenceClass: "static-resolved" });
          judged.push({ match: { kind: ADAPT_MAPPING, operationKey: key }, class: "false", kind: ADAPT_MAPPING, evidenceClass: "static-resolved", note: `mapped to a method other than ${op.target}` });
          judged.push({ match: { kind: ADAPT_MISSING, operationKey: key }, class: "false", kind: ADAPT_MISSING, evidenceClass: "absence-proof", note: `the SDK sends it (${op.target})` });
        } else {
          const moved = sdk.id === "resend-ts" && MOVED_ROUTES.test(key);
          expect.push({ id: `${sdk.id}/${key}/missing`, match: { kind: ADAPT_MISSING, operationKey: key }, class: moved ? "defect" : "true-not-defect" });
          judged.push({ match: { kind: ADAPT_MAPPING, operationKey: key }, class: "false", kind: ADAPT_MAPPING, evidenceClass: "static-resolved", note: "no SDK method sends this route" });
          judged.push({ match: { kind: ADAPT_MISSING, operationKey: key }, class: moved ? "defect" : "true-not-defect", kind: ADAPT_MISSING, evidenceClass: "absence-proof", note: moved ? "the SDK sends /segments for this /audiences operation" : "no method sends it (a legacy alias or a real gap)" });
        }
      }
      return labelCase(raw, sdk.id, { kind: "sdk", ref: `${sdk.package} against spec ${sdk.spec}` }, expect, judged);
    });
    // Judged entries are tried in order: the labeled target first, then any other mapping of the
    // same operation (false).
    const read = (json: unknown): ScoredFinding[] => adaptFindings(json as AdaptReport, "published");
    return [
      {
        file: labelFile(raw, "adapt", cases),
        recorded: recordedFrom(root, raw.sdks.map((sdk) => ({ id: sdk.id, file: join("recorded", `${sdk.id}.adapt.json`) })), read),
        live: (env) => adaptLive(env, raw.sdks, read),
      },
    ];
  },
};

interface AuditBody {
  runs: Array<{ id: string; package: string; recorded: string; findings: Array<{ fingerprint: string; class: LabelClass; rootCause: string; severity: ScoredFinding["severity"]; kind: string; evidenceClass: EvidenceClass }> }>;
  reviewedRuns: AuditBody["runs"];
}

function auditCases(envelope: LabelEnvelope, runs: AuditBody["runs"]): LabelCase[] {
  return runs.map((run) => {
    const defects = new Map<string, string>();
    for (const row of run.findings) if (row.class === "defect" && !defects.has(row.rootCause)) defects.set(row.rootCause, row.fingerprint);
    return labelCase(
      envelope,
      run.id,
      { kind: "sdk", ref: `${run.package} audited against the Resend spec` },
      [...defects].map(([cause, fingerprint]) => ({ id: `${run.id}/${cause}`, match: { fingerprint }, class: "defect", note: cause })),
      run.findings.map((row) => ({ match: { fingerprint: row.fingerprint }, class: row.class, kind: row.kind, evidenceClass: row.evidenceClass, note: row.rootCause })),
    );
  });
}

const auditFindings: Dataset = {
  id: "wire/published-audit/findings",
  path: "wire/published-audit/findings.json",
  sets(dir) {
    const raw = envelopeOf<AuditBody>(dir, this.path);
    const root = join(dir, "wire", "published-audit");
    const runs = [...raw.runs, ...raw.reviewedRuns];
    const read = (json: unknown): ScoredFinding[] => fromAuditJson(json).map((finding) => ({ ...finding, tool: "audit" as const }));
    const recorded = recordedFrom(root, runs.map((run) => ({ id: run.id, file: run.recorded })), read);
    return [
      {
        file: labelFile(raw, "audit", auditCases(raw, runs)),
        recorded,
        // The published Resend runs re-run live through PA-01's flow; the reviewed hand-written SDK
        // has no package to install, so it keeps its recorded report.
        live: async (env) => withRecorded(await auditLive(env, raw.runs.map((run) => ({ id: run.id, package: run.package, spec: "resend" })), read), recorded(), "a reviewed hand-written SDK with no published package"),
      },
    ];
  },
};

// ------------------------------------------------------------------------------------------------
// fleet report
// ------------------------------------------------------------------------------------------------

interface FleetBody {
  orgs: Array<{ org: string; stratum: "well-known" | "buyer"; heldOut: boolean; recorded: string; findings: Array<{ id: string; class: LabelClass; kind: string; fingerprint?: string; evidenceClass?: EvidenceClass }> }>;
}

/** The fleets.lock.json rows of these orgs (each once). */
function pinnedOrgs(env: BenchEnv, orgs: readonly string[]): PinnedOrg[] {
  const lock = JSON.parse(readFileSync(join(env.repoRoot, "bench", "data", "corpus", "fleets.lock.json"), "utf8")) as { orgs: PinnedOrg[] };
  const wanted = new Set(orgs);
  return lock.orgs.filter((row) => wanted.has(row.org));
}

const fleetFindings: Dataset = {
  id: "wire/fleet/findings",
  path: "wire/fleet/findings.json",
  sets(dir) {
    const raw = envelopeOf<FleetBody>(dir, this.path);
    const root = join(dir, "wire", "fleet");
    const cases = raw.orgs.map((org) => {
      const rows = org.findings.filter((row) => row.fingerprint);
      return labelCase(
        raw,
        org.org,
        { kind: "org", ref: `bench/data/corpus/fleets.lock.json ${org.org}` },
        rows.filter((row) => row.class === "defect").map((row) => ({ id: `${org.org}/${row.id}`, match: { fingerprint: row.fingerprint! }, class: "defect" })),
        rows.map((row) => ({ match: { fingerprint: row.fingerprint! }, class: row.class, kind: row.kind, evidenceClass: row.evidenceClass ?? "static-lexical", note: row.id })),
        { stratum: org.stratum, heldOut: org.heldOut },
      );
    });
    return [
      {
        file: labelFile(raw, "fleet", cases),
        recorded: recordedFrom(root, raw.orgs.map((org) => ({ id: org.org, file: org.recorded })), fleetUnits),
        // The 106 pinned sources are fetched once into the bench cache (about 15 s) and fleet reads
        // them as local paths: about 25 s for the 20 orgs, so live at merge too.
        live: async (env) => fleetLive(env, pinnedOrgs(env, raw.orgs.map((org) => org.org)), fleetUnits),
      },
    ];
  },
};

interface KnownDriftBody {
  items: Array<{ id: string; org: string; operation?: string; foundByLockstep?: string }>;
}

const knownDrift: Dataset = {
  id: "wire/fleet/known-drift",
  path: "wire/fleet/known-drift.json",
  sets(dir) {
    const raw = envelopeOf<KnownDriftBody>(dir, this.path);
    const cases = raw.items.map((item) => labelCase(raw, item.id, { kind: "org", ref: item.org }, [reported(item.id, item.operation)], []));
    // The corpus reports say per item whether a Lockstep command reported it ("yes ...", "no ...").
    const caught = raw.items.map((item) => ({ id: item.id, caught: item.foundByLockstep === undefined ? undefined : /^(yes|partial)/i.test(item.foundByLockstep.replace(/[*`]/g, "").trim()) }));
    return [
      {
        file: labelFile(raw, "fleet", cases),
        recorded: verdicts(caught),
        // FR-12's kill rule on a live fleet run of every pinned org with an item; an item whose org
        // the lock does not pin, or with no operation, keeps the corpus report's verdict.
        live: async (env) => withRecorded(await knownDriftLive(env, pinnedOrgs(env, raw.items.map((item) => item.org)), raw.items), verdicts(caught)(), "no pinned org or no operation to look for"),
      },
    ];
  },
};

interface ReleaseBody {
  sdks: Array<{ org: string; label: string; state: string }>;
}

const releaseState: Dataset = {
  id: "wire/fleet/release-state",
  path: "wire/fleet/release-state.json",
  sets(dir) {
    const raw = envelopeOf<ReleaseBody>(dir, this.path);
    const id = (sdk: ReleaseBody["sdks"][number]): string => `${sdk.org}/${sdk.label}`;
    const cases = raw.sdks.map((sdk) => labelCase(raw, id(sdk), { kind: "org", ref: sdk.org }, [reported(id(sdk), sdk.state, sdk.state === "unreleased-code-changes")], []));
    // At 9338690 fleet reported unreleased-changes on all 11, so it was right only where code changed.
    return [
      {
        file: labelFile(raw, "fleet", cases),
        recorded: verdicts(raw.sdks.map((sdk) => ({ id: id(sdk), caught: sdk.state === "unreleased-code-changes" }))),
        live: async (env) => releaseStateLive(env, pinnedOrgs(env, raw.sdks.map((sdk) => sdk.org)), raw.sdks.map((sdk) => ({ ...sdk, id: id(sdk) }))),
      },
    ];
  },
};

const jotformMatrix: Dataset = {
  id: "wire/fleet/jotform-matrix",
  path: "wire/fleet/jotform-matrix.json",
  purpose: "count labels for the Jotform coverage matrix and its deprecations (fleet-report/FR-06, FR-07); no finding list to score",
  sets: () => [],
};

// ------------------------------------------------------------------------------------------------
// drift matrix
// ------------------------------------------------------------------------------------------------

interface PlantsBody {
  cases: Array<LabelCase & { cell: string; recorded: { caught: boolean } }>;
  findings: Array<{ fingerprint: string; class: LabelClass; kind: string; evidenceClass: EvidenceClass; recordedId: string }>;
}
const CELL_TOOL: Record<string, TruthTool> = {
  "spec-vs-api": "check",
  "spec-vs-kit": "verify",
  "spec-vs-hand-sdk": "audit",
  "sdk-vs-sdk": "fleet",
  "docs-vs-api": "docs-check",
  "docs-vs-sdk": "docs-check",
  "docs-vs-spec": "docs-check",
  "cli-vs-sdk": "check",
  "mcp-vs-sdk": "check",
  "published-vs-generated": "fleet",
};

/** The drift-matrix criterion whose evidence re-measures each plant of a cell (DM-01 toggles, DM-02 tampers). */
const PLANT_CRITERION: Record<string, Verdict["criterion"]> = {
  "spec-vs-api": "drift-matrix/DM-01",
  "spec-vs-kit": "drift-matrix/DM-02",
};

const plants: Dataset = {
  id: "wire/drift-matrix/plants",
  path: "wire/drift-matrix/plants.json",
  sets(dir) {
    const raw = envelopeOf<PlantsBody>(dir, this.path);
    const root = join(dir, "wire", "drift-matrix");
    const cells = [...new Set(raw.cases.map((row) => row.cell))];
    const sets: ScoredSet[] = cells.map((cell) => {
      const rows = raw.cases.filter((row) => row.cell === cell);
      const recorded = verdicts(rows.map((row) => ({ id: row.id, caught: row.recorded.caught })));
      const criterion = PLANT_CRITERION[cell];
      if (!criterion) return { file: labelFile(raw, CELL_TOOL[cell] ?? "audit", rows, `#${cell}`), recorded };
      return {
        file: labelFile(raw, CELL_TOOL[cell] ?? "audit", rows, `#${cell}`),
        recorded,
        // Live from the same bench run: the drift-matrix criterion re-plants every plant of this cell
        // on the build under test, and its evidence says per plant whether a command reported it.
        live: async (_env, run) => {
          const verdict = run?.verdicts?.find((entry) => entry.criterion === criterion);
          const out = new Map<string, TruthOutput>();
          for (const item of verdict?.evidence ?? []) {
            const data = item.data as { plant?: unknown; caught?: unknown } | undefined;
            if (typeof data?.plant === "string" && typeof data.caught === "boolean" && rows.some((row) => row.id === data.plant)) out.set(data.plant, { caught: { [`${data.plant}/reported`]: data.caught } });
          }
          return withRecorded(out, recorded(), verdict ? `${criterion} did not measure this plant in this run (${verdict.status})` : `${criterion} did not run in this bench run`);
        },
        liveTiers: ["merge", "nightly"],
      };
    });
    // The 12 findings of the reviewed hand-written-SDK audit: every one a true drift.
    const reviewed = labelCase(
      raw,
      "reviewed-hand-sdk",
      { kind: "recorded-output", ref: "recorded/audit-reviewed.audit.json" },
      raw.findings.map((row) => ({ id: `reviewed/${row.recordedId}`, match: { fingerprint: row.fingerprint }, class: "defect" })),
      raw.findings.map((row) => ({ match: { fingerprint: row.fingerprint }, class: row.class, kind: row.kind, evidenceClass: row.evidenceClass, note: row.recordedId })),
    );
    sets.push({ file: labelFile(raw, "audit", [reviewed], "#reviewed-audit"), recorded: recordedFrom(root, [{ id: "reviewed-hand-sdk", file: join("recorded", "audit-reviewed.audit.json") }], (json) => fromAuditJson(json).map((finding) => ({ ...finding, tool: "audit" as const }))) });
    return sets;
  },
};

export const DATASETS: Dataset[] = [singles, realPairs, observe, compileBreaks, mutants, falseReds, adaptOps, auditFindings, fleetFindings, knownDrift, releaseState, jotformMatrix, plants];

/** The newest labeledAt over the data sets: the date precision.json carries (no clock time). */
export function newestLabeledAt(dir: string, datasets: readonly Dataset[] = DATASETS): string {
  return datasets.map((dataset) => envelopeOf(dir, dataset.path).labeledAt).sort().at(-1) ?? "";
}
