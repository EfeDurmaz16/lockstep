import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  corpusDatasetEvidence,
  corpusMembersSha256,
  corpusPolicySha256,
  loadCorpusRegistry,
  sha256Bytes,
  type CorpusDatasetEvidence,
  type CorpusGate,
} from "./corpus-registry.js";
import { corpusInputFilePath, loadCorpusLock, readCorpusInput } from "./corpus-lock.js";
import { loadCorpusPolicyLock } from "./corpus-policy.js";
import { selectCorpusSpecs, type CorpusShard } from "./corpus-shard.js";

interface CorpusCheckObservation {
  name: string;
  ok: boolean;
  claims: { id: string; title: string; ok: boolean; detail: string }[];
  durationMs: number;
  /** Set when the child never produced a verdict: crash, timeout, or unparseable output. */
  error?: string;
}

export interface CorpusCheckResult extends CorpusCheckObservation {
  id: string;
  gate: CorpusGate;
  inputSha256: string;
}

export interface CorpusCheckReport {
  dataset: CorpusDatasetEvidence;
  lock: { path: string; sha256: string; inputSetSha256: string };
  scope: {
    mode: "full" | "partial" | "shard";
    selector?: string;
    shard?: CorpusShard;
    selectedIds: string[];
    membersSha256: string;
    policySha256: string;
    approvedPolicySha256: string;
    policyLockSha256: string;
  };
  results: CorpusCheckResult[];
  missing: string[];
  changed: { id: string; expected: string; actual: string }[];
  selected: number;
  attempted: number;
  clean: number;
  required: number;
  requiredClean: number;
  quarantined: number;
  /** Failing claim title -> spec count, worst first. */
  claimFailures: { title: string; count: number }[];
}

export interface CorpusCheckOptions {
  jobs?: number;
  timeoutMs?: number;
  /** Substring filter on spec names. */
  only?: string;
  /** Stable SHA-256(id) shard. Cannot be combined with `only`. */
  shard?: CorpusShard;
  /** Override the spawned CLI entry, used by tests. */
  cliPath?: string;
  /** Repository root. Manifest file entries are relative to this directory. */
  root?: string;
  /** Content lock that binds every admitted input byte. */
  lockPath?: string;
  /** Separately reviewed lock that binds required and quarantined rows. */
  policyPath?: string;
}

export interface CorpusChildIsolation {
  home: string;
  temp: string;
  cache: string;
}

const SAFE_CORPUS_ENV = ["PATH", "SystemRoot", "WINDIR", "PATHEXT", "LANG", "LC_ALL", "LC_CTYPE"] as const;

export function credentialFreeCorpusEnv(
  source: NodeJS.ProcessEnv = process.env,
  isolation?: CorpusChildIsolation,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of SAFE_CORPUS_ENV) {
    if (source[key] !== undefined) env[key] = source[key];
  }
  if (isolation) {
    env.HOME = isolation.home;
    env.USERPROFILE = isolation.home;
    env.TMPDIR = isolation.temp;
    env.TMP = isolation.temp;
    env.TEMP = isolation.temp;
    env.XDG_CACHE_HOME = isolation.cache;
    env.npm_config_cache = isolation.cache;
    env.UV_CACHE_DIR = isolation.cache;
    env.PYTHONPYCACHEPREFIX = isolation.cache;
  }
  env.CI = "true";
  env.LOCKSTEP_DISABLE_ENV_FILE = "1";
  env.PYTHONDONTWRITEBYTECODE = "1";
  env.PYTHONNOUSERSITE = "1";
  env.PYTHONPATH = "";
  return env;
}

function verdictError(error: string): { ok: false; claims: []; error: string } {
  return { ok: false, claims: [], error };
}

/** The four rows a corpus record holds per document, read off a lockstep.check/v3 verdict by the party a failing finding blames. */
const CLAIM_ROWS: ReadonlyArray<{ id: string; title: string; blames: readonly string[] }> = [
  { id: "1", title: "generated SDKs match the spec on the wire", blames: ["sdk"] },
  { id: "2", title: "the generated CLI matches the spec on the wire", blames: ["cli"] },
  { id: "3", title: "the generated MCP server matches the spec on the wire", blames: ["mcp"] },
  { id: "4", title: "no other finding fails the run (docs, API, kit load)", blames: [] },
];

