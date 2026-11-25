import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { formatCorpusLock, type CorpusLockEntry } from "../src/corpus-lock.js";
import { currentCorpusPolicyLock, formatCorpusPolicyLock } from "../src/corpus-policy.js";
import { loadCorpusRegistry, sha256Bytes, sha256Canonical } from "../src/corpus-registry.js";

// The tracked JavaScript launcher must stay runnable before TypeScript is trusted.
// @ts-expect-error The launcher deliberately has no compiled declaration file.
const { attestEvidence, canonicalJson, loadCompilerPromotion, validateEvidence } = await import("../scripts/corpus-run.mjs") as {
  attestEvidence: (evidence: Record<string, unknown>, actual: Record<string, unknown>) => Record<string, unknown>;
  canonicalJson: (value: unknown) => string;
  loadCompilerPromotion: () => Promise<void>;
  validateEvidence: (stdout: string, kind: string, scope: { mode: "full" | "partial" | "shard"; selector?: string; shard?: Record<string, unknown>; aggregateRequired?: boolean }, status: number, actual: Record<string, unknown>) => Record<string, unknown>;
};

// The launcher takes the promotion formula out of dist, so build before loading it.
execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json"], { stdio: "ignore" });
await loadCompilerPromotion();

function largeCorpusLab(): { root: string } {
  const root = mkdtempSync(join(tmpdir(), "corpus-large-output-"));
  const specs = Array.from({ length: 300 }, (_, index) => {
    const id = `spec-${String(index).padStart(3, "0")}`;
    const file = `${id}.yaml`;
    writeFileSync(join(root, file), `invalid openapi fixture ${id}`);
    return { id, name: id, file, kind: "test", why: "stdout drain regression" };
  });
  const manifest = join(root, "manifest.json");
  writeFileSync(manifest, JSON.stringify({ format: 1, dataset: "large-output-v1", updated: "2026-09-01", specs }));
  const registry = loadCorpusRegistry(manifest, { root });
  const entries: CorpusLockEntry[] = specs.map((spec) => {
    const bytes = Buffer.from(`invalid openapi fixture ${spec.id}`);
    return {
      id: spec.id,
      sourceIdentity: `file:${spec.file}`,
      file: spec.file,
      bytes: bytes.byteLength,
      rawSha256: sha256Bytes(bytes),
      canonicalDocumentSha256: sha256Canonical({ id: spec.id }),
    };
  });
  const lock = join(root, "lock.json");
  writeFileSync(lock, formatCorpusLock({
    format: 1,
    dataset: registry.dataset,
    datasetSha256: registry.datasetSha256,
    inputSetSha256: sha256Canonical(entries),
    entries,
  }));
  const policy = join(root, "policy.json");
  writeFileSync(policy, formatCorpusPolicyLock(currentCorpusPolicyLock(registry)));
  return { root };
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function consistentEvidence(
  clean = true,
  authority: "ci-clean-install" | "local-self-attested" = "ci-clean-install",
): { evidence: Record<string, unknown>; actual: Record<string, unknown> } {
  const buildSha256 = "b".repeat(64);
  const actual = {
    gitCommit: "c".repeat(40), clean, pnpmLockSha256: "d".repeat(64), nodeVersion: "v26.7.0",
    typescriptVersion: "5.9.3", platform: "darwin", arch: "arm64",
    build: { files: 2, sha256: buildSha256 }, entrypoint: "dist/src/cli.js", entrypointSha256: "e".repeat(64),
    pythonRuntime: { floor: "3.9", version: "3.9.18", dependencies: { httpx: "0.28.1" } },
    launcherSha256: "f".repeat(64), authority,
  };
  const body = {
    format: 1, kind: "lockstep.corpus.compile", dataset: {}, scope: { mode: "full" },
    runner: {
      gitCommit: actual.gitCommit, clean: actual.clean, pnpmLockSha256: actual.pnpmLockSha256,
      nodeVersion: actual.nodeVersion, typescriptVersion: actual.typescriptVersion,
      build: { entrypoint: actual.entrypoint, entrypointSha256: actual.entrypointSha256, files: 2, currentSha256: buildSha256, freshSha256: buildSha256, fresh: true },
      pythonRuntime: actual.pythonRuntime, platform: actual.platform, arch: actual.arch, authority: actual.authority,
    },
    integrity: { verdict: "pass", reasons: [] }, quality: { verdict: "pass", reasons: [] },
    promotion: authority === "local-self-attested"
      ? { verdict: "fail", reasons: ["runner authority is local-self-attested", ...(clean ? [] : ["runner worktree is dirty"])] }
      : clean
        ? { verdict: "pass", reasons: [] }
        : { verdict: "fail", reasons: ["runner worktree is dirty"] },
    results: [],
  };
  return { evidence: { ...body, runId: sha256(canonicalJson(body)) }, actual };
}

describe("corpus evidence launcher", () => {
  it("drains compiler evidence larger than 64 KiB through the real CLI pipe", () => {
    execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json"], { stdio: "ignore" });
    const cli = resolve("dist/src/cli.js");
    const lab = largeCorpusLab();
    const result = spawnSync(process.execPath, [cli, "corpus-compile", "manifest.json", "--lock", "lock.json", "--policy-lock", "policy.json", "--json"], {
      cwd: lab.root,
      encoding: "utf8",
      maxBuffer: 2 * 1024 * 1024,
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toBe("");
    const evidence = JSON.parse(result.stdout) as { kind: string; results: unknown[]; runId: string };
    expect(evidence.kind).toBe("lockstep.corpus.compile");
    expect(evidence.results).toHaveLength(300);
    expect(evidence.runId).toMatch(/^[0-9a-f]{64}$/);
    expect(Buffer.byteLength(result.stdout)).toBeGreaterThan(64 * 1024);
  }, 30_000);

  // The drain itself is what is tested: a verdict larger than a pipe buffer must arrive whole. The verdict is
  // `lockstep.check/v3` now; the corpus harness still asks for the four-claim one and is not ported (test/MIGRATION-pr5.md).
  it("drains a check verdict larger than 64 KiB through a pipe", () => {
    execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json"], { stdio: "ignore" });
    const root = mkdtempSync(join(tmpdir(), "corpus-child-drain-"));
    const paths: Record<string, unknown> = {};
    // One row per operation in the verdict: 400 operations are well past 64 KiB. Only the control sends, so no kit is built.
    for (let index = 0; index < 400; index += 1) {
      paths[`/operation-for-the-drain-regression-${String(index).padStart(4, "0")}`] = {
        get: { operationId: `getDrain${index}`, responses: { 200: { description: "ok", content: { "application/json": { schema: { type: "object", required: ["id"], properties: { id: { type: "string" } } } } } } } },
      };
    }
    const spec = join(root, "spec.json");
    writeFileSync(spec, JSON.stringify({ openapi: "3.0.0", info: { title: "Drain", version: "1" }, paths }));

    const result = spawnSync(process.execPath, [resolve("dist/src/cli.js"), "check", spec, "--subject", "control", "--json", "--cache-dir", join(root, "cache")], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });

    expect(result.status, result.stderr).toBe(0);
    expect(Buffer.byteLength(result.stdout)).toBeGreaterThan(64 * 1024);
    const verdict = JSON.parse(result.stdout) as { schema: string; operations: unknown[] };
    expect(verdict.schema).toBe("lockstep.check/v3");
    expect(verdict.operations).toHaveLength(400);
  }, 120_000);

  it("drains attested evidence larger than 64 KiB through the launcher output path", () => {
    const fixture = consistentEvidence();
    const body = { ...fixture.evidence, results: Array.from({ length: 166 }, (_, index) => ({ id: index, detail: "x".repeat(512) })) };
    delete (body as { runId?: string }).runId;
    const compilerEvidence = { ...body, runId: sha256(canonicalJson(body)) };
    const payload = `${JSON.stringify(attestEvidence(compilerEvidence, fixture.actual), null, 2)}\n`;
    expect(Buffer.byteLength(payload)).toBeGreaterThan(64 * 1024);
    const launcher = pathToFileURL(resolve("scripts/corpus-run.mjs")).href;
    const script = `import { readFileSync } from "node:fs"; import { writeOutputAndSetExitCode } from ${JSON.stringify(launcher)}; writeOutputAndSetExitCode(readFileSync(0, "utf8"), 0);`;
    const result = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
      input: payload,
      encoding: "utf8",
      maxBuffer: 2 * 1024 * 1024,
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toBe(payload);
    expect(JSON.parse(result.stdout)).toMatchObject({ format: 2, compilerRunId: compilerEvidence.runId });
  });

  it("rejects a stale ignored executable before its own attestation code can run", () => {
    const root = mkdtempSync(join(tmpdir(), "corpus-launcher-stale-"));
    for (const path of ["src", "scripts", "dist", "examples/widget", "examples/harbor"]) {
      cpSync(path, join(root, path), { recursive: true });
    }
    for (const path of ["package.json", "pnpm-lock.yaml", "tsconfig.json", "tsconfig.build.json"]) {
      writeFileSync(join(root, path), readFileSync(path));
    }
    symlinkSync(resolve("node_modules"), join(root, "node_modules"), "dir");
    writeFileSync(join(root, "dist/src/cli.js"), `${readFileSync(join(root, "dist/src/cli.js"), "utf8")}\n// stale\n`);
    // Unparseable: the launcher must reject the stale build without ever loading a line of it.
    writeFileSync(join(root, "dist/src/corpus-evidence.js"), `${readFileSync(join(root, "dist/src/corpus-evidence.js"), "utf8")}\nthis is not javascript\n`);

    const result = spawnSync(process.execPath, [join(root, "scripts/corpus-run.mjs"), "corpus-compile", "corpus/manifest.json", "--json"], {
      cwd: root,
      encoding: "utf8",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("refusing stale executable build");
    expect(result.stdout).toBe("");
  });

  it("accepts consistent compiler evidence and binds the tracked launcher", () => {
    const { evidence, actual } = consistentEvidence();
    const checked = validateEvidence(JSON.stringify(evidence), "lockstep.corpus.compile", { mode: "full" }, 0, actual);
    const attested = attestEvidence(checked, actual) as { format: number; compilerRunId: string; runner: { launcher: { launcherSha256: string } }; runId: string };
    expect(attested.format).toBe(2);
    expect(attested.compilerRunId).toBe(evidence.runId);
    expect(attested.runner.launcher.launcherSha256).toBe(actual.launcherSha256);
    expect(attested.runId).toMatch(/^[0-9a-f]{64}$/);
  });

  it("accepts clean shard evidence but refuses to treat it as promotable", () => {
    const { evidence, actual } = consistentEvidence();
    const shard = structuredClone(evidence) as {
      scope: { mode: string; shard?: { algorithm: string; index: number; total: number } };
      promotion: { verdict: string; reasons: string[] };
      runId: string;
    };
    shard.scope = { mode: "shard", shard: { algorithm: "sha256-id-v1", index: 0, total: 1 } };
    shard.promotion = {
      verdict: "not-applicable",
      reasons: ["sharded corpus run cannot promote without exact aggregation"],
    };
    const body = { ...shard };
    delete (body as { runId?: string }).runId;
    shard.runId = sha256(canonicalJson(body));
    const expectedShard = { algorithm: "sha256-id-v1", index: 0, total: 1 };
    expect(() => validateEvidence(JSON.stringify(shard), "lockstep.corpus.compile", { mode: "shard", shard: expectedShard }, 0, actual)).not.toThrow();
    expect(() => validateEvidence(JSON.stringify(shard), "lockstep.corpus.compile", { mode: "full" }, 0, actual)).toThrow(/scope shard/);
    expect(() => validateEvidence(JSON.stringify(shard), "lockstep.corpus.compile", {
      mode: "shard",
      shard: { ...expectedShard, index: 1 },
    }, 0, actual)).toThrow(/shard disagrees/);
  });

  it("distinguishes direct full evidence from exact shard aggregation", () => {
    const { evidence, actual } = consistentEvidence();
    const aggregate = structuredClone(evidence) as {
      scope: Record<string, unknown>;
      runId: string;
    };
    aggregate.scope.aggregate = {
      algorithm: "sha256-id-v1",
      total: 2,
      sourceRunIds: ["a".repeat(64), "b".repeat(64)],
    };
    const body = { ...aggregate };
    delete (body as { runId?: string }).runId;
    aggregate.runId = sha256(canonicalJson(body));
    expect(() => validateEvidence(JSON.stringify(aggregate), "lockstep.corpus.compile", {
      mode: "full",
      aggregateRequired: true,
    }, 0, actual)).not.toThrow();
    expect(() => validateEvidence(JSON.stringify(aggregate), "lockstep.corpus.compile", { mode: "full" }, 0, actual)).toThrow(/aggregation scope/);
    expect(() => validateEvidence(JSON.stringify(evidence), "lockstep.corpus.compile", {
      mode: "full",
      aggregateRequired: true,
    }, 0, actual)).toThrow(/aggregation scope/);
  });

  it("never promotes locally self-attested full evidence", () => {
    const { evidence, actual } = consistentEvidence(true, "local-self-attested");
    expect(() => validateEvidence(JSON.stringify(evidence), "lockstep.corpus.compile", { mode: "full" }, 1, actual)).not.toThrow();
    expect((evidence.promotion as { verdict: string }).verdict).toBe("fail");
  });

  it("rejects fabricated hashes, entrypoints, and full-promotion prerequisites", () => {
    const { evidence, actual } = consistentEvidence();
    expect(() => validateEvidence(JSON.stringify({ ...evidence, runId: "a".repeat(64) }), "lockstep.corpus.compile", { mode: "full" }, 0, actual)).toThrow(/runId/);

    const wrongEntry = structuredClone(evidence) as { runner: { build: { entrypoint: string } }; runId: string };
    wrongEntry.runner.build.entrypoint = "wrong.js";
    const wrongEntryBody = { ...wrongEntry };
    delete (wrongEntryBody as { runId?: string }).runId;
    wrongEntry.runId = sha256(canonicalJson(wrongEntryBody));
    expect(() => validateEvidence(JSON.stringify(wrongEntry), "lockstep.corpus.compile", { mode: "full" }, 0, actual)).toThrow(/build binding/);

    const dirty = consistentEvidence(false);
    const falsePass = structuredClone(dirty.evidence) as { promotion: { verdict: string; reasons: string[] }; runId: string };
    falsePass.promotion = { verdict: "pass", reasons: [] };
    const falsePassBody = { ...falsePass };
    delete (falsePassBody as { runId?: string }).runId;
    falsePass.runId = sha256(canonicalJson(falsePassBody));
    expect(() => validateEvidence(JSON.stringify(falsePass), "lockstep.corpus.compile", { mode: "full" }, 0, dirty.actual)).toThrow(/promotion/);

    const partial = structuredClone(evidence) as { kind: string; scope: { mode: string }; promotion: { verdict: string; reasons: string[] }; runId: string };
    partial.kind = "lockstep.corpus.check";
    partial.scope.mode = "partial";
    partial.promotion = { verdict: "not-applicable", reasons: ["partial corpus selection cannot promote"] };
    const partialBody = { ...partial };
    delete (partialBody as { runId?: string }).runId;
    partial.runId = sha256(canonicalJson(partialBody));
    expect(() => validateEvidence(JSON.stringify(partial), "lockstep.corpus.check", { mode: "full" }, 0, actual)).toThrow(/scope partial/);
  });
  it("never exits a corpus verdict through process.exit()", () => {
    // Every corpus command writes its evidence to a pipe the launcher drains
    // after the child exits; process.exit() drops whatever is past the 64 KiB
    // buffer. corpus-aggregate regressed once after the compile and check
    // sites were fixed, so pin all three.
    // The corpus command bodies moved from src/cli.ts to src/commands/corpus.ts (PR 1, K2).
    const cli = readFileSync("src/commands/corpus.ts", "utf8");
    expect(cli).not.toContain("process.exit(corpusEvidenceExitCode(");
    expect(cli.match(/process\.exitCode = corpusEvidenceExitCode\(evidence\);\n\s+return;/g)).toHaveLength(3);
  });
});
