// Build an old commit of Lockstep into the bench cache, so the same bench can judge it (design 4.6
// train/replay.ts). `git archive <commit>` into <cache>/builds/<sha>, a link to this worktree's
// node_modules (no second install), then `tsc -p tsconfig.build.json`. The result is cached by sha;
// a failed build is cached as failed with its log tail.
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../core/paths.js";
import { runProcess, tail } from "../core/proc.js";
import type { BenchEnv } from "../core/types.js";

export interface BuiltCommit {
  /** Full sha. */
  commit: string;
  dir: string;
  /** dist/src/cli.js of the build. */
  cli: string;
  /** dist/src/cli.js was emitted. */
  ok: boolean;
  /** tsc exited 0. A commit can emit a usable CLI and still carry type errors (db41d66 does). */
  typecheck: boolean;
  buildMs: number;
  logTail: string;
  cached: boolean;
}

const MARKER = ".bench-build.json";

/** The full sha of a ref in the repo, or throws. */
export function resolveCommit(ref: string, repoRoot: string): string {
  const result = git(["rev-parse", "--verify", `${ref}^{commit}`], repoRoot);
  if (!result.ok) throw new Error(`cannot resolve ${ref}: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

export function buildsDir(env: Pick<BenchEnv, "cacheDir">): string {
  return join(env.cacheDir, "builds");
}

/** git archive + tsc into <cache>/builds/<sha>. Never installs: node_modules is a link to the worktree's. */
export async function buildCommit(ref: string, env: Pick<BenchEnv, "cacheDir" | "repoRoot">): Promise<BuiltCommit> {
  const commit = resolveCommit(ref, env.repoRoot);
  const dir = join(buildsDir(env), commit);
  const cli = join(dir, "dist", "src", "cli.js");
  const marker = join(dir, MARKER);
  if (existsSync(marker)) {
    const meta = JSON.parse(readFileSync(marker, "utf8")) as Omit<BuiltCommit, "dir" | "cli" | "cached">;
    return { ...meta, dir, cli, cached: true };
  }
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const archive = join(buildsDir(env), `${commit}.tar`);
  const started = performance.now();
  const pack = await runProcess("git", ["archive", "--format=tar", "-o", archive, commit], { cwd: env.repoRoot, timeoutMs: 120_000 });
  if (pack.exit !== 0) throw new Error(`git archive ${commit}: ${pack.stderr.trim()}`);
  const unpack = await runProcess("tar", ["-xf", archive, "-C", dir], { timeoutMs: 120_000 });
  rmSync(archive, { force: true });
  if (unpack.exit !== 0) throw new Error(`unpack ${commit}: ${unpack.stderr.trim()}`);
  symlinkSync(join(env.repoRoot, "node_modules"), join(dir, "node_modules"));
  const tsc = join(env.repoRoot, "node_modules", "typescript", "bin", "tsc");
  const build = await runProcess(process.execPath, [tsc, "-p", "tsconfig.build.json"], { cwd: dir, timeoutMs: 600_000 });
  const meta = { commit, ok: existsSync(cli), typecheck: build.exit === 0, buildMs: Math.round(performance.now() - started), logTail: tail(build.stdout + build.stderr, 20) };
  writeFileSync(marker, `${JSON.stringify(meta, null, 2)}\n`);
  return { ...meta, dir, cli, cached: false };
}

/** Delete one built commit (replay deletes what it built unless asked to keep it). */
export function removeBuild(built: BuiltCommit): void {
  rmSync(built.dir, { recursive: true, force: true });
}
