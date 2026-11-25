/**
 * Registry facts: is a package published, which version is the default, when was it published, and which
 * repository does it point at. deps.dev v3 is asked first (npm, PyPI, Go, Maven, RubyGems, NuGet); the
 * native registry is the fallback (and the only source for Packagist).
 *
 * "not-found" is said only when two sources agree: deps.dev answered 404 (or does not cover the system)
 * AND the native registry answered 404 or 410. For Packagist, the second source is the package's own page
 * on packagist.org. Anything else that fails is "unknown", never "not-found" (regrade/fleet-report.md:
 * Brevo's Maven package was reported missing because one search service answered 0 results).
 *
 * Every answer goes into the fact store: package answers for 6 hours, a version's facts for good.
 * Network only through the transport, which is ctx.http in production (routes/registry.ts adapts a
 * FetchLike for the legacy fleet tests).
 */
import { DEFAULT_ENDPOINTS, type Endpoints, type PolicyFetch, type RuntimeContext } from "../runtime/index.js";
import type { FactStore, StoreKey } from "./store.js";
import { recordOf, stringOf, type PackageRef, type PackageSystem, type RepoRef, type RunMeter } from "./types.js";
import { isPrereleaseVersion } from "./versions.js";

export { isPrereleaseVersion } from "./versions.js";

export interface RegistryVersion {
  version: string;
  publishedAt?: string;
  isDefault: boolean;
  deprecated: boolean;
  deprecatedReason?: string;
}

export type RegistrySourceName = "deps.dev" | "npm" | "pypi" | "go-proxy" | "maven-repo1" | "rubygems" | "nuget" | "packagist";

export interface RegistryFact {
  ref: PackageRef;
  status: "published" | "not-found" | "unknown";
  /** Which service answered. "not-found" needs two different sources. Status 0: no answer (network). */
  sources: Array<{ name: RegistrySourceName; url: string; status: number }>;
  defaultVersion?: string;
  defaultPublishedAt?: string;
  /** Newest by date, prereleases included. */
  latestAny?: { version: string; publishedAt?: string };
  versions: number;
  deprecated: boolean;
  /** Repository the default version points at, as the registry states it. */
  sourceRepo?: { url: string; provenance?: string };
  checkedAt: string;
  detail?: string;
}

export interface VersionFact {
  ref: PackageRef;
  version: string;
  publishedAt?: string;
  sourceRepo?: { url: string; provenance?: string };
  links: Array<{ label: string; url: string }>;
  sources: RegistryFact["sources"];
}

export interface RegistryClient {
  /** Never throws, except OfflineMiss offline; a failure is status "unknown". */
  lookupPackage(ref: PackageRef): Promise<RegistryFact>;
  lookupVersion(ref: PackageRef, version: string): Promise<VersionFact | undefined>;
  /** Packages whose source repository is this repo (deps.dev projects/<id>:packageversions): [] when deps.dev answered
   *  with none, undefined when it gave no answer. */
  packagesOfRepo(repo: Pick<RepoRef, "host" | "owner" | "name">): Promise<PackageRef[] | undefined>;
}

/** One answer, read lazily: the FetchLike adapter can only give JSON through json(). */
export interface TransportResponse {
  url: string;
  status: number;
  /** The Last-Modified header, when the transport can read headers. */
  lastModified?: string;
  text(): Promise<string>;
  json(): Promise<unknown>;
}
export type RegistryTransport = (url: string) => Promise<TransportResponse>;

const MAX_REGISTRY_BODY = 48 * 1024 * 1024;
const ACCEPT = "application/json, application/xml;q=0.9, text/plain;q=0.8, */*;q=0.5";

/** A PolicyFetch as a registry transport: GET, no credential, public redirects, a 48 MiB cap (npm documents of big packages). */
export function policyTransport(http: PolicyFetch): RegistryTransport {
  return async (url) => {
    const result = await http(url, { headers: { accept: ACCEPT }, policy: { maxBodyBytes: MAX_REGISTRY_BODY } });
    const lastModified = result.headers["last-modified"];
    return { url: result.url, status: result.status, ...(lastModified ? { lastModified } : {}), text: async () => result.text(), json: async () => result.json() };
  };
}

function isoInstant(value: unknown): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  const at = Date.parse(value);
  return Number.isFinite(at) ? new Date(at).toISOString() : undefined;
}

/** Go module paths escape capitals as "!" plus the lowercase letter. */
export function escapeGoModule(module: string): string {
  return module.replace(/[A-Z]/g, (letter) => `!${letter.toLowerCase()}`);
}

/** The key name for the store and for deps.dev: NuGet and Packagist ids are case-insensitive, PyPI names normalize. */
function canonicalPackageName(ref: PackageRef): string {
  switch (ref.system) {
    case "nuget":
    case "packagist":
      return ref.name.toLowerCase();
    case "pypi":
      return ref.name.toLowerCase().replace(/[-_.]+/g, "-");
    default:
      return ref.name;
  }
}

const DEPS_DEV_SYSTEM: Record<Exclude<PackageSystem, "packagist">, string> = { npm: "npm", pypi: "pypi", go: "go", maven: "maven", rubygems: "rubygems", nuget: "nuget" };

