/**
 * Which wire engine runs (design-pr8 3.2, cut X7). Order: the LOCKSTEP_OASDIFF override (it must
 * report the pinned version), the cached binary (its sha256 checked against the pin, and rehashed
 * whenever the file's stat moved since the last check), a pinned download (archive sha256 checked against the pin,
 * unpacked by the runtime's tar reader), else the native graph differ with a reason the renderers
 * turn into the reduced-coverage banner. There is no lookup on PATH: a binary of unknown version
 * breaks the argument parse.
 */
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, type BigIntStats } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import type { RuntimeContext } from "../../runtime/context.js";
import { ArchiveRefused, untarGz } from "../../runtime/archive.js";
import type { Dialect } from "../../source/document.js";
import { sha256Hex } from "../../kit/manifest.js";
import type { EngineInfo } from "../model.js";
import { MODEL_VERSION } from "./model-table.js";
import { OASDIFF_PIN, type OasdiffPin, type Platform } from "./pin.js";

export interface EngineOptions {
  /** "auto" (default): oasdiff when it can be had, else native with the banner. */
  engine?: "auto" | "oasdiff" | "native";
  /** Never download. */
  offline?: boolean;
  /** The dialect of the two documents. Anything but OpenAPI 3.x runs native, with reduced coverage. */
  dialect?: Dialect;
  /** Test seam: the platform to resolve for. Default: this process. */
  platform?: Platform | "unsupported";
}

export type ResolvedEngine =
  | { kind: "oasdiff"; path: string; info: Extract<EngineInfo, { name: "oasdiff" }> }
  | { kind: "native"; info: Extract<EngineInfo, { name: "native" }> };

export type EngineRefusedCode = "version" | "checksum" | "platform" | "download" | "unpack" | "refs";

export class EngineRefused extends Error {
  readonly code: EngineRefusedCode;
  constructor(code: EngineRefusedCode, message: string) {
    super(message);
    this.name = "EngineRefused";
    this.code = code;
  }
}

/** The env name that points at an oasdiff binary. Read through runtime.env, never process.env. */
export const OASDIFF_ENV = "LOCKSTEP_OASDIFF";
/** Hosts a release asset download may reach: the GitHub web root (from runtime.endpoints) plus these. */
export const ASSET_HOSTS: readonly string[] = ["objects.githubusercontent.com", "release-assets.githubusercontent.com"];
export const DOWNLOAD_CAP_BYTES = 64 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const VERSION_TIMEOUT_MS = 15_000;

export function currentPlatform(): Platform | "unsupported" {
  const key = `${process.platform}-${process.arch}`;
  return key === "darwin-arm64" || key === "darwin-x64" || key === "linux-x64" || key === "linux-arm64" ? key : "unsupported";
}

/** <cache>/tools/oasdiff/<version>/<platform>/oasdiff, and the sha256 record beside it. */
export function cachedBinaryPath(runtime: RuntimeContext, platform: Platform, pin: OasdiffPin = OASDIFF_PIN): string {
  return join(runtime.workspace.root, "tools", "oasdiff", pin.version, platform, "oasdiff");
}

/** The release asset URL under the GitHub web root the runtime names (a test passes a loopback root). */
export function assetUrl(runtime: RuntimeContext, platform: Platform, pin: OasdiffPin = OASDIFF_PIN): string {
  const path = pin.urlTemplate.replaceAll("{version}", pin.version).replaceAll("{asset}", pin.assets[platform]);
  return `${runtime.endpoints.githubWeb.replace(/\/+$/, "")}${path}`;
}

function fileSha256(path: string): string {
  return sha256Hex(readFileSync(path));
}

export function native(why: "no-binary" | "dialect" | "external-refs" | "requested", detail: string): ResolvedEngine {
  // The native differ models a fraction of oasdiff's rules whatever the dialect, so it is never full coverage:
  // a Swagger 2.0 or GraphQL pair is reduced too, and only --engine native accepts that without exit 3.
  return { kind: "native", info: { name: "native", why, coverage: "reduced", detail } };
}

function oasdiff(path: string, sha256: string, from: "cache" | "download" | "env", pin: OasdiffPin): ResolvedEngine {
  return { kind: "oasdiff", path, info: { name: "oasdiff", version: pin.version, sha256, from, table: MODEL_VERSION } };
}

