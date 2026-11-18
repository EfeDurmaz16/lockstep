// check-engine rows judged on the local check (the stand-in): CE-01 false reds from bodies check
// built, CE-03 kernel findings, CE-04 six-surface proof, CE-05 response-side model bugs, CE-12
// coverage wording, CE-13 temp dirs and replay, CE-14 flags never ignored, CE-15 the baseline.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isFinding } from "../../../src/findings/index.js";
import { BASELINE_FILE, writeBaseline } from "../../../src/suppress/index.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { ensureSpec, SpecNotPinned } from "../../core/kits.js";
import { repoRoot } from "../../core/paths.js";
import { pool } from "../../core/runner.js";
import type { ToolResult } from "../../core/tools.js";
import type { EvidenceRef } from "../../core/types.js";
import { harborApiScript, HARBOR_TOKEN } from "./harbor-api.js";
import {
  absent,
  canned,
  cannedTree,
  CLI_DROPS_BODY_FIELD,
  criteriaFile,
  exitLine,
  firstLine,
  harborSpec,
  jsonOf,
  labelsOf,
  MCP_DROPS_CARRIER,
  plantedBuild,
  plantedFixture,
  plantedTool,
  runOnce,
  SYSTEM,
  tmpDirOf,
  type Plant,
} from "./support.js";

export const ANYOF_SPEC = "check-engine/data/anyof-required.yaml";

// ------------------------------------------------------------------------------------------------
// Readers over lockstep.check/v2 (and whatever replaces it: a top-level findings[] of kernel Findings).
// ------------------------------------------------------------------------------------------------

interface CheckOperation {
  operation?: string;
  status?: string;
  languages?: string[];
  surfaces?: string[];
  subjects?: Array<string | { subject?: string; surface?: string; status?: string; judged?: boolean }>;
}
interface OracleViolation {
  operation?: string;
  kind?: string;
  message?: string;
  phase?: string;
  agents?: string[];
}
export interface CheckDoc {
  schema?: string;
  ok?: boolean;
  findings?: unknown[];
  operations?: CheckOperation[];
  oracle?: { violations?: OracleViolation[] };
  claims?: Array<{ id?: string; ok?: boolean; detail?: string }>;
  coverage?: Record<string, unknown>;
}

export function checkDoc(result: ToolResult): CheckDoc | undefined {
  const doc = jsonOf(result);
  return doc && typeof doc === "object" && !Array.isArray(doc) ? (doc as CheckDoc) : undefined;
}

/** Something check reported as wrong, in any of the places lockstep.check/v2 puts it. */
export function legacyFindingCount(doc: CheckDoc): number {
  const failedOps = (doc.operations ?? []).filter((row) => row.status === "failed").length;
  const violations = doc.oracle?.violations?.length ?? 0;
  const claims = (doc.claims ?? []).filter((claim) => claim.ok === false).length;
  return failedOps + violations + claims;
}

/** Six surfaces an operation needs before it counts as proven (CE-04). */
export const SIX = ["ts", "python", "python-async", "go", "cli", "mcp"] as const;
export function surfaceOf(name: string): (typeof SIX)[number] | undefined {
  const lower = name.toLowerCase();
  if (/async/.test(lower) && /py/.test(lower)) return "python-async";
  if (/^(ts|typescript|javascript|node)/.test(lower)) return "ts";
  if (/^py/.test(lower)) return "python";
  if (/^go/.test(lower)) return "go";
  if (/cli/.test(lower)) return "cli";
  if (/mcp/.test(lower)) return "mcp";
  return undefined;
}
/** The surfaces an operation row says made a judged call. */
export function judgedSurfaces(row: CheckOperation): Set<string> {
  const names: string[] = [...(row.languages ?? []), ...(row.surfaces ?? [])];
  for (const subject of row.subjects ?? []) {
    if (typeof subject === "string") names.push(subject);
    else if (subject.judged !== false && subject.status !== "not-run" && subject.status !== "skipped") names.push(subject.subject ?? subject.surface ?? "");
  }
  return new Set(names.map(surfaceOf).filter((surface): surface is (typeof SIX)[number] => Boolean(surface)));
}
const PROVEN = new Set(["proven", "verified", "passed", "pass"]);

