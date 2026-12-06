// Repository paths a fix plan from report.json may name. No import: fix and dashboard load it before anything else.

/**
 * Why a repository path from report.json may not be written by a pull request, or undefined when it may: an absolute
 * path, a "." or ".." part, a backslash, or a path under .git or .github (a workflow file runs with the repository's
 * secrets) is refused. Shared by applyFix and readJudgedReport, so fix and dashboard refuse the same report.
 */
export function repoPathProblem(path: string): string | undefined {
  if (!path || path.startsWith("/") || /^[A-Za-z]:/.test(path) || path.includes("\\")) return `${JSON.stringify(path)} is not a relative repository path`;
  const parts = path.split("/").filter(Boolean);
  if (parts.some((part) => part === "." || part === "..")) return `${JSON.stringify(path)} has a "." or ".." part`;
  if (parts.some((part) => /^\.git(hub)?$/i.test(part))) return `${JSON.stringify(path)} is under .git or .github, which a fix never writes`;
  return undefined;
}
