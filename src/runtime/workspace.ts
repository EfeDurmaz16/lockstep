/**
 * Where untrusted repositories and archives land: a cache root with a byte quota for the run, caps
 * per clone, download and unpack, and git run with every ambient config switched off.
 *
 * git gets no system or global config (GIT_CONFIG_NOSYSTEM, GIT_CONFIG_GLOBAL=/dev/null, a scratch
 * HOME), so a credential helper, an insteadOf rewrite or a hooks path the user configured cannot
 * reach a stranger's repository, and a hook or an LFS filter inside the repository does nothing.
 * A clone's size is watched while git writes it, and the whole process group is killed at the cap.
 */
import { createHash } from "node:crypto";
import { closeSync, createReadStream, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { ArchiveRefused, untarGz, unzip, type ArchiveLimits } from "./archive.js";
import { ENV_HARDENING, type EnvView } from "./env.js";
import { NetRefused, type PolicyFetch } from "./net.js";
import type { SpawnResult, Spawner } from "./spawn.js";

export interface WorkspaceBudget {
  /** Everything this run writes under the workspace; default 2 GiB. */
  quotaBytes: number;
  /** One clone; default 300 MiB. */
  cloneCapBytes: number;
  /** One archive, unpacked; default 500 MiB. */
  unpackCapBytes: number;
  /** One archive, compressed; default 200 MiB. */
  downloadCapBytes: number;
  /** One clone or archive; default 200_000. */
  maxFiles: number;
  /** Default 180_000. */
  cloneTimeoutMs: number;
}

const MiB = 1024 * 1024;

export const DEFAULT_WORKSPACE_BUDGET: WorkspaceBudget = {
  quotaBytes: 2048 * MiB,
  cloneCapBytes: 300 * MiB,
  unpackCapBytes: 500 * MiB,
  downloadCapBytes: 200 * MiB,
  maxFiles: 200_000,
  cloneTimeoutMs: 180_000,
};

export type QuotaKind = "quota" | "clone" | "unpack" | "download" | "files";

export class QuotaExceeded extends Error {
  readonly what: QuotaKind;
  /** The limit that was passed: bytes, or a file count when `what` is "files". */
  readonly limitBytes: number;
  constructor(what: QuotaKind, limitBytes: number, message: string) {
    super(message.startsWith("refused:") ? message : `refused: ${message}`);
    this.name = "QuotaExceeded";
    this.what = what;
    this.limitBytes = limitBytes;
  }
}

export interface Checkout {
  repo: string;
  sha: string;
  dir: string;
  cached: boolean;
  bytes: number;
}

/** A blobless bare clone: the tree of one commit, with each file fetched only when it is read. */
export interface PartialClone {
  repo: string;
  sha: string;
  gitDir: string;
  cached: boolean;
  /** `git ls-tree -r -t` of the commit. Fetches nothing. */
  list(): Promise<Array<{ path: string; type: "blob" | "tree" | "commit" }>>;
  /** One file's bytes, fetched on demand; undefined when the path is not a file in the commit. QuotaExceeded past maxBytes. */
  read(path: string, maxBytes: number): Promise<Uint8Array | undefined>;
  /** `git ls-remote --tags`, peeled: an annotated tag names its commit. */
  tags(): Promise<Array<{ name: string; sha: string }>>;
  /** Commits after `base` (a tag or branch name) up to this clone's commit, newest first, with the paths each changed.
   *  Undefined when `base` is not a ref of the remote. */
  commitsSince(base: string, limit?: number): Promise<Array<{ sha: string; date: string; files: string[] }> | undefined>;
}

export interface Workspace {
  /** Cache root: <XDG_CACHE_HOME or ~/.cache>/lockstep, or --cache-dir. */
  readonly root: string;
  readonly budget: WorkspaceBudget;
  usedBytes(): number;
  /** "https://github.com/<owner>/<repo>" only (plus http to 127.0.0.1 when allowLoopbackRepos is set, for tests). `ref` is a
   *  branch, a tag or a sha. Cached under <root>/repos/<host>/<owner>/<repo>/<sha>; a second call for the same sha returns the same dir. */
  clone(repoUrl: string, ref?: string): Promise<Checkout>;
  /** Resolves a ref to a sha with `git ls-remote`; undefined when the repo or ref does not exist. No clone. A 40-hex
   *  ref is returned as it is, unchecked. */
  resolveRef(repoUrl: string, ref?: string): Promise<{ sha: string; ref: string } | undefined>;
  /** Blobless bare clone, same URL rule and quota as clone. Cached under <root>/partial/<host>/<owner>/<repo>/<sha>. */
  partialClone(repoUrl: string, ref?: string): Promise<PartialClone>;
  /** Downloads through PolicyFetch from one allowed host, to <root>/archives/<sha256>. */
  download(url: string, allowedHost: string): Promise<{ path: string; bytes: number; sha256: string }>;
  /** Unpacks a .tgz, .tar.gz, .whl or .zip (by its first bytes) into a fresh dir under <root>/unpacked/<sha256>. */
  unpack(archivePath: string): Promise<{ dir: string; files: number; bytes: number }>;
  /** A fresh empty dir under <root>/scratch that `dispose` removes. */
  scratch(prefix: string): string;
  /** Removes scratch dirs. Cached clones and archives stay. */
  dispose(): Promise<void>;
}

export interface WorkspaceDeps {
  spawn: Spawner;
  http: PolicyFetch;
  env: EnvView;
  root?: string;
  budget?: Partial<WorkspaceBudget>;
  /** Test seam: accept http://127.0.0.1:<port>/<owner>/<repo> repositories. Never reachable from argv or env. */
  allowLoopbackRepos?: boolean;
}

interface RepoAddress {
  /** What git is given. */
  url: string;
  /** Cache path segment for the host. */
  host: string;
  owner: string;
  name: string;
  /** "https://github.com/<owner>/<repo>" */
  canonical: string;
  loopback: boolean;
}

const OWNER = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
/** Characters git check-ref-format never allows in a ref: control characters, space, ~ ^ : ? * [ and backslash. */
const REF_FORBIDDEN = /[\x00-\x20\x7f~^:?*[\\]/;
const SHA = /^[0-9a-f]{40}$/i;

function repoAddress(raw: string, allowLoopback: boolean): RepoAddress {
  const refuse = (): never => {
    throw new NetRefused("host", raw, `${raw} is not a https://github.com/<owner>/<repo> repository URL`);
  };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return refuse();
  }
  if (url.username || url.password || url.search || url.hash) refuse();
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length !== 2) refuse();
  const owner = segments[0]!;
  const segment = segments[1]!;
  const name = segment.replace(/\.git$/, "");
  if (!OWNER.test(owner) || !REPO.test(name) || name === "." || name === "..") refuse();
  if (url.protocol === "https:" && url.hostname === "github.com" && !url.port) {
    return { url: `https://github.com/${owner}/${name}.git`, host: "github.com", owner, name, canonical: `https://github.com/${owner}/${name}`, loopback: false };
  }
  if (allowLoopback && url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port) {
    const base = `http://127.0.0.1:${url.port}/${owner}`;
    return { url: `${base}/${segment}`, host: `127.0.0.1_${url.port}`, owner, name, canonical: `${base}/${name}`, loopback: true };
  }
  return refuse();
}

