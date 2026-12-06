// PR 8 close-out (design-pr8 4.8 and 4.9): the old change, release and delivery paths are gone from src, the
// ambient allowlist names none of them, and semver arithmetic lives in one function.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { readAmbientAllowlist } from "../src/runtime/ambient.js";

const REPO = resolve(".");

/** design-pr8 4.9: each deleted path and where its behavior went. */
const DELETED: Readonly<Record<string, string>> = {
  "src/impact.ts": "src/change/wire/{oasdiff,native}.ts, change/observe.ts, change/render/terminal.ts",
  "src/github/bump.ts": "src/change/decide.ts (nextVersion), change/render/changelog.ts, kit/release-write.ts",
  "src/kit-changelog.ts": "src/change/decide.ts, change/render/changelog.ts, kit/release-write.ts, kit/release.ts renderChangelog",
  "src/github/sdk-impact.ts": "src/change/surface/*, change/join.ts; file deltas in change/changeset.ts",
  "src/go/symbols.ts": "src/change/surface/* (removed by PR 3)",
  "src/github/explain.ts": "src/change/render/sentences.ts",
  "src/github/pr-check.ts": "src/change/decide.ts verdictOf, change/render/{pr-comment,annotations}.ts",
  "src/github/spec-lines.ts": "src/change/render/annotations.ts, change/wire/resolve.ts",
  "src/regen.ts": "ChangeSet.files, diff --files (src/commands/regenerate.ts)",
  "src/verify.ts": "src/kit/verify.ts",
  "src/github/sync.ts": "src/train/*, src/commands/sync.ts",
  "src/github/fleet.ts": "src/train/manifest.ts",
  "src/github/handwritten.ts": "src/train/handwritten.ts on PR 4's reader",
  "src/github/handwritten-state.ts": "src/train/handwritten.ts",
  "src/github/scan.ts": "PR 4's reader (src/read)",
  "src/github/kit.ts": "src/train/plan.ts",
  "src/github/commands.ts": "src/commands/{pr-check,bump,sync}.ts",
  "src/github/patch.ts": "nothing: sync writes a rolling pull request, not a patch file",
  "src/commands/github.ts": "src/commands/{pr-check,bump,sync}.ts",
  "src/github/fake.ts": "test/helpers/github-fake.ts (moved out of src)",
  "action/install.sh": "action/resolve.mjs",
  "action/run.sh": "action/run.mjs",
};

/**
 * Paths of the table above that this run had to keep, with the reason. Empty: every row was deleted.
 * A row added here must say which stage keeps it and what removes it later.
 */
const KNOWN_EXCEPTIONS: Readonly<Record<string, string>> = {};

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|mts|mjs|js)$/.test(name)) out.push(path);
  }
  return out;
}

describe("PR 8 close-out", () => {
  it("every deleted path of design 4.9 is absent, apart from the named exceptions", () => {
    const present = Object.keys(DELETED).filter((path) => existsSync(join(REPO, path)));
    expect(present.sort()).toEqual(Object.keys(KNOWN_EXCEPTIONS).sort());
    expect(existsSync(join(REPO, "test/helpers/github-fake.ts"))).toBe(true);
  });

  it("no file in src imports a deleted module", () => {
    const deletedModules = Object.keys(DELETED)
      .filter((path) => path.startsWith("src/") && !(path in KNOWN_EXCEPTIONS))
      .map((path) => path.replace(/\.ts$/, ""));
    const offenders: string[] = [];
    for (const file of sourceFiles(join(REPO, "src"))) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) {
        const target = relative(REPO, resolve(file, "..", match[1]!)).replace(/\.(js|ts)$/, "");
        if (deletedModules.includes(target)) offenders.push(`${relative(REPO, file)} -> ${match[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the ambient allowlist holds no row of a deleted file", () => {
    const rows = readAmbientAllowlist(REPO).map((row) => row.file);
    expect(rows.filter((file) => file in DELETED)).toEqual([]);
  });

  it("one nextVersion definition in src and no mergeChangelog or semverBump", () => {
    const definitions: string[] = [];
    const stale: string[] = [];
    for (const file of sourceFiles(join(REPO, "src"))) {
      const text = readFileSync(file, "utf8");
      const where = relative(REPO, file);
      for (const _ of text.matchAll(/\b(?:function\s+nextVersion\b|(?:const|let|var)\s+nextVersion\s*=)/g)) definitions.push(where);
      if (/\b(?:mergeChangelog|semverBump)\b/.test(text)) stale.push(where);
    }
    expect(definitions).toEqual(["src/change/decide.ts"]);
    expect(stale).toEqual([]);
  });

  it("the action has no shell installer left", () => {
    const action = readFileSync(join(REPO, "action.yml"), "utf8");
    expect(action).not.toMatch(/install\.sh|run\.sh/);
    expect(action).toMatch(/resolve\.mjs/);
  });
});
