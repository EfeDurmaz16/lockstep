import { execFileSync } from "node:child_process";
import { basename, dirname, relative, sep } from "node:path";

/** Read-only git helpers for finding the spec as it was on the base branch. */

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 });
}

function safeRef(ref: string): string {
  if (!ref || ref.startsWith("-") || /[\s:?*\[\\]|\.\./.test(ref)) throw new Error(`"${ref}" is not a usable git ref`);
  return ref;
}

/** Root of the git work tree that holds `file`, or undefined outside a repository. */
export function repoRoot(file: string): string | undefined {
  try {
    return git(dirname(file), ["rev-parse", "--show-toplevel"]).trim();
  } catch {
    return undefined;
  }
}

/**
 * Path of `file` inside its repository, as git names it. Asking git, instead
 * of subtracting the root from the path, is what keeps this right when the
 * checkout is reached through a symlink (macOS /tmp, some CI runners).
 */
function pathInRepo(file: string): string | undefined {
  try {
    return `${git(dirname(file), ["rev-parse", "--show-prefix"]).trim()}${basename(file)}`;
  } catch {
    return undefined;
  }
}

/** Path of `file` relative to its repository root, with forward slashes. Falls back to `cwd`. */
export function repoRelative(file: string, cwd: string): string {
  return pathInRepo(file) ?? relative(cwd, file).split(sep).join("/");
}

export interface BaseSpec {
  text: string;
  /** The commit the text was read from. */
  commit: string;
  /** Path the text was read from, when the spec lived elsewhere on the base. */
  movedFrom?: string;
}

export interface MissingBaseSpec {
  /** The commit that was searched. */
  commit: string;
  /** Plain sentence: why no earlier spec was found. */
  reason: string;
}

function show(root: string, commit: string, path: string): string | undefined {
  try {
    return git(root, ["show", `${commit}:${path}`]);
  } catch {
    return undefined;
  }
}

/** Lines of `git diff --name-status` between the merge base and HEAD, or [] when git cannot say. */
function nameStatus(root: string, commit: string, extra: string[]): string[][] {
  try {
    return git(root, ["diff", "--name-status", "--no-color", ...extra, commit, "HEAD"])
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("\t"));
  } catch {
    return [];
  }
}

/**
 * Where `path` lived at `commit`, when this branch moved it. Git's rename
 * detection is asked first. A move that also rewrote the file can fall under
 * git's similarity cut, so a deleted file with the same name is the fallback,
 * and only when exactly one such file was deleted.
 */
function movedFrom(root: string, commit: string, path: string): string | undefined {
  const renamed = nameStatus(root, commit, ["-M", "--diff-filter=R"]).find((row) => row[2] === path)?.[1];
  if (renamed) return renamed;
  const name = path.split("/").pop();
  const deleted = nameStatus(root, commit, ["--no-renames", "--diff-filter=D"])
    .map((row) => row[1] ?? "")
    .filter((old) => old.split("/").pop() === name);
  return deleted.length === 1 ? deleted[0] : undefined;
}

/**
 * The spec file as it was where this branch left the base branch.
 *
 * The merge base is used, not the tip of the base branch: changes that landed
 * on the base after this branch was cut are not this pull request's changes.
 * A shallow clone has no merge base, so the ref itself is the fallback.
 *
 * When the file is not at that path on the base, a move on this branch is
 * followed. Only when no earlier spec is found does this return a
 * MissingBaseSpec, and the caller must not read that as "no change".
 */
export function specAtBase(file: string, baseRef: string): BaseSpec | MissingBaseSpec {
  const root = repoRoot(file);
  if (!root) throw new Error(`${file} is not inside a git repository, so --base cannot be read. Pass --base-spec <file> instead.`);
  const ref = safeRef(baseRef);
  let commit: string;
  try {
    commit = git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).trim();
  } catch {
    throw new Error(`git does not know "${ref}". In GitHub Actions, check out with fetch-depth: 0, or run: git fetch origin ${ref.replace(/^origin\//, "")}`);
  }
  try {
    const mergeBase = git(root, ["merge-base", commit, "HEAD"]).trim();
    if (mergeBase) commit = mergeBase;
  } catch {
    // Shallow history: compare against the ref itself.
  }
  const path = pathInRepo(file) ?? relative(root, file).split(sep).join("/");
  const text = show(root, commit, path);
  if (text !== undefined) return { text, commit };
  const old = movedFrom(root, commit, path);
  const oldText = old ? show(root, commit, old) : undefined;
  if (old && oldText !== undefined) return { text: oldText, commit, movedFrom: old };
  return { commit, reason: `${path} does not exist on the base (${commit.slice(0, 7)}), and git shows no file this branch moved or renamed to it` };
}

/** `file` (a path in the work tree) as it was at `commit`, or undefined when it did not exist there. */
export function fileAtCommit(file: string, commit: string): string | undefined {
  const root = repoRoot(file);
  const path = pathInRepo(file);
  return root && path ? show(root, commit, path) : undefined;
}

export function isMissing(found: BaseSpec | MissingBaseSpec): found is MissingBaseSpec {
  return "reason" in found;
}
