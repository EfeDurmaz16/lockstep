/**
 * The git data calls of the release train (design-pr8 3.12), moved from the old sync: one rolling pull request per
 * target on the branch "lockstep/<id>", found again by its marker, updated in place.
 *
 * Rules:
 *   - a branch outside lockstep/ is refused before any read of the branch and before any write (assertBranchAllowed);
 *   - every commit on the branch is Lockstep's (its trailer names the target): the plan is made against the base
 *     tip and the branch is moved to one new commit on it, so the pull request stays one commit;
 *   - a human commit is on the branch and the base has not moved: the plan is made against the branch tip (the
 *     human commit is "mine" in the merge) and one commit is added on top of it;
 *   - a human commit is on the branch and the base moved: blocked, and one comment asks the owner to merge the base
 *     branch into the pull request branch.
 * Order on apply: the branch is moved before the pull request is touched, so a crash between the two leaves a branch
 * the next run adopts, never a pull request with no code.
 */
import { GitHubApiError, repoName, repoPath, type GitHubClient, type RepoRef } from "../github/client.js";
import { gitBlobId } from "../kit/manifest.js";

export const BRANCH_PREFIX = "lockstep/";
/** The commit trailer that marks a commit as the train's. The old sync's trailer is read too. */
export const TRAILER = "Lockstep-Train-Target";
const LEGACY_TRAILER = "Lockstep-Sync-Target";
const INLINE_CONTENT_LIMIT = 200_000;
const WALK_LIMIT = 20;

/** Throws unless the branch starts with "lockstep/" and is a plain branch name. */
export function assertBranchAllowed(branch: string): void {
  const plain = /^[A-Za-z0-9._/-]{1,200}$/.test(branch) && !branch.includes("..") && !branch.includes("//") && !branch.endsWith("/") && !branch.endsWith(".");
  if (!branch.startsWith(BRANCH_PREFIX) || branch.length === BRANCH_PREFIX.length || !plain) {
    throw new Error(`branch "${branch}" is not allowed: the train writes only to a branch of its own under ${BRANCH_PREFIX}`);
  }
}

export function gitBlobOf(text: string): string {
  return gitBlobId(Buffer.from(text, "utf8"));
}

export function trainMarker(id: string, digest: string): string {
  return `<!-- lockstep:train target=${id} digest=${digest} -->`;
}

/** The digest the train left on a pull request body for this target, if any. */
export function markerDigest(body: string | null | undefined, id: string): string | undefined {
  return new RegExp(`<!-- lockstep:train target=${id.replace(/[.]/g, "\\.")} digest=([0-9a-f]+) -->`).exec(body ?? "")?.[1];
}

export interface TreeRow { path: string; mode: string; type: string; sha: string }
interface CommitRow { sha?: string; message: string; tree?: { sha: string }; parents?: Array<{ sha: string }> }
export interface PullRow { number: number; html_url?: string; body?: string | null; title?: string; state?: string; merged_at?: string | null }

/** One commit's tree, listed once; blob bytes are read on demand and cached. */
export interface RepoSnapshot {
  repo: RepoRef;
  /** The commit listed. */
  commit: string;
  tree: string;
  /** Repository path -> git blob sha. */
  blobs: ReadonlyMap<string, string>;
  read(path: string): Promise<string | undefined>;
}

export async function defaultBranch(client: GitHubClient, repo: RepoRef): Promise<string> {
  return (await client.get<{ default_branch: string }>(repoPath(repo))).default_branch;
}

export async function branchTip(client: GitHubClient, repo: RepoRef, branch: string): Promise<string | undefined> {
  return (await client.find<{ object: { sha: string } }>(`${repoPath(repo)}/git/ref/heads/${branch}`))?.object.sha;
}

/** The recursive tree of one commit. A listing GitHub truncates is refused: a delete could be missed. */
export async function snapshotAt(client: GitHubClient, repo: RepoRef, commit: string): Promise<RepoSnapshot> {
  const root = repoPath(repo);
  const row = await client.get<CommitRow>(`${root}/git/commits/${commit}`);
  const treeSha = row.tree?.sha ?? "";
  const listing = await client.get<{ tree: TreeRow[]; truncated?: boolean }>(`${root}/git/trees/${treeSha}`, { recursive: 1 });
  if (listing.truncated) throw new Error(`${repoName(repo)} is too large to list in one request, so stale generated files could be missed. The train refuses rather than leave them behind.`);
  const blobs = new Map(listing.tree.filter((entry) => entry.type === "blob").map((entry) => [entry.path, entry.sha]));
  const cache = new Map<string, string>();
  return {
    repo,
    commit,
    tree: treeSha,
    blobs,
    async read(path) {
      const sha = blobs.get(path);
      if (!sha) return undefined;
      const hit = cache.get(sha);
      if (hit !== undefined) return hit;
      const blob = await client.get<{ content: string; encoding: string }>(`${root}/git/blobs/${sha}`);
      const text = blob.encoding === "base64" ? Buffer.from(blob.content, "base64").toString("utf8") : blob.content;
      cache.set(sha, text);
      return text;
    },
  };
}

