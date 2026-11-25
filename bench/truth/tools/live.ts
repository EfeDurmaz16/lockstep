// Live truth: re-run a tool with the build under test on the labeled inputs that are on disk (or
// pinned by sha256 and fetched once into the bench cache), so the precision and recall a PR reports
// move with the PR. Each runner reproduces how its labels were judged: the same command, the same
// inputs, and for kill-style labels the same kill rule the matching criterion uses.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startRecordingServer } from "../../../src/wirekit/index.js";
import { createRunContext } from "../../core/context.js";
import { resolveSubject } from "../../core/subject.js";
import { handAudit } from "../../criteria/drift-matrix/support.js";
import { ensureSpec, SpecNotPinned } from "../../core/kits.js";
import { globMatch } from "../../core/mutation.js";
import { fleetSourceArgs } from "../../core/sources.js";
import { listFiles } from "../../core/paths.js";
import { cliToolRunner, type ToolResult } from "../../core/tools.js";
import type { BenchEnv } from "../../core/types.js";
import type { TruthOutput } from "../types.js";

/** A private working dir under the cache; removed by the caller's finally. */
function workDir(env: BenchEnv, name: string): string {
  const root = join(env.cacheDir, "truth-live");
  mkdirSync(root, { recursive: true });
  return mkdtempSync(join(root, `${name}-`));
}

/** One CLI run in its own cwd with a private TMPDIR, as bench criteria run tools. */
function run(env: BenchEnv, cwd: string, name: string, args: string[], options: { env?: Record<string, string>; timeoutMs?: number } = {}): Promise<ToolResult> {
  const tmp = join(cwd, ".tmp");
  mkdirSync(tmp, { recursive: true });
  return cliToolRunner(env.lockstepCli).run(name, args, { cwd, env: { TMPDIR: tmp, ...(options.env ?? {}) }, timeoutMs: options.timeoutMs ?? 600_000 });
}

function jsonOf(result: ToolResult): unknown {
  try {
    return result.json();
  } catch {
    return undefined;
  }
}

async function specOf(env: BenchEnv, id: string): Promise<string | { missing: string }> {
  if (id === "harbor") return join(env.repoRoot, "examples", "harbor", "openapi.yaml");
  if (id === "widget") return join(env.repoRoot, "examples", "widget", "openapi.yaml");
  try {
    return await ensureSpec(id, env.cacheDir, env.repoRoot);
  } catch (error) {
    return { missing: error instanceof SpecNotPinned ? error.message : String(error) };
  }
}

async function pool<T>(items: readonly T[], jobs: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(jobs, items.length) }, async () => {
    while (next < items.length) await work(items[next++]!);
  }));
}

// ------------------------------------------------------------------------------------------------
// adapt on the labeled published SDKs (wire/published-audit/adapt-ops)
// ------------------------------------------------------------------------------------------------

