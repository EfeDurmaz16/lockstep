// The pristine base of an edit (design-pr8 3.10, stage K2): each source in order, each hash-checked, and git
// history read through runtime.spawn from a real repository.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ARTIFACT_MANIFEST_FILE } from "../src/kit/manifest.js";
import { PRISTINE_DIR } from "../src/kit/ownership.js";
import { sha256Hex as sha256 } from "../src/kit/manifest.js";
import { baseOf, gitReaderFor, type GitReader } from "../src/kit/pristine.js";
import { treeOfFiles } from "../src/kit/tree.js";
import { createRuntimeContext } from "../src/runtime/context.js";

const scratch = mkdtempSync(join(tmpdir(), "lockstep-kit-pristine-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const runtime = createRuntimeContext({ cwd: scratch, processEnv: { PATH: process.env.PATH }, cacheDir: join(scratch, "cache") });

const ORIGINAL = "export const a = 1;\n";
const EDITED = "export const a = 2;\n";
const NEXT = "export const a = 1;\nexport const b = 1;\n";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=k2", "-c", "user.email=k2@test", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
}

describe("baseOf", () => {
  const wanted = sha256(ORIGINAL);

  it("takes the committed file when it was never edited", async () => {
    expect(await baseOf("a.ts", wanted, { tree: treeOfFiles({ "a.ts": ORIGINAL }) })).toEqual({ text: ORIGINAL, source: "committed" });
  });

  it("takes the saved copy, then the new output, and checks each hash", async () => {
    const saved = treeOfFiles({ "a.ts": EDITED, [`${PRISTINE_DIR}/a.ts`]: ORIGINAL });
    expect(await baseOf("a.ts", wanted, { tree: saved, newPristine: NEXT })).toEqual({ text: ORIGINAL, source: "saved-copy" });
    const wrongCopy = treeOfFiles({ "a.ts": EDITED, [`${PRISTINE_DIR}/a.ts`]: "tampered\n" });
    expect(await baseOf("a.ts", wanted, { tree: wrongCopy, newPristine: ORIGINAL })).toEqual({ text: ORIGINAL, source: "unchanged-output" });
    expect(await baseOf("a.ts", wanted, { tree: wrongCopy, newPristine: NEXT })).toEqual({ source: "none" });
  });

  it("falls back to git history last, and only to bytes with the wanted hash", async () => {
    const calls: string[] = [];
    const history: GitReader = {
      log: async (path, limit) => {
        calls.push(`log ${path} ${limit}`);
        return ["c2", "c1"];
      },
      show: async (commit) => (commit === "c2" ? "not it\n" : ORIGINAL),
    };
    expect(await baseOf("a.ts", wanted, { tree: treeOfFiles({ "a.ts": EDITED }), newPristine: NEXT, git: history })).toEqual({ text: ORIGINAL, source: "git-history" });
    expect(calls).toEqual([`log ${ARTIFACT_MANIFEST_FILE} 20`]);
  });
});

describe("gitReaderFor", () => {
  it("is undefined outside a repository", () => {
    const dir = join(scratch, "plain");
    mkdirSync(dir, { recursive: true });
    expect(gitReaderFor(dir, runtime)).toBeUndefined();
  });

  it("reads the newest commits that touched the record and the file at each, for a kit inside a repository", async () => {
    const repo = join(scratch, "repo");
    const kit = join(repo, "sdk");
    mkdirSync(kit, { recursive: true });
    git(repo, "init", "-q");
    writeFileSync(join(kit, "a.ts"), ORIGINAL);
    writeFileSync(join(kit, ARTIFACT_MANIFEST_FILE), "{\"n\":1}\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "one");
    writeFileSync(join(kit, "a.ts"), EDITED);
    git(repo, "commit", "-qam", "edit only");
    writeFileSync(join(kit, "a.ts"), NEXT);
    writeFileSync(join(kit, ARTIFACT_MANIFEST_FILE), "{\"n\":2}\n");
    git(repo, "commit", "-qam", "two");
    const reader = gitReaderFor(kit, runtime)!;
    expect(reader).toBeDefined();
    const commits = await reader.log(ARTIFACT_MANIFEST_FILE, 20);
    expect(commits).toHaveLength(2);
    expect(await reader.show(commits[0]!, "a.ts")).toBe(NEXT);
    expect(await reader.show(commits[1]!, "a.ts")).toBe(ORIGINAL);
    expect(await reader.show(commits[1]!, "missing.ts")).toBeUndefined();
    expect(await reader.show("not-a-commit", "a.ts")).toBeUndefined();
    expect(await reader.log(ARTIFACT_MANIFEST_FILE, 1)).toEqual([commits[0]]);
    // The working tree holds NEXT; the edit sat on ORIGINAL, which only history still has.
    writeFileSync(join(kit, "a.ts"), EDITED);
    const tree = treeOfFiles({ "a.ts": EDITED });
    expect(await baseOf("a.ts", sha256(ORIGINAL), { tree, newPristine: "other\n", git: reader })).toEqual({ text: ORIGINAL, source: "git-history" });
  });
});
