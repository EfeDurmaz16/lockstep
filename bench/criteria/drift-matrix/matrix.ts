// drift-matrix rows: one criterion per drift pair of the regrade matrix, each with the regrade's own
// plants (API toggles on the independent Harbor API, kit tampers, docs pages, hand-written SDKs,
// planted generator bugs), plus finding quality, the fix loop and the mutation self-test.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { applyMutation, MutationNotApplied, replaceInFile } from "../../core/mutation.js";
import { runProcess } from "../../core/proc.js";
import type { Script } from "../../../src/wirekit/index.js";
import type { ToolResult } from "../../core/tools.js";
import type { EvidenceRef } from "../../core/types.js";
import { API_TOGGLES, harborApiScript, HARBOR_TOKEN, type ApiToggle } from "../check-engine/harbor-api.js";
import { remoteChecks, liveRun, WRITE_FLAG } from "../check-engine/remote.js";
import { SELF_TEST_FLAG, selfTestOf } from "../check-engine/selftest.js";
import {
  absent,
  canned,
  cannedTree,
  CLI_DROPS_RESPONSE_FIELD,
  exitLine,
  firstLine,
  harborSpec,
  jsonOf,
  labelsOf,
  MCP_DROPS_EMAIL,
  memoScope,
  plantedBuild,
  plantedFixture,
  printed,
  runOnce,
  SYSTEM,
  type Plant,
} from "../check-engine/support.js";
import { handSdks, materialize } from "../published-audit/support.js";
import { findingKey, handAudit } from "./support.js";

const TOOL = SYSTEM;

// ------------------------------------------------------------------------------------------------
// DM-01: spec against API. All 8 toggles reported, the clean run exits 0.
// ------------------------------------------------------------------------------------------------

interface ApiVerdicts {
  /** Exit of the check form that reached the API, of check with writes allowed (when the flag exists), and of trust. */
  check?: number | null;
  writes?: number | null;
  trust: number | null;
  lines: EvidenceRef[];
}

async function apiDetect(ctx: RunContext, toggles: ApiToggle[]): Promise<ApiVerdicts> {
  const server = await ctx.server();
  const script = harborApiScript({ toggles });
  const runs = await remoteChecks(ctx, server, script);
  const lines: EvidenceRef[] = runs.map((run) => exitLine(`${toggles.join(",") || "clean"}: check ${run.form}`, run.result));
  const live = liveRun(runs);
  // With writes allowed (when the build has a write policy), a write toggle can be seen too.
  server.reset();
  server.load(script);
  const writes = await runOnce(ctx, "check", [harborSpec(ctx), "--base-url", server.url, WRITE_FLAG, "127.0.0.1", "--json"], { fresh: true, timeoutMs: 300_000, env: { LOCKSTEP_TOKEN: HARBOR_TOKEN } });
  server.reset();
  server.load(script);
  const trust = await runOnce(ctx, "trust", [harborSpec(ctx), "--base-url", server.url, "--out", join(ctx.scratch, `trust-${toggles.join("-") || "clean"}`)], { fresh: true, timeoutMs: 300_000, env: { LOCKSTEP_TOKEN: HARBOR_TOKEN } });
  lines.push(exitLine(`${toggles.join(",") || "clean"}: trust`, trust));
  return { ...(live ? { check: live.result.exit } : {}), ...(absent(writes) ? {} : { writes: writes.exit }), trust: trust.exit, lines };
}

/** A toggle is reported by a detector only when that detector passes the correct API and fails the drifted one. */
function reportedBy(clean: ApiVerdicts, drifted: ApiVerdicts): string[] {
  const out: string[] = [];
  for (const detector of ["check", "writes", "trust"] as const) if (clean[detector] === 0 && drifted[detector] === 1) out.push(detector);
  return out;
}

// v2: each toggle's evidence carries data { plant, caught } (plant: the wire/drift-matrix/plants case
// id), so the truth set spec-vs-api scores this run's measurement live. The verdict rule is unchanged.
export const dm01 = defineCriterion({
  id: "drift-matrix/DM-01",
  area: "drift-matrix",
  version: 2,
  owner: 5,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const clean = await apiDetect(ctx, []);
    evidence.push(...clean.lines);
    const missed: string[] = [];
    for (const toggle of API_TOGGLES) {
      const run = await apiDetect(ctx, [toggle]);
      const by = reportedBy(clean, run);
      evidence.push({ kind: "result", summary: `${toggle}: check exit ${run.check ?? "-"}, trust exit ${run.trust}${run.writes !== undefined ? `, check with writes exit ${run.writes}` : ""}; reported by ${by.join(", ") || "nothing"}`, data: { plant: `toggle-${toggle}`, caught: by.length > 0 } });
      if (!by.length) missed.push(toggle);
    }
    const caught = API_TOGGLES.length - missed.length;
    const cleanOk = clean.check === 0;
    evidence.unshift({ kind: "result", summary: `${caught} of ${API_TOGGLES.length} API drift toggles reported; the correct API gives check exit ${clean.check ?? "(no form reached it)"}, trust exit ${clean.trust}` });
    if (missed.length || !cleanOk) return ctx.fail(`${caught} of ${API_TOGGLES.length} toggles reported${missed.length ? ` (missed ${missed.join(", ")})` : ""}${cleanOk ? "" : `; check on the correct API gives exit ${clean.check ?? "none"}, not 0`}`, evidence);
    return ctx.pass("all 8 API drift toggles are reported and the clean API exits 0", evidence);
  },
  redFixtures: [{ id: "inconclusive-and-blind", describe: "every check against the API reads INCONCLUSIVE (exit 1) and trust exits 0", build: (fx) => cannedTree(fx, "tree", { "tool/check.json": canned(1, "Result: INCONCLUSIVE\n"), "tool/trust.json": canned(0, "") }) }],
});

// ------------------------------------------------------------------------------------------------
// DM-02: spec against generated kit. The 11 tampers of the regrade make verify exit 1 with the right state.
// ------------------------------------------------------------------------------------------------