export async function adaptLive(env: BenchEnv, sdks: ReadonlyArray<{ id: string; package: string; spec: string }>, read: (json: unknown) => TruthOutput["findings"]): Promise<Map<string, TruthOutput>> {
  const out = new Map<string, TruthOutput>();
  const dir = workDir(env, "adapt");
  try {
    for (const sdk of sdks) {
      const spec = await specOf(env, sdk.spec);
      if (typeof spec !== "string") {
        out.set(sdk.id, { note: spec.missing });
        continue;
      }
      const cwd = join(dir, sdk.id);
      mkdirSync(cwd, { recursive: true });
      const result = await run(env, cwd, "adapt", [sdk.package, "--spec", spec, "--json"]);
      const doc = jsonOf(result);
      const first = Array.isArray(doc) ? doc[0] : doc;
      out.set(sdk.id, first && typeof first === "object" ? { findings: read(first) } : { note: `adapt exit ${result.exit}, no JSON` });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// bump on the 40 labeled single changes (surface/change-impact/compile-breaks)
// ------------------------------------------------------------------------------------------------

export async function bumpLive(env: BenchEnv, pairs: ReadonlyArray<{ id: string; base: string; head: string }>, langs: readonly string[]): Promise<Map<string, TruthOutput>> {
  const out = new Map<string, TruthOutput>();
  const dir = workDir(env, "bump");
  try {
    await pool(pairs, 4, async (pair) => {
      const cwd = join(dir, pair.id);
      mkdirSync(cwd, { recursive: true });
      const result = await run(env, cwd, "bump", [pair.head, "--base-spec", pair.base, "--json"], { timeoutMs: 300_000 });
      const doc = jsonOf(result) as { sdks?: Array<{ surface?: string; level?: string }> } | undefined;
      if (!doc) {
        out.set(pair.id, { note: `bump exit ${result.exit}, no JSON` });
        return;
      }
      // The same rule as change-impact/CH-03: a labeled compile break is caught when bump says major for that language.
      out.set(pair.id, { caught: Object.fromEntries(langs.map((lang) => [`${pair.id}/${lang}`, doc.sdks?.find((sdk) => sdk.surface === lang)?.level === "major"])) });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// check on the labeled kit mutants (wire/check-engine/mutants)
// ------------------------------------------------------------------------------------------------

export interface KitMutant {
  id: string;
  spec: string;
  operation: string;
  edits: Array<{ glob: string; find: string; replace: string }>;
}

function applyEdits(kit: string, mutant: KitMutant): number {
  let changed = 0;
  for (const file of listFiles(kit)) {
    if (!mutant.edits.some((edit) => globMatch(edit.glob, file))) continue;
    const path = join(kit, file);
    const before = readFileSync(path, "utf8");
    let after = before;
    for (const edit of mutant.edits) if (globMatch(edit.glob, file)) after = after.split(edit.find).join(edit.replace);
    if (after !== before) {
      writeFileSync(path, after);
      changed += 1;
    }
  }
  return changed;
}

function project(dir: string, spec: string): void {
  mkdirSync(dir, { recursive: true });
  const name = `openapi${spec.endsWith(".json") ? ".json" : ".yaml"}`;
  cpSync(spec, join(dir, name));
  writeFileSync(join(dir, "lockstep.yaml"), `name: "bench mutant"\napi:\n  spec: ./${name}\ngenerate:\n  out: ./kit\n`);
}

/**
 * The kill rule of check-engine/CE-02: check runs in a project whose generate.out is the mutated
 * kit, and a mutant is caught when check exits 1 and names the mutated operation. One generate per
 * spec; each mutant gets its own copy of that project.
 */
export async function mutantsLive(env: BenchEnv, mutants: readonly KitMutant[]): Promise<Map<string, TruthOutput>> {
  const out = new Map<string, TruthOutput>();
  const dir = workDir(env, "mutants");
  try {
    const bases = new Map<string, string | { missing: string }>();
    for (const specId of [...new Set(mutants.map((mutant) => mutant.spec))]) {
      const spec = await specOf(env, specId);
      if (typeof spec !== "string") {
        bases.set(specId, spec);
        continue;
      }
      const base = join(dir, `base-${specId}`);
      project(base, spec);
      const generated = await run(env, base, "generate", []);
      bases.set(specId, generated.exit === 0 && existsSync(join(base, "kit")) ? base : { missing: `generate on ${specId} exit ${generated.exit}` });
    }
    await pool(mutants, 4, async (mutant) => {
      const base = bases.get(mutant.spec);
      if (typeof base !== "string") {
        out.set(mutant.id, { note: base?.missing ?? "no base kit" });
        return;
      }
      const cwd = join(dir, mutant.id.replace(/[^a-z0-9-]/gi, "_"));
      cpSync(base, cwd, { recursive: true, filter: (path) => !path.endsWith("/.tmp") });
      if (applyEdits(join(cwd, "kit"), mutant) === 0) {
        out.set(mutant.id, { note: "the mutant changed no kit file (stale mutant)" });
        return;
      }
      const result = await run(env, cwd, "check", ["--json"]);
      const named = `${result.stdout}\n${result.stderr}`.includes(mutant.operation);
      out.set(mutant.id, { caught: { [`${mutant.id}/reported`]: result.exit === 1 && named } });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// check on the labeled real specs (wire/check-engine/false-reds)
// ------------------------------------------------------------------------------------------------

export async function checkSpecsLive(env: BenchEnv, specs: readonly string[], read: (json: unknown) => TruthOutput["findings"]): Promise<Map<string, TruthOutput>> {
  const out = new Map<string, TruthOutput>();
  const dir = workDir(env, "check");
  try {
    await pool(specs, 2, async (specId) => {
      const spec = await specOf(env, specId);
      if (typeof spec !== "string") {
        out.set(specId, { note: spec.missing });
        return;
      }
      const cwd = join(dir, specId);
      mkdirSync(cwd, { recursive: true });
      const result = await run(env, cwd, "check", [spec, "--json"], { timeoutMs: 900_000 });
      const doc = jsonOf(result);
      out.set(specId, doc ? { findings: read(doc) } : { note: `check exit ${result.exit}, no JSON` });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// audit on the labeled published SDKs (wire/published-audit/findings)
// ------------------------------------------------------------------------------------------------

/** The bearer the audit flow sends; the recording server does not check it. */
const AUDIT_TOKEN = "bench-harbor-token";

/**
 * The flow of published-audit/PA-01 to PA-03: init, adapt <package>, propose, then audit against a
 * recording server that answers 200 with {} to everything, adding `mode: live` when audit asks for
 * it (init does not write it). The findings come from the written report.json.
 */
export async function auditLive(env: BenchEnv, runs: ReadonlyArray<{ id: string; package: string; spec: string }>, read: (json: unknown) => TruthOutput["findings"]): Promise<Map<string, TruthOutput>> {
  const out = new Map<string, TruthOutput>();
  const dir = workDir(env, "audit");
  const server = await startRecordingServer();
  server.load({ name: "any 200", steps: [{ match: {}, respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: {} } }] }] });
  try {
    for (const entry of runs) {
      const spec = await specOf(env, entry.spec);
      if (typeof spec !== "string") {
        out.set(entry.id, { note: spec.missing });
        continue;
      }
      const cwd = join(dir, entry.id);
      mkdirSync(join(cwd, "spec"), { recursive: true });
      cpSync(spec, join(cwd, "spec", "openapi.yaml"));
      await run(env, cwd, "init", []);
      const adapt = await run(env, cwd, "adapt", [entry.package]);
      if (adapt.exit === 2) {
        out.set(entry.id, { note: `adapt ${entry.package} mapped nothing (exit 2)` });
        continue;
      }
      await run(env, cwd, "propose", ["--out", "scenarios/proposed.yaml"]);
      let audit = await run(env, cwd, "audit", ["--base-url", server.url], { env: { LOCKSTEP_TOKEN: AUDIT_TOKEN } });
      if (audit.exit === 2 && /no audit mode/i.test(`${audit.stdout}\n${audit.stderr}`) && existsSync(join(cwd, "lockstep.yaml"))) {
        writeFileSync(join(cwd, "lockstep.yaml"), `${readFileSync(join(cwd, "lockstep.yaml"), "utf8").trimEnd()}\nmode: live\n`);
        audit = await run(env, cwd, "audit", ["--base-url", server.url], { env: { LOCKSTEP_TOKEN: AUDIT_TOKEN } });
      }
      const report = listFiles(cwd).find((file) => file.endsWith("report.json") && !file.startsWith(".lockstep"));
      if (!report) {
        out.set(entry.id, { note: `audit exit ${audit.exit}, no report.json` });
        continue;
      }
      out.set(entry.id, { findings: read(JSON.parse(readFileSync(join(cwd, report), "utf8")) as unknown) });
    }
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// fleet on the labeled orgs, at the commits bench/data/corpus/fleets.lock.json pins (wire/fleet/findings)
// ------------------------------------------------------------------------------------------------

export interface PinnedOrg {
  org: string;
  docs?: string;
  sources: Array<{ label: string; repo: string; sha: string }>;
}

/** One fleet run per org per process: findings, release state and known drift read the same run. */
const fleetRuns = new Map<string, Promise<{ doc?: unknown; note?: string }>>();

/**
 * fleet on one pinned org, every source the local path of its pinned commit (fetched once into the
 * bench cache: fleet refuses github:<repo>#<sha>); the same arguments FR-02 uses. An org with a source
 * that cannot be fetched is not run and keeps no output (its labels count as missed, never as found).
 */
function fleetRun(env: BenchEnv, org: PinnedOrg, dir: string): Promise<{ doc?: unknown; note?: string }> {
  const key = `${env.cacheDir}\0${env.lockstepCli}\0${org.org}`;
  const hit = fleetRuns.get(key);
  if (hit) return hit;
  const started = (async () => {
    const cwd = mkdtempSync(join(dir, `${org.org.replace(/[^a-z0-9-]/gi, "_")}-`));
    const sources = await fleetSourceArgs(env.cacheDir, org.sources);
    if (sources.missing.length) return { note: `not run: could not fetch ${sources.missing.join("; ")}` };
    const args = [...sources.args, ...(org.docs ? ["--docs", org.docs] : []), "--json", "--out", join(cwd, "out")];
    const result = await run(env, cwd, "fleet", args, { timeoutMs: 900_000 });
    const doc = jsonOf(result);
    return doc ? { doc } : { note: `fleet exit ${result.exit}, no JSON` };
  })();
  fleetRuns.set(key, started);
  return started;
}

async function fleetDocs(env: BenchEnv, orgs: readonly PinnedOrg[]): Promise<Map<string, { doc?: unknown; note?: string }>> {
  const out = new Map<string, { doc?: unknown; note?: string }>();
  const dir = workDir(env, "fleet");
  try {
    await pool(orgs, 4, async (org) => {
      out.set(org.org, await fleetRun(env, org, dir));
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return out;
}

/** The labeled org findings (wire/fleet/findings): fleet's findings on each org. */
export async function fleetLive(env: BenchEnv, orgs: readonly PinnedOrg[], read: (json: unknown) => TruthOutput["findings"]): Promise<Map<string, TruthOutput>> {
  const out = new Map<string, TruthOutput>();
  for (const [org, run] of await fleetDocs(env, orgs)) out.set(org, run.doc ? { findings: read(run.doc) } : { note: run.note ?? "no output" });
  return out;
}

/**
 * Known drift (wire/fleet/known-drift), with the kill rule of fleet-report/FR-12: an item is reported
 * when fleet's JSON for its org names the item's operation. Items with no operation, or on an org the
 * lock does not pin, are not reached and keep no output.
 */
export async function knownDriftLive(env: BenchEnv, orgs: readonly PinnedOrg[], items: ReadonlyArray<{ id: string; org: string; operation?: string }>): Promise<Map<string, TruthOutput>> {
  const docs = await fleetDocs(env, orgs.filter((org) => items.some((item) => item.org === org.org && item.operation)));
  const out = new Map<string, TruthOutput>();
  for (const item of items) {
    const run = docs.get(item.org);
    if (!run || !item.operation) continue;
    out.set(item.id, run.doc ? { caught: { [`${item.id}/reported`]: JSON.stringify(run.doc).includes(item.operation) } } : { note: run.note ?? "no output" });
  }
  return out;
}

/**
 * Release state (wire/fleet/release-state): fleet is right about an SDK when it reports
 * unreleased-changes on that SDK exactly when the label says its code changed since the last release.
 */
export async function releaseStateLive(env: BenchEnv, orgs: readonly PinnedOrg[], sdks: ReadonlyArray<{ id: string; org: string; label: string; state: string }>): Promise<Map<string, TruthOutput>> {
  const docs = await fleetDocs(env, orgs.filter((org) => sdks.some((sdk) => sdk.org === org.org)));
  const out = new Map<string, TruthOutput>();
  for (const sdk of sdks) {
    const run = docs.get(sdk.org);
    if (!run) continue;
    if (!run.doc) {
      out.set(sdk.id, { note: run.note ?? "no output" });
      continue;
    }
    const findings = ((run.doc as { findings?: Array<{ kind?: string; surfaces?: string[] }> }).findings ?? []).filter((finding) => /unreleased/.test(finding.kind ?? ""));
    const reported = findings.some((finding) => (finding.surfaces ?? []).includes(`sdk:${sdk.label}`));
    out.set(sdk.id, { caught: { [`${sdk.id}/reported`]: reported === (sdk.state === "unreleased-code-changes") } });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// audit of the hand-written Harbor SDKs with the reviewed adapters (wire/drift-matrix/plants#reviewed-audit)
// ------------------------------------------------------------------------------------------------

/**
 * The run drift-matrix/DM-03 makes for its reviewed side: audit of harbor-node and harbor_py with the
 * reviewed adapters on the hand scenarios, against the independent Harbor API (the criterion's own
 * helper, so the labels and the criterion read one flow). The findings come from the written report.
 * An audit that could not judge (exit 2) or wrote no report gives a note, never an empty finding list.
 */
export async function reviewedAuditLive(env: BenchEnv, caseId: string, read: (json: unknown) => TruthOutput["findings"]): Promise<Map<string, TruthOutput>> {
  const out = new Map<string, TruthOutput>();
  const dir = workDir(env, "reviewed");
  const subject = await resolveSubject({ kind: "tool" }, env);
  const ctx = createRunContext({ env, subject, scratch: join(dir, "run", "reviewed-audit"), deadline: Date.now() + 600_000, facts: [], factCache: new Map(), callTimeoutMs: 300_000 });
  try {
    const audit = await handAudit(ctx, "reviewed", {}, "truth");
    if (audit.stopped) out.set(caseId, { note: audit.stopped });
    else if (audit.report === undefined) out.set(caseId, { note: `audit exit ${audit.audit?.exit ?? "-"}, no report.json` });
    else out.set(caseId, { findings: read(audit.report) });
  } catch (error) {
    out.set(caseId, { note: `the reviewed audit did not run: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}` });
  } finally {
    await ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
  return out;
}
