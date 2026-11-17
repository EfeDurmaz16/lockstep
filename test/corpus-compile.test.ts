import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compileCorpusManifest, compileCorpusSpec } from "../src/corpus-compile.js";
import {
  compareCorpusBuildTrees,
  corpusCompileEvidence,
  corpusEvidenceExitCode,
  type CorpusRunnerEvidence,
} from "../src/corpus-evidence.js";
import { formatCorpusLock, type CorpusLockEntry } from "../src/corpus-lock.js";
import { currentCorpusPolicyLock, formatCorpusPolicyLock } from "../src/corpus-policy.js";
import { loadCorpusRegistry, sha256Bytes, sha256Canonical } from "../src/corpus-registry.js";
import { OPENAPI_INVENTORY_VERSION } from "../src/openapi-inventory.js";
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

function manifestLab(content?: string | Buffer): { root: string; manifest: string; lock: string; policy: string } {
  const root = mkdtempSync(join(tmpdir(), "corpus-compile-"));
  const manifest = join(root, "manifest.json");
  const file = "spec.yaml";
  if (content !== undefined) writeFileSync(join(root, file), content);
  writeFileSync(manifest, JSON.stringify({
    format: 1,
    dataset: "compile-test-v1",
    updated: "2026-08-31",
    specs: [{ id: "spec", name: "Spec", file, kind: "test", why: "test" }],
  }));
  const registry = loadCorpusRegistry(manifest, { root });
  const bytes = Buffer.from(content ?? "missing");
  const entries: CorpusLockEntry[] = [{
    id: "spec",
    sourceIdentity: "file:spec.yaml",
    file,
    bytes: bytes.byteLength,
    rawSha256: sha256Bytes(bytes),
    canonicalDocumentSha256: sha256Canonical({ id: "spec" }),
  }];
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
  return { root, manifest, lock, policy };
}

