/**
 * The org inventory: what a company ships for developers, read from public data only. Every type here
 * is a statement that can be checked by opening a link; none of them carries a judgment.
 *
 * Kind and provenance follow the labeling definitions in design-pr2.md section 4.3, the same text as
 * bench/data/labels/wire/org/README.md.
 */
import type { Manifest } from "../read/manifests/types.js";
import type { GeneratorFingerprint } from "../read/dialects/fingerprint.js";
import type { RegistryFact } from "./registry.js";

export type OrgInput =
  | { kind: "org"; login: string }
  | { kind: "domain"; domain: string }
  | { kind: "package"; system: PackageSystem; name: string }
  | { kind: "docs"; url: string };

export type PackageSystem = "npm" | "pypi" | "go" | "maven" | "rubygems" | "nuget" | "packagist";
export const PACKAGE_SYSTEMS: readonly PackageSystem[] = ["npm", "pypi", "go", "maven", "rubygems", "nuget", "packagist"];
export interface PackageRef {
  system: PackageSystem;
  name: string;
}

export type SurfaceKind = "sdk" | "cli" | "mcp";
export type RepoKind = SurfaceKind | "spec" | "docs" | "other";
export type Provenance = "first-party" | "vendor-generated" | "community" | "deprecated" | "archived";

/** Lower-case ids. Not an exported union on purpose (design decision 10: AR-08 counts language-id types). */
export const ORG_LANGUAGES: readonly string[] = ["typescript", "javascript", "python", "go", "java", "kotlin", "csharp", "php", "ruby", "swift", "rust", "dart", "other"];

export interface RepoRef {
  host: "github.com";
  owner: string;
  name: string;
  sha: string;
  defaultBranch: string;
}

/** One reason a kind, language or provenance was chosen. `file` is a repo path or a link; `text` the line read. */
export interface ClassEvidence {
  rule: string;
  file?: string;
  line?: number;
  text?: string;
}

/** The release state labels of bench/data/labels/wire/fleet/release-state.json. The facts stage fills it. */
export interface ReleaseState {
  state: "released-no-code-since" | "unreleased-code-changes" | "not-published" | "unknown";
  version?: string;
  publishedAt?: string;
  tag?: string;
  codeCommitsSince?: number;
  docOnlyCommitsSince?: number;
  /** Date of the oldest code commit after the tag (release-lag shows it when it is 90 days old or more). Added by O3. */
  oldestCodeCommitAt?: string;
  /**
   * Set when the history after the tag is longer than one walk lists (COMMITS_SINCE_LIMIT): the counts are of the
   * newest this many commits, so they are lower bounds, and oldestCodeCommitAt is the oldest of those listed.
   */
  commitsListed?: number;
  /**
   * A tag named only by the version ("v1.2.0", "1.2.0") in a repository that publishes more than one package: it is not
   * taken as this package's release, because it may be another package's. No commits are counted then.
   */
  tagSkipped?: string;
  compareLink?: string;
  why: string;
}

/**
 * What a package version names as its source repository, and what a reader who is not signed in gets there
 * (dead-package-pointer). Filled by the inventory for the default version and the newest prerelease, only when
 * the pointer names a GitHub repository other than the surface's own. Added by O3.
 */
export interface PackagePointer {
  package: PackageRef;
  version: string;
  publishedAt?: string;
  /** The repository URL as the registry states it. */
  url: string;
  /** "owner/name" read from url. */
  repo: string;
  /** HEAD <githubWeb>/<owner>/<name> with no credential. 0 when no answer. */
  pageStatus: number;
  /** git ls-remote found the repository. */
  resolves: boolean;
  registryLink: string;
}

/** A dependency of a cli or mcp surface, kept for surface-pins-old-sdk. Added by O3. */
export interface SurfaceDependency {
  system: PackageSystem;
  name: string;
  range: string;
  /** The manifest path the range was read from. */
  manifest: string;
  /** Publish date of the range's lowest version, when the registry states it. */
  pinnedPublishedAt?: string;
}

export interface OrgSurface {
  /** "<owner>/<repo>" or "<owner>/<repo>#<dir>" for a package inside a monorepo. */
  id: string;
  kind: SurfaceKind;
  /** One of ORG_LANGUAGES. */
  language: string;
  repo: RepoRef;
  /** "" for the repo root. */
  dir: string;
  /** Primary published package, when one was found and its registry points back at this repo. */
  /** `versionFile` is the file declaredVersion was read from, when it is not `manifest`. */
  package?: PackageRef & { version?: string; manifest: string; declaredVersion?: string; versionFile?: string };
  otherPackages: PackageRef[];
  generator: GeneratorFingerprint;
  provenance: Provenance;
  /** Why kind, language and provenance were chosen. Shown in the report. */
  because: ClassEvidence[];
  archived: boolean;
  pushedAt: string;
  description: string;
  manifests: Manifest[];
  registry?: RegistryFact;
  release?: ReleaseState;
  /** Answer-key files that could not be read (never facts; written as "not compared"). Added by O3. */
  manifestFailures?: Array<{ kind: string; path: string; error: string }>;
  /** Package pointers to another GitHub repository (dead-package-pointer). Added by O3. */
  pointers?: PackagePointer[];
  /** Dependencies of a cli or mcp surface on another surface's package (surface-pins-old-sdk). Added by O3. */
  dependencies?: SurfaceDependency[];
  /** A release tool that owns the manifest version (release-please, semantic-release), with the file that says so. Added by O3. */
  releaseManagedBy?: { tool: string; file: string };
  /** https://api.<domain> origins the README names, for the probe's base URL. Added by O3. */
  readmeApiOrigins?: string[];
}

