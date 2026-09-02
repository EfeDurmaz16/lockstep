import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { aggregateCorpusEvidenceFromSources } from "../src/corpus-aggregate.js";
import { compileCorpusManifest } from "../src/corpus-compile.js";
import { corpusCompileEvidence, type CorpusRunEvidence, type CorpusRunnerEvidence } from "../src/corpus-evidence.js";
import { corpusLockEntry, formatCorpusLock } from "../src/corpus-lock.js";
import { currentCorpusPolicyLock, formatCorpusPolicyLock } from "../src/corpus-policy.js";
import { loadCorpusRegistry, sha256Bytes, sha256Canonical } from "../src/corpus-registry.js";
import { parseCorpusShard } from "../src/corpus-shard.js";

const RUNNER: CorpusRunnerEvidence = {
  gitCommit: "a".repeat(40),
  clean: true,
  pnpmLockSha256: "b".repeat(64),
  nodeVersion: "v26.7.0",
  typescriptVersion: "5.9.3",
  build: {
    entrypoint: "dist/src/cli.js",
    entrypointSha256: "c".repeat(64),
    files: 10,
    currentSha256: "d".repeat(64),
    freshSha256: "d".repeat(64),
    fresh: true,
  },
  pythonRuntime: { floor: "3.9", version: "3.9.18", dependencies: { httpx: "0.28.1" } },
  platform: "darwin",
  arch: "arm64",
  authority: "ci-clean-install",
};

const LAUNCHER_SOURCE = "test corpus launcher\n";
const LAUNCHER_SHA256 = sha256Bytes(LAUNCHER_SOURCE);

interface Attested extends Record<string, unknown> {
  format: 2;
  compilerRunId: string;
  runId: string;
  runner: Record<string, unknown>;
}

function attest(evidence: CorpusRunEvidence): Attested {
  const body = {
    ...evidence,
    format: 2 as const,
    compilerRunId: evidence.runId,
    runner: {
      ...evidence.runner,
      launcher: {
        format: 1,
        path: "scripts/corpus-run.mjs",
        launcherSha256: LAUNCHER_SHA256,
        gitCommit: evidence.runner.gitCommit,
        clean: evidence.runner.clean,
        authority: evidence.runner.authority,
        files: "unavailable" in evidence.runner.build ? 0 : evidence.runner.build.files,
        buildSha256: "unavailable" in evidence.runner.build ? "f".repeat(64) : evidence.runner.build.currentSha256,
      },
    },
  } as Record<string, unknown>;
  delete body.runId;
  return { ...body, runId: sha256Canonical(body) } as Attested;
}

function reattest(source: Attested, mutate: (compiler: CorpusRunEvidence) => void): Attested {
  const runner = { ...(source.runner as Record<string, unknown>) };
  delete runner.launcher;
  const compiler = { ...source, format: 1, runner } as unknown as CorpusRunEvidence;
  delete (compiler as unknown as Record<string, unknown>).compilerRunId;
  delete (compiler as unknown as Record<string, unknown>).runId;
  mutate(compiler);
  const withRunId = { ...compiler, runId: sha256Canonical(compiler) } as CorpusRunEvidence;
  return attest(withRunId);
}

function spec(id: string): string {
  return `openapi: 3.0.3
info:
  title: ${id}
  version: "1"
paths:
  /${id}:
    get:
      operationId: get_${id}
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                properties:
                  id: { type: string }
`;
}