export function depsDevPackageUrl(endpoints: Endpoints, ref: PackageRef): string {
  if (ref.system === "packagist") throw new Error("deps.dev has no Packagist data");
  return `${endpoints.depsDev.replace(/\/+$/, "")}/v3/systems/${DEPS_DEV_SYSTEM[ref.system]}/packages/${encodeURIComponent(canonicalPackageName(ref))}`;
}

function depsDevVersionUrl(endpoints: Endpoints, ref: PackageRef, version: string): string {
  return `${depsDevPackageUrl(endpoints, ref)}/versions/${encodeURIComponent(version)}`;
}

function mavenCoordinates(name: string): { group: string; artifact: string } | undefined {
  const [group, artifact, ...rest] = name.split(":");
  return group && artifact && !rest.length ? { group, artifact } : undefined;
}

function mavenBase(endpoints: Endpoints, name: string): string | undefined {
  const coordinates = mavenCoordinates(name);
  return coordinates ? `${endpoints.maven.replace(/\/+$/, "")}/${coordinates.group.split(".").map(encodeURIComponent).join("/")}/${encodeURIComponent(coordinates.artifact)}` : undefined;
}

/** The native registry's package document. */
export function nativeRegistryUrl(endpoints: Endpoints, ref: PackageRef): string {
  const name = ref.name;
  switch (ref.system) {
    case "npm":
      return `${endpoints.npm.replace(/\/+$/, "")}/${name.replace("/", "%2f")}`;
    case "pypi":
      return `${endpoints.pypi.replace(/\/+$/, "")}/pypi/${encodeURIComponent(name)}/json`;
    case "go":
      return `${endpoints.goProxy.replace(/\/+$/, "")}/${escapeGoModule(name)}/@latest`;
    case "maven":
      return `${mavenBase(endpoints, name) ?? `${endpoints.maven.replace(/\/+$/, "")}/${encodeURIComponent(name)}`}/maven-metadata.xml`;
    case "rubygems":
      return `${endpoints.rubygems.replace(/\/+$/, "")}/api/v1/gems/${encodeURIComponent(name)}.json`;
    case "nuget":
      return `${endpoints.nuget.replace(/\/+$/, "")}/v3-flatcontainer/${encodeURIComponent(name.toLowerCase())}/index.json`;
    case "packagist":
      return `${endpoints.packagist.replace(/\/+$/, "")}/p2/${name.toLowerCase()}.json`;
  }
}

/** The page a person opens: npmjs.com, pypi.org, pkg.go.dev, central.sonatype.com, rubygems.org, nuget.org, packagist.org. */
export function registryPageUrl(ref: PackageRef, version?: string): string {
  const name = ref.name;
  switch (ref.system) {
    case "npm":
      return `https://www.npmjs.com/package/${name}${version ? `/v/${version}` : ""}`;
    case "pypi":
      return `https://pypi.org/project/${name}/${version ? `${version}/` : ""}`;
    case "go":
      return `https://pkg.go.dev/${name}${version ? `@${version}` : ""}`;
    case "maven": {
      const coordinates = mavenCoordinates(name);
      return coordinates ? `https://central.sonatype.com/artifact/${coordinates.group}/${coordinates.artifact}${version ? `/${version}` : ""}` : `https://central.sonatype.com/search?q=${encodeURIComponent(name)}`;
    }
    case "rubygems":
      return `https://rubygems.org/gems/${name}${version ? `/versions/${version}` : ""}`;
    case "nuget":
      return `https://www.nuget.org/packages/${name}${version ? `/${version}` : ""}`;
    case "packagist":
      return `https://packagist.org/packages/${name.toLowerCase()}${version ? `#${version}` : ""}`;
  }
}

/** "owner/repo" of a GitHub URL in any of the forms registries use (git+https, git://, git@, ssh://, www., /tree/..., github:o/r). */
export function githubRepoOf(url: string | undefined): { owner: string; name: string } | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  const shorthand = /^(?:github:)?([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]+?)(?:\.git)?$/.exec(trimmed);
  if (shorthand && !trimmed.includes("://") && !trimmed.includes("@")) return { owner: shorthand[1]!.toLowerCase(), name: shorthand[2]!.toLowerCase() };
  const match = /^(?:git\+)?(?:https?:\/\/|git:\/\/|ssh:\/\/)?(?:[^@/]+@)?(?:www\.)?github\.com[:/]@?([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]+?)(?:\.git)?(?:[/#?].*)?$/i.exec(trimmed);
  if (!match) return undefined;
  return { owner: match[1]!.toLowerCase(), name: match[2]!.toLowerCase() };
}

interface Answer {
  status: number;
  url: string;
  body?: unknown;
  text?: string;
  lastModified?: string;
  error?: string;
}

/** What one source said about a package. */
interface SourceView {
  versions: RegistryVersion[];
  count: number;
  defaultVersion?: string;
  defaultPublishedAt?: string;
  deprecated: boolean;
  sourceRepo?: { url: string; provenance?: string };
  detail?: string;
}

function pathOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.pathname : undefined;
  } catch {
    return undefined;
  }
}

/** NuGet's registration index, which says which versions are listed (the flat container lists unlisted ones too). */
export function nugetRegistrationUrl(endpoints: Readonly<Endpoints>, ref: PackageRef): string {
  return `${endpoints.nuget.replace(/\/+$/, "")}/v3/registration5-gz-semver2/${encodeURIComponent(ref.name.toLowerCase())}/index.json`;
}

