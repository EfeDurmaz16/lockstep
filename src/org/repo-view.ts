/**
 * RepoView: the file reader every org and read module takes, so the same readers work on a remote
 * repository read file by file, on a blobless partial clone, on a full checkout, or on a plain folder.
 *
 * remote: the tree comes from REST git/trees when a token is set and the REST budget allows it, and from
 *   a blobless partial clone otherwise (git, not REST). Files come from raw.githubusercontent.com, and from
 *   the partial clone when raw answers 403 or 429.
 * partial: tree and files both from a partial clone.
 * checkout: a folder on disk (a clone, an unpacked archive, or a plain directory).
 *
 * Every tree and every file read through remote and partial goes into the fact store under its sha, so
 * an offline run replays the same reads with no git and no network.
 */
import { closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { NetRefused, QuotaExceeded, type Checkout, type PartialClone, type RuntimeContext } from "../runtime/index.js";
import type { GitHubReader } from "./github.js";
import type { FactStore, StoreKey } from "./store.js";
import { BudgetSpent, type RepoListing, type RepoRef, type RunMeter, type TreeEntry } from "./types.js";

export interface RepoView {
  readonly repo: RepoRef;
  readonly mode: "remote" | "checkout" | "partial";
  list(): Promise<TreeEntry[]>;
  /** undefined when the path does not exist. Throws when the file is larger than maxBytes (default 2 MiB). */
  read(path: string, options?: { maxBytes?: number }): Promise<string | undefined>;
  /** A link a person can open: https://github.com/<o>/<r>/blob/<sha>/<path>#L<line>. */
  link(path: string, line?: number): string;
  readonly truncated: boolean;
}

export const DEFAULT_READ_BYTES = 2 * 1024 * 1024;

/** Thrown when a file is over the read cap. */
export class FileTooLarge extends Error {
  readonly path: string;
  readonly maxBytes: number;
  constructor(path: string, maxBytes: number) {
    super(`${path} is larger than the ${maxBytes} byte read cap`);
    this.name = "FileTooLarge";
    this.path = path;
    this.maxBytes = maxBytes;
  }
}

/** Text of a file, or undefined when it is missing or over the cap. Other errors (network, budget) are thrown. */
export async function readCapped(view: RepoView, path: string, maxBytes: number): Promise<string | undefined> {
  try {
    return await view.read(path, { maxBytes });
  } catch (error) {
    if (error instanceof FileTooLarge) return undefined;
    throw error;
  }
}

/** Directories whose files describe something else: a vendored copy, an example, a test fixture. */
const FOREIGN_DIRS: ReadonlySet<string> = new Set(["node_modules", "vendor", "third_party", "examples", "example", "samples", "sample", "test", "tests", "fixtures", "e2e", "testdata", "__tests__"]);

/** True when a directory on the path is an example, test, fixture or vendored folder. */
export function inForeignDir(path: string): boolean {
  return path.split("/").slice(0, -1).some((segment) => FOREIGN_DIRS.has(segment.toLowerCase()));
}

/** Stored value of a file key: the text, a note that the path is not a file at that sha, or (kept by putFailure, read
 *  back only offline) the error a read met. */
type StoredFile = { text: string } | { missing: true } | { tooLarge: number } | { error: string };

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** https://github.com/<o>/<r>/blob/<sha>/<path>#L<line>; for a view with no repository, the path and line. */
export function repoLink(repo: RepoRef, path: string, line?: number): string {
  if (!repo.owner) return line ? `${path}#L${line}` : path;
  const at = repo.sha || repo.defaultBranch || "HEAD";
  return `https://${repo.host}/${repo.owner}/${repo.name}/blob/${at}/${encodePath(path)}${line ? `#L${line}` : ""}`;
}

function repoSlug(repo: RepoRef): string {
  return `${repo.owner}/${repo.name}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function cappedText(bytes: Uint8Array, path: string, maxBytes: number): string {
  if (bytes.byteLength > maxBytes) throw new FileTooLarge(path, maxBytes);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
}

function storedRead(store: FactStore, key: StoreKey & { kind: "file" }, maxBytes: number): string | undefined | null {
  const known = store.get<StoredFile>(key);
  if (!known) return null;
  const value = known.value;
  if ("error" in value) throw new Error(value.error);
  if ("missing" in value) return undefined;
  if ("tooLarge" in value) {
    if (value.tooLarge > maxBytes) throw new FileTooLarge(key.path, maxBytes);
    return null;
  }
  if (Buffer.byteLength(value.text, "utf8") > maxBytes) throw new FileTooLarge(key.path, maxBytes);
  return value.text;
}

/** The clone URL git is given for a repository: <githubWeb>/<owner>/<repo>.git. */
export function cloneUrl(ctx: RuntimeContext, repo: Pick<RepoRef, "owner" | "name">): string {
  return `${ctx.endpoints.githubWeb.replace(/\/+$/, "")}/${repo.owner}/${repo.name}.git`;
}

/**
 * The commit a listing's default branch points at, read with git ls-remote (no REST call). Kept in the fact
 * store for 24 hours, so an offline run gets the same sha. undefined when the repository or branch is gone.
 */
export async function resolveRepo(listing: RepoListing, ctx: RuntimeContext, store: FactStore, meter?: RunMeter): Promise<RepoRef | undefined> {
  const url = cloneUrl(ctx, listing);
  // Keyed by the repository's github.com address, not the endpoint, so a snapshot replays under any endpoints.
  const key: StoreKey = { kind: "http", url: `https://github.com/${listing.owner}/${listing.name}.git#${listing.defaultBranch}` };
  const known = store.get<{ sha: string } | { missing: true }>(key);
  let sha: string | undefined;
  if (known && (known.fresh || store.offline)) sha = "sha" in known.value ? known.value.sha : undefined;
  else {
    if (meter) meter.gitFetches += 1;
    const resolved = await ctx.workspace.resolveRef(url, listing.defaultBranch);
    sha = resolved?.sha;
    store.put(key, sha ? { sha } : { missing: true });
  }
  return sha ? { host: "github.com", owner: listing.owner, name: listing.name, sha, defaultBranch: listing.defaultBranch } : undefined;
}

function treeFromClone(entries: Array<{ path: string; type: "blob" | "tree" | "commit" }>): TreeEntry[] {
  return entries.map((entry) => ({ path: entry.path, type: entry.type }));
}

/** A view over a blobless partial clone: tree and files from git, every value stored under its sha. */
export function partialRepoView(clone: PartialClone, repo: RepoRef, store: FactStore, meter?: RunMeter): RepoView {
  const slug = repoSlug(repo);
  return {
    repo,
    mode: "partial",
    truncated: false,
    async list() {
      const known = store.get<{ entries: TreeEntry[]; truncated: boolean }>({ kind: "tree", repo: slug, sha: repo.sha });
      if (known) return known.value.entries;
      const entries = treeFromClone(await clone.list());
      store.put({ kind: "tree", repo: slug, sha: repo.sha }, { entries, truncated: false });
      return entries;
    },
    async read(path, options = {}) {
      const maxBytes = options.maxBytes ?? DEFAULT_READ_BYTES;
      const key = { kind: "file" as const, repo: slug, sha: repo.sha, path };
      const known = storedRead(store, key, maxBytes);
      if (known !== null) return known;
      if (meter) meter.gitFetches += 1;
      let bytes: Uint8Array | undefined;
      try {
        bytes = await clone.read(path, maxBytes);
      } catch (error) {
        if (error instanceof QuotaExceeded) {
          store.put(key, { tooLarge: maxBytes + 1 });
          throw new FileTooLarge(path, maxBytes);
        }
        store.putFailure(key, { error: messageOf(error) });
        throw error;
      }
      if (!bytes) {
        store.put(key, { missing: true });
        return undefined;
      }
      const text = cappedText(bytes, path, maxBytes);
      store.put(key, { text });
      return text;
    },
    link: (path, line) => repoLink(repo, path, line),
  };
}

/**
 * A view of one repository at one sha. The tree: REST when the reader is authenticated and has budget, else
 * a partial clone. Files: raw.githubusercontent.com, with the partial clone as the fallback on 403 or 429.
 */
export async function remoteRepoView(repo: RepoRef, github: GitHubReader, ctx: RuntimeContext, store: FactStore, options: { meter?: RunMeter } = {}): Promise<RepoView> {
  const slug = repoSlug(repo);
  const meter = options.meter;
  const rawBase = ctx.endpoints.githubRaw.replace(/\/+$/, "");
  const rawHost = new URL(rawBase).host;
  let partialCache: PartialClone | undefined;
  const partial = async (): Promise<PartialClone> => {
    if (!partialCache) {
      if (meter) {
        meter.gitFetches += 1;
        meter.clones += 1;
      }
      partialCache = await ctx.workspace.partialClone(cloneUrl(ctx, repo), repo.sha);
    }
    return partialCache;
  };
  const stored = store.get<{ entries: TreeEntry[]; truncated: boolean }>({ kind: "tree", repo: slug, sha: repo.sha });
  let tree = stored && (!stored.value.truncated || store.offline) ? stored.value : undefined;
  if (!tree && github.authenticated && github.budgetLeft() > 0) {
    const rest = await github.tree(repo.owner, repo.name, repo.sha);
    if (!rest.truncated) tree = rest;
  }
  if (!tree) {
    // No token, no REST budget, or a tree GitHub truncated: git lists the whole tree and is never truncated.
    tree = { entries: treeFromClone(await (await partial()).list()), truncated: false };
    store.put({ kind: "tree", repo: slug, sha: repo.sha }, tree);
  }
  const listed = tree;
  // A path the whole tree does not list as a file is not at this commit: no raw read is spent to hear the 404
  // (a gradle.properties next to every Gradle module, a Directory.Build.props next to every .csproj).
  const files = listed.truncated ? undefined : new Set(listed.entries.filter((entry) => entry.type === "blob").map((entry) => entry.path));
  return {
    repo,
    mode: "remote",
    truncated: listed.truncated,
    async list() {
      return listed.entries;
    },
    async read(path, options = {}) {
      const maxBytes = options.maxBytes ?? DEFAULT_READ_BYTES;
      if (files && !files.has(path)) return undefined;
      const key = { kind: "file" as const, repo: slug, sha: repo.sha, path };
      const known = storedRead(store, key, maxBytes);
      if (known !== null) return known;
      if (meter?.maxRawFetches !== undefined && meter.rawFetches >= meter.maxRawFetches) {
        throw new BudgetSpent("raw", `this run's budget of ${meter.maxRawFetches} raw file reads is spent; ${slug}/${path} was not read`);
      }
      if (meter) meter.rawFetches += 1;
      const url = `${rawBase}/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/${repo.sha}/${encodePath(path)}`;
      let result;
      try {
        result = await ctx.http(url, { policy: { allowHosts: [rawHost], redirects: "same-origin", maxBodyBytes: maxBytes } });
      } catch (error) {
        if (error instanceof NetRefused && error.code === "too-large") {
          store.put(key, { tooLarge: maxBytes + 1 });
          throw new FileTooLarge(path, maxBytes);
        }
        store.putFailure(key, { error: messageOf(error) });
        throw error;
      }
      if (result.status === 404) {
        store.put(key, { missing: true });
        return undefined;
      }
      if (result.status === 403 || result.status === 429) {
        const fallback = partialRepoView(await partial(), repo, store, meter);
        return fallback.read(path, { maxBytes });
      }
      if (result.status !== 200) {
        const message = `${url} answered ${result.status}`;
        store.putFailure(key, { error: message });
        throw new Error(message);
      }
      const text = cappedText(result.body, path, maxBytes);
      store.put(key, { text });
      return text;
    },
    link: (path, line) => repoLink(repo, path, line),
  };
}

const SKIP_LOCAL = new Set([".git", "node_modules"]);

/** A view of a folder on disk. Symlinks are listed as nothing and never followed. */
export function localRepoView(dir: string, repo?: RepoRef): RepoView {
  const root = resolve(dir);
  const ref: RepoRef = repo ?? { host: "github.com", owner: "", name: basename(root), sha: "", defaultBranch: "" };
  let listed: TreeEntry[] | undefined;
  const walk = (rel: string, out: TreeEntry[]): void => {
    const here = rel ? join(root, rel) : root;
    let names: string[];
    try {
      names = readdirSync(here).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (SKIP_LOCAL.has(name)) continue;
      const path = rel ? `${rel}/${name}` : name;
      const stat = lstatSync(join(root, path));
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        out.push({ path, type: "tree" });
        walk(path, out);
      } else if (stat.isFile()) out.push({ path, type: "blob", size: stat.size });
    }
  };
  return {
    repo: ref,
    mode: "checkout",
    truncated: false,
    async list() {
      if (!listed) {
        listed = [];
        walk("", listed);
      }
      return listed;
    },
    async read(path, options = {}) {
      const maxBytes = options.maxBytes ?? DEFAULT_READ_BYTES;
      if (!path || path.startsWith("/") || path.split("/").includes("..")) return undefined;
      const full = resolve(root, path);
      if (!full.startsWith(root + sep)) return undefined;
      try {
        // A directory on the way that is a link must not lead out of the folder.
        if (!realpathSync(full).startsWith(realpathSync(root) + sep)) return undefined;
      } catch {
        return undefined;
      }
      let fd: number;
      try {
        fd = openSync(full, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
      } catch {
        return undefined;
      }
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile()) return undefined;
        if (stat.size > maxBytes) throw new FileTooLarge(path, maxBytes);
        const buffer = Buffer.alloc(stat.size);
        let offset = 0;
        while (offset < stat.size) {
          const got = readSync(fd, buffer, offset, stat.size - offset, offset);
          if (got <= 0) break;
          offset += got;
        }
        return buffer.subarray(0, offset).toString("utf8");
      } finally {
        closeSync(fd);
      }
    },
    link: (path, line) => repoLink(ref, path, line),
  };
}

