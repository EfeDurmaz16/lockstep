import { GitHubApiError, repoName, repoPath, type GitHubClient, type RepoRef, type TokenIdentity } from "./client.js";
import type { Annotation } from "./output.js";

/**
 * Find-then-write helpers for the three things the bot leaves on GitHub that
 * must exist exactly once: a pull request comment, a check run and an issue.
 *
 * Each object carries a hidden HTML comment in its body. A rerun finds the
 * object by that marker and edits it. It never creates a second one, and it
 * sends nothing at all when the body is already what it would write.
 */

export type UpsertAction =
  /** Sent: a new object was created. */
  | "created"
  /** Sent: the existing object was edited. */
  | "updated"
  /** Nothing sent: the existing object already says this. */
  | "unchanged"
  /** Dry run: would create. */
  | "would-create"
  /** Dry run: would edit the existing object. */
  | "would-update"
  /** Dry run without a token: existing state was not read, so create or update is unknown. */
  | "would-write"
  /** The token may not write here (a fork pull request, or a missing permission). */
  | "forbidden";

export interface UpsertResult {
  action: UpsertAction;
  /** Number or id of the object, when known. */
  id?: number;
  url?: string;
  /** Extra objects carrying the same marker. They are left alone and reported. */
  duplicates?: number;
  note?: string;
}

/** `<!-- lockstep:kind key -->`. The key keeps two specs in one repository apart. */
export function marker(kind: string, key = ""): string {
  const safe = key.replace(/[^A-Za-z0-9_./@:=-]/g, "_");
  return `<!-- lockstep:${kind}${safe ? ` ${safe}` : ""} -->`;
}

function carries(body: string | null | undefined, mark: string): boolean {
  return typeof body === "string" && body.includes(mark);
}

function forbidden(error: unknown): error is GitHubApiError {
  return error instanceof GitHubApiError && (error.status === 403 || error.status === 401);
}

interface Author { login?: string; type?: string }

interface CommentRow { id: number; body?: string | null; html_url?: string; user?: Author | null }

/**
 * Whether an object was written by this token. The marker alone is not
 * enough: anyone who can comment or open an issue can paste it, and the bot
 * would then edit or close their text. A user token must match by login; an
 * installation token writes as a Bot account, and no human account is one.
 */
export function writtenBy(identity: TokenIdentity, author: Author | null | undefined): boolean {
  if (identity.kind === "user") return author?.login === identity.login;
  if (identity.kind === "app") return author?.type === "Bot";
  return false;
}

/** GitHub rejects comment and issue bodies over 65536 characters. */
export const BODY_LIMIT = 65_536;

export async function upsertComment(
  client: GitHubClient,
  repo: RepoRef,
  issueNumber: number,
  mark: string,
  body: string,
): Promise<UpsertResult> {
  if (!carries(body, mark)) throw new Error("comment body must carry its marker");
  const where = `${repoName(repo)}#${issueNumber}`;
  if (!client.canRead) {
    await client.mutate("POST", `${repoPath(repo)}/issues/${issueNumber}/comments`, { body }, `create or update the Lockstep comment on ${where}`);
    return { action: "would-write", note: "no token: existing comments were not read" };
  }
  const listed = await client.list<CommentRow>(`${repoPath(repo)}/issues/${issueNumber}/comments`, {}, 30);
  const identity = await client.identity();
  const matches = listed.items.filter((comment) => carries(comment.body, mark) && writtenBy(identity, comment.user));
  const existing = matches[0];
  const duplicates = matches.length > 1 ? { duplicates: matches.length - 1 } : {};
  if (!existing && listed.truncated) {
    throw new Error(`${where} has more than 3000 comments and none of the first 3000 is the Lockstep comment. Refusing to post one that may be a duplicate.`);
  }
  try {
    if (existing) {
      if (sameText(existing.body, body)) return { action: "unchanged", id: existing.id, url: existing.html_url, ...duplicates };
      const updated = await client.mutate<CommentRow>("PATCH", `${repoPath(repo)}/issues/comments/${existing.id}`, { body }, `update the Lockstep comment on ${where}`);
      return { action: client.write ? "updated" : "would-update", id: existing.id, url: updated?.html_url ?? existing.html_url, ...duplicates };
    }
    const created = await client.mutate<CommentRow>("POST", `${repoPath(repo)}/issues/${issueNumber}/comments`, { body }, `create the Lockstep comment on ${where}`);
    return { action: client.write ? "created" : "would-create", id: created?.id, url: created?.html_url };
  } catch (error) {
    if (forbidden(error)) return { action: "forbidden", note: error.message };
    throw error;
  }
}

export type CheckConclusion = "success" | "failure" | "neutral";

export interface CheckRunInput {
  name: string;
  headSha: string;
  conclusion: CheckConclusion;
  title: string;
  summary: string;
  annotations: readonly Annotation[];
  detailsUrl?: string;
}