describe("corpus-compile helper", () => {
  it("reports a clean result for a spec that parses, generates, and typechecks", () => {
    const text = readFileSync(resolve("examples/widget/openapi.yaml"), "utf8");
    const result = compileCorpusSpec("widget", resolve("examples/widget/openapi.yaml"), text);
    expect(result).toEqual({
      name: "widget",
      status: "ok",
      modeledOperations: 5,
      omitted: [],
      tscErrors: 0,
      errorCodes: [],
    });
  });

  it("reports parse-fail with a detail message for a spec that cannot be read as OpenAPI, without throwing", () => {
    const result = compileCorpusSpec("broken", "broken", "not even yaml : : : {{{");
    expect(result.status).toBe("parse-fail");
    expect(result.tscErrors).toBe(0);
    expect(result.detail).toBeTruthy();
  });

  it("fails standalone compile promotion when a declared operation was omitted", () => {
    const text = `openapi: 3.0.3
info: { title: Trace, version: "1" }
paths:
  /x:
    trace:
      responses:
        "200": { description: ok }
`;
    const lab = manifestLab(text);
    const report = compileCorpusManifest(lab.manifest, {
      root: lab.root,
      lockPath: "lock.json",
      policyPath: "policy.json",
    });
    const evidence = corpusCompileEvidence(report, RUNNER);
    expect(report.results[0]?.omitted).toMatchObject([{ method: "trace", path: "/x", reason: "method not supported" }]);
    expect(evidence.integrity.verdict).toBe("pass");
    expect(evidence.quality.reasons).toEqual(["spec: 1 omitted operations"]);
    expect(evidence.promotion.verdict).toBe("fail");
  });

  it("separates measurement integrity from a validly measured compiler failure", () => {
    const lab = manifestLab("not even yaml : : : {{{");
    const report = compileCorpusManifest(lab.manifest, { root: lab.root, lockPath: "lock.json", policyPath: "policy.json" });
    const evidence = corpusCompileEvidence(report, RUNNER);
    expect(report.results[0]?.status).toBe("parse-fail");
    expect(corpusEvidenceExitCode(evidence)).toBe(1);
    expect(evidence.integrity.verdict).toBe("pass");
    expect(evidence.quality.verdict).toBe("fail");
    expect(evidence.promotion.verdict).toBe("fail");
  });

  it("binds a deterministic feature inventory to the locked input", () => {
    const text = readFileSync(resolve("examples/widget/openapi.yaml"), "utf8");
    const lab = manifestLab(text);
    const report = compileCorpusManifest(lab.manifest, {
      root: lab.root,
      lockPath: "lock.json",
      policyPath: "policy.json",
    });
    expect(report.results[0]?.inventoryVersion).toBe(OPENAPI_INVENTORY_VERSION);
    expect(report.results[0]?.inventory).toMatchObject({ openapi_version: "3.0.3", operations: 5 });
    const evidence = corpusCompileEvidence(report, RUNNER);
    expect(evidence.results[0]).toMatchObject({
      inventoryVersion: OPENAPI_INVENTORY_VERSION,
      inventory: { operations: 5 },
    });
  });

  it("emits non-promotable shard evidence even when its selected rows are clean", () => {
    const text = readFileSync(resolve("examples/widget/openapi.yaml"), "utf8");
    const lab = manifestLab(text);
    const report = compileCorpusManifest(lab.manifest, {
      root: lab.root,
      lockPath: "lock.json",
      policyPath: "policy.json",
      shard: parseCorpusShard("1/1"),
    });
    const evidence = corpusCompileEvidence(report, RUNNER);
    expect(report.scope.mode).toBe("shard");
    expect(report.selected).toBe(1);
    expect(evidence.integrity.verdict).toBe("pass");
    expect(evidence.quality.verdict).toBe("pass");
    expect(evidence.promotion).toEqual({
      verdict: "not-applicable",
      reasons: ["sharded corpus run cannot promote without exact aggregation"],
    });
    expect(corpusEvidenceExitCode(evidence)).toBe(0);
  });

  it("fails integrity when a required locked input is missing", () => {
    const lab = manifestLab();
    const report = compileCorpusManifest(lab.manifest, { root: lab.root, lockPath: "lock.json", policyPath: "policy.json" });
    const evidence = corpusCompileEvidence(report, RUNNER);
    expect(report.missing).toEqual(["spec"]);
    expect(corpusEvidenceExitCode(evidence)).toBe(1);
    expect(evidence.integrity.verdict).toBe("fail");
  });

  it("binds the exact locked bytes, not a lossy UTF-8 round trip", () => {
    const bytes = Buffer.concat([
      Buffer.from("openapi: 3.0.0\ninfo:\n  title: Bytes\n  version: '1'\n  description: \"", "utf8"),
      Buffer.from([0xa9]),
      Buffer.from("\"\npaths: {}\n", "utf8"),
    ]);
    const lab = manifestLab(bytes);
    const report = compileCorpusManifest(lab.manifest, { root: lab.root, lockPath: "lock.json", policyPath: "policy.json" });
    expect(report.changed).toEqual([]);
    expect(report.missing).toEqual([]);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]?.inputSha256).toBe(sha256Bytes(bytes));
  });

  it("fails before parsing when current bytes differ from the lock", () => {
    const text = readFileSync(resolve("examples/widget/openapi.yaml"), "utf8");
    const lab = manifestLab(text);
    writeFileSync(join(lab.root, "spec.yaml"), `${text}\n# changed\n`);
    const report = compileCorpusManifest(lab.manifest, { root: lab.root, lockPath: "lock.json", policyPath: "policy.json" });
    expect(report.results).toHaveLength(0);
    expect(report.changed).toHaveLength(1);
    expect(corpusEvidenceExitCode(corpusCompileEvidence(report, RUNNER))).toBe(1);
  });

  it("refuses full-corpus promotion from a dirty runner even when every spec is clean", () => {
    const text = readFileSync(resolve("examples/widget/openapi.yaml"), "utf8");
    const lab = manifestLab(text);
    const report = compileCorpusManifest(lab.manifest, { root: lab.root, lockPath: "lock.json", policyPath: "policy.json" });
    const evidence = corpusCompileEvidence(report, { ...RUNNER, clean: false });
    expect(evidence.integrity.verdict).toBe("pass");
    expect(evidence.quality.verdict).toBe("pass");
    expect(evidence.promotion).toEqual({ verdict: "fail", reasons: ["runner worktree is dirty"] });
    expect(corpusEvidenceExitCode(evidence)).toBe(1);
  });

  it("binds promotion to the executed build tree and rejects a stale ignored dist", () => {
    const root = mkdtempSync(join(tmpdir(), "corpus-build-binding-"));
    const current = join(root, "dist");
    const fresh = join(root, "fresh-dist");
    mkdirSync(join(current, "src"), { recursive: true });
    mkdirSync(join(fresh, "src"), { recursive: true });
    writeFileSync(join(current, "src/cli.js"), "export const version = 1;\n");
    writeFileSync(join(fresh, "src/cli.js"), "export const version = 1;\n");
    const matched = compareCorpusBuildTrees(root, current, fresh, join(current, "src/cli.js"));
    expect(matched.fresh).toBe(true);
    expect(matched.entrypoint).toBe("dist/src/cli.js");

    writeFileSync(join(current, "src/cli.js"), "export const version = 0;\n");
    const stale = compareCorpusBuildTrees(root, current, fresh, join(current, "src/cli.js"));
    expect(stale.fresh).toBe(false);
    expect(stale.currentSha256).not.toBe(stale.freshSha256);
  });
});