/**
 * A branch, tag or sha name by the rules of git check-ref-format, plus a leading "-" (it would read as an option)
 * and a 200 character cap. Scoped release tags such as "@slack/webhook@8.0.2" pass; "@", "@{", "..", "//", a
 * leading or trailing "/", a trailing ".", a component that starts with "." or ends with ".lock" do not.
 */
function refName(ref: string): string {
  const refuse = (): never => {
    throw new Error(`refused: ${JSON.stringify(ref)} is not a branch, tag or sha name`);
  };
  if (ref.length === 0 || ref.length > 200 || ref === "@" || ref.startsWith("-")) refuse();
  if (REF_FORBIDDEN.test(ref) || ref.includes("..") || ref.includes("@{") || ref.endsWith(".")) refuse();
  const components = ref.split("/");
  if (components.some((component) => component === "" || component.startsWith(".") || component.endsWith(".lock"))) refuse();
  return ref;
}

/** Bytes of every file under `dir` (lstat sizes); entries that vanish while it walks are skipped. */
function treeBytes(dir: string): number {
  let total = 0;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    const path = join(dir, name);
    try {
      const stat = lstatSync(path);
      total += stat.isDirectory() ? treeBytes(path) : stat.size;
    } catch {
      // gone between readdir and lstat
    }
  }
  return total;
}

