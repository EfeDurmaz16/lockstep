// What a row about the SDK's repository reads, and when it cannot read it (C2 follow-up). A kit is
// the whole tree its generator writes, the repo its owner commits, so a missing piece there is a
// finding. An exemplar is the package its registry serves (exemplars.lock.json pins the package, not
// its source tree), so its repository is part of the subject only when a composite puts the repo at
// the subject root with the package under it (package/, where npm unpacks). On a package-only
// exemplar a repository row whose piece is not in the package is unknown, never fail: the same rule
// mcp/scope.ts repoScopeGap applies.
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { RunContext } from "../../core/criterion.js";
import { packageJson } from "./client.js";

/** The folders a repository row reads: the package, then the subject root (once each). */
export function readRoots(ctx: Pick<RunContext, "subject">): string[] {
  const pkg = packageJson(ctx.subject)?.dir;
  return [...new Set([pkg, ctx.subject.root].filter((dir): dir is string => Boolean(dir)).map((dir) => resolve(dir)))];
}

/** Files and folders at the root of a source tree that a published npm package does not carry. */
const REPO_MARKS = [".github", ".git", "tsconfig.json", "tests", "test", "__tests__", "ecosystem-tests", "scripts", "pnpm-lock.yaml", "package-lock.json", "yarn.lock", "bun.lock", "bun.lockb"];

/**
 * "repo" when the subject carries a source tree (a kit, or a composite exemplar whose root holds the
 * repo next to the package), "package" when it is only the published package.
 */
export function repoScope(ctx: Pick<RunContext, "subject">): "repo" | "package" {
  if (ctx.subject.kind !== "exemplar") return "repo";
  const root = resolve(ctx.subject.root);
  const pkg = packageJson(ctx.subject)?.dir;
  if (pkg && resolve(pkg) === root) return REPO_MARKS.some((mark) => existsSync(join(root, mark))) ? "repo" : "package";
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return "package";
  }
  return names.some((name) => REPO_MARKS.includes(name) || name === "package.json") ? "repo" : "package";
}

/** The unknown note of a repository row on a package-only exemplar, naming what was looked for. */
export function packageOnly(what: string): string {
  return `the published package does not carry ${what}, and the SDK's repository is not part of this subject (repo scope: exemplars.lock.json pins the package, not its source tree)`;
}
