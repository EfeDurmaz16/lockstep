/**
 * The orchestrator for one org: resolve the input to GitHub logins, list and rank the repositories, then read each
 * candidate (generator, package manifests, registry answers, classification, answer keys, release state) and group
 * the surfaces into API families. Every read goes through the fact store, so a recorded run replays offline.
 *
 * Candidates are read six at a time. A rate limit, a spent budget or the wall clock stops the run: what was read is
 * kept, the rest is listed as skipped for the budget, and RunLimits says the run is not complete. An offline miss is
 * not a partial run and is thrown to the command.
 *
 * One repository that cannot be read stops nothing: it is listed as unreadable with its error and the others are
 * still read. A refusal by Lockstep's own rules (a cap, an address or ref rule) is the same on every run, so the run
 * stays complete. Any other error (a timeout, a reset connection, a 5xx, a failed git transfer) may not happen on a
 * second run, so the run is marked incomplete (RunLimits.networkErrors) and the command exits 2.
 */
import { canonicalJson } from "../corpus-registry.js";
import { detectGenerator, type GeneratorFingerprint } from "../read/dialects/fingerprint.js";
import { readManifests, type Manifest } from "../read/manifests/index.js";
import { readSpecShape, EMBEDDED_SPEC_MAX_BYTES } from "../read/manifests/embedded-spec.js";
import { NetRefused, type RuntimeContext } from "../runtime/index.js";
import { classifyRepo, generatorProvenance, type Classification } from "./classify.js";
import { discoverRepos, discoveryBudget, runLimits, type Candidate, type Discovery, type DiscoveryBudget } from "./discover.js";
import { familyStem, groupFamilies, orgTokensOf } from "./family.js";
import { createGitHubReader, type GitHubReader } from "./github.js";
import { stopOf } from "./stops.js";
import { resolveLogins } from "./input.js";
import { backPointerOf, manifestsIn, pickPrimaryPackages, type ManifestHit, type PackagePick } from "./packages.js";
import { createRegistryClient, githubRepoOf, isPrereleaseVersion, registryPageUrl, type RegistryClient, type RegistryFact } from "./registry.js";
import { FileTooLarge, readCapped, remoteRepoView, repoCommitsSince, repoPageStatus, repoResolves, repoTags, resolveRepo, type RepoView } from "./repo-view.js";
import { OfflineMiss, type FactStore, type StoreKey } from "./store.js";
import { rangeFloor } from "./versions.js";
import { createRunMeter, githubPage, parentDir, recordOf, stringOf, type ClassEvidence, type OrgInput, type OrgInventory, type OrgSurface, type PackagePointer, type PackageRef, type ProbeBudget, type Provenance, type ReleaseState, type RunLimits, type RunMeter, type Skipped, type SpecRef, type SurfaceDependency, type SurfaceKind } from "./types.js";

export interface OrgRunOptions {
  /** Extra logins. */
  also?: string[];
  /**
   * artifacts: full clones of SDKs for the probe's routes (the command refuses it without --probe). Neither tier
   * clones a repository in full for the inventory; a tree GitHub's REST API does not give whole (no token, no
   * budget left, or truncated) is listed through a blobless partial clone.
   */
  depth: "facts" | "artifacts";
  budget?: Partial<DiscoveryBudget>;
  githubCredential?: string;
  probe?: { baseUrl?: string; budget?: Partial<ProbeBudget> };
  /** Docs URL or folder, for probe routes. */
  docs?: string;
  store: FactStore;
  /** Candidates read at the same time; default 6. */
  concurrency?: number;
  /** Test seam passed to resolveLogins: the origin a domain's pages are read from. Never reachable from argv or env. */
  siteUrl?: (domain: string) => string;
}