interface CheckRunRow { id: number; name: string; html_url?: string; conclusion?: string | null }

const CHECK_ANNOTATIONS_PER_REQUEST = 50;
const CHECK_TEXT_LIMIT = 65_535;

function checkAnnotation(annotation: Annotation): Record<string, unknown> {
  return {
    path: annotation.file,
    start_line: Math.max(1, annotation.line),
    end_line: Math.max(1, annotation.line),
    annotation_level: annotation.level === "error" ? "failure" : annotation.level,
    title: annotation.title.slice(0, 255),
    message: annotation.message,
  };
}

/**
 * Create or update one check run by name on a commit. Check runs can only be
 * written by a GitHub App identity; the Actions GITHUB_TOKEN is one, a
 * personal access token is not, and the call is then reported as forbidden.
 */
export async function upsertCheckRun(client: GitHubClient, repo: RepoRef, input: CheckRunInput): Promise<UpsertResult> {
  const where = `${repoName(repo)}@${input.headSha.slice(0, 7)}`;
  const batches: Annotation[][] = [];
  for (let i = 0; i < input.annotations.length; i += CHECK_ANNOTATIONS_PER_REQUEST) {
    batches.push(input.annotations.slice(i, i + CHECK_ANNOTATIONS_PER_REQUEST));
  }
  const output = (batch: readonly Annotation[] | undefined): Record<string, unknown> => ({
    title: input.title.slice(0, 255),
    summary: input.summary.slice(0, CHECK_TEXT_LIMIT),
    ...(batch?.length ? { annotations: batch.map(checkAnnotation) } : {}),
  });
  const base = {
    name: input.name,
    status: "completed",
    conclusion: input.conclusion,
    ...(input.detailsUrl ? { details_url: input.detailsUrl } : {}),
  };
  if (!client.canRead) {
    await client.mutate("POST", `${repoPath(repo)}/check-runs`, { ...base, head_sha: input.headSha, output: output(batches[0]) }, `create or update check run "${input.name}" on ${where}`);
    return { action: "would-write", note: "no token: existing check runs were not read" };
  }
  try {
    const found = await client.get<{ check_runs?: CheckRunRow[] }>(`${repoPath(repo)}/commits/${input.headSha}/check-runs`, { check_name: input.name, per_page: 100 });
    // The newest run of this name is the one GitHub shows on the pull request.
    const existing = (found.check_runs ?? []).filter((run) => run.name === input.name).sort((a, b) => b.id - a.id)[0];
    let id = existing?.id;
    let url = existing?.html_url;
    // Annotations cannot be removed from a run. When the verdict changed (an accept label turns errors
    // into warnings), the old annotations would be wrong, so a new run replaces the old one.
    if (existing && existing.conclusion === input.conclusion) {
      // Annotations append on update, so a rerun on the same commit would stack them. Send the text only.
      const updated = await client.mutate<CheckRunRow>("PATCH", `${repoPath(repo)}/check-runs/${existing.id}`, { ...base, output: output(undefined) }, `update check run "${input.name}" on ${where}`);
      url = updated?.html_url ?? url;
      return { action: client.write ? "updated" : "would-update", id, url };
    }
    const created = await client.mutate<CheckRunRow>("POST", `${repoPath(repo)}/check-runs`, { ...base, head_sha: input.headSha, output: output(batches[0]) }, `create check run "${input.name}" on ${where}`);
    id = created?.id;
    url = created?.html_url;
    if (client.write && id !== undefined) {
      for (const batch of batches.slice(1)) {
        await client.mutate("PATCH", `${repoPath(repo)}/check-runs/${id}`, { output: output(batch) }, `add ${batch.length} annotations to check run "${input.name}"`);
      }
    }
    return { action: client.write ? "created" : "would-create", id, url };
  } catch (error) {
    if (forbidden(error)) return { action: "forbidden", note: error.message };
    throw error;
  }
}

export interface IssueInput {
  mark: string;
  title: string;
  body: string;
  labels: string[];
  /** True closes the open issue instead of updating it: nothing is left to report. */
  resolved?: boolean;
}

export interface IssueRow {
  number: number;
  title: string;
  body?: string | null;
  html_url?: string;
  pull_request?: unknown;
  state?: string;
  user?: Author | null;
}

const ISSUE_SCAN_PAGES = 10;

export interface FoundIssue {
  existing?: IssueRow;
  duplicates: number;
  /** False when the repository has more open issues than were read and none matched. */
  exhausted: boolean;
}

/**
 * One open issue per marker. The labelled list is read first because it is
 * short. If that finds nothing, every open issue is read, since a label can be
 * removed by hand. Undefined without a token: nothing was read.
 */