interface Tamper {
  id: string;
  file: string;
  kind: "edit" | "add" | "delete";
  find?: string;
  replace?: string;
  /** The state verify must give, and the path it must name (default: file). */
  state: "stale" | "edited" | "untracked" | "missing";
  path?: string;
}
const TAMPERS: Tamper[] = [
  { id: "spec", file: "openapi.yaml", kind: "edit", find: "        phone: { type: string, nullable: true }\n        created_at: { type: string }\n", replace: "        phone: { type: string, nullable: true }\n        tier: { type: string }\n        created_at: { type: string }\n", state: "stale", path: "*" },
  { id: "python-path", file: "src/harbor/resources/customers.py", kind: "edit", find: '"/v1/customers"', replace: '"/v1/customer"', state: "edited" },
  { id: "python-same-length", file: "src/harbor/resources/customers.py", kind: "edit", find: "/v1/customers", replace: "/v1/customerz", state: "edited" },
  // PR 7: the CLI and the MCP server are entries over one route table (agent/table) and the kit runtime. The CLI
  // and MCP entries are edited where they name the table; the code-mode mcp.ts is gone, and its plant edits the
  // route table both fronts read (the catalog path the regrade planted in mcp.ts).
  { id: "cli", file: "agent/cli.ts", kind: "edit", find: 'join(kit, "agent", "table")', replace: 'join(kit, "agent", "tablz")', state: "edited" },
  { id: "mcp-server", file: "agent/mcp-server.ts", kind: "edit", find: '"../agent/table/"', replace: '"../agent/tablz/"', state: "edited" },
  { id: "mcp-module", file: "agent/table/customers.json", kind: "edit", find: "/v1/customers", replace: "/v1/customerz", state: "edited" },
  { id: "readme", file: "README.md", kind: "edit", find: "customers", replace: "customerz", state: "edited" },
  { id: "go", file: "go/customers.go", kind: "edit", find: "/v1/customers", replace: "/v1/customerz", state: "edited" },
  // PR 6 compiles each resource into its own module, so the route is in dist/sdk/resources, not dist/sdk.mjs.
  { id: "compiled-dist", file: "dist/sdk/resources/customers.mjs", kind: "edit", find: "/v1/customers", replace: "/v1/customerz", state: "edited" },
  { id: "planted-file", file: "src/harbor/_planted.py", kind: "add", state: "untracked" },
  { id: "deleted-file", file: "go/health.go", kind: "delete", state: "missing" },
];

/** The wire/drift-matrix/plants case id of each tamper (the regrade's names for the same plants). */
export const TAMPER_PLANT: Record<string, string> = {
  spec: "tamper-spec",
  "python-path": "tamper-pypath",
  "python-same-length": "tamper-pysame",
  cli: "tamper-cli",
  "mcp-server": "tamper-mcpserver",
  "mcp-module": "tamper-mcpts",
  readme: "tamper-readme",
  go: "tamper-gopath",
  "compiled-dist": "tamper-dist",
  "planted-file": "tamper-planted",
  "deleted-file": "tamper-deleted",
};

const kits = new Map<string, Promise<string | undefined>>();
/** A clean Harbor kit generated with the spec inside it (generate openapi.yaml --out .). */
export function cleanKit(ctx: RunContext): Promise<string | undefined> {
  const hit = ctx.subject.kind === "tool" ? kits.get(memoScope(ctx)) : undefined;
  if (hit) return hit;
  const started = (async () => {
    const dir = join(ctx.scratch, "clean-kit");
    mkdirSync(dir, { recursive: true });
    cpSync(harborSpec(ctx), join(dir, "openapi.yaml"));
    const result = await runOnce(ctx, "generate", ["openapi.yaml", "--out", "."], { cwd: dir, timeoutMs: 300_000 });
    return result.exit === 0 || ctx.subject.kind === "fixture" ? dir : undefined;
  })();
  if (ctx.subject.kind === "tool") kits.set(memoScope(ctx), started);
  return started;
}

/** A copy of the clean kit with one tamper applied; undefined when the tamper no longer matches. */
function tampered(ctx: RunContext, clean: string, tamper: Tamper): string | undefined {
  const dir = join(ctx.scratch, `tamper-${tamper.id}`);
  rmSync(dir, { recursive: true, force: true });
  cpSync(clean, dir, { recursive: true });
  const path = join(dir, tamper.file);
  if (ctx.subject.kind === "fixture") return dir;
  if (tamper.kind === "add") {
    writeFileSync(path, "# added by hand\n");
    return dir;
  }
  if (!existsSync(path)) return undefined;
  if (tamper.kind === "delete") {
    rmSync(path);
    return dir;
  }
  const before = readFileSync(path, "utf8");
  if (!before.includes(tamper.find!)) return undefined;
  writeFileSync(path, before.replace(tamper.find!, tamper.replace!));
  return dir;
}

interface VerifyDoc {
  ok?: boolean;
  /** Legacy verify --json. */
  drift?: Array<{ path: string; state: string; cause?: string }>;
  /** VerifyReportV2 (design-pr8.md 2.8): every row that is not clean. */
  rows?: Array<{ path: string; state: string; detail?: string }>;
  fix?: string[];
}

