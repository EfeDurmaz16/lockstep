/**
 * Generation inputs (design-pr3 3.12 and 4.18): the one place that builds the
 * options a kit is generated with. Every caller that generates a kit (generate,
 * verify, pr-check, upgrade, polish, the publish proof) resolves its inputs
 * here, so two of them cannot disagree on an option and drift.
 *
 * It reads, once each: the project file (resolveProject, never written), the
 * spec text, the kit's lock (a format 1 lock is migrated here, its notes kept
 * for the caller to print before anything is written), the release state
 * (src/kit/release.ts), and the Lockstep action pin in the kit's CI workflow.
 * It writes nothing and reads no environment variable.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readLockstepActionPin } from "../ci-workflow.js";
import { clientConfigOf, type ClientConfig } from "../client/plan.js";
import { generatorIdentity, type GeneratorIdentity } from "../generator-identity.js";
import { graphFromLegacyIr } from "../graph/from-legacy.js";
import { CanonicalHasher } from "../graph/hash.js";
import { openApi } from "../graph/lower.js";
import type { ApiGraph } from "../graph/types.js";
import { parseGraphql } from "../graphql.js";
import { migrateLockV1, readLockFile, type LockV2 } from "../lock/v2.js";
import type { McpServerConfig } from "../mcp-server.js";
import { resolveProject, type ProjectConfig } from "../project.js";
import { DEFAULT_PYTHON_FLOOR } from "../python-floor.js";
import { contentDigest, parseSpecText, sniffDialect, type Digest } from "../source/document.js";
import { asString, isRecord } from "../source/json.js";
import { loadApi } from "../source/load.js";
import { parseYaml } from "../source/yaml.js";
import { resolveStyle, type GenerateStyle, type McpMode } from "./options.js";
import { readRelease, type ReleaseState } from "./release.js";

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
}

export interface GenerationInputs {
  readonly spec: { readonly input: string; readonly text: string; readonly digest: Digest };
  readonly previousSpec?: { readonly input: string; readonly text: string };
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
  };
  readonly generator: GeneratorIdentity;
}

const PROJECT_FILE = "lockstep.yaml";
/** The names a kit stores its spec copy under (the generate rule). */
const STORED_SPECS = ["openapi.yaml", "schema.graphql"] as const;

/**
 * `info.version` as the graph reads it (a string, else 0.0.0), without parsing
 * a large YAML document twice: the top-level `info:` block is parsed alone when
 * it is written in block style. GraphQL SDL has no version (0.0.0, as
 * parseGraphql gives it).
 */
function specVersionOf(input: string, text: string): string {
  if (sniffDialect(input, text) === "graphql") return "0.0.0";
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("{")) {
    const head = /^info:[ \t]*(?:#.*)?$/m.exec(text);
    if (head) {
      const rest = text.slice(head.index + head[0].length).split("\n").slice(1);
      const end = rest.findIndex((line) => line.trim() !== "" && !/^[ \t]/.test(line) && !line.trimStart().startsWith("#"));
      const block = parseYaml(`info:\n${(end < 0 ? rest : rest.slice(0, end)).join("\n")}`) as unknown;
      if (isRecord(block) && isRecord(block.info)) return asString(block.info.version, "0.0.0");
    }
  }
  const root = parseSpecText(text);
  return isRecord(root) && isRecord(root.info) ? asString(root.info.version, "0.0.0") : "0.0.0";
}

/**
 * The graph of a spec text: openApi for OpenAPI and Swagger, parseGraphql through graphFromLegacyIr for SDL (cut C3).
 * The project's `hints: off` reaches the lowerer, so a unit's contract digest is taken on the graph generation reads.
 */
function graphOfText(input: string, text: string, project: ProjectConfig | undefined, graphqlName: string | undefined): ApiGraph {
  if (sniffDialect(input, text) === "graphql") {
    const doc = loadApi(input, { text });
    return graphFromLegacyIr(parseGraphql(input, text, graphqlName ? { name: graphqlName } : undefined), { dialect: "graphql", digest: doc.digest, inputBytes: doc.inputBytes, files: doc.files });
  }
  return openApi(input, {
    text,
    ...(project?.overlay ? { overlay: project.overlay } : {}),
    ...(project?.webhookSignature ? { webhookSignature: project.webhookSignature } : {}),
    ...(project?.hints !== undefined ? { readOwnerHints: project.hints } : {}),
  }).graph;
}

