// Turn a source argument into a folder on disk.
//
//   ./path/to/sdk          a folder or one file, read in place
//   npm:pkg[@version]      the published tarball from registry.npmjs.org
//   pypi:pkg[==version]    the sdist (or wheel) from files.pythonhosted.org
//   github:org/repo[#ref]  a shallow clone of a public repository
//
// Nothing fetched is installed, built or executed: no lifecycle scripts run. With a runtime (the CLI
// always has one), downloads, unpacking and clones go through its workspace: one byte quota per run,
// a cap per download, unpack and clone, git with every ambient config off, and a cache that a second
// run reuses. A caller that injects its own fetch (tests of the fleet code) keeps the old download.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { untarGz, unzip } from "../runtime/archive.js";
import { DEFAULT_ENDPOINTS, type RuntimeContext } from "../runtime/context.js";
import { QuotaExceeded } from "../runtime/workspace.js";
import type { FetchLike } from "./registry.js";
import { registryUrl } from "./registry.js";
import type { PackageIdentity } from "./types.js";

export interface ResolvedSource {
  /** The source exactly as given. */
  source: string;
  kind: "path" | "npm" | "pypi" | "github";
  /** Folder (or file) to scan. */
  root: string;
  /** Known identity when the source itself names a package. */
  package?: PackageIdentity;
  /** Web link to the source, for reports. */
  link?: string;
  /** Remove fetched files. A no-op for local paths and for what the workspace caches. */
  cleanup(): void;
}

export class SourceError extends Error {}

const NPM_NAME = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i;
const PYPI_NAME = /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+!-]*$/;
const GITHUB = /^([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9._-]+?)(?:#([A-Za-z0-9._/-]+))?$/;
const MiB = 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Largest archive a source may download. An SDK package is a few MB; this only stops runaway input. */
export const MAX_ARCHIVE_BYTES = 200 * MiB;

function tooLargeError(url: string, maxBytes: number): SourceError {
  return new SourceError(`${url} is larger than ${Math.round(maxBytes / MiB)} MB; refusing to read it`);
}

/** The old download, kept for a caller that injects its own fetch. */
async function downloadInjected(url: string, allowedHost: string, to: string, fetchImpl: FetchLike, maxBytes: number): Promise<void> {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || parsed.hostname !== allowedHost) throw new SourceError(`refusing to download from ${parsed.hostname}; expected ${allowedHost}`);
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new SourceError(`download failed: HTTP ${response.status} for ${url}`);
  const declared = Number(response.headers?.get("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLargeError(url, maxBytes);
  if (response.body) {
    // Count while streaming: a missing or false content-length must not fill memory.
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw tooLargeError(url, maxBytes);
      }
      chunks.push(value);
    }
    writeFileSync(to, Buffer.concat(chunks));
    return;
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength > maxBytes) throw tooLargeError(url, maxBytes);
  writeFileSync(to, buffer);
}

function soleChild(dir: string): string {
  const children = readdirSync(dir).filter((name) => !name.startsWith("."));
  return children.length === 1 && statSync(join(dir, children[0]!)).isDirectory() ? join(dir, children[0]!) : dir;
}

export interface ResolveOptions {
  /** Injected in tests of the fleet code: metadata and the download go through it. */
  fetch?: FetchLike;
  /** Parent folder for fetched sources when a fetch is injected. Defaults to the system temp folder. */
  workDir?: string;
  /** Refuse archives larger than this many bytes when a fetch is injected. Defaults to MAX_ARCHIVE_BYTES. */
  maxBytes?: number;
  /** Downloads, unpacking and clones go through its workspace. Without one (and without a fetch), one is built from the process. */
  runtime?: RuntimeContext;
}