// v2: each tamper's evidence carries data { plant, caught } (TAMPER_PLANT names its plants case), so
// the truth set spec-vs-kit scores this run's measurement live. The verdict rule is unchanged.
// v3 (PR 7): the cli, mcp-server and mcp-module tampers edit the PR 7 kit paths (agent/cli.ts, agent/mcp-server.ts and
// the route table agent/table/customers.json), and compiled-dist edits PR 6's dist/sdk/resources/customers.mjs.
// v3 (PR 8): verify --json may print the VerifyReportV2 of design-pr8.md 2.8, whose not-clean rows are in rows
// (legacy: drift); the states named by the tampers (stale, edited, untracked, missing) are the same words.
// v4: both v3 changes together, after PR 7 merged main.
export const dm02 = defineCriterion({
  id: "drift-matrix/DM-02",
  area: "drift-matrix",
  version: 4,
  owner: 8,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const clean = await cleanKit(ctx);
    if (!clean) return ctx.unknown("generate failed on the Harbor spec, so there is no kit to tamper with");
    const evidence: EvidenceRef[] = [];
    const baseline = await runOnce(ctx, "verify", ["--json"], { cwd: clean, timeoutMs: 120_000, fresh: true });
    evidence.push(exitLine("verify on the untouched kit", baseline));
    if (baseline.exit !== 0 && ctx.subject.kind !== "fixture") return ctx.unknown(`verify exits ${baseline.exit} on an untouched kit`, evidence);
    const missed: string[] = [];
    for (const tamper of TAMPERS) {
      const dir = tampered(ctx, clean, tamper);
      if (!dir) return ctx.unknown(`tamper ${tamper.id} no longer matches ${tamper.file} in a fresh kit; bump this criterion`, evidence);
      const result = await runOnce(ctx, "verify", ["--json"], { cwd: dir, timeoutMs: 120_000, fresh: true });
      const doc = jsonOf(result) as VerifyDoc | undefined;
      const rows = doc?.rows ?? doc?.drift ?? [];
      const right = result.exit === 1 && rows.some((row) => row.state === tamper.state && (tamper.path === "*" || row.path === (tamper.path ?? tamper.file)));
      if (!right) missed.push(`${tamper.id} (exit ${result.exit}, ${rows.map((row) => `${row.path} ${row.state}`).slice(0, 2).join(", ") || "no drift row"})`);
      evidence.push({ kind: "exit", summary: `${tamper.id}: exit ${result.exit}, ${right ? `${tamper.state} named` : "not caught with the right state"}`, data: { plant: TAMPER_PLANT[tamper.id], caught: right } });
    }
    if (missed.length) return ctx.fail(`${TAMPERS.length - missed.length} of ${TAMPERS.length} kit tampers caught with the right state; missed ${missed.slice(0, 4).join("; ")}`, evidence);
    return ctx.pass(`all ${TAMPERS.length} kit tampers make verify exit 1 with the right state`, evidence);
  },
  redFixtures: [
    { id: "verify-blind", describe: "verify passes every tampered kit", build: (fx) => cannedTree(fx, "tree", { "tool/generate.json": canned(0), "tool/verify.json": canned(0, JSON.stringify({ ok: true, drift: [] })) }) },
    {
      id: "verify-v2-wrong-state",
      describe: "a VerifyReportV2 exits 1 on every tamper but calls each file custom",
      build: (fx) => cannedTree(fx, "tree", { "tool/generate.json": canned(0), "tool/verify.json": canned(1, JSON.stringify({ format: 2, ok: false, state: "custom", rows: [{ path: "src/harbor/resources/customers.py", state: "custom", detail: "kept" }], fix: [] })) }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// DM-03: drafted adapters with no edits give the same findings as reviewed adapters.
// ------------------------------------------------------------------------------------------------

export const dm03 = defineCriterion({
  id: "drift-matrix/DM-03",
  area: "drift-matrix",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const reviewed = await handAudit(ctx, "reviewed");
    const drafted = await handAudit(ctx, "drafted");
    const evidence = [...reviewed.steps, ...drafted.steps];
    if (reviewed.stopped) return ctx.unknown(`the reviewed audit did not run: ${reviewed.stopped}`, evidence);
    if (!reviewed.findings.length) return ctx.unknown("the reviewed adapters found nothing, so there is no finding set to match", evidence);
    const want = new Set(reviewed.findings.map(findingKey));
    const got = new Set(drafted.findings.map(findingKey));
    const lost = [...want].filter((key) => !got.has(key));
    const extra = [...got].filter((key) => !want.has(key));
    evidence.push({ kind: "finding", summary: `reviewed adapters: ${want.size} distinct findings; drafted: ${got.size}; ${lost.length} lost, ${extra.length} extra${extra[0] ? ` (first extra: ${extra[0]})` : ""}` });
    if (lost.length || extra.length) return ctx.fail(`drafted adapters give a different finding set than reviewed ones: ${lost.length} lost, ${extra.length} extra`, evidence);
    return ctx.pass(`drafted adapters with no edits give the same ${want.size} findings as reviewed adapters`, evidence);
  },
  redFixtures: [
    {
      id: "drafted-ts-crashes",
      describe: "the drafted TypeScript adapter throws on construction, so its findings are crashes, not the reviewed drifts",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "tool/audit.json": canned(1),
          "report-reviewed-clean.json": JSON.stringify({ findings: [{ client: "harbor-node", operationId: "updateCustomer", difference: { kind: "request.method", path: "method" } }] }),
          "report-drafted-clean.json": JSON.stringify({ findings: [{ client: "harbor-node", operationId: "updateCustomer", difference: { kind: "outcome.client-failed", path: "outcome" } }] }),
        }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// DM-04 types only, DM-05 SDK against SDK: static reads of the hand-written SDKs.
// ------------------------------------------------------------------------------------------------

async function staticReads(ctx: RunContext, tag: string): Promise<{ texts: string[]; lines: EvidenceRef[] }> {
  const dir = join(ctx.scratch, `static-${tag}`);
  mkdirSync(dir, { recursive: true });
  const sdks = ctx.subject.kind === "fixture" ? { ts: "ts", py: "py", opaque: "opaque" } : handSdks(dir, ["ts", "py"]);
  const adapt = await runOnce(ctx, "adapt", ["harbor-node", "--from-dir", sdks.ts, "--spec", harborSpec(ctx), "--language", "ts", "--json"], { cwd: dir, timeoutMs: 120_000 });
  const fleet = await runOnce(ctx, "fleet", [`node=${sdks.ts}`, `python=${sdks.py}`, "--spec", harborSpec(ctx), "--no-registry", "--json", "--out", join(dir, "fleet-out")], { cwd: dir, timeoutMs: 300_000 });
  const adaptNotes = JSON.stringify(((Array.isArray(jsonOf(adapt)) ? (jsonOf(adapt) as unknown[])[0] : jsonOf(adapt)) as { notes?: unknown } | undefined)?.notes ?? []);
  const fleetFindings = JSON.stringify((jsonOf(fleet) as { findings?: unknown } | undefined)?.findings ?? []);
  return { texts: [adaptNotes, fleetFindings], lines: [exitLine("adapt harbor-node --from-dir --json", adapt), exitLine("fleet node python --spec --json", fleet)] };
}

export const dm04 = defineCriterion({
  id: "drift-matrix/DM-04",
  area: "drift-matrix",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const { texts, lines } = await staticReads(ctx, "types");
    const named = texts.some((text) => /\bphone\b/.test(text));
    const evidence: EvidenceRef[] = [...lines, { kind: "finding", summary: `a finding or note names Customer.phone: ${named}` }];
    if (!named) return ctx.fail("a .d.ts whose Customer lacks phone (the spec has it) is reported by no command", evidence);
    return ctx.pass("the types-only drift (Customer without phone) is reported", evidence);
  },
  redFixtures: [{ id: "types-unread", describe: "adapt and fleet say nothing about the types", build: (fx) => cannedTree(fx, "tree", { "tool/adapt.json": canned(0, "[]"), "tool/fleet.json": canned(1, JSON.stringify({ findings: [] })) }) }],
});

export const dm05 = defineCriterion({
  id: "drift-matrix/DM-05",
  area: "drift-matrix",
  version: 1,
  owner: 10,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const { texts, lines } = await staticReads(ctx, "fields");
    const fleet = texts[1]!;
    const named = /\bcreated\b(?!_)/.test(fleet) && /created_at/.test(fleet);
    const evidence: EvidenceRef[] = [...lines, { kind: "finding", summary: `a fleet finding names created against created_at: ${named}` }];
    if (!named) return ctx.fail("the Python SDK returns created where the Node SDK returns created_at, and fleet does not report it", evidence);
    return ctx.pass("a response field named differently in two SDKs is reported", evidence);
  },
  redFixtures: [{ id: "routes-only", describe: "fleet compares routes and never response fields", build: (fx) => cannedTree(fx, "tree", { "tool/adapt.json": canned(0, "[]"), "tool/fleet.json": canned(1, JSON.stringify({ findings: [{ kind: "verb-drift", title: "/customers/{id}: python sends PATCH, node sends PUT" }] })) }) }],
});

// ------------------------------------------------------------------------------------------------
// DM-06 docs against API (--base-url), DM-07 docs against SDK.
// ------------------------------------------------------------------------------------------------

interface DocsDoc {
  examples?: Array<{ id: string; file: string; status: string; code?: string }>;
}

async function docsCheck(ctx: RunContext, pages: "api" | "buyer", extra: string[], tag: string, toggles?: ApiToggle[]): Promise<{ result: ToolResult; doc?: DocsDoc }> {
  const dir = join(ctx.scratch, `docs-${tag}`);
  mkdirSync(dir, { recursive: true });
  const docs = ctx.subject.kind === "fixture" ? dir : materialize(join("docs", pages), join(dir, pages));
  const args = [docs, "--spec", harborSpec(ctx), "--host", "api.harbor.test", "--format", "json", ...extra];
  if (toggles) {
    const server = await ctx.server();
    server.reset();
    server.load(harborApiScript({ toggles }));
    args.push("--base-url", server.url);
  }
  const result = await runOnce(ctx, "docs-check", args, { cwd: dir, timeoutMs: 300_000, fresh: Boolean(toggles), env: { LOCKSTEP_TOKEN: HARBOR_TOKEN } });
  const doc = jsonOf(result) as DocsDoc | undefined;
  return { result, ...(doc ? { doc } : {}) };
}

const DOCS_API_PLANTS: Array<{ toggle: ApiToggle; page: string; what: string }> = [
  { toggle: "removed", page: "items.md", what: "endpoint removed on the live API" },
  { toggle: "rename", page: "order.md", what: "response field renamed on the live API" },
  { toggle: "auth", page: "health.md", what: "public endpoint now answers 401" },
];

export const dm06 = defineCriterion({
  id: "drift-matrix/DM-06",
  area: "drift-matrix",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const clean = await docsCheck(ctx, "api", [], "api-clean", []);
    evidence.push(exitLine("docs-check --base-url, correct API", clean.result));
    const missed: string[] = [];
    for (const plant of DOCS_API_PLANTS) {
      const run = await docsCheck(ctx, "api", [], `api-${plant.toggle}`, [plant.toggle]);
      const page = (run.doc?.examples ?? []).filter((example) => example.file === plant.page);
      const flagged = run.result.exit === 1 && (ctx.subject.kind === "fixture" || page.some((example) => example.status !== "ok"));
      evidence.push({ kind: "exit", summary: `${plant.what} (${plant.page}): exit ${run.result.exit}, ${flagged ? "reported" : "not reported"}` });
      if (!flagged) missed.push(plant.what);
    }
    if (missed.length || clean.result.exit !== 0) return ctx.fail(`${DOCS_API_PLANTS.length - missed.length} of 3 docs-against-API plants fail docs-check --base-url${missed.length ? ` (missed: ${missed.join("; ")})` : ""}${clean.result.exit !== 0 ? `; the correct API gives exit ${clean.result.exit}` : ""}`, evidence);
    return ctx.pass("the three docs-against-API plants fail docs-check --base-url and the correct API passes", evidence);
  },
  redFixtures: [{ id: "live-404-accepted", describe: "docs-check --base-url reads a removed route's 404 as the example's id does not exist; route accepted (exit 0)", build: (fx) => cannedTree(fx, "tree", { "tool/docs-check.json": canned(0, JSON.stringify({ examples: [{ id: "items.md:7", file: "items.md", status: "ok" }] })) }) }],
});

const DOCS_SDK_PLANTS = [
  { id: "D1 stale SDK method", token: "customers.fetch" },
  { id: "D2 renamed response field", token: "customer.full_name" },
  { id: "D3 unknown Python keyword", token: "expand=True" },
  { id: "D4 enum value the spec does not allow", token: '"pending"' },
  { id: "D5 response field the schema does not have", token: "grand_total" },
];
const DOCS_SDK_CONTROLS = [
  { id: "control: Node retrieve and name", token: "console.log(customer.name)" },
  { id: "control: curl GET order", token: "orders/ord_1 -H" },
];

export const dm07 = defineCriterion({
  id: "drift-matrix/DM-07",
  area: "drift-matrix",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const dir = join(ctx.scratch, "docs-sdk-sdks");
    const sdks = ctx.subject.kind === "fixture" ? { ts: "ts", py: "py" } : handSdks(dir, ["ts", "py"]);
    const run = await docsCheck(ctx, "buyer", ["--sdk", `ts:${sdks.ts}`, "--sdk", `py:${sdks.py}`], "buyer");
    const examples = run.doc?.examples ?? [];
    const statusOf = (token: string) => examples.find((example) => (example.code ?? "").includes(token))?.status;
    const plants = DOCS_SDK_PLANTS.map((plant) => ({ ...plant, status: statusOf(plant.token) }));
    const controls = DOCS_SDK_CONTROLS.map((control) => ({ ...control, status: statusOf(control.token) }));
    const caught = plants.filter((plant) => plant.status === "drift");
    const cleanControls = controls.filter((control) => control.status === "ok");
    const evidence: EvidenceRef[] = [exitLine("docs-check buyer --spec --sdk ts --sdk py", run.result), { kind: "result", summary: `${caught.length} of 5 plants reported (${plants.filter((plant) => plant.status !== "drift").map((plant) => plant.id).join(", ") || "none missed"}); ${cleanControls.length} of 2 controls clean` }];
    if (caught.length === 5 && cleanControls.length === 2) return ctx.pass("5 of 5 docs-against-SDK plants reported, 2 of 2 controls clean", evidence);
    return ctx.fail(`${caught.length} of 5 plants reported and ${cleanControls.length} of 2 controls clean`, evidence);
  },
  redFixtures: [{ id: "docs-unchecked", describe: "docs-check skips every example", build: (fx) => cannedTree(fx, "tree", { "tool/docs-check.json": canned(0, JSON.stringify({ examples: [] })) }) }],
});

// ------------------------------------------------------------------------------------------------
// DM-08 CLI against SDK, DM-09 MCP against SDK: planted generator drift must fail check.
// ------------------------------------------------------------------------------------------------

async function plantedCheck(ctx: RunContext, plant: Plant): Promise<{ status: "caught" | "missed" | { unknown: string }; evidence: EvidenceRef[] }> {
  const control = await runOnce(ctx, "check", [harborSpec(ctx), "--json"], { timeoutMs: 300_000 });
  const evidence: EvidenceRef[] = [exitLine("control: check on Harbor", control)];
  if (control.exit !== 0) return { status: { unknown: `check exits ${control.exit} on the unplanted Harbor kit` }, evidence };
  const planted = plantedBuild(ctx, [plant]);
  if (!planted.ok) return { status: { unknown: planted.reason }, evidence };
  const result = await runOnce(ctx, "check", [harborSpec(ctx), "--json"], { runner: planted, timeoutMs: 300_000 });
  evidence.push(exitLine(`planted: ${plant.describe}`, result));
  if (result.exit === 0) return { status: "missed", evidence };
  if (result.exit === 1) return { status: "caught", evidence };
  return { status: { unknown: `the planted check ended with exit ${result.exit}: ${firstLine(result.stderr)}` }, evidence };
}

// v2: the plant edits the kit runtime's CLI (src/kit-runtime/cli/main.ts in the planted build's sources), which
// PR 7 compiles into every kit; v1's plant point, the String.raw runtime src/cli-kit/runtime.ts, is deleted.
export const dm08 = defineCriterion({
  id: "drift-matrix/DM-08",
  area: "drift-matrix",
  version: 2,
  owner: 5,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const { status, evidence } = await plantedCheck(ctx, CLI_DROPS_RESPONSE_FIELD);
    if (typeof status === "object") return ctx.unknown(status.unknown, evidence);
    if (status === "missed") return ctx.fail("check passes a kit whose CLI drops carrier from shipment results (an operation outside the CLI sample)", evidence);
    return ctx.pass("check fails a kit whose CLI drops a field on an unsampled operation", evidence);
  },
  redFixtures: [{ id: "cli-drift-unsampled", describe: "check passes with a CLI that drops carrier on shipments", build: (fx) => cannedTree(fx, "tree", plantedFixture({ check: canned(0, "{}") }, { check: canned(0, "{}") })) }],
});

// v2: the plant edits the kit runtime's MCP results (src/kit-runtime/mcp/results.ts in the planted build's
// sources); v1's plant point, the String.raw server runtime src/mcp-server-runtime.ts, is deleted.
export const dm09 = defineCriterion({
  id: "drift-matrix/DM-09",
  area: "drift-matrix",
  version: 2,
  owner: 5,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const { status, evidence } = await plantedCheck(ctx, MCP_DROPS_EMAIL);
    if (typeof status === "object") return ctx.unknown(status.unknown, evidence);
    if (status === "missed") return ctx.fail("check passes a kit whose stdio MCP server drops email from every result", evidence);
    return ctx.pass("check fails a kit whose stdio MCP server drops a field", evidence);
  },
  redFixtures: [{ id: "mcp-server-unchecked", describe: "check never calls the stdio MCP server, and passes", build: (fx) => cannedTree(fx, "tree", plantedFixture({ check: canned(0, "{}") }, { check: canned(0, "{}") })) }],
});

