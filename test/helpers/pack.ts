import { spawnSync } from "node:child_process";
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
export function packLockstep(): string {
  if (cached && existsSync(cached)) return cached;
  const build = spawnSync("pnpm", ["build"], { cwd: ROOT, encoding: "utf8" });
  if (build.status !== 0) throw new Error(`pnpm build failed\n${build.stdout}\n${build.stderr}`);
  const destination = mkdtempSync(join(tmpdir(), "lockstep-pack-"));
  const pack = spawnSync("pnpm", ["pack", "--pack-destination", destination], { cwd: ROOT, encoding: "utf8" });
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
