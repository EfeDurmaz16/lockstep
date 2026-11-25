// Runs the built CLI as a child process, the way a person does. Test only.
// The child gets a private TMPDIR and a private cache root per call, so a test can look at both
// afterwards; the Go host cache alone is shared (GO_HOSTS), because building it cold takes longer
// than the rest of a run.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const REPO = resolve(import.meta.dirname, "..", "..", "..");
export const CLI = join(REPO, "dist", "src", "cli.js");
export const HARBOR = join(REPO, "examples", "harbor", "openapi.yaml");
/** Built Go hosts, kept between test runs under the worktree's own node_modules. */
const GO_HOSTS = join(REPO, "node_modules", ".cache", "lockstep-engine-tests", "go-hosts");

export interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
  /** The private temp dir the child had. */
  tmp: string;
  /** The private cache root the child had (its scratch lives under it). */
  cache: string;
  /** Every direct child process seen while the command ran: its command line and environment as `ps` prints them. */
  children: string[];
  json<T = unknown>(): T;
}

export interface Sandbox {
  dir: string;
  remove(): void;
}

export function sandbox(prefix: string): Sandbox {
  const dir = mkdtempSync(join(tmpdir(), `lockstep-engine-${prefix}-`));
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

function psOf(pid: number): Promise<string[]> {
  return new Promise((done) => {
    const ps = spawn("ps", ["eww", "-A", "-o", "ppid=,command="], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    ps.stdout.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
    ps.on("error", () => done([]));
    ps.on("close", () => done(out.split("\n").filter((line) => line.trimStart().startsWith(`${pid} `))));
  });
}

/**
 * `lockstep <args>` in `box`, with `box/tmp` as TMPDIR and `box/cache` as --cache-dir.
 * `watch` samples the command's child processes while it runs.
 */
export function lockstep(box: Sandbox, args: readonly string[], options: { env?: Record<string, string>; cwd?: string; watch?: boolean } = {}): Promise<CliResult> {
  if (!existsSync(CLI)) throw new Error("dist/src/cli.js is missing: run pnpm build first");
  const tmp = join(box.dir, "tmp");
  const cache = join(box.dir, "cache");
  mkdirSync(tmp, { recursive: true });
  mkdirSync(cache, { recursive: true });
  mkdirSync(GO_HOSTS, { recursive: true });
  if (!existsSync(join(cache, "go-hosts"))) symlinkSync(GO_HOSTS, join(cache, "go-hosts"));
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", TMPDIR: tmp, ...(process.env.GOCACHE ? { GOCACHE: process.env.GOCACHE } : {}), ...(options.env ?? {}) };
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [CLI, ...args, "--cache-dir", cache], { cwd: options.cwd ?? box.dir, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const children = new Set<string>();
    let sampling: Promise<void> = Promise.resolve();
    const timer = options.watch
      ? setInterval(() => {
          if (child.pid !== undefined) sampling = sampling.then(() => psOf(child.pid!)).then((lines) => void lines.forEach((line) => children.add(line)));
        }, 150)
      : undefined;
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.on("error", fail);
    child.on("close", (status) => {
      if (timer) clearInterval(timer);
      void sampling.then(() => done({ status, stdout, stderr, tmp, cache, children: [...children], json: <T>() => JSON.parse(stdout) as T }));
    });
  });
}

/** What a command left behind: entries in its temp dir, and scratch dirs under its cache root. */
export function leftovers(result: Pick<CliResult, "tmp" | "cache">): string[] {
  const out = readdirSync(result.tmp).map((name) => `tmp/${name}`);
  const scratch = join(result.cache, "scratch");
  if (existsSync(scratch)) out.push(...readdirSync(scratch).map((name) => `cache/scratch/${name}`));
  return out;
}