// ------------------------------------------------------------------------------------------------
// DM-10: published against generated, after upload.
// ------------------------------------------------------------------------------------------------

export const REGISTRY_FLAG = "--registry";

/** The npm package of a kit (its root package.json), copied with the files npm would publish, one file planted. */
async function plantedNpmPackage(ctx: RunContext, kit: string): Promise<{ name: string; version: string; tarball: Buffer; planted: string } | { why: string }> {
  const pkgDir = join(ctx.scratch, "published", "package");
  rmSync(join(ctx.scratch, "published"), { recursive: true, force: true });
  mkdirSync(pkgDir, { recursive: true });
  if (ctx.subject.kind === "fixture" && !existsSync(join(kit, "package.json"))) {
    writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ name: "harbor-bench", version: "0.1.0" }));
    mkdirSync(join(pkgDir, "dist"), { recursive: true });
    writeFileSync(join(pkgDir, "dist", "sdk.mjs"), "export const route = '/v1/customers';\n");
  } else {
    if (!existsSync(join(kit, "package.json"))) return { why: "the kit has no package.json, so it has no npm package to publish" };
    const listed = await runProcess("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: kit, timeoutMs: 120_000 });
    let files: string[] = [];
    try {
      files = ((JSON.parse(listed.stdout) as Array<{ files?: Array<{ path: string }> }>)[0]?.files ?? []).map((file) => file.path);
    } catch {
      files = [];
    }
    if (!files.length) return { why: `npm pack --dry-run listed no file (exit ${listed.exit}): ${firstLine(listed.stderr)}` };
    for (const file of files) {
      mkdirSync(dirname(join(pkgDir, file)), { recursive: true });
      cpSync(join(kit, file), join(pkgDir, file));
    }
  }
  const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as { name?: string; version?: string };
  if (!pkg.name || !pkg.version) return { why: "the kit's package.json has no name or version" };
  const candidates = ["dist/sdk.mjs", "dist/index.mjs", "dist/index.js", "README.md"].filter((file) => existsSync(join(pkgDir, file)));
  const planted = candidates[0];
  if (!planted) return { why: "the published files hold none of dist/sdk.mjs, dist/index.mjs, dist/index.js, README.md to plant a change in" };
  writeFileSync(join(pkgDir, planted), `${readFileSync(join(pkgDir, planted), "utf8")}\n// changed after the build, before the upload (bench plant)\n`);
  const out = join(ctx.scratch, "published", "package.tgz");
  const packed = await runProcess("tar", ["-czf", out, "-C", join(ctx.scratch, "published"), "package"], { timeoutMs: 60_000 });
  if (packed.exit !== 0 || !existsSync(out)) return { why: `tar could not pack the planted package: ${firstLine(packed.stderr)}` };
  return { name: pkg.name, version: pkg.version, tarball: readFileSync(out), planted };
}

