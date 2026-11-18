// Exemplars: pinned published SDKs the same criteria must give an A (the gold control). The lock
// (bench/data/exemplars/exemplars.lock.json) pins each by registry version and integrity; bindings
// and roles for it live in bench/data/exemplars/<id>/. Loading fetches the pinned artifact into the
// bench cache, checks its integrity, unpacks it without running any install script, and returns a
// subject whose manifest comes from <id>/bindings.json.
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
  if (!existsSync(done)) {
    const url = downloadUrl(entry);
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new ExemplarUnavailable(`exemplar ${id}: ${url} answered ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!integrityMatches(bytes, entry.source.integrity)) throw new ExemplarUnavailable(`exemplar ${id}: the download does not match the pinned integrity`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const archive = join(dir, url.endsWith(".whl") || url.endsWith(".zip") ? "artifact.zip" : "artifact.tgz");
    writeFileSync(archive, bytes);
    const unpack = archive.endsWith(".zip")
      ? await runProcess("unzip", ["-q", archive, "-d", dir], { timeoutMs: 120_000 })
      : await runProcess("tar", ["-xzf", archive, "-C", dir], { timeoutMs: 120_000 });
    if (unpack.exit !== 0) throw new ExemplarUnavailable(`exemplar ${id}: unpack failed: ${unpack.stderr.trim()}`);
    rmSync(archive, { force: true });
    writeFileSync(done, `${JSON.stringify({ id, version: entry.source.version, url }, null, 2)}\n`);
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