/**
 * Moves a NuGet default off an unlisted version: the newest listed stable version (the newest listed one when none is
 * stable) becomes the default, with its publish time, and unlisted versions leave the list.
 */
function applyNugetListing(view: SourceView, listed: ReadonlyArray<{ version: string; publishedAt?: string }>): void {
  const byVersion = new Map(listed.map((entry) => [entry.version.toLowerCase(), entry]));
  const current = byVersion.get(view.defaultVersion!.toLowerCase());
  const chosen = current ?? [...listed].reverse().find((entry) => !isPrereleaseVersion(entry.version)) ?? listed[listed.length - 1]!;
  const kept = view.versions.filter((entry) => byVersion.has(entry.version.toLowerCase()));
  for (const entry of listed) if (!kept.some((row) => row.version.toLowerCase() === entry.version.toLowerCase())) kept.push({ version: entry.version, isDefault: false, deprecated: false });
  for (const entry of kept) {
    entry.isDefault = entry.version.toLowerCase() === chosen.version.toLowerCase();
    const publishedAt = byVersion.get(entry.version.toLowerCase())?.publishedAt;
    if (publishedAt && !entry.publishedAt) entry.publishedAt = publishedAt;
  }
  view.versions = kept;
  view.count = kept.length;
  const chosenRow = kept.find((entry) => entry.isDefault);
  view.defaultVersion = chosenRow?.version ?? chosen.version;
  view.deprecated = chosenRow?.deprecated ?? false;
  const publishedAt = chosenRow?.publishedAt ?? chosen.publishedAt;
  if (publishedAt) view.defaultPublishedAt = publishedAt;
}

function latestOf(versions: readonly RegistryVersion[]): { version: string; publishedAt?: string } | undefined {
  let best: RegistryVersion | undefined;
  for (const entry of versions) {
    if (!entry.publishedAt) continue;
    if (!best || entry.publishedAt > best.publishedAt!) best = entry;
  }
  return best ? { version: best.version, publishedAt: best.publishedAt! } : undefined;
}

/** Composer 2 "minified" metadata: each entry lists only what changed from the one before; "__unset" removes a key. */
function expandComposerVersions(list: unknown[]): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  let previous: Record<string, unknown> = {};
  for (const raw of list) {
    const entry = recordOf(raw);
    const next: Record<string, unknown> = { ...previous };
    for (const [key, value] of Object.entries(entry)) {
      if (value === "__unset") delete next[key];
      else next[key] = value;
    }
    out.push(next);
    previous = next;
  }
  return out;
}

function xmlValues(xml: string, tag: string): string[] {
  return [...xml.matchAll(new RegExp(`<${tag}>\\s*([^<]*?)\\s*</${tag}>`, "g"))].map((match) => match[1]!);
}

function mavenTimestamp(value: string | undefined): string | undefined {
  const match = value ? /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(value) : null;
  return match ? `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.000Z` : undefined;
}

function pomScmUrl(pom: string): string | undefined {
  const scm = /<scm>([\s\S]*?)<\/scm>/.exec(pom)?.[1];
  const url = scm ? xmlValues(scm, "url")[0] ?? xmlValues(scm, "connection")[0] : undefined;
  return url ? url.replace(/^scm:git:/, "") : xmlValues(pom.replace(/<parent>[\s\S]*?<\/parent>/, ""), "url")[0];
}

function pypiSourceRepo(info: Record<string, unknown>): string | undefined {
  const urls = recordOf(info.project_urls);
  const preferred = ["Source", "Source Code", "Repository", "Code", "GitHub", "Homepage", "Home"];
  for (const label of preferred) {
    const value = Object.entries(urls).find(([key]) => key.toLowerCase() === label.toLowerCase())?.[1];
    if (typeof value === "string" && githubRepoOf(value)) return value;
  }
  for (const value of Object.values(urls)) if (typeof value === "string" && githubRepoOf(value)) return value;
  const home = stringOf(info.home_page);
  return home && githubRepoOf(home) ? home : undefined;
}

function npmRepository(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  return stringOf(recordOf(value).url);
}

export function createRegistryClient(ctx: RuntimeContext, store: FactStore, options: { meter?: RunMeter } = {}): RegistryClient {
  return registryClientOver(policyTransport(ctx.http), { endpoints: ctx.endpoints, store, now: () => ctx.now(), ...(options.meter ? { meter: options.meter } : {}) });
}