export interface BranchState {
  branch: string;
  base: string;
  baseSha: string;
  /** The branch tip, or undefined when the branch does not exist. */
  tip?: string;
  /** Every commit on the branch that is not on the base is the train's (or a merge of the base into it). */
  ours: boolean;
  /** The base tip is not in the branch's history. */
  baseMoved: boolean;
  /** The first line of a commit the train did not write. */
  human?: string;
  open?: PullRow;
}

function isOurs(message: string, id: string): boolean {
  return message.includes(`${TRAILER}: ${id}`) || message.includes(`${LEGACY_TRAILER}: ${id}`);
}

async function onBase(client: GitHubClient, root: string, commit: string, baseSha: string): Promise<boolean> {
  if (commit === baseSha) return true;
  const compared = await client.get<{ status?: string }>(`${root}/compare/${commit}...${baseSha}`);
  return compared.status === "ahead" || compared.status === "identical";
}

/** Who wrote the branch, whether the base moved under it, and the open pull request it carries. */
export async function branchState(client: GitHubClient, repo: RepoRef, id: string, branch: string, base: string): Promise<BranchState> {
  assertBranchAllowed(branch);
  const root = repoPath(repo);
  const baseSha = await branchTip(client, repo, base);
  if (!baseSha) throw new Error(`${repoName(repo)} has no branch "${base}"`);
  const tip = await branchTip(client, repo, branch);
  const open = (await client.list<PullRow>(`${root}/pulls`, { state: "open", head: `${repo.owner}:${branch}`, base }, 2)).items[0];
  if (!tip) return { branch, base, baseSha, ours: true, baseMoved: false, ...(open ? { open } : {}) };
  let ours = true;
  let human: string | undefined;
  let baseMoved = true;
  let sha = tip;
  for (let step = 0; step <= WALK_LIMIT; step += 1) {
    if (sha === baseSha) {
      baseMoved = false;
      break;
    }
    if (await onBase(client, root, sha, baseSha)) break;
    const commit: CommitRow = await client.get<CommitRow>(`${root}/git/commits/${sha}`);
    const parents: string[] = (commit.parents ?? []).map((parent) => parent.sha);
    if (parents.length >= 2) {
      // GitHub's "Update branch" merges the base into the branch: the merged parents must all be base history.
      for (const merged of parents.slice(1) as string[]) {
        if (merged === baseSha) baseMoved = false;
        if (!(await onBase(client, root, merged, baseSha))) {
          ours = false;
          human ??= commit.message.split("\n")[0]?.slice(0, 80);
        }
      }
    } else if (!isOurs(commit.message, id)) {
      ours = false;
      human ??= commit.message.split("\n")[0]?.slice(0, 80);
    }
    if (!parents[0]) break;
    sha = parents[0];
    if (step === WALK_LIMIT) {
      ours = false;
      human ??= `more than ${WALK_LIMIT} commits on the branch`;
    }
  }
  return { branch, base, baseSha, tip, ours, baseMoved, ...(human ? { human } : {}), ...(open ? { open } : {}) };
}

/** A pull request a human closed, unmerged, that carries this exact plan. */
export async function closedWithDigest(client: GitHubClient, repo: RepoRef, id: string, branch: string, base: string, digest: string): Promise<PullRow | undefined> {
  const rows = (await client.list<PullRow>(`${repoPath(repo)}/pulls`, { state: "closed", head: `${repo.owner}:${branch}`, base }, 1)).items;
  return rows.find((pull) => !pull.merged_at && markerDigest(pull.body, id) === digest);
}

export interface TreeChange { path: string; content?: string; remove?: true }

export interface PushInput {
  repo: RepoRef;
  branch: string;
  /** The commit the new commit sits on, and its tree. */
  parent: string;
  parentTree: string;
  changes: readonly TreeChange[];
  message: string;
  /** The tip the branch had when the plan was read; undefined: the branch did not exist. */
  expectedTip: string | undefined;
}

