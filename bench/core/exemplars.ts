// Exemplars: pinned published SDKs the same criteria are run on (the gold control: every row an
// exemplar does not pass is ruled in writing; its score is the area's reference line). The lock
// (bench/data/exemplars/exemplars.lock.json) pins each by registry version and integrity; bindings
// and roles for it live in bench/data/exemplars/<id>/. Loading fetches the pinned artifact into the
// bench cache, checks its integrity, unpacks it without running any install script, and returns a
// subject whose manifest comes from <id>/bindings.json. A composite exemplar also carries its source
// repository at the pinned commit (source.sha) at the subject root, with the artifact unpacked next
// to it (npm: package/), so rows about the repo (CI, tests, agent files, changelog) read the real
// repo. An exemplar may name the corpus spec of its API (spec), which ctx.spec() and roles then read.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseSurfaceManifest, type SurfaceManifestV2 } from "../../src/surface/manifest.js";
import type { WorkerTarget } from "../../src/wirekit/index.js";
import { dataPath, repoRoot } from "./paths.js";
import { runProcess } from "./proc.js";
import type { HostHints, SurfaceArea } from "./types.js";

export interface ExemplarEntry {
  /** "openai-node" */
  id: string;
  area: SurfaceArea;
  target: WorkerTarget;
  source: {
    registry: "npm" | "pypi" | "go" | "github-release" | "git";
    name: string;
    version: string;
    /** SRI ("sha512-<base64>", "sha256-<base64>") or a bare sha256 hex of the downloaded file. */
    integrity: string;
    repo: string;
    sha: string;
    /** Direct download URL; required for every registry but npm (where it is derived). */
    url?: string;
  };
  /** Inside the unpacked package, for example "package/index.mjs". */
  entry: string;
  adapter?: string;
  hostCommand?: { command: string; args: string[] };
  /** Credential option names for the host, e.g. { "apiKey": "canary" } for openai-node. */
  credentials?: Record<string, string>;
  /** Fetch source.repo at source.sha into the subject root next to the unpacked artifact. */
  composite?: boolean;
  /** More surface areas the same subject is a gold exemplar for (openai-node: docs). */
  alsoAreas?: SurfaceArea[];
  /** The pinned spec id of the API the SDK calls (a corpus gate id such as "openai"): ctx.spec() and the roles' spec. */
  spec?: string;
}
export interface ExemplarLock {
  schema: "bench.exemplars/v1";
  exemplars: ExemplarEntry[];
}

export class ExemplarUnavailable extends Error {}

export function exemplarLock(root = repoRoot()): ExemplarLock {
  const path = dataPath("exemplars/exemplars.lock.json", root);
  if (!existsSync(path)) return { schema: "bench.exemplars/v1", exemplars: [] };
  const lock = JSON.parse(readFileSync(path, "utf8")) as ExemplarLock;
  if (lock.schema !== "bench.exemplars/v1") throw new Error(`${path}: schema is not bench.exemplars/v1`);
  return lock;
}

export function exemplarEntry(id: string, root = repoRoot()): ExemplarEntry {
  const entry = exemplarLock(root).exemplars.find((candidate) => candidate.id === id);
  if (!entry) throw new ExemplarUnavailable(`exemplar ${id} is not in exemplars.lock.json`);
  return entry;
}

function downloadUrl(entry: ExemplarEntry): string {
  if (entry.source.url) return entry.source.url;
  if (entry.source.registry === "npm") {
    const base = entry.source.name.split("/").pop()!;
    return `https://registry.npmjs.org/${entry.source.name}/-/${base}-${entry.source.version}.tgz`;
  }
  throw new ExemplarUnavailable(`exemplar ${entry.id}: registry ${entry.source.registry} needs source.url`);
}

/** True when bytes match the pinned integrity. */
export function integrityMatches(bytes: Uint8Array, integrity: string): boolean {
  const sri = /^(sha256|sha384|sha512)-(.+)$/.exec(integrity);
  if (sri) return createHash(sri[1]!).update(bytes).digest("base64") === sri[2];
  if (/^[0-9a-f]{64}$/i.test(integrity)) return createHash("sha256").update(bytes).digest("hex") === integrity.toLowerCase();
  return false;
}