/** The two answers of an npm registry for one package: the packument and the tarball. */
function npmRegistryScript(url: string, name: string, version: string, tarball: Buffer): Script {
  const file = `${name.split("/").pop()}-${version}.tgz`;
  const tarballUrl = `${url}/${name}/-/${file}`;
  const packument = {
    name,
    "dist-tags": { latest: version },
    versions: { [version]: { name, version, dist: { tarball: tarballUrl, shasum: createHash("sha1").update(tarball).digest("hex"), integrity: `sha512-${createHash("sha512").update(tarball).digest("base64")}` } } },
  };
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace("/", "(/|%2[fF])");
  return {
    name: "npm registry with one planted file",
    steps: [
      { match: { method: "GET", pathPattern: "\\.tgz$" }, respond: [{ status: 200, headers: { "content-type": "application/octet-stream" }, body: { base64: tarball.toString("base64") } }] },
      { match: { method: "GET", pathPattern: `^/${escaped}/?$` }, respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: packument } }] },
    ],
  };
}

// v2 (design-pr8.md 2.13, D1): the compare is verify --published npm with the registry given by
// --registry. Bench serves an npm registry on a real socket whose tarball is the kit's own published
// files with one file changed after the build; the row passes when verify exits 1 and names that file.
// v1 stopped at "the planted-upload case is not built" (unknown at best), so it could never pass.
export const dm10 = defineCriterion({
  id: "drift-matrix/DM-10",
  area: "drift-matrix",
  version: 2,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const clean = await cleanKit(ctx);
    if (!clean) return ctx.unknown("generate failed on the Harbor spec, so there is no kit to publish");
    const made = await plantedNpmPackage(ctx, clean);
    if ("why" in made) return ctx.unknown(made.why);
    const server = await ctx.server();
    server.reset();
    server.load(npmRegistryScript(server.url, made.name, made.version, made.tarball));
    const args = ["--published", "npm", REGISTRY_FLAG, server.url, "--json"];
    const result = await runOnce(ctx, "verify", args, { cwd: clean, timeoutMs: 120_000, fresh: true });
    const asked = server.exchanges().length;
    const text = `${printed(result)}`;
    const named = text.includes(made.planted);
    const evidence: EvidenceRef[] = [exitLine(`verify ${args.join(" ").replace(server.url, "<registry>")} (${made.name}@${made.version}, ${made.planted} changed after the build)`, result), { kind: "wire", summary: `${asked} requests reached the registry; the report ${named ? "names" : "does not name"} ${made.planted}` }];
    if (absent(result)) return ctx.fail(`no command compares a published package with the generated tree (verify --published npm ${REGISTRY_FLAG} is refused; capability absent)`, evidence);
    if (asked === 0) return ctx.fail(`verify --published npm never asks the registry (exit ${result.exit}); no registry content compare exists`, evidence);
    if (result.exit !== 1 || !named) return ctx.fail(`a registry serving ${made.planted} changed after the build: verify exits ${result.exit} and ${named ? "names" : "does not name"} the file`, evidence);
    return ctx.pass(`verify --published npm reads the registry, exits 1 and names the planted ${made.planted}`, evidence);
  },
  redFixtures: [
    { id: "no-registry-compare", describe: "verify refuses --registry as an unknown flag", build: (fx) => cannedTree(fx, "tree", { "tool/generate.json": canned(0), "tool/verify.json": canned(2, "", `unknown flag ${REGISTRY_FLAG} for verify\n`) }) },
    { id: "published-unread", describe: "verify --published npm says the package matches without asking the registry", build: (fx) => cannedTree(fx, "tree", { "tool/generate.json": canned(0), "tool/verify.json": canned(0, JSON.stringify({ format: 2, ok: true, state: "clean", rows: [], fix: [] })) }) },
  ],
});

