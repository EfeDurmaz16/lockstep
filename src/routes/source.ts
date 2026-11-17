// Turn a source argument into a folder on disk.
//
//   ./path/to/sdk          a folder or one file, read in place
//   npm:pkg[@version]      the published tarball from registry.npmjs.org
//   pypi:pkg[==version]    the sdist (or wheel) from files.pythonhosted.org
//   github:org/repo[#ref]  a shallow clone of a public repository
//
// Nothing fetched is installed, built or executed: no lifecycle scripts run,
// archives are unpacked with tar or unzip, and git clone runs with hooks off.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
  /** Remove fetched files. A no-op for local paths. */
  cleanup(): void;
}

export class SourceError extends Error {}

const NPM_NAME = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i;
const PYPI_NAME = /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+!-]*$/;
const GITHUB = /^([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9._-]+?)(?:#([A-Za-z0-9._/-]+))?$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Largest archive a source may download. An SDK package is a few MB; this only stops runaway input. */
export const MAX_ARCHIVE_BYTES = 200 * 1024 * 1024;

async function download(url: string, allowedHost: string, to: string, fetchImpl: FetchLike, maxBytes: number): Promise<void> {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || parsed.hostname !== allowedHost) throw new SourceError(`refusing to download from ${parsed.hostname}; expected ${allowedHost}`);
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new SourceError(`download failed: HTTP ${response.status} for ${url}`);
  const tooLarge = (): SourceError => new SourceError(`${url} is larger than ${Math.round(maxBytes / 1024 / 1024)} MB; refusing to read it`);
  const declared = Number(response.headers?.get("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge();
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
        throw tooLarge();
      }
      chunks.push(value);
    }
    writeFileSync(to, Buffer.concat(chunks));
    return;
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength > maxBytes) throw tooLarge();
  writeFileSync(to, buffer);
}

function soleChild(dir: string): string {
  const children = readdirSync(dir).filter((name) => !name.startsWith("."));
  return children.length === 1 && statSync(join(dir, children[0]!)).isDirectory() ? join(dir, children[0]!) : dir;
}

function unpack(archive: string, into: string): void {
  mkdirSync(into, { recursive: true });
  if (archive.endsWith(".whl") || archive.endsWith(".zip")) execFileSync("unzip", ["-q", "-o", archive, "-d", into], { stdio: "ignore" });
  else execFileSync("tar", ["-xzf", archive, "-C", into], { stdio: "ignore" });
}

export interface ResolveOptions {
  fetch?: FetchLike;
  /** Parent folder for fetched sources. Defaults to the system temp folder. */
  workDir?: string;
  /** Refuse archives larger than this many bytes. Defaults to MAX_ARCHIVE_BYTES. */
  maxBytes?: number;
}