/** A view of a clone the workspace made. */
export function checkoutRepoView(checkout: Checkout, repo: RepoRef): RepoView {
  return localRepoView(checkout.dir, repo);
}

/** The remote's tags, peeled (git ls-remote through the partial clone of `repo`), kept for 24 hours. */
export async function repoTags(repo: RepoRef, ctx: RuntimeContext, store: FactStore, meter?: RunMeter): Promise<Array<{ name: string; sha: string }>> {
  const key: StoreKey = { kind: "tags", repo: repoSlug(repo) };
  const known = store.get<Array<{ name: string; sha: string }>>(key);
  if (known && (known.fresh || store.offline)) return known.value;
  if (meter) meter.gitFetches += 2;
  const tags = await (await ctx.workspace.partialClone(cloneUrl(ctx, repo), repo.sha)).tags();
  store.put(key, tags);
  return tags;
}

/** The most commits one walk lists, newest first. A longer history is listed up to here and marked truncated. */
export const COMMITS_SINCE_LIMIT = 200;

export interface CommitsSince {
  commits: Array<{ sha: string; date: string; files: string[] }>;
  /** The walk stopped at COMMITS_SINCE_LIMIT: there are more commits after base than are listed. */
  truncated: boolean;
}

/** Commits after `base` (a tag or branch) up to repo.sha with the paths each changed; undefined when base is not a ref. */
export async function repoCommitsSince(repo: RepoRef, base: string, ctx: RuntimeContext, store: FactStore, meter?: RunMeter): Promise<CommitsSince | undefined> {
  const key: StoreKey = { kind: "commits", repo: repoSlug(repo), base, head: repo.sha, graph: true };
  const known = store.get<{ commits: CommitsSince["commits"]; limit?: number } | { missing: true }>(key);
  if (known) return "commits" in known.value ? { commits: known.value.commits, truncated: known.value.commits.length >= (known.value.limit ?? COMMITS_SINCE_LIMIT) } : undefined;
  if (meter) meter.gitFetches += 3;
  const commits = await (await ctx.workspace.partialClone(cloneUrl(ctx, repo), repo.sha)).commitsSince(base, COMMITS_SINCE_LIMIT);
  store.put(key, commits ? { commits, limit: COMMITS_SINCE_LIMIT } : { missing: true });
  return commits ? { commits, truncated: commits.length >= COMMITS_SINCE_LIMIT } : undefined;
}

