import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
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
  prepared_at_utc: string;
  started_at_utc?: string;
  oracle: { base_url: string };
  [key: string]: unknown;
}

function actorStart(run: ProbeRun): string {
  return new Date(Date.parse(run.prepared_at_utc) + 1_000).toISOString();
}

function makeFixture(kind: OracleKind = "independent", language: "typescript" | "python" = "typescript"): Fixture {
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

function runScript(args: string[], options: { input?: string; token?: string } = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    input: options.input,
    env: { ...process.env, PROBE_API_TOKEN: options.token ?? TOKEN },
  });
}

function prepare(fixture: Fixture) {
  return runScript([
    "prepare",
    "--kit-a", fixture.kitA,
    "--kit-b", fixture.kitB,
    "--consumer", fixture.consumer,
    "--out", fixture.bundle,
    "--run", fixture.runInput,
  ]);
}

function readEvents(fixture: Fixture): Array<Record<string, unknown>> {
  return readFileSync(join(fixture.bundle, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function writeSuccessfulEvidence(fixture: Fixture, elapsedMs = 42_000) {
  const runPath = join(fixture.bundle, "run.json");
  const run = JSON.parse(readFileSync(runPath, "utf8")) as ProbeRun;
  const startedAtMs = Date.now() - elapsedMs - 100;
  run.prepared_at_utc = new Date(startedAtMs - 1_000).toISOString();
  writeFileSync(runPath, `${JSON.stringify(run, null, 2)}\n`);
  const startedAt = new Date(startedAtMs).toISOString();
  const at = (elapsed: number) => new Date(Date.parse(startedAt) + elapsed).toISOString();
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
  const run = JSON.parse(readFileSync(join(fixture.bundle, "run.json"), "utf8")) as ProbeRun & {
    oracle: { base_url: string };
  };
  writeFileSync(join(fixture.bundle, "findings.json"), `${JSON.stringify([{
    finding_id: "finding-1",
    run_id: run.run_id,
    observed_at_utc: readEvents(fixture)[0]?.at_utc ?? actorStart(run),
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
  const runPath = join(fixture.bundle, "run.json");
  const run = JSON.parse(readFileSync(runPath, "utf8")) as ProbeRun;
  const terminalElapsed = terminal === "failure" ? 2_000 : 900_000;
  const startedAtMs = Date.now() - terminalElapsed - 100;
  run.prepared_at_utc = new Date(startedAtMs - 1_000).toISOString();
  writeFileSync(runPath, `${JSON.stringify(run, null, 2)}\n`);
  const startedAt = new Date(startedAtMs).toISOString();
  const at = (elapsed: number) => new Date(Date.parse(startedAt) + elapsed).toISOString();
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
})) {
  return runScript([
    "verify",
    "--bundle", fixture.bundle,
    "--kit", fixture.kitA,
    "--consumer", fixture.consumer,
    ...extraArgs,
  ], { input });
}

describe("cold-start probe black box", () => {
  it("validates synthetic TypeScript and Python evidence without persisting response values or the token", () => {
    const fixture = makeFixture();
    const prepared = prepare(fixture);
    expect(prepared.status, prepared.stderr).toBe(0);
    const manifest = JSON.parse(readFileSync(join(fixture.bundle, "hash-manifest-a.json"), "utf8")) as Array<{
      path: string;
      bytes: number;
      sha256: string;
    }>;
    expect(manifest.map((entry) => entry.path)).toEqual(["empty.txt", "sdk.py", "sdk.ts"]);
    expect(manifest[0]).toEqual({
      path: "empty.txt",
      bytes: 0,
      sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    });
    expect(JSON.parse(readFileSync(join(fixture.bundle, "determinism.diff"), "utf8"))).toEqual([]);
    expect(JSON.parse(readFileSync(join(fixture.bundle, "run.json"), "utf8"))).toMatchObject({
      prepared_at_utc: expect.any(String),
    });
    expect(JSON.parse(readFileSync(join(fixture.bundle, "run.json"), "utf8"))).not.toHaveProperty("started_at_utc");

    writeSuccessfulEvidence(fixture);
    const verified = verify(fixture);
    expect(verified.status, verified.stderr).toBe(0);
    expect(verified.stdout).toContain("EVIDENCE_VALIDATED_ONLY");
    expect(verified.stdout).toContain("real gate remains blocked");

    const finalRun = JSON.parse(readFileSync(join(fixture.bundle, "run.json"), "utf8"));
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
      prepared_at_utc: expect.any(String),
      started_at_utc: expect.any(String),
      determinism_evidence: {
        comparison: "two_separately_generated_input_trees",
      },
      oracle_evidence: {
        kind: "independent",
        base_url: "https://sandbox.example.test/v1",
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
        fresh_consumer_observed_by_prepare: true,
        generated_tree_unchanged_after_probe: true,
        reported_auth_discovered: true,
        independent_oracle_configured: true,
        reported_read_only: true,
        reported_parsed_json: true,
        input_trees_identical: true,
        configured_token_and_known_patterns_absent_from_scanned_content: true,
      },
      real_gate: { status: "blocked_untrusted_attestation" },
    });
    expect(finalRun.real_gate.blockers).toContain("event_stream_is_caller_authored_and_unattested");
    expect(finalRun.real_gate.blockers).toContain("http_exchange_is_not_observed_by_this_validator");
    expect(finalRun).not.toHaveProperty("gates");
    expect(finalRun).not.toHaveProperty("result");
    expect(Date.parse(finalRun.started_at_utc)).toBeGreaterThan(Date.parse(finalRun.prepared_at_utc));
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
      "run.json", "events.jsonl", "commands.redacted.txt", "stdout.redacted.txt", "stderr.redacted.txt",
      "response.redacted.json", "hash-manifest-a.json", "hash-manifest-b.json", "hash-manifest-post.json",
      "determinism.diff", "kit-integrity.diff", "secret-scan.txt",
    ].map((name) => readFileSync(join(fixture.bundle, name), "utf8")).join("\n");
    expect(allEvidence).not.toContain(TOKEN);
    expect(readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8")).toContain("NO_MATCHES");

    const pythonFixture = makeFixture("independent", "python");
    expect(prepare(pythonFixture).status).toBe(0);
    writeSuccessfulEvidence(pythonFixture, 43_000);
    const pythonVerified = verify(pythonFixture);
    expect(pythonVerified.status, pythonVerified.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(pythonFixture.bundle, "run.json"), "utf8"))).toMatchObject({
      language: "python",
      status: "EVIDENCE_VALIDATED_ONLY",
      ok: false,
      qualifies_for_real_gate: false,
    });
  });

  it("keeps independent and fixture observations equally unable to claim the real gate", () => {
    const fixture = makeFixture("test-fixture");
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const verified = verify(fixture);
    expect(verified.status, verified.stderr).toBe(0);
    expect(verified.stdout).toContain("EVIDENCE_VALIDATED_ONLY");
    expect(JSON.parse(readFileSync(join(fixture.bundle, "run.json"), "utf8"))).toMatchObject({
      status: "EVIDENCE_VALIDATED_ONLY",
      ok: false,
      qualifies_for_real_gate: false,
      observations: { independent_oracle_configured: false },
      real_gate: { status: "blocked_untrusted_attestation" },
    });
  });

  it("rejects injected pass or gate claims in prepared run evidence", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const runPath = join(fixture.bundle, "run.json");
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
    expect(JSON.parse(readFileSync(join(fixture.bundle, "run.json"), "utf8"))).toMatchObject({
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

  it("detects any generated-kit mutation after the agent starts", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    writeFileSync(join(fixture.kitA, "sdk.ts"), "agent hand edit\n");
    const result = verify(fixture);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("generated tree changed");
    expect(JSON.parse(readFileSync(join(fixture.bundle, "hash-manifest-post.json"), "utf8"))).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "sdk.ts" })]),
    );
    expect(JSON.parse(readFileSync(join(fixture.bundle, "kit-integrity.diff"), "utf8"))).toContainEqual({
      path: "sdk.ts",
      change: "changed",
    });
    expect(JSON.parse(readFileSync(join(fixture.bundle, "run.json"), "utf8"))).toMatchObject({
      ok: false,
      qualifies_for_real_gate: false,
      mechanics_validated: false,
      observations: { generated_tree_unchanged_after_probe: false },
      real_gate: { status: "blocked_untrusted_attestation" },
    });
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
      /NO_MATCHES: \d+ entries scanned, including 1 symlink metadata entries and 5 dependency entries; 0 external venv runtime target contents scanned/,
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
  });

  it("fails when a consumer symlink path or target contains the configured token, without persisting it", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    symlinkSync(join(fixture.kitA, "sdk.ts"), join(fixture.consumer, TOKEN));

    const verified = verify(fixture);
    expect(verified.status).not.toBe(0);
    expect(verified.stderr).toContain("secret scan failed");
    const scanReport = readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8");
    expect(scanReport).toContain("consumer/[REDACTED]: exact");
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
    const scan = readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8");
    expect(scan).toContain("2 external venv runtime target contents scanned");
    const run = JSON.parse(readFileSync(join(fixture.bundle, "run.json"), "utf8"));
    expect(run.real_gate.blockers).not.toContain("external_venv_runtime_target_content_unscanned");
  });

  it("still fails on key patterns inside an external venv runtime target", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const externalFile = join(fixture.root, "python-runtime");
    const bin = join(fixture.consumer, ".venv", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(externalFile, "sk-abcdefghijklmnopqrstuvwxyz0123\n");
    symlinkSync(externalFile, join(bin, "python3"));

    const verified = verify(fixture);
    expect(verified.status).not.toBe(0);
    expect(readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8")).toContain(
      "consumer/.venv/bin/python3: openai-style-key",
    );
  });

  it("fails on the configured token inside an external venv runtime target", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const externalFile = join(fixture.root, "python-runtime");
    const bin = join(fixture.consumer, ".venv", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(externalFile, TOKEN);
    symlinkSync(externalFile, join(bin, "python3"));

    const verified = verify(fixture);
    expect(verified.status).not.toBe(0);
    expect(verified.stderr).toContain("secret scan failed");
    expect(readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8")).toContain(
      "consumer/.venv/bin/python3: exact",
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
      "consumer/node_modules/leak.txt: exact",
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
      "consumer/node_modules/undici/lib/leak.js: github-token",
    );
  });

  it("does not exempt caller emails in ordinary dependency files outside node_modules", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const packages = join(fixture.consumer, ".venv", "lib", "python3.9", "site-packages", "vendor");
    mkdirSync(packages, { recursive: true });
    writeFileSync(join(packages, "log.txt"), "caller@example.test\n");

    const verified = verify(fixture);
    expect(verified.status).not.toBe(0);
    expect(readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8")).toContain(
      "consumer/.venv/lib/python3.9/site-packages/vendor/log.txt: email-address",
    );
  });

  it("does not trust a canonical-looking RECORD to exempt paths outside site-packages", () => {
    const fixture = makeFixture();
    expect(prepare(fixture).status).toBe(0);
    writeSuccessfulEvidence(fixture);
    const metadata = join(fixture.consumer, ".venv", "lib", "python3.9", "site-packages", "fake.dist-info");
    mkdirSync(metadata, { recursive: true });
    writeFileSync(join(fixture.consumer, "caller.txt"), "caller@example.test\n");
    writeFileSync(join(metadata, "RECORD"), "../../../../caller.txt,sha256=placeholder,1\n");

    const verified = verify(fixture);
    expect(verified.status).not.toBe(0);
    expect(readFileSync(join(fixture.bundle, "secret-scan.txt"), "utf8")).toContain(
      "consumer/caller.txt: email-address",
    );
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
    const oldSchemaPath = join(oldSchema.bundle, "run.json");
    const oldSchemaRun = JSON.parse(readFileSync(oldSchemaPath, "utf8"));
    writeFileSync(oldSchemaPath, `${JSON.stringify({ ...oldSchemaRun, schema_version: 1 })}\n`);
    const oldSchemaResult = verify(oldSchema);
    expect(oldSchemaResult.status).not.toBe(0);
    expect(oldSchemaResult.stderr).toContain("schema_version must be 2; re-run prepare");

    const invalidEvent = makeFixture();
    expect(prepare(invalidEvent).status).toBe(0);
    const invalidEventRun = JSON.parse(readFileSync(join(invalidEvent.bundle, "run.json"), "utf8")) as ProbeRun;
    writeFileSync(join(invalidEvent.bundle, "events.jsonl"), `${JSON.stringify({
      schema_version: 1,
      run_id: invalidEventRun.run_id,
      seq: 2,
      stage: "setup",
      kind: "file_read",
      runtime: "node",
      at_utc: actorStart(invalidEventRun),
      elapsed_ms: 0,
      path: "README.md",
    })}\n`);
    const invalidEventResult = verify(invalidEvent);
    expect(invalidEventResult.status).not.toBe(0);
    expect(invalidEventResult.stderr).toContain("contiguous seq 1");

    const predatedClock = makeFixture();
    expect(prepare(predatedClock).status).toBe(0);
    writeSuccessfulEvidence(predatedClock);
    const predatedRun = JSON.parse(readFileSync(join(predatedClock.bundle, "run.json"), "utf8")) as ProbeRun;
    const predatedEvents = readEvents(predatedClock);
    const beforePrepare = Date.parse(predatedRun.prepared_at_utc) - 10_000;
    for (const event of predatedEvents) {
      event.at_utc = new Date(beforePrepare + Number(event.elapsed_ms)).toISOString();
    }
    writeFileSync(
      join(predatedClock.bundle, "events.jsonl"),
      `${predatedEvents.map((event) => JSON.stringify(event)).join("\n")}\n`,
    );
    const predatedResult = verify(predatedClock);
    expect(predatedResult.status).not.toBe(0);
    expect(predatedResult.stderr).toContain("cannot start before the evidence bundle was prepared");

    const laggingClock = makeFixture();
    expect(prepare(laggingClock).status).toBe(0);
    writeSuccessfulEvidence(laggingClock);
    const laggingRun = JSON.parse(readFileSync(join(laggingClock.bundle, "run.json"), "utf8")) as ProbeRun;
    const laggingEvents = readEvents(laggingClock);
    const laggingStart = Date.parse(laggingRun.prepared_at_utc) - 1_000;
    for (const event of laggingEvents) {
      event.at_utc = new Date(laggingStart + Number(event.elapsed_ms)).toISOString();
    }
    writeFileSync(
      join(laggingClock.bundle, "events.jsonl"),
      `${laggingEvents.map((event) => JSON.stringify(event)).join("\n")}\n`,
    );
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
    writeFileSync(
      join(futureClock.bundle, "events.jsonl"),
      `${futureEvents.map((event) => JSON.stringify(event)).join("\n")}\n`,
    );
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
    writeFileSync(
      join(regressingClock.bundle, "events.jsonl"),
      `${regressingEvents.map((event) => JSON.stringify(event)).join("\n")}\n`,
    );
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
    writeFileSync(
      join(aheadClock.bundle, "events.jsonl"),
      `${aheadEvents.map((event) => JSON.stringify(event)).join("\n")}\n`,
    );
    const aheadResult = verify(aheadClock);
    expect(aheadResult.status, aheadResult.stderr).toBe(0);

    const prematureTimeout = makeFixture();
    expect(prepare(prematureTimeout).status).toBe(0);
    writeTerminalEvidence(prematureTimeout, "timeout");
    const prematureRun = JSON.parse(readFileSync(join(prematureTimeout.bundle, "run.json"), "utf8")) as ProbeRun;
    const prematureEvents = readEvents(prematureTimeout);
    const prematureTimeoutEvent = prematureEvents[2];
    if (!prematureTimeoutEvent) throw new Error("expected timeout event");
    prematureTimeoutEvent.elapsed_ms = 1_001;
    prematureTimeoutEvent.at_utc = new Date(Date.parse(actorStart(prematureRun)) + 1_001).toISOString();
    writeFileSync(
      join(prematureTimeout.bundle, "events.jsonl"),
      `${prematureEvents.map((event) => JSON.stringify(event)).join("\n")}\n`,
    );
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
    expect(JSON.parse(readFileSync(join(timedOut.bundle, "run.json"), "utf8"))).toMatchObject({
      ok: false,
      qualifies_for_real_gate: false,
      observations: { reported_under_15_minutes: false },
      real_gate: { status: "blocked_untrusted_attestation" },
    });
  });

  it("retains proposed findings but rejects mutable status, wrong severity, and unsafe or missing refs", () => {
    const valid = makeFixture();
    expect(prepare(valid).status).toBe(0);
    writeSuccessfulEvidence(valid);
    writeFinding(valid);
    const validResult = verify(valid);
    expect(validResult.status, validResult.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(valid.bundle, "run.json"), "utf8"))).toMatchObject({ finding_count: 1 });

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
    ["email-shaped personal data", "consumer", "person@example.test"],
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
    expect(JSON.parse(readFileSync(join(fixture.bundle, "run.json"), "utf8"))).toMatchObject({
      ok: false,
      qualifies_for_real_gate: false,
      mechanics_validated: false,
      observations: { configured_token_and_known_patterns_absent_from_scanned_content: false },
    });
  });
});