export interface SpecRef {
  repo?: RepoRef;
  path?: string;
  url?: string;
  title?: string;
  version?: string;
  operations?: number;
  sha256?: string;
  /** servers[0].url (OpenAPI 3) or scheme, host and basePath (Swagger 2). Added by O3. */
  baseUrl?: string;
  /** GET paths with at most one path hole, at most 100, for the probe. Added by O3. */
  getPaths?: string[];
}

export interface ApiFamily {
  /** "" for the only family of an org; else the stem ("esign", "postmark"). */
  id: string;
  name: string;
  specs: SpecRef[];
  docsUrl?: string;
  surfaces: OrgSurface[];
}

export type SkipReason = "fork" | "not-a-surface" | "budget" | "tree-truncated" | "empty-repo" | "unreadable";
export interface Skipped {
  repo: string;
  reason: SkipReason;
  detail?: string;
}

export interface RunLimits {
  restCalls: number;
  restRemaining?: number;
  restResetAt?: string;
  rawFetches: number;
  registryCalls: number;
  /** git network operations: partial clones, ls-remote, fetches for history. */
  gitFetches: number;
  clones: number;
  wallMs: number;
  offline: boolean;
  complete: boolean;
  stoppedBy?: "rate-limit" | "budget" | "network";
  /** Repositories a network error kept out of this report while the run went on; a second run may read them. */
  networkErrors?: number;
}

/** The value as a plain object, or an empty one: for reading JSON answers field by field. */
export function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** A trimmed, non-empty string, or undefined. */
export function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** "a/b/c.json" -> "a/b"; "c.json" -> "". */
export function parentDir(path: string): string {
  return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
}

/** Counters shared by the readers of one run. RunLimits is built from it at the end. */
export interface RunMeter {
  rawFetches: number;
  registryCalls: number;
  gitFetches: number;
  clones: number;
  /** When set, a raw read past this count throws BudgetSpent("raw"). */
  maxRawFetches?: number;
}

export function createRunMeter(maxRawFetches?: number): RunMeter {
  return { rawFetches: 0, registryCalls: 0, gitFetches: 0, clones: 0, ...(maxRawFetches !== undefined ? { maxRawFetches } : {}) };
}

/** A budget this run set for itself ran out. Distinct from RateLimited, which is the service saying no. */
export class BudgetSpent extends Error {
  readonly what: "rest" | "raw" | "candidates" | "wall";
  constructor(what: BudgetSpent["what"], message: string) {
    super(message);
    this.name = "BudgetSpent";
    this.what = what;
  }
}

export interface OrgInventory {
  schema: "lockstep.inventory/v1";
  /** Display name: the first login. */
  org: string;
  logins: string[];
  input: OrgInput;
  /** How each login was found (the report header shows it). Added by O3. */
  via?: Array<{ login: string; how: string; url?: string }>;
  scannedAt: string;
  apis: ApiFamily[];
  /** Repos looked at and left out, with the reason. A repo that was not looked at because of the budget is here too. */
  skipped: Skipped[];
  limits: RunLimits;
}

// The probe types of design-pr2.md 4.7, here so the facts stage compiles before probe.ts exists.
// probe.ts re-exports them; DEFAULT_PROBE_BUDGET and the functions live there.

export interface ProbeBudget {
  maxRequests: number;
  minIntervalMs: number;
  timeoutMs: number;
  maxBodyBytes: number;
}

export interface ProbeRoute {
  operationKey: string;
  path: string;
  calledBy: string[];
  source: "spec" | "manifest" | "docs" | "sdk-read";
  /** Where the route is written down (an answer-key line, a spec, a docs page), for the fact's second link. Added by O3. */
  listedAt?: string;
}

export interface ProbeObservation {
  operationKey: string;
  url: string;
  status: number;
  /** Copied from the route. Added by O3. */
  calledBy?: string[];
  listedAt?: string;
  outcome: "public" | "auth-required" | "not-found" | "deprecated" | "error" | "other";
  signal?: "deprecation-header" | "sunset-header" | "link-rel" | "body-text";
  text?: string;
  replacement?: string;
  exchange: { requestHeaders: Record<string, string>; responseHeaders: Record<string, string>; bodyExcerpt: string };
}

export interface ProbeResult {
  baseUrl: string;
  baseUrlFrom: string;
  sent: number;
  skipped: number;
  observations: ProbeObservation[];
  stoppedBy?: "budget" | "network" | "blocked";
}

/** Listing fields of one repository, as GitHub states them. */
export interface RepoListing {
  owner: string;
  name: string;
  description: string;
  language: string | null;
  topics: string[];
  archived: boolean;
  fork: boolean;
  disabled: boolean;
  sizeKb: number;
  pushedAt: string;
  defaultBranch: string;
  homepage: string;
  stars: number;
  license?: string;
}

export interface TreeEntry {
  path: string;
  type: "blob" | "tree" | "commit";
  size?: number;
}

/**
 * The github.com page of a repository ("owner/name", or owner and name) or of a login. Links and store keys name
 * github.com whatever endpoint the run reads from, so a replay and a report read the same address.
 */
export function githubPage(ownerOrSlug: string, name?: string): string {
  return `https://github.com/${name === undefined ? ownerOrSlug : `${ownerOrSlug}/${name}`}`;
}
