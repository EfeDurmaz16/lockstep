import { diffIr, type Change, type ImpactReport } from "../impact.js";
import { oneLine, oneLineReport } from "./sanitize.js";
import type { ApiIR } from "../ir.js";
import { parseLockfile, type Lockfile } from "../lockfile.js";
import type { ProjectConfig } from "../project.js";
import { bumpLabel, changelogEntry, decideBump, mergeChangelog, carriedChangelogText, type BumpDecision } from "./bump.js";
import { GitHubApiError, repoName, repoPath, type GitHubClient } from "./client.js";
import { explainChange } from "./explain.js";
import { included, type GeneratedTarget } from "./fleet.js";
import { generateKit, gitBlobSha, parseSpec, sha256Hex, SURFACE_LABEL, surfaceOfFile, type KitSurface } from "./kit.js";
import { cell } from "./output.js";
import { unifiedPatch } from "./patch.js";
import { fitBody } from "./upsert.js";

/**
 * `lockstep sync`: bring one Lockstep-generated SDK repository up to date
 * with the spec, as one pull request that is updated in place.
 *
 * How a rerun stays a no-op:
 *   - the branch name is fixed per SDK (lockstep/sync-<id>), so there is one
 *     branch and one open pull request per SDK repository;
 *   - the commit is always built on the tip of the base branch and holds the
 *     whole regenerated kit, so the pull request is one commit, never a stack;
 *   - the pull request body carries a digest of the file changes. Same digest
 *     on the open pull request means nothing is sent.
 *
 * What is refused, instead of guessed:
 *   - a branch whose tip was not written by Lockstep (a human pushed to it);
 *   - a repository tree too large for one listing (deletes could be missed);
 *   - a path under .github/workflows, unless the fleet file allows it;
 *   - reopening a pull request a human closed for the same change.
 */

export interface FileChange {
  /** Path in the SDK repository. */
  path: string;
  status: "added" | "changed" | "removed";
  before?: string;
  after?: string;
}

export type SyncAction =
  /** A pull request is opened (or would be, on a dry run). */
  | "open"
  /** The existing pull request and branch are updated. */
  | "update"
  /** The repository already matches the spec, or the open pull request already carries this change. */
  | "noop"
  /** Lockstep will not write, and says why. */
  | "blocked";

export interface SyncPlan {
  target: GeneratedTarget;
  action: SyncAction;
  /** Why this action. Always set for noop and blocked. */
  reason: string;
  /** Where the "before" state came from. */
  baseline: "github" | "base-spec" | "empty";
  base: string;
  branch: string;
  version: BumpDecision;
  changes: FileChange[];
  /** Spec changes since the SDK was last generated. Absent when there was no earlier spec to compare. */
  impact?: ImpactReport;
  title: string;
  body: string;
  commitMessage: string;
  digest: string;
  patch: string;
  pull?: { number: number; url?: string };
  /**
   * Tip of the sync branch when the plan was made, or null when the branch did
   * not exist. applySync refuses to move a branch that moved since. Undefined
   * when the repository was not read.
   */
  branchTip?: string | null;
  /** Kit paths left out on purpose, with the reason. */
  skipped: { path: string; reason: string }[];
  /** True when writes were sent. */
  applied: boolean;
}

export interface SyncContext {
  client: GitHubClient;
  project?: ProjectConfig;
  specPath: string;
  specText: string;
  after: ApiIR;
  /** The spec before the change. Used as the baseline only when the SDK repository cannot be read. */
  baseSpec?: { text: string; ir: ApiIR };
  /** Link and label for the spec change, for the pull request body. */
  specUrl?: string;
  specLabel?: string;
  /** Overwrite a sync branch whose tip Lockstep did not write. */
  forceBranch?: boolean;
}

interface RepoState {
  baseline: SyncPlan["baseline"];
  base: string;
  baseSha?: string;
  treeSha?: string;
  /** Repository path -> git blob sha. */
  blobs: Map<string, string>;
  read(path: string): Promise<string | undefined>;
}

