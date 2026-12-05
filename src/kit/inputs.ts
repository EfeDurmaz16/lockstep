/**
 * Generation inputs (design-pr3 3.12 and 4.18): the one place that builds the
 * options a kit is generated with. Every caller that generates a kit (generate,
 * verify, pr-check, upgrade, polish, the publish proof) resolves its inputs
 * here, so two of them cannot disagree on an option and drift.
 *
 * It reads, once each: the project file (resolveProject, never written), the
 * spec text, the kit's lock (a format 1 lock is migrated here, its notes kept
 * for the caller to print before anything is written), the release state
 * (src/kit/release.ts), the Lockstep action pin in the kit's CI workflow, and
 * the runtime contract and runtime source under the package root (runtime/**).
 * It writes nothing and reads no environment variable.
 */
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isTrustedLockstepActionPin, parseLockstepActionPin } from "../ci-workflow.js";
import { clientConfigOf, type ClientConfig } from "../client/plan.js";
import { generatorIdentity, type GeneratorIdentity } from "../generator-identity.js";
import { openApi } from "../graph/lower.js";
import type { ApiGraph } from "../graph/types.js";
import { LOCKFILE_NAME, lockedClientConfig, lockOfText, migrateLockV1, type LockV2 } from "../lock/v2.js";
import type { LockfileV1 } from "../lock/v1-types.js";
import type { McpServerConfig } from "../mcp-server.js";
import { projectLoadOptions, resolveProject, type ProjectConfig } from "../project.js";

export { projectLoadOptions };
import { DEFAULT_PYTHON_FLOOR } from "../python-floor.js";
import { contentDigest, specInfoVersion, type Digest } from "../source/document.js";
import { resolveStyle, type GenerateStyle, type McpMode } from "./options.js";
import { CHANGELOG_FILE, RELEASE_FILE, releaseOfTexts, type ReleaseState } from "./release.js";
import { loadRuntimePacks, type RuntimePacks } from "../emit/vendor.js";
import { packageRoot } from "../package-root.js";
import { loadKitRuntimeBundle, type KitRuntimeBundle } from "./agent-runtime.js";
import type { RecordingFile } from "../examples/types.js";
import type { ContractEvidenceFile } from "../kit-runtime/core/row.js";
import type { RendererOverrides } from "../surfaces/registry.js";
import { isRecord } from "../source/json.js";

export interface Invocation {
  cwd: string;
  /** Where the user typed the command, when a script runner moved the process (pnpm runs from the package root). Default `cwd`. */
  invoked?: string;
  /** Flags that change bytes. Everything else comes from the project file and the kit. */
  specOverride?: string;
  mcpMode?: McpMode;
  sanitizeIds?: boolean;
  pythonLie?: boolean;
  strict?: boolean;
  previousSpec?: string;
  version?: string;
  projectPath?: string;
  /** The spec text when the caller already holds it (a URL the CLI fetched before dispatch). Read from disk when absent. */
  specText?: string;
  /**
   * The renderer of a surface for this run, over the switch files (src/surfaces/<surface>/enabled.ts). The hidden
   * `generate --renderer <surface>=<legacy|contract>` flag; removed with the legacy renderers (stage x1-switch-cut).
   */
  renderers?: RendererOverrides;
  /**
   * The project the caller already resolved (the CLI's `--config` rule): used as it is, nothing is looked up.
   * `null`: generate with no project file whatever the working dir holds (the in-memory regenerations of
   * check, audit and the other harnesses). Absent: resolveProject from `cwd`.
   */
  project?: ProjectConfig | null;
}