/** Files a release tool owns the version of: the manifest version is then written at release time. */
const RELEASE_TOOLS: ReadonlyArray<{ tool: string; re: RegExp }> = [
  { tool: "release-please", re: /(^|\/)(\.release-please-manifest\.json|release-please-config\.json)$/ },
  { tool: "semantic-release", re: /(^|\/)(\.releaserc(\.(json|ya?ml|js|cjs|mjs))?|release\.config\.(js|cjs|mjs))$/ },
];
/** Files whose change is not a code change for the release state (design-pr2.md 5.6). */
/** A commit that changes only these files changes no code: docs, images, the license, the changelog, CI, examples. */
const NOT_CODE = /\.(md|png|jpe?g|gif|svg|ico|webp)$|^docs\/|^\.github\/|^LICENSE|^CHANGELOG|^examples?\//i;
const API_ORIGIN = /https:\/\/api\.[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?=[/"'`)\s>]|$)/gi;
const README = /^readme(\.(md|markdown|rst|txt))?$/i;
const MAX_SPEC_GETS = 100;
/** Manifests of package systems Lockstep does not read (SwiftPM, CocoaPods, crates.io, pub.dev, Hex, sbt, Clojars, Hackage). */
const UNREAD_MANIFEST = /(^|\/)(Package\.swift|[^/]+\.podspec|Cargo\.toml|pubspec\.yaml|mix\.exs|build\.sbt|project\.clj|deps\.edn|[^/]+\.cabal)$/;

interface StopState {
  stoppedBy?: RunLimits["stoppedBy"];
  detail?: string;
}

/** Everything one candidate gave, before families are formed. */
interface Read {
  surfaces: OrgSurface[];
  /** Manifest hits by surface id, for the dependency pass. */
  hits: Map<string, ManifestHit[]>;
  spec?: SpecRef;
  skipped?: Skipped;
}

async function readmeOrigins(view: RepoView, dir: string): Promise<string[]> {
  const entries = await view.list();
  const prefix = dir ? `${dir}/` : "";
  const readme = entries.find((entry) => entry.type === "blob" && entry.path.startsWith(prefix) && !entry.path.slice(prefix.length).includes("/") && README.test(entry.path.slice(prefix.length)));
  if (!readme) return [];
  const text = await readCapped(view, readme.path, 256 * 1024);
  if (!text) return [];
  const origins = new Set<string>();
  for (const match of text.matchAll(API_ORIGIN)) origins.add(match[0].toLowerCase());
  return [...origins].sort().slice(0, 5);
}

/** A spec's first server URL: OpenAPI 3 servers[0].url, or Swagger 2 scheme, host and basePath. */
function specServer(path: string, text: string): string | undefined {
  if (/\.json$/i.test(path)) {
    try {
      const doc = recordOf(JSON.parse(text));
      const servers = Array.isArray(doc.servers) ? doc.servers : [];
      const first = stringOf(recordOf(servers[0]).url);
      if (first) return first.replace(/\/+$/, "");
      const host = stringOf(doc.host);
      if (host) {
        const schemes = Array.isArray(doc.schemes) ? doc.schemes : [];
        return `${schemes.includes("https") || !schemes.length ? "https" : String(schemes[0])}://${host}${stringOf(doc.basePath)?.replace(/\/+$/, "") ?? ""}`;
      }
    } catch {
      return undefined;
    }
    return undefined;
  }
  const server = /^servers:\s*\n\s*-\s*url:\s*['"]?([^'"\s#]+)/m.exec(text)?.[1];
  if (server) return server.replace(/\/+$/, "");
  const host = /^host:\s*['"]?([^'"\s#]+)/m.exec(text)?.[1];
  if (!host) return undefined;
  const basePath = /^basePath:\s*['"]?([^'"\s#]+)/m.exec(text)?.[1] ?? "";
  return `https://${host}${basePath.replace(/\/+$/, "")}`;
}

async function specRefOf(view: RepoView, cls: Classification): Promise<SpecRef> {
  const file = cls.because.find((row) => row.rule === "kind:spec-openapi")?.file;
  const ref: SpecRef = { repo: view.repo, ...(file ? { path: file } : {}) };
  if (!file) return ref;
  const text = await readCapped(view, file, EMBEDDED_SPEC_MAX_BYTES);
  if (!text) return ref;
  let shape: ReturnType<typeof readSpecShape>;
  try {
    shape = readSpecShape(file, text);
  } catch {
    shape = undefined;
  }
  const server = specServer(file, text);
  const gets = (shape?.operations ?? []).filter((operation) => operation.verb === "GET" && (operation.path.match(/\{[^}]*\}/g) ?? []).length <= 1).map((operation) => operation.path);
  return {
    ...ref,
    ...(shape?.title ? { title: shape.title } : {}),
    ...(shape?.version ? { version: shape.version.value } : {}),
    ...(shape ? { operations: shape.operations.length } : {}),
    ...(server ? { baseUrl: server } : {}),
    ...(gets.length ? { getPaths: [...new Set(gets)].slice(0, MAX_SPEC_GETS) } : {}),
  };
}

/**
 * The git tag a published version was cut from. A tag that names the package or its folder (name@1.2.3,
 * name/v1.2.3, short-v1.2.3, dir/v1.2.3) wins over one that names only the version (v1.2.3, 1.2.3, rel-1.2.3,
 * release-1.2.3). In a repository that publishes more than one package a version-only tag may be another
 * package's release (Vonage's v1.2.0 is the 2019 release of the root package, not vonage-sms 1.2.0), so it is
 * returned as skipped, not as the tag.
 */
export function tagFor(version: string, ref: PackageRef, dir: string, tags: ReadonlyArray<{ name: string }>, packagesInRepo: number): { tag?: string; skipped?: string } {
  const bare = version.replace(/^v/, "");
  const short = ref.name.split(/[/:]/).pop() ?? ref.name;
  const named = [`${ref.name}@${bare}`, `${ref.name}@v${bare}`, `${ref.name}/v${bare}`, `${short}@${bare}`, `${short}@v${bare}`, `${short}-v${bare}`, `${short}/v${bare}`, ...(dir ? [`${dir}/v${bare}`, `${dir}/${bare}`, `${dir}@${bare}`] : [])];
  const plain = [`v${bare}`, bare, `rel-${bare}`, `release-${bare}`, `release/${bare}`];
  const known = new Set(tags.map((tag) => tag.name));
  const tag = named.find((name) => known.has(name));
  if (tag) return { tag };
  const versionOnly = plain.find((name) => known.has(name));
  if (!versionOnly) return {};
  return packagesInRepo > 1 ? { skipped: versionOnly } : { tag: versionOnly };
}

async function releaseState(surface: OrgSurface, registry: RegistryFact | undefined, ctx: RuntimeContext, store: FactStore, meter: RunMeter, packagesInRepo: number): Promise<ReleaseState> {
  if (!surface.package || !registry || registry.status !== "published" || !registry.defaultVersion) {
    return { state: "unknown", why: registry?.status === "unknown" ? `the registry gave no answer for ${surface.package?.system}:${surface.package?.name}` : "no published version to compare" };
  }
  const base: ReleaseState = { state: "unknown", version: registry.defaultVersion, ...(registry.defaultPublishedAt ? { publishedAt: registry.defaultPublishedAt } : {}), why: "" };
  const tags = await repoTags(surface.repo, ctx, store, meter);
  const { tag, skipped } = tagFor(registry.defaultVersion, surface.package, surface.dir, tags, packagesInRepo);
  if (skipped) return { ...base, tagSkipped: skipped, why: `tag ${skipped} names only the version, and ${surface.repo.owner}/${surface.repo.name} publishes ${packagesInRepo} packages` };
  if (!tag) return { ...base, why: `no tag for ${registry.defaultVersion} among ${tags.length} tags` };
  const since = await repoCommitsSince(surface.repo, tag, ctx, store, meter);
  if (!since) return { ...base, tag, why: `tag ${tag} could not be compared with ${surface.repo.sha.slice(0, 12)}` };
  const prefix = surface.dir ? `${surface.dir}/` : "";
  const inScope = since.commits.map((commit) => ({ ...commit, files: commit.files.filter((file) => file.startsWith(prefix)).map((file) => file.slice(prefix.length)) })).filter((commit) => commit.files.length);
  const code = inScope.filter((commit) => commit.files.some((file) => !NOT_CODE.test(file)));
  // Dates are compared as times: a commit's ISO date carries its own offset.
  const oldest = code.map((commit) => commit.date).filter((date) => Number.isFinite(Date.parse(date))).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  return {
    ...base,
    state: code.length ? "unreleased-code-changes" : "released-no-code-since",
    tag,
    codeCommitsSince: code.length,
    docOnlyCommitsSince: inScope.length - code.length,
    ...(oldest ? { oldestCodeCommitAt: new Date(oldest).toISOString() } : {}),
    ...(since.truncated ? { commitsListed: since.commits.length } : {}),
    compareLink: `${githubPage(surface.repo.owner, surface.repo.name)}/compare/${encodeURIComponent(tag)}...${surface.repo.sha}`,
    why: code.length ? `${code.length} code commits after ${tag}` : `no code commit after ${tag}`,
  };
}

/** The repository each published version names, when it is a GitHub repository other than the surface's own. */
async function packagePointers(surface: OrgSurface, registry: RegistryFact, client: RegistryClient, ctx: RuntimeContext, store: FactStore, meter: RunMeter): Promise<PackagePointer[]> {
  if (!surface.package || registry.status !== "published") return [];
  const ref: PackageRef = { system: surface.package.system, name: surface.package.name };
  const versions = [registry.defaultVersion, registry.latestAny && isPrereleaseVersion(registry.latestAny.version) ? registry.latestAny.version : undefined].filter((version): version is string => Boolean(version));
  const out: PackagePointer[] = [];
  for (const version of [...new Set(versions)]) {
    const fact = await client.lookupVersion(ref, version);
    const url = fact?.sourceRepo?.url;
    const repo = githubRepoOf(url);
    if (!url || !repo) continue;
    if (repo.owner === surface.repo.owner.toLowerCase() && repo.name === surface.repo.name.toLowerCase()) continue;
    const pageStatus = await repoPageStatus(repo, ctx, store);
    const resolves = await repoResolves(repo, ctx, store, meter);
    out.push({ package: ref, version, ...(fact?.publishedAt ? { publishedAt: fact.publishedAt } : {}), url, repo: `${repo.owner}/${repo.name}`, pageStatus, resolves, registryLink: registryPageUrl(ref, version) });
  }
  return out;
}

function releaseToolOf(entries: ReadonlyArray<{ path: string }>, dir: string): OrgSurface["releaseManagedBy"] {
  for (const { tool, re } of RELEASE_TOOLS) {
    const hit = entries.find((entry) => re.test(entry.path) && (parentDir(entry.path) === "" || parentDir(entry.path) === dir));
    if (hit) return { tool, file: hit.path };
  }
  return undefined;
}

function packageFor(pick: PackagePick, dir: string, claimed: Set<string>): (PackagePick["primary"][number] & { claimedKey: string }) | undefined {
  const keyOf = (entry: PackagePick["primary"][number]): string => `${entry.ref.system}:${entry.ref.name}`;
  const exact = pick.primary.find((entry) => parentDir(entry.path) === dir && !claimed.has(keyOf(entry)));
  const any = dir === "" ? pick.primary.find((entry) => !claimed.has(keyOf(entry))) : undefined;
  const found = exact ?? any;
  return found ? { ...found, claimedKey: keyOf(found) } : undefined;
}

/**
 * The generator of a part of a monorepo (a package in its own folder): the fingerprint's `also` entry for that folder,
 * when the repository's main generator has no marker inside it; else the main generator. The first `also` entry inside
 * the folder wins, in detectGenerator's own order. Only what was already read decides it: no file is read here.
 */
function partGenerator(repo: GeneratorFingerprint, dir: string): GeneratorFingerprint {
  if (!dir) return repo;
  const inside = (path: string): boolean => path === dir || path.startsWith(`${dir}/`);
  if (repo.markers.some((hit) => inside(hit.path))) return repo;
  const own = repo.also.find((entry) => inside(entry.dir));
  if (!own) return repo;
  return { generator: own.generator, confidence: own.confidence, ...(own.version ? { version: own.version } : {}), markers: own.markers, also: [] };
}

/**
 * The provenance of one surface: the repository's, except that a part with a generator of its own takes the
 * generator rule again (classify.ts generatorProvenance) when the repository's provenance came from that rule.
 * Archived, deprecated and community repositories keep theirs for every part.
 */
function partProvenance(cls: Classification, repo: GeneratorFingerprint, part: GeneratorFingerprint): { provenance: Provenance; because: ClassEvidence[] } {
  const repoRows = cls.because.filter((row) => row.rule.startsWith("provenance:"));
  if (part === repo || (cls.provenance !== "vendor-generated" && cls.provenance !== "first-party")) return { provenance: cls.provenance, because: repoRows };
  const built = generatorProvenance(part);
  return { provenance: built.provenance, because: [built.because] };
}

/** One candidate repository, read through its RepoView. */
async function readCandidate(candidate: Candidate, logins: readonly string[], orgTokens: readonly string[], deps: { ctx: RuntimeContext; store: FactStore; github: GitHubReader; registry: RegistryClient; meter: RunMeter; probe: boolean }): Promise<Read> {
  const { ctx, store, github, registry, meter } = deps;
  const listing = candidate.listing;
  const id = `${listing.owner}/${listing.name}`;
  const ref = await resolveRepo(listing, ctx, store, meter);
  if (!ref) return { surfaces: [], hits: new Map(), skipped: { repo: id, reason: "unreadable", detail: `git found no ${listing.defaultBranch} branch` } };
  const view = await remoteRepoView(ref, github, ctx, store, { meter });
  const generator = await detectGenerator(view);
  const hits = await manifestsIn(view);
  const pick = await pickPrimaryPackages(hits, ref, registry, orgTokens);
  const cls = await classifyRepo(listing, view, generator, logins, { hits, score: candidate.score, registry: pick.facts, ...(pick.primary[0] ? { primary: pick.primary[0].ref } : {}), now: ctx.now() });
  if (cls.kind === "spec") return { surfaces: [], hits: new Map(), spec: await specRefOf(view, cls) };
  // A monorepo left out as a whole may still have parts that are surfaces (classify.ts): those are read, the root is not.
  if (cls.kind === "docs" || (cls.kind === "other" && !cls.parts.length)) {
    const why = cls.because.find((row) => row.rule.startsWith("kind:"));
    return { surfaces: [], hits: new Map(), skipped: { repo: id, reason: "not-a-surface", detail: cls.kind === "docs" ? `the source of a docs site (${why?.file ?? "config"})` : (why?.text ?? "no surface rule matched") } };
  }
  const { manifests, failed } = await readManifests(view, generator);
  const entries = await view.list();
  const shapes: Array<{ kind: SurfaceKind; language: string; dir: string; because: Classification["because"] }> = [...(cls.kind === "other" ? [] : [{ kind: cls.kind, language: cls.language, dir: "", because: cls.because }]), ...cls.parts];
  const partDirs = cls.parts.map((part) => part.dir).filter(Boolean);
  const claimed = new Set<string>();
  const surfaces: OrgSurface[] = [];
  const byId = new Map<string, ManifestHit[]>();
  // Parts first, so a part keeps the package in its own folder and the root takes what is left.
  for (const shape of cls.kind === "other" ? shapes : [...shapes.slice(1), shapes[0]!]) {
    const surfaceId = shape.dir ? `${id}#${shape.dir}` : id;
    const own = (path: string): boolean => (shape.dir ? path === shape.dir || path.startsWith(`${shape.dir}/`) : !partDirs.some((dir) => path === dir || path.startsWith(`${dir}/`)));
    const primary = packageFor(pick, shape.dir, claimed);
    if (primary) claimed.add(primary.claimedKey);
    const fact = primary ? pick.facts.find((row) => row.ref.system === primary.ref.system && row.ref.name === primary.ref.name) : undefined;
    const partGen = partGenerator(generator, shape.dir);
    const made = partProvenance(cls, generator, partGen);
    const surface: OrgSurface = {
      id: surfaceId,
      kind: shape.kind,
      language: shape.language,
      repo: ref,
      dir: shape.dir,
      ...(primary
        ? { package: { system: primary.ref.system, name: primary.ref.name, ...(fact?.defaultVersion ? { version: fact.defaultVersion } : {}), manifest: primary.path, ...(primary.version ? { declaredVersion: primary.version, ...(primary.versionFile ? { versionFile: primary.versionFile } : {}) } : {}) } }
        : {}),
      otherPackages: shape.dir ? [] : [...pick.others],
      generator: partGen,
      provenance: made.provenance,
      because: shape.dir ? [...shape.because, ...made.because] : shape.because,
      archived: listing.archived,
      pushedAt: listing.pushedAt,
      description: listing.description,
      manifests: manifests.filter((manifest: Manifest) => own(manifest.file)),
      ...(fact ? { registry: fact } : {}),
    };
    const ownFailures = failed.filter((row) => own(row.path));
    if (ownFailures.length) surface.manifestFailures = ownFailures.map((row) => ({ kind: row.kind, path: row.path, error: row.error }));
    const managed = releaseToolOf(entries, shape.dir);
    if (managed) surface.releaseManagedBy = managed;
    // The API origins a README names feed only the probe's base URL: without --probe they are not read.
    if (deps.probe) {
      const origins = await readmeOrigins(view, shape.dir);
      if (origins.length) surface.readmeApiOrigins = origins;
    }
    if (surface.package && fact) {
      surface.release = await releaseState(surface, fact, ctx, store, meter, new Set(pick.primary.map((entry) => `${entry.ref.system}:${entry.ref.name}`)).size);
      const pointers = await packagePointers(surface, fact, registry, ctx, store, meter);
      if (pointers.length) surface.pointers = pointers;
    } else {
      const missing = pick.notFound.find((hit) => parentDir(hit.path) === shape.dir);
      const unresolved = pick.unresolved.find((hit) => parentDir(hit.path) === shape.dir);
      // A package published from a folder below this one (a part, or a Gradle subproject) says this folder's code
      // is published; "not published" would then not be true of the surface.
      const below = publishedBelow(hits, pick.facts, shape.dir);
      if (missing && below) surface.release = { state: "unknown", why: `${missing.ref.system}:${missing.ref.name} (${missing.path}) is not on the registry, and ${below.system}:${below.name} (${below.path}) below it is published` };
      else if (missing) surface.release = await missingRelease(missing, ref, entries.filter((entry) => entry.type === "blob" && own(entry.path)), registry);
      else if (unresolved) surface.release = { state: "unknown", why: unresolved.unresolved ?? `${unresolved.path} names no package` };
      else if (below) surface.release = { state: "unknown", why: `no package manifest in ${surfaceId} names a published package, and ${below.system}:${below.name} (${below.path}) in a folder of it is published` };
      else if (!hits.some((hit) => own(hit.path))) surface.release = await noManifestRelease(surfaceId, ref, entries.filter((entry) => entry.type === "blob" && own(entry.path)), registry);
      else surface.release = { state: "unknown", why: "no package manifest names a published package here" };
    }
    byId.set(surfaceId, hits.filter((hit) => own(hit.path)));
    surfaces.push(surface);
  }
  return { surfaces, hits: byId };
}

/** The package name a registry would give a repository of this name: Packagist names it owner/repo. */
function repositoryPackageName(system: PackageRef["system"], repo: OrgSurface["repo"]): string | undefined {
  if (system === "packagist") return `${repo.owner}/${repo.name}`.toLowerCase();
  if (system === "npm" || system === "pypi" || system === "rubygems" || system === "nuget") return repo.name;
  return undefined;
}

/**
 * The release state of a surface whose own manifest names a package that no registry lists. "Not published" is a
 * statement about the repository, not about one name: it is made only when nothing else says the code is published.
 * The state stays unknown when the folder holds a manifest of a registry Lockstep does not read (a Swift package
 * with a package.json for its dev tooling), when the manifest is only dev tooling, when the registry lists a package
 * under the repository's own name that names this repository as its source (knocklabs/knock-php on Packagist, while
 * composer.json says knocklabs/knockphp), and when deps.dev ties a package to the repository or gives no answer.
 */
async function missingRelease(missing: ManifestHit & { ref: PackageRef }, repo: OrgSurface["repo"], files: ReadonlyArray<{ path: string }>, registry: RegistryClient): Promise<ReleaseState> {
  const named = `${missing.ref.system}:${missing.ref.name} (${missing.path}) is not on the registry`;
  const unread = files.find((file) => UNREAD_MANIFEST.test(file.path));
  if (unread) return { state: "unknown", why: `${named}, and ${unread.path} names a package for a registry Lockstep does not read` };
  if (missing.tooling) return { state: "unknown", why: `${named}, and ${missing.path} has no entry point and no runtime dependency: it reads as dev tooling, not the package` };
  const project = `${repo.host}/${repo.owner}/${repo.name}`;
  const alias = repositoryPackageName(missing.ref.system, repo);
  if (alias && alias.toLowerCase() !== missing.ref.name.toLowerCase()) {
    const aliasRef: PackageRef = { system: missing.ref.system, name: alias };
    const fact = await registry.lookupPackage(aliasRef);
    if (fact.status === "unknown") return { state: "unknown", why: `${named}, and the registry gave no answer for ${aliasRef.system}:${alias}` };
    if (fact.status === "published" && backPointerOf(fact, aliasRef, repo) === "match") return { state: "unknown", why: `${named}, but ${aliasRef.system}:${alias} is published and names ${repo.owner}/${repo.name} as its source` };
  }
  const tied = await registry.packagesOfRepo(repo);
  if (tied === undefined) return { state: "unknown", why: `${named}, and deps.dev gave no answer about the packages of ${project}` };
  if (tied.length) return { state: "unknown", why: `${named}, but deps.dev ties ${tied.slice(0, 3).map((row) => `${row.system}:${row.name}`).join(", ")}${tied.length > 3 ? ` and ${tied.length - 3} more` : ""} to ${project}` };
  return { state: "not-published", why: `${named}: every source answered not found, and deps.dev ties no package to ${project}` };
}

/** A published package whose manifest sits in `dir` or below it, other than at `dir` itself. */
function publishedBelow(hits: readonly ManifestHit[], facts: readonly RegistryFact[], dir: string): { system: string; name: string; path: string } | undefined {
  for (const hit of hits) {
    if (!hit.name || parentDir(hit.path) === dir || (dir && !hit.path.startsWith(`${dir}/`))) continue;
    const fact = facts.find((row) => row.ref.system === hit.system && row.ref.name.toLowerCase() === hit.name!.toLowerCase());
    if (fact?.status === "published") return { system: hit.system, name: hit.name, path: hit.path };
  }
  return undefined;
}

/**
 * The release state of a surface with no package manifest in its folder (FR-08): not published only when that is a
 * true statement, that is when deps.dev also ties no registry package to the repository. When deps.dev gives no
 * answer, or names a package, the state stays unknown.
 */
async function noManifestRelease(surfaceId: string, repo: OrgSurface["repo"], files: ReadonlyArray<{ path: string }>, registry: RegistryClient): Promise<ReleaseState> {
  const unread = files.find((file) => UNREAD_MANIFEST.test(file.path));
  if (unread) return { state: "unknown", why: `${unread.path} names a package for a registry Lockstep does not read` };
  const project = `${repo.host}/${repo.owner}/${repo.name}`;
  const tied = await registry.packagesOfRepo(repo);
  const here = `no package manifest in ${surfaceId}`;
  if (tied === undefined) return { state: "unknown", why: `${here}, and deps.dev gave no answer about the packages of ${project}` };
  if (!tied.length) return { state: "not-published", why: `${here}, and deps.dev ties no package to ${project}` };
  return { state: "unknown", why: `${here}, and deps.dev ties ${tied.slice(0, 3).map((ref) => `${ref.system}:${ref.name}`).join(", ")}${tied.length > 3 ? ` and ${tied.length - 3} more` : ""} to ${project}` };
}

/** Dependencies of cli and mcp surfaces on the org's own SDK packages, with the publish date of the lowest allowed version. */
async function attachDependencies(surfaces: OrgSurface[], hits: Map<string, ManifestHit[]>, registry: RegistryClient): Promise<void> {
  const sdkPackages = new Set(surfaces.filter((surface) => surface.kind === "sdk" && surface.package).map((surface) => `${surface.package!.system}:${surface.package!.name.toLowerCase()}`));
  for (const surface of surfaces) {
    if (surface.kind !== "cli" && surface.kind !== "mcp") continue;
    const dependencies: SurfaceDependency[] = [];
    for (const hit of hits.get(surface.id) ?? []) {
      for (const dependency of hit.dependencies) {
        if (!sdkPackages.has(`${dependency.system}:${dependency.name.toLowerCase()}`)) continue;
        const floor = rangeFloor(dependency.range);
        const version = floor ? await registry.lookupVersion({ system: dependency.system, name: dependency.name }, floor) : undefined;
        dependencies.push({ system: dependency.system, name: dependency.name, range: dependency.range, manifest: hit.path, ...(version?.publishedAt ? { pinnedPublishedAt: version.publishedAt } : {}) });
      }
    }
    if (dependencies.length) surface.dependencies = dependencies;
  }
}

/**
 * True when an error is a refusal by Lockstep's own rules, which a second run meets again: every runtime refusal
 * (its message starts with "refused: ") except a timeout, and a file over a read cap.
 */
function refusedByRule(error: unknown): boolean {
  if (error instanceof FileTooLarge) return true;
  if (error instanceof NetRefused) return error.code !== "timeout";
  return error instanceof Error && error.message.startsWith("refused: ");
}

/**
 * What a replay cannot see again, kept under a "run" key at the end of a live run and read back only offline: the
 * discovery as it ended, and the candidates the loop did not read to the end (a stop, a spent budget, the wall
 * clock, a repository that could not be read), each with the row it wrote. Counting reads cannot stand in for it:
 * a replay reads nothing from the network, and six readers at a time do not reach a budget in the same order twice.
 */
interface RecordedRun {
  discovery: Discovery;
  notRead: Array<{ skipped: Skipped; network?: true }>;
  stoppedBy?: RunLimits["stoppedBy"];
  detail?: string;
  restResetAt?: string;
  /** When the recorded run started. A replay states it as scannedAt, so ages in days match the live report. */
  scannedAt?: string;
}

function recordedRun(store: FactStore, key: StoreKey): RecordedRun | undefined {
  try {
    return store.get<RecordedRun>(key)?.value;
  } catch (error) {
    // A snapshot recorded before runs were kept replays as before: read everything it holds.
    if (error instanceof OfflineMiss) return undefined;
    throw error;
  }
}

/** The stop as the run's limits state it: the reset time, when GitHub gave one, is part of the detail. */
function runStop(error: unknown): StopState | undefined {
  const stop = stopOf(error);
  return stop ? { stoppedBy: stop.stoppedBy, detail: `${stop.detail}${stop.resetAt ? ` (resets ${stop.resetAt})` : ""}` } : undefined;
}

export async function buildInventory(input: OrgInput, ctx: RuntimeContext, options: OrgRunOptions): Promise<OrgInventory> {
  const started = Date.now();
  const store = options.store;
  const startedAt = ctx.now().toISOString();
  const authenticated = options.githubCredential !== undefined;
  const budget = discoveryBudget(authenticated, options.budget);
  const github = createGitHubReader(ctx, store, { ...(options.githubCredential ? { credential: options.githubCredential } : {}), maxCalls: budget.maxRestCalls });
  const meter = createRunMeter(budget.maxRawFetches);
  const registry = createRegistryClient(ctx, store, { meter });
  const resolution = await resolveLogins(input, ctx, options.also ?? [], { github, registry, store, ...(options.siteUrl ? { siteUrl: options.siteUrl } : {}) });
  const logins = resolution.logins;
  const orgTokens = orgTokensOf(logins, input.kind === "domain" ? [input.domain.split(".")[0]!] : input.kind === "org" ? [input.login] : []);
  // A replay ends where the recorded run ended: the recorded discovery, the same candidates left unread, no clock.
  // The key names the org only, not the token or the budget: a replay reproduces the recorded run whoever replays it.
  const runKey: StoreKey = { kind: "run", run: canonicalJson({ input, also: options.also ?? [], depth: options.depth }) };
  const recorded = store.offline ? recordedRun(store, runKey) : undefined;
  // A snapshot recorded before the run entry kept its start replays at the snapshot's own time, as before.
  const scannedAt = recorded?.scannedAt ?? startedAt;
  const notRead = recorded ? new Map(recorded.notRead.map((row) => [row.skipped.repo, row])) : undefined;
  const discovery = recorded?.discovery ?? (await discoverRepos(logins, github, budget, { now: ctx.now(), orgTokens, companyName: (name) => familyStem(name, undefined, orgTokens) === "" }));
  const stop: StopState = recorded ? { ...(recorded.stoppedBy ? { stoppedBy: recorded.stoppedBy } : {}), ...(recorded.detail ? { detail: recorded.detail } : {}) } : discovery.stoppedBy ? { stoppedBy: discovery.stoppedBy, detail: discovery.detail ?? "" } : {};
  const skipped: Skipped[] = [...discovery.skipped];
  /** Candidates this run did not read to the end, with the row it wrote: what a replay must leave out the same way. */
  const left: RecordedRun["notRead"] = [];
  const leave = (row: Skipped, network = false): void => {
    skipped.push(row);
    left.push({ skipped: row, ...(network ? { network: true as const } : {}) });
    if (network) networkErrors += 1;
  };
  const surfaces: OrgSurface[] = [];
  const specs: SpecRef[] = [];
  const hits = new Map<string, ManifestHit[]>();
  const queue = [...discovery.candidates];
  let networkErrors = 0;
  const deps = { ctx, store, github, registry, meter, probe: options.probe !== undefined };
  const worker = async (): Promise<void> => {
    for (let candidate = queue.shift(); candidate; candidate = queue.shift()) {
      const id = `${candidate.listing.owner}/${candidate.listing.name}`;
      const replayed = notRead?.get(id);
      if (replayed) {
        leave(replayed.skipped, replayed.network === true);
        continue;
      }
      if (!notRead && stop.stoppedBy) {
        leave({ repo: id, reason: "budget", detail: `not read: the run stopped (${stop.stoppedBy})` });
        continue;
      }
      if (!notRead && Date.now() - started > budget.wallMs) {
        stop.stoppedBy = "budget";
        stop.detail = `the ${budget.wallMs} ms wall budget ran out`;
        leave({ repo: id, reason: "budget", detail: `not read: ${stop.detail}` });
        continue;
      }
      try {
        const read = await readCandidate(candidate, logins, orgTokens, deps);
        surfaces.push(...read.surfaces);
        for (const [key, value] of read.hits) hits.set(key, value);
        if (read.spec) specs.push(read.spec);
        if (read.skipped) skipped.push(read.skipped);
      } catch (error) {
        if (error instanceof OfflineMiss) throw error;
        const stopped = runStop(error);
        if (stopped) {
          if (!stop.stoppedBy) Object.assign(stop, stopped);
          leave({ repo: id, reason: "budget", detail: `not read: ${stopped.detail}` });
          continue;
        }
        // One repository the readers could not read: listed with its error, and the other repositories are still read.
        const message = error instanceof Error ? error.message : String(error);
        if (refusedByRule(error)) leave({ repo: id, reason: "unreadable", detail: message });
        else leave({ repo: id, reason: "unreadable", detail: `${message} (a network error; a second run may read it)` }, true);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, options.concurrency ?? 6) }, worker));
  const restResetAt = recorded ? recorded.restResetAt : github.limits().resetAt;
  if (!store.offline) {
    const record: RecordedRun = { discovery, notRead: left, ...(stop.stoppedBy ? { stoppedBy: stop.stoppedBy } : {}), ...(stop.detail ? { detail: stop.detail } : {}), ...(restResetAt ? { restResetAt } : {}), scannedAt };
    store.put(runKey, record);
  }
  await attachDependencies(surfaces, hits, registry);
  const apis = groupFamilies(surfaces, specs, orgTokens, { name: logins[0] ?? "" });
  if (resolution.docsUrl) for (const family of apis) if (!family.docsUrl) family.docsUrl = resolution.docsUrl;
  const limits = runLimits({ github, meter, offline: store.offline, wallMs: store.offline ? 0 : Date.now() - started, ...(stop.stoppedBy ? { stoppedBy: stop.stoppedBy } : {}), ...(networkErrors ? { networkErrors } : {}), ...(restResetAt ? { restResetAt } : {}) });
  return {
    schema: "lockstep.inventory/v1",
    org: logins[0] ?? "",
    logins,
    input,
    via: resolution.via,
    scannedAt,
    apis,
    skipped: skipped.sort((a, b) => (a.repo.toLowerCase() < b.repo.toLowerCase() ? -1 : a.repo.toLowerCase() > b.repo.toLowerCase() ? 1 : a.reason < b.reason ? -1 : 1)),
    limits,
  };
}
