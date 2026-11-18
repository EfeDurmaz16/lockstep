// Where bench finds its repo, its data and its cache, from source (vitest) and from dist/bench alike.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { BenchEnv } from "./types.js";

let cachedRoot: string | undefined;

/** The repo root: the nearest ancestor of this file that holds bench/package.json. */
export function repoRoot(): string {
  if (cachedRoot) return cachedRoot;
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(join(dir, "bench", "package.json")) && existsSync(join(dir, "package.json"))) return (cachedRoot = dir);
    const up = dirname(dir);
    if (up === dir) throw new Error("bench: cannot find the repo root (no bench/package.json above this file)");
    dir = up;
  }
}

/** A path under bench/data of the repo (data is never compiled into dist). */
export function dataPath(relativePath: string, root = repoRoot()): string {
  return join(root, "bench", "data", relativePath);
}

export function benchPath(relativePath: string, root = repoRoot()): string {
  return join(root, "bench", relativePath);
}

export function defaultCacheDir(root = repoRoot()): string {
  return resolve(process.env.BENCH_CACHE ?? join(root, ".bench-cache"));
}

export function sha256(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

/** Every file under dir (relative paths, "/" separators, sorted). Skips node_modules and .git. */
export function listFiles(dir: string, skip: (relativePath: string) => boolean = () => false): string[] {
  const out: string[] = [];
  const walk = (current: string): void => {
    let names: string[];
    try {
      names = readdirSync(current);
    } catch {
      return;
    }
    for (const name of names) {
      if (name === "node_modules" || name === ".git") continue;
      const path = join(current, name);
      const rel = relative(dir, path).split(sep).join("/");
      if (skip(rel)) continue;
      let stat;
      try {
        stat = statSync(path);
      } catch {
        continue;
      }
      if (stat.isDirectory()) walk(path);
      else if (stat.isFile()) out.push(rel);
    }
  };
  walk(dir);
  return out.sort();
}

/** sha256 over the sorted (path, sha256) list of a directory, or of one file. Missing gives the hash of "". */
export function treeHash(path: string): string {
  if (!existsSync(path)) return sha256("");
  if (statSync(path).isFile()) return sha256(readFileSync(path));
  const lines = listFiles(path).map((file) => `${file}\0${sha256(readFileSync(join(path, file)))}`);
  return sha256(lines.join("\n"));
}

export function git(args: string[], cwd: string): { ok: boolean; stdout: string; stderr: string } {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return { ok: result.status === 0, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

export interface BenchEnvOptions {
  lockstepCli?: string;
  cacheDir?: string;
  jobs?: number;
  repoRoot?: string;
}

/** The environment of one bench invocation: which build is judged, where the cache is, the commit. */
export function benchEnv(options: BenchEnvOptions = {}): BenchEnv {
  const root = options.repoRoot ?? repoRoot();
  const lockstepCli = resolve(options.lockstepCli ?? join(root, "dist", "src", "cli.js"));
  const cliRoot = findGitRoot(dirname(lockstepCli)) ?? root;
  const head = git(["rev-parse", "HEAD"], cliRoot);
  const status = git(["status", "--porcelain", "--untracked-files=no"], cliRoot);
  return {
    repoRoot: root,
    cacheDir: resolve(options.cacheDir ?? defaultCacheDir(root)),
    lockstepCli,
    commit: head.ok ? head.stdout.trim() : "unknown",
    dirty: status.ok ? status.stdout.trim().length > 0 : true,
    jobs: options.jobs ?? 4,
  };
}

function findGitRoot(dir: string): string | undefined {
  const result = git(["rev-parse", "--show-toplevel"], dir);
  return result.ok ? result.stdout.trim() : undefined;
}

/** The PR a branch builds, from the campaign branch names (feat/c2-01-bench-kernel is PR 1). */
export function prFromBranch(root: string): number | undefined {
  const branch = git(["rev-parse", "--abbrev-ref", "HEAD"], root);
  const match = branch.ok ? /(?:^|\/)c2-(\d{2})-/.exec(branch.stdout.trim()) : null;
  const pr = match ? Number(match[1]) : undefined;
  return pr !== undefined && pr >= 1 && pr <= 10 ? pr : undefined;
}

/** Every file a recorded run depends on is committed: no change to a tracked file and no untracked file (ignored files aside). */
export function treeClean(root: string): { clean: boolean; lines: string[] } {
  const status = git(["status", "--porcelain"], root);
  const lines = status.ok ? status.stdout.split("\n").filter(Boolean) : ["git status failed"];
  return { clean: status.ok && lines.length === 0, lines };
}

/**
 * The built dist matches the sources: every src and bench measuring .ts file has its .js under dist,
 * written after the source last changed. A record from a stale build would credit code nobody ran.
 */
export function distStale(root: string): string[] {
  const stale: string[] = [];
  const dirs = ["src", ...["core", "criteria", "facts", "journeys", "truth", "perf", "train", "calibrate"].map((dir) => `bench/${dir}`)];
  const files = [...dirs.flatMap((dir) => listFiles(join(root, dir)).map((file) => join(dir, file))), ...(existsSync(join(root, "bench", "cli.ts")) ? ["bench/cli.ts"] : [])];
  for (const file of files) {
    if (!file.endsWith(".ts") || file.endsWith(".d.ts")) continue;
    const out = join(root, "dist", file.replace(/\.ts$/, ".js"));
    if (!existsSync(out) || statSync(out).mtimeMs + 1 < statSync(join(root, file)).mtimeMs) stale.push(file);
  }
  return stale;
}