async function fromEnv(runtime: RuntimeContext, path: string, pin: OasdiffPin): Promise<ResolvedEngine> {
  if (!isAbsolute(path)) throw new EngineRefused("version", `${OASDIFF_ENV} must be an absolute path to an oasdiff binary, got ${JSON.stringify(path)}`);
  let result;
  try {
    result = await runtime.spawn.run(path, ["--version"], { cwd: runtime.cwd, timeoutMs: VERSION_TIMEOUT_MS, outputCapBytes: 64 * 1024 });
  } catch (error) {
    throw new EngineRefused("version", `${OASDIFF_ENV}=${path} could not be run: ${error instanceof Error ? error.message : String(error)}`);
  }
  const said = `${result.stdout}${result.stderr}`.trim();
  const version = /version\s+v?(\d+\.\d+\.\d+\S*)/.exec(said)?.[1];
  if (result.exit !== 0 || version !== pin.version) {
    throw new EngineRefused(
      "version",
      `${OASDIFF_ENV}=${path} reports ${version ? `oasdiff ${version}` : JSON.stringify(said.slice(0, 120) || `exit ${String(result.exit)}`)}; Lockstep reads oasdiff ${pin.version} only (its argument table is generated from that version)`,
    );
  }
  return oasdiff(path, fileSha256(path), "env", pin);
}

/** The stamp beside a cached binary: the stat it had when its sha256 last matched the pin. */
export function verifiedStampPath(bin: string): string {
  return `${bin}.verified`;
}

/**
 * What a rewrite of the file moves: device, inode, size, and mtime and ctime in nanoseconds. utimes can put mtime
 * back, but every write and every utimes call sets ctime to the current time, and a process cannot set ctime.
 */
function statKey(bin: string, stat: BigIntStats): string {
  return JSON.stringify([bin, String(stat.dev), String(stat.ino), String(stat.size), String(stat.mtimeNs), String(stat.ctimeNs)]);
}

function stampMatches(bin: string, key: string, sha256: string): boolean {
  try {
    const stamp = JSON.parse(readFileSync(verifiedStampPath(bin), "utf8")) as { key?: unknown; sha256?: unknown };
    return stamp.key === key && stamp.sha256 === sha256;
  } catch {
    return false;
  }
}

function writeStamp(bin: string, key: string, sha256: string): void {
  // Best effort: a cache that cannot be written only means the next start hashes again.
  const tmp = `${verifiedStampPath(bin)}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify({ key, sha256 })}\n`);
    renameSync(tmp, verifiedStampPath(bin));
  } catch {
    rmSync(tmp, { force: true });
  }
}

/**
 * The cached binary when it is there and its sha256 equals the pinned binary sha256 (pin.ts, generated from the
 * release archives). The pin, not the `.sha256` record beside the binary, is the trust root: whoever can replace
 * the binary in the cache can rewrite the record too. A mismatch removes both (a later step downloads again).
 *
 * Hashing the 38 MB binary costs about 16 ms a start, so a match is stamped with the file's stat (statKey) and a
 * later start whose stat is the same skips the hash. Any write to the file moves its ctime, so a rewritten binary
 * is hashed again and refused, even one that keeps its size and has its mtime put back. What the stamp does not
 * cover is someone who can write the cache folder writing a stamp for their own binary; that person can already
 * write the `.sha256` record and anything else in the cache, and the stamp names the pinned sha256 only.
 */
function fromCache(bin: string, pin: OasdiffPin, platform: Platform): ResolvedEngine | undefined {
  if (!existsSync(bin)) return undefined;
  const stat = lstatSync(bin, { bigint: true });
  if (!stat.isFile()) return undefined;
  const want = pin.binarySha256[platform];
  const key = statKey(bin, stat);
  if (stampMatches(bin, key, want)) return oasdiff(bin, want, "cache", pin);
  const got = fileSha256(bin);
  if (got === want) {
    // The key is the stat taken before the read: a file swapped after the good bytes were read has another ctime, so
    // the stamp never vouches for bytes that were not hashed.
    writeStamp(bin, key, got);
    return oasdiff(bin, got, "cache", pin);
  }
  rmSync(bin, { force: true });
  rmSync(`${bin}.sha256`, { force: true });
  rmSync(verifiedStampPath(bin), { force: true });
  return undefined;
}

