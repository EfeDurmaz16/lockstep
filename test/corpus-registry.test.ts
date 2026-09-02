import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalJson, loadCorpusRegistry } from "../src/corpus-registry.js";

function root(): string {
  return mkdtempSync(join(tmpdir(), "lockstep-registry-"));
}

function writeManifest(dir: string, specs: unknown[]): string {
  const path = join(dir, "manifest.json");
  writeFileSync(path, JSON.stringify({ format: 1, dataset: "test-v1", updated: "2026-08-31", specs }));
  return path;
}

const fixture = (name: string, file: string, extra: Record<string, unknown> = {}) => ({
  name,
  file,
  kind: "fixture",
  why: "test",
  ...extra,
});

describe("corpus registry", () => {
  it("normalizes the tracked manifest to a truthful unique-document denominator", () => {
    const registry = loadCorpusRegistry("corpus/manifest.json");
    expect(registry.declared).toBe(192);
    expect(registry.unique).toBe(166);
    expect(registry.aliasCount).toBe(26);
    const events = registry.specs.find((spec) => spec.url?.includes("1password.com/events"));
    expect(events?.id).toBe("1password-events");
    expect(events?.aliases).toEqual([expect.objectContaining({ id: "guru-1password-com-events" })]);
  });

  it("derives stable ids from repository paths, not display names", () => {
    const dir = root();
    const first = loadCorpusRegistry(writeManifest(dir, [fixture("Old label", "specs/api.yaml")]), { root: dir });
    const second = loadCorpusRegistry(writeManifest(dir, [fixture("New label", "specs/api.yaml")]), { root: dir });
    expect(first.specs[0]?.id).toBe("specs-api");
    expect(second.specs[0]?.id).toBe("specs-api");
    expect(first.datasetSha256).not.toBe(second.datasetSha256);
  });

  it.each([
    ["id", [fixture("One", "one.yaml", { id: "same" }), fixture("Two", "two.yaml", { id: "same" })]],
    ["name", [fixture("Same", "one.yaml"), fixture("Same", "two.yaml")]],
    ["file", [fixture("One", "same.yaml"), fixture("Two", "same.yaml")]],
  ])("rejects duplicate %s even when metadata otherwise looks valid", (_field, specs) => {
    const dir = root();
    expect(() => loadCorpusRegistry(writeManifest(dir, specs), { root: dir })).toThrow(/duplicate corpus/);
  });

  it("collapses a repeated source into explicit evidence aliases without increasing the denominator", () => {
    const dir = root();
    const url = "https://api.apis.guru/v2/specs/example.test/1/openapi.json";
    const registry = loadCorpusRegistry(writeManifest(dir, [
      fixture("Canonical", "canonical.json", { url }),
      fixture("Mirror label", "mirror.json", { url }),
    ]), { root: dir });
    expect(registry.declared).toBe(2);
    expect(registry.unique).toBe(1);
    expect(registry.specs[0]?.aliases).toHaveLength(1);
  });

  it("rejects aliases that disagree on quarantine policy", () => {
    const dir = root();
    const url = "https://api.apis.guru/v2/specs/example.test/1/openapi.json";
    const specs = [
      fixture("Canonical", "canonical.json", { url }),
      fixture("Alias", "alias.json", { url, quarantine: { localConformance: { reason: "slow" } } }),
    ];
    expect(() => loadCorpusRegistry(writeManifest(dir, specs), { root: dir })).toThrow(/disagree on quarantine policy/);
  });

  it.each([
    ["path escape", fixture("Bad", "../bad.yaml")],
    ["absolute path", fixture("Bad", "/tmp/bad.yaml")],
    ["HTTP source", fixture("Bad", "bad.yaml", { url: "http://example.com/openapi.yaml" })],
    ["credential source", fixture("Bad", "bad.yaml", { url: "https://user:pass@example.com/openapi.yaml" })],
    ["query credential source", fixture("Bad", "bad.yaml", { url: "https://example.com/openapi.yaml?token=sentinel" })],
    ["fragment source", fixture("Bad", "bad.yaml", { url: "https://example.com/openapi.yaml#latest" })],
    ["unknown field", fixture("Bad", "bad.yaml", { surprise: true })],
  ])("rejects %s", (_case, spec) => {
    const dir = root();
    expect(() => loadCorpusRegistry(writeManifest(dir, [spec]), { root: dir })).toThrow();
  });

  it("canonicalizes JSON without emitting JavaScript undefined", () => {
    expect(canonicalJson({ z: undefined, a: [1, undefined], b: "ok" })).toBe('{"a":[1,null],"b":"ok"}');
  });
});