/**
 * The HTTP status a reader who is not signed in gets for a page (HEAD, no credential), kept for 24 hours under
 * `keyUrl` (the page itself unless the caller names its canonical address). 0 when there was no answer; that
 * failure is kept only for a replay.
 */
export async function publicPageStatus(url: string, ctx: RuntimeContext, store: FactStore, keyUrl = url): Promise<number> {
  return (await publicPage(url, ctx, store, keyUrl)).status;
}

/** publicPageStatus with the address the same-origin redirects ended at, when there were any. */
async function publicPage(url: string, ctx: RuntimeContext, store: FactStore, keyUrl: string): Promise<{ status: number; finalUrl?: string }> {
  const key: StoreKey = { kind: "http", url: `HEAD ${keyUrl}` };
  const known = store.get<{ status: number; finalUrl?: string }>(key);
  if (known && (known.fresh || store.offline)) return known.value;
  try {
    const result = await ctx.http(url, { method: "HEAD", policy: { redirects: "same-origin" } });
    const value = { status: result.status, ...(result.url !== url ? { finalUrl: result.url } : {}) };
    store.put(key, value);
    return value;
  } catch {
    store.putFailure(key, { status: 0 });
    return { status: 0 };
  }
}

/**
 * The repository a github.com address leads to today: a renamed or moved repository (wildbit/postmark-dotnet) redirects
 * to its new owner (ActiveCampaign/postmark-dotnet). The same page read as repoPageStatus; undefined when the page does
 * not answer 200.
 */
