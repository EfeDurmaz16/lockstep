import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadCorpusLock, parseCorpusLock, type CorpusLock } from "../src/corpus-lock.js";
import { loadCorpusPolicyLock } from "../src/corpus-policy.js";
import { corpusPolicySha256, loadCorpusRegistry } from "../src/corpus-registry.js";

describe("tracked corpus freeze", () => {
  it("parses the committed manifest, content lock, and approved policy together", () => {
    const registry = loadCorpusRegistry("corpus/manifest.json");
    const content = loadCorpusLock(registry, "corpus/fetch-lock.json");
    const policy = loadCorpusPolicyLock(registry, "corpus/policy-lock.json");
    expect(content.lock.entries).toHaveLength(166);
    expect(content.lock.datasetSha256).toBe(registry.datasetSha256);
    expect(policy.lock.stages.compile.sha256).toBe(corpusPolicySha256(registry, "compile"));
    expect(policy.lock.stages.localConformance.sha256).toBe(corpusPolicySha256(registry, "localConformance"));
  });

  it.each([
    ["duplicate id", (lock: CorpusLock) => { lock.entries[1]!.id = lock.entries[0]!.id; }, /duplicate corpus lock id/],
    ["duplicate raw digest", (lock: CorpusLock) => { lock.entries[1]!.rawSha256 = lock.entries[0]!.rawSha256; }, /identical bytes/],
    ["duplicate canonical digest", (lock: CorpusLock) => { lock.entries[1]!.canonicalDocumentSha256 = lock.entries[0]!.canonicalDocumentSha256; }, /same canonical/],
    ["input set mismatch", (lock: CorpusLock) => { lock.inputSetSha256 = "0".repeat(64); }, /inputSetSha256/],
  ])("rejects a lock with %s", (_case, mutate, expected) => {
    const registry = loadCorpusRegistry("corpus/manifest.json");
    const lock = structuredClone(loadCorpusLock(registry, "corpus/fetch-lock.json").lock);
    mutate(lock);
    expect(() => parseCorpusLock(registry, JSON.stringify(lock))).toThrow(expected as RegExp);
  });

  it("rejects an intermediate symlink while reading the manifest", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-corpus-root-"));
    const outside = mkdtempSync(join(tmpdir(), "lockstep-corpus-outside-"));
    writeFileSync(join(outside, "manifest.json"), JSON.stringify({
      format: 1,
      dataset: "symlink-test-v1",
      updated: "2026-08-31",
      specs: [{ name: "Fixture", file: "fixture.json", kind: "test", why: "test" }],
    }));
    symlinkSync(outside, join(root, "linked"), "dir");
    expect(() => loadCorpusRegistry("linked/manifest.json", { root })).toThrow(/must not be a symlink/);
  });
});
