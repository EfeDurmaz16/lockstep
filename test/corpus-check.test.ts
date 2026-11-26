import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkCorpusManifest,
  credentialFreeCorpusEnv,
  parseCorpusCheckVerdict,
} from "../src/corpus-check.js";
import { corpusCheckEvidence, corpusEvidenceExitCode, type CorpusRunnerEvidence } from "../src/corpus-evidence.js";
import { formatCorpusLock, type CorpusLockEntry } from "../src/corpus-lock.js";
import { currentCorpusPolicyLock, formatCorpusPolicyLock } from "../src/corpus-policy.js";
import { loadCorpusRegistry, sha256Bytes, sha256Canonical } from "../src/corpus-registry.js";
import { parseCorpusShard, selectCorpusSpecs } from "../src/corpus-shard.js";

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

const FAKE_CLI = `
const fs = require("node:fs");
const file = process.argv[3] ?? "";
if (process.argv[2] !== "check" || process.argv.includes("--legacy") || !process.argv.includes("--json")) {
  console.error("the corpus must run: check <file> --json");
  process.exit(2);
}
const verdict = (failed) => {
  const findings = failed ? [{ fingerprint: "f1", code: "LS-REQ-ROUTE", blame: "sdk", claim: "finding", subject: "sdk:python" }] : [];
  return { schema: "lockstep.check/v3", tool: "check", result: failed ? "fail" : "pass", ok: !failed, findings, gating: findings.map((row) => row.fingerprint), coverage: { operations: 1, proven: failed ? 0 : 1, omitted: 0 } };
};
if (file.endsWith("pass.json")) {
  setTimeout(() => console.log(JSON.stringify(verdict(false))), 80);
} else if (file.endsWith("fail.json")) {
  console.log(JSON.stringify(verdict(true)));
  process.exit(1);
} else if (file.endsWith("crash.json")) {
  console.error("TypeError: boom");
  process.exit(1);
} else if (file.endsWith("mutate.json")) {
  fs.writeFileSync(file, "changed");
  console.log(JSON.stringify(verdict(false)));
} else if (file.endsWith("delete.json")) {
  fs.unlinkSync(file);
  console.log(JSON.stringify(verdict(false)));
} else if (file.endsWith("env-safe.json")) {
  const disabled = process.env.LOCKSTEP_DISABLE_ENV_FILE === "1";
  const envFileWouldLeak = !disabled && fs.existsSync(".env") && fs.readFileSync(".env", "utf8").includes("sentinel-secret");
  const isolated = ["HOME", "TMPDIR", "XDG_CACHE_HOME", "npm_config_cache", "UV_CACHE_DIR"]
    .every((name) => typeof process.env[name] === "string" && fs.statSync(process.env[name]).isDirectory());
  const leaked = Boolean(
    process.env.LOCKSTEP_TOKEN
    || process.env.SIGNING_MATERIAL
    || process.env.SSH_AUTH_SOCK
    || process.env.GITHUB_ENV
    || process.env.NODE_OPTIONS
  ) || envFileWouldLeak || !isolated;
  console.log(JSON.stringify(verdict(leaked)));
  process.exit(leaked ? 1 : 0);
} else {
  setTimeout(() => {}, 60000);
}
`;

function lockEntry(id: string, file: string, bytes: Buffer): CorpusLockEntry {
  return {
    id,
    sourceIdentity: `file:${file}`,
    file,
    bytes: bytes.byteLength,
    rawSha256: sha256Bytes(bytes),
    canonicalDocumentSha256: sha256Canonical({ case: id }),
  };
}