/** A JSON metadata document: through the injected fetch, else the runtime's PolicyFetch. */
async function registryDocument(source: string, url: string, host: string, fetchImpl: FetchLike | undefined, runtime: RuntimeContext | undefined): Promise<unknown> {
  if (fetchImpl) {
    const meta = await fetchImpl(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
    if (!meta.ok) throw new SourceError(`${source}: ${host} answered HTTP ${meta.status}`);
    return meta.json();
  }
  const answer = await runtime!.http(url, { headers: { accept: "application/json" } });
  if (answer.status < 200 || answer.status > 299) throw new SourceError(`${source}: ${host} answered HTTP ${answer.status}`);
  return answer.json();
}

/** An archive, unpacked: the workspace's cached copy with a runtime, else a fresh dir under `work`. */
async function unpackedArchive(url: string, allowedHost: string, work: string, options: { fetchImpl?: FetchLike; runtime?: RuntimeContext; maxBytes: number }): Promise<string> {
  if (options.fetchImpl) {
    const archive = join(work, url.endsWith(".whl") || url.endsWith(".zip") ? "package.zip" : "package.tgz");
    await downloadInjected(url, allowedHost, archive, options.fetchImpl, options.maxBytes);
    const into = join(work, "src");
    mkdirSync(into, { recursive: true });
    const limits = { maxBytes: 500 * MiB, maxFiles: 200_000, maxFileBytes: 100 * MiB, maxPathLength: 4096 };
    await (archive.endsWith(".zip") ? unzip(archive, into, limits) : untarGz(archive, into, limits));
    return into;
  }
  const workspace = options.runtime!.workspace;
  let downloaded;
  try {
    downloaded = await workspace.download(url, allowedHost);
  } catch (error) {
    if (error instanceof QuotaExceeded && error.what === "download") throw tooLargeError(url, error.limitBytes);
    throw error;
  }
  return (await workspace.unpack(downloaded.path)).dir;
}

/** The host a registry's archives come from: the fixed host in production, the registry's own host when a test points it at loopback. */
function archiveHost(runtime: RuntimeContext | undefined, registry: "npm" | "pypi"): string {
  const fixed = registry === "npm" ? "registry.npmjs.org" : "files.pythonhosted.org";
  if (!runtime || runtime.endpoints[registry] === DEFAULT_ENDPOINTS[registry]) return fixed;
  return new URL(runtime.endpoints[registry]).hostname;
}

export async function resolveSource(source: string, options: ResolveOptions = {}): Promise<ResolvedSource> {
  const scheme = /^(npm|pypi|github):(.+)$/.exec(source);
  if (!scheme) {
    const root = resolve(source);
    if (!existsSync(root)) throw new SourceError(`${source}: no such file or folder. Remote sources are written npm:pkg, pypi:pkg or github:org/repo.`);
    return { source, kind: "path", root, cleanup: () => undefined };
  }
  const kind = scheme[1] as "npm" | "pypi" | "github";
  const rest = scheme[2]!;
  const fetchImpl = options.fetch;
  const runtime = options.runtime ?? (fetchImpl && kind !== "github" ? undefined : (await import("../runtime/bootstrap.js")).defaultRuntime());
  const work = fetchImpl ? mkdtempSync(join(options.workDir ?? tmpdir(), "lockstep-routes-")) : "";
  const cleanup = (): void => {
    if (work) rmSync(work, { recursive: true, force: true });
  };
  const archiveOptions = { ...(fetchImpl ? { fetchImpl } : { runtime }), maxBytes: options.maxBytes ?? MAX_ARCHIVE_BYTES };
  const viaRuntime = !fetchImpl && runtime !== undefined;
  try {
    if (kind === "npm") {
      const at = rest.lastIndexOf("@");
      const name = at > 0 ? rest.slice(0, at) : rest;
      const wanted = at > 0 ? rest.slice(at + 1) : undefined;
      if (!NPM_NAME.test(name) || (wanted !== undefined && !VERSION.test(wanted))) throw new SourceError(`${source}: not a valid npm package name`);
      const metaUrl = registryUrl({ registry: "npm", name }, viaRuntime ? runtime!.endpoints : undefined);
      const body = await registryDocument(source, metaUrl, "registry.npmjs.org", fetchImpl, runtime);
      const tags = isRecord(body) && isRecord(body["dist-tags"]) ? body["dist-tags"] : {};
      const version = wanted ?? (typeof tags.latest === "string" ? tags.latest : undefined);
      const versions = isRecord(body) && isRecord(body.versions) ? body.versions : {};
      const entry = version ? versions[version] : undefined;
      const tarball = isRecord(entry) && isRecord(entry.dist) && typeof entry.dist.tarball === "string" ? entry.dist.tarball : undefined;
      if (!version || !tarball) throw new SourceError(`${source}: version ${wanted ?? "latest"} was not found on npm`);
      const dir = await unpackedArchive(tarball, archiveHost(viaRuntime ? runtime : undefined, "npm"), work, archiveOptions);
      return { source, kind, root: soleChild(dir), package: { registry: "npm", name, declaredVersion: version, manifest: "package.json" }, link: `https://www.npmjs.com/package/${name}/v/${version}`, cleanup };
    }
    if (kind === "pypi") {
      const [name = "", wanted] = rest.split("==");
      if (!PYPI_NAME.test(name) || (wanted !== undefined && !VERSION.test(wanted))) throw new SourceError(`${source}: not a valid PyPI package name`);
      const latestUrl = registryUrl({ registry: "pypi", name }, viaRuntime ? runtime!.endpoints : undefined);
      const metaUrl = wanted ? latestUrl.replace(/\/json$/, `/${wanted}/json`) : latestUrl;
      const body = await registryDocument(source, metaUrl, "pypi.org", fetchImpl, runtime);
      const info = isRecord(body) && isRecord(body.info) ? body.info : {};
      const version = typeof info.version === "string" ? info.version : wanted;
      const urls = isRecord(body) && Array.isArray(body.urls) ? body.urls.filter(isRecord) : [];
      const pick = urls.find((item) => item.packagetype === "sdist" && typeof item.url === "string" && /\.tar\.gz$/.test(item.url)) ?? urls.find((item) => item.packagetype === "bdist_wheel" && typeof item.url === "string");
      if (!pick || typeof pick.url !== "string") throw new SourceError(`${source}: PyPI lists no sdist or wheel to read`);
      const dir = await unpackedArchive(pick.url, archiveHost(viaRuntime ? runtime : undefined, "pypi"), work, archiveOptions);
      return { source, kind, root: soleChild(dir), package: { registry: "pypi", name, ...(version ? { declaredVersion: version } : {}), manifest: "PKG-INFO" }, link: `https://pypi.org/project/${name}/`, cleanup };
    }
    const match = GITHUB.exec(rest);
    if (!match) throw new SourceError(`${source}: write GitHub sources as github:org/repo or github:org/repo#branch`);
    const [, org, repo, ref] = match;
    const web = runtime!.endpoints.githubWeb.replace(/\/$/, "");
    let checkout;
    try {
      checkout = await runtime!.workspace.clone(`${web}/${org}/${repo}`, ref);
    } catch (error) {
      if (error instanceof QuotaExceeded) throw error;
      throw new SourceError(`${source}: git clone failed (${error instanceof Error ? error.message.replace(/^refused: /, "") : String(error)}). Only public repositories can be read.`);
    }
    return { source, kind, root: checkout.dir, link: `https://github.com/${org}/${repo}`, cleanup };
  } catch (error) {
    cleanup();
    if (error instanceof SourceError) throw error;
    // Quota, cap and network refusals from the runtime: a source that cannot be read is exit 2, with the reason.
    if (error instanceof Error && error.message.startsWith("refused:")) throw new SourceError(`${source}: ${error.message}`);
    throw error;
  }
}