/**
 * Reads the one JSON document `lockstep check --json` prints (schema lockstep.check/v3) and the
 * child's exit code. A verdict that cannot be read, that disagrees with its own exit code, or that
 * could not judge is an error, never a pass.
 */
export function parseCorpusCheckVerdict(out: string, code: number | null): {
  ok: boolean;
  claims: CorpusCheckObservation["claims"];
  error?: string;
} {
  let value: unknown;
  try {
    value = JSON.parse(out);
  } catch {
    return verdictError("check stdout was not exactly one JSON verdict");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return verdictError("check verdict must be an object");
  const parsed = value as Record<string, unknown>;
  if (parsed.schema !== "lockstep.check/v3") return verdictError(`check verdict schema must be lockstep.check/v3, got ${JSON.stringify(parsed.schema) ?? "nothing"}`);
  if (parsed.result !== "pass" && parsed.result !== "fail" && parsed.result !== "cannot-judge") return verdictError("check verdict result must be pass, fail or cannot-judge");
  if (typeof parsed.ok !== "boolean") return verdictError("check verdict ok must be boolean");
  if (parsed.ok !== (parsed.result === "pass")) return verdictError("check verdict ok disagreed with its result");
  if (!Array.isArray(parsed.findings)) return verdictError("check verdict findings must be an array");
  if (!Array.isArray(parsed.gating) || parsed.gating.some((entry) => typeof entry !== "string")) return verdictError("check verdict gating must be an array of fingerprints");
  const coverage = parsed.coverage;
  if (!coverage || typeof coverage !== "object" || Array.isArray(coverage)) return verdictError("check verdict coverage must be an object");
  const omitted = (coverage as Record<string, unknown>).omitted;
  if (typeof omitted !== "number" || !Number.isInteger(omitted) || omitted < 0) return verdictError("check verdict coverage.omitted must be a count");
  const expectedCode = parsed.result === "pass" ? 0 : parsed.result === "fail" ? 1 : 2;
  if (code !== expectedCode) return verdictError(`check exit ${code ?? "null"} disagreed with verdict ${parsed.result}`);
  if (parsed.result === "cannot-judge") return verdictError(`check could not judge: ${typeof parsed.cannotJudge === "string" ? parsed.cannotJudge : "no reason given"}`);

  const gating = new Set(parsed.gating as string[]);
  const failing: Array<{ code: string; blame: string; claim: string }> = [];
  for (const [index, entry] of parsed.findings.entries()) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return verdictError(`finding ${index} must be an object`);
    const finding = entry as Record<string, unknown>;
    if (typeof finding.fingerprint !== "string" || typeof finding.code !== "string" || typeof finding.blame !== "string" || typeof finding.claim !== "string") return verdictError(`finding ${index} has invalid fields`);
    if (gating.has(finding.fingerprint)) failing.push({ code: finding.code, blame: finding.blame, claim: finding.claim });
  }
  if (failing.length !== gating.size) return verdictError("check verdict gating names a finding the verdict does not hold");
  if ((parsed.result === "fail") !== (failing.length > 0)) return verdictError("check verdict result disagreed with its failing findings");
  const named = new Set(CLAIM_ROWS.flatMap((row) => row.blames));
  const claims = CLAIM_ROWS.map((row) => {
    const mine = failing.filter((finding) => (row.blames.length > 0 ? row.blames.includes(finding.blame) : !named.has(finding.blame)));
    const first = mine[0];
    return { id: row.id, title: row.title, ok: mine.length === 0, detail: first ? `${mine.length} failing finding${mine.length === 1 ? "" : "s"}, first ${first.code}: ${first.claim.slice(0, 200)}` : "no failing finding" };
  });
  return {
    ok: parsed.result === "pass" && omitted === 0,
    claims,
    error: omitted > 0 ? `${omitted} omitted operations` : undefined,
  };
}

/** Each spec runs `lockstep check --json` in its own child process: a
 *  pathological spec can crash, hang, or leak without taking the sweep down. */
