import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const SCRIPT = resolve("scripts/cold-start-probe.mjs");
const TOKEN = "probe-secret-value-123456789";
const GENERATOR_COMMIT = "1".repeat(40);
const SPEC_SHA256 = "2".repeat(64);
const CONFIG_SHA256 = "3".repeat(64);
const LOCKFILE_SHA256 = "4".repeat(64);

type OracleKind = "independent" | "test-fixture";

interface Fixture {
  root: string;
  kitA: string;
  kitB: string;
  consumer: string;
  bundle: string;
  runInput: string;
}

interface ProbeRun {
  run_id: string;
  language: "typescript" | "python";
  started_at_utc: string;
  oracle: { base_url: string };
  [key: string]: unknown;
}

function makeFixture(kind: OracleKind = "test-fixture", language: "typescript" | "python" = "typescript"): Fixture {
  const root = mkdtempSync(join(tmpdir(), "lockstep-cold-probe-"));
  const kitA = join(root, "kit-a");
  const kitB = join(root, "kit-b");
  const consumer = join(root, "consumer");
  const bundle = join(root, "bundle");
  for (const path of [kitA, kitB, consumer, bundle]) mkdirSync(path);
  for (const kit of [kitA, kitB]) {
    writeFileSync(join(kit, "sdk.ts"), "export const language = 'typescript';\n");
    writeFileSync(join(kit, "sdk.py"), "language = 'python'\n");
    writeFileSync(join(kit, "empty.txt"), "");
  }
  const runInput = join(root, "run-input.json");
  writeFileSync(runInput, JSON.stringify({
    run_id: `probe-${kind}-${language}`,
    language,
    human_hints: 0,
    generator_commit: GENERATOR_COMMIT,
    spec_sha256: SPEC_SHA256,
    config_sha256: CONFIG_SHA256,
    lockfile_sha256: LOCKFILE_SHA256,
    oracle: {
      kind,
      base_url: kind === "independent" ? "https://sandbox.example.test/v1" : "http://127.0.0.1:43123",
    },
  }));
  return { root, kitA, kitB, consumer, bundle, runInput };
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

interface OwnedFixture extends Fixture {
  generatorRoot: string;
  spec: string;
  config: string;
  lockfile: string;
  generatorCommit: string;
}

let sharedOwnedGeneratorRoot: string | undefined;
let sharedCloneSource: string | undefined;

/** A git repository holding this checkout's tree. A clone is used as is. A
 * `git archive` export has no .git, so its tree is committed once into a temp
 * repository; provenance then binds that commit, as it binds HEAD in a clone. */
function cloneSource(): string {
  if (sharedCloneSource) return sharedCloneSource;
  const here = realpathSync(resolve("."));
  const top = spawnSync("git", ["-C", here, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (top.status === 0 && realpathSync(top.stdout.trim()) === here) {
    sharedCloneSource = here;
    return here;
  }
  const repo = join(mkdtempSync(join(tmpdir(), "lockstep-export-git-")), "checkout");
  const skipped = /(^|\/)(node_modules|dist|\.git)(\/|$)/;
  cpSync(here, repo, { recursive: true, filter: (path) => !skipped.test(relative(here, path)) });
  const git = (...args: string[]) => {
    const run = spawnSync("git", ["-C", repo, "-c", "user.name=lockstep-test", "-c", "user.email=test@lockstep.invalid", ...args], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(run.stderr || `git ${args.join(" ")} failed`);
  };
  git("init", "--quiet");
  git("add", "--all");
  git("commit", "--quiet", "--no-gpg-sign", "-m", "export");
  sharedCloneSource = repo;
  return repo;
}

/** A clean shared clone of this checkout with just enough of node_modules to
 * build and run the generator. Producer-owned prepare rebuilds dist/ inside it. */
function ownedGeneratorRoot(): string {
  if (sharedOwnedGeneratorRoot) return sharedOwnedGeneratorRoot;
  const root = mkdtempSync(join(tmpdir(), "lockstep-owned-generator-"));
  const generatorRoot = join(root, "generator");
  const cloned = spawnSync("git", ["clone", "--quiet", "--shared", cloneSource(), generatorRoot], { encoding: "utf8" });
  if (cloned.status !== 0) throw new Error(cloned.stderr || "failed to clone generator fixture");
  const modules = join(generatorRoot, "node_modules");
  mkdirSync(join(modules, "@types"), { recursive: true });
  mkdirSync(join(modules, ".pnpm"), { recursive: true });
  // web-tree-sitter: src/read imports its types and runtime (the grammar .wasm files ship in vendor/tree-sitter, part of the clone).
  // ajv is the generator's third dependency (the check engine's validator, DECISIONS 2026-11-25): the build
  // needs its types, and it needs its own four dependencies beside it. parse5 is the docs HTML reader's
  // dependency (DECISIONS 2026-12-01), with entities, its one dependency, beside it.
  for (const name of ["typescript", "yaml", "web-tree-sitter", "ajv", "parse5"] as const) {
    cpSync(realpathSync(resolve("node_modules", name)), join(modules, name), { recursive: true });
  }
  for (const name of ["fast-deep-equal", "fast-uri", "json-schema-traverse", "require-from-string", "entities"] as const) {
    cpSync(realpathSync(resolve("node_modules/.pnpm/node_modules", name)), join(modules, name), { recursive: true });
  }
  cpSync(realpathSync(resolve("node_modules/.pnpm/node_modules/undici-types")), join(modules, "undici-types"), { recursive: true });
  // @modelcontextprotocol/server is the generator's fourth dependency (campaign 2 PR 7, decision D2): the kit runtime's
  // MCP server builds against it and generation vendors its import closure, core and zod, into each kit.
  const mcp = dirname(realpathSync(resolve("node_modules/@modelcontextprotocol/server")));
  for (const name of ["server", "core"] as const) cpSync(realpathSync(join(mcp, name)), join(modules, "@modelcontextprotocol", name), { recursive: true });
  cpSync(realpathSync(join(mcp, "..", "zod")), join(modules, "zod"), { recursive: true });
  cpSync(realpathSync(resolve("node_modules/@types/node")), join(modules, "@types/node"), { recursive: true });
  cpSync(resolve("node_modules/.pnpm/lock.yaml"), join(modules, ".pnpm/lock.yaml"));
  sharedOwnedGeneratorRoot = generatorRoot;
  return generatorRoot;
}

function makeOwnedFixture(generatorRoot = ownedGeneratorRoot()): OwnedFixture {
  const root = mkdtempSync(join(tmpdir(), "lockstep-owned-probe-"));
  const commit = spawnSync("git", ["-C", generatorRoot, "rev-parse", "HEAD"], { encoding: "utf8" });
  if (commit.status !== 0) throw new Error(commit.stderr || "failed to resolve generator commit");
  const generatorCommit = commit.stdout.trim();
  const spec = join(generatorRoot, "examples/harbor/openapi.yaml");
  const config = join(generatorRoot, "examples/harbor/lockstep.yaml");
  const lockfile = join(generatorRoot, "pnpm-lock.yaml");
  const kitA = join(root, "kit-a");
  const kitB = join(root, "kit-b");
  const consumer = join(root, "consumer");
  const bundle = join(root, "bundle");
  for (const path of [kitA, kitB, consumer, bundle]) mkdirSync(path);
  const runInput = join(root, "run-input.json");
  writeFileSync(runInput, JSON.stringify({
    run_id: "probe-owned-typescript",
    language: "typescript",
    human_hints: 0,
    generator_commit: generatorCommit,
    spec_sha256: sha256(spec),
    config_sha256: sha256(config),
    lockfile_sha256: sha256(lockfile),
    oracle: { kind: "independent", base_url: "https://sandbox.example.test/v1" },
  }));
  return { root, generatorRoot, spec, config, lockfile, kitA, kitB, consumer, bundle, runInput, generatorCommit };
}

function runScript(args: string[], options: { input?: string; token?: string } = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    input: options.input,
    env: { ...process.env, PROBE_API_TOKEN: options.token ?? TOKEN },
  });
}

function prepare(fixture: Fixture, token = TOKEN) {
  return runScript([
    "prepare",
    "--kit-a", fixture.kitA,
    "--kit-b", fixture.kitB,
    "--consumer", fixture.consumer,
    "--out", fixture.bundle,
    "--run", fixture.runInput,
  ], { token });
}

function prepareOwned(fixture: OwnedFixture) {
  return runScript([
    "prepare",
    "--kit-a", fixture.kitA,
    "--kit-b", fixture.kitB,
    "--consumer", fixture.consumer,
    "--out", fixture.bundle,
    "--run", fixture.runInput,
    "--generator-root", fixture.generatorRoot,
    "--spec", fixture.spec,
    "--config", fixture.config,
  ]);
}

function readEvents(fixture: Fixture): Array<Record<string, unknown>> {
  return readFileSync(join(fixture.bundle, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function writeEvents(fixture: Fixture, events: Array<Record<string, unknown>>) {
  writeFileSync(join(fixture.bundle, "events.jsonl"), `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
}

/** secret-scan.txt never persists a scanned path, only its digest. */
function reportRef(root: string, path: string): string {
  return `${root}/sha256:${createHash("sha256").update(path).digest("hex")}`;
}

/** Verify bounds every event by the verifier clock, so synthetic probes must
 * have finished before verify runs. Move the prepare anchor back accordingly
 * and return the probe start the events should be stamped from. */
function rewindPreparedClock(fixture: Fixture, probeDurationMs: number): { run: ProbeRun; startedAtMs: number } {
  const runPath = join(fixture.bundle, "prepared-run.json");
  const run = JSON.parse(readFileSync(runPath, "utf8")) as ProbeRun;
  const startedAtMs = Date.now() - probeDurationMs - 100;
  run.started_at_utc = new Date(startedAtMs - 1_000).toISOString();
  writeFileSync(runPath, `${JSON.stringify(run, null, 2)}\n`);
  return { run, startedAtMs };
}

function writeSuccessfulEvidence(fixture: Fixture, elapsedMs = 42_000) {
  const { run, startedAtMs } = rewindPreparedClock(fixture, elapsedMs);
  const at = (elapsed: number) => new Date(startedAtMs + elapsed).toISOString();
  const common = (seq: number, stage: string, kind: string, elapsed_ms: number) => ({
    schema_version: 1,
    run_id: run.run_id,
    seq,
    stage,
    kind,
    runtime: run.language === "python" ? "python" : "node",
    at_utc: at(elapsed_ms),
    elapsed_ms,
  });
  const events = [
    { ...common(1, "setup", "file_read", 0), path: "README.md" },
    {
      ...common(2, "install", "command", 1_000),
      command_redacted: "pnpm install",
      exit_code: 0,
      stdout_redacted: "installed",
      stderr_redacted: "",
    },
    { ...common(3, "install", "stage_result", 10_000), status: "succeeded" },
    { ...common(4, "auth", "stage_result", 20_000), status: "succeeded" },
    {
      ...common(5, "call", "call_success", elapsedMs),
      method: "GET",
      http_status: 200,
      authenticated: true,
      parsed_json: true,
      oracle_url: run.oracle.base_url,
    },
  ];
  writeFileSync(join(fixture.bundle, "events.jsonl"), `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
  writeFileSync(join(fixture.consumer, "package.json"), "{\"private\":true}\n");
}

function writeFinding(fixture: Fixture, overrides: Record<string, unknown> = {}) {
  const run = JSON.parse(readFileSync(join(fixture.bundle, "prepared-run.json"), "utf8")) as ProbeRun & {
    oracle: { base_url: string };
  };
  writeFileSync(join(fixture.bundle, "findings.json"), `${JSON.stringify([{
    finding_id: "finding-1",
    run_id: run.run_id,
    observed_at_utc: run.started_at_utc,
    elapsed_ms: 1_000,
    stage: "install",
    category: "setup.context_and_path",
    surface: "typescript",
    severity: "workaround",
    intent: "install the generated kit",
    observed: "needed one retry",
    expected: "first command succeeds",
    command_redacted: "pnpm install",
    exit_code: 1,
    stdout_ref: "events.jsonl",
    stderr_ref: "events.jsonl",
    file_ref: "events.jsonl",
    oracle: run.oracle.base_url,
    suspected_generator_owner: "packaging template",
    affected_kits: ["typescript"],
    confidence: "high",
    status: "proposed",
    ...overrides,
  }])}\n`);
}

function writeTerminalEvidence(fixture: Fixture, terminal: "failure" | "timeout") {
  const { run, startedAtMs } = rewindPreparedClock(fixture, terminal === "failure" ? 2_000 : 900_000);
  const at = (elapsed: number) => new Date(startedAtMs + elapsed).toISOString();
  const runtime = run.language === "python" ? "python" : "node";
  const base = (seq: number, stage: string, kind: string, elapsed_ms: number) => ({
    schema_version: 1,
    run_id: run.run_id,
    seq,
    stage,
    kind,
    runtime,
    at_utc: at(elapsed_ms),
    elapsed_ms,
  });
  const events = [
    { ...base(1, "setup", "file_read", 0), path: "README.md" },
    {
      ...base(2, "install", "command", 1_000),
      command_redacted: "pnpm install",
      exit_code: terminal === "failure" ? 1 : 124,
      stdout_redacted: "",
      stderr_redacted: terminal === "failure" ? "install failed" : "timed out",
    },
    terminal === "failure"
      ? {
          ...base(3, "install", "failure", 2_000),
          finding_id: "finding-1",
          message_redacted: "install failed",
        }
      : { ...base(3, "install", "timeout", 900_000), timeout_ms: 900_000 },
  ];
  writeFileSync(join(fixture.bundle, "events.jsonl"), `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
  writeFileSync(join(fixture.consumer, "partial-install.txt"), "no generated edits\n");
  if (terminal === "failure") writeFinding(fixture);
}

function verify(fixture: Fixture, extraArgs: string[] = [], input = JSON.stringify({
  id: "personal-id-value",
  active: true,
  count: 7,
  nested: { email: "person@example.test" },
  rows: [{ value: "private" }],
  nullable: null,
}), token = TOKEN) {
  return runScript([
    "verify",
    "--bundle", fixture.bundle,
    "--kit-a", fixture.kitA,
    "--kit-b", fixture.kitB,
    "--consumer", fixture.consumer,
    ...extraArgs,
  ], { input, token });
}

describe("cold-start probe black box", () => {
  it("validates synthetic TypeScript and Python evidence without persisting response values or the token", () => {
    const fixture = makeFixture();
    const prepared = prepare(fixture);
    expect(prepared.status, prepared.stderr).toBe(0);
    const manifest = JSON.parse(readFileSync(join(fixture.bundle, "hash-manifest-a.json"), "utf8")) as Array<{
      path: string;
      kind: "directory" | "file" | "symlink";
      mode: number;
      bytes: number;
      sha256: string;
    }>;
    expect(manifest.map((entry) => entry.path)).toEqual(["empty.txt", "sdk.py", "sdk.ts"]);
    expect(manifest[0]).toMatchObject({
      path: "empty.txt",
      kind: "file",
      bytes: 0,
      sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    });
    expect(JSON.parse(readFileSync(join(fixture.bundle, "determinism.diff"), "utf8"))).toEqual([]);
    const preparedRun = JSON.parse(readFileSync(join(fixture.bundle, "prepared-run.json"), "utf8"));
    expect(preparedRun).toMatchObject({
      schema_version: 3,
      started_at_utc: expect.any(String),
      determinism_evidence: { mode: "caller_provided_trees" },
    });
    expect(preparedRun).not.toHaveProperty("probe_started_at_utc");
    expect(JSON.parse(readFileSync(join(fixture.bundle, "generation.json"), "utf8"))).toEqual({
      schema_version: 1,
      mode: "caller_provided_trees",
      limitation: "caller-provided kit trees; generator execution was not invoked or observed",
    });

    writeSuccessfulEvidence(fixture);
    const verified = verify(fixture);
    expect(verified.status, verified.stderr).toBe(0);
    expect(verified.stdout).toContain("EVIDENCE_VALIDATED_ONLY");
    expect(verified.stdout).toContain("real gate remains blocked");

    const finalRun = JSON.parse(readFileSync(join(fixture.bundle, "result.json"), "utf8"));
    expect(finalRun).toMatchObject({
      status: "EVIDENCE_VALIDATED_ONLY",
      probe_outcome: "reported_success",
      ok: false,
      qualifies_for_real_gate: false,
      mechanics_validated: true,
      generator_commit: GENERATOR_COMMIT,
      spec_sha256: SPEC_SHA256,
      config_sha256: CONFIG_SHA256,
      lockfile_sha256: LOCKFILE_SHA256,
      finding_count: 0,
      generation_mode: "caller_provided_trees",
      started_at_utc: expect.any(String),
      probe_started_at_utc: expect.any(String),
      tree_evidence: {
        comparison: "both kit trees and all scanned roots captured before and after the secret scan",
        temporal_attestation: false,
      },
      oracle_evidence: {
        kind: "test-fixture",
        base_url: "http://127.0.0.1:43123/",
        reported_call: {
          method: "GET",
          http_status: 200,
          authenticated: true,
          parsed_json: true,
        },
      },
      observations: {
        reported_under_15_minutes: true,
        reported_zero_human_hints: true,
        reported_auth_discovered: true,
        independent_oracle_configured: false,
        reported_read_only: true,
        reported_parsed_json: true,
        generator_execution_reported_by_prepare: false,
        current_trees_identical_at_verify: true,
        scanned_roots_stable_during_verify: true,
        configured_token_and_credential_patterns_absent: true,
      },
      real_gate: { status: "blocked_untrusted_attestation" },
    });
    expect(finalRun.real_gate.blockers).toContain("event_stream_is_caller_authored_and_unattested");
    expect(finalRun.real_gate.blockers).toContain("http_exchange_is_not_observed_by_this_validator");
    expect(finalRun.real_gate.blockers).toContain("generator_execution_is_not_invoked_or_observed");
    expect(finalRun.observations).not.toHaveProperty("generated_tree_unchanged_after_probe");
    expect(finalRun.observations).not.toHaveProperty("input_trees_identical");
    expect(finalRun).not.toHaveProperty("gates");
    expect(finalRun).not.toHaveProperty("result");
    expect(Date.parse(finalRun.probe_started_at_utc)).toBeGreaterThan(Date.parse(finalRun.started_at_utc));
    const redacted = readFileSync(join(fixture.bundle, "response.redacted.json"), "utf8");
    expect(redacted).toContain('"field_count": 6');
    expect(redacted).toContain('"value_shape": "string"');
    expect(redacted).toContain('"value_shape": "number"');
    expect(redacted).toContain('"value_shape": "boolean"');
    expect(redacted).toContain('"value_shape": "null"');
    for (const key of ["id", "active", "count", "nested", "email", "rows", "nullable", "value"]) {
      expect(redacted).not.toContain(`\"${key}\"`);
    }
    expect(redacted).not.toContain("personal-id-value");
    expect(redacted).not.toContain("person@example.test");
    expect(redacted).not.toContain("private");
    const allEvidence = [
      "prepared-run.json", "result.json", "generation.json", "events.jsonl", "commands.redacted.txt",
      "stdout.redacted.txt", "stderr.redacted.txt", "response.redacted.json", "hash-manifest-a.json",
      "hash-manifest-b.json", "determinism.diff", "secret-scan.txt",
    ].map((name) => readFileSync(join(fixture.bundle, name), "utf8")).join("\n");
    expect(allEvidence).not.toContain(TOKEN);
    expect(readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8")).toContain("NO_MATCHES");

    const pythonFixture = makeFixture("test-fixture", "python");
    expect(prepare(pythonFixture).status).toBe(0);
    writeSuccessfulEvidence(pythonFixture, 43_000);
    const pythonVerified = verify(pythonFixture);
    expect(pythonVerified.status, pythonVerified.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(pythonFixture.bundle, "result.json"), "utf8"))).toMatchObject({
      language: "python",
      status: "EVIDENCE_VALIDATED_ONLY",
      ok: false,
      qualifies_for_real_gate: false,
    });
  });

  it("refuses caller-provided trees for an independent oracle", () => {
    const fixture = makeFixture("independent");
    const refused = prepare(fixture);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("independent oracle preparation requires producer-owned generator execution");
  });

  it("recomputes provenance and runs two byte-identical Harbor generations before an independent probe", () => {
    const fixture = makeOwnedFixture();
    const staleDistArtifact = join(fixture.generatorRoot, "dist", "src", "STALE_DIST_PROBE.js");
    mkdirSync(join(fixture.generatorRoot, "dist", "src"), { recursive: true });
    writeFileSync(staleDistArtifact, "// leftover artifact a rebuild would not delete\n");
    const prepared = prepareOwned(fixture);
    expect(prepared.status, prepared.stderr).toBe(0);
    expect(existsSync(staleDistArtifact)).toBe(false);
    expect(prepared.stdout).toContain("byte-identical producer-owned generations");
    const generation = JSON.parse(readFileSync(join(fixture.bundle, "generation.json"), "utf8"));
    expect(generation).toMatchObject({
      schema_version: 1,
      mode: "producer_owned",
      generator_commit: fixture.generatorCommit,
      spec_sha256: sha256(fixture.spec),
      config_sha256: sha256(fixture.config),
      lockfile_sha256: sha256(fixture.lockfile),
      installed_lock_sha256: sha256(join(fixture.generatorRoot, "node_modules/.pnpm/lock.yaml")),
      installed_dependency_contents: "recorded_not_verified",
      checkout_clean_before: true,
      checkout_clean_after: true,
      inputs_unchanged_after_generation: true,
      steps: [
        { stage: "build_generator", exit_code: 0 },
        { stage: "generate_a", exit_code: 0 },
        { stage: "generate_b", exit_code: 0 },
      ],
    });
    expect(generation.installed_tree_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.parse(readFileSync(join(fixture.bundle, "determinism.diff"), "utf8"))).toEqual([]);
    expect(JSON.parse(readFileSync(join(fixture.bundle, "prepared-run.json"), "utf8"))).toMatchObject({
      schema_version: 3,
      determinism_evidence: { mode: "producer_owned" },
    });
    // sdk.ts re-exports the native module tree (design-pr6 D4); the client class is declared in sdk/client.ts.
    expect(readFileSync(join(fixture.kitA, "sdk.ts"), "utf8")).toContain("export * from \"./sdk/index.ts\"");
    expect(readFileSync(join(fixture.kitA, "sdk/client.ts"), "utf8")).toContain("export class HarborClient");

    writeSuccessfulEvidence(fixture);
    const generationPath = join(fixture.bundle, "generation.json");
    const originalGeneration = readFileSync(generationPath, "utf8");
    const withoutTreeHash = { ...generation };
    delete withoutTreeHash.installed_tree_sha256;
    writeFileSync(generationPath, `${JSON.stringify(withoutTreeHash, null, 2)}\n`);
    const rejected = verify(fixture);
    expect(rejected.status).not.toBe(0);
    expect(rejected.stderr).toContain("producer-owned provenance is incomplete or inconsistent");
    writeFileSync(generationPath, originalGeneration);

    const verified = verify(fixture);
    expect(verified.status, verified.stderr).toBe(0);
    const result = JSON.parse(readFileSync(join(fixture.bundle, "result.json"), "utf8"));
    expect(result).toMatchObject({
      status: "EVIDENCE_VALIDATED_ONLY",
      ok: false,
      qualifies_for_real_gate: false,
      mechanics_validated: true,
      generation_mode: "producer_owned",
      generator_commit: fixture.generatorCommit,
      observations: {
        independent_oracle_configured: true,
        generator_execution_reported_by_prepare: true,
        current_trees_identical_at_verify: true,
      },
      real_gate: { status: "blocked_untrusted_attestation" },
    });
    expect(result.real_gate.blockers).toContain("producer_owned_generation_evidence_is_unsigned");
    expect(result.real_gate.blockers).toContain("installed_dependency_contents_are_recorded_not_verified");
    expect(result.real_gate.blockers).toContain("provenance_hashes_are_unattested_inputs");
    expect(result.real_gate.blockers).not.toContain("generator_execution_is_not_invoked_or_observed");
    expect(result.limitations).toContain(
      "prepare reports that it invoked the generator twice from a clean checkout and recomputed input provenance; this validator cannot re-attest that from the bundle, and the evidence is not signed by a trusted runner",
    );
    expect(result.limitations).toContain(
      "prepare hashed the installed dependency tree it executed; those contents are recorded, not verified against lockfile registry integrity",
    );
  }, 60_000);

  it("fails producer-owned preparation on wrong provenance, a dirty checkout, or generator failure", () => {
    const wrongCommit = makeOwnedFixture();
    const wrongRun = JSON.parse(readFileSync(wrongCommit.runInput, "utf8"));
    writeFileSync(wrongCommit.runInput, JSON.stringify({ ...wrongRun, generator_commit: "f".repeat(40) }));
    const wrongCommitResult = prepareOwned(wrongCommit);
    expect(wrongCommitResult.status).not.toBe(0);
    expect(wrongCommitResult.stderr).toContain("generator_commit does not match the clean checkout HEAD");

    writeFileSync(wrongCommit.runInput, JSON.stringify({ ...wrongRun, lockfile_sha256: "f".repeat(64) }));
    const wrongLockfileResult = prepareOwned(wrongCommit);
    expect(wrongLockfileResult.status).not.toBe(0);
    expect(wrongLockfileResult.stderr).toContain("lockfile_sha256 does not match the generator checkout pnpm-lock.yaml");

    const failedGeneration = makeOwnedFixture();
    const invalidSpec = join(failedGeneration.root, "invalid-openapi.yaml");
    writeFileSync(invalidSpec, "openapi: [invalid\n");
    const failedRun = JSON.parse(readFileSync(failedGeneration.runInput, "utf8"));
    writeFileSync(failedGeneration.runInput, JSON.stringify({ ...failedRun, spec_sha256: sha256(invalidSpec) }));
    failedGeneration.spec = invalidSpec;
    const failedResult = prepareOwned(failedGeneration);
    expect(failedResult.status).not.toBe(0);
    // An unparsable spec is "cannot judge": lockstep exits 2 (docs/cli.md, Exit codes).
    expect(failedResult.stderr).toContain("generate_a failed with exit 2");
    expect(JSON.parse(readFileSync(join(failedGeneration.bundle, "generation.json"), "utf8"))).toMatchObject({
      mode: "producer_owned",
      installed_dependency_contents: "recorded_not_verified",
      checkout_clean_before: true,
      checkout_clean_after: null,
      inputs_unchanged_after_generation: null,
      steps: [
        { stage: "build_generator", exit_code: 0 },
        { stage: "generate_a", exit_code: 2 },
      ],
    });

    const externalRoot = mkdtempSync(join(tmpdir(), "lockstep-external-modules-"));
    const externalGenerator = join(externalRoot, "generator");
    const externalClone = spawnSync("git", ["clone", "--quiet", "--shared", cloneSource(), externalGenerator], { encoding: "utf8" });
    if (externalClone.status !== 0) throw new Error(externalClone.stderr || "failed to clone external modules fixture");
    // `node_modules/` in .gitignore matches directories only, so a link needs its own exclude.
    writeFileSync(join(externalGenerator, ".git/info/exclude"), "node_modules\n", { flag: "a" });
    symlinkSync(realpathSync(resolve("node_modules")), join(externalGenerator, "node_modules"), "dir");
    const externalModules = makeOwnedFixture(externalGenerator);
    const externalModulesResult = prepareOwned(externalModules);
    expect(externalModulesResult.status).not.toBe(0);
    expect(externalModulesResult.stderr).toContain("generator node_modules must be a real directory");

    const untracked = makeOwnedFixture();
    const untrackedPath = join(untracked.generatorRoot, "UNTRACKED_PROBE");
    writeFileSync(untrackedPath, "untracked mutation\n");
    const untrackedResult = prepareOwned(untracked);
    unlinkSync(untrackedPath);
    expect(untrackedResult.status).not.toBe(0);
    expect(untrackedResult.stderr).toContain("generator checkout has tracked, staged, or untracked changes");

    const dirty = makeOwnedFixture();
    const dirtyReadme = join(dirty.generatorRoot, "README.md");
    const originalReadme = readFileSync(dirtyReadme);
    writeFileSync(dirtyReadme, "tracked mutation\n");
    const dirtyResult = prepareOwned(dirty);
    writeFileSync(dirtyReadme, originalReadme);
    expect(dirtyResult.status).not.toBe(0);
    expect(dirtyResult.stderr).toContain("generator checkout has tracked, staged, or untracked changes");
  });

  it("rejects injected pass or gate claims in prepared run evidence", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const runPath = join(fixture.bundle, "prepared-run.json");
    const run = JSON.parse(readFileSync(runPath, "utf8"));
    writeFileSync(runPath, `${JSON.stringify({ ...run, ok: true, gates: { real: true } })}\n`);
    const result = verify(fixture);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("run input contains an unknown field");
  });

  it.each(["failure", "timeout"] as const)("finalizes a terminal %s without requiring a response", (terminal) => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeTerminalEvidence(fixture, terminal);
    const verified = verify(fixture, [], "");
    expect(verified.status, verified.stderr).toBe(0);
    expect(verified.stdout).toContain("EVIDENCE_VALIDATED_ONLY");
    expect(JSON.parse(readFileSync(join(fixture.bundle, "response.redacted.json"), "utf8"))).toEqual({ present: false });
    expect(readFileSync(join(fixture.bundle, "commands.redacted.txt"), "utf8")).toContain("pnpm install");
    expect(readFileSync(join(fixture.bundle, "stderr.redacted.txt"), "utf8")).toMatch(/failed|timed out/);
    expect(readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8")).toContain("NO_MATCHES");
    expect(JSON.parse(readFileSync(join(fixture.bundle, "result.json"), "utf8"))).toMatchObject({
      status: "EVIDENCE_VALIDATED_ONLY",
      probe_outcome: terminal === "failure" ? "reported_failure" : "reported_timeout",
      first_success_elapsed_ms: null,
      finding_count: terminal === "failure" ? 1 : 0,
      ok: false,
      qualifies_for_real_gate: false,
      mechanics_validated: true,
      real_gate: { status: "blocked_untrusted_attestation" },
    });
  });

  it("makes successful verification and corrected retries converge", () => {
    const repeated = makeFixture();
    expect(prepare(repeated).status).toBe(0);
    writeSuccessfulEvidence(repeated);
    expect(verify(repeated).status).toBe(0);
    const stableFiles = [
      "hash-manifest-a.json",
      "hash-manifest-b.json",
      "determinism.diff",
      "response.redacted.json",
      "commands.redacted.txt",
      "stdout.redacted.txt",
      "stderr.redacted.txt",
      "secret-scan.txt",
    ];
    const first = Object.fromEntries(stableFiles.map((name) => [name, readFileSync(join(repeated.bundle, name), "utf8")]));
    expect(verify(repeated).status).toBe(0);
    const second = Object.fromEntries(stableFiles.map((name) => [name, readFileSync(join(repeated.bundle, name), "utf8")]));
    expect(second).toEqual(first);
    expect(JSON.parse(readFileSync(join(repeated.bundle, "result.json"), "utf8"))).toMatchObject({
      mechanics_validated: true,
      observations: { current_trees_identical_at_verify: true },
    });

    writeFileSync(join(repeated.consumer, "leak-after-success.txt"), TOKEN);
    expect(verify(repeated).status).not.toBe(0);
    expect(JSON.parse(readFileSync(join(repeated.bundle, "response.redacted.json"), "utf8"))).toMatchObject({
      present: false,
      status: "NOT_RUN",
    });
    for (const name of ["commands.redacted.txt", "stdout.redacted.txt", "stderr.redacted.txt"]) {
      expect(readFileSync(join(repeated.bundle, name), "utf8")).toContain("NOT_RUN");
    }
    expect(JSON.parse(readFileSync(join(repeated.bundle, "hash-manifest-a.json"), "utf8"))).toEqual([]);
    expect(JSON.parse(readFileSync(join(repeated.bundle, "hash-manifest-b.json"), "utf8"))).toEqual([]);
    expect(JSON.parse(readFileSync(join(repeated.bundle, "determinism.diff"), "utf8"))).toEqual([]);
    unlinkSync(join(repeated.consumer, "leak-after-success.txt"));
    expect(verify(repeated).status).toBe(0);
    expect(JSON.parse(readFileSync(join(repeated.bundle, "response.redacted.json"), "utf8"))).toMatchObject({
      present: true,
    });

    const corrected = makeFixture();
    expect(prepare(corrected).status).toBe(0);
    writeSuccessfulEvidence(corrected);
    const leak = join(corrected.consumer, "leak.txt");
    writeFileSync(leak, TOKEN);
    expect(verify(corrected).status).not.toBe(0);
    expect(JSON.parse(readFileSync(join(corrected.bundle, "result.json"), "utf8"))).toMatchObject({ mechanics_validated: false });
    unlinkSync(leak);
    const retried = verify(corrected);
    expect(retried.status, retried.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(corrected.bundle, "result.json"), "utf8"))).toMatchObject({ mechanics_validated: true });
  });

  it("invalidates prior success before parsing mutable evidence", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    expect(verify(fixture).status).toBe(0);
    const eventsPath = join(fixture.bundle, "events.jsonl");
    const validEvents = readFileSync(eventsPath, "utf8");
    writeFileSync(eventsPath, "{}\n");
    writeFileSync(join(fixture.consumer, "leak.txt"), TOKEN);

    const rejected = verify(fixture);

    expect(rejected.status).not.toBe(0);
    expect(JSON.parse(readFileSync(join(fixture.bundle, "result.json"), "utf8"))).toMatchObject({
      status: "VERIFICATION_INCOMPLETE",
      ok: false,
      mechanics_validated: false,
    });
    expect(readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8")).toContain("NOT_RUN");
    expect(JSON.parse(readFileSync(join(fixture.bundle, "hash-manifest-a.json"), "utf8"))).toEqual([]);
    expect(JSON.parse(readFileSync(join(fixture.bundle, "hash-manifest-b.json"), "utf8"))).toEqual([]);
    expect(JSON.parse(readFileSync(join(fixture.bundle, "determinism.diff"), "utf8"))).toEqual([]);
    writeFileSync(eventsPath, validEvents);
    unlinkSync(join(fixture.consumer, "leak.txt"));
    expect(verify(fixture).status).toBe(0);
  });

  it("captures current kit trees after consuming the caller response", async () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const child = spawn(process.execPath, [
      SCRIPT,
      "verify",
      "--bundle", fixture.bundle,
      "--kit-a", fixture.kitA,
      "--kit-b", fixture.kitB,
      "--consumer", fixture.consumer,
    ], {
      env: { ...process.env, PROBE_API_TOKEN: TOKEN },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 300));
    writeFileSync(join(fixture.kitA, "sdk.ts"), "changed while stdin was held open\n");
    child.stdin.end("{}\n");
    const status = await new Promise<number | null>((resolveClose, reject) => {
      child.once("error", reject);
      child.once("close", resolveClose);
    });

    expect(status, stderr).not.toBe(0);
    expect(stderr).toContain("current kit trees differ");
    expect(JSON.parse(readFileSync(join(fixture.bundle, "result.json"), "utf8"))).toMatchObject({
      mechanics_validated: false,
      observations: { current_trees_identical_at_verify: false },
    });
  });

  it("binds event runtime to language and call URLs to the configured base path", () => {
    for (const mutation of ["runtime", "oracle", "query"] as const) {
      const fixture = makeFixture();
      expect(prepare(fixture).status).toBe(0);
      writeSuccessfulEvidence(fixture);
      const eventPath = join(fixture.bundle, "events.jsonl");
      const events = readFileSync(eventPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
      if (mutation === "runtime") events[1].runtime = "python";
      else if (mutation === "oracle") events.at(-1).oracle_url = "https://sandbox.example.test/v10/resources";
      else events.at(-1).oracle_url = "https://sandbox.example.test/v1/resources?api_key=customer-secret";
      writeFileSync(eventPath, `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
      const result = verify(fixture);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(/runtime must be node|outside the configured base path/);
    }
  });

  it("reports added, removed, and changed files between generations", () => {
    const cases = [
      ["added", (fixture: Fixture) => writeFileSync(join(fixture.kitB, "added.txt"), "new")],
      ["removed", (fixture: Fixture) => writeFileSync(join(fixture.kitA, "only-a.txt"), "old")],
      ["changed", (fixture: Fixture) => writeFileSync(join(fixture.kitB, "sdk.ts"), "changed\n")],
    ] as const;
    for (const [change, mutate] of cases) {
      const fixture = makeFixture();
      mutate(fixture);
      const result = prepare(fixture);
      expect(result.status).not.toBe(0);
      expect(JSON.parse(readFileSync(join(fixture.bundle, "determinism.diff"), "utf8"))).toContainEqual(
        expect.objectContaining({ change }),
      );
    }
  });

  it("recomputes both current kit trees instead of trusting forged derived artifacts", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    for (const name of ["hash-manifest-a.json", "hash-manifest-b.json", "determinism.diff"]) {
      writeFileSync(join(fixture.bundle, name), "[]\n");
    }
    writeFileSync(join(fixture.kitA, "sdk.ts"), "agent hand edit\n");
    const result = verify(fixture);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("current kit trees differ");
    expect(JSON.parse(readFileSync(join(fixture.bundle, "hash-manifest-a.json"), "utf8"))).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "sdk.ts" })]),
    );
    expect(JSON.parse(readFileSync(join(fixture.bundle, "determinism.diff"), "utf8"))).toContainEqual({
      path: "sdk.ts",
      change: "changed",
    });
    const finalResult = JSON.parse(readFileSync(join(fixture.bundle, "result.json"), "utf8"));
    expect(finalResult).toMatchObject({
      ok: false,
      qualifies_for_real_gate: false,
      mechanics_validated: false,
      observations: { current_trees_identical_at_verify: false },
      real_gate: { status: "blocked_untrusted_attestation" },
    });
    expect(finalResult.observations).not.toHaveProperty("generated_tree_unchanged_after_probe");
    expect(finalResult.observations).not.toHaveProperty("input_trees_identical");
  });

  it("rejects unsafe roots and non-empty output before preparing evidence", () => {
    const nonEmpty = makeFixture();
    writeFileSync(join(nonEmpty.bundle, "keep.txt"), "do not overwrite");
    const outputResult = prepare(nonEmpty);
    expect(outputResult.status).not.toBe(0);
    expect(outputResult.stderr).toContain("output directory must be empty");
    expect(readFileSync(join(nonEmpty.bundle, "keep.txt"), "utf8")).toBe("do not overwrite");

    const nonFreshConsumer = makeFixture();
    writeFileSync(join(nonFreshConsumer.consumer, "existing.txt"), "not fresh");
    const consumerResult = prepare(nonFreshConsumer);
    expect(consumerResult.status).not.toBe(0);
    expect(consumerResult.stderr).toContain("consumer directory must be fresh and empty");

    const symlinked = makeFixture();
    const link = join(symlinked.root, "kit-link");
    symlinkSync(symlinked.kitA, link);
    const unsafe = runScript([
      "prepare", "--kit-a", link, "--kit-b", symlinked.kitB, "--consumer", symlinked.consumer,
      "--out", symlinked.bundle, "--run", symlinked.runInput,
    ]);
    expect(unsafe.status).not.toBe(0);
    expect(unsafe.stderr).toContain("must not be a symlink");
  });

  it("scans real pnpm and Python virtualenv install trees without following their symlinks", () => {
    const fixture = makeFixture();
    for (const kit of [fixture.kitA, fixture.kitB]) {
      writeFileSync(join(kit, "package.json"), JSON.stringify({
        name: "lockstep-probe-kit",
        version: "1.0.0",
        type: "module",
        bin: { probe: "bin.mjs" },
      }));
      writeFileSync(join(kit, "bin.mjs"), "#!/usr/bin/env node\n");
    }
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const packed = spawnSync("pnpm", ["pack", "--pack-destination", fixture.root], {
      cwd: fixture.kitA,
      encoding: "utf8",
    });
    expect(packed.status, packed.stderr).toBe(0);
    const tarball = join(fixture.root, "lockstep-probe-kit-1.0.0.tgz");
    const installed = spawnSync("pnpm", ["add", "--offline", "--ignore-scripts", tarball], {
      cwd: fixture.consumer,
      encoding: "utf8",
    });
    expect(installed.status, installed.stderr).toBe(0);
    const virtualenv = spawnSync("python3", ["-m", "venv", "--without-pip", join(fixture.consumer, ".venv")], {
      encoding: "utf8",
    });
    expect(virtualenv.status, virtualenv.stderr).toBe(0);
    // Installed package sources carry upstream attribution, as undici's do.
    writeFileSync(
      join(fixture.consumer, "node_modules", "lockstep-probe-kit", "vendor.js"),
      "// maintainer: maintainer@example.test\n",
    );

    const verified = verify(fixture);

    expect(verified.status, verified.stderr).toBe(0);
    const report = readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8");
    expect(report).toContain("NO_MATCHES");
    expect(report).toMatch(/SCANNED: \d+ entries, including [1-9]\d* symlink entries and [1-9]\d* consumer dependency entries; [1-9]\d* external venv interpreter targets read/);
  });

  it("scans installed-consumer package links and recognizes nested dependency metadata", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const modules = join(fixture.consumer, "node_modules");
    const metadata = join(fixture.consumer, ".venv", "lib", "python3.9", "site-packages", "vendor-1.0.dist-info");
    const nestedPackage = join(fixture.consumer, "workspace", "node_modules", "vendor");
    mkdirSync(modules);
    mkdirSync(metadata, { recursive: true });
    mkdirSync(nestedPackage, { recursive: true });
    writeFileSync(join(metadata, "METADATA"), "Maintainer-email: vendor@example.test\n");
    writeFileSync(join(metadata, "RECORD"), [
      "vendor.py,sha256=placeholder,1",
      "vendor-1.0.dist-info/METADATA,sha256=placeholder,1",
      "vendor-1.0.dist-info/RECORD,,",
      "",
    ].join("\n"));
    writeFileSync(join(metadata, "..", "vendor.py"), "# vendor@example.test\n");
    writeFileSync(join(nestedPackage, "package.json"), "{\"author\":\"vendor@example.test\"}\n");
    symlinkSync(fixture.kitA, join(modules, "harbor"), "dir");

    const verified = verify(fixture);
    expect(verified.status, verified.stderr).toBe(0);
    expect(readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8")).toMatch(
      /SCANNED: \d+ entries, including 1 symlink entries and 13 consumer dependency entries; 0 external venv interpreter targets read/,
    );
  });

  it("rejects dependency directory symlinks that escape every declared scan root", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const installed = join(fixture.root, "installed-package");
    const modules = join(fixture.consumer, "node_modules");
    mkdirSync(installed);
    mkdirSync(modules);
    writeFileSync(join(installed, "sdk.ts"), "export const installed = true;\n");
    symlinkSync(installed, join(modules, "harbor"), "dir");

    const verified = verify(fixture);
    expect(verified.status).not.toBe(0);
    expect(verified.stderr).toContain("consumer symlink target escapes declared scan roots");
    expect(JSON.parse(readFileSync(join(fixture.bundle, "result.json"), "utf8"))).toMatchObject({
      status: "VERIFICATION_INCOMPLETE",
      mechanics_validated: false,
    });
  });

  it("fails when a consumer symlink name contains the configured token, without persisting it", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    symlinkSync(join(fixture.kitA, "sdk.ts"), join(fixture.consumer, TOKEN));

    const verified = verify(fixture);
    expect(verified.status).not.toBe(0);
    expect(verified.stderr).toContain("secret scan failed");
    const scanReport = readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8");
    expect(scanReport).toContain(`${reportRef("consumer", TOKEN)}: exact in path`);
    expect(scanReport).not.toContain(TOKEN);
  });

  it("rejects non-runtime regular-file symlinks outside the declared scan roots", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const externalFile = join(fixture.root, "external-runtime");
    writeFileSync(externalFile, TOKEN);
    symlinkSync(externalFile, join(fixture.consumer, "runtime-link"));

    const verified = verify(fixture);
    expect(verified.status).not.toBe(0);
    expect(verified.stderr).toContain("consumer symlink target escapes declared scan roots");
  });

  it("scans external venv runtime target content, including the 3.14 interpreter alias", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const externalFile = join(fixture.root, "python-runtime");
    const bin = join(fixture.consumer, ".venv", "bin");
    mkdirSync(bin, { recursive: true });
    // Real interpreter binaries carry upstream maintainer emails.
    writeFileSync(externalFile, "#!/bin/sh\n# maintainer: guido@python.org\nexec /usr/bin/true\n");
    symlinkSync(externalFile, join(bin, "python3.14"));
    symlinkSync("python3.14", join(bin, "\u{1D70B}thon"));

    const verified = verify(fixture);
    expect(verified.status, verified.stderr).toBe(0);
    expect(readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8")).toContain(
      "2 external venv interpreter targets read",
    );
  });

  it.each([
    ["key pattern", "sk-abcdefghijklmnopqrstuvwxyz0123\n", "openai-style-key"],
    ["configured token", TOKEN, "exact"],
  ])("fails on a %s inside an external venv runtime target", (_name, content, detector) => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const externalFile = join(fixture.root, "python-runtime");
    const bin = join(fixture.consumer, ".venv", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(externalFile, content);
    symlinkSync(externalFile, join(bin, "python3"));

    const verified = verify(fixture);
    expect(verified.status).not.toBe(0);
    expect(verified.stderr).toContain("secret scan failed");
    expect(readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8")).toContain(
      `${reportRef("consumer", ".venv/bin/python3")}: ${detector} in link-target`,
    );
  });

  it("rejects an external directory disguised as a venv runtime link", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const externalDirectory = join(fixture.root, "runtime-directory");
    const bin = join(fixture.consumer, ".venv", "bin");
    mkdirSync(externalDirectory);
    mkdirSync(bin, { recursive: true });
    symlinkSync(externalDirectory, join(bin, "python3"), "dir");

    const verified = verify(fixture);
    expect(verified.status).not.toBe(0);
    expect(verified.stderr).toContain("consumer symlink target escapes declared scan roots");
  });

  it("still fails on the configured token inside an installed dependency tree", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const modules = join(fixture.consumer, "node_modules");
    mkdirSync(modules);
    writeFileSync(join(modules, "leak.txt"), TOKEN);

    const verified = verify(fixture);
    expect(verified.status).not.toBe(0);
    expect(verified.stderr).toContain("secret scan failed");
    expect(readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8")).toContain(
      `${reportRef("consumer", "node_modules/leak.txt")}: exact in content`,
    );
  });

  it("exempts vendor emails inside installed node_modules source files", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const undici = join(fixture.consumer, "node_modules", "undici", "lib");
    mkdirSync(undici, { recursive: true });
    writeFileSync(join(undici, "agent.js"), "// maintainer: vendor@example.test\nmodule.exports = {};\n");

    const verified = verify(fixture);
    expect(verified.status, verified.stderr).toBe(0);
  });

  it("exempts upstream emails in a kit's vendored MCP server package, and nothing else in the kit", () => {
    const vendor = (kit: string) => join(kit, "agent", "runtime", "node_modules", "zod");
    const vendored = makeFixture();
    for (const kit of [vendored.kitA, vendored.kitB]) {
      mkdirSync(vendor(kit), { recursive: true });
      writeFileSync(join(vendor(kit), "package.json"), '{"name":"zod","author":"Maintainer <maintainer@acme.com>"}\n');
    }
    const accepted = prepare(vendored);
    expect(accepted.status, accepted.stderr).toBe(0);

    const outside = makeFixture();
    for (const kit of [outside.kitA, outside.kitB]) {
      mkdirSync(join(kit, "agent", "table"), { recursive: true });
      writeFileSync(join(kit, "agent", "table", "index.json"), '{"contact":"maintainer@acme.com"}\n');
    }
    const refused = prepare(outside);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("prepared trees contain the configured token or a credential pattern");

    const leaked = makeFixture();
    for (const kit of [leaked.kitA, leaked.kitB]) {
      mkdirSync(vendor(kit), { recursive: true });
      writeFileSync(join(vendor(kit), "index.js"), 'const t = "ghp_0123456789abcdefghijklmnop";\n');
    }
    const keyRefused = prepare(leaked);
    expect(keyRefused.status).not.toBe(0);
    expect(keyRefused.stderr).toContain("prepared trees contain the configured token or a credential pattern");
  });

  it("still fails on key patterns inside node_modules source files", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const undici = join(fixture.consumer, "node_modules", "undici", "lib");
    mkdirSync(undici, { recursive: true });
    writeFileSync(join(undici, "leak.js"), 'const t = "ghp_0123456789abcdefghijklmnop";\n');

    const verified = verify(fixture);
    expect(verified.status).not.toBe(0);
    expect(readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8")).toContain(
      `${reportRef("consumer", "node_modules/undici/lib/leak.js")}: github-token in content`,
    );
  });

  it("does not exempt caller emails in ordinary dependency files outside node_modules", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const packages = join(fixture.consumer, ".venv", "lib", "python3.9", "site-packages", "vendor");
    mkdirSync(packages, { recursive: true });
    writeFileSync(join(packages, "log.txt"), "caller@acme.com\n");

    const verified = verify(fixture);
    expect(verified.status).not.toBe(0);
    expect(readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8")).toContain(
      `${reportRef("consumer", ".venv/lib/python3.9/site-packages/vendor/log.txt")}: email-address in content`,
    );
  });

  it("does not trust a canonical-looking RECORD to exempt paths outside site-packages", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const metadata = join(fixture.consumer, ".venv", "lib", "python3.9", "site-packages", "fake.dist-info");
    mkdirSync(metadata, { recursive: true });
    writeFileSync(join(fixture.consumer, "caller.txt"), "caller@acme.com\n");
    writeFileSync(join(metadata, "RECORD"), "../../../../caller.txt,sha256=placeholder,1\n");

    const verified = verify(fixture);
    expect(verified.status).not.toBe(0);
    expect(readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8")).toContain(
      `${reportRef("consumer", "caller.txt")}: email-address in content`,
    );
  });

  it("tolerates reserved example-domain emails but not a real address beside them", () => {
    const reserved = makeFixture();
    writeFileSync(join(reserved.kitA, "README.md"), "Contact support@example.com or ops@api.example\n");
    writeFileSync(join(reserved.kitB, "README.md"), "Contact support@example.com or ops@api.example\n");
    expect(prepare(reserved).status).toBe(0);
    writeSuccessfulEvidence(reserved);
    const accepted = verify(reserved);
    expect(accepted.status, accepted.stderr).toBe(0);

    const mixed = makeFixture();
    expect(prepare(mixed).status).toBe(0);
    writeSuccessfulEvidence(mixed);
    writeFileSync(join(mixed.consumer, "notes.txt"), "support@example.com and person@acme.com\n");
    const rejected = verify(mixed);
    expect(rejected.status).not.toBe(0);
    expect(readFileSync(join(mixed.bundle, "secret-scan.txt"), "utf8")).toContain(
      `${reportRef("consumer", "notes.txt")}: email-address in content`,
    );
  });

  it("hashes link payloads and entry modes without traversing escaping or cyclic targets", () => {
    const cases = [
      ["retargeted symlink", "client-link", (fixture: Fixture) => {
        for (const kit of [fixture.kitA, fixture.kitB]) symlinkSync("sdk.ts", join(kit, "client-link"));
        expect(prepare(fixture).status).toBe(0);
        unlinkSync(join(fixture.kitA, "client-link"));
        symlinkSync("sdk.py", join(fixture.kitA, "client-link"));
      }],
      ["link replaced by a regular file", "client-link", (fixture: Fixture) => {
        for (const kit of [fixture.kitA, fixture.kitB]) symlinkSync("sdk.ts", join(kit, "client-link"));
        expect(prepare(fixture).status).toBe(0);
        unlinkSync(join(fixture.kitA, "client-link"));
        writeFileSync(join(fixture.kitA, "client-link"), "sdk.ts");
      }],
      ["file mode changed", "sdk.ts", (fixture: Fixture) => {
        expect(prepare(fixture).status).toBe(0);
        chmodSync(join(fixture.kitA, "sdk.ts"), 0o600);
      }],
    ] as const;
    for (const [_name, path, mutate] of cases) {
      const fixture = makeFixture();
      mutate(fixture);
      writeSuccessfulEvidence(fixture);
      const result = verify(fixture);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("current kit trees differ");
      expect(JSON.parse(readFileSync(join(fixture.bundle, "determinism.diff"), "utf8"))).toContainEqual({
        path,
        change: "changed",
      });
    }

    const safeCycle = makeFixture();
    for (const kit of [safeCycle.kitA, safeCycle.kitB]) {
      symlinkSync("cycle-b", join(kit, "cycle-a"));
      symlinkSync("cycle-a", join(kit, "cycle-b"));
      symlinkSync("../../outside", join(kit, "escaping-link"));
    }
    expect(prepare(safeCycle).status).toBe(0);
    writeSuccessfulEvidence(safeCycle);
    expect(verify(safeCycle).status).toBe(0);
  });

  it("fails closed on invalid run, event, and finding structures and at exactly 15 minutes", () => {
    const invalidRun = makeFixture();
    writeFileSync(invalidRun.runInput, JSON.stringify({
      run_id: "bad-run",
      language: "go",
      human_hints: 1,
      generator_commit: "not-a-commit",
      spec_sha256: SPEC_SHA256,
      config_sha256: CONFIG_SHA256,
      oracle: { kind: "independent", base_url: "http://not-secure.test" },
    }));
    expect(prepare(invalidRun).status).not.toBe(0);

    const oldSchema = makeFixture();
    expect(prepare(oldSchema).status).toBe(0);
    const oldSchemaPath = join(oldSchema.bundle, "prepared-run.json");
    const oldSchemaRun = JSON.parse(readFileSync(oldSchemaPath, "utf8"));
    writeFileSync(oldSchemaPath, `${JSON.stringify({ ...oldSchemaRun, schema_version: 1 })}\n`);
    const oldSchemaResult = verify(oldSchema);
    expect(oldSchemaResult.status).not.toBe(0);
    expect(oldSchemaResult.stderr).toContain("schema_version must be 3; re-run prepare");

    const invalidEvent = makeFixture();
    expect(prepare(invalidEvent).status).toBe(0);
    const invalidEventRun = JSON.parse(readFileSync(join(invalidEvent.bundle, "prepared-run.json"), "utf8")) as ProbeRun;
    writeFileSync(join(invalidEvent.bundle, "events.jsonl"), `${JSON.stringify({
      schema_version: 1,
      run_id: invalidEventRun.run_id,
      seq: 2,
      stage: "setup",
      kind: "file_read",
      runtime: "node",
      at_utc: invalidEventRun.started_at_utc,
      elapsed_ms: 0,
      path: "README.md",
    })}\n`);
    const invalidEventResult = verify(invalidEvent);
    expect(invalidEventResult.status).not.toBe(0);
    expect(invalidEventResult.stderr).toContain("contiguous seq 1");

    const predatedClock = makeFixture();
    expect(prepare(predatedClock).status).toBe(0);
    writeSuccessfulEvidence(predatedClock);
    const predatedRun = JSON.parse(readFileSync(join(predatedClock.bundle, "prepared-run.json"), "utf8")) as ProbeRun;
    const predatedEvents = readEvents(predatedClock);
    const beforePrepare = Date.parse(predatedRun.started_at_utc) - 10_000;
    for (const event of predatedEvents) {
      event.at_utc = new Date(beforePrepare + Number(event.elapsed_ms)).toISOString();
    }
    writeEvents(predatedClock, predatedEvents);
    const predatedResult = verify(predatedClock);
    expect(predatedResult.status).not.toBe(0);
    expect(predatedResult.stderr).toContain("cannot start before the evidence bundle was prepared");

    const laggingClock = makeFixture();
    expect(prepare(laggingClock).status).toBe(0);
    writeSuccessfulEvidence(laggingClock);
    const laggingRun = JSON.parse(readFileSync(join(laggingClock.bundle, "prepared-run.json"), "utf8")) as ProbeRun;
    const laggingEvents = readEvents(laggingClock);
    const laggingStart = Date.parse(laggingRun.started_at_utc) - 1_000;
    for (const event of laggingEvents) {
      event.at_utc = new Date(laggingStart + Number(event.elapsed_ms)).toISOString();
    }
    writeEvents(laggingClock, laggingEvents);
    const laggingResult = verify(laggingClock);
    expect(laggingResult.status, laggingResult.stderr).toBe(0);

    const futureClock = makeFixture();
    expect(prepare(futureClock).status).toBe(0);
    writeSuccessfulEvidence(futureClock);
    const futureEvents = readEvents(futureClock);
    const futureStart = Date.now() + 10_000;
    for (const event of futureEvents) {
      event.at_utc = new Date(futureStart + Number(event.elapsed_ms)).toISOString();
    }
    writeEvents(futureClock, futureEvents);
    const futureResult = verify(futureClock);
    expect(futureResult.status).not.toBe(0);
    expect(futureResult.stderr).toContain("too far in the future");

    const regressingClock = makeFixture();
    expect(prepare(regressingClock).status).toBe(0);
    writeSuccessfulEvidence(regressingClock);
    const regressingEvents = readEvents(regressingClock);
    const firstRegressingEvent = regressingEvents[0];
    const secondRegressingEvent = regressingEvents[1];
    if (!firstRegressingEvent || !secondRegressingEvent) throw new Error("expected at least two events");
    secondRegressingEvent.at_utc = new Date(Date.parse(String(firstRegressingEvent.at_utc)) - 1).toISOString();
    writeEvents(regressingClock, regressingEvents);
    const regressingResult = verify(regressingClock);
    expect(regressingResult.status).not.toBe(0);
    expect(regressingResult.stderr).toContain("non-monotonic at_utc");

    const aheadClock = makeFixture();
    expect(prepare(aheadClock).status).toBe(0);
    writeSuccessfulEvidence(aheadClock);
    const aheadEvents = readEvents(aheadClock);
    for (const event of aheadEvents) {
      event.at_utc = new Date(Date.parse(String(event.at_utc)) + 3_000).toISOString();
    }
    writeEvents(aheadClock, aheadEvents);
    const aheadResult = verify(aheadClock);
    expect(aheadResult.status, aheadResult.stderr).toBe(0);

    const prematureTimeout = makeFixture();
    expect(prepare(prematureTimeout).status).toBe(0);
    writeTerminalEvidence(prematureTimeout, "timeout");
    const prematureEvents = readEvents(prematureTimeout);
    const prematureStart = prematureEvents[0];
    const prematureTimeoutEvent = prematureEvents[2];
    if (!prematureStart || !prematureTimeoutEvent) throw new Error("expected timeout event");
    prematureTimeoutEvent.elapsed_ms = 1_001;
    prematureTimeoutEvent.at_utc = new Date(Date.parse(String(prematureStart.at_utc)) + 1_001).toISOString();
    writeEvents(prematureTimeout, prematureEvents);
    const prematureResult = verify(prematureTimeout);
    expect(prematureResult.status).not.toBe(0);
    expect(prematureResult.stderr).toContain("invalid timeout");

    const invalidFinding = makeFixture();
    expect(prepare(invalidFinding).status).toBe(0);
    writeSuccessfulEvidence(invalidFinding);
    writeFileSync(join(invalidFinding.bundle, "findings.json"), "[{\"finding_id\":\"incomplete\"}]\n");
    const findingResult = verify(invalidFinding);
    expect(findingResult.status).not.toBe(0);
    expect(findingResult.stderr).toContain("wrong run_id");

    const timedOut = makeFixture();
    expect(prepare(timedOut).status).toBe(0);
    writeSuccessfulEvidence(timedOut, 900_000);
    const timeoutResult = verify(timedOut);
    expect(timeoutResult.status, timeoutResult.stderr).toBe(0);
    expect(timeoutResult.stdout).toContain("EVIDENCE_VALIDATED_ONLY");
    expect(JSON.parse(readFileSync(join(timedOut.bundle, "result.json"), "utf8"))).toMatchObject({
      ok: false,
      qualifies_for_real_gate: false,
      observations: { reported_under_15_minutes: false },
      real_gate: { status: "blocked_untrusted_attestation" },
    });
  });

  it("rejects oversized structured event and response inputs before parsing them", () => {
    const oversizedEvents = makeFixture();
    expect(prepare(oversizedEvents).status).toBe(0);
    writeFileSync(join(oversizedEvents.bundle, "events.jsonl"), "x".repeat((1024 * 1024) + 1));
    const eventsResult = verify(oversizedEvents);
    expect(eventsResult.status).not.toBe(0);
    expect(eventsResult.stderr).toContain("events.jsonl exceeds the 1048576-byte limit");
    expect(JSON.parse(readFileSync(join(oversizedEvents.bundle, "result.json"), "utf8"))).toMatchObject({
      status: "VERIFICATION_INCOMPLETE",
      mechanics_validated: false,
    });

    const oversizedResponse = makeFixture();
    expect(prepare(oversizedResponse).status).toBe(0);
    writeSuccessfulEvidence(oversizedResponse);
    const responseResult = verify(oversizedResponse, [], JSON.stringify("x".repeat(1024 * 1024)));
    expect(responseResult.status).not.toBe(0);
    expect(responseResult.stderr).toContain("stdin response exceeds the 1048576-byte limit");
    expect(JSON.parse(readFileSync(join(oversizedResponse.bundle, "response.redacted.json"), "utf8"))).toMatchObject({
      present: false,
      status: "NOT_RUN",
    });
  });

  it("retains proposed findings but rejects mutable status, wrong severity, and unsafe or missing refs", () => {
    const valid = makeFixture();
    expect(prepare(valid).status).toBe(0);
    writeSuccessfulEvidence(valid);
    writeFinding(valid);
    const validResult = verify(valid);
    expect(validResult.status, validResult.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(valid.bundle, "result.json"), "utf8"))).toMatchObject({ finding_count: 1 });

    for (const overrides of [
      { status: "accepted" },
      { severity: "high" },
      { oracle: "independent" },
      { stdout_ref: "../outside.txt" },
      { file_ref: "missing.json" },
    ]) {
      const fixture = makeFixture();
      expect(prepare(fixture).status).toBe(0);
      writeSuccessfulEvidence(fixture);
      writeFinding(fixture, overrides);
      const result = verify(fixture);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(
        /status must remain proposed|invalid severity|exact configured oracle base URL|safe relative bundle path|must exist inside/,
      );
    }
  });

  it("requires unique failure and retry links to unique structured findings", () => {
    const missing = makeFixture();
    expect(prepare(missing).status).toBe(0);
    writeTerminalEvidence(missing, "failure");
    writeFileSync(join(missing.bundle, "findings.json"), "[]\n");
    const missingResult = verify(missing, [], "");
    expect(missingResult.status).not.toBe(0);
    expect(missingResult.stderr).toContain("references a missing finding_id");

    const duplicateLink = makeFixture();
    expect(prepare(duplicateLink).status).toBe(0);
    writeTerminalEvidence(duplicateLink, "failure");
    const path = join(duplicateLink.bundle, "events.jsonl");
    const events = readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    const failure = events.at(-1);
    failure.seq = 4;
    events.splice(2, 0, {
      ...failure,
      seq: 3,
      kind: "retry",
      elapsed_ms: 1_500,
      at_utc: new Date(Date.parse(failure.at_utc) - 500).toISOString(),
      reason_redacted: "retrying install",
      message_redacted: undefined,
    });
    writeFileSync(path, `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
    const duplicateLinkResult = verify(duplicateLink, [], "");
    expect(duplicateLinkResult.status).not.toBe(0);
    expect(duplicateLinkResult.stderr).toContain("must be unique per event");

    const duplicateFinding = makeFixture();
    expect(prepare(duplicateFinding).status).toBe(0);
    writeTerminalEvidence(duplicateFinding, "failure");
    const findingsPath = join(duplicateFinding.bundle, "findings.json");
    const findings = JSON.parse(readFileSync(findingsPath, "utf8"));
    writeFileSync(findingsPath, `${JSON.stringify([findings[0], findings[0]])}\n`);
    const duplicateFindingResult = verify(duplicateFinding, [], "");
    expect(duplicateFindingResult.status).not.toBe(0);
    expect(duplicateFindingResult.stderr).toContain("duplicates finding_id");
  });

  it.each([
    ["exact token in bundle", "bundle", TOKEN],
    ["base64 token in kit", "kit", Buffer.from(TOKEN).toString("base64")],
    ["hex token in consumer", "consumer", Buffer.from(TOKEN).toString("hex")],
    ["known secret pattern", "consumer", "ghp_1234567890abcdefghijklmnop"],
    ["email-shaped personal data", "consumer", "person@acme.com"],
  ])("fails the secret scan for %s", (_name, target, leaked) => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const root = target === "bundle" ? fixture.bundle : target === "kit" ? fixture.kitA : fixture.consumer;
    writeFileSync(join(root, "leak.txt"), leaked);
    const result = verify(fixture);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("secret scan failed");
    expect(readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8")).toContain("FAIL");
    expect(JSON.parse(readFileSync(join(fixture.bundle, "result.json"), "utf8"))).toMatchObject({
      ok: false,
      qualifies_for_real_gate: false,
      mechanics_validated: false,
      observations: { configured_token_and_credential_patterns_absent: false },
    });
  });

  it("detects configured tokens split across scan chunks", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const prefix = Buffer.alloc((64 * 1024) - 5, "x");
    writeFileSync(join(fixture.consumer, "chunked.bin"), Buffer.concat([prefix, Buffer.from(TOKEN)]));

    const rejected = verify(fixture);

    expect(rejected.status).not.toBe(0);
    expect(readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8")).toContain("exact in content");
  });

  it("scans regular-file names without persisting a token-bearing path", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    writeFileSync(join(fixture.consumer, TOKEN), "safe contents\n");

    const result = verify(fixture);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("secret scan failed");
    const report = readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8");
    expect(report).toContain("exact in path");
    expect(report).not.toContain(TOKEN);
    expect(readFileSync(join(fixture.bundle, "result.json"), "utf8")).not.toContain(TOKEN);
  });

  it("scans caller-overwritable derived outputs before replacing them", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    writeFileSync(join(fixture.bundle, "hash-manifest-a.json"), TOKEN);

    const rejected = verify(fixture);

    expect(rejected.status).not.toBe(0);
    expect(rejected.stderr).toContain("secret scan failed");
    expect(readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8")).toContain("exact in content");
    expect(readFileSync(join(fixture.bundle, "result.json"), "utf8")).not.toContain(TOKEN);
  });

  it("omits caller metadata from the result when the secret scan fails", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const runPath = join(fixture.bundle, "prepared-run.json");
    const run = JSON.parse(readFileSync(runPath, "utf8"));
    run.run_id = TOKEN;
    writeFileSync(runPath, `${JSON.stringify(run)}\n`);
    const eventsPath = join(fixture.bundle, "events.jsonl");
    const events = readFileSync(eventsPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    for (const event of events) event.run_id = TOKEN;
    writeFileSync(eventsPath, `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);

    const rejected = verify(fixture);

    expect(rejected.status).not.toBe(0);
    expect(rejected.stderr).not.toContain(TOKEN);
    expect(readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8")).not.toContain(TOKEN);
    const result = readFileSync(join(fixture.bundle, "result.json"), "utf8");
    expect(result).not.toContain(TOKEN);
    expect(JSON.parse(result)).toMatchObject({
      mechanics_validated: false,
      observations: { configured_token_and_credential_patterns_absent: false },
    });
  });

  it("detects a form-encoded configured token that URL encoding leaves untouched", () => {
    const quotedToken = "probe-secret-'quote-123456789";
    const formEncoded = new URLSearchParams([["t", quotedToken]]).toString().slice(2);
    expect(formEncoded).toContain("%27");
    expect(encodeURIComponent(quotedToken)).not.toContain("%27");
    const fixture = makeFixture();
    expect(prepare(fixture, quotedToken).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    writeFileSync(join(fixture.consumer, "form-post.log"), `body=t=${formEncoded}\n`);

    const rejected = verify(fixture, [], "{}", quotedToken);

    expect(rejected.status).not.toBe(0);
    expect(readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8")).toContain("form-urlencoded in content");
  });

  it("detects a long JWT that crosses a 64 KiB scan chunk boundary", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const jwt = `eyJ${"a".repeat(500)}.${"b".repeat(500)}.${"c".repeat(500)}`;
    const prefix = "x".repeat((64 * 1024) - 401);
    writeFileSync(join(fixture.consumer, "big.log"), `${prefix} ${jwt}\n`);

    const rejected = verify(fixture);

    expect(rejected.status).not.toBe(0);
    expect(readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8")).toContain("jwt in content");
  });

  it("detects a JSON-escaped configured token but permits installed package email metadata", () => {
    const escapedToken = "probe-secret-\"quoted\\value-123456789";
    const escaped = makeFixture();
    expect(prepare(escaped, escapedToken).status).toBe(0);
    writeSuccessfulEvidence(escaped);
    writeFileSync(join(escaped.consumer, "escaped.json"), JSON.stringify({ value: escapedToken }));
    const rejected = verify(escaped, [], "{}", escapedToken);
    expect(rejected.status).not.toBe(0);
    expect(readFileSync(join(escaped.bundle, "secret-scan.txt"), "utf8")).toContain("json-escaped in content");

    const email = makeFixture();
    expect(prepare(email).status).toBe(0);
    writeSuccessfulEvidence(email);
    const vendor = join(email.consumer, "node_modules", "vendor");
    mkdirSync(vendor, { recursive: true });
    writeFileSync(join(vendor, "package.json"), JSON.stringify({ name: "vendor", author: "vendor@example.test" }));
    const accepted = verify(email);
    expect(accepted.status, accepted.stderr).toBe(0);
    expect(readFileSync(join(email.bundle, "secret-scan.txt"), "utf8")).toContain("NO_MATCHES");
  });
});