export interface GenerationInputs {
  readonly spec: { readonly input: string; readonly text: string; readonly digest: Digest };
  /** `--previous`. `version`: the version the previous kit shipped under, when the caller knows it (else the newest changelog entry's). */
  readonly previousSpec?: { readonly input: string; readonly text: string; readonly version?: string };
  /** Read only. */
  readonly project: ProjectConfig | undefined;
  readonly client: ClientConfig;
  readonly lock: LockV2 | undefined;
  /** From a v1 migration. The caller prints them before it writes the lock. */
  readonly lockNotes: readonly string[];
  readonly release: ReleaseState;
  readonly pins: { readonly lockstepAction?: string };
  readonly options: {
    readonly sanitizeIds: boolean;
    readonly pythonFloor: string;
    readonly pythonLie: boolean;
    readonly style: Required<GenerateStyle>;
    readonly mcpServer?: McpServerConfig;
    readonly registries: { npm: boolean; pypi: boolean };
    readonly strict: boolean;
    /** True when the kit dir has no lockstep.yaml: the kit-root project file is part of the output. */
    readonly writeProjectFile: boolean;
    /**
     * The kit dir's own lockstep.yaml, when it has one. It is the user's file: nothing writes over it, and the
     * manifests bind its bytes as they are, so a second generate changes nothing and verify reads it as input.
     */
    readonly projectFileText?: string;
    /** The project's `naming.errors`: error class renames the SDKs apply. */
    readonly errorNames?: Readonly<Record<string, string>>;
    /** Per surface, the renderer this run uses in place of the switch file's (src/surfaces/registry.ts). Absent: the switch files. */
    readonly renderers?: RendererOverrides;
  };
  readonly generator: GeneratorIdentity;
  /** The runtime contract and the three runtime packs (runtime/**), read once here so generateKit stays pure (design-pr6 A5). */
  readonly runtimes: RuntimePacks;
  /**
   * The kit runtime bundle (src/kit/agent-runtime.ts), asked for only when a CLI or MCP contract renderer runs, so
   * a generation with the legacy renderers never reads or compiles it. It reads Lockstep's own package files, the
   * same bytes on every call. Optional only so the test compat inputs (test/helpers/compat.ts) still type; every
   * resolveInputs result has it.
   */
  readonly agentRuntime?: () => KitRuntimeBundle;
  /** The kit's examples/recordings.json, when it has one (design-pr7 4.3). */
  readonly recordings?: RecordingFile;
  /** The kit's .lockstep/contracts.json, when it has one: output-contract evidence per operation (design-pr7 4.7). */
  readonly contracts?: ContractEvidenceFile;
}

export const PROJECT_FILE = "lockstep.yaml";
/**
 * The kit runtime bundle of this Lockstep package. One function for every set of inputs, so two resolutions of
 * the same kit compare equal; loadKitRuntimeBundle compiles at most once per process.
 */
const packageKitRuntime = (): KitRuntimeBundle => loadKitRuntimeBundle(packageRoot());

/** Kit paths of the two evidence files a generation reads (src/surfaces/layout.ts names them for the renderers). */
export const RECORDINGS_FILE = "examples/recordings.json";
export const CONTRACTS_FILE = ".lockstep/contracts.json";

/**
 * examples/recordings.json, read minimally: the schema and the entries. Stage d1 owns the full parser
 * (src/examples/recordings.ts). A file that is not a recordings file stops the generation and names itself.
 */
export function readRecordingsText(text: string): RecordingFile {
  const value = parseEvidence(text, RECORDINGS_FILE);
  if (value.schema !== "lockstep.recordings/1" || typeof value.graph !== "string" || !isRecord(value.entries)) {
    throw new Error(`${RECORDINGS_FILE} is not a lockstep.recordings/1 file. Delete it or record it again with lockstep parity --record.`);
  }
  return value as unknown as RecordingFile;
}

/** .lockstep/contracts.json, read minimally (design-pr7 4.7). */
export function readContractsText(text: string): ContractEvidenceFile {
  const value = parseEvidence(text, CONTRACTS_FILE);
  if (value.schema !== "lockstep.contracts/1" || typeof value.graph !== "string" || !isRecord(value.operations)) {
    throw new Error(`${CONTRACTS_FILE} is not a lockstep.contracts/1 file. Delete it to generate without output-contract evidence.`);
  }
  return value as unknown as ContractEvidenceFile;
}

function parseEvidence(text: string, file: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(value)) throw new Error(`${file} is not a JSON object`);
  return value;
}
/** The names a kit stores its spec copy under (the generate rule). */
const STORED_SPECS = ["openapi.yaml", "schema.graphql"] as const;

/** The graph of a spec text, through openApi for both dialects (SDL enters through graphqlGraphOf, cut C3). */
function graphOfText(input: string, text: string, project: ProjectConfig | undefined, graphqlName: string | undefined): ApiGraph {
  return openApi(input, { text, ...projectLoadOptions(project), ...(graphqlName ? { graphqlName } : {}) }).graph;
}

/**
 * The parts of a kit folder generation reads, for a caller that holds the kit in memory (pr-check reads it from
 * a repository). readKitSources reads them from a folder; the stored spec copy only when a v1 lock asks for it.
 */
export interface KitSources {
  readonly lock?: string;
  readonly changelog?: string;
  readonly release?: string;
  /** ci/lockstep.yml, for the Lockstep action pin. */
  readonly workflow?: string;
  /** The kit's own lockstep.yaml, when it has one. */
  readonly projectFile?: string;
  /** examples/recordings.json, when the kit has one. */
  readonly recordings?: string;
  /** .lockstep/contracts.json, when the kit has one. */
  readonly contracts?: string;
  /** The kit's stored spec copy (openapi.yaml or schema.graphql), read when a v1 lock is migrated. */
  storedSpec?(): { path: string; text: string } | undefined;
}