/** The client over any transport. createRegistryClient passes ctx.http; the legacy shim passes a FetchLike adapter. */
export function registryClientOver(transport: RegistryTransport, options: { endpoints: Readonly<Endpoints>; store: FactStore; now: () => Date; meter?: RunMeter }): RegistryClient {
  const { endpoints, store, now, meter } = options;

  const ask = async (url: string, as: "json" | "text"): Promise<Answer> => {
    if (meter) meter.registryCalls += 1;
    try {
      const response = await transport(url);
      if (response.status < 200 || response.status > 299) return { status: response.status, url };
      const modified = response.lastModified ? { lastModified: response.lastModified } : {};
      if (as === "text") return { status: response.status, url, text: await response.text(), ...modified };
      return { status: response.status, url, body: await response.json(), ...modified };
    } catch (error) {
      return { status: 0, url, error: error instanceof Error ? error.message : String(error) };
    }
  };

  const depsDevVersionFacts = async (ref: PackageRef, version: string): Promise<{ answer: Answer; publishedAt?: string; links: Array<{ label: string; url: string }>; sourceRepo?: { url: string; provenance?: string } }> => {
    const answer = await ask(depsDevVersionUrl(endpoints, ref, version), "json");
    const body = recordOf(answer.body);
    const links = (Array.isArray(body.links) ? body.links : []).map(recordOf).flatMap((link) => (stringOf(link.label) && stringOf(link.url) ? [{ label: stringOf(link.label)!, url: stringOf(link.url)! }] : []));
    const related = (Array.isArray(body.relatedProjects) ? body.relatedProjects : []).map(recordOf).find((project) => project.relationType === "SOURCE_REPO");
    const relatedId = stringOf(recordOf(related?.projectKey).id);
    const sourceLink = links.find((link) => link.label === "SOURCE_REPO")?.url;
    const sourceUrl = sourceLink ?? (relatedId ? `https://${relatedId}` : undefined);
    const provenance = stringOf(related?.relationProvenance);
    const publishedAt = isoInstant(body.publishedAt);
    return { answer, links, ...(publishedAt ? { publishedAt } : {}), ...(sourceUrl ? { sourceRepo: { url: sourceUrl, ...(provenance ? { provenance } : {}) } } : {}) };
  };

  const fromDepsDev = async (ref: PackageRef): Promise<{ answer: Answer; view?: SourceView }> => {
    const answer = await ask(depsDevPackageUrl(endpoints, ref), "json");
    if (answer.status !== 200) return { answer };
    const versions: RegistryVersion[] = [];
    for (const raw of Array.isArray(recordOf(answer.body).versions) ? (recordOf(answer.body).versions as unknown[]) : []) {
      const entry = recordOf(raw);
      const version = stringOf(recordOf(entry.versionKey).version);
      if (!version) continue;
      const publishedAt = isoInstant(entry.publishedAt);
      const reason = stringOf(entry.deprecatedReason);
      versions.push({ version, ...(publishedAt ? { publishedAt } : {}), isDefault: entry.isDefault === true, deprecated: entry.isDeprecated === true, ...(reason ? { deprecatedReason: reason } : {}) });
    }
    if (!versions.length) return { answer };
    const chosen = versions.find((entry) => entry.isDefault);
    const view: SourceView = { versions, count: versions.length, deprecated: chosen?.deprecated ?? false };
    if (chosen) {
      view.defaultVersion = chosen.version;
      if (chosen.publishedAt) view.defaultPublishedAt = chosen.publishedAt;
      const facts = await depsDevVersionFacts(ref, chosen.version);
      if (facts.sourceRepo) view.sourceRepo = facts.sourceRepo;
    }
    return { answer, view };
  };

  const fromNative = async (ref: PackageRef): Promise<{ answers: Answer[]; view?: SourceView; notFound: boolean }> => {
    const url = nativeRegistryUrl(endpoints, ref);
    const answers: Answer[] = [];
    const isGone = (answer: Answer): boolean => answer.status === 404 || answer.status === 410;
    switch (ref.system) {
      case "npm": {
        const answer = await ask(url, "json");
        answers.push(answer);
        if (answer.status !== 200) return { answers, notFound: isGone(answer) };
        const body = recordOf(answer.body);
        const times = recordOf(body.time);
        const all = recordOf(body.versions);
        const latest = stringOf(recordOf(body["dist-tags"]).latest);
        const names = new Set([...Object.keys(all), ...Object.keys(times).filter((name) => name !== "created" && name !== "modified")]);
        if (latest) names.add(latest);
        const versions: RegistryVersion[] = [...names].map((version) => {
          const publishedAt = isoInstant(times[version]);
          const deprecated = stringOf(recordOf(all[version]).deprecated);
          return { version, ...(publishedAt ? { publishedAt } : {}), isDefault: version === latest, deprecated: deprecated !== undefined, ...(deprecated ? { deprecatedReason: deprecated } : {}) };
        });
        if (!latest || !versions.length) return { answers, notFound: false };
        const chosen = versions.find((entry) => entry.version === latest);
        const repository = npmRepository(recordOf(all[latest]).repository) ?? npmRepository(body.repository);
        return {
          answers,
          notFound: false,
          view: { versions, count: versions.length, defaultVersion: latest, ...(chosen?.publishedAt ? { defaultPublishedAt: chosen.publishedAt } : {}), deprecated: chosen?.deprecated ?? false, ...(repository ? { sourceRepo: { url: repository } } : {}) },
        };
      }
      case "pypi": {
        const answer = await ask(url, "json");
        answers.push(answer);
        if (answer.status !== 200) return { answers, notFound: isGone(answer) };
        const body = recordOf(answer.body);
        const info = recordOf(body.info);
        const latest = stringOf(info.version);
        const releases = recordOf(body.releases);
        const firstUpload = (files: unknown): string | undefined =>
          (Array.isArray(files) ? files : [])
            .map((file) => isoInstant(recordOf(file).upload_time_iso_8601))
            .filter((time): time is string => time !== undefined)
            .sort()[0];
        const versions: RegistryVersion[] = Object.keys(releases).map((version) => {
          const publishedAt = firstUpload(releases[version]);
          return { version, ...(publishedAt ? { publishedAt } : {}), isDefault: version === latest, deprecated: false };
        });
        if (!latest) return { answers, notFound: false };
        const publishedAt = firstUpload(body.urls) ?? versions.find((entry) => entry.version === latest)?.publishedAt;
        const inactive = (Array.isArray(info.classifiers) ? info.classifiers : []).some((classifier) => classifier === "Development Status :: 7 - Inactive");
        const repository = pypiSourceRepo(info);
        return {
          answers,
          notFound: false,
          view: { versions, count: Math.max(versions.length, 1), defaultVersion: latest, ...(publishedAt ? { defaultPublishedAt: publishedAt } : {}), deprecated: inactive, ...(repository ? { sourceRepo: { url: repository } } : {}) },
        };
      }
      case "go": {
        const answer = await ask(url, "json");
        answers.push(answer);
        if (answer.status !== 200) return { answers, notFound: isGone(answer) };
        const body = recordOf(answer.body);
        const latest = stringOf(body.Version);
        if (!latest) return { answers, notFound: false };
        const list = await ask(url.replace(/@latest$/, "@v/list"), "text");
        answers.push(list);
        const listed = (list.text ?? "").split(/\s+/).filter(Boolean);
        const publishedAt = isoInstant(body.Time);
        const origin = stringOf(recordOf(body.Origin).URL);
        const fromPath = /^github\.com\/[^/]+\/[^/]+/.exec(ref.name)?.[0];
        const repository = origin ?? (fromPath ? `https://${fromPath}` : undefined);
        const versions: RegistryVersion[] = listed.map((version) => ({ version, isDefault: version === latest, deprecated: false }));
        if (!versions.some((entry) => entry.isDefault)) versions.push({ version: latest, ...(publishedAt ? { publishedAt } : {}), isDefault: true, deprecated: false });
        else versions.forEach((entry) => entry.isDefault && publishedAt && (entry.publishedAt = publishedAt));
        return { answers, notFound: false, view: { versions, count: versions.length, defaultVersion: latest, ...(publishedAt ? { defaultPublishedAt: publishedAt } : {}), deprecated: false, ...(repository ? { sourceRepo: { url: repository } } : {}) } };
      }
      case "maven": {
        if (!mavenBase(endpoints, ref.name)) return { answers, notFound: false, view: undefined };
        const answer = await ask(url, "text");
        answers.push(answer);
        if (answer.status !== 200) return { answers, notFound: isGone(answer) };
        const xml = answer.text ?? "";
        const listed = xmlValues(xml, "version");
        const latest = xmlValues(xml, "release")[0] ?? xmlValues(xml, "latest")[0] ?? listed[listed.length - 1];
        if (!latest) return { answers, notFound: false };
        // lastUpdated is when the metadata last changed, which is the deploy of the newest listed version.
        const stamp = latest === listed[listed.length - 1] ? mavenTimestamp(xmlValues(xml, "lastUpdated")[0]) : undefined;
        const versions: RegistryVersion[] = (listed.length ? listed : [latest]).map((version) => ({ version, ...(version === latest && stamp ? { publishedAt: stamp } : {}), isDefault: version === latest, deprecated: false }));
        const coordinates = mavenCoordinates(ref.name)!;
        const pom = await ask(`${mavenBase(endpoints, ref.name)}/${encodeURIComponent(latest)}/${encodeURIComponent(coordinates.artifact)}-${encodeURIComponent(latest)}.pom`, "text");
        answers.push(pom);
        const repository = pom.text ? pomScmUrl(pom.text) : undefined;
        // The POM's Last-Modified is the release's publish time; lastUpdated is only a fallback.
        const published = isoInstant(pom.lastModified) ?? stamp;
        if (published) for (const entry of versions) if (entry.version === latest) entry.publishedAt = published;
        return { answers, notFound: false, view: { versions, count: versions.length, defaultVersion: latest, ...(published ? { defaultPublishedAt: published } : {}), deprecated: false, ...(repository ? { sourceRepo: { url: repository } } : {}) } };
      }
      case "rubygems": {
        const answer = await ask(url, "json");
        answers.push(answer);
        if (answer.status !== 200) return { answers, notFound: isGone(answer) };
        const body = recordOf(answer.body);
        const latest = stringOf(body.version);
        if (!latest) return { answers, notFound: false };
        const list = await ask(`${endpoints.rubygems.replace(/\/+$/, "")}/api/v1/versions/${encodeURIComponent(ref.name)}.json`, "json");
        answers.push(list);
        const versions: RegistryVersion[] = (Array.isArray(list.body) ? list.body : []).map(recordOf).flatMap((entry) => {
          const version = stringOf(entry.number);
          if (!version) return [];
          const publishedAt = isoInstant(entry.created_at);
          return [{ version, ...(publishedAt ? { publishedAt } : {}), isDefault: version === latest, deprecated: false }];
        });
        const publishedAt = isoInstant(body.version_created_at) ?? versions.find((entry) => entry.version === latest)?.publishedAt;
        if (!versions.some((entry) => entry.isDefault)) versions.push({ version: latest, ...(publishedAt ? { publishedAt } : {}), isDefault: true, deprecated: false });
        const repository = [body.source_code_uri, body.homepage_uri].map(stringOf).find((value) => githubRepoOf(value)) ?? stringOf(body.source_code_uri);
        return { answers, notFound: false, view: { versions, count: versions.length, defaultVersion: latest, ...(publishedAt ? { defaultPublishedAt: publishedAt } : {}), deprecated: false, ...(repository ? { sourceRepo: { url: repository } } : {}) } };
      }
      case "nuget": {
        const answer = await ask(url, "json");
        answers.push(answer);
        if (answer.status !== 200) return { answers, notFound: isGone(answer) };
        const listed = (Array.isArray(recordOf(answer.body).versions) ? (recordOf(answer.body).versions as unknown[]) : []).filter((version): version is string => typeof version === "string");
        if (!listed.length) return { answers, notFound: false };
        const stable = listed.filter((version) => !version.includes("-"));
        const latest = stable[stable.length - 1] ?? listed[listed.length - 1]!;
        const id = ref.name.toLowerCase();
        const spec = await ask(`${endpoints.nuget.replace(/\/+$/, "")}/v3-flatcontainer/${encodeURIComponent(id)}/${encodeURIComponent(latest.toLowerCase())}/${encodeURIComponent(id)}.nuspec`, "text");
        answers.push(spec);
        const repository = spec.text ? (/<repository\b[^>]*\burl="([^"]+)"/.exec(spec.text)?.[1] ?? xmlValues(spec.text, "projectUrl")[0]) : undefined;
        const versions: RegistryVersion[] = listed.map((version) => ({ version, isDefault: version === latest, deprecated: false }));
        return { answers, notFound: false, view: { versions, count: versions.length, defaultVersion: latest, deprecated: false, ...(repository ? { sourceRepo: { url: repository } } : {}) } };
      }
      case "packagist": {
        const name = ref.name.toLowerCase();
        const composerEntries = (answer: Answer): Array<Record<string, unknown>> => {
          const list = recordOf(recordOf(answer.body).packages)[name];
          return Array.isArray(list) ? expandComposerVersions(list) : [];
        };
        const answer = await ask(url, "json");
        answers.push(answer);
        let entries = answer.status === 200 ? composerEntries(answer) : [];
        let detail: string | undefined;
        if (answer.status === 200 && !entries.length) {
          const dev = await ask(url.replace(/\.json$/, "~dev.json"), "json");
          answers.push(dev);
          entries = dev.status === 200 ? composerEntries(dev) : [];
          if (entries.length) detail = "only branch versions are published; no tagged release";
        }
        if (answer.status !== 200) {
          if (!isGone(answer)) return { answers, notFound: false };
          // One registry, so a 404 is "not-found" only when the package page on packagist.org is also gone.
          const page = await ask(`${endpoints.packagistWeb.replace(/\/+$/, "")}/packages/${name}.json`, "json");
          answers.push(page);
          return { answers, notFound: isGone(page) };
        }
        if (!entries.length) return { answers, notFound: false };
        const versions: RegistryVersion[] = entries.flatMap((entry) => {
          const version = stringOf(entry.version);
          if (!version) return [];
          const publishedAt = isoInstant(entry.time);
          return [{ version, ...(publishedAt ? { publishedAt } : {}), isDefault: false, deprecated: false }];
        });
        const chosen = versions.find((entry) => !isPrereleaseVersion(entry.version)) ?? versions[0]!;
        chosen.isDefault = true;
        const first = entries[0]!;
        const abandoned = first.abandoned;
        const deprecated = abandoned === true || typeof abandoned === "string";
        if (deprecated) chosen.deprecated = true;
        const repository = stringOf(recordOf(first.source).url);
        return {
          answers,
          notFound: false,
          view: {
            versions,
            count: versions.length,
            defaultVersion: chosen.version,
            ...(chosen.publishedAt ? { defaultPublishedAt: chosen.publishedAt } : {}),
            deprecated,
            ...(repository ? { sourceRepo: { url: repository } } : {}),
            ...(detail ? { detail } : {}),
          },
        };
      }
    }
  };

  const sourceName = (system: PackageSystem): RegistrySourceName => {
    switch (system) {
      case "go":
        return "go-proxy";
      case "maven":
        return "maven-repo1";
      default:
        return system;
    }
  };

  /** The listed versions of a NuGet package, oldest first, from its registration index (pages fetched when not inline). */
  const nugetListedVersions = async (ref: PackageRef): Promise<{ answers: Answer[]; versions?: Array<{ version: string; publishedAt?: string }> }> => {
    const answers: Answer[] = [];
    const index = await ask(nugetRegistrationUrl(endpoints, ref), "json");
    answers.push(index);
    if (index.status !== 200) return { answers };
    const versions: Array<{ version: string; publishedAt?: string }> = [];
    for (const rawPage of Array.isArray(recordOf(index.body).items) ? (recordOf(index.body).items as unknown[]) : []) {
      let leaves = recordOf(rawPage).items;
      if (!Array.isArray(leaves)) {
        // A page link names a host; only its path is read, from the configured NuGet endpoint, so registry data
        // never sends a request elsewhere.
        const pagePath = pathOf(stringOf(recordOf(rawPage)["@id"]));
        if (!pagePath) return { answers };
        const page = await ask(`${endpoints.nuget.replace(/\/+$/, "")}${pagePath}`, "json");
        answers.push(page);
        if (page.status !== 200) return { answers };
        leaves = recordOf(page.body).items;
      }
      for (const leaf of Array.isArray(leaves) ? leaves : []) {
        const entry = recordOf(recordOf(leaf).catalogEntry);
        const version = stringOf(entry.version);
        if (!version || entry.listed === false) continue;
        const publishedAt = isoInstant(entry.published);
        versions.push({ version, ...(publishedAt ? { publishedAt } : {}) });
      }
    }
    return { answers, versions };
  };

  return singleFlight({
    async lookupPackage(ref) {
      const key: StoreKey = { kind: "pkg", system: ref.system, name: canonicalPackageName(ref) };
      const known = store.get<RegistryFact>(key);
      if (known && (known.fresh || store.offline)) return { ...known.value, ref };
      const sources: RegistryFact["sources"] = [];
      const errors: string[] = [];
      let depsDevGone = ref.system === "packagist";
      let view: SourceView | undefined;
      if (ref.system !== "packagist") {
        const result = await fromDepsDev(ref);
        sources.push({ name: "deps.dev", url: result.answer.url, status: result.answer.status });
        if (result.answer.error) errors.push(result.answer.error);
        depsDevGone = result.answer.status === 404;
        view = result.view;
      }
      let nativeGone = false;
      // Every answer the native registry gave in this lookup, so the POM below is not asked for twice.
      const nativeAnswers: Answer[] = [];
      if (!view) {
        const result = await fromNative(ref);
        nativeAnswers.push(...result.answers);
        for (const answer of result.answers) {
          sources.push({ name: sourceName(ref.system), url: answer.url, status: answer.status });
          if (answer.error) errors.push(answer.error);
        }
        nativeGone = result.notFound;
        view = result.view;
        if (!result.answers.length && ref.system === "maven") errors.push(`${ref.name} is not a group:artifact name`);
      } else if (!view.sourceRepo && ref.system !== "go") {
        // deps.dev often names no source repository for a gem or a Python package that states one: the registry's own
        // metadata (homepage, source_code_uri, project_urls, repository, the POM's scm) is asked for that alone.
        const result = await fromNative(ref);
        nativeAnswers.push(...result.answers);
        for (const answer of result.answers) sources.push({ name: sourceName(ref.system), url: answer.url, status: answer.status });
        if (result.view?.sourceRepo) view.sourceRepo = result.view.sourceRepo;
      }
      // NuGet keeps unlisted versions in its flat container, and deps.dev can mark one as the default (Intuit's
      // IppDotNetSdkForQuickBooksApiV3 default read 999.9.9.9, an unlisted placeholder, on 2026-11-22). An unlisted
      // version carries no publish time, so only then is NuGet's registration index asked which versions are listed.
      if (ref.system === "nuget" && view?.defaultVersion && !view.defaultPublishedAt) {
        const listed = await nugetListedVersions(ref);
        for (const answer of listed.answers) sources.push({ name: "nuget", url: answer.url, status: answer.status });
        if (listed.versions?.length) applyNugetListing(view, listed.versions);
      }
      // Maven Central's own publish time is the Last-Modified of the release's POM on repo1; deps.dev's date can be a
      // day later.
      const pomUrl = ref.system === "maven" && view?.defaultVersion && mavenBase(endpoints, ref.name) ? `${mavenBase(endpoints, ref.name)}/${encodeURIComponent(view.defaultVersion)}/${encodeURIComponent(mavenCoordinates(ref.name)!.artifact)}-${encodeURIComponent(view.defaultVersion)}.pom` : undefined;
      // The POM may already be in hand: the native lookup for a source repository reads it too (com.vonage:server-sdk
      // kept deps.dev's day, one after the POM's, because the POM was skipped as already asked).
      const askedPom = pomUrl ? nativeAnswers.find((answer) => answer.url === pomUrl) : undefined;
      if (view && pomUrl) {
        const pom = askedPom ?? (await ask(pomUrl, "text"));
        if (!askedPom) sources.push({ name: "maven-repo1", url: pom.url, status: pom.status });
        const published = isoInstant(pom.lastModified);
        if (published) {
          view.defaultPublishedAt = published;
          const entry = view.versions.find((row) => row.version === view!.defaultVersion);
          if (entry) entry.publishedAt = published;
        }
        if (!view.sourceRepo && pom.text) {
          const scm = pomScmUrl(pom.text);
          if (scm) view.sourceRepo = { url: scm };
        }
      }
      const checkedAt = now().toISOString();
      let fact: RegistryFact;
      if (view?.defaultVersion) {
        const latestAny = latestOf(view.versions);
        fact = {
          ref,
          status: "published",
          sources,
          defaultVersion: view.defaultVersion,
          ...(view.defaultPublishedAt ? { defaultPublishedAt: view.defaultPublishedAt } : {}),
          ...(latestAny ? { latestAny } : {}),
          versions: view.count,
          deprecated: view.deprecated,
          ...(view.sourceRepo ? { sourceRepo: view.sourceRepo } : {}),
          checkedAt,
          ...(view.detail ? { detail: view.detail } : {}),
        };
      } else if (depsDevGone && nativeGone) {
        fact = { ref, status: "not-found", sources, versions: 0, deprecated: false, checkedAt, detail: `${sources.map((source) => `${source.name} ${source.status}`).join(", ")}` };
      } else {
        const detail = errors[0] ?? (sources.length ? `no source listed a version (${sources.map((source) => `${source.name} ${source.status}`).join(", ")})` : "no source was asked");
        fact = { ref, status: "unknown", sources, versions: 0, deprecated: false, checkedAt, detail };
      }
      // A network failure is kept only for a replay: the next live run asks again.
      if (fact.status !== "unknown" || !errors.length) store.put(key, fact);
      else store.putFailure(key, fact);
      return fact;
    },

    async lookupVersion(ref, version) {
      const key: StoreKey = { kind: "pkg-version", system: ref.system, name: canonicalPackageName(ref), version };
      const known = store.get<VersionFact | { missing: true }>(key);
      if (known) return "missing" in known.value ? undefined : { ...known.value, ref };
      const sources: RegistryFact["sources"] = [];
      const links: Array<{ label: string; url: string }> = [{ label: "registry", url: registryPageUrl(ref, version) }];
      let publishedAt: string | undefined;
      let sourceRepo: { url: string; provenance?: string } | undefined;
      let listed = false;
      if (ref.system !== "packagist") {
        const facts = await depsDevVersionFacts(ref, version);
        sources.push({ name: "deps.dev", url: facts.answer.url, status: facts.answer.status });
        if (facts.answer.status === 200) {
          listed = true;
          publishedAt = facts.publishedAt;
          sourceRepo = facts.sourceRepo;
          links.push(...facts.links.map((link) => ({ label: link.label.toLowerCase(), url: link.url })));
        }
      }
      if (!listed) {
        const result = await fromNative(ref);
        for (const answer of result.answers) sources.push({ name: sourceName(ref.system), url: answer.url, status: answer.status });
        const entry = result.view?.versions.find((candidate) => candidate.version === version);
        if (entry) {
          listed = true;
          publishedAt = entry.publishedAt;
          if (entry.isDefault && result.view?.sourceRepo) sourceRepo = result.view.sourceRepo;
        }
      }
      if (!listed) {
        // Every source answered (a list without this version, or 404 or 410): that is the answer, kept like any
        // other. A source that did not answer is kept only for a replay.
        const answered = sources.length > 0 && sources.every((source) => source.status === 200 || source.status === 404 || source.status === 410);
        if (answered) store.put(key, { missing: true });
        else store.putFailure(key, { missing: true });
        return undefined;
      }
      if (sourceRepo) links.push({ label: "source", url: sourceRepo.url });
      const fact: VersionFact = { ref, version, ...(publishedAt ? { publishedAt } : {}), ...(sourceRepo ? { sourceRepo } : {}), links, sources };
      store.put(key, fact);
      return fact;
    },

    async packagesOfRepo(repo) {
      const id = `${repo.host}/${repo.owner}/${repo.name}`;
      const url = `${endpoints.depsDev.replace(/\/+$/, "")}/v3/projects/${encodeURIComponent(id)}:packageversions`;
      const key: StoreKey = { kind: "http", url: `${DEFAULT_ENDPOINTS.depsDev}/v3/projects/${encodeURIComponent(id)}:packageversions` };
      const known = store.get<PackageRef[] | { noAnswer: true }>(key);
      if (known && (known.fresh || store.offline)) return Array.isArray(known.value) ? known.value : undefined;
      const answer = await ask(url, "json");
      if (answer.status !== 200 && answer.status !== 404) {
        store.putFailure(key, { noAnswer: true });
        return undefined;
      }
      const seen = new Map<string, PackageRef>();
      for (const raw of Array.isArray(recordOf(answer.body).versions) ? (recordOf(answer.body).versions as unknown[]) : []) {
        const versionKey = recordOf(recordOf(raw).versionKey);
        const system = stringOf(versionKey.system)?.toLowerCase();
        const name = stringOf(versionKey.name);
        if (!name || !system || !(system in DEPS_DEV_SYSTEM)) continue;
        const ref = { system: system as PackageSystem, name };
        seen.set(`${ref.system}:${ref.name}`, ref);
      }
      const refs = [...seen.values()].sort((a, b) => (`${a.system}:${a.name}` < `${b.system}:${b.name}` ? -1 : 1));
      store.put(key, refs);
      return refs;
    },
  });
}