/** Run check on a spec of the build under test (shared across criteria for the tool subject). */
function checkOn(ctx: RunContext, spec: string, args: string[] = ["--json"], options: { runner?: { runner: import("../../core/tools.js").ToolRunner; label: string }; fresh?: boolean; cwd?: string } = {}): Promise<ToolResult> {
  return runOnce(ctx, "check", [spec, ...args], { timeoutMs: 600_000, ...options });
}

// ------------------------------------------------------------------------------------------------
// CE-01: no red caused by a body or parameter check built itself.
// ------------------------------------------------------------------------------------------------

interface FalseRedLabel {
  spec: string;
  operation: string;
  /** "check-built" when check made the request that was judged; anything else is about the kit or the API. */
  cause: string;
  message?: string;
}
interface FalseRedLabels {
  schema?: string;
  rows: FalseRedLabel[];
}

/** The real specs the rule names (Whop pinned by commit in bench/data/corpus/gate-kits.json). */
const CE01_REAL = ["clerk-backend", "intercom", "whop", "adyen-checkout", "paypal-orders"];

export const ce01 = defineCriterion({
  id: "check-engine/CE-01",
  area: "check-engine",
  // v2: its own 12-minute deadline. With the Whop spec pinned (F2) the full check of its 389
  // operations runs about 6 minutes and the merge tier's 180 s deadline stopped CE-01 as unknown.
  version: 2,
  owner: 5,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  timeoutMs: 720_000,
  subjectKinds: SYSTEM,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const labels = labelsOf<FalseRedLabels>(ctx, "wire/check-engine/false-reds");
    const specs: Array<{ id: string; path?: string; reason?: string }> = [
      { id: "harbor", path: harborSpec(ctx) },
      { id: "trap:anyof-required", path: criteriaFile(ANYOF_SPEC) },
    ];
    for (const id of CE01_REAL) {
      if (ctx.subject.kind === "fixture") {
        specs.push({ id, path: id });
        continue;
      }
      try {
        specs.push({ id, path: await ensureSpec(id, ctx.cacheDir, repoRoot()) });
      } catch (error) {
        specs.push({ id, reason: error instanceof SpecNotPinned ? error.message : String(error) });
      }
    }
    const evidence: EvidenceRef[] = [];
    let built = 0;
    let unread = 0;
    await pool(specs, 3, async (spec) => {
      if (!spec.path) {
        unread += 1;
        evidence.push({ kind: "exit", summary: `${spec.id}: not run (${spec.reason})` });
        return;
      }
      const result = await checkOn(ctx, spec.path);
      const doc = checkDoc(result);
      if (!doc) {
        unread += 1;
        evidence.push(exitLine(`${spec.id}: check --json gave no JSON`, result));
        return;
      }
      // Check built the request when its own HTTP harness sent the same body (the sweep and the scenarios).
      const ownBodies = (doc.oracle?.violations ?? []).filter((violation) => (violation.agents ?? []).some((agent) => /harness/i.test(agent)));
      const labeled = (labels?.rows ?? []).filter((row) => row.spec === spec.id && row.cause === "check-built");
      const labeledHits = labeled.filter((row) => (doc.operations ?? []).some((op) => op.operation === row.operation && op.status === "failed"));
      const count = ownBodies.length + labeledHits.filter((row) => !ownBodies.some((violation) => violation.operation === row.operation)).length;
      built += count;
      evidence.push({
        kind: "finding",
        summary: `${spec.id}: exit ${result.exit}, ${count} finding(s) on a request check built${ownBodies[0] ? ` (${ownBodies[0].operation}: ${ownBodies[0].message})` : ""}`,
      });
    });
    if (built > 0) return ctx.fail(`check reports ${built} finding(s) caused by a body or parameter it built itself`, evidence);
    if (unread > 0) return ctx.unknown(`no check-built finding on the specs that ran; ${unread} of ${specs.length} specs could not be run`, evidence);
    if (!labels) return ctx.unknown("no check-built finding by the harness rule; the false-reds labels (wire/check-engine/false-reds) are not committed yet", evidence);
    return ctx.pass(`0 check-built findings on ${specs.length} specs`, evidence);
  },
  redFixtures: [
    {
      id: "anyof-body-built-by-check",
      describe: "check reds POST /v1/connections for a body its own sweep built without domain or domains",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "tool/check.json": canned(
            1,
            JSON.stringify({
              schema: "lockstep.check/v2",
              ok: false,
              operations: [{ operation: "POST /v1/connections", status: "failed", languages: ["typescript"], causes: ["oracle: required field domain or domains missing from the request body"] }],
              oracle: { violations: [{ operation: "POST /v1/connections", kind: "body-field", message: "required field domain or domains missing from the request body", phase: "scenarios", agents: ["HTTP harness", "generated client"] }] },
            }),
          ),
        }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// CE-03: every finding in check --json is a kernel Finding, with a fingerprint stable across runs.
// ------------------------------------------------------------------------------------------------

export const ce03 = defineCriterion({
  id: "check-engine/CE-03",
  area: "check-engine",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: SYSTEM,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    // Inputs that produce findings: the anyOf trap (a body the kit's own docs send without
    // domain) on the stand-in, and the independent Harbor API with a renamed field.
    const runs: Array<{ label: string; result: ToolResult }> = [];
    const trap = criteriaFile(ANYOF_SPEC);
    runs.push({ label: "anyof trap, run 1", result: await checkOn(ctx, trap, ["--json"], { fresh: true }) });
    runs.push({ label: "anyof trap, run 2", result: await checkOn(ctx, trap, ["--json"], { fresh: true }) });
    const server = await ctx.server();
    for (const form of ["--base-url", "--against"]) {
      server.reset();
      server.load(harborApiScript({ toggles: ["rename"] }));
      const extra = form === "--against" ? ["--token", HARBOR_TOKEN] : [];
      runs.push({ label: `Harbor ${form} a renamed field`, result: await checkOn(ctx, harborSpec(ctx), [form, server.url, ...extra, "--json"], { fresh: true }) });
    }
    let kernel = 0;
    let notKernel = 0;
    const fingerprints: string[][] = [];
    for (const { label, result } of runs) {
      const doc = checkDoc(result);
      if (!doc) {
        evidence.push(exitLine(`${label}: no JSON on stdout`, result));
        if (result.exit === 1) notKernel += 1;
        continue;
      }
      const findings = Array.isArray(doc.findings) ? doc.findings : undefined;
      const legacy = legacyFindingCount(doc);
      if (!findings) {
        evidence.push({ kind: "finding", summary: `${label}: exit ${result.exit}, ${legacy} reported problem(s), no findings[] array` });
        if (legacy > 0) notKernel += legacy;
        continue;
      }
      const bad = findings.filter((finding) => !isFinding(finding) || !(finding as { operationKey?: string }).operationKey);
      kernel += findings.length - bad.length;
      notKernel += bad.length;
      if (label.startsWith("anyof trap")) fingerprints.push(findings.filter(isFinding).map((finding) => finding.fingerprint).sort());
      evidence.push({ kind: "finding", summary: `${label}: exit ${result.exit}, ${findings.length} findings, ${bad.length} not a kernel Finding with an operation key` });
    }
    if (notKernel > 0) return ctx.fail(`${notKernel} finding(s) in check --json are not kernel Findings (code, blame, operation key, evidence, fingerprint)`, evidence);
    if (kernel === 0) return ctx.unknown("no run produced a finding to judge", evidence);
    if (fingerprints.length === 2 && JSON.stringify(fingerprints[0]) !== JSON.stringify(fingerprints[1])) return ctx.fail("the same input gives different fingerprints in two runs", evidence);
    return ctx.pass(`${kernel} findings, all kernel Findings with stable fingerprints`, evidence);
  },
  redFixtures: [
    {
      id: "legacy-violation-shape",
      describe: "check --json reports a violation only as a lockstep.check/v2 oracle row, with no findings[]",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "tool/check.json": canned(1, JSON.stringify({ schema: "lockstep.check/v2", ok: false, operations: [], oracle: { violations: [{ operation: "POST /v1/connections", kind: "body-field", message: "required field domain missing", agents: ["generated client"] }] } })),
        }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// CE-04: proven means TypeScript, Python sync, Python async, Go, the CLI and the stdio MCP server
// each made a judged call. Red fixtures are builds whose CLI or MCP server drops one field on an
// operation check does not sample today.
// ------------------------------------------------------------------------------------------------

export const ce04 = defineCriterion({
  id: "check-engine/CE-04",
  area: "check-engine",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: SYSTEM,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const result = await checkOn(ctx, harborSpec(ctx));
    const doc = checkDoc(result);
    const evidence: EvidenceRef[] = [exitLine("check examples/harbor --json", result)];
    if (!doc?.operations) return result.exit === 1 ? ctx.fail("check fails on the Harbor kit", evidence) : ctx.unknown("check --json gave no per-operation rows", evidence);
    const proven = doc.operations.filter((row) => PROVEN.has(String(row.status)));
    const short = proven.map((row) => ({ row, missing: SIX.filter((surface) => !judgedSurfaces(row).has(surface)) })).filter(({ missing }) => missing.length > 0);
    evidence.push({ kind: "result", summary: `${proven.length} of ${doc.operations.length} operations proven; ${short.length} of them lack a judged call on ${[...new Set(short.flatMap(({ missing }) => missing))].join(", ") || "no surface"}` });
    if (result.exit !== 0) return ctx.fail(`check exits ${result.exit} on the Harbor kit: ${firstLine(result.stderr) || "a check failed"}`, evidence);
    if (short.length) return ctx.fail(`${short.length} operations count as proven without all six surfaces (first: ${short[0]!.row.operation} lacks ${short[0]!.missing.join(", ")})`, evidence);
    if (proven.length === 0) return ctx.unknown("no operation is proven, so the rule has nothing to judge", evidence);
    return ctx.pass(`all ${proven.length} proven operations have a judged call on all six surfaces`, evidence);
  },
  redFixtures: [
    { id: "cli-drops-body-field", describe: "a build whose generated CLI drops carrier from every request body (POST /v1/shipments)", build: (fx) => plantedTool(fx, [CLI_DROPS_BODY_FIELD]) },
    { id: "mcp-server-drops-response-field", describe: "a build whose stdio MCP server drops carrier from every result", build: (fx) => plantedTool(fx, [MCP_DROPS_CARRIER]) },
  ],
});

// ------------------------------------------------------------------------------------------------
// CE-05: a kit whose model drops a response field (N2) or retypes one (N2b) fails check. The bug is
// planted in a copy of the build: the IR check generates from loses Customer.email in responses, or
// reads Order.total as a string. The raw document is unchanged.
// ------------------------------------------------------------------------------------------------

const MODEL_HOOK = "    const report = await runLocalCheck(ir, {";
function modelPlant(code: string, describe: string): Plant {
  return { file: "commands/check.js", find: MODEL_HOOK, replace: `    { ${code} }\n${MODEL_HOOK}`, describe };
}
/** Code run inside the planted check command: find a schema by name whatever container the model uses. */
const FIND_SCHEMA = 'const benchList = (v) => (v instanceof Map ? [...v.values()] : Array.isArray(v) ? v : Object.values(v ?? {})); const benchHas = (p, k) => (p instanceof Map ? p.has(k) : Boolean(p) && k in p);';
const N2 = modelPlant(
  `${FIND_SCHEMA} const s = benchList(ir.schemas).find((x) => x && x.name === "Customer"); if (!s || !benchHas(s.properties, "email")) throw new Error("bench plant: no Customer.email in the model"); if (s.properties instanceof Map) s.properties.delete("email"); else delete s.properties.email; if (Array.isArray(s.required)) s.required = s.required.filter((n) => n !== "email");`,
  "the model drops Customer.email (a response field)",
);
const N2B = modelPlant(
  `${FIND_SCHEMA} const s = benchList(ir.schemas).find((x) => x && x.name === "Order"); if (!s || !benchHas(s.properties, "total")) throw new Error("bench plant: no Order.total in the model"); const t = { kind: "string", nullable: false }; if (s.properties instanceof Map) s.properties.set("total", t); else s.properties.total = t;`,
  "the model reads Order.total (integer) as a string",
);

export const ce05 = defineCriterion({
  id: "check-engine/CE-05",
  area: "check-engine",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: SYSTEM,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const control = await checkOn(ctx, harborSpec(ctx));
    const evidence: EvidenceRef[] = [exitLine("control: check on Harbor", control)];
    if (control.exit !== 0) return ctx.unknown(`check exits ${control.exit} on the unplanted Harbor kit, so a planted red would prove nothing`, evidence);
    const missed: string[] = [];
    for (const [name, plant] of [["N2", N2], ["N2b", N2B]] as const) {
      const planted = plantedBuild(ctx, [plant]);
      if (!planted.ok) return ctx.unknown(planted.reason, evidence);
      const result = await checkOn(ctx, harborSpec(ctx), ["--json"], { runner: planted });
      evidence.push(exitLine(`${name}: ${plant.describe}`, result));
      if (/bench plant:/.test(result.stderr)) return ctx.unknown(`the ${name} plant could not find its field in this build's model; bump this criterion`, evidence);
      if (result.exit === 0) missed.push(name);
      else if (result.exit !== 1) return ctx.unknown(`the ${name} planted check ended with exit ${result.exit}, not a verdict: ${firstLine(result.stderr)}`, evidence);
    }
    if (missed.length) return ctx.fail(`check passes a kit whose model is wrong on the response side: ${missed.join(", ")}`, evidence);
    return ctx.pass("check fails both response-side model bugs (dropped field, retyped field)", evidence);
  },
  redFixtures: [
    {
      id: "response-model-bugs-pass",
      describe: "check passes with a model that dropped Customer.email and retyped Order.total",
      build: (fx) => cannedTree(fx, "tree", plantedFixture({ check: canned(0, "{}") }, { check: canned(0, "{}") })),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// CE-12: never "verified" or 100% for an operation with fewer judged calls than CE-04 requires; the
// JSON carries a per operation and subject coverage table.
// ------------------------------------------------------------------------------------------------

export const ce12 = defineCriterion({
  id: "check-engine/CE-12",
  area: "check-engine",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: SYSTEM,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const text = await checkOn(ctx, harborSpec(ctx), []);
    const json = await checkOn(ctx, harborSpec(ctx));
    const doc = checkDoc(json);
    const evidence: EvidenceRef[] = [exitLine("check examples/harbor", text), exitLine("check examples/harbor --json", json)];
    if (!doc?.operations) return ctx.unknown("check --json gave no per-operation rows", evidence);
    const short = doc.operations.filter((row) => SIX.some((surface) => !judgedSurfaces(row).has(surface)));
    const claims = text.stdout.split("\n").filter((line) => /\bverified\b|\b100\s?%/i.test(line));
    const problems: string[] = [];
    if (short.length && claims.length) problems.push(`the text says "${claims[0]!.trim().slice(0, 90)}" while ${short.length} operations lack a judged call on some surface`);
    const table = doc.operations.every((row) => Array.isArray(row.subjects) && SIX.every((surface) => (row.subjects ?? []).some((subject) => surfaceOf(typeof subject === "string" ? subject : (subject.subject ?? subject.surface ?? "")) === surface)));
    if (!table) problems.push("the JSON has no per operation and subject table (operations[].subjects naming all six surfaces)");
    evidence.push({ kind: "text", summary: `${claims.length} line(s) say verified or 100%; ${short.length} of ${doc.operations.length} operations short of six surfaces` });
    if (problems.length) return ctx.fail(problems.join("; "), evidence);
    return ctx.pass("no verified or 100% claim beyond what six-surface calls prove, and a per operation and subject table", evidence);
  },
  redFixtures: [
    {
      id: "verified-100-on-one-language",
      describe: "check prints 12 of 12 verified (100%) while one operation was called by TypeScript only",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "tool/check.json": canned(0, `${JSON.stringify({ schema: "lockstep.check/v2", ok: true, operations: [{ operation: "GET /v1/orders", status: "swept", languages: ["typescript"] }] })}\nCoverage\n  12 of 12 declared operations verified (100%)\n`),
        }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// CE-13: no lockstep-check-* dir left behind; judging again from the recorded exchanges gives the
// same findings.
// ------------------------------------------------------------------------------------------------

export const ce13 = defineCriterion({
  id: "check-engine/CE-13",
  area: "check-engine",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: SYSTEM,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const cwd = join(ctx.scratch, "census");
    const result = await runOnce(ctx, "check", [harborSpec(ctx)], { cwd, timeoutMs: 300_000 });
    const left = ctx.subject.kind === "fixture" ? readCannedLeftovers(ctx) : existsSync(tmpDirOf(cwd)) ? readdirSync(tmpDirOf(cwd)).filter((name) => /^lockstep-check-/.test(name)) : [];
    const evidence: EvidenceRef[] = [exitLine("check examples/harbor (private TMPDIR)", result), { kind: "file", summary: `${left.length} lockstep-check-* entries left in TMPDIR${left[0] ? ` (${left[0]})` : ""}` }];
    if (left.length) return ctx.fail(`check leaves ${left.length} lockstep-check-* dir(s) behind`, evidence);
    // Replay: record the exchanges, then judge again from them.
    const rec = join(ctx.scratch, "recording");
    const recorded = await runOnce(ctx, "check", [harborSpec(ctx), "--record", rec, "--json"], { fresh: true, timeoutMs: 300_000 });
    evidence.push(exitLine("check --record", recorded));
    if (absent(recorded)) return ctx.fail("check cannot record its exchanges (--record is an unknown flag), so a run cannot be judged again", evidence);
    if (ctx.subject.kind !== "fixture" && (!existsSync(rec) || readdirSync(rec).length === 0)) return ctx.fail("check accepts --record but writes no recording, so a run cannot be judged again", evidence);
    const replayed = await runOnce(ctx, "check", [harborSpec(ctx), "--replay", rec, "--json"], { fresh: true, timeoutMs: 300_000 });
    evidence.push(exitLine("check --replay", replayed));
    if (absent(replayed)) return ctx.fail("check cannot judge from recorded exchanges (--replay is an unknown flag)", evidence);
    const a = checkDoc(recorded);
    const b = checkDoc(replayed);
    const prints = (doc: CheckDoc | undefined) => JSON.stringify(((doc?.findings ?? []) as Array<{ fingerprint?: string }>).map((finding) => finding.fingerprint).sort());
    if (!a || !b) return ctx.unknown("record or replay gave no JSON", evidence);
    if (prints(a) !== prints(b) || recorded.exit !== replayed.exit) return ctx.fail("judging again from the recorded exchanges gives different findings", evidence);
    return ctx.pass("no temp dir left behind, and a replay gives the same findings", evidence);
  },
  redFixtures: [
    {
      id: "temp-kit-left-behind",
      describe: "check leaves its temporary kit dir lockstep-check-aB12cd in TMPDIR",
      build: (fx) => cannedTree(fx, "tree", { "tool/check.json": canned(0, "Result: PASS\n"), "leftovers.json": JSON.stringify(["lockstep-check-aB12cd"]) }),
    },
  ],
});

function readCannedLeftovers(ctx: RunContext): string[] {
  const path = join(ctx.subject.root, "leftovers.json");
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as string[]) : [];
}

// ------------------------------------------------------------------------------------------------
// CE-14: --base-url and --scenarios either change what is run or exit 2.
// ------------------------------------------------------------------------------------------------

/** One scenario that differs from what check proposes: only the public health read. */
const ONE_SCENARIO = `name: Harbor
scenarios:
  - id: bench-health-only
    name: bench-health-only
    auth: false
    steps:
      - id: get-health
        operation: getHealth
        name: health
        auth: false
`;

function comparable(doc: CheckDoc | undefined): string {
  return JSON.stringify({ claims: (doc?.claims ?? []).map((claim) => [claim.id, claim.ok, claim.detail]), operations: (doc?.operations ?? []).map((row) => [row.operation, row.status, row.languages]) });
}

export const ce14 = defineCriterion({
  id: "check-engine/CE-14",
  area: "check-engine",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: SYSTEM,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const ignored: string[] = [];
    const server = await ctx.server();
    server.reset();
    server.load(harborApiScript());
    const withUrl = await checkOn(ctx, harborSpec(ctx), ["--base-url", server.url], { fresh: true });
    const contacted = server.exchanges().length;
    evidence.push(exitLine(`check --base-url <independent Harbor> (${contacted} requests reached it)`, withUrl));
    if (withUrl.exit !== 2 && contacted === 0) ignored.push(`--base-url (exit ${withUrl.exit}, 0 requests to the URL)`);
    const scenarios = join(ctx.scratch, "one-scenario.yaml");
    writeFileSync(scenarios, ONE_SCENARIO);
    const plain = await checkOn(ctx, harborSpec(ctx));
    const withScenarios = await checkOn(ctx, harborSpec(ctx), ["--scenarios", scenarios, "--json"], { fresh: true });
    evidence.push(exitLine("check --scenarios <one health scenario> --json", withScenarios));
    if (withScenarios.exit !== 2 && comparable(checkDoc(plain)) === comparable(checkDoc(withScenarios))) ignored.push(`--scenarios (exit ${withScenarios.exit}, the same claims and operations as without it)`);
    if (ignored.length) return ctx.fail(`check ignores ${ignored.join(" and ")}`, evidence);
    return ctx.pass("--base-url and --scenarios each change the run or are refused with exit 2", evidence);
  },
  redFixtures: [
    {
      id: "flags-silently-ignored",
      describe: "check accepts --base-url and --scenarios, prints PASS, and runs the same local check",
      build: (fx) => cannedTree(fx, "tree", { "tool/check.json": canned(0, JSON.stringify({ schema: "lockstep.check/v2", ok: true, claims: [{ id: "1", ok: true, detail: "9 scenarios" }], operations: [] })) }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// CE-15: a finding in lockstep-baseline.json does not fail the run; after its expires date it does.
// ------------------------------------------------------------------------------------------------

function isoDay(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

export const ce15 = defineCriterion({
  id: "check-engine/CE-15",
  area: "check-engine",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: SYSTEM,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const cwd = join(ctx.scratch, "project");
    // A run that fails with a finding: the anyof trap on the stand-in, else the independent Harbor
    // API with a renamed response field behind --base-url.
    const server = await ctx.server();
    server.reset();
    server.load(harborApiScript({ toggles: ["rename"] }));
    let args = [criteriaFile(ANYOF_SPEC), "--json"];
    let first = await runOnce(ctx, "check", args, { cwd, timeoutMs: 300_000 });
    evidence.push(exitLine("check on the anyof trap", first));
    if (first.exit !== 1) {
      args = [harborSpec(ctx), "--base-url", server.url, "--json"];
      first = await runOnce(ctx, "check", args, { cwd, timeoutMs: 300_000, env: { LOCKSTEP_TOKEN: HARBOR_TOKEN } });
      evidence.push(exitLine("check on Harbor --base-url <API with a renamed field>", first));
    }
    const doc = checkDoc(first);
    const prints = ((doc?.findings ?? []) as unknown[]).filter(isFinding).map((finding) => finding.fingerprint);
    if (first.exit !== 1) return ctx.unknown(`no input gave a failing finding to suppress (exit ${first.exit})`, evidence);
    if (!prints.length) return ctx.fail("check --json carries no finding fingerprints, so lockstep-baseline.json cannot suppress anything (capability absent)", evidence);
    const write = (expires: string): void =>
      writeBaseline(join(cwd, BASELINE_FILE), { schema: "lockstep.baseline/v1", entries: prints.map((fingerprint) => ({ fingerprint, first_seen: isoDay(-1), last_seen: isoDay(0), expires, reason: "bench CE-15: accepted on purpose" })) });
    const env = { LOCKSTEP_TOKEN: HARBOR_TOKEN };
    write(isoDay(30));
    const suppressed = await runOnce(ctx, "check", args, { cwd, timeoutMs: 300_000, env });
    evidence.push(exitLine("with every fingerprint in the baseline", suppressed));
    write(isoDay(-1));
    const expired = await runOnce(ctx, "check", args, { cwd, timeoutMs: 300_000, env });
    evidence.push(exitLine("after the entries expired", expired));
    const problems: string[] = [];
    if (suppressed.exit !== 0) problems.push(`a baselined finding still fails the run (exit ${suppressed.exit})`);
    if (expired.exit !== 1) problems.push(`an expired entry still hides its finding (exit ${expired.exit})`);
    if (problems.length) return ctx.fail(problems.join("; "), evidence);
    return ctx.pass("a baselined finding passes until its expires date, then fails", evidence);
  },
  redFixtures: [
    {
      id: "no-fingerprints",
      describe: "check fails the trap but its JSON has no fingerprint a baseline could name",
      build: (fx) => cannedTree(fx, "tree", { "tool/check.json": canned(1, JSON.stringify({ schema: "lockstep.check/v2", ok: false, oracle: { violations: [{ operation: "POST /v1/connections" }] } })) }),
    },
  ],
});