/** Number of non-directory entries under `dir`, not counting the names in `skip` at the top level. */
function countTreeFiles(dir: string, skip: readonly string[] = []): number {
  let count = 0;
  for (const name of readdirSync(dir)) {
    if (skip.includes(name)) continue;
    const path = join(dir, name);
    count += lstatSync(path).isDirectory() ? countTreeFiles(path) : 1;
  }
  return count;
}

function completedMarker(dir: string): { bytes: number; files: number } | undefined {
  const marker = `${dir}.complete`;
  if (!existsSync(marker) || !existsSync(dir)) return undefined;
  try {
    const value = JSON.parse(readFileSync(marker, "utf8")) as { bytes?: unknown; files?: unknown };
    return { bytes: Number(value.bytes) || 0, files: Number(value.files) || 0 };
  } catch {
    return undefined;
  }
}

function writeMarker(dir: string, value: { bytes: number; files: number }): void {
  writeFileSync(`${dir}.complete`, `${JSON.stringify(value)}\n`);
}

/** Moves a finished temp dir into place; when another run won the race, keeps theirs. */
function settle(tmp: string, dir: string): boolean {
  if (completedMarker(dir)) {
    rmSync(tmp, { recursive: true, force: true });
    return false;
  }
  rmSync(dir, { recursive: true, force: true });
  renameSync(tmp, dir);
  return true;
}

async function fileSha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

function leadingBytes(path: string, count: number): Buffer {
  const fd = openSync(path, "r");
  try {
    const out = Buffer.alloc(count);
    const got = readSync(fd, out, 0, count, 0);
    return out.subarray(0, got);
  } finally {
    closeSync(fd);
  }
}

/** git said the repository or ref is not there, or not public (an unauthenticated request that asked for a password). */
const NOT_FOUND = /not found|could not read Username|terminal prompts disabled|Authentication failed|returned error: 40[134]|does not appear to be a git repository|Couldn't find remote ref/i;

function gitFailure(what: string, result: SpawnResult): Error {
  const detail = result.timedOut ? "timed out" : result.stderr.trim().split("\n").slice(-3).join(" ").slice(0, 400) || `exit ${result.exit}`;
  return new Error(`${what} failed: ${detail}`);
}

