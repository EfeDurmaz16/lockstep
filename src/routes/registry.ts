// Read-only lookups of the latest published version and its release date.
// Every call is one unauthenticated GET to a public registry.
import type { PackageIdentity } from "./types.js";

export type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
  /** Present on a real fetch Response; used to refuse an oversized archive before reading it. */
  headers?: { get(name: string): string | null };
  body?: ReadableStream<Uint8Array> | null;
}>;

export interface ReleaseInfo {
  registry: PackageIdentity["registry"];
  name: string;
  status: "ok" | "not-found" | "error";
  latestVersion?: string;
  /** ISO timestamp of the latest release. */
  releasedAt?: string;
  /** The URL that was read. */
  url: string;
  detail?: string;
}

const HEADERS = { accept: "application/json", "user-agent": "lockstep-fleet (read-only registry lookup)" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Go module paths escape capitals as "!" plus the lowercase letter. */
export function escapeGoModule(module: string): string {
  return module.replace(/[A-Z]/g, (letter) => `!${letter.toLowerCase()}`);
}

export function registryUrl(pkg: Pick<PackageIdentity, "registry" | "name">): string {
  switch (pkg.registry) {
    case "npm":
      return `https://registry.npmjs.org/${pkg.name.replace("/", "%2f")}`;
    case "pypi":
      return `https://pypi.org/pypi/${encodeURIComponent(pkg.name)}/json`;
    case "packagist":
      return `https://repo.packagist.org/p2/${pkg.name.toLowerCase()}.json`;
    case "rubygems":
      return `https://rubygems.org/api/v1/gems/${encodeURIComponent(pkg.name)}.json`;
    case "maven": {
      const [group = "", artifact = ""] = pkg.name.split(":");
      return `https://search.maven.org/solrsearch/select?q=g:${encodeURIComponent(group)}+AND+a:${encodeURIComponent(artifact)}&rows=1&wt=json`;
    }
    case "go":
      return `https://proxy.golang.org/${escapeGoModule(pkg.name)}/@latest`;
  }
}

async function getJson(url: string, fetchImpl: FetchLike): Promise<{ status: number; body?: unknown }> {
  const response = await fetchImpl(url, { headers: HEADERS, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) return { status: response.status };
  return { status: response.status, body: await response.json() };
}

function parse(pkg: Pick<PackageIdentity, "registry" | "name">, body: unknown): { version?: string; releasedAt?: string } {
  if (!isRecord(body)) return {};
  switch (pkg.registry) {
    case "npm": {
      const tags = isRecord(body["dist-tags"]) ? body["dist-tags"] : {};
      const version = str(tags.latest);
      const time = isRecord(body.time) ? body.time : {};
      return { ...(version ? { version } : {}), ...(version && str(time[version]) ? { releasedAt: str(time[version]) } : {}) };
    }
    case "pypi": {
      const info = isRecord(body.info) ? body.info : {};
      const version = str(info.version);
      const urls = Array.isArray(body.urls) ? body.urls.filter(isRecord) : [];
      const times = urls.map((entry) => str(entry.upload_time_iso_8601)).filter((time): time is string => time !== undefined).sort();
      return { ...(version ? { version } : {}), ...(times[0] ? { releasedAt: times[0] } : {}) };
    }
    case "packagist": {
      const packages = isRecord(body.packages) ? body.packages : {};
      const list = Object.values(packages).find(Array.isArray) as unknown[] | undefined;
      const first = list?.find(isRecord);
      return first ? { ...(str(first.version) ? { version: str(first.version) } : {}), ...(str(first.time) ? { releasedAt: str(first.time) } : {}) } : {};
    }
    case "rubygems":
      return { ...(str(body.version) ? { version: str(body.version) } : {}), ...(str(body.version_created_at) ? { releasedAt: str(body.version_created_at) } : {}) };
    case "maven": {
      const response = isRecord(body.response) ? body.response : {};
      const doc = Array.isArray(response.docs) ? response.docs.find(isRecord) : undefined;
      if (!doc) return {};
      const stamp = typeof doc.timestamp === "number" ? new Date(doc.timestamp).toISOString() : undefined;
      return { ...(str(doc.latestVersion) ? { version: str(doc.latestVersion) } : {}), ...(stamp ? { releasedAt: stamp } : {}) };
    }
    case "go":
      return { ...(str(body.Version) ? { version: str(body.Version) } : {}), ...(str(body.Time) ? { releasedAt: str(body.Time) } : {}) };
  }
}

/** Look up the latest release. Never throws: a failure is a status the report can show. */
export async function fetchRelease(pkg: Pick<PackageIdentity, "registry" | "name">, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<ReleaseInfo> {
  const url = registryUrl(pkg);
  const base = { registry: pkg.registry, name: pkg.name, url };
  try {
    let result = await getJson(url, fetchImpl);
    let parsed = result.body !== undefined ? parse(pkg, result.body) : {};
    // Packagist lists packages that only have branch versions (dev-master) in a second file.
    if (pkg.registry === "packagist" && result.status === 200 && !parsed.version) {
      const devUrl = url.replace(/\.json$/, "~dev.json");
      result = await getJson(devUrl, fetchImpl);
      parsed = result.body !== undefined ? parse(pkg, result.body) : {};
      if (parsed.version) return { ...base, url: devUrl, status: "ok", latestVersion: parsed.version, ...(parsed.releasedAt ? { releasedAt: parsed.releasedAt } : {}), detail: "only branch versions are published; no tagged release" };
    }
    if (result.status === 404 || result.status === 410) return { ...base, status: "not-found", detail: `HTTP ${result.status}` };
    if (result.body === undefined) return { ...base, status: "error", detail: `HTTP ${result.status}` };
    if (!parsed.version) return { ...base, status: "not-found", detail: "the registry answered but lists no version" };
    return { ...base, status: "ok", latestVersion: parsed.version, ...(parsed.releasedAt ? { releasedAt: new Date(parsed.releasedAt).toISOString() } : {}) };
  } catch (error) {
    return { ...base, status: "error", detail: error instanceof Error ? error.message : String(error) };
  }
}
