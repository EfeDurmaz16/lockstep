import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(".");

let cached: string | undefined;

/** Build and pack this checkout into a fresh temporary directory.
 *
 * The checkout root is never a pack destination: a contributor's own
 * `lockstep-<version>.tgz` there must survive the suite. One pack is shared by
 * every caller in the same test file. */
export async function packLockstep(): Promise<string> {
  if (cached && existsSync(cached)) return cached;
  const build = await run("pnpm", ["build"], { cwd: ROOT });
  if (build.status !== 0) throw new Error(`pnpm build failed\n${build.stdout}\n${build.stderr}`);
  const destination = mkdtempSync(join(tmpdir(), "lockstep-pack-"));
  const pack = await run("pnpm", ["pack", "--pack-destination", destination], { cwd: ROOT });
  if (pack.status !== 0) throw new Error(`pnpm pack failed\n${pack.stdout}\n${pack.stderr}`);
  const tarballs = readdirSync(destination).filter((name) => name.endsWith(".tgz"));
  if (tarballs.length !== 1) throw new Error(`pnpm pack wrote ${tarballs.length} tarballs to ${destination}`);
  cached = join(destination, tarballs[0]!);
  return cached;
}

/** Name, size and modification time of every tarball in the checkout root. */
export function rootTarballs(): string[] {
  return readdirSync(ROOT)
    .filter((name) => name.endsWith(".tgz"))
    .map((name) => {
      const stat = statSync(join(ROOT, name));
      return `${name}:${stat.size}:${stat.mtimeMs}`;
    })
    .sort();
}

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** spawnSync's shape without blocking the worker. A synchronous install,
 * generate and check can hold the event loop past vitest's RPC timeout on a
 * busy machine, which fails the run even when every assertion passed. */
export function run(command: string, args: readonly string[], options: { cwd: string; env?: NodeJS.ProcessEnv }): Promise<RunResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env ?? process.env });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolvePromise({ status, stdout, stderr }));
  });
}