function lab(): { root: string; manifest: string; lock: string; policy: string; sources: Attested[] } {
  const root = mkdtempSync(join(tmpdir(), "corpus-aggregate-"));
  mkdirSync(join(root, "scripts"));
  writeFileSync(join(root, "scripts/corpus-run.mjs"), LAUNCHER_SOURCE);
  const ids = ["a-b", "a.b", "a_b", "beta"];
  for (const id of ids) writeFileSync(join(root, `${id}.yaml`), spec(id));
  const manifest = join(root, "manifest.json");
  writeFileSync(manifest, JSON.stringify({
    format: 1,
    dataset: "aggregate-test-v1",
    updated: "2026-08-31",
    specs: ids.map((id) => ({ id, name: id, file: `${id}.yaml`, kind: "test", why: "test" })),
  }));
  const registry = loadCorpusRegistry(manifest, { root });
  const entries = registry.specs.map((entry) => corpusLockEntry(entry, Buffer.from(spec(entry.id))));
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
  const sources = ["1/2", "2/2"].map((shard) => attest(corpusCompileEvidence(compileCorpusManifest(manifest, {
    root,
    lockPath: "lock.json",
    policyPath: "policy.json",
    shard: parseCorpusShard(shard),
  }), RUNNER)));
  return { root, manifest, lock, policy, sources };
}

function aggregate(
  fixture: ReturnType<typeof lab>,
  sources: readonly unknown[] = fixture.sources,
  runner: CorpusRunnerEvidence = RUNNER,
  kind: "compile" | "check" = "compile",
): CorpusRunEvidence {
  return aggregateCorpusEvidenceFromSources(fixture.manifest, sources, {
    root: fixture.root,
    kind,
    lockPath: "lock.json",
    policyPath: "policy.json",
    runner,
  });
}