function checkOne(
  name: string,
  file: string,
  cliPath: string,
  timeoutMs: number,
  cwd: string,
  isolationRoot: string,
): Promise<CorpusCheckObservation> {
  return new Promise((done) => {
    const started = Date.now();
    const childRoot = mkdtempSync(join(isolationRoot, "child-"));
    // Home and cache are per run, not per child: a per-child home hides the uv
    // managed Python install from every child and pays for a fresh interpreter
    // download on each of them. Both live under the run root, so neither can see
    // the operator's real dotfiles or credentials.
    const isolation: CorpusChildIsolation = {
      home: join(isolationRoot, "home"),
      temp: join(childRoot, "tmp"),
      cache: join(isolationRoot, "cache"),
    };
    for (const directory of Object.values(isolation)) mkdirSync(directory, { recursive: true });
    const child = spawn(process.execPath, [cliPath, "check", file, "--json"], {
      stdio: ["ignore", "pipe", "pipe"],
      env: credentialFreeCorpusEnv(process.env, isolation),
      cwd,
    });
    let out = "";
    let err = "";
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (result: CorpusCheckObservation): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      rmSync(childRoot, { recursive: true, force: true });
      done(result);
    };
    // Decode across chunk boundaries: a per-chunk toString() splits a multi-byte
    // character into two replacement characters and corrupts the recorded verdict.
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { out += chunk; });
    child.stderr.on("data", (chunk: string) => { err += chunk; });
    timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (error) => {
      finish({ name, ok: false, claims: [], durationMs: Date.now() - started, error: error.message });
    });
    child.on("close", (code, signal) => {
      const durationMs = Date.now() - started;
      if (signal) {
        finish({ name, ok: false, claims: [], durationMs, error: `killed after ${Math.round(timeoutMs / 1000)}s` });
        return;
      }
      if (!out.trim()) {
        const tail = (err || out).trim().split("\n").slice(-3).join(" ");
        finish({ name, ok: false, claims: [], durationMs, error: tail || `exited ${code} with no verdict` });
        return;
      }
      const parsed = parseCorpusCheckVerdict(out.trim(), code);
      finish({ name, ...parsed, durationMs });
    });
  });
}

/** Run the four-claims check across every manifest spec present on disk.
 *  Missing or changed locked inputs fail the authoritative gate. */
