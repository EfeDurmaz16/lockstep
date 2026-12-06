// mergeKit properties (design-pr8 3.10, stage K2): 300 seeded cases of hand edits, deletes, added files,
// ignore globs and spec edits, merged with the real git merge-file through runtime.spawn.
//   1. merge is idempotent: a second plan over the tree the first one wrote writes, removes and seals nothing new;
//   2. no ignored or user path is ever written or removed;
//   3. with no edits the result is exactly the new kit;
//   4. a generated file the user deleted is never written again.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ARTIFACT_MANIFEST_FILE, manifestFile, type ArtifactManifestV2 } from "../src/kit/manifest.js";
import { gitMergeFile, mergeKit, type MergePlan, type ThreeWay } from "../src/kit/merge.js";
import { sha256Hex as sha256 } from "../src/kit/manifest.js";
import type { GitReader } from "../src/kit/pristine.js";
import { classify, CUSTOM_FILE, emptySeal, formatSeal, IGNORE_FILE, ownershipOf, PRISTINE_DIR, readSeal, type CustomSeal } from "../src/kit/ownership.js";
import { treeOfFiles } from "../src/kit/tree.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { seededRandom } from "../src/stats/sample.js";

const CASES = 300;
const scratch = mkdtempSync(join(tmpdir(), "lockstep-kit-merge-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const runtime = createRuntimeContext({ cwd: scratch, processEnv: { PATH: process.env.PATH }, cacheDir: join(scratch, "cache") });
const merge: ThreeWay = gitMergeFile(runtime, scratch);

type Files = Record<string, string>;
const DIGEST = `sha256:${"0".repeat(64)}` as const;
/** Generated paths: an owned package dir, dist/, plain kit files, and one under the default user glob custom/**. */
const POOL = ["README.md", "sdk/client.ts", "sdk/resources/notes.ts", "src/acme/client.py", "src/acme/types.py", "dist/sdk.mjs", "go/client.go", "docs/api.md", "custom/generated.ts", "CHANGELOG.md"];

function manifestOf(files: Files): ArtifactManifestV2 {
  return {
    format: 2,
    generator: { name: "lockstep", version: "0.0.0-test", contract: 1, tree: DIGEST },
    graph: DIGEST,
    inputs: { fingerprint: DIGEST, spec: DIGEST, project: null, lock: null, release: DIGEST, pins: DIGEST },
    files: Object.keys(files).filter((path) => path !== ARTIFACT_MANIFEST_FILE).sort().map((path) => manifestFile(path, files[path]!)),
  };
}

/** A kit: its files plus the record over them, the way generateKit renders it last. */
function kitOf(files: Files): { files: Files; manifest: ArtifactManifestV2 } {
  const manifest = manifestOf(files);
  return { files: { ...files, [ARTIFACT_MANIFEST_FILE]: `${JSON.stringify(manifest)}\n` }, manifest };
}

function pick<T>(random: () => number, items: readonly T[]): T {
  return items[Math.floor(random() * items.length)]!;
}

function body(random: () => number, name: string): string {
  const lines = 6 + Math.floor(random() * 10);
  return `${Array.from({ length: lines }, (_, index) => `${name} line ${index}`).join("\n")}\n`;
}

function editLine(text: string, random: () => number, label: string): string {
  const lines = text.split("\n");
  const at = Math.floor(random() * (lines.length - 1));
  const roll = random();
  if (roll < 0.5) lines[at] = `${lines[at]} ${label}`;
  else if (roll < 0.8) lines.splice(at, 0, label);
  else lines.splice(at, 1);
  return lines.join("\n");
}

/** The files a plan leaves: the tree with the plan's writes, removes, seal and pristine copies applied. */
function applyPlan(tree: Files, plan: MergePlan): Files {
  const out: Files = { ...tree };
  for (const [path, text] of Object.entries(plan.write)) out[path] = text;
  for (const path of plan.remove) delete out[path];
  for (const [path, text] of Object.entries(plan.pristine.write)) out[`${PRISTINE_DIR}/${path}`] = text;
  for (const path of plan.pristine.remove) delete out[`${PRISTINE_DIR}/${path}`];
  if (Object.keys(plan.seal.files).length) out[CUSTOM_FILE] = formatSeal(plan.seal);
  else delete out[CUSTOM_FILE];
  return out;
}

async function plan(tree: Files, kit: { files: Files; manifest: ArtifactManifestV2 }, previous: ArtifactManifestV2 | undefined, seal: CustomSeal, git?: GitReader): Promise<MergePlan> {
  const view = treeOfFiles(tree);
  const ownership = ownershipOf(view, Object.keys(kit.files), previous, undefined);
  return mergeKit(view, kit, previous, ownership, seal, { merge, ...(git ? { git } : {}) });
}

/** A history with one commit that holds the old kit. */
function historyOf(files: Files): GitReader {
  const commit = "a".repeat(40);
  return {
    log: async () => [commit],
    show: async (at, path) => (at === commit ? files[path] : undefined),
  };
}

interface Case { tree: Files; seal: CustomSeal; git?: GitReader; old: { files: Files; manifest: ArtifactManifestV2 }; next: { files: Files; manifest: ArtifactManifestV2 }; deleted: string[]; userFiles: string[]; edited: boolean }

/** One seeded case: an old kit the user received, the user's changes, and the kit a spec edit generates now. */
function caseOf(seed: number): Case {
  const random = seededRandom(`k2-merge-${seed}`);
  const oldFiles: Files = {};
  for (const path of POOL) if (random() < 0.7) oldFiles[path] = body(random, path);
  if (!Object.keys(oldFiles).length) oldFiles["README.md"] = body(random, "README.md");
  const old = kitOf(oldFiles);

  // The spec edit: change, add and drop generated files.
  const nextFiles: Files = {};
  for (const [path, text] of Object.entries(oldFiles)) {
    const roll = random();
    if (roll < 0.1) continue;
    nextFiles[path] = roll < 0.55 ? editLine(text, random, "theirs") : text;
  }
  for (const path of POOL) if (!(path in oldFiles) && random() < 0.2) nextFiles[path] = body(random, `${path} new`);
  const next = kitOf(nextFiles);

  // The user's tree: the old kit, then hand edits, deletes, own files and sometimes an ignore glob.
  const tree: Files = { ...old.files };
  const edited = random() < 0.85;
  const deleted: string[] = [];
  const userFiles: string[] = [];
  const seal = emptySeal();
  // Where the base of an edit is found: a saved copy an earlier generate sealed, git history, or nowhere.
  const baseFrom = random();
  if (edited) {
    for (const path of Object.keys(oldFiles)) {
      const roll = random();
      if (roll < 0.25) {
        tree[path] = editLine(tree[path]!, random, "mine");
        if (baseFrom < 0.5 && classify(path, ownershipOf(treeOfFiles({}), Object.keys(oldFiles), undefined, undefined)) === "generated") {
          tree[`${PRISTINE_DIR}/${path}`] = oldFiles[path]!;
          seal.files[path] = { kind: "edit", base: sha256(oldFiles[path]!), mine: sha256(tree[path]!) };
        }
      } else if (roll < 0.33) {
        delete tree[path];
        deleted.push(path);
      }
    }
    for (const path of ["src/acme/helpers.py", "custom/mine.ts", "sdk/helpers/own.ts", "notes.txt"]) {
      if (random() < 0.4) {
        tree[path] = `${path} is mine\n`;
        userFiles.push(path);
      }
    }
    // A new generated file where the user already has one.
    for (const path of Object.keys(nextFiles)) {
      if (!(path in oldFiles) && random() < 0.3) {
        tree[path] = `${path} was mine first\n`;
        userFiles.push(path);
      }
    }
    if (random() < 0.3) tree[IGNORE_FILE] = `${pick(random, ["dist/", "*.md", "go/client.go", "src/acme/types.py"])}\n`;
  }
  if (Object.keys(seal.files).length) tree[CUSTOM_FILE] = formatSeal(seal);
  return { tree, seal, ...(baseFrom >= 0.5 && baseFrom < 0.8 ? { git: historyOf(oldFiles) } : {}), old, next, deleted, userFiles, edited };
}

describe("mergeKit properties (300 seeded cases)", () => {
  it("is idempotent, never writes or removes an ignored or user path, and with no edits gives the new kit", async () => {
    let conflicts = 0;
    let merged = 0;
    let kept = 0;
    for (let seed = 0; seed < CASES; seed += 1) {
      const c = caseOf(seed);
      const label = `seed ${seed}`;
      const first = await plan(c.tree, c.next, c.old.manifest, c.seal, c.git);
      conflicts += first.conflicts.length;
      merged += first.outcomes.filter((row) => row.result === "merged").length;
      kept += first.outcomes.filter((row) => row.result === "kept-custom").length;

      // 2: ignored and user paths are never touched.
      const ownership = ownershipOf(treeOfFiles(c.tree), Object.keys(c.next.files), c.old.manifest, undefined);
      for (const path of [...Object.keys(first.write), ...first.remove]) {
        const cls = classify(path, ownership);
        expect(cls === "ignored" || (cls === "user" && !path.endsWith(".lockstep-new")), `${label}: ${path} is ${cls}`).toBe(false);
      }
      for (const path of c.userFiles) {
        if (!(path in c.old.files)) {
          // A file the user wrote where a new generated one wants to be: kept as it is.
          expect(first.write[path], `${label}: ${path}`).toBeUndefined();
          expect(first.remove, label).not.toContain(path);
        }
      }
      // 4: a deleted generated file stays deleted.
      for (const path of c.deleted) expect(first.write[path], `${label}: ${path}`).toBeUndefined();

      // 1: idempotent.
      const after = applyPlan(c.tree, first);
      const second = await plan(after, c.next, c.next.manifest, readSeal(treeOfFiles(after)), c.git);
      expect({ label, write: Object.keys(second.write), remove: second.remove, pristine: second.pristine }).toEqual({ label, write: [], remove: [], pristine: { write: {}, remove: [] } });
      expect(formatSeal(second.seal), label).toBe(formatSeal(first.seal));
      expect(second.conflicts.map((row) => row.path), label).toEqual(first.conflicts.map((row) => row.path));

      // 3: no edits gives exactly the new kit, minus the paths a glob gives the user.
      if (!c.edited) {
        expect(first.conflicts, label).toEqual([]);
        const expected = Object.fromEntries(Object.entries(c.next.files).filter(([path]) => classify(path, ownership) === "generated" || path === ARTIFACT_MANIFEST_FILE));
        const kept = Object.fromEntries(Object.entries(c.old.files).filter(([path]) => classify(path, ownership) !== "generated" && path !== ARTIFACT_MANIFEST_FILE));
        expect(after, label).toEqual({ ...expected, ...kept });
      }
    }
    // The cases exercise every branch that matters.
    expect(conflicts).toBeGreaterThan(10);
    expect(merged).toBeGreaterThan(10);
    expect(kept).toBeGreaterThan(10);
  }, 300_000);
});