describe("corpus shard aggregation", () => {
  it("produces the same promotable full run independent of artifact order", () => {
    const fixture = lab();
    const first = aggregate(fixture);
    const reversed = aggregate(fixture, [...fixture.sources].reverse());
    expect(first.runId).toBe(reversed.runId);
    expect(first.scope).toMatchObject({
      mode: "full",
      expectedEntries: 4,
      aggregate: { algorithm: "sha256-id-v1", total: 2 },
    });
    expect(first.results).toHaveLength(4);
    expect(first.results.map((row) => (row as { id: string }).id)).toEqual(["a-b", "a.b", "a_b", "beta"]);
    expect(first.integrity.verdict).toBe("pass");
    expect(first.quality.verdict).toBe("pass");
    expect(first.promotion.verdict).toBe("pass");
  });

  it("turns a missing shard artifact into full-run integrity failure", () => {
    const fixture = lab();
    const evidence = aggregate(fixture, [fixture.sources[0]]);
    expect(evidence.integrity.verdict).toBe("fail");
    expect(evidence.integrity.reasons).toContain("missing shard artifact: 2/2");
    expect(evidence.promotion.verdict).toBe("fail");
  });

  it("rejects duplicate shard artifacts", () => {
    const fixture = lab();
    expect(() => aggregate(fixture, [fixture.sources[0], fixture.sources[0]])).toThrow(/duplicate shard artifact/);
  });

  it("rejects a result assigned to the wrong shard", () => {
    const fixture = lab();
    const other = fixture.sources[1];
    if (!other) throw new Error("missing second shard");
    const otherResult = ((other.results as Record<string, unknown>[])[0]);
    if (!otherResult) throw new Error("second shard had no result");
    const wrong = reattest(fixture.sources[0] as Attested, (compiler) => {
      compiler.results = [otherResult];
    });
    expect(() => aggregate(fixture, [wrong, other])).toThrow(/wrong shard/);
  });

  it("rejects mismatched runner attribution and tampered attestation", () => {
    const fixture = lab();
    expect(() => aggregate(fixture, fixture.sources, { ...RUNNER, nodeVersion: "v99.0.0" })).toThrow(/runner disagrees/);
    const tampered = { ...fixture.sources[0], runId: "f".repeat(64) };
    expect(() => aggregate(fixture, [tampered, fixture.sources[1]])).toThrow(/runId does not match/);
  });

  it("binds source authority and launcher bytes before full promotion", () => {
    const fixture = lab();
    const localRunner = { ...RUNNER, authority: "local-self-attested" as const };
    const localSources = fixture.sources.map((source) => reattest(source, (compiler) => {
      compiler.runner = localRunner;
    }));
    const local = aggregate(fixture, localSources, localRunner);
    expect(local.integrity.verdict).toBe("pass");
    expect(local.promotion).toEqual({
      verdict: "fail",
      reasons: ["runner authority is local-self-attested"],
    });

    const wrongLauncher = { ...fixture.sources[0] } as Attested;
    wrongLauncher.runner = {
      ...wrongLauncher.runner,
      launcher: {
        ...(wrongLauncher.runner.launcher as Record<string, unknown>),
        launcherSha256: "f".repeat(64),
      },
    };
    const attestedBody = { ...wrongLauncher };
    delete (attestedBody as { runId?: string }).runId;
    wrongLauncher.runId = sha256Canonical(attestedBody);
    expect(() => aggregate(fixture, [wrongLauncher, fixture.sources[1]])).toThrow(/current launcher bytes/);
  });

  it("aggregates complete check rows and rejects passing rows with errors", () => {
    const fixture = lab();
    const checks = fixture.sources.map((source) => reattest(source, (compiler) => {
      compiler.kind = "lockstep.corpus.check";
      compiler.results = (compiler.results as Record<string, unknown>[]).map((row) => ({
        id: row.id,
        gate: row.gate,
        inputSha256: row.inputSha256,
        ok: true,
        claims: ["1", "2", "3", "4"].map((id) => ({ id, title: `claim ${id}`, ok: true, detail: "matched" })),
        observation: "complete",
      }));
    }));
    const clean = aggregate(fixture, checks, RUNNER, "check");
    expect(clean.promotion.verdict).toBe("pass");

    const falseGreen = reattest(checks[0] as Attested, (compiler) => {
      const row = (compiler.results as Record<string, unknown>[])[0];
      if (!row) throw new Error("missing check result");
      row.error = "1 omitted operations";
    });
    expect(() => aggregate(fixture, [falseGreen, checks[1]], RUNNER, "check")).toThrow(/error cannot accompany a passing verdict/);
  });

  it("recomputes red quality from rows even when the shard verdict claims pass", () => {
    const fixture = lab();
    const red = reattest(fixture.sources[0] as Attested, (compiler) => {
      const result = (compiler.results as Record<string, unknown>[])[0];
      if (!result) throw new Error("first shard had no result");
      result.status = "gen-crash";
      result.tscErrors = 0;
      compiler.quality = { verdict: "pass", reasons: [] };
    });
    const evidence = aggregate(fixture, [red, fixture.sources[1]]);
    expect(evidence.integrity.verdict).toBe("pass");
    expect(evidence.quality.verdict).toBe("fail");
    expect(evidence.promotion.verdict).toBe("fail");
  });

  it("preserves stale policy-lock drift as an aggregate integrity failure", () => {
    const fixture = lab();
    const stale = JSON.parse(readFileSync(fixture.policy, "utf8")) as {
      stages: { compile: { sha256: string; entries: { id: string; gate: string; quarantine?: { reason: string } }[] } };
    };
    const first = stale.stages.compile.entries[0];
    if (!first) throw new Error("missing compile policy entry");
    first.gate = "quarantine";
    first.quarantine = { reason: "stale policy fixture" };
    stale.stages.compile.sha256 = sha256Canonical(stale.stages.compile.entries);
    writeFileSync(fixture.policy, `${JSON.stringify(stale, null, 2)}\n`);
    const sources = ["1/2", "2/2"].map((shard) => attest(corpusCompileEvidence(compileCorpusManifest(fixture.manifest, {
      root: fixture.root,
      lockPath: "lock.json",
      policyPath: "policy.json",
      shard: parseCorpusShard(shard),
    }), RUNNER)));
    const evidence = aggregate(fixture, sources);
    expect(evidence.integrity.reasons).toContain("compile policy differs from the approved policy lock");
    expect(evidence.promotion.verdict).toBe("fail");
  });
});