export async function checkCorpusManifest(manifestPath: string, options: CorpusCheckOptions = {}): Promise<CorpusCheckReport> {
  if (options.only && options.shard) throw new Error("corpus check cannot combine --only with --shard");
  const registry = loadCorpusRegistry(manifestPath, options);
  if (!options.lockPath) throw new Error("corpus check requires a content lock");
  if (!options.policyPath) throw new Error("corpus check requires a policy lock");
  const locked = loadCorpusLock(registry, options.lockPath);
  const policy = loadCorpusPolicyLock(registry, options.policyPath);
  const expected = new Map(locked.lock.entries.map((entry) => [entry.id, entry]));
  const cliPath = options.cliPath ?? join(fileURLToPath(new URL(".", import.meta.url)), "cli.js");
  const jobs = Number.isFinite(options.jobs) && (options.jobs as number) >= 1 ? Math.floor(options.jobs as number) : 4;
  const timeoutMs = Number.isFinite(options.timeoutMs) && (options.timeoutMs as number) > 0 ? (options.timeoutMs as number) : 600_000;
  const queue = options.shard
    ? selectCorpusSpecs(registry.specs, options.shard)
    : registry.specs.filter((spec) => !options.only || spec.name.includes(options.only) || spec.id.includes(options.only));
  const missing: string[] = [];
  const changed: CorpusCheckReport["changed"] = [];
  const runnable = queue.filter((spec) => {
    const entry = expected.get(spec.id);
    if (entry && existsSync(corpusInputFilePath(registry, spec, entry))) return true;
    missing.push(spec.id);
    return false;
  });
  const results: CorpusCheckResult[] = [];
  let next = 0;
  const isolationRoot = mkdtempSync(join(tmpdir(), "lockstep-corpus-run-"));
  for (const shared of ["cache", "home"]) mkdirSync(join(isolationRoot, shared), { recursive: true });
  const worker = async () => {
    for (;;) {
      const spec = runnable[next];
      next += 1;
      if (!spec) return;
      const expectedEntry = expected.get(spec.id);
      if (!expectedEntry) {
        changed.push({ id: spec.id, expected: "missing", actual: "unbound" });
        continue;
      }
      const file = corpusInputFilePath(registry, spec, expectedEntry);
      const before = readCorpusInput(registry, spec, expectedEntry, `corpus input ${spec.id}`);
      const inputSha256 = sha256Bytes(before);
      if (expectedEntry.rawSha256 !== inputSha256) {
        changed.push({ id: spec.id, expected: expectedEntry.rawSha256, actual: inputSha256 });
        continue;
      }
      const result = await checkOne(spec.name, file, cliPath, timeoutMs, registry.root, isolationRoot);
      let afterSha256: string | undefined;
      let afterError: string | undefined;
      try {
        afterSha256 = sha256Bytes(readCorpusInput(registry, spec, expectedEntry, `corpus input ${spec.id}`));
      } catch (error) {
        afterError = error instanceof Error ? error.message : String(error);
      }
      const stableResult = afterSha256 === inputSha256
        ? result
        : {
            ...result,
            ok: false,
            error: afterError
              ? `input became unreadable while the check child was running: ${afterError}`
              : "input changed while the check child was running",
          };
      if (afterSha256 !== inputSha256) {
        changed.push({ id: spec.id, expected: inputSha256, actual: afterSha256 ?? "missing-or-unsafe" });
      }
      results.push({
        ...stableResult,
        id: spec.id,
        gate: spec.gates.localConformance,
        inputSha256,
      });
      process.stderr.write(`${stableResult.ok ? "ok  " : "FAIL"} ${spec.name} (${Math.round(stableResult.durationMs / 1000)}s)\n`);
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(jobs, runnable.length) }, worker));
  } finally {
    rmSync(isolationRoot, { recursive: true, force: true });
  }
  const order = new Map(queue.map((spec, index) => [spec.id, index]));
  results.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  const clean = results.filter((row) => row.ok).length;
  const required = queue.filter((row) => row.gates.localConformance === "required").length;
  const requiredClean = results.filter((row) => row.gate === "required" && row.ok).length;
  const failCounts = new Map<string, number>();
  for (const row of results) {
    if (row.error) failCounts.set("no verdict", (failCounts.get("no verdict") ?? 0) + 1);
    for (const claim of row.claims) {
      if (!claim.ok) failCounts.set(claim.title, (failCounts.get(claim.title) ?? 0) + 1);
    }
  }
  const claimFailures = [...failCounts.entries()]
    .map(([title, count]) => ({ title, count }))
    .sort((a, b) => b.count - a.count);
  return {
    dataset: corpusDatasetEvidence(registry),
    lock: { path: options.lockPath, sha256: sha256Bytes(locked.text), inputSetSha256: locked.lock.inputSetSha256 },
    scope: {
      mode: options.shard ? "shard" : options.only ? "partial" : "full",
      selector: options.only,
      shard: options.shard,
      selectedIds: queue.map((spec) => spec.id),
      membersSha256: corpusMembersSha256(queue.map((spec) => spec.id)),
      policySha256: corpusPolicySha256(registry, "localConformance"),
      approvedPolicySha256: policy.lock.stages.localConformance.sha256,
      policyLockSha256: policy.sha256,
    },
    results,
    missing,
    changed,
    selected: queue.length,
    attempted: results.length,
    clean,
    required,
    requiredClean,
    quarantined: queue.length - required,
    claimFailures,
  };
}

export function formatCorpusCheck(report: CorpusCheckReport): string {
  const lines = [
    `CORPUS CHECK ${report.dataset.dataset}`,
    `  declared ${report.dataset.declared}  unique ${report.dataset.unique}  aliases ${report.dataset.aliasCount}`,
    `  attempted ${report.attempted}  clean ${report.clean}  required ${report.requiredClean}/${report.required}  quarantined ${report.quarantined}  missing ${report.missing.length}`,
  ];
  if (report.changed.length) lines.push(`  ✗ content lock mismatch: ${report.changed.length} specs`);
  if (report.selected === 0) lines.push("  ✗ selector matched no specs");
  for (const failure of report.claimFailures) lines.push(`  ✗ ${failure.title}: ${failure.count} specs`);
  for (const row of report.results.filter((r) => !r.ok)) {
    const cause = row.error ?? row.claims.find((c) => !c.ok)?.detail.split("\n")[0] ?? "?";
    lines.push(`  ${row.gate === "quarantine" ? "QFAIL" : "FAIL"} ${row.name}: ${cause}`);
  }
  return `${lines.join("\n")}\n`;
}