export async function resolveSource(source: string, options: ResolveOptions = {}): Promise<ResolvedSource> {
  const fetchImpl = options.fetch ?? (fetch as unknown as FetchLike);
  const scheme = /^(npm|pypi|github):(.+)$/.exec(source);
  if (!scheme) {
    const root = resolve(source);
    if (!existsSync(root)) throw new SourceError(`${source}: no such file or folder. Remote sources are written npm:pkg, pypi:pkg or github:org/repo.`);
    return { source, kind: "path", root, cleanup: () => undefined };
  }
  const kind = scheme[1] as "npm" | "pypi" | "github";
  const rest = scheme[2]!;
  const work = mkdtempSync(join(options.workDir ?? tmpdir(), "lockstep-routes-"));
  const cleanup = (): void => rmSync(work, { recursive: true, force: true });
  try {
    if (kind === "npm") {
      const at = rest.lastIndexOf("@");
      const name = at > 0 ? rest.slice(0, at) : rest;
      const wanted = at > 0 ? rest.slice(at + 1) : undefined;
      if (!NPM_NAME.test(name) || (wanted !== undefined && !VERSION.test(wanted))) throw new SourceError(`${source}: not a valid npm package name`);
      const metaUrl = registryUrl({ registry: "npm", name });
      const meta = await fetchImpl(metaUrl, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
      if (!meta.ok) throw new SourceError(`${source}: registry.npmjs.org answered HTTP ${meta.status}`);
      const body = await meta.json();
      const tags = isRecord(body) && isRecord(body["dist-tags"]) ? body["dist-tags"] : {};
      const version = wanted ?? (typeof tags.latest === "string" ? tags.latest : undefined);
      const versions = isRecord(body) && isRecord(body.versions) ? body.versions : {};
      const entry = version ? versions[version] : undefined;
      const tarball = isRecord(entry) && isRecord(entry.dist) && typeof entry.dist.tarball === "string" ? entry.dist.tarball : undefined;
      if (!version || !tarball) throw new SourceError(`${source}: version ${wanted ?? "latest"} was not found on npm`);
      const archive = join(work, "package.tgz");
      await download(tarball, "registry.npmjs.org", archive, fetchImpl, options.maxBytes ?? MAX_ARCHIVE_BYTES);
      unpack(archive, join(work, "src"));
      return { source, kind, root: soleChild(join(work, "src")), package: { registry: "npm", name, declaredVersion: version, manifest: "package.json" }, link: `https://www.npmjs.com/package/${name}/v/${version}`, cleanup };
    }
    if (kind === "pypi") {
      const [name = "", wanted] = rest.split("==");
      if (!PYPI_NAME.test(name) || (wanted !== undefined && !VERSION.test(wanted))) throw new SourceError(`${source}: not a valid PyPI package name`);
      const metaUrl = wanted ? `https://pypi.org/pypi/${name}/${wanted}/json` : registryUrl({ registry: "pypi", name });
      const meta = await fetchImpl(metaUrl, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
      if (!meta.ok) throw new SourceError(`${source}: pypi.org answered HTTP ${meta.status}`);
      const body = await meta.json();
      const info = isRecord(body) && isRecord(body.info) ? body.info : {};
      const version = typeof info.version === "string" ? info.version : wanted;
      const urls = isRecord(body) && Array.isArray(body.urls) ? body.urls.filter(isRecord) : [];
      const pick = urls.find((entry) => entry.packagetype === "sdist" && typeof entry.url === "string" && /\.tar\.gz$/.test(entry.url)) ?? urls.find((entry) => entry.packagetype === "bdist_wheel" && typeof entry.url === "string");
      if (!pick || typeof pick.url !== "string") throw new SourceError(`${source}: PyPI lists no sdist or wheel to read`);
      const archive = join(work, pick.url.endsWith(".whl") ? "package.whl" : "package.tar.gz");
      await download(pick.url, "files.pythonhosted.org", archive, fetchImpl, options.maxBytes ?? MAX_ARCHIVE_BYTES);
      unpack(archive, join(work, "src"));
      return { source, kind, root: soleChild(join(work, "src")), package: { registry: "pypi", name, ...(version ? { declaredVersion: version } : {}), manifest: "PKG-INFO" }, link: `https://pypi.org/project/${name}/`, cleanup };
    }
    const match = GITHUB.exec(rest);
    if (!match) throw new SourceError(`${source}: write GitHub sources as github:org/repo or github:org/repo#branch`);
    const [, org, repo, ref] = match;
    const target = join(work, "src");
    try {
      execFileSync(
        "git",
        ["-c", "core.hooksPath=/dev/null", "-c", "advice.detachedHead=false", "clone", "--quiet", "--depth", "1", "--no-tags", ...(ref ? ["--branch", ref] : []), `https://github.com/${org}/${repo}.git`, target],
        { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, timeout: 180_000 },
      );
    } catch (error) {
      const detail = error instanceof Error && "stderr" in error ? String((error as { stderr: unknown }).stderr).trim().split("\n").pop() : String(error);
      throw new SourceError(`${source}: git clone failed (${detail}). Only public repositories can be read.`);
    }
    return { source, kind, root: target, link: `https://github.com/${org}/${repo}`, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}