/**
 * The graph a v1 lock was written from: the kit's stored spec copy. When the kit
 * has none, or it cannot be read on its own (a sibling file it refers to is not
 * in the kit), the current spec, with a note: a polished doc of an operation
 * that changed in the same step is then carried one cycle (design-pr3 11, risk 5).
 */
function migrationGraph(kitDir: string, spec: GenerationInputs["spec"], project: ProjectConfig | undefined, graphqlName: string | undefined, notes: string[]): ApiGraph {
  const stored = STORED_SPECS.map((name) => join(kitDir, name)).find((path) => existsSync(path));
  if (stored) {
    try {
      return graphOfText(stored, readFileSync(stored, "utf8"), project, graphqlName);
    } catch (error) {
      notes.push(`the kit's stored spec copy ${stored} could not be read (${error instanceof Error ? error.message : String(error)}); the v1 lock is migrated against the current spec`);
    }
  } else {
    notes.push(`the kit has no stored spec copy (${STORED_SPECS.join(" or ")}); the v1 lock is migrated against the current spec`);
  }
  return graphOfText(spec.input, spec.text, project, graphqlName);
}

/** The only options builder. Reads the project file, the spec, the lock (migrating v1), release state and the action pin. */
export function resolveInputs(kitDir: string, invocation: Invocation): GenerationInputs {
  const kit = resolve(kitDir);
  const project = resolveProject(invocation.cwd, invocation.invoked ?? invocation.cwd, invocation.projectPath);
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

  const read = readRelease(kit, project, specVersionOf(input, text));
  // An explicit version flag outranks every source; with release.json the kit's version is the file's.
  const version = invocation.version ?? (read.from === "release.json" ? read.state.version : undefined);
  const release: ReleaseState = invocation.version ? { ...read.state, version: invocation.version } : read.state;
  const client = clientConfigOf(project, {
    ...(invocation.mcpMode ? { mcpMode: invocation.mcpMode } : {}),
    ...(version ? { version } : {}),
  });

  // A spec named on the command line names itself; only the project's spec takes the project's GraphQL name.
  const graphqlName = invocation.specOverride ? undefined : project?.name;
  const found = readLockFile(kit);
  const lockNotes: string[] = [];
  let lock = found.lock;
  if (found.v1) {
    const graph = migrationGraph(kit, spec, project, graphqlName, lockNotes);
    const migrated = migrateLockV1(found.v1, graph, client);
    lock = migrated.lock;
    lockNotes.push(...migrated.notes);
  }

  const lockstepAction = readLockstepActionPin(kit);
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
      writeProjectFile: !existsSync(join(kit, PROJECT_FILE)),
    },
    generator: generatorIdentity(lockstepAction),
  };
}

/**
 * Canonical JSON of the inputs without the spec text, for `verify` to say which
 * input differs. Texts count by digest. Where files sit on this machine (the
 * spec path, the project file path, the output folder) does not count; of the
 * project only what reaches the graph and is not already in the client config
 * or the options does (the overlay, the webhook signature, the GraphQL name).
 * Migration notes are derived, not inputs.
 */
export function inputsFingerprint(inputs: GenerationInputs): Digest {
  const project = inputs.project;
  return new CanonicalHasher().update({
    spec: inputs.spec.digest,
    previousSpec: inputs.previousSpec ? contentDigest(inputs.previousSpec.text) : null,
    project: project ? { overlay: project.overlay ?? null, webhookSignature: project.webhookSignature ?? null, name: project.name ?? null } : null,
    client: inputs.client,
    lock: inputs.lock ?? null,
    release: inputs.release,
    pins: inputs.pins,
    options: inputs.options,
    generator: inputs.generator,
  }).digest();
}