function makeLab(includeMutation = false, includeEnvProbe = false): { root: string; manifest: string; lock: string; policy: string; cli: string } {
  const root = mkdtempSync(join(tmpdir(), "corpus-check-"));
  const cli = join(root, "fake-cli.cjs");
  writeFileSync(cli, FAKE_CLI);
  const names = [
    "pass",
    "fail",
    "crash",
    "hang",
    ...(includeMutation ? ["mutate", "delete"] : []),
    ...(includeEnvProbe ? ["env-safe"] : []),
  ];
  if (includeEnvProbe) writeFileSync(join(root, ".env"), "LOCKSTEP_TOKEN=sentinel-secret\n");
  const specs = names.map((id) => {
    const file = `${id}.json`;
    writeFileSync(join(root, file), JSON.stringify({ case: id }));
    return {
      id,
      name: id,
      file,
      kind: "test",
      why: "test",
      ...(id === "hang" ? { quarantine: { localConformance: { reason: "intentional timeout fixture" } } } : {}),
    };
  });
  specs.push({ id: "unfetched", name: "unfetched", file: "absent.json", kind: "test", why: "missing" });
  const manifest = join(root, "manifest.json");
  writeFileSync(manifest, JSON.stringify({ format: 1, dataset: "check-test-v1", updated: "2026-08-31", specs }));
  const registry = loadCorpusRegistry(manifest, { root });
  const entries = registry.specs.map((spec) => {
    const bytes = Buffer.from(JSON.stringify({ case: spec.id }));
    return lockEntry(spec.id, spec.file, bytes);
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
  return { root, manifest, lock, policy, cli };
}

describe("corpus-check", () => {
  it("aggregates exact verdicts in registry order and fails on required failure, crash, or missing", async () => {
    const lab = makeLab();
    const report = await checkCorpusManifest(lab.manifest, {
      root: lab.root,
      lockPath: "lock.json",
      policyPath: "policy.json",
      cliPath: lab.cli,
      jobs: 4,
      timeoutMs: 200,
    });
    expect(report.selected).toBe(5);
    expect(report.attempted).toBe(4);
    expect(report.clean).toBe(1);
    expect(report.required).toBe(4);
    expect(report.requiredClean).toBe(1);
    expect(report.quarantined).toBe(1);
    expect(report.missing).toEqual(["unfetched"]);
    expect(report.results.map((row) => row.id)).toEqual(["crash", "fail", "hang", "pass"]);
    const byName = new Map(report.results.map((row) => [row.name, row]));
    expect(byName.get("pass")?.ok).toBe(true);
    expect(byName.get("fail")?.claims[0]?.detail).toBe("1 failing finding, first LS-REQ-ROUTE: finding");
    expect(byName.get("crash")?.error).toContain("boom");
    expect(byName.get("hang")?.error).toContain("killed after 0s");
    const evidence = corpusCheckEvidence(report, RUNNER);
    expect(corpusEvidenceExitCode(evidence)).toBe(1);
    expect((evidence.results as { id: string; claims: { title: string; detail: string }[] }[])
      .find((row) => row.id === "fail")?.claims[0]).toEqual({
        id: "1",
        title: "generated SDKs match the spec on the wire",
        ok: false,
        detail: "1 failing finding, first LS-REQ-ROUTE: finding",
      });
  });

  it("marks an empty selector partial and failing instead of returning vacuous green", async () => {
    const lab = makeLab();
    const report = await checkCorpusManifest(lab.manifest, {
      root: lab.root,
      lockPath: "lock.json",
      policyPath: "policy.json",
      cliPath: lab.cli,
      only: "does-not-exist",
    });
    expect(report.scope.mode).toBe("partial");
    expect(report.selected).toBe(0);
    expect(corpusEvidenceExitCode(corpusCheckEvidence(report, RUNNER))).toBe(1);
    expect(corpusCheckEvidence(report, RUNNER).promotion.verdict).toBe("not-applicable");
  });

  it("emits the same authoritative run id independent of completion order", async () => {
    const lab = makeLab();
    const report = await checkCorpusManifest(lab.manifest, {
      root: lab.root,
      lockPath: "lock.json",
      policyPath: "policy.json",
      cliPath: lab.cli,
      jobs: 4,
      timeoutMs: 200,
    });
    const first = corpusCheckEvidence(report, RUNNER);
    const second = corpusCheckEvidence({ ...report, results: [...report.results].reverse() }, RUNNER);
    expect(first.runId).toBe(second.runId);
  });

  it("detects an input changed by the child and binds the pre-run bytes", async () => {
    const lab = makeLab(true);
    const report = await checkCorpusManifest(lab.manifest, {
      root: lab.root,
      lockPath: "lock.json",
      policyPath: "policy.json",
      cliPath: lab.cli,
      only: "mutate",
      timeoutMs: 60_000,
    });
    expect(report.results[0]?.ok).toBe(false);
    expect(report.results[0]?.error).toContain("input changed");
    expect(report.changed).toHaveLength(1);
    expect(corpusEvidenceExitCode(corpusCheckEvidence(report, RUNNER))).toBe(1);
  });

  it("reports an input deleted by the child as a structured integrity failure", async () => {
    const lab = makeLab(true);
    const report = await checkCorpusManifest(lab.manifest, {
      root: lab.root,
      lockPath: "lock.json",
      policyPath: "policy.json",
      cliPath: lab.cli,
      only: "delete",
      timeoutMs: 60_000,
    });
    expect(report.results[0]?.ok).toBe(false);
    expect(report.results[0]?.error).toContain("input became unreadable");
    expect(report.changed).toEqual([
      { id: "delete", expected: report.results[0]?.inputSha256, actual: "missing-or-unsafe" },
    ]);
    expect(corpusEvidenceExitCode(corpusCheckEvidence(report, RUNNER))).toBe(1);
  });

  it("lets an approved quarantine absorb a timed-out child without hiding the incomplete observation", async () => {
    const lab = makeLab();
    const report = await checkCorpusManifest(lab.manifest, {
      root: lab.root,
      lockPath: "lock.json",
      policyPath: "policy.json",
      cliPath: lab.cli,
      only: "hang",
      timeoutMs: 50,
    });
    expect(report.required).toBe(0);
    expect(report.results[0]?.error).toContain("killed after");
    const evidence = corpusCheckEvidence(report, RUNNER);
    expect(evidence.integrity.verdict).toBe("pass");
    expect(evidence.quality.verdict).toBe("pass");
    expect(evidence.results[0]).toMatchObject({ id: "hang", gate: "quarantine", observation: "incomplete" });
    expect(corpusEvidenceExitCode(evidence)).toBe(0);
  });

  it("still fails integrity when a required child produces no verdict", async () => {
    const lab = makeLab();
    const report = await checkCorpusManifest(lab.manifest, {
      root: lab.root,
      lockPath: "lock.json",
      policyPath: "policy.json",
      cliPath: lab.cli,
      only: "crash",
      timeoutMs: 60_000,
    });
    expect(report.required).toBe(1);
    const evidence = corpusCheckEvidence(report, RUNNER);
    expect(evidence.integrity.reasons).toEqual(["incomplete child verdict: crash"]);
    expect(corpusEvidenceExitCode(evidence)).toBe(1);
  });

  it("allows a clean partial probe without treating non-promotion as failure", async () => {
    const lab = makeLab();
    const report = await checkCorpusManifest(lab.manifest, {
      root: lab.root,
      lockPath: "lock.json",
      policyPath: "policy.json",
      cliPath: lab.cli,
      only: "pass",
      timeoutMs: 60_000,
    });
    const evidence = corpusCheckEvidence(report, RUNNER);
    expect(evidence.promotion.verdict).toBe("not-applicable");
    expect(corpusEvidenceExitCode(evidence)).toBe(0);
  });

  it("selects stable shard members and never promotes shard evidence", async () => {
    const lab = makeLab();
    const shard = parseCorpusShard("1/2");
    const registry = loadCorpusRegistry(lab.manifest, { root: lab.root });
    const expectedIds = selectCorpusSpecs(registry.specs, shard).map((spec) => spec.id);
    const report = await checkCorpusManifest(lab.manifest, {
      root: lab.root,
      lockPath: "lock.json",
      policyPath: "policy.json",
      cliPath: lab.cli,
      shard,
      jobs: 4,
      timeoutMs: 50,
    });
    const evidence = corpusCheckEvidence(report, RUNNER);
    expect(report.scope).toMatchObject({ mode: "shard", shard, selectedIds: expectedIds });
    expect(evidence.promotion).toEqual({
      verdict: "not-applicable",
      reasons: ["sharded corpus run cannot promote without exact aggregation"],
    });
  });

  it("rejects ambiguous substring and shard selectors", async () => {
    const lab = makeLab();
    await expect(checkCorpusManifest(lab.manifest, {
      root: lab.root,
      lockPath: "lock.json",
      policyPath: "policy.json",
      cliPath: lab.cli,
      only: "pass",
      shard: parseCorpusShard("1/2"),
    })).rejects.toThrow(/cannot combine --only with --shard/);
  });

  it("spawns the child in the corpus root without ambient or env-file credentials", async () => {
    const lab = makeLab(false, true);
    const names = ["LOCKSTEP_TOKEN", "SIGNING_MATERIAL", "SSH_AUTH_SOCK", "GITHUB_ENV", "NODE_OPTIONS"] as const;
    const previous = new Map(names.map((name) => [name, process.env[name]]));
    for (const name of names) process.env[name] = name === "NODE_OPTIONS" ? "--no-warnings" : "ambient-secret";
    try {
      const report = await checkCorpusManifest(lab.manifest, {
        root: lab.root,
        lockPath: "lock.json",
        policyPath: "policy.json",
        cliPath: lab.cli,
        only: "env-safe",
        timeoutMs: 60_000,
      });
      expect(report.results[0]?.ok).toBe(true);
      expect(corpusEvidenceExitCode(corpusCheckEvidence(report, RUNNER))).toBe(0);
    } finally {
      for (const name of names) {
        const value = previous.get(name);
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it("does not let a manifest quarantine edit shrink the approved required denominator", async () => {
    const lab = makeLab();
    const manifest = JSON.parse(readFileSync(lab.manifest, "utf8")) as {
      specs: { id: string; quarantine?: { localConformance: { reason: string } } }[];
    };
    const failing = manifest.specs.find((spec) => spec.id === "fail");
    if (!failing) throw new Error("missing fail fixture");
    failing.quarantine = { localConformance: { reason: "attempted denominator shrink" } };
    writeFileSync(lab.manifest, JSON.stringify(manifest));
    const registry = loadCorpusRegistry(lab.manifest, { root: lab.root });
    const lock = JSON.parse(readFileSync(lab.lock, "utf8")) as {
      format: 1;
      dataset: string;
      datasetSha256: string;
      inputSetSha256: string;
      entries: CorpusLockEntry[];
    };
    lock.datasetSha256 = registry.datasetSha256;
    writeFileSync(lab.lock, formatCorpusLock(lock));

    const report = await checkCorpusManifest(lab.manifest, {
      root: lab.root,
      lockPath: "lock.json",
      policyPath: "policy.json",
      cliPath: lab.cli,
      only: "fail",
      timeoutMs: 60_000,
    });
    expect(report.required).toBe(0);
    const evidence = corpusCheckEvidence(report, RUNNER);
    expect(evidence.integrity.reasons).toContain("local conformance policy differs from the approved policy lock");
    expect(corpusEvidenceExitCode(evidence)).toBe(1);
  });

  const v3 = (over: Record<string, unknown> = {}): string =>
    JSON.stringify({ schema: "lockstep.check/v3", result: "pass", ok: true, findings: [], gating: [], coverage: { omitted: 0 }, ...over });
  const failing = { fingerprint: "f1", code: "LS-KIT-COMPILE", blame: "cli", claim: "the CLI does not load" };

  it.each([
    ["the verdict of the engine before v3", JSON.stringify({ ok: true, claims: [], omissions: [] }), 0, /schema must be lockstep.check\/v3/],
    ["nonboolean ok", v3({ ok: "yes" }), 0, /ok must be boolean/],
    ["ok against result", v3({ ok: false }), 0, /ok disagreed with its result/],
    ["nonarray findings", v3({ findings: {} }), 0, /findings must be an array/],
    ["missing coverage", v3({ coverage: undefined }), 0, /coverage must be an object/],
    ["exit disagreement", v3(), 1, /disagreed/],
    ["a fail with no failing finding", v3({ result: "fail", ok: false }), 1, /disagreed with its failing findings/],
    ["a gating fingerprint with no finding", v3({ result: "fail", ok: false, gating: ["zz"] }), 1, /names a finding the verdict does not hold/],
    ["cannot judge", v3({ result: "cannot-judge", ok: false, cannotJudge: "no subject could be loaded" }), 2, /could not judge: no subject could be loaded/],
    ["extra stdout", `log\n${v3()}`, 0, /exactly one JSON/],
  ])("rejects %s", (_case, out, code, expected) => {
    expect(parseCorpusCheckVerdict(out, code).error).toMatch(expected as RegExp);
  });

  it("reads a lockstep.check/v3 verdict into the four rows, by the party a failing finding blames", () => {
    const pass = parseCorpusCheckVerdict(v3(), 0);
    expect(pass).toMatchObject({ ok: true, error: undefined });
    expect(pass.claims.map((claim) => [claim.id, claim.ok])).toEqual([["1", true], ["2", true], ["3", true], ["4", true]]);
    const fail = parseCorpusCheckVerdict(v3({ result: "fail", ok: false, findings: [failing, { ...failing, fingerprint: "f2", blame: "api" }, { ...failing, fingerprint: "f3", blame: "sdk" }], gating: ["f1", "f2"] }), 1);
    expect(fail.ok).toBe(false);
    // f3 is advisory (not in gating): the SDK row stays clean.
    expect(fail.claims.map((claim) => claim.ok)).toEqual([true, false, true, false]);
    const omitted = parseCorpusCheckVerdict(v3({ coverage: { omitted: 2 } }), 0);
    expect(omitted).toMatchObject({ ok: false, error: "2 omitted operations" });
  });

  it("passes only the explicit runtime allowlist and isolated writable roots", () => {
    expect(credentialFreeCorpusEnv({
      PATH: "/bin",
      LANG: "C.UTF-8",
      GH_TOKEN: "secret",
      LOCKSTEP_TOKEN: "secret",
      DATABASE_PASSWORD: "secret",
      SIGNING_MATERIAL: "secret",
      SSH_AUTH_SOCK: "/tmp/agent.sock",
      GITHUB_ENV: "/tmp/github-env",
      NODE_OPTIONS: "--require ./ambient.cjs",
      SAFE_FLAG: "yes",
    }, {
      home: "/isolated/home",
      temp: "/isolated/tmp",
      cache: "/isolated/cache",
    })).toEqual({
      PATH: "/bin",
      LANG: "C.UTF-8",
      HOME: "/isolated/home",
      USERPROFILE: "/isolated/home",
      TMPDIR: "/isolated/tmp",
      TMP: "/isolated/tmp",
      TEMP: "/isolated/tmp",
      XDG_CACHE_HOME: "/isolated/cache",
      npm_config_cache: "/isolated/cache",
      UV_CACHE_DIR: "/isolated/cache",
      PYTHONPYCACHEPREFIX: "/isolated/cache",
      CI: "true",
      LOCKSTEP_DISABLE_ENV_FILE: "1",
      PYTHONDONTWRITEBYTECODE: "1",
      PYTHONNOUSERSITE: "1",
      PYTHONPATH: "",
    });
  });
});