function textIn(dir: string, rel: string): string | undefined {
  const path = join(dir, rel);
  if (!existsSync(path)) return undefined;
  try {
    return lstatSync(path).isFile() ? readFileSync(path, "utf8") : undefined;
  } catch {
    return undefined;
  }
}

/** A kit folder's generation sources, each read once. A folder that does not exist is a kit with none. */
export function readKitSources(kitDir: string): KitSources {
  const kit = resolve(kitDir);
  const lockPath = join(kit, LOCKFILE_NAME);
  const lock = existsSync(lockPath) ? readFileSync(lockPath, "utf8") : undefined;
  const release = existsSync(join(kit, RELEASE_FILE)) ? readFileSync(join(kit, RELEASE_FILE), "utf8") : undefined;
  const changelogPath = join(kit, CHANGELOG_FILE);
  // release.json is the authority when it exists; the changelog is then not read.
  const changelog = release === undefined && existsSync(changelogPath) ? readFileSync(changelogPath, "utf8") : undefined;
  const workflow = textIn(kit, join("ci", "lockstep.yml"));
  const projectFile = textIn(kit, PROJECT_FILE);
  const recordings = textIn(kit, RECORDINGS_FILE);
  const contracts = textIn(kit, CONTRACTS_FILE);
  return {
    ...(recordings !== undefined ? { recordings } : {}),
    ...(contracts !== undefined ? { contracts } : {}),
    ...(lock !== undefined ? { lock } : {}),
    ...(changelog !== undefined ? { changelog } : {}),
    ...(release !== undefined ? { release } : {}),
    ...(workflow !== undefined ? { workflow } : {}),
    ...(projectFile !== undefined ? { projectFile } : {}),
    storedSpec: () => {
      const path = STORED_SPECS.map((name) => join(kit, name)).find((candidate) => existsSync(candidate));
      return path ? { path, text: readFileSync(path, "utf8") } : undefined;
    },
  };
}

/**
 * The graph a v1 lock was written from: the kit's stored spec copy. When the kit
 * has none, or it cannot be read on its own (a sibling file it refers to is not
 * in the kit), the current spec, with a note: a polished doc of an operation
 * that changed in the same step is then carried one cycle (design-pr3 11, risk 5).
 */
function migrationGraph(sources: KitSources, spec: GenerationInputs["spec"], project: ProjectConfig | undefined, graphqlName: string | undefined, notes: string[]): ApiGraph {
  const stored = sources.storedSpec?.();
  if (stored) {
    try {
      return graphOfText(stored.path, stored.text, project, graphqlName);
    } catch (error) {
      notes.push(`the kit's stored spec copy ${stored.path} could not be read (${error instanceof Error ? error.message : String(error)}); the v1 lock is migrated against the current spec`);
    }
  } else {
    notes.push(`the kit has no stored spec copy (${STORED_SPECS.join(" or ")}); the v1 lock is migrated against the current spec`);
  }
  return graphOfText(spec.input, spec.text, project, graphqlName);
}

/**
 * The inputs of an in-memory regeneration of a view the caller already holds (check, audit, the docs run and
 * the other harnesses): resolveInputs over no kit folder and no project file, with no spec text, so the kit
 * holds no source copy and no project file. The product defaults apply, as they do for `lockstep generate`.
 * `held` is a lock the caller holds in memory (polish's prose diff), read by readHeldLock against the view's
 * graph.
 */
export function viewInputs(
  invocation: Pick<Invocation, "mcpMode" | "sanitizeIds" | "pythonLie" | "strict" | "project"> = {},
  held?: { lock?: LockV2 | LockfileV1; graph: () => ApiGraph },
): GenerationInputs {
  const base = inputsOf({}, { cwd: ".", project: null, specOverride: "spec", specText: "", ...invocation });
  if (!held?.lock) return base;
  const { client, lock } = readHeldLock(base.client, held.lock, held.graph);
  return { ...base, client, ...(lock ? { lock } : {}) };
}

/**
 * A kit's lock as a generation reads it (design-pr3 decisions 1 and 4): the client config takes the style the
 * lock implies, and a format 1 lock is migrated against `graph()` with its notes. The one place the lock rules
 * apply, for resolveInputs, viewInputs and the test compat inputs.
 */
export function readHeldLock(config: ClientConfig, held: LockV2 | LockfileV1 | undefined, graph: () => ApiGraph): { client: ClientConfig; lock?: LockV2; notes: string[] } {
  const client = lockedClientConfig(config, held);
  if (held?.format !== 1) return { client, ...(held ? { lock: held } : {}), notes: [] };
  const migrated = migrateLockV1(held, graph(), client);
  return { client, lock: migrated.lock, notes: migrated.notes };
}