/** One commit with the changes on `parent`, then the branch moved (or created) to it. Refuses a branch that moved since the plan. */
export async function pushCommit(client: GitHubClient, input: PushInput): Promise<string | undefined> {
  assertBranchAllowed(input.branch);
  const root = repoPath(input.repo);
  const name = repoName(input.repo);
  const now = await branchTip(client, input.repo, input.branch);
  if (now !== input.expectedTip) {
    throw new Error(`${name}@${input.branch} moved since the plan was read (was ${input.expectedTip?.slice(0, 7) ?? "absent"}, now ${now?.slice(0, 7) ?? "absent"}). Nothing was overwritten. Rerun sync to plan against the new tip.`);
  }
  const entries: Array<Record<string, unknown>> = [];
  for (const change of input.changes) {
    if (change.remove) entries.push({ path: change.path, mode: "100644", type: "blob", sha: null });
    else if ((change.content ?? "").length > INLINE_CONTENT_LIMIT) {
      const blob = await client.mutate<{ sha: string }>("POST", `${root}/git/blobs`, { content: change.content, encoding: "utf-8" }, `upload ${change.path} to ${name}`);
      entries.push({ path: change.path, mode: "100644", type: "blob", sha: blob?.sha ?? "(dry run)" });
    } else entries.push({ path: change.path, mode: "100644", type: "blob", content: change.content ?? "" });
  }
  const tree = await client.mutate<{ sha: string }>("POST", `${root}/git/trees`, { base_tree: input.parentTree, tree: entries }, `write ${input.changes.length} files as a tree in ${name}`);
  const commit = await client.mutate<{ sha: string }>("POST", `${root}/git/commits`, { message: input.message, tree: tree?.sha ?? "(dry run)", parents: [input.parent] }, `commit "${input.message.split("\n")[0]}" in ${name}`);
  const sha = commit?.sha ?? "(dry run)";
  if (now) await client.mutate("PATCH", `${root}/git/refs/heads/${input.branch}`, { sha, force: true }, `move ${name}@${input.branch} to the new commit`);
  else await client.mutate("POST", `${root}/git/refs`, { ref: `refs/heads/${input.branch}`, sha }, `create branch ${input.branch} in ${name}`);
  return commit?.sha;
}

/** Open the pull request, or edit the open one. A 422 because another run opened it first adopts that one. */
export async function upsertPull(client: GitHubClient, repo: RepoRef, input: { branch: string; base: string; title: string; body: string; draft?: boolean; open?: PullRow }): Promise<PullRow | undefined> {
  const root = repoPath(repo);
  const name = repoName(repo);
  const edit = async (pull: PullRow): Promise<PullRow> => {
    const updated = await client.mutate<PullRow>("PATCH", `${root}/pulls/${pull.number}`, { title: input.title, body: input.body }, `update pull request ${name}#${pull.number}`);
    return { ...pull, ...(updated ?? {}) };
  };
  if (input.open) return edit(input.open);
  try {
    return await client.mutate<PullRow>("POST", `${root}/pulls`, { title: input.title, head: input.branch, base: input.base, body: input.body, draft: input.draft === true }, `open pull request on ${name}: ${input.title}`);
  } catch (error) {
    if (!(error instanceof GitHubApiError) || error.status !== 422) throw error;
    const raced = (await client.list<PullRow>(`${root}/pulls`, { state: "open", head: `${repo.owner}:${input.branch}`, base: input.base }, 1)).items[0];
    if (!raced) throw error;
    return edit(raced);
  }
}

/** One comment on the pull request: the base moved under a branch a human pushed to. */
export async function askToMergeBase(client: GitHubClient, repo: RepoRef, pull: PullRow, base: string, branch: string): Promise<void> {
  const text = `Lockstep cannot update this pull request: \`${branch}\` holds a commit Lockstep did not write, and \`${base}\` moved since. Merge \`${base}\` into \`${branch}\` (or rebase it), then the next sync adds its commit on top.`;
  const root = repoPath(repo);
  const existing = (await client.list<{ body?: string }>(`${root}/issues/${pull.number}/comments`, {}, 2)).items;
  if (existing.some((row) => row.body === text)) return;
  await client.mutate("POST", `${root}/issues/${pull.number}/comments`, { body: text }, `ask on ${repoName(repo)}#${pull.number} to merge ${base}`);
}