export async function repoCanonical(repo: { owner: string; name: string }, ctx: RuntimeContext, store: FactStore): Promise<{ owner: string; name: string } | undefined> {
  const web = ctx.endpoints.githubWeb.replace(/\/+$/, "");
  const page = await publicPage(`${web}/${repo.owner}/${repo.name}`, ctx, store, `https://github.com/${repo.owner}/${repo.name}`);
  if (page.status !== 200) return undefined;
  if (!page.finalUrl) return { owner: repo.owner, name: repo.name };
  const [owner, name] = new URL(page.finalUrl).pathname.split("/").filter(Boolean);
  return owner && name ? { owner: owner.toLowerCase(), name: name.toLowerCase() } : { owner: repo.owner, name: repo.name };
}

/**
 * The status of a repository's page on the GitHub web endpoint, kept under its github.com address like
 * resolveRepo and repoResolves, so a snapshot replays under any endpoints.
 */
export function repoPageStatus(repo: { owner: string; name: string }, ctx: RuntimeContext, store: FactStore): Promise<number> {
  const page = `${ctx.endpoints.githubWeb.replace(/\/+$/, "")}/${repo.owner}/${repo.name}`;
  return publicPageStatus(page, ctx, store, `https://github.com/${repo.owner}/${repo.name}`);
}

/**
 * Whether git finds a repository at all (ls-remote of HEAD, no credential), kept for 24 hours under the repository's
 * github.com address, so a replay runs no git. A failure counts as not found and is kept only for a replay.
 */
export async function repoResolves(repo: { owner: string; name: string }, ctx: RuntimeContext, store: FactStore, meter?: RunMeter): Promise<boolean> {
  const key: StoreKey = { kind: "http", url: `https://github.com/${repo.owner}/${repo.name}.git#HEAD` };
  const known = store.get<{ sha: string } | { missing: true }>(key);
  if (known && (known.fresh || store.offline)) return "sha" in known.value;
  if (meter) meter.gitFetches += 1;
  try {
    const resolved = await ctx.workspace.resolveRef(cloneUrl(ctx, repo));
    store.put(key, resolved ? { sha: resolved.sha } : { missing: true });
    return Boolean(resolved);
  } catch {
    store.putFailure(key, { missing: true });
    return false;
  }
}
