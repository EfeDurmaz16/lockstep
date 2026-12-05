// The kit record, format 2 (design-pr8 2.8, stage K1): render, read, the format 1 reader, the compat view.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { fixedGeneratorRef, GENERATOR_CONTRACT } from "../src/generator-identity.js";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { generateKit } from "../src/kit/generate.js";
import { inputDigests, inputsFingerprint, inputsOf } from "../src/kit/inputs.js";
import { ARTIFACT_MANIFEST_FILE, gitBlobId, manifestFile, readArtifactManifest, renderArtifactManifest, type ArtifactManifestV2 } from "../src/kit/manifest.js";
import { treeOfFiles } from "../src/kit/tree.js";
import { parseArtifactManifest } from "../src/release-artifacts.js";

const HARBOR = resolve("examples/harbor/openapi.yaml");
const V1 = (name: string): string => readFileSync(resolve(`test/fixtures/manifest-v1/${name}/artifact-manifest.json`), "utf8");

/** Harbor's kit files, and the user-owned ones (hooks stubs, design-pr6) the record does not list. */
function harborFiles(): { files: Record<string, string>; userOwned: Set<string> } {
  const text = readFileSync(HARBOR, "utf8");
  const inputs = { ...inputsOf({}, { cwd: resolve("."), project: null, specOverride: HARBOR, specText: text, sanitizeIds: true }), generator: fixedGeneratorRef() };
  const view = legacyApi(HARBOR, { text });
  const files: Record<string, string> = {};
  const userOwned = new Set<string>();
  for (const file of generateKit(graphOfView(view), inputs, { view }).files()) {
    files[file.path] = file.text();
    if (file.ownership === "user") userOwned.add(file.path);
  }
  return { files, userOwned };
}

describe("artifact-manifest.json format 2", () => {
  const { files, userOwned } = harborFiles();
  const manifest = JSON.parse(files[ARTIFACT_MANIFEST_FILE]!) as ArtifactManifestV2;

  it("records the generator, the graph, the input digests and every other file with its git blob id", () => {
    expect(manifest.format).toBe(2);
    expect(manifest.generator).toEqual(fixedGeneratorRef());
    expect(manifest.generator.contract).toBe(GENERATOR_CONTRACT);
    expect(manifest.graph).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(manifest.inputs.fingerprint).toBe(inputsFingerprint(manifest.inputs));
    // Every file but the record and the user-owned hooks stubs, which are the user's once written.
    expect(userOwned.size).toBeGreaterThan(0);
    expect(manifest.files.map((file) => file.path)).toEqual(Object.keys(files).filter((path) => path !== ARTIFACT_MANIFEST_FILE && !userOwned.has(path)).sort());
    expect(manifest.files.some((file) => file.path === "release-manifest.json")).toBe(true);
    for (const file of manifest.files) expect(file).toEqual(manifestFile(file.path, files[file.path]!));
    // git's own blob id for the same bytes.
    const readme = files["README.md"]!;
    const git = spawnSync("git", ["hash-object", "--stdin"], { input: readme, encoding: "utf8" });
    expect(git.status).toBe(0);
    expect(gitBlobId(Buffer.from(readme))).toBe(git.stdout.trim());
  }, 60_000);

  it("digests the inputs as the kit holds them, so the record of the record's own files is a fixed point", () => {
    const again = renderArtifactManifest({ files: Object.entries(files).filter(([path]) => !userOwned.has(path)).map(([path, text]) => ({ path, text })), graph: manifest.graph }, {
      ...inputsOf({}, { cwd: resolve("."), project: null, specOverride: HARBOR, specText: readFileSync(HARBOR, "utf8"), sanitizeIds: true }),
      generator: fixedGeneratorRef(),
    });
    expect(again).toBe(files[ARTIFACT_MANIFEST_FILE]);
    const digests = inputDigests(
      { ...inputsOf({}, { cwd: resolve("."), project: null, specOverride: HARBOR, specText: readFileSync(HARBOR, "utf8").trimEnd(), sanitizeIds: true }) },
      (path) => files[path],
    );
    // The stored copy gets a final newline; a spec without one has the same digest.
    expect(digests.spec).toBe(manifest.inputs.spec);
    expect(digests.lock).not.toBeNull();
    expect(digests.project).not.toBeNull();
  }, 60_000);

  it("reads a format 2 record back, and refuses a forged fingerprint, an unsafe path and an unsorted list", () => {
    const read = readArtifactManifest(treeOfFiles(files));
    expect(read).toEqual({ ok: true, manifest, from: 2 });
    const forged = { ...manifest, inputs: { ...manifest.inputs, spec: `sha256:${"0".repeat(64)}` } };
    expect(readArtifactManifest(treeOfFiles({ [ARTIFACT_MANIFEST_FILE]: JSON.stringify(forged) }))).toMatchObject({ ok: false, problem: "invalid", detail: expect.stringContaining("fingerprint") });
    const unsafe = { ...manifest, files: [{ ...manifest.files[0]!, path: "../escape" }] };
    expect(readArtifactManifest(treeOfFiles({ [ARTIFACT_MANIFEST_FILE]: JSON.stringify(unsafe) }))).toMatchObject({ ok: false, detail: expect.stringContaining("unsafe path") });
    const unsorted = { ...manifest, files: [...manifest.files].reverse() };
    expect(readArtifactManifest(treeOfFiles({ [ARTIFACT_MANIFEST_FILE]: JSON.stringify(unsorted) }))).toMatchObject({ ok: false, detail: expect.stringContaining("sorted") });
    expect(readArtifactManifest(treeOfFiles({}))).toMatchObject({ ok: false, problem: "missing" });
    expect(readArtifactManifest(treeOfFiles({ [ARTIFACT_MANIFEST_FILE]: "{" }))).toMatchObject({ ok: false, problem: "invalid" });
  }, 60_000);

  it("gives publish, the artifact proof and the quality gate the view they read", () => {
    const view = parseArtifactManifest(JSON.parse(files[ARTIFACT_MANIFEST_FILE]!));
    expect(view).toMatchObject({ format: 2, irFormat: 2, self: "excluded", irSha256: manifest.graph.slice("sha256:".length) });
    expect(view.files).toEqual(manifest.files.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })));
  }, 60_000);
});

describe("artifact-manifest.json format 1", () => {
  for (const name of ["harbor", "widget"]) {
    it(`reads the ${name} record written by Lockstep 0.2.0 into the format 2 shape`, () => {
      const raw = JSON.parse(V1(name)) as { irSha256: string; files: Array<{ path: string; bytes: number; sha256: string }> };
      const read = readArtifactManifest(treeOfFiles({ [ARTIFACT_MANIFEST_FILE]: V1(name) }));
      expect(read.ok).toBe(true);
      if (!read.ok) return;
      expect(read.from).toBe(1);
      expect(read.manifest.generator).toEqual({ name: "lockstep", version: "0.2.0", contract: 0 });
      expect(read.manifest.graph).toBe(`sha256:${raw.irSha256}`);
      expect(read.manifest.inputs).toEqual({ fingerprint: "sha256:", spec: "sha256:", project: null, lock: null, release: "sha256:", pins: "sha256:" });
      expect(read.manifest.files.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 }))).toEqual(raw.files);
      const view = parseArtifactManifest(JSON.parse(V1(name)));
      expect(view).toMatchObject({ format: 1, irFormat: 2, irSha256: raw.irSha256, generator: { version: "0.2.0", contract: 0 } });
    });
  }
});