export async function findIssue(client: GitHubClient, repo: RepoRef, mark: string, labels: readonly string[]): Promise<FoundIssue | undefined> {
  if (!client.canRead) return undefined;
  const identity = await client.identity();
  const isOurs = (issue: IssueRow): boolean => !issue.pull_request && carries(issue.body, mark) && writtenBy(identity, issue.user);
  let matches: IssueRow[] = [];
  let exhausted = true;
  const label = labels[0];
  if (label) {
    const labelled = await client.list<IssueRow>(`${repoPath(repo)}/issues`, { state: "open", labels: label }, ISSUE_SCAN_PAGES);
    matches = labelled.items.filter(isOurs);
  }
  if (!matches.length) {
    const all = await client.list<IssueRow>(`${repoPath(repo)}/issues`, { state: "open", sort: "created", direction: "desc" }, ISSUE_SCAN_PAGES);
    matches = all.items.filter(isOurs);
    exhausted = !all.truncated;
  }
  return { ...(matches[0] ? { existing: matches[0] } : {}), duplicates: Math.max(0, matches.length - 1), exhausted };
}

/**
 * Create, edit or close the one issue for a marker. If the repository has
 * more open issues than we will read and none matched, we refuse to create:
 * a second issue is worse than none. `found` is a lookup the caller already
 * made, so the issue is not read twice.
 */
export async function upsertIssue(client: GitHubClient, repo: RepoRef, input: IssueInput, found?: FoundIssue): Promise<UpsertResult> {
  if (!carries(input.body, input.mark)) throw new Error("issue body must carry its marker");
  const where = repoName(repo);
  if (!client.canRead) {
    if (input.resolved) return { action: "unchanged", note: "nothing to report, and no token to look for an open issue" };
    await client.mutate("POST", `${repoPath(repo)}/issues`, { title: input.title, body: input.body, labels: input.labels }, `create or update the Lockstep issue on ${where}`);
    return { action: "would-write", note: "no token: existing issues were not read" };
  }
  const lookup = found ?? (await findIssue(client, repo, input.mark, input.labels)) ?? { duplicates: 0, exhausted: true };
  const existing = lookup.existing;
  const duplicates = lookup.duplicates ? { duplicates: lookup.duplicates } : {};
  const label = input.labels[0];
  try {
    if (existing) {
      if (input.resolved) {
        await client.mutate("PATCH", `${repoPath(repo)}/issues/${existing.number}`, { body: input.body, state: "closed", state_reason: "completed" }, `close resolved Lockstep issue ${where}#${existing.number}`);
        return { action: client.write ? "updated" : "would-update", id: existing.number, url: existing.html_url, note: "closed: nothing left to report", ...duplicates };
      }
      if (sameText(existing.body, input.body) && existing.title === input.title) {
        return { action: "unchanged", id: existing.number, url: existing.html_url, ...duplicates };
      }
      const updated = await client.mutate<IssueRow>("PATCH", `${repoPath(repo)}/issues/${existing.number}`, { title: input.title, body: input.body }, `update Lockstep issue ${where}#${existing.number}`);
      return { action: client.write ? "updated" : "would-update", id: existing.number, url: updated?.html_url ?? existing.html_url, ...duplicates };
    }
    if (input.resolved) return { action: "unchanged", note: "nothing to report and no open issue" };
    if (!lookup.exhausted) {
      throw new Error(`${where} has more than ${ISSUE_SCAN_PAGES * 100} open issues and none of those read is the Lockstep issue. Refusing to open one that may be a duplicate. Label the existing issue "${label ?? "lockstep"}" and rerun.`);
    }
    const created = await client.mutate<IssueRow>("POST", `${repoPath(repo)}/issues`, { title: input.title, body: input.body, labels: input.labels }, `create Lockstep issue on ${where}`);
    return { action: client.write ? "created" : "would-create", id: created?.number, url: created?.html_url };
  } catch (error) {
    if (forbidden(error)) return { action: "forbidden", note: error.message };
    throw error;
  }
}

/**
 * Bodies compared as GitHub stores them: it may turn line endings into CRLF
 * and drop trailing whitespace, so a byte compare would turn "unchanged" into
 * an edit on every run.
 */
export function sameText(stored: string | null | undefined, wanted: string): boolean {
  const normal = (text: string): string => text.replace(/\r\n?/g, "\n").split("\n").map((line) => line.trimEnd()).join("\n").trimEnd();
  return typeof stored === "string" && normal(stored) === normal(wanted);
}

/** Cut a Markdown body to GitHub's limit, keeping the marker and saying that it was cut. */
export function fitBody(body: string, limit = BODY_LIMIT): string {
  if (body.length <= limit) return body;
  const note = "\n\n_Cut to fit GitHub's size limit. The job summary and the dry-run output have the full text._\n";
  const markers = body.match(/<!-- lockstep:[^>]* -->/g) ?? [];
  const tail = `${note}${markers.filter((mark) => !body.slice(0, limit - 2000).includes(mark)).join("\n")}`;
  return `${body.slice(0, limit - tail.length - 16).trimEnd()}${tail}`;
}