// ------------------------------------------------------------------------------------------------
// DM-11: one wire cause gives one finding. The type toggle (Order.total sent as a string).
// ------------------------------------------------------------------------------------------------

export const dm11 = defineCriterion({
  id: "drift-matrix/DM-11",
  area: "drift-matrix",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const clean = await handAudit(ctx, "reviewed");
    const typed = await handAudit(ctx, "reviewed", { toggles: ["type"] }, "type");
    const evidence = [...clean.steps.slice(-1), ...typed.steps.slice(-1)];
    if (clean.stopped || typed.stopped) return ctx.unknown(clean.stopped ?? typed.stopped!, evidence);
    const before = new Set(clean.findings.map((finding) => JSON.stringify(finding)));
    const fresh = typed.findings.filter((finding) => !before.has(JSON.stringify(finding)));
    evidence.push({ kind: "finding", summary: `${clean.findings.length} findings on the correct API, ${typed.findings.length} with Order.total sent as a string; ${fresh.length} new` });
    if (fresh.length === 1) return ctx.pass("one wire cause (Order.total retyped) gives one finding", evidence);
    if (fresh.length === 0) return ctx.fail("the retyped Order.total gives no finding at all", evidence);
    return ctx.fail(`one wire cause (Order.total retyped) gives ${fresh.length} findings`, evidence);
  },
  redFixtures: [
    {
      id: "eighteen-for-one",
      describe: "the type toggle gives 18 findings: one per step and client that read an order",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "tool/audit.json": canned(1),
          "report-reviewed-clean.json": JSON.stringify({ findings: [] }),
          "report-reviewed-type.json": JSON.stringify({ findings: Array.from({ length: 18 }, (_, index) => ({ id: `F${index}`, client: index % 2 ? "harbor_py" : "harbor-node", operationId: "getOrder", step: `s${index}`, cause: "spec: $.total: expected integer, observed string" })) }),
        }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// DM-12: the report prints a fix command, and running it turns the detect green (5 of 10 pairs).
// ------------------------------------------------------------------------------------------------

const SAFE_FIX = new Set(["generate", "bump", "verify", "docs-check", "adapt", "fleet", "check", "trust"]);

/** `lockstep <cmd> ...` commands a run prints as its fix (verify's fix list, or lines after "fix"). */
export function fixCommands(result: ToolResult): string[] {
  const out = new Set<string>();
  const doc = jsonOf(result) as { fix?: unknown } | undefined;
  if (Array.isArray(doc?.fix)) for (const line of doc.fix) if (typeof line === "string" && /^lockstep \S+/.test(line)) out.add(line.trim());
  const lines = printed(result).split("\n");
  lines.forEach((line, index) => {
    const context = lines.slice(Math.max(0, index - 2), index + 1).join(" ");
    const match = /`?(lockstep [a-z][a-z-]*(?: [^`\n]*)?)`?\s*$/.exec(line.trim());
    if (match && /\bfix\b|to fix|run this|next:/i.test(context)) out.add(match[1]!.trim());
  });
  return [...out].filter((command) => SAFE_FIX.has(command.split(/\s+/)[1] ?? "") && !/--write\b|publish|sync/.test(command));
}

interface FixPair {
  id: string;
  /** Sets the pair up; returns the cwd and the detect command. */
  setup(ctx: RunContext): Promise<{ cwd: string; detect: [string, string[]]; env?: Record<string, string> } | undefined>;
}

const FIX_PAIRS: FixPair[] = [
  {
    id: "spec-vs-kit",
    async setup(ctx) {
      const clean = await cleanKit(ctx);
      const dir = clean ? tampered(ctx, clean, TAMPERS[1]!) : undefined;
      return dir ? { cwd: dir, detect: ["verify", ["--json"]] } : undefined;
    },
  },
  {
    id: "spec-vs-api",
    async setup(ctx) {
      const server = await ctx.server();
      server.reset();
      server.load(harborApiScript({ toggles: ["rename"] }));
      const cwd = join(ctx.scratch, "fix-api");
      mkdirSync(cwd, { recursive: true });
      return { cwd, detect: ["check", [harborSpec(ctx), "--against", server.url, "--token", HARBOR_TOKEN]], env: { LOCKSTEP_TOKEN: HARBOR_TOKEN } };
    },
  },
  {
    id: "spec-vs-hand-sdk",
    async setup(ctx) {
      const cwd = join(ctx.scratch, "fix-hand");
      const sdks = ctx.subject.kind === "fixture" ? { ts: "ts" } : handSdks(cwd, ["ts"]);
      return { cwd, detect: ["adapt", ["harbor-node", "--from-dir", sdks.ts, "--spec", harborSpec(ctx), "--language", "ts"]] };
    },
  },
  {
    id: "types-only",
    async setup(ctx) {
      const cwd = join(ctx.scratch, "fix-types");
      const sdks = ctx.subject.kind === "fixture" ? { ts: "ts" } : handSdks(cwd, ["ts"]);
      return { cwd, detect: ["fleet", [`node=${sdks.ts}`, "--spec", harborSpec(ctx), "--no-registry"]] };
    },
  },
  {
    id: "sdk-vs-sdk",
    async setup(ctx) {
      const cwd = join(ctx.scratch, "fix-fleet");
      const sdks = ctx.subject.kind === "fixture" ? { ts: "ts", py: "py" } : handSdks(cwd, ["ts", "py"]);
      return { cwd, detect: ["fleet", [`node=${sdks.ts}`, `python=${sdks.py}`, "--spec", harborSpec(ctx), "--no-registry"]] };
    },
  },
  {
    id: "docs-vs-api",
    async setup(ctx) {
      const cwd = join(ctx.scratch, "fix-docs-api");
      const docs = ctx.subject.kind === "fixture" ? cwd : materialize(join("docs", "api"), join(cwd, "api"));
      const server = await ctx.server();
      server.reset();
      server.load(harborApiScript({ toggles: ["removed"] }));
      return { cwd, detect: ["docs-check", [docs, "--spec", harborSpec(ctx), "--host", "api.harbor.test", "--base-url", server.url]], env: { LOCKSTEP_TOKEN: HARBOR_TOKEN } };
    },
  },
  {
    id: "docs-vs-sdk",
    async setup(ctx) {
      const cwd = join(ctx.scratch, "fix-docs-sdk");
      const docs = ctx.subject.kind === "fixture" ? cwd : materialize(join("docs", "buyer"), join(cwd, "buyer"));
      const sdks = ctx.subject.kind === "fixture" ? { ts: "ts", py: "py" } : handSdks(cwd, ["ts", "py"]);
      return { cwd, detect: ["docs-check", [docs, "--spec", harborSpec(ctx), "--host", "api.harbor.test", "--sdk", `ts:${sdks.ts}`, "--sdk", `py:${sdks.py}`]] };
    },
  },
];
/** Pairs of the regrade matrix this criterion does not set up (they count as no fix). */
const FIX_PAIRS_NOT_BUILT = ["cli-vs-sdk", "mcp-vs-sdk", "published-vs-generated"];

export const dm12 = defineCriterion({
  id: "drift-matrix/DM-12",
  area: "drift-matrix",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const green: string[] = [];
    for (const pair of FIX_PAIRS) {
      const setup = await pair.setup(ctx);
      if (!setup) {
        evidence.push({ kind: "result", summary: `${pair.id}: could not be set up` });
        continue;
      }
      const [name, args] = setup.detect;
      const first = await runOnce(ctx, name, args, { cwd: setup.cwd, timeoutMs: 300_000, fresh: true, ...(setup.env ? { env: setup.env } : {}) });
      if (first.exit === 0) {
        evidence.push({ kind: "result", summary: `${pair.id}: the detect is already green (exit 0), the drift is not seen` });
        continue;
      }
      const fixes = fixCommands(first);
      for (const fix of fixes) await runOnce(ctx, fix.split(/\s+/)[1]!, fix.split(/\s+/).slice(2), { cwd: setup.cwd, timeoutMs: 300_000, fresh: true, ...(setup.env ? { env: setup.env } : {}) });
      const again = fixes.length ? await runOnce(ctx, name, args, { cwd: setup.cwd, timeoutMs: 300_000, fresh: true, ...(setup.env ? { env: setup.env } : {}) }) : undefined;
      const ok = again?.exit === 0;
      if (ok) green.push(pair.id);
      evidence.push({ kind: "result", summary: `${pair.id}: detect exit ${first.exit}; fix ${fixes.length ? fixes.join(" && ") : "none printed"}; after it exit ${again?.exit ?? "-"}` });
    }
    const possible = green.length + FIX_PAIRS_NOT_BUILT.length;
    evidence.unshift({ kind: "result", summary: `${green.length} of ${FIX_PAIRS.length} pairs set up turn green with the printed fix; ${FIX_PAIRS_NOT_BUILT.length} pairs not set up (${FIX_PAIRS_NOT_BUILT.join(", ")})` });
    if (green.length >= 5) return ctx.pass(`${green.length} pairs print a fix command that turns the detect green`, evidence);
    if (possible < 5) return ctx.fail(`only ${green.length} pairs print a fix that turns the detect green (${green.join(", ") || "none"}); even the ${FIX_PAIRS_NOT_BUILT.length} pairs not set up cannot reach 5`, evidence);
    return ctx.unknown(`${green.length} pairs green; the ${FIX_PAIRS_NOT_BUILT.length} pairs not set up decide whether 5 is reached`, evidence);
  },
  redFixtures: [{ id: "no-fix-printed", describe: "every detect fails and none prints a fix command", build: (fx) => cannedTree(fx, "tree", Object.fromEntries(["verify", "check", "adapt", "fleet", "docs-check", "generate"].map((name) => [`tool/${name}.json`, canned(1, "drift found\n")]))) }],
});

// ------------------------------------------------------------------------------------------------
// DM-13: every mutation applies or throws: bench Mutations, the lies of check --self-test (its
// report names the lies that applied as a no-op), and src/mutate.ts for as long as a build has it.
// ------------------------------------------------------------------------------------------------

const MUTATE_PROBE = `
const [, , modulePath, ...files] = process.argv;
const { CLIENT_MUTATIONS, mutateTs, mutatePy } = await import(modulePath);
const { readFileSync } = await import("node:fs");
const inputs = [["ts", "no route in this text"], ["py", "no route in this text"], ...files.map((file) => [file.endsWith(".py") ? "py" : "ts", readFileSync(file, "utf8")])];
const silent = [];
for (const [language, source] of inputs) for (const kind of CLIENT_MUTATIONS ?? []) {
  try { const out = (language === "py" ? mutatePy : mutateTs)(source, kind); if (out === source) silent.push(language + ":" + kind); } catch {}
}
process.stdout.write(JSON.stringify({ kinds: (CLIENT_MUTATIONS ?? []).length, inputs: inputs.length, silent }));
`;

export const dm13 = defineCriterion({
  id: "drift-matrix/DM-13",
  area: "drift-matrix",
  version: 2,
  owner: 1,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  timeoutMs: 600_000,
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    // The bench kernel: a mutation that changes nothing must throw.
    const probe = join(ctx.scratch, "probe.txt");
    mkdirSync(ctx.scratch, { recursive: true });
    writeFileSync(probe, "unchanged\n");
    let benchThrows = false;
    try {
      await applyMutation(ctx.scratch, replaceInFile("probe.txt", "text that is not there", "x", "a no-op"));
    } catch (error) {
      benchThrows = error instanceof MutationNotApplied;
    }
    evidence.push({ kind: "result", summary: `bench applyMutation throws on a no-op: ${benchThrows}` });
    if (!benchThrows) return ctx.fail("a bench mutation that changes nothing does not throw", evidence);

    // The build's self-test (the same run check-engine/CE-16 reads): its report lists the lies that changed nothing.
    const selfRun = await runOnce(ctx, "check", [harborSpec(ctx), SELF_TEST_FLAG, "--json"], { timeoutMs: 540_000 });
    const hasSelfTest = !absent(selfRun);
    const selfTest = hasSelfTest ? selfTestOf(jsonOf(selfRun)) : undefined;
    evidence.push(exitLine(`check ${SELF_TEST_FLAG} on Harbor`, selfRun));

    // The build's older mutation lab, while it exists: every kind on every input either changes the source or throws.
    const module = ctx.subject.kind === "fixture" ? join(ctx.subject.root, "dist", "src", "mutate.js") : join(dirname(ctx.subject.lockstepCli!), "mutate.js");
    let lab: { kinds: number; inputs: number; silent: string[] } | undefined;
    if (existsSync(module)) {
      const files: string[] = [];
      if (ctx.subject.kind === "tool") {
        const kit = await cleanKit(ctx);
        for (const file of ["sdk.ts", "sdk.py"]) if (kit && existsSync(join(kit, file))) files.push(join(kit, file));
      }
      const script = join(ctx.scratch, "mutate-probe.mjs");
      writeFileSync(script, MUTATE_PROBE);
      const run = await runProcess(process.execPath, [script, module, ...files], { cwd: ctx.scratch, timeoutMs: 60_000 });
      try {
        lab = JSON.parse(run.stdout) as { kinds: number; inputs: number; silent: string[] };
      } catch {
        return ctx.unknown(`the mutation probe did not run: ${firstLine(run.stderr)}`, evidence);
      }
      evidence.push({ kind: "result", summary: `src/mutate.ts: ${lab.kinds} kinds on ${lab.inputs} inputs, ${lab.silent.length} silent no-ops${lab.silent.length ? ` (${lab.silent.slice(0, 5).join(", ")})` : ""}` });
      if (lab.silent.length) return ctx.fail(`${lab.silent.length} mutation(s) return their input unchanged without throwing`, evidence);
    }

    if (!hasSelfTest && !lab) return ctx.fail(`the build has no check ${SELF_TEST_FLAG} and no mutation lab: nothing shows that its planted lies change anything`, evidence);
    if (hasSelfTest) {
      if (!selfTest) return ctx.unknown(`check ${SELF_TEST_FLAG} --json printed no selfTest object (exit ${selfRun.exit})`, evidence);
      const planted = typeof selfTest.planted === "number" ? selfTest.planted : 0;
      if (selfTest.noops === undefined) return ctx.fail("the self-test report does not say which lies applied as a no-op (selfTest.noops)", evidence);
      const noops = Array.isArray(selfTest.noops) ? selfTest.noops.length : selfTest.noops;
      evidence.push({ kind: "result", summary: `check ${SELF_TEST_FLAG}: ${planted} lies planted, ${noops} applied as a no-op` });
      if (noops > 0) return ctx.fail(`${noops} self-test lie(s) applied as a no-op${Array.isArray(selfTest.noops) ? ` (${selfTest.noops.slice(0, 5).map(String).join(", ")})` : ""}`, evidence);
      if (planted === 0) return ctx.unknown("the self-test planted no lie", evidence);
    }
    if (lab && lab.kinds === 0 && !selfTest) return ctx.unknown("the build lists no client mutations", evidence);
    const judged = [selfTest ? `the ${selfTest.planted} lies of check ${SELF_TEST_FLAG}` : undefined, lab ? `${lab.kinds} kinds of src/mutate.ts` : undefined, "bench Mutations"].filter(Boolean);
    return ctx.pass(`every mutation applies or throws (${judged.join(", ")})${hasSelfTest ? "" : `; check has no ${SELF_TEST_FLAG} yet, so its lies were not judged`}`, evidence);
  },
  redFixtures: [
    {
      id: "silent-noop",
      describe: "mutateTs returns its input unchanged for wrong_method",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "dist/src/mutate.js": 'export const CLIENT_MUTATIONS = ["wrong_method"];\nexport function mutateTs(source) { return source; }\nexport function mutatePy(source) { throw new Error("mutation did not apply"); }\n',
        }),
    },
    {
      id: "self-test-lie-is-a-no-op",
      describe: "check --self-test counts a lie as planted although it changed nothing",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "tool/check.json": canned(0, JSON.stringify({ schema: "lockstep.check/v3", ok: true, selfTest: { planted: 12, killed: 11, bySubject: {}, byClass: {}, noops: ["wrong-encoding@GET /v1/health"] } })),
        }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// DM-14: blame. A missing operation is blamed on the SDK, a status change on the API or the spec,
// never on the harness.
// ------------------------------------------------------------------------------------------------

export const dm14 = defineCriterion({
  id: "drift-matrix/DM-14",
  area: "drift-matrix",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const audit = await handAudit(ctx, "reviewed", { toggles: ["status"] }, "status");
    if (audit.stopped) return ctx.unknown(audit.stopped, audit.steps);
    const fake = { exit: 1, stdout: "", stderr: "", ms: 0, timedOut: false, json: () => audit.report } as ToolResult;
    const findings = audit.report ? ctx.tool.findings("audit", fake) : [];
    const missing = findings.filter((finding) => /no adapter|missing|not implemented|did not execute/i.test(finding.claim));
    const status = findings.filter((finding) => /\bstatus\b|20[01]/i.test(`${finding.kind} ${finding.claim}`) && !missing.includes(finding));
    const wrong = [...missing.filter((finding) => finding.blame !== "sdk").map((finding) => `missing op blamed on ${finding.blame}`), ...status.filter((finding) => !["api", "spec"].includes(finding.blame)).map((finding) => `status change blamed on ${finding.blame}`)];
    const evidence: EvidenceRef[] = [...audit.steps.slice(-1), { kind: "finding", summary: `${missing.length} missing-operation findings, ${status.length} status findings; ${wrong.length} with the wrong blame${wrong[0] ? ` (${[...new Set(wrong)].join(", ")})` : ""}` }];
    if (wrong.length) return ctx.fail(`${wrong.length} finding(s) blame the wrong artifact (${[...new Set(wrong)].join(", ")})`, evidence);
    const labels = labelsOf<{ findings: unknown[] }>(ctx, "wire/drift-matrix/plants");
    if (!labels) return ctx.unknown("no wrong blame on the local audit; the 12 labeled findings (wire/drift-matrix/plants) are not committed yet", evidence);
    if (!missing.length && !status.length) return ctx.unknown("the audit produced no missing-operation or status finding to judge", evidence);
    return ctx.pass("missing operations are blamed on the SDK and status changes on the API or spec", evidence);
  },
  redFixtures: [
    {
      id: "harness-blamed",
      describe: "a missing operation is class harness and a 201 to 200 status change is class client",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "tool/audit.json": canned(1),
          "report-reviewed-status.json": JSON.stringify({
            findings: [
              { id: "F01", title: "no adapter for createShipment", severity: "high", class: "harness", client: "harbor-node", operationId: "createShipment", cause: "published client did not execute: no adapter for createShipment", scenario: "s", step: "create shipment" },
              { id: "F02", title: "status differs", severity: "medium", class: "client", client: "harbor-node", operationId: "createCustomer", cause: "status: HTTP 200 (scenario expects 201), client 200", scenario: "s", step: "create customer" },
            ],
          }),
        }),
    },
  ],
});