export function createWorkspace(deps: WorkspaceDeps): Workspace {
  const budget: WorkspaceBudget = { ...DEFAULT_WORKSPACE_BUDGET, ...Object.fromEntries(Object.entries(deps.budget ?? {}).filter(([, value]) => value !== undefined)) };
  const xdg = deps.env.get("XDG_CACHE_HOME");
  const root = deps.root ?? join(xdg && isAbsolute(xdg) ? xdg : join(deps.env.get("HOME") ?? homedir(), ".cache"), "lockstep");
  const scratchDirs = new Set<string>();
  let used = 0;
  let gitHome: string | undefined;

  const scratch = (prefix: string): string => {
    const base = join(root, "scratch");
    mkdirSync(base, { recursive: true });
    const dir = mkdtempSync(join(base, `${prefix.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 40) || "tmp"}-`));
    scratchDirs.add(dir);
    return dir;
  };

  /** git with every ambient config off. `loopback` allows the http protocol, for test servers only. */
  const runGit = (args: readonly string[], options: { cwd?: string; loopback: boolean; timeoutMs?: number; signal?: AbortSignal; outputCapBytes?: number }): Promise<SpawnResult> => {
    gitHome ??= scratch("git-home");
    const flags = [
      "-c", "core.hooksPath=/dev/null",
      "-c", "core.symlinks=false",
      "-c", "core.fsmonitor=false",
      "-c", "protocol.allow=never",
      "-c", "protocol.https.allow=always",
      ...(options.loopback ? ["-c", "protocol.http.allow=always"] : []),
      "-c", "protocol.file.allow=never",
      "-c", "protocol.ext.allow=never",
      "-c", "credential.helper=",
      "-c", "http.followRedirects=false",
      "-c", "advice.detachedHead=false",
      "-c", "submodule.recurse=false",
      // No detached gc or maintenance after a fetch: it kept writing into a throwaway clone while the clone was
      // being removed (ENOTEMPTY on DataDog/dd-sdk-roku and getsentry/sentry-php, 2026-11-22).
      "-c", "gc.auto=0",
      "-c", "maintenance.auto=false",
      "-c", "fetch.writeCommitGraph=false",
    ];
    return deps.spawn.run("git", [...flags, ...args], {
      cwd: options.cwd ?? gitHome,
      envAllow: [],
      env: {
        ...ENV_HARDENING,
        HOME: gitHome,
        XDG_CONFIG_HOME: gitHome,
        GIT_TERMINAL_PROMPT: "0",
        GIT_LFS_SKIP_SMUDGE: "1",
        GIT_PROTOCOL_FROM_USER: "0",
        LC_ALL: "C",
      },
      timeoutMs: options.timeoutMs ?? budget.cloneTimeoutMs,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.outputCapBytes !== undefined ? { outputCapBytes: options.outputCapBytes } : {}),
    });
  };

  /** Runs git steps that write under `watch`, killing them when the bytes there pass the clone cap or the quota left. */
  const watchedGit = async (repo: RepoAddress, watch: string, steps: Array<readonly string[]>): Promise<SpawnResult> => {
    const left = budget.quotaBytes - used;
    const cap = Math.min(budget.cloneCapBytes, left);
    const what: QuotaKind = left < budget.cloneCapBytes ? "quota" : "clone";
    const over = (): QuotaExceeded => new QuotaExceeded(what, cap, `the clone of ${repo.canonical} passed the ${cap} byte ${what === "quota" ? "quota left for this run" : "clone cap"}`);
    if (cap <= 0) throw over();
    const controller = new AbortController();
    let passed = false;
    const timer = setInterval(() => {
      if (treeBytes(watch) > cap) {
        passed = true;
        controller.abort();
      }
    }, 250);
    try {
      let result: SpawnResult | undefined;
      for (const args of steps) {
        result = await runGit(args, { loopback: repo.loopback, signal: controller.signal });
        if (passed || treeBytes(watch) > cap) throw over();
        if (result.exit !== 0) return result;
      }
      return result!;
    } finally {
      clearInterval(timer);
    }
  };

  const lsRemoteRef = async (repoUrl: string, ref?: string): Promise<{ sha: string; ref: string } | undefined> => {
    const repo = repoAddress(repoUrl, deps.allowLoopbackRepos ?? false);
    if (ref !== undefined && SHA.test(refName(ref))) return { sha: ref.toLowerCase(), ref };
    const args = ref === undefined ? ["ls-remote", "--symref", repo.url, "HEAD"] : ["ls-remote", repo.url, `refs/heads/${ref}`, `refs/tags/${ref}`, `refs/tags/${ref}^{}`];
    const result = await runGit(args, { loopback: repo.loopback, timeoutMs: 60_000 });
    if (result.exit !== 0) {
      if (NOT_FOUND.test(result.stderr)) return undefined;
      throw gitFailure(`git ls-remote ${repo.canonical}`, result);
    }
    const refs = new Map<string, string>();
    let symref: string | undefined;
    for (const line of result.stdout.split("\n")) {
      const sym = /^ref: (\S+)\tHEAD$/.exec(line);
      if (sym) symref = sym[1];
      const pair = /^([0-9a-f]{40})\t(\S+)$/.exec(line);
      if (pair) refs.set(pair[2]!, pair[1]!);
    }
    if (ref === undefined) {
      const sha = refs.get("HEAD");
      return sha ? { sha, ref: symref?.replace(/^refs\/heads\//, "") ?? "HEAD" } : undefined;
    }
    const sha = refs.get(`refs/heads/${ref}`) ?? refs.get(`refs/tags/${ref}^{}`) ?? refs.get(`refs/tags/${ref}`);
    return sha ? { sha, ref } : undefined;
  };

  const resolveOrThrow = async (repo: RepoAddress, repoUrl: string, ref?: string): Promise<{ sha: string; ref: string }> => {
    const resolved = await lsRemoteRef(repoUrl, ref);
    if (!resolved) throw new Error(`${repo.canonical}${ref ? ` at ${ref}` : ""} was not found (only public repositories are read)`);
    return resolved;
  };

  const headOf = async (repo: RepoAddress, gitDirArgs: readonly string[]): Promise<string> => {
    const head = await runGit([...gitDirArgs, "rev-parse", "HEAD"], { loopback: repo.loopback, timeoutMs: 30_000 });
    const sha = head.stdout.trim();
    if (head.exit !== 0 || !SHA.test(sha)) throw gitFailure(`git rev-parse in ${repo.canonical}`, head);
    return sha;
  };

  const clone = async (repoUrl: string, ref?: string): Promise<Checkout> => {
    const repo = repoAddress(repoUrl, deps.allowLoopbackRepos ?? false);
    if (ref !== undefined) refName(ref);
    const resolved = await resolveOrThrow(repo, repoUrl, ref);
    const home = join(root, "repos", repo.host, repo.owner, repo.name);
    const known = join(home, resolved.sha);
    const cached = completedMarker(known);
    if (cached) return { repo: repo.canonical, sha: resolved.sha, dir: known, cached: true, bytes: cached.bytes };
    mkdirSync(home, { recursive: true });
    const tmp = mkdtempSync(join(home, ".tmp-"));
    try {
      const filter = "--filter=blob:limit=5m";
      const steps: Array<readonly string[]> =
        ref !== undefined && SHA.test(ref)
          ? [
              ["init", "--quiet", tmp],
              ["-C", tmp, "fetch", "--quiet", "--depth", "1", "--no-tags", filter, repo.url, resolved.sha],
              ["-C", tmp, "checkout", "--quiet", "--detach", "FETCH_HEAD"],
            ]
          : [["clone", "--quiet", "--depth", "1", "--no-tags", "--single-branch", "--no-recurse-submodules", filter, ...(ref !== undefined ? ["--branch", ref] : []), "--", repo.url, tmp]];
      const result = await watchedGit(repo, tmp, steps);
      if (result.exit !== 0) throw gitFailure(`git clone ${repo.canonical}`, result);
      const sha = await headOf(repo, ["-C", tmp]);
      const files = countTreeFiles(tmp, [".git"]);
      if (files > budget.maxFiles) throw new QuotaExceeded("files", budget.maxFiles, `${repo.canonical} has ${files} files, over the ${budget.maxFiles} file limit`);
      rmSync(join(tmp, ".git", "hooks"), { recursive: true, force: true });
      const bytes = treeBytes(tmp);
      const dir = join(home, sha);
      if (!settle(tmp, dir)) return { repo: repo.canonical, sha, dir, cached: true, bytes: completedMarker(dir)?.bytes ?? bytes };
      writeMarker(dir, { bytes, files });
      used += bytes;
      return { repo: repo.canonical, sha, dir, cached: false, bytes };
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  };

  const openPartial = (repo: RepoAddress, sha: string, gitDir: string, cached: boolean): PartialClone => {
    const inRepo = ["--git-dir", gitDir];
    const remoteRefs = async (patterns: readonly string[], tagsOnly: boolean): Promise<Map<string, string>> => {
      const result = await runGit(["ls-remote", ...(tagsOnly ? ["--tags"] : []), repo.url, ...patterns], { loopback: repo.loopback, timeoutMs: 60_000 });
      if (result.exit !== 0) throw gitFailure(`git ls-remote ${repo.canonical}`, result);
      const refs = new Map<string, string>();
      for (const line of result.stdout.split("\n")) {
        const pair = /^([0-9a-f]{40})\t(\S+)$/.exec(line);
        if (pair) refs.set(pair[2]!, pair[1]!);
      }
      return refs;
    };
    /**
     * True when the clone's head is an ancestor of `baseSha`, read from up to 50 commits of the base's history
     * (trees only). It runs in the walk repository, never in the shared clone, which stays one commit deep.
     */
    const reachableFrom = async (walkDir: string, baseSha: string): Promise<boolean> => {
      const inWalk = ["--git-dir", walkDir];
      const fetched = await watchedGit(repo, walkDir, [[...inWalk, "fetch", "--quiet", "--no-tags", "--filter=blob:none", "--depth=50", "origin", baseSha, sha]]);
      if (fetched.exit !== 0) return false;
      const ancestor = await runGit([...inWalk, "merge-base", "--is-ancestor", sha, baseSha], { loopback: repo.loopback, timeoutMs: 60_000 });
      return ancestor.exit === 0;
    };
    return {
      repo: repo.canonical,
      sha,
      gitDir,
      cached,
      async list() {
        const result = await runGit([...inRepo, "ls-tree", "-r", "-t", "-z", sha], { loopback: repo.loopback, timeoutMs: 60_000, outputCapBytes: 256 * MiB });
        if (result.outputCapped) throw new QuotaExceeded("files", budget.maxFiles, `the tree of ${repo.canonical} is too large to list`);
        if (result.exit !== 0) throw gitFailure(`git ls-tree in ${repo.canonical}`, result);
        const out: Array<{ path: string; type: "blob" | "tree" | "commit" }> = [];
        for (const record of result.stdout.split("\0")) {
          const match = /^\d+ (blob|tree|commit) [0-9a-f]+\t([\s\S]+)$/.exec(record);
          if (match) out.push({ path: match[2]!, type: match[1] as "blob" | "tree" | "commit" });
        }
        if (out.length > budget.maxFiles) throw new QuotaExceeded("files", budget.maxFiles, `${repo.canonical} has ${out.length} entries, over the ${budget.maxFiles} limit`);
        return out;
      },
      async read(path, maxBytes) {
        if (!path || path.startsWith("/") || path.includes("\0")) return undefined;
        const result = await runGit([...inRepo, "cat-file", "blob", `${sha}:${path}`], { loopback: repo.loopback, timeoutMs: budget.cloneTimeoutMs, outputCapBytes: maxBytes + 64 * 1024 });
        if (result.outputCapped || result.stdoutBytes.byteLength > maxBytes) throw new QuotaExceeded("download", maxBytes, `${path} in ${repo.canonical} is over the ${maxBytes} byte read cap`);
        if (result.exit !== 0) {
          if (/does not exist|not a valid object|exists on disk, but not in|bad file|is a tree|Not a valid object name/i.test(result.stderr)) return undefined;
          throw gitFailure(`git cat-file ${path} in ${repo.canonical}`, result);
        }
        used += result.stdoutBytes.byteLength;
        return result.stdoutBytes;
      },
      async tags() {
        const refs = await remoteRefs([], true);
        const out = new Map<string, string>();
        for (const [name, value] of refs) {
          const tag = name.replace(/^refs\/tags\//, "");
          if (tag.endsWith("^{}")) out.set(tag.slice(0, -3), value);
          else if (!out.has(tag)) out.set(tag, value);
        }
        return [...out].map(([name, value]) => ({ name, sha: value }));
      },
      async commitsSince(base, limit = 200) {
        refName(base);
        const refs = await remoteRefs([`refs/tags/${base}`, `refs/tags/${base}^{}`, `refs/heads/${base}`], false);
        const baseSha = refs.get(`refs/tags/${base}^{}`) ?? refs.get(`refs/tags/${base}`) ?? refs.get(`refs/heads/${base}`);
        if (!baseSha) return undefined;
        if (baseSha === sha) return [];
        // The walk runs in a throwaway clone, so the shared clone stays one commit deep. `--shallow-exclude` brings
        // the commits after the base with their trees, but it cuts both parents of a merge whose first parent is in
        // the base's history: a branch that started before the base and was merged after it lost commits, and its
        // oldest commit showed as a root that changed every file. `--unshallow --filter=tree:0` then brings the whole
        // commit graph (commits only, no trees), so the log below walks the real parents. A tree the first fetch did
        // not bring (where such a branch starts) is fetched when the log needs it.
        const walk = mkdtempSync(join(dirname(gitDir), ".since-"));
        try {
          const inWalk = ["--git-dir", walk];
          const cloned = await watchedGit(repo, walk, [["clone", "--bare", "--quiet", "--filter=blob:none", "--depth", "1", "--no-tags", "--single-branch", "--", repo.url, walk]]);
          if (cloned.exit !== 0) throw gitFailure(`git clone --filter=blob:none ${repo.canonical}`, cloned);
          rmSync(join(walk, "hooks"), { recursive: true, force: true });
          const fetched = await watchedGit(repo, walk, [[...inWalk, "fetch", "--quiet", "--no-tags", "--filter=blob:none", `--shallow-exclude=${base}`, "origin", sha]]);
          if (fetched.exit !== 0) {
            // The server cannot exclude every commit it was asked for: the head is reachable from the base (a tag
            // made after the default branch head). That is checked, not assumed, before it is answered as none.
            if (/error processing shallow info/i.test(fetched.stderr) && (await reachableFrom(walk, baseSha))) return [];
            throw gitFailure(`git fetch of ${repo.canonical} since ${base}`, fetched);
          }
          // When nothing of the head's history is reachable from the base, the first fetch brought all of it and the
          // clone is complete: --unshallow would refuse, and only the base's graph is still missing.
          const shallow = await runGit([...inWalk, "rev-parse", "--is-shallow-repository"], { loopback: repo.loopback, timeoutMs: 60_000 });
          const unshallow = shallow.exit === 0 && shallow.stdout.trim() === "false" ? [] : ["--unshallow"];
          const graph = await watchedGit(repo, walk, [[...inWalk, "fetch", "--quiet", "--no-tags", "--filter=tree:0", ...unshallow, "origin", sha, baseSha]]);
          if (graph.exit !== 0) throw gitFailure(`git fetch of the commit graph of ${repo.canonical}`, graph);
          const log = await runGit([...inWalk, "log", "-z", "--format=%x1e%H%x1f%cI%x1f", "--name-only", "--no-renames", "-n", String(limit), sha, "--not", baseSha], {
            loopback: repo.loopback,
            timeoutMs: budget.cloneTimeoutMs,
            outputCapBytes: 64 * MiB,
          });
          if (log.exit !== 0) throw gitFailure(`git log of ${repo.canonical}`, log);
          const commits: Array<{ sha: string; date: string; files: string[] }> = [];
          for (const record of log.stdout.split("\x1e")) {
            if (!record) continue;
            const [commit, date, rest = ""] = record.split("\x1f");
            if (!commit || !date) continue;
            const files = rest.replace(/^\0?\n?/, "").split("\0").filter(Boolean);
            commits.push({ sha: commit, date, files });
          }
          return commits;
        } finally {
          // A folder the removal cannot empty is left for the cache to hold; it never fails the read.
          try {
            rmSync(walk, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
          } catch {
            /* left in the cache folder */
          }
        }
      },
    };
  };

  const partialClone = async (repoUrl: string, ref?: string): Promise<PartialClone> => {
    const repo = repoAddress(repoUrl, deps.allowLoopbackRepos ?? false);
    if (ref !== undefined) refName(ref);
    const resolved = await resolveOrThrow(repo, repoUrl, ref);
    const home = join(root, "partial", repo.host, repo.owner, repo.name);
    const known = join(home, resolved.sha);
    if (completedMarker(known)) return openPartial(repo, resolved.sha, known, true);
    mkdirSync(home, { recursive: true });
    const tmp = mkdtempSync(join(home, ".tmp-"));
    try {
      const bySha = ref !== undefined && SHA.test(ref);
      const steps: Array<readonly string[]> = [["clone", "--bare", "--quiet", "--filter=blob:none", "--depth", "1", "--no-tags", "--single-branch", ...(ref !== undefined && !bySha ? ["--branch", ref] : []), "--", repo.url, tmp]];
      let result = await watchedGit(repo, tmp, steps);
      if (result.exit !== 0) throw gitFailure(`git clone --filter=blob:none ${repo.canonical}`, result);
      let sha = await headOf(repo, ["--git-dir", tmp]);
      if (bySha && sha !== resolved.sha) {
        result = await watchedGit(repo, tmp, [["--git-dir", tmp, "fetch", "--quiet", "--no-tags", "--filter=blob:none", "--depth", "1", "origin", resolved.sha]]);
        if (result.exit !== 0) throw gitFailure(`git fetch ${resolved.sha} from ${repo.canonical}`, result);
        sha = resolved.sha;
      }
      rmSync(join(tmp, "hooks"), { recursive: true, force: true });
      const bytes = treeBytes(tmp);
      const dir = join(home, sha);
      if (!settle(tmp, dir)) return openPartial(repo, sha, dir, true);
      writeMarker(dir, { bytes, files: 0 });
      used += bytes;
      return openPartial(repo, sha, dir, false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  };

  const fetchArchive = async (url: string, allowedHost: string): Promise<{ path: string; bytes: number; sha256: string }> => {
    const left = budget.quotaBytes - used;
    const cap = Math.min(budget.downloadCapBytes, left);
    const what: QuotaKind = left < budget.downloadCapBytes ? "quota" : "download";
    if (cap <= 0) throw new QuotaExceeded("quota", 0, `no quota is left for the download of ${url}`);
    let result;
    try {
      result = await deps.http(url, { policy: { allowHosts: [allowedHost], maxBodyBytes: cap, redirects: "same-origin" } });
    } catch (error) {
      if (error instanceof NetRefused && error.code === "too-large") throw new QuotaExceeded(what, cap, `the download of ${error.url} passed the ${cap} byte ${what === "quota" ? "quota left for this run" : "download cap"}`);
      throw error;
    }
    if (result.status < 200 || result.status > 299) throw new Error(`download of ${result.url} answered HTTP ${result.status}`);
    const sha256 = createHash("sha256").update(result.body).digest("hex");
    const archives = join(root, "archives");
    const path = join(archives, sha256);
    if (!existsSync(path)) {
      mkdirSync(archives, { recursive: true });
      const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
      writeFileSync(tmp, result.body);
      renameSync(tmp, path);
      used += result.body.byteLength;
    }
    return { path, bytes: result.body.byteLength, sha256 };
  };

  const unpackArchive = async (archivePath: string): Promise<{ dir: string; files: number; bytes: number }> => {
    const sha256 = await fileSha256(archivePath);
    const home = join(root, "unpacked");
    const dir = join(home, sha256);
    const cached = completedMarker(dir);
    if (cached) return { dir, files: cached.files, bytes: cached.bytes };
    const magic = leadingBytes(archivePath, 4);
    const kind = magic[0] === 0x1f && magic[1] === 0x8b ? "tgz" : magic[0] === 0x50 && magic[1] === 0x4b ? "zip" : undefined;
    if (!kind) throw new ArchiveRefused("format", `${archivePath} is neither a .tar.gz nor a zip`);
    const left = budget.quotaBytes - used;
    const cap = Math.min(budget.unpackCapBytes, left);
    const what: QuotaKind = left < budget.unpackCapBytes ? "quota" : "unpack";
    if (cap <= 0) throw new QuotaExceeded("quota", 0, `no quota is left to unpack ${archivePath}`);
    const limits: ArchiveLimits = { maxBytes: cap, maxFiles: budget.maxFiles, maxFileBytes: 100 * MiB, maxPathLength: 4096 };
    mkdirSync(home, { recursive: true });
    const tmp = mkdtempSync(join(home, ".tmp-"));
    try {
      let result;
      try {
        result = kind === "tgz" ? await untarGz(archivePath, tmp, limits) : await unzip(archivePath, tmp, limits);
      } catch (error) {
        if (error instanceof ArchiveRefused && error.code === "too-large") throw new QuotaExceeded(what, cap, `${error.message.replace(/^refused: /, "")} (unpack cap ${cap} bytes)`);
        if (error instanceof ArchiveRefused && error.code === "too-many") throw new QuotaExceeded("files", budget.maxFiles, error.message);
        throw error;
      }
      if (!settle(tmp, dir)) {
        const theirs = completedMarker(dir)!;
        return { dir, files: theirs.files, bytes: theirs.bytes };
      }
      writeMarker(dir, { bytes: result.bytes, files: result.files });
      used += result.bytes;
      return { dir, files: result.files, bytes: result.bytes };
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  };

  return {
    root,
    budget,
    usedBytes: () => used,
    clone,
    resolveRef: lsRemoteRef,
    partialClone,
    download: fetchArchive,
    unpack: unpackArchive,
    scratch,
    async dispose() {
      for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
      scratchDirs.clear();
      gitHome = undefined;
      const base = join(root, "scratch");
      if (existsSync(base) && !readdirSync(base).length) rmSync(base, { recursive: true, force: true });
    },
  };
}
