/**
 * The pristine base of a hand-edited file (design-pr8 3.10, cut X2): the bytes the generator wrote that the
 * user's edit sits on. The old record names their sha256; this finds bytes that hash to it.
 *
 * In order: the committed file itself (never edited), the saved copy under `.lockstep/pristine/` (kept for
 * every sealed edit), the new generation's bytes (the generator writes the same file as before), and git
 * history (the newest 20 commits that touched the record). Every source is hash-checked, so a wrong base is
 * never merged against. There is no hidden git ref.
 *
 * git runs through runtime.spawn, so the reader is async; the Spawner has no synchronous call.
 */
import { existsSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import type { RuntimeContext } from "../runtime/context.js";
import { ARTIFACT_MANIFEST_FILE, sha256Hex as sha256 } from "./manifest.js";
import { PRISTINE_DIR } from "./ownership.js";
import type { KitTree } from "./tree.js";

export type BaseSource = "committed" | "saved-copy" | "unchanged-output" | "git-history" | "none";

export interface FileBase {
  text?: string;
  source: BaseSource;
}

export interface GitReader {
  /** Commits that touched the path, newest first. */
  log(path: string, limit: number): Promise<string[]>;
  show(commit: string, path: string): Promise<string | undefined>;
}

/** How many commits of the record's history baseOf reads. */
export const GIT_HISTORY_DEPTH = 20;
const GIT_TIMEOUT_MS = 30_000;
const GIT_OUTPUT_CAP = 64 * 1024 * 1024;

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** The folder holding `.git` (a directory, or a file in a worktree) at or above `dir`. */
function repositoryRoot(dir: string): string | undefined {
  let at = real(dir);
  for (;;) {
    if (existsSync(join(at, ".git"))) return at;
    const parent = dirname(at);
    if (parent === at) return undefined;
    at = parent;
  }
}

/**
 * A reader over the git history of the repository that holds `kitDir`, or undefined when the kit is not in a
 * repository or git is not on the child PATH. Paths are kit-relative; the reader adds the kit's place in the
 * repository.
 */
export function gitReaderFor(kitDir: string, runtime: RuntimeContext): GitReader | undefined {
  if (!existsSync(kitDir) || !statSync(kitDir).isDirectory()) return undefined;
  const root = repositoryRoot(kitDir);
  if (!root) return undefined;
  const git = runtime.spawn.which("git");
  if (!git) return undefined;
  const prefix = relative(root, real(kitDir)).split(sep).join("/");
  const inRepo = (path: string): string => (prefix ? `${prefix}/${path}` : path);
  const run = (args: string[]) => runtime.spawn.run(git, ["-C", root, "-c", "core.quotepath=off", ...args], { cwd: root, timeoutMs: GIT_TIMEOUT_MS, outputCapBytes: GIT_OUTPUT_CAP });
  // One reader serves one merge: baseOf asks the record's history once per edited file, so the history is read
  // once and every blob once, not one `git log` per file.
  const logs = new Map<string, Promise<string[]>>();
  const shown = new Map<string, Promise<string | undefined>>();
  const memo = <T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> => {
    let hit = cache.get(key);
    if (!hit) {
      hit = load();
      cache.set(key, hit);
    }
    return hit;
  };
  return {
    log(path, limit) {
      return memo(logs, `${limit}\0${path}`, async () => {
        const result = await run(["log", `-n${Math.max(1, Math.floor(limit))}`, "--format=%H", "--", inRepo(path)]);
        if (result.exit !== 0) return [];
        return result.stdout.split("\n").map((line) => line.trim()).filter((line) => /^[0-9a-f]{40,64}$/.test(line));
      });
    },
    show(commit, path) {
      if (!/^[0-9a-f]{40,64}$/.test(commit)) return Promise.resolve(undefined);
      return memo(shown, `${commit}:${path}`, async () => {
        const result = await run(["show", `${commit}:${inRepo(path)}`]);
        if (result.exit !== 0 || result.outputCapped) return undefined;
        return Buffer.from(result.stdoutBytes).toString("utf8");
      });
    },
  };
}

/** The pristine bytes whose sha256 is `wanted`, section 3.10. */
export async function baseOf(path: string, wanted: string, sources: { tree: KitTree; newPristine?: string; git?: GitReader }): Promise<FileBase> {
  const committed = sources.tree.read(path);
  if (committed !== undefined && sha256(committed) === wanted) return { text: committed, source: "committed" };
  const saved = sources.tree.read(`${PRISTINE_DIR}/${path}`);
  if (saved !== undefined && sha256(saved) === wanted) return { text: saved, source: "saved-copy" };
  if (sources.newPristine !== undefined && sha256(sources.newPristine) === wanted) return { text: sources.newPristine, source: "unchanged-output" };
  if (sources.git) {
    for (const commit of await sources.git.log(ARTIFACT_MANIFEST_FILE, GIT_HISTORY_DEPTH)) {
      const text = await sources.git.show(commit, path);
      if (text !== undefined && sha256(text) === wanted) return { text, source: "git-history" };
    }
  }
  return { source: "none" };
}
