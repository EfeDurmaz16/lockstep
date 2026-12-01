// The release train's rolling branch rules (design-pr8 3.12) against the GitHub fake on a real loopback socket,
// and the train file reader. Acme v1 kit at 1.4.0 in each target repository; the changes are labeled singles.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { gitBlobId, sha256Hex } from "../src/kit/manifest.js";
import { loadTrain, parseTrain, type TrainManifest, type TrainTarget } from "../src/train/manifest.js";
import { assertBranchAllowed } from "../src/train/rolling-pr.js";
import { FakeGitHub } from "./helpers/github-fake.js";
import { cleanup, kitOf, specOf, tempDir, trainRun, withSealedEdit } from "./helpers/train-fixture.js";

const REPO = "acme/acme-node";
let kit: Record<string, string>;
let fake: FakeGitHub | undefined;

beforeAll(() => {
  kit = kitOf();
}, 60_000);
afterAll(cleanup);
afterEach(async () => {
  await fake?.stop();
  fake = undefined;
});

function manifest(target: Partial<TrainTarget> = {}): TrainManifest {
  return { schema: "lockstep.train/v1", path: "/dev/null/train.yml", targets: [{ id: "node", kind: "sdk", language: "ts", repo: REPO, path: "", ownership: "generated", versionPolicy: "independent", ...target }] };
}

async function seeded(files: Record<string, string>): Promise<FakeGitHub> {
  fake = new FakeGitHub();
  fake.seedRepo(REPO, files);
  await fake.start();
  return fake;
}

function prefixed(files: Record<string, string>, prefix: string): Record<string, string> {
  return Object.fromEntries(Object.entries(files).map(([path, text]) => [`${prefix}/${path}`, text]));
}

