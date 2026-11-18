// F1: a judged pass recorded for one commit was accepted for 90 days whatever changed. A judgment now
// holds only while the product (src, examples, scripts, action) is the one it judged.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRunContext } from "../core/context.js";
import { readJudged } from "../core/judged.js";
import { benchEnv } from "../core/paths.js";

let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("judged rows", () => {
  it("count a judgment for its own product only", async () => {
    root = mkdtempSync(join(tmpdir(), "bench-judged-"));
    const git = (...args: string[]) => spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout.trim();
    git("init", "-q");
    git("config", "user.email", "bench@example.com");
    git("config", "user.name", "bench");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
    git("add", "-A");
    git("commit", "-q", "-m", "judged commit");
    const judgedCommit = git("rev-parse", "HEAD");
    mkdirSync(join(root, "bench", "data", "judged", "ci-github"), { recursive: true });
    const record = { schema: "bench.judged/v1", criterion: "ci-github/CG-11", verdict: "pass", note: "ok", judgedAt: new Date().toISOString(), commit: judgedCommit, evidence: ["log"] };
    writeFileSync(join(root, "bench", "data", "judged", "ci-github", "CG-11.json"), JSON.stringify(record));
    const env = benchEnv({ repoRoot: root, cacheDir: join(root, ".cache") });
    const ctx = createRunContext({ env, subject: { id: "s-1", kind: "tool", root, real: true }, scratch: join(root, ".scratch"), deadline: Date.now() + 10_000, facts: [], factCache: new Map() });
    try {
      expect((await readJudged(ctx, "ci-github/CG-11", "p")).status).toBe("pass");
      writeFileSync(join(root, "src", "a.ts"), "export const a = 2;\n");
      const changed = await readJudged(ctx, "ci-github/CG-11", "p");
      expect(changed.status).toBe("unknown");
      expect(changed.note).toMatch(/the product changed since/);
    } finally {
      await ctx.dispose();
    }
  });
});