async function download(runtime: RuntimeContext, platform: Platform, bin: string, pin: OasdiffPin): Promise<ResolvedEngine> {
  const url = assetUrl(runtime, platform, pin);
  const allowHosts = [new URL(runtime.endpoints.githubWeb).hostname, ...ASSET_HOSTS];
  let response;
  try {
    response = await runtime.http(url, { policy: { allowHosts, redirects: "public", maxBodyBytes: DOWNLOAD_CAP_BYTES, timeoutMs: DOWNLOAD_TIMEOUT_MS } });
  } catch (error) {
    throw new EngineRefused("download", `download of ${url} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (response.status < 200 || response.status > 299) throw new EngineRefused("download", `download of ${url} answered HTTP ${response.status}`);
  const got = sha256Hex(response.body);
  const want = pin.archiveSha256[platform];
  if (got !== want) throw new EngineRefused("checksum", `the oasdiff ${pin.version} archive for ${platform} has sha256 ${got}, not the pinned ${want}; nothing was unpacked`);

  const home = dirname(bin);
  mkdirSync(home, { recursive: true });
  const tmp = mkdtempSync(join(home, ".tmp-"));
  try {
    const archive = join(tmp, "archive.tar.gz");
    writeFileSync(archive, response.body);
    const into = join(tmp, "unpacked");
    mkdirSync(into);
    try {
      await untarGz(archive, into, { maxBytes: 256 * 1024 * 1024, maxFiles: 64, maxFileBytes: 200 * 1024 * 1024, maxPathLength: 1024 });
    } catch (error) {
      if (error instanceof ArchiveRefused) throw new EngineRefused("unpack", `the oasdiff archive could not be unpacked: ${error.message}`);
      throw error;
    }
    const found = join(into, "oasdiff");
    if (!existsSync(found) || !statSync(found).isFile()) throw new EngineRefused("unpack", `the oasdiff ${pin.version} archive holds no file named oasdiff at its root`);
    chmodSync(found, 0o755);
    const sha = fileSha256(found);
    if (sha !== pin.binarySha256[platform]) throw new EngineRefused("checksum", `the oasdiff ${pin.version} binary for ${platform} has sha256 ${sha}, not the pinned ${pin.binarySha256[platform]}; it was not installed`);
    renameSync(found, bin);
    writeFileSync(`${bin}.sha256`, `${sha}\n`);
    return oasdiff(bin, sha, "download", pin);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * engine "oasdiff" turns a miss into a thrown EngineRefused (exit 2). engine "native" skips the search.
 * A wrong checksum or a wrong override version always throws: those are not misses.
 */
export async function resolveEngine(runtime: RuntimeContext, options: EngineOptions = {}, pin: OasdiffPin = OASDIFF_PIN): Promise<ResolvedEngine> {
  const want = options.engine ?? "auto";
  if (want === "native") return native("requested", "--engine native");
  const dialect = options.dialect;
  if (dialect && dialect !== "openapi3.0" && dialect !== "openapi3.1" && dialect !== "openapi3.2") {
    if (want === "oasdiff") throw new EngineRefused("platform", `oasdiff ${pin.version} reads OpenAPI 3 only; this document is ${dialect}`);
    return native("dialect", `oasdiff ${pin.version} reads OpenAPI 3 only; ${dialect} runs on the native differ`);
  }
  const override = runtime.env.get(OASDIFF_ENV);
  if (override) return fromEnv(runtime, override, pin);

  const platform = options.platform ?? currentPlatform();
  if (platform === "unsupported") {
    const detail = `no oasdiff ${pin.version} release for ${process.platform}-${process.arch}`;
    if (want === "oasdiff") throw new EngineRefused("platform", detail);
    return native("no-binary", detail);
  }
  const bin = cachedBinaryPath(runtime, platform, pin);
  const cached = fromCache(bin, pin, platform);
  if (cached) return cached;
  if (options.offline) {
    const detail = `offline and oasdiff ${pin.version} is not in ${dirname(bin)}`;
    if (want === "oasdiff") throw new EngineRefused("download", detail);
    return native("no-binary", detail);
  }
  try {
    return await download(runtime, platform, bin, pin);
  } catch (error) {
    if (error instanceof EngineRefused && error.code === "download" && want === "auto") return native("no-binary", error.message);
    throw error;
  }
}

/** The banner's first line when the engine is native with reduced coverage (design-pr8 3.2). */
export function reducedCoverageBanner(info: Extract<EngineInfo, { name: "native" }>, families: number, pin: OasdiffPin = OASDIFF_PIN): string | undefined {
  if (info.why === "requested") return undefined;
  if (info.why === "no-binary") return `REDUCED WIRE COVERAGE: oasdiff ${pin.version} was not available (${info.detail}); ${families} rule families were not checked`;
  return `REDUCED WIRE COVERAGE: ${info.detail}; ${families} rule families were not checked`;
}