describe("the train refuses before any write", () => {
  it("refuses a branch outside lockstep/ before any request", async () => {
    const github = await seeded(kit);
    const [plan] = await trainRun(github, manifest({ branch: "sync/node" }), "T01");
    expect(plan!.action).toMatchObject({ kind: "blocked", why: "branch-not-allowed" });
    expect(github.requests).toEqual([]);
    expect(() => assertBranchAllowed("main")).toThrow(/lockstep\//);
    expect(() => assertBranchAllowed("lockstep/")).toThrow();
    expect(() => assertBranchAllowed("lockstep/../main")).toThrow();
    expect(() => assertBranchAllowed("lockstep/node")).not.toThrow();
  });

  it("refuses a change under .github/workflows before any write", async () => {
    const github = await seeded(prefixed(kit, ".github/workflows/kit"));
    const [plan] = await trainRun(github, manifest({ path: ".github/workflows/kit" }), "T01");
    expect(plan!.action).toMatchObject({ kind: "blocked", why: "workflow-path" });
    expect(github.writes()).toEqual([]);
    expect(github.pulls(REPO)).toEqual([]);
  });

  it("blocks a repository with no artifact-manifest.json", async () => {
    const github = await seeded({ "README.md": "# node\n" });
    const [plan] = await trainRun(github, manifest(), "T01");
    expect(plan!.action).toMatchObject({ kind: "blocked", why: "no-record" });
    expect(github.writes()).toEqual([]);
  });

  it("reads nothing and sends nothing without a token", async () => {
    const github = await seeded(kit);
    const [plan] = await trainRun(github, manifest(), "T01", { token: null });
    expect(plan!.action).toMatchObject({ kind: "blocked", why: "unreadable" });
    expect(github.requests).toEqual([]);
  });

  it("sends nothing on a dry run and plans the pull request", async () => {
    const github = await seeded(kit);
    const [plan] = await trainRun(github, manifest(), "T01", { write: false });
    expect(plan!.action).toMatchObject({ kind: "open-pr", branch: "lockstep/node" });
    expect(plan!.writes).toBeGreaterThan(0);
    expect(github.writes()).toEqual([]);
  });
});

describe("one rolling pull request per target, updated in place", () => {
  it("updates the same pull request, one commit on the base tip, when the spec changes again", async () => {
    const github = await seeded(kit);
    await trainRun(github, manifest(), "T01");
    const number = github.pulls(REPO)[0]!.number;
    const [plan] = await trainRun(github, manifest(), "T05");
    expect(plan!.action.kind).toBe("update-pr");
    expect(github.pulls(REPO)).toHaveLength(1);
    expect(github.pulls(REPO)[0]!.number).toBe(number);
    expect(github.commitOn(REPO, "lockstep/node")?.parents).toEqual([github.branchSha(REPO, "main")]);
    expect(github.pulls(REPO)[0]!.body).toContain(plan!.digest);
  });

  it("adds one commit on top of a human commit when the base has not moved", async () => {
    const github = await seeded(kit);
    await trainRun(github, manifest(), "T01");
    const human = github.commitFiles(REPO, "lockstep/node", { "NOTES.md": "reviewed by a person\n" }, "docs: notes from review");
    const [plan] = await trainRun(github, manifest(), "T05");
    expect(plan!.action.kind).toBe("update-pr");
    expect(github.commitOn(REPO, "lockstep/node")?.parents).toEqual([human]);
    expect(github.filesOn(REPO, "lockstep/node")["NOTES.md"]).toBe("reviewed by a person\n");
    expect(github.pulls(REPO)).toHaveLength(1);
  });

  it("blocks and asks once when a human commit sits on the branch and the base moved", async () => {
    const github = await seeded(kit);
    await trainRun(github, manifest(), "T01");
    const tip = github.commitFiles(REPO, "lockstep/node", { "NOTES.md": "mine\n" }, "docs: mine");
    github.commitFiles(REPO, "main", { "CONTRIBUTING.md": "be kind\n" }, "docs: contributing");
    const [plan] = await trainRun(github, manifest(), "T05");
    expect(plan!.action).toMatchObject({ kind: "blocked", why: "human-commits-and-base-moved" });
    expect(github.branchSha(REPO, "lockstep/node")).toBe(tip);
    const number = github.pulls(REPO)[0]!.number;
    expect(github.comments(REPO).filter((row) => row.issue === number)).toHaveLength(1);
    github.clearRequests();
    await trainRun(github, manifest(), "T05");
    expect(github.writes()).toEqual([]);
    expect(github.comments(REPO).filter((row) => row.issue === number)).toHaveLength(1);
  });

  it("does not reopen a pull request a human closed for the same change", async () => {
    const github = await seeded(kit);
    await trainRun(github, manifest(), "T01");
    github.closePull(REPO, github.pulls(REPO)[0]!.number);
    github.clearRequests();
    const [plan] = await trainRun(github, manifest(), "T01");
    expect(plan!.action).toMatchObject({ kind: "blocked", why: "pull-closed" });
    expect(github.writes()).toEqual([]);
  });

  it("removes a generated file the new kit no longer writes, and leaves files it does not own", async () => {
    const record = JSON.parse(kit["artifact-manifest.json"]!) as { files: Array<{ path: string; bytes: number; sha256: string; gitBlob: string }> };
    const gone = "docs/retired.md";
    const text = "# retired\n";
    record.files.push({ path: gone, bytes: text.length, sha256: sha256Hex(text), gitBlob: gitBlobId(Buffer.from(text)) });
    record.files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const github = await seeded({ ...kit, "artifact-manifest.json": `${JSON.stringify(record, null, 2)}\n`, [gone]: text, "NOTES.md": "mine\n" });
    const [plan] = await trainRun(github, manifest(), "T01");
    expect(plan!.changes).toContainEqual({ path: gone, remove: true });
    const branch = github.filesOn(REPO, "lockstep/node");
    expect(gone in branch).toBe(false);
    expect(branch["NOTES.md"]).toBe("mine\n");
  });

  it("lists the hand edits a generated target overwrites", async () => {
    const edited = "sdk.ts";
    const github = await seeded({ ...kit, [edited]: `${kit[edited]}// local patch\n` });
    const [plan] = await trainRun(github, manifest(), "T01");
    expect(plan!.overwritten).toContain(edited);
    expect(plan!.body).toContain("Hand edits this pull request overwrites");
    expect(github.filesOn(REPO, "lockstep/node")[edited]).not.toContain("// local patch");
  });
});

describe("a generated-with-custom target", () => {
  it("keeps its sealed edits and lists the planted conflict in the pull request body", async () => {
    // Plant an edit on a line the change rewrites: the first line of a TypeScript resource file that T05 changes.
    const head = kitOf(specOf("T05"));
    const file = Object.keys(kit).filter((path) => path.startsWith("sdk/") && path.endsWith(".ts") && head[path] !== undefined && head[path] !== kit[path]).sort()[0]!;
    const before = kit[file]!.split("\n");
    const after = head[file]!.split("\n");
    const at = before.findIndex((line, index) => line !== after[index]);
    expect(at).toBeGreaterThanOrEqual(0);
    const custom = withSealedEdit(kit, file, (text) => {
      const lines = text.split("\n");
      lines[at] = `${lines[at]} // ours`;
      return lines.join("\n");
    });
    const sealedToo = withSealedEdit(custom, "ci/canonicalize-npm.mjs", (text) => `${text}// kept\n`);
    // withSealedEdit writes one seal: put both entries into it.
    const seal = JSON.parse(custom[".lockstep/custom.json"]!) as { files: Record<string, unknown> };
    const seal2 = JSON.parse(sealedToo[".lockstep/custom.json"]!) as { files: Record<string, unknown> };
    const both: Record<string, string> = { ...sealedToo, ".lockstep/custom.json": `${JSON.stringify({ ...seal2, files: { ...seal.files, ...seal2.files } }, null, 2)}\n` };
    const github = await seeded(both);
    const [plan] = await trainRun(github, manifest({ ownership: "generated-with-custom" }), "T05");
    expect(plan!.action).toMatchObject({ kind: "open-pr", conflicts: 1 });
    const pull = github.pulls(REPO)[0]!;
    expect(pull.body).toContain("### Conflicts (1)");
    expect(pull.body).toContain(`\`${file}\``);
    const branch = github.filesOn(REPO, "lockstep/node");
    expect(branch[file]).toMatch(/^<{7} /m);
    expect(branch["ci/canonicalize-npm.mjs"]).toBe(both["ci/canonicalize-npm.mjs"]);
  });
});

describe("the train file", () => {
  it("parses targets with their defaults and refuses a typo", () => {
    const text = "schema: lockstep.train/v1\nspec: ../openapi.yaml\ntargets:\n  - id: node\n    repo: acme/acme-node\n    language: typescript\n    ownership: generated-with-custom\n    versionPolicy: independent\n  - id: py-hand\n    repo: acme/acme-py\n    language: py\n    ownership: handwritten\n    checkout: ../clients/python\n";
    const parsed = parseTrain(text, "/work/api/.lockstep/train.yml");
    expect(parsed.spec).toBe("/work/openapi.yaml");
    expect(parsed.targets[0]).toMatchObject({ id: "node", kind: "sdk", language: "ts", path: "", ownership: "generated-with-custom", versionPolicy: "independent" });
    expect(parsed.targets[1]).toMatchObject({ language: "python", ownership: "handwritten", versionPolicy: "kit", checkout: "/work/clients/python" });
    expect(() => parseTrain(text.replace("versionPolicy: independent", "versionPolcy: independent"), "/x/train.yml")).toThrow(/unknown key "versionPolcy"/);
    expect(() => parseTrain(text.replace("ownership: handwritten", "ownership: handwritten\n    kind: cli"), "/x/train.yml")).toThrow(/only an sdk target can be handwritten/);
    expect(() => parseTrain("schema: lockstep.train/v2\ntargets: []\n", "/x/train.yml")).toThrow(/schema must be lockstep.train\/v1/);
    expect(() => parseTrain(text.replace("acme/acme-node", "acme"), "/x/train.yml")).toThrow(/owner\/name/);
    expect(() => parseTrain(`${text}  - id: node\n    repo: a/b\n`, "/x/train.yml")).toThrow(/used twice/);
  });

  it("reads the example legacy fleet file as targets, with a notice", () => {
    const dir = tempDir();
    mkdirSync(join(dir, ".lockstep"));
    writeFileSync(join(dir, ".lockstep", "fleet.yml"), readFileSync(resolve("examples/harbor/fleet.yml"), "utf8"));
    const loaded = loadTrain(dir)!;
    expect(loaded.legacy?.notice).toContain("is the old fleet file; the train reads it as 3 targets");
    expect(loaded.targets.map((target) => [target.id, target.ownership, target.language ?? null, target.versionPolicy])).toEqual([
      ["kit", "generated", null, "independent"],
      ["python", "handwritten", "python", "independent"],
      ["typescript", "handwritten", "ts", "independent"],
    ]);
    expect(loaded.targets[1]!.checkout).toBe(join(dir, "clients/python"));
    writeFileSync(join(dir, ".lockstep", "train.yml"), "schema: lockstep.train/v1\ntargets:\n  - id: only\n    repo: a/b\n");
    expect(loadTrain(dir)!.targets.map((target) => target.id)).toEqual(["only"]);
  });
});
