// PR 2's interface, copied from design-pr2.md 4.2 and 4.5, with bodies that find nothing. The only
// importer is src/read/inputs.ts. When PR 2's manifest stage is merged this file is deleted and
// inputs.ts imports src/read/dialects/fingerprint.js and src/read/manifests/index.js instead.

// ---- src/org/types.ts (only the member the views need)
export interface RepoRef {
  host: "github.com";
  owner: string;
  name: string;
  sha: string;
  defaultBranch: string;
}

// ---- src/org/github.ts
export interface TreeEntry {
  path: string;
  type: "blob" | "tree" | "commit";
  size?: number;
}

// ---- src/runtime/workspace.ts
export interface Checkout {
  repo: string;
  sha: string;
  dir: string;
  cached: boolean;
  bytes: number;
}

// ---- src/org/repo-view.ts
export interface RepoView {
  readonly repo: RepoRef;
  readonly mode: "remote" | "checkout";
  list(): Promise<TreeEntry[]>;
  /** undefined when the path does not exist. Throws when the file is larger than maxBytes (default 2 MiB). */
  read(path: string, options?: { maxBytes?: number }): Promise<string | undefined>;
  /** A link a person can open: https://github.com/<o>/<r>/blob/<sha>/<path>#L<line>. */
  link(path: string, line?: number): string;
  readonly truncated: boolean;
}

/** Stub: a view over a checkout that lists and reads nothing. */
export function checkoutRepoView(checkout: Checkout, repo: RepoRef): RepoView {
  void checkout;
  return {
    repo,
    mode: "checkout",
    list: async () => [],
    read: async () => undefined,
    link: (path, line) => `https://github.com/${repo.owner}/${repo.name}/blob/${repo.sha}/${path}${line ? `#L${line}` : ""}`,
    truncated: false,
  };
}

// ---- src/read/dialects/fingerprint.ts
export type GeneratorId =
  | "stainless"
  | "castiron"
  | "fern"
  | "speakeasy"
  | "openapi-generator"
  | "swagger-codegen"
  | "kiota"
  | "autorest"
  | "apimatic"
  | "liblab"
  | "sideko"
  | "konfig"
  | "oapi-codegen"
  | "go-swagger"
  | "ogen"
  | "hey-api"
  | "smithy"
  | "box-codegen"
  | "stone"
  | "in-house"
  | "none"
  | "unknown";

export interface MarkerHit {
  marker: string;
  path: string;
  line?: number;
  text?: string;
}

export interface GeneratorFingerprint {
  generator: GeneratorId;
  /** "certain": a marker file only that generator writes. "likely": header text in at least 3 source files. "none": nothing found. */
  confidence: "certain" | "likely" | "none";
  version?: string;
  markers: MarkerHit[];
  /** More than one generator in one repo (Pinecone, Square legacy): every one found, by directory. */
  also: Array<{ generator: GeneratorId; dir: string; markers: MarkerHit[] }>;
}

/** Stub: nothing found. */
export async function detectGenerator(view: RepoView): Promise<GeneratorFingerprint> {
  void view;
  return { generator: "none", confidence: "none", markers: [], also: [] };
}

// ---- src/read/manifests/types.ts and index.ts
export type ManifestKind = "stats" | "apimd" | "gen-lock" | "embedded-spec" | "readme-table" | "fern-reference" | "version-header";

export interface ManifestOperation {
  verb: string;
  path: string;
  operationId?: string;
  line?: number;
}

export interface Manifest {
  kind: ManifestKind;
  /** Path in the repo. */
  file: string;
  /** RepoView.link(file). */
  link: string;
  operations?: ManifestOperation[];
  /** A count the file states, when it lists no operations. */
  endpointCount?: number;
  /** openapi_spec_hash, docChecksum, specHash, descriptionHash. */
  specHash?: string;
  specUrl?: string;
  /** info.version of the spec the SDK was built from. */
  specVersion?: string;
  /** The API version the SDK targets, when it is a dated or numbered API version. */
  apiVersion?: string;
  generatorVersion?: string;
  /** Lines the values were read from, for evidence. */
  at: Record<string, number>;
}

/** Stub: no manifest read. */
export async function readManifests(view: RepoView, generator: GeneratorFingerprint): Promise<{ manifests: Manifest[]; failed: Array<{ kind: ManifestKind; path: string; error: string }> }> {
  void view;
  void generator;
  return { manifests: [], failed: [] };
}