/** The only options builder. Reads the project file, the spec, the lock (migrating v1), release state and the action pin. */
export function resolveInputs(kitDir: string, invocation: Invocation): GenerationInputs {
  return inputsOf(readKitSources(kitDir), invocation);
}

/** resolveInputs over a kit's sources already in memory: the same rules, so an in-memory kit cannot drift from a folder. */
export function inputsOf(sources: KitSources, invocation: Invocation): GenerationInputs {
  const project = invocation.project === undefined
    ? resolveProject(invocation.cwd, invocation.invoked ?? invocation.cwd, invocation.projectPath)
    : invocation.project ?? undefined;
  const input = invocation.specOverride ?? project?.spec;
  if (!input) throw new Error("Need an OpenAPI file or GraphQL SDL, or api.spec in lockstep.yaml.");
  const text = invocation.specText ?? readFileSync(input, "utf8");
  const spec = { input, text, digest: contentDigest(text) };

  let previousSpec: GenerationInputs["previousSpec"];
  if (invocation.previousSpec !== undefined) {
    const path = resolve(invocation.cwd, invocation.previousSpec);
    if (!existsSync(path)) {
      throw new Error(`${invocation.previousSpec} not found. --previous takes the earlier OpenAPI or GraphQL file, for the changelog entry and migration guide.`);
    }
    previousSpec = { input: path, text: readFileSync(path, "utf8") };
  }

  const read = releaseOfTexts({ release: sources.release, changelog: sources.changelog }, project, specInfoVersion(input, text));
  // An explicit version outranks every source; with release.json the kit's version is the file's. A version the
  // kit takes anyway (pr-check and the publish proof name the one the kit shipped under) is no override, so the
  // callers that name it and generate, which does not, hold one input.
  const explicit = invocation.version !== undefined && invocation.version !== read.state.version ? invocation.version : undefined;
  const version = explicit ?? (read.from === "release.json" ? read.state.version : undefined);
  const release: ReleaseState = explicit ? { ...read.state, version: explicit } : read.state;

  const found: { lock?: LockV2; v1?: LockfileV1 } = sources.lock !== undefined ? lockOfText(sources.lock) : {};
  // A spec named on the command line names itself; only the project's spec takes the project's GraphQL name.
  const graphqlName = invocation.specOverride ? undefined : project?.name;
  const lockNotes: string[] = [];
  // A kit with a lock keeps the style its lock implies (design-pr3 decision 4); a v1 lock is migrated.
  const { client, lock, notes } = readHeldLock(clientConfigOf(project, {
    ...(invocation.mcpMode ? { mcpMode: invocation.mcpMode } : {}),
    ...(version ? { version } : {}),
  }), found.lock ?? found.v1, () => migrationGraph(sources, spec, project, graphqlName, lockNotes));
  lockNotes.push(...notes);

  const committedPin = sources.workflow !== undefined ? parseLockstepActionPin(sources.workflow) : undefined;
  // Only a pin to the Lockstep action repository is kept; regeneration writes the default over any other.
  const lockstepAction = committedPin && isTrustedLockstepActionPin(committedPin) ? committedPin : undefined;
  const errorNames = project?.naming?.errors;
  return {
    spec,
    ...(previousSpec ? { previousSpec } : {}),
    project,
    client,
    lock,
    lockNotes,
    release,
    pins: lockstepAction ? { lockstepAction } : {},
    options: {
      sanitizeIds: invocation.sanitizeIds ?? true,
      pythonFloor: project?.pythonFloor ?? DEFAULT_PYTHON_FLOOR,
      pythonLie: invocation.pythonLie ?? false,
      style: resolveStyle(project?.style),
      // The project's `mcp:` block, with `api.tokenEnv` as the credential name unless the block sets one.
      ...(project ? { mcpServer: { ...project.mcp, tokenEnv: project.mcp?.tokenEnv ?? project.tokenEnv } } : {}),
      registries: { npm: Boolean(project?.publish?.npm?.name), pypi: Boolean(project?.publish?.pypi?.distribution) },
      strict: invocation.strict ?? false,
      writeProjectFile: sources.projectFile === undefined,
      ...(sources.projectFile !== undefined ? { projectFileText: sources.projectFile } : {}),
      ...(errorNames && Object.keys(errorNames).length ? { errorNames: { ...errorNames } } : {}),
      ...(invocation.renderers && Object.keys(invocation.renderers).length ? { renderers: { ...invocation.renderers } } : {}),
    },
    generator: generatorIdentity(lockstepAction),
    runtimes: loadRuntimePacks(packageRoot()),
    agentRuntime: packageKitRuntime,
    ...(sources.recordings !== undefined ? { recordings: readRecordingsText(sources.recordings) } : {}),
    ...(sources.contracts !== undefined ? { contracts: readContractsText(sources.contracts) } : {}),
  };
}
