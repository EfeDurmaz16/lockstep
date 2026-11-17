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
}

/**
 * The spec file as it was where this branch left the base branch.
 *
 * The merge base is used, not the tip of the base branch: changes that landed
 * on the base after this branch was cut are not this pull request's changes.
 * A shallow clone has no merge base, so the ref itself is the fallback.
 *
 * Returns undefined when the file did not exist there (the spec is new).
 */
export function specAtBase(file: string, baseRef: string): BaseSpec | undefined {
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
  try {
    return { text: git(root, ["show", `${commit}:${path}`]), commit };
  } catch {
    return undefined;
  }
}