/**
 * One lookup per package, version or repository at a time. Surfaces are read six at a time, and two of them often
 * name the same package: the second caller waits for the answer already on its way instead of asking again. Before,
 * both asked, the later answer overwrote the stored one, and a replay gave the first surface a later checkedAt
 * than the live run had.
 */
function singleFlight(client: RegistryClient): RegistryClient {
  const flights = new Map<string, Promise<unknown>>();
  const once = <T>(key: string, run: () => Promise<T>): Promise<T> => {
    const known = flights.get(key) as Promise<T> | undefined;
    if (known) return known;
    const flight = run().finally(() => flights.delete(key));
    flights.set(key, flight);
    return flight;
  };
  return {
    lookupPackage: async (ref) => ({ ...(await once(`pkg\0${ref.system}\0${canonicalPackageName(ref)}`, () => client.lookupPackage(ref))), ref }),
    lookupVersion: async (ref, version) => {
      const fact = await once(`version\0${ref.system}\0${canonicalPackageName(ref)}\0${version}`, () => client.lookupVersion(ref, version));
      return fact ? { ...fact, ref } : undefined;
    },
    packagesOfRepo: (repo) => once(`repo\0${repo.host}/${repo.owner}/${repo.name}`, () => client.packagesOfRepo(repo)),
  };
}