/**
 * The public repo at one commit into an empty dir (git init, a depth-1 fetch of the sha, checkout),
 * without running anything it holds. GitHub serves a commit by sha to a fetch that names it.
 */
export async function fetchCommit(repo: string, sha: string, dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const git = (args: string[], timeoutMs = 120_000) => runProcess("git", ["-C", dir, "-c", "advice.detachedHead=false", ...args], { timeoutMs, env: { GIT_TERMINAL_PROMPT: "0" } });
  for (const [args, timeoutMs] of [[["init", "-q"], 30_000], [["fetch", "-q", "--depth", "1", `https://github.com/${repo}.git`, sha], 600_000], [["checkout", "-q", "FETCH_HEAD"], 120_000]] as const) {
    const run = await git([...args], timeoutMs);
    if (run.exit !== 0) throw new ExemplarUnavailable(`${repo}@${sha.slice(0, 12)}: git ${args[0]} failed: ${run.stderr.trim().split("\n").slice(-1)[0] ?? ""}`);
  }
}

export interface LoadedExemplar {
  entry: ExemplarEntry;
  dir: string;
  manifest?: SurfaceManifestV2;
  hosts: Partial<Record<WorkerTarget, HostHints>>;
}

/** Fetch (once, by pinned version), verify integrity and unpack an exemplar into <cache>/exemplars/<id>@<version>. */
export async function loadExemplarFiles(id: string, cacheDir: string, root = repoRoot()): Promise<LoadedExemplar> {
  const entry = exemplarEntry(id, root);
  const dir = join(cacheDir, "exemplars", `${entry.id}@${entry.source.version}`);
  const done = join(dir, ".bench-exemplar.json");
  const wantRepo = entry.composite ? entry.source.sha : undefined;
  if (entry.composite && !/^[0-9a-f]{40}$/.test(entry.source.sha)) throw new ExemplarUnavailable(`exemplar ${id}: composite needs source.sha, a full commit sha`);
  const haveRepo = existsSync(done) ? (JSON.parse(readFileSync(done, "utf8")) as { repo?: string }).repo : undefined;
  if (!existsSync(done) || haveRepo !== wantRepo) {
    const url = downloadUrl(entry);
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new ExemplarUnavailable(`exemplar ${id}: ${url} answered ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!integrityMatches(bytes, entry.source.integrity)) throw new ExemplarUnavailable(`exemplar ${id}: the download does not match the pinned integrity`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    if (wantRepo) await fetchCommit(entry.source.repo, wantRepo, dir);
    const archive = join(dir, url.endsWith(".whl") || url.endsWith(".zip") ? "artifact.zip" : "artifact.tgz");
    writeFileSync(archive, bytes);
    const unpack = archive.endsWith(".zip")
      ? await runProcess("unzip", ["-q", archive, "-d", dir], { timeoutMs: 120_000 })
      : await runProcess("tar", ["-xzf", archive, "-C", dir], { timeoutMs: 120_000 });
    if (unpack.exit !== 0) throw new ExemplarUnavailable(`exemplar ${id}: unpack failed: ${unpack.stderr.trim()}`);
    rmSync(archive, { force: true });
    writeFileSync(done, `${JSON.stringify({ id, version: entry.source.version, url, ...(wantRepo ? { repo: wantRepo } : {}) }, null, 2)}\n`);
  }
  const bindingsPath = dataPath(`exemplars/${id}/bindings.json`, root);
  const manifest = existsSync(bindingsPath) ? parseSurfaceManifest(readFileSync(bindingsPath, "utf8")) : undefined;
  const adapterPath = entry.adapter ? dataPath(`exemplars/${id}/${entry.adapter}`, root) : undefined;
  const hosts: Partial<Record<WorkerTarget, HostHints>> = {
    [entry.target]: {
      entry: join(dir, entry.entry),
      ...(entry.credentials ? { credentials: entry.credentials } : {}),
      ...(adapterPath ? { adapter: adapterPath } : {}),
      ...(entry.hostCommand ? { hostCommand: entry.hostCommand } : {}),
    },
  };
  return { entry, dir, manifest, hosts };
}