interface TreeRow { path: string; mode: string; type: string; sha: string }
interface CommitRow { sha?: string; message: string; parents?: Array<{ sha: string }> }
interface PullRow { number: number; html_url?: string; body?: string | null; title?: string; state?: string; merged_at?: string | null }

const TRAILER = "Lockstep-Sync-Target";
const INLINE_CONTENT_LIMIT = 200_000;

export function syncMarker(target: GeneratedTarget, digest: string): string {
  return `<!-- lockstep:sync target=${target.id} digest=${digest} -->`;
}

function digestOf(body: string | null | undefined, target: GeneratedTarget): string | undefined {
  return new RegExp(`<!-- lockstep:sync target=${target.id.replace(/[.]/g, "\\.")} digest=([0-9a-f]+) -->`).exec(body ?? "")?.[1];
}

function repoFile(target: GeneratedTarget, kitFile: string): string {
  return target.path ? `${target.path}/${kitFile}` : kitFile;
}

async function githubState(client: GitHubClient, target: GeneratedTarget): Promise<RepoState> {
  const root = repoPath(target.repo);
  const base = target.base ?? (await client.get<{ default_branch: string }>(root)).default_branch;
  const ref = await client.find<{ object: { sha: string } }>(`${root}/git/ref/heads/${base}`);
  if (!ref) throw new Error(`${repoName(target.repo)} has no branch "${base}"`);
  const commit = await client.get<{ tree: { sha: string } }>(`${root}/git/commits/${ref.object.sha}`);
  const tree = await client.get<{ tree: TreeRow[]; truncated?: boolean }>(`${root}/git/trees/${commit.tree.sha}`, { recursive: 1 });
  if (tree.truncated) {
    throw new Error(`${repoName(target.repo)} is too large to list in one request, so stale generated files could be missed. Sync refuses rather than leave them behind.`);
  }
  const blobs = new Map(tree.tree.filter((row) => row.type === "blob").map((row) => [row.path, row.sha]));
  const cache = new Map<string, string>();
  return {
    baseline: "github",
    base,
    baseSha: ref.object.sha,
    treeSha: commit.tree.sha,
    blobs,
    async read(path: string): Promise<string | undefined> {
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

/** Offline baseline: the kit the base spec generates, as if it were the repository. */
function offlineState(target: GeneratedTarget, context: SyncContext): RepoState {
  const files = context.baseSpec
    ? generateKit(context.baseSpec.ir, { project: context.project, specText: context.baseSpec.text })
    : {};
  const byPath = new Map(Object.entries(files).filter(([file]) => included(target, file)).map(([file, text]) => [repoFile(target, file), text]));
  return {
    baseline: context.baseSpec ? "base-spec" : "empty",
    base: target.base ?? "main",
    blobs: new Map([...byPath].map(([path, text]) => [path, gitBlobSha(text)])),
    async read(path: string): Promise<string | undefined> {
      return byPath.get(path);
    },
  };
}

function parseJson<T>(text: string | undefined): T | undefined {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

function conventionalTitle(api: ApiIR, version: BumpDecision): string {
  const subject = `sync with the ${oneLine(api.name)} API spec`;
  const suffix = version.to !== version.from ? ` (${version.from} to ${version.to})` : "";
  if (version.level === "major") return `feat(sdk)!: ${subject}${suffix}`;
  if (version.level === "minor") return `feat(sdk): ${subject}${suffix}`;
  if (version.level === "patch") return `fix(sdk): ${subject}${suffix}`;
  return `chore(sdk): ${subject}${suffix}`;
}

function changeRows(changes: readonly Change[]): string[] {
  if (!changes.length) return [];
  return [
    "| Id | Kind | What changed |",
    "| --- | --- | --- |",
    ...changes.map((change) => `| ${change.id} | ${change.kind} | ${cell(explainChange(change))} |`),
  ];
}

function renderBody(plan: Omit<SyncPlan, "body" | "patch" | "applied" | "action" | "reason" | "pull">, context: SyncContext): string {
  const { target, version, changes, impact } = plan;
  const lines: string[] = [];
  lines.push(`This pull request regenerates the SDK from the current ${oneLine(context.after.name)} API spec (${oneLine(context.after.version)}). Lockstep opened it and updates it in place when the spec changes again.`, "");
  if (context.specUrl) lines.push(`Spec change: [${cell(context.specLabel ?? context.specUrl)}](${context.specUrl})`, "");
  lines.push(
    version.to !== version.from
      ? `**Version: ${version.from} to ${version.to}** (${bumpLabel(version)}${version.because.length ? `, because of ${version.because.join(", ")}` : ""}${version.note ? `; ${version.note}` : ""}).`
      : `**Version stays ${version.from}.**${version.note ? ` ${version.note}.` : ""}`,
    "",
  );
  if (impact) {
    const breaking = impact.changes.filter((change) => change.kind === "breaking");
    const rest = impact.changes.filter((change) => change.kind !== "breaking");
    if (breaking.length) lines.push(`### Breaking changes (${breaking.length})`, "", ...changeRows(breaking), "");
    if (rest.length) lines.push(`### Other changes (${rest.length})`, "", ...changeRows(rest), "");
    if (!impact.changes.length) lines.push("The API did not change. The generated files differ because the generator or its settings did.", "");
  } else {
    lines.push("There was no earlier spec in this repository to compare with, so the changes are listed by file only.", "");
  }
  const bySurface = new Map<KitSurface, FileChange[]>();
  for (const change of changes) {
    const kitFile = target.path ? change.path.slice(target.path.length + 1) : change.path;
    const surface = surfaceOfFile(kitFile);
    bySurface.set(surface, [...(bySurface.get(surface) ?? []), change]);
  }
  lines.push(`### Files (${changes.length})`, "");
  for (const [surface, rows] of bySurface) {
    lines.push(`<details><summary>${SURFACE_LABEL[surface]}: ${rows.length} ${rows.length === 1 ? "file" : "files"}</summary>`, "");
    for (const row of rows) lines.push(`- \`${row.path}\` (${row.status})`);
    lines.push("", "</details>");
  }
  lines.push("");
  if (plan.skipped.length) {
    lines.push("### Left out", "");
    for (const row of plan.skipped) lines.push(`- \`${row.path}\`: ${row.reason}`);
    lines.push("");
  }
  lines.push(
    "### Before you merge",
    "",
    "- Every file here is generated. Change the spec or `lockstep.yaml`, not these files: a hand edit is overwritten on the next sync.",
    "- This branch belongs to Lockstep. Commits pushed to it by hand stop the next sync until they are removed.",
    "- `lockstep artifact-proof` in this repository checks that the files match the spec byte for byte.",
    "",
    syncMarker(target, plan.digest),
  );
  return fitBody(`${lines.join("\n")}\n`);
}

function sameBranchReason(target: GeneratedTarget, base: string): string {
  return `branch ${target.branch} is the base branch of ${repoName(target.repo)}. Sync only writes to a branch of its own and opens a pull request for review, so it will not commit there. Remove "branch" from this SDK in the fleet file, or set it to a branch that is not ${base}.`;
}

function sameBranchPlan(target: GeneratedTarget, state: RepoState, after: ApiIR): SyncPlan {
  const version: BumpDecision = { level: "none", from: "", to: "", because: [] };
  return {
    target,
    action: "blocked",
    reason: sameBranchReason(target, state.base),
    baseline: state.baseline,
    base: state.base,
    branch: target.branch,
    version,
    changes: [],
    title: conventionalTitle(after, version),
    body: "",
    commitMessage: "",
    digest: "",
    patch: "",
    skipped: [],
    applied: false,
  };
}

/**
 * Build the plan for one SDK repository. Reads only. With a token the
 * repository itself is the baseline; without one the base spec's kit is.
 */
export async function planSync(target: GeneratedTarget, context: SyncContext): Promise<SyncPlan> {
  const { client, project, after } = context;
  const state = client.canRead ? await githubState(client, target) : offlineState(target, context);
  if (target.branch === state.base) {
    // The fleet file can only refuse this when it names the base. When the base
    // is the repository's default branch, it is known only now.
    return sameBranchPlan(target, state, after);
  }
  const kitFile = (name: string): Promise<string | undefined> => state.read(repoFile(target, name));

  // What the repository was generated from, read from the repository itself.
  const sourceName = after.source.openapi === "graphql" ? "schema.graphql" : "openapi.yaml";
  const previousSpec = await kitFile(sourceName);
  let before: ApiIR | undefined;
  if (previousSpec !== undefined) {
    try {
      before = parseSpec(context.specPath, previousSpec, project);
    } catch {
      before = undefined;
    }
  }
  before ??= context.baseSpec?.ir;
  const previousManifest = parseJson<{ version?: unknown }>(await kitFile("release-manifest.json"));
  const previousFiles = parseJson<{ files?: Array<{ path?: unknown }> }>(await kitFile("artifact-manifest.json"));
  const previousChangelog = await kitFile("CHANGELOG.md");
  const lockText = await kitFile("lockstep.lock");
  let lockfile: Lockfile | undefined;
  try {
    lockfile = lockText ? parseLockfile(JSON.parse(lockText)) : undefined;
  } catch {
    lockfile = undefined;
  }
  const firstSync = previousManifest === undefined;
  const sameVersionKit = generateKit(after, {
    project,
    specText: context.specText,
    ...(typeof previousManifest?.version === "string" ? { version: previousManifest.version } : {}),
    ...(carriedChangelogText(previousChangelog) ? { changelog: previousChangelog } : {}),
    ...(lockfile ? { lockfile } : {}),
  });
  const currentVersion = typeof previousManifest?.version === "string"
    ? previousManifest.version
    : parseJson<{ version?: string }>(sameVersionKit["release-manifest.json"])?.version ?? "0.1.0";

  const skipped: SyncPlan["skipped"] = [];
  const compare = async (kit: Record<string, string>): Promise<FileChange[]> => {
    const changes: FileChange[] = [];
    const wanted = new Set<string>();
    for (const [file, text] of Object.entries(kit).sort(([a], [b]) => a.localeCompare(b))) {
      if (!included(target, file)) continue;
      const path = repoFile(target, file);
      if (path.startsWith(".github/workflows/") && !target.allowWorkflows) {
        if (!skipped.some((row) => row.path === path)) skipped.push({ path, reason: "workflow files need allowWorkflows: true in the fleet file and a token with the workflows permission" });
        continue;
      }
      wanted.add(path);
      const existing = state.blobs.get(path);
      if (existing === gitBlobSha(text)) continue;
      changes.push({ path, status: existing ? "changed" : "added", ...(existing ? { before: await state.read(path) } : {}), after: text });
    }
    // A file the last generation owned and this one no longer emits is deleted.
    for (const row of previousFiles?.files ?? []) {
      if (typeof row.path !== "string" || !included(target, row.path)) continue;
      const path = repoFile(target, row.path);
      if (wanted.has(path) || !state.blobs.has(path) || row.path in kit) continue;
      // Deleting a workflow is as much a workflow write as adding one.
      if (path.startsWith(".github/workflows/") && !target.allowWorkflows) {
        if (!skipped.some((skip) => skip.path === path)) skipped.push({ path, reason: "the new kit no longer emits this workflow file, but deleting it needs allowWorkflows: true in the fleet file and a token with the workflows permission" });
        continue;
      }
      changes.push({ path, status: "removed", before: await state.read(path) });
    }
    return changes.sort((a, b) => a.path.localeCompare(b.path));
  };

  let changes = await compare(sameVersionKit);
  const impact = before ? oneLineReport(diffIr(before, after, [], { waiveOmissions: project?.overlay?.waiveOmissions })) : undefined;
  let version: BumpDecision = { level: "none", from: currentVersion, to: currentVersion, because: [] };
  if (changes.length && !firstSync) {
    version = decideBump(currentVersion, impact?.changes ?? [], true);
    const entry = changelogEntry(version.to, impact?.changes ?? [], version.note);
    const bumpedKit = generateKit(after, {
      project,
      specText: context.specText,
      version: version.to,
      changelog: mergeChangelog(previousChangelog, version.to, entry),
      ...(lockfile ? { lockfile } : {}),
    });
    changes = await compare(bumpedKit);
  }

  const digest = sha256Hex(JSON.stringify([
    target.id,
    state.base,
    changes.map((change) => [change.path, change.status, change.after === undefined ? null : gitBlobSha(change.after)]),
  ])).slice(0, 20);
  const title = conventionalTitle(after, version);
  const commitMessage = [
    title,
    "",
    `Regenerated by lockstep sync from the ${oneLine(after.name)} API spec (${oneLine(after.version)}).`,
    ...(context.specUrl ? [`Spec change: ${context.specUrl}`] : []),
    "",
    `${TRAILER}: ${target.id}`,
  ].join("\n");
  const partial = { target, baseline: state.baseline, base: state.base, branch: target.branch, version, changes, ...(impact ? { impact } : {}), title, commitMessage, digest, skipped };
  const body = renderBody(partial, context);
  const patch = unifiedPatch(changes.map((change) => ({ path: change.path, before: change.before, after: change.after })));
  const plan: SyncPlan = { ...partial, action: "open", reason: "", body, patch, applied: false };

  if (!changes.length) {
    return { ...plan, action: "noop", reason: `${repoName(target.repo)} already matches the spec` };
  }
  if (!client.canRead) {
    return { ...plan, action: "open", reason: "no token: the SDK repository was not read, so the plan is built from the base spec and an existing pull request is not known" };
  }
  return resolveRemote(plan, context, state);
}

/** How many merge commits on the sync branch are walked through before giving up. */
const MERGE_WALK_LIMIT = 10;

/**
 * Whether the sync branch holds only Lockstep's work. Its tip is Lockstep's
 * commit, or the base itself, or merge commits on top of Lockstep's commit
 * that bring in nothing but the base branch's own history: that is what
 * GitHub's "Update branch" button makes. Any other commit is a human's.
 */
async function branchOwner(client: GitHubClient, root: string, target: GeneratedTarget, tip: string, baseSha: string | undefined): Promise<{ ours: boolean; message: string }> {
  let sha = tip;
  let message = "";
  for (let step = 0; step <= MERGE_WALK_LIMIT; step += 1) {
    if (sha === baseSha) return { ours: true, message };
    const commit = await client.get<CommitRow>(`${root}/git/commits/${sha}`);
    message = commit.message;
    const parents = (commit.parents ?? []).map((parent) => parent.sha);
    if (parents.length < 2) return { ours: commit.message.includes(`${TRAILER}: ${target.id}`), message };
    for (const merged of parents.slice(1)) {
      if (!baseSha || !(await onBase(client, root, merged, baseSha))) return { ours: false, message };
    }
    sha = parents[0] ?? "";
  }
  return { ours: false, message };
}

/** True when `commit` is part of the base branch's history: the base tip is it or is ahead of it. */
async function onBase(client: GitHubClient, root: string, commit: string, baseSha: string): Promise<boolean> {
  if (commit === baseSha) return true;
  const compared = await client.get<{ status?: string }>(`${root}/compare/${commit}...${baseSha}`);
  return compared.status === "ahead" || compared.status === "identical";
}

async function resolveRemote(input: SyncPlan, context: SyncContext, state: RepoState): Promise<SyncPlan> {
  let plan = input;
  const { client } = context;
  const { target } = plan;
  const root = repoPath(target.repo);
  const head = `${target.repo.owner}:${target.branch}`;
  const open = (await client.list<PullRow>(`${root}/pulls`, { state: "open", head, base: state.base }, 2)).items[0];
  const branch = await client.find<{ object: { sha: string } }>(`${root}/git/ref/heads/${target.branch}`);
  plan = { ...plan, branchTip: branch?.object.sha ?? null };
  if (branch) {
    const owner = await branchOwner(client, root, target, branch.object.sha, state.baseSha);
    if (!owner.ours && !context.forceBranch) {
      return {
        ...plan,
        action: "blocked",
        reason: `branch ${target.branch} in ${repoName(target.repo)} has a commit Lockstep did not write ("${owner.message.split("\n")[0]?.slice(0, 80)}"). Sync will not overwrite it. Move that commit elsewhere, or rerun with --force-branch.`,
        ...(open ? { pull: { number: open.number, url: open.html_url } } : {}),
      };
    }
  }
  if (open) {
    const pull = { number: open.number, url: open.html_url };
    if (branch && digestOf(open.body, target) === plan.digest) {
      return { ...plan, action: "noop", reason: `pull request #${open.number} already carries this change`, pull };
    }
    return { ...plan, action: "update", reason: `pull request #${open.number} is open and will be updated`, pull };
  }
  const closed = (await client.list<PullRow>(`${root}/pulls`, { state: "closed", head, base: state.base }, 1)).items
    .find((pull) => !pull.merged_at && digestOf(pull.body, target) === plan.digest);
  if (closed) {
    return {
      ...plan,
      action: "blocked",
      reason: `pull request #${closed.number} for this exact change was closed without merging. Sync will not reopen it. It opens a new one when the spec changes again.`,
      pull: { number: closed.number, url: closed.html_url },
    };
  }
  return { ...plan, action: "open", reason: "no open sync pull request" };
}

/**
 * Send the plan. On a dry-run client every write is recorded and nothing is
 * sent, so this is also what prints "would do" lines. Order matters: the
 * branch is moved before the pull request is touched, so a crash between the
 * two leaves a branch the next run adopts, never a pull request with no code.
 */
export async function applySync(plan: SyncPlan, context: SyncContext): Promise<SyncPlan> {
  const { client } = context;
  const { target } = plan;
  if (plan.action !== "open" && plan.action !== "update") return plan;
  const root = repoPath(target.repo);
  const name = repoName(target.repo);
  // Second guard, so no caller can build a plan that force-moves the base branch.
  if (plan.branch === plan.base) throw new Error(sameBranchReason(target, plan.base));
  if (!client.canRead) {
    await client.mutate("POST", `${root}/git/trees`, undefined, `push ${plan.changes.length} regenerated files to ${name}@${plan.branch}`);
    await client.mutate("POST", `${root}/pulls`, { title: plan.title, head: plan.branch, base: plan.base, body: plan.body, draft: target.draft }, `open or update the sync pull request on ${name}`);
    return plan;
  }
  // A commit pushed to the sync branch after the plan was read must not be overwritten.
  const branchNow = async (): Promise<{ object: { sha: string } } | undefined> => {
    const now = await client.find<{ object: { sha: string } }>(`${root}/git/ref/heads/${plan.branch}`);
    if (plan.branchTip !== undefined && (now?.object.sha ?? null) !== plan.branchTip) {
      throw new Error(`${name}@${plan.branch} moved since the plan was read (was ${plan.branchTip?.slice(0, 7) ?? "absent"}, now ${now?.object.sha.slice(0, 7) ?? "absent"}). Nothing was overwritten. Rerun sync to plan against the new tip.`);
    }
    return now;
  };
  await branchNow();
  // Re-read the base tip: the plan may be minutes old.
  const baseRef = await client.get<{ object: { sha: string } }>(`${root}/git/ref/heads/${plan.base}`);
  const baseCommit = await client.get<{ tree: { sha: string } }>(`${root}/git/commits/${baseRef.object.sha}`);
  const entries: Array<Record<string, unknown>> = [];
  for (const change of plan.changes) {
    if (change.after === undefined) {
      entries.push({ path: change.path, mode: "100644", type: "blob", sha: null });
    } else if (change.after.length > INLINE_CONTENT_LIMIT) {
      const blob = await client.mutate<{ sha: string }>("POST", `${root}/git/blobs`, { content: change.after, encoding: "utf-8" }, `upload ${change.path} to ${name}`);
      entries.push({ path: change.path, mode: "100644", type: "blob", sha: blob?.sha ?? "(dry run)" });
    } else {
      entries.push({ path: change.path, mode: "100644", type: "blob", content: change.after });
    }
  }
  const tree = await client.mutate<{ sha: string }>("POST", `${root}/git/trees`, { base_tree: baseCommit.tree.sha, tree: entries }, `write ${plan.changes.length} files as a tree in ${name}`);
  const commit = await client.mutate<{ sha: string }>("POST", `${root}/git/commits`, { message: plan.commitMessage, tree: tree?.sha ?? "(dry run)", parents: [baseRef.object.sha] }, `commit "${plan.title}" in ${name}`);
  const branch = await branchNow();
  if (branch) {
    await client.mutate("PATCH", `${root}/git/refs/heads/${plan.branch}`, { sha: commit?.sha ?? "(dry run)", force: true }, `move ${name}@${plan.branch} to the new commit`);
  } else {
    await client.mutate("POST", `${root}/git/refs`, { ref: `refs/heads/${plan.branch}`, sha: commit?.sha ?? "(dry run)" }, `create branch ${plan.branch} in ${name}`);
  }
  let pull = plan.pull;
  if (plan.action === "update" && pull) {
    const updated = await client.mutate<PullRow>("PATCH", `${root}/pulls/${pull.number}`, { title: plan.title, body: plan.body }, `update pull request ${name}#${pull.number}`);
    pull = { number: pull.number, url: updated?.html_url ?? pull.url };
  } else {
    const request = { title: plan.title, head: plan.branch, base: plan.base, body: plan.body, draft: target.draft };
    try {
      const created = await client.mutate<PullRow>("POST", `${root}/pulls`, request, `open pull request on ${name}: ${plan.title}`);
      if (created) pull = { number: created.number, url: created.html_url };
    } catch (error) {
      // Another run opened it between our read and our write. Adopt that one.
      if (!(error instanceof GitHubApiError) || error.status !== 422) throw error;
      const raced = (await client.list<PullRow>(`${root}/pulls`, { state: "open", head: `${target.repo.owner}:${plan.branch}`, base: plan.base }, 1)).items[0];
      if (!raced) throw error;
      const updated = await client.mutate<PullRow>("PATCH", `${root}/pulls/${raced.number}`, { title: plan.title, body: plan.body }, `update pull request ${name}#${raced.number}`);
      pull = { number: raced.number, url: updated?.html_url ?? raced.html_url };
    }
  }
  return { ...plan, ...(pull ? { pull } : {}), applied: client.write };
}

/** Terminal lines for one plan. */
export function formatSyncPlan(plan: SyncPlan, write: boolean): string[] {
  const name = repoName(plan.target.repo);
  const verb = plan.action === "open"
    ? write ? "opened pull request" : "would open a pull request"
    : plan.action === "update"
      ? write ? "updated pull request" : "would update pull request"
      : plan.action === "noop" ? "nothing to do" : "BLOCKED";
  const lines = [`${plan.target.id} (${name}, generated): ${verb}${plan.pull ? ` #${plan.pull.number}` : ""}${plan.pull?.url ? ` ${plan.pull.url}` : ""}`];
  if (plan.reason) lines.push(`  ${plan.reason}`);
  if (plan.action === "noop" || plan.action === "blocked") return lines;
  lines.push(`  title:    ${plan.title}`);
  lines.push(`  branch:   ${plan.branch} -> ${plan.base}`);
  lines.push(`  version:  ${plan.version.from} -> ${plan.version.to} (${bumpLabel(plan.version)})`);
  lines.push(`  baseline: ${plan.baseline === "github" ? "the SDK repository on GitHub" : plan.baseline === "base-spec" ? "the kit the base spec generates (repository not read)" : "none (first sync)"}`);
  const counts = { added: 0, changed: 0, removed: 0 };
  for (const change of plan.changes) counts[change.status] += 1;
  lines.push(`  files:    ${plan.changes.length} (${counts.changed} changed, ${counts.added} added, ${counts.removed} removed)`);
  for (const change of plan.changes.slice(0, 40)) lines.push(`    ${change.status === "added" ? "+" : change.status === "removed" ? "-" : "~"} ${change.path}`);
  if (plan.changes.length > 40) lines.push(`    and ${plan.changes.length - 40} more`);
  for (const row of plan.skipped) lines.push(`  left out: ${row.path} (${row.reason})`);
  return lines;
}
