import { type ApiIR, type Operation, type OperationKind, type Resource } from "../ir.js";
import type { ExampleHints } from "../example-synth.js";
import { generatorIdentity } from "../generator-identity.js";
import { graphOfView } from "../graph/legacy.js";
import { kitIdentity, versionOf } from "../client/identity.js";
import type { McpServerConfig } from "../mcp-server.js";
import type { PublishConfig } from "../project.js";
import { DEFAULT_PYTHON_FLOOR } from "../python-floor.js";
import type { NamingOverlay } from "../client/names/overlay.js";
import { lockedClientConfig, migrateLockV1, type LockV2 } from "../lock/v2.js";
import type { LockfileV1 } from "../lock/v1-types.js";
import { contentDigest } from "../source/document.js";
import { resolveStyle, type McpMode, type GenerateStyle } from "../kit/options.js";
import type { GenerationInputs } from "../kit/inputs.js";
import { generateKit, kitFiles } from "../kit/generate.js";
import { parseChangelog, RELEASE_SCHEMA } from "../kit/release.js";
import { PAGER_DEPRECATED, PAGER_PRIMARY, aliasIdent, apiNameParts, authOf, camelToSnake, credentialNames, declaredRegistries, groupSurfaceEntries, isPageable, kitSourceName, nsPagerName, opKey, orderOperations } from "./shared.js";

// Re-exported for the importers of their old home: the emitters import them from shared.ts, so plan.ts is no cycle's middle.
export { PAGER_DEPRECATED, PAGER_PRIMARY, aliasIdent, apiNameParts, authOf, camelToSnake, credentialNames, declaredRegistries, groupSurfaceEntries, isPageable, kitSourceName, nsPagerName, opKey, orderOperations };
import type { PlannerSettings } from "../client/plan.js";
import { generationClientConfig } from "../client/plan.js";
import type { LedgerRow } from "../client/ledger.js";
import { legacyNames, legacyNamesOfKit } from "./adapter.js";

export interface GenerateOptions {
  publish?: PublishConfig;
  pythonLie?: boolean;
  sanitizeIds?: boolean;
  pythonFloor?: string;
  specText?: string;
  naming?: NamingOverlay;
  style?: GenerateStyle;
  /** The kit's lock. A format 1 lock is migrated in memory (nothing is written). */
  lockfile?: LockV2 | LockfileV1;
  /** Default `code`: search plus execute. `classic` emits one tool definition per modeled operation. */
  mcpMode?: McpMode;
  /** `api.tokenEnv` from lockstep.yaml: the variable the generated Python SDK reads its credential from. */
  tokenEnv?: string;
  /** Settings for the runnable MCP server (`mcp-server.ts`), from the project's `mcp:` block. */
  mcpServer?: McpServerConfig;
  /** Spec examples for documented values. Read from `specText` when absent. */
  exampleHints?: ExampleHints;
  /** The previous spec: CHANGELOG.md gets a diff entry and MIGRATION.md a guide. */
  previous?: { api: ApiIR; specText?: string; version?: string };
  /** The kit's existing CHANGELOG.md, kept below the new entry. */
  changelogHistory?: string;
  /**
   * Registries the project declared. Absent, it is read from `publish.npm.name`
   * and `publish.pypi.distribution`. A regeneration that fills `publish` from a
   * release manifest passes the kit's own declaration here instead.
   */
  registries?: { npm: boolean; pypi: boolean };
  /** Lockstep action pin committed in the kit's ci/lockstep.yml. Kept like lockstep.lock. */
  lockstepAction?: string;
  /** Full CHANGELOG.md text. A changelog is history, which the IR cannot derive; `lockstep bump` writes it and generate carries it. */
  changelog?: string;
  /**
   * Planner settings beyond the compat defaults (flat names, owner hints off). The generate command sets the
   * product defaults here: nested resources and owner hints (design-pr3 decision 2 and 4).
   */
  client?: PlannerSettings;
}

/** The async Python client class of the kit a legacy view generates: a lookup in its identity. */
export function asyncClientClassName(api: ApiIR): string {
  return kitIdentity(graphOfView(api)).clientClass.pythonAsync;
}

/** The client class of the kit a legacy view generates: a lookup in the identity planned from the view's graph. */
export function clientClassName(api: ApiIR): string {
  return kitIdentity(graphOfView(api)).clientClass.ts;
}

export interface SurfaceOperationPlan {
  readonly operationId: string;
  readonly method: string;
  readonly path: string;
  readonly kind: OperationKind;
  readonly sourceResource: string;
  readonly raw: { readonly ts: string; readonly py: string };
  readonly requestBody?: { readonly required: boolean; readonly nullable: boolean };
  readonly semantic: {
    readonly ts: { readonly resource: string; readonly method: string; readonly resourceClass: string };
    readonly py: {
      readonly resource: string;
      readonly method: string;
      readonly resourceClass: string;
      readonly asyncResourceClass: string;
      readonly inputs: PythonSemanticInputPlan;
    };
  };
  readonly cli: { readonly resource: string; readonly command: string };
  readonly mcp: { readonly resource: string; readonly verb: string };
  readonly docs: { readonly resource: string; readonly method: string };
}

export interface PythonSemanticFieldPlan {
  readonly wire: string;
  readonly name: string;
  readonly required: boolean;
}

export interface PythonSemanticInputPlan {
  readonly path: readonly PythonSemanticFieldPlan[];
  readonly body?:
    | { readonly kind: "fields"; readonly fields: readonly PythonSemanticFieldPlan[]; readonly required: boolean; readonly optional: boolean; readonly extraBody?: "extra_body"; readonly nullableBody?: "body"; readonly bodySelector?: { readonly name: "body"; readonly accepts: readonly ("object" | "json_null")[] } }
    | { readonly kind: "value"; readonly name: "body"; readonly required: boolean; readonly optional: boolean; readonly nullableBody?: "body" };
  readonly query: readonly PythonSemanticFieldPlan[];
  readonly headers: readonly PythonSemanticFieldPlan[];
  readonly cookies: readonly PythonSemanticFieldPlan[];
}

/**
 * One namespace of the resource tree. `client.inboxes.threads.emails` is three
 * of these: each parent exposes its children as accessors, and a namespace
 * that only holds children (`terminal` in `terminal.readers`) still gets a class.
 */
export interface SurfaceNamespacePlan {
  /** camelCase chain from the client down. */
  readonly path: readonly string[];
  readonly hasOperations: boolean;
  readonly ts: { readonly resource: string; readonly accessor: string; readonly resourceClass: string };
  readonly py: { readonly resource: string; readonly accessor: string; readonly resourceClass: string; readonly asyncResourceClass: string };
  /** Children, by their `ts.resource`. */
  readonly children: readonly string[];
}

export interface SurfacePlan {
  readonly version: 1;
  readonly operations: readonly SurfaceOperationPlan[];
  /** Present when at least one resource nests under another. */
  readonly namespaces?: readonly SurfaceNamespacePlan[];
}

function freezeSurfaceValue<T>(value: T): T {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value as Record<string, unknown>)) freezeSurfaceValue(child);
  return Object.freeze(value);
}

/** Recover the exact plan that produced an already-generated kit. */
export function surfacePlanFromFiles(api: ApiIR, files: Record<string, string>): SurfacePlan {
  const text = files["surface-manifest.json"];
  if (!text) return legacyNamesOfKit(api, files).surface;
  const parsed = JSON.parse(text) as Partial<SurfacePlan>;
  if (parsed.version !== 1 || !Array.isArray(parsed.operations)) {
    throw new Error("surface-manifest.json is not a Lockstep surface plan");
  }
  return freezeSurfaceValue(parsed as SurfacePlan);
}

export interface GenerateResult {
  files: Record<string, string>;
  /** Things the operator should know about the generated kit, printed by `generate`. */
  notices?: string[];
  /** The model's capability ledger: what each target keeps, degrades or omits (design-pr3 4.15). */
  ledger?: readonly LedgerRow[];
}

/**
 * The published version of the kit a legacy view generates, as its identity decides it (src/client/identity.ts
 * versionOf): an override when npm and Python can both carry it, else the spec's own version when they can, else 0.1.0.
 */
export function kitVersion(api: ApiIR, override?: string): string {
  return versionOf(api.version, override);
}


/**
 * The legacy entry point, kept for the test helpers (test/helpers/compat.ts) until PR 7: a thin wrapper over
 * generateKit. The options become generation inputs with the compat defaults (flat names, owner hints off), the
 * view is the one the emitters read, and the kit comes back in memory. Nothing is read or written.
 */
export function generateSurfaces(api: ApiIR, options: GenerateOptions = {}): GenerateResult {
  const graph = graphOfView(api);
  const kit = generateKit(graph, generationInputsOf(api, options, graph), {
    view: api,
    ...(options.previous ? { previous: options.previous.api } : {}),
  });
  const files = kitFiles(kit);
  const notices = kit.notices;
  return { files, ...(notices.length ? { notices: [...notices] } : {}), ledger: kit.ledger };
}

/**
 * GenerateOptions as generation inputs, with no file read: what generateSurfaces' callers used to hand it, with the
 * compat defaults (flat names, owner hints off). For the legacy entry points and their tests only; every product
 * caller resolves its inputs with resolveInputs (src/kit/inputs.ts).
 */
export function generationInputsOf(api: ApiIR, options: GenerateOptions = {}, graph = graphOfView(api)): GenerationInputs {
  const client = lockedClientConfig(generationClientConfig(options), options.lockfile);
  const lock = options.lockfile?.format === 1 ? migrateLockV1(options.lockfile, graph, client).lock : options.lockfile;
  const text = options.specText ?? "";
  const history = options.changelogHistory ?? options.changelog;
  const parsed = history?.trim() ? parseChangelog(history) : { entries: [] };
  const errors = options.naming?.errors;
  return {
    spec: { input: kitSourceName(api), text, digest: contentDigest(text) },
    ...(options.previous ? { previousSpec: { input: "previous", text: options.previous.specText ?? "", ...(options.previous.version ? { version: options.previous.version } : {}) } } : {}),
    project: undefined,
    client,
    lock,
    lockNotes: [],
    release: { schema: RELEASE_SCHEMA, version: versionOf(api.version, options.publish?.version), ...parsed },
    pins: options.lockstepAction ? { lockstepAction: options.lockstepAction } : {},
    options: {
      sanitizeIds: options.sanitizeIds !== false,
      pythonFloor: options.pythonFloor ?? DEFAULT_PYTHON_FLOOR,
      pythonLie: Boolean(options.pythonLie),
      style: resolveStyle(options.style),
      ...(options.mcpServer ? { mcpServer: options.mcpServer } : {}),
      registries: declaredRegistries(options),
      strict: false,
      writeProjectFile: true,
      ...(errors && Object.keys(errors).length ? { errorNames: { ...errors } } : {}),
    },
    generator: generatorIdentity(options.lockstepAction),
  };
}

/**
 * The length of `JSON.stringify(value, null, 2)` without building the string, or a number above `limit`
 * as soon as the count passes it. Follows JSON.stringify: undefined, functions and symbols are left out of
 * objects and are `null` in arrays; a non-finite number is `null`.
 */
export function prettyJsonLength(value: unknown, limit: number): number {
  const textLengths = new Map<string, number>();
  const textLength = (text: string): number => {
    let known = textLengths.get(text);
    if (known === undefined) {
      known = JSON.stringify(text).length;
      if (text.length < 256) textLengths.set(text, known);
    }
    return known;
  };
  const skipped = (item: unknown): boolean => item === undefined || typeof item === "function" || typeof item === "symbol";
  let total = 0;
  const visit = (item: unknown, depth: number): void => {
    if (total > limit) return;
    if (item === null) total += 4;
    else if (typeof item === "string") total += textLength(item);
    else if (typeof item === "number") total += Number.isFinite(item) ? JSON.stringify(item).length : 4;
    else if (typeof item === "boolean") total += item ? 4 : 5;
    else if (Array.isArray(item)) {
      if (!item.length) {
        total += 2;
        return;
      }
      // "[", then per item a newline and indent, commas between, then a newline, the indent and "]".
      total += 3 + 2 * depth + item.length * (1 + 2 * (depth + 1)) + (item.length - 1);
      for (const entry of item) {
        if (skipped(entry)) total += 4;
        else visit(entry, depth + 1);
      }
    } else if (typeof item === "object") {
      const entries = Object.entries(item as Record<string, unknown>).filter(([, entry]) => !skipped(entry));
      if (!entries.length) {
        total += 2;
        return;
      }
      total += 3 + 2 * depth + entries.length * (1 + 2 * (depth + 1) + 2) + (entries.length - 1);
      for (const [key, entry] of entries) {
        total += textLength(key);
        visit(entry, depth + 1);
      }
    }
  };
  visit(value, 0);
  return total;
}

export function operationByKind(resource: Resource, kind: Operation["kind"]): Operation | undefined {
  return resource.operations.find((op) => op.kind === kind);
}

export interface GeneratedMethodPath {
  operationId: string;
  method: string;
  path: string;
  resource: string;
  name: string;
  kind: Operation["kind"];
}

export function generatedMethodPaths(api: ApiIR, lang: "js" | "py" = "js", naming?: NamingOverlay): GeneratedMethodPath[] {
  return legacyNames(api, naming ? { naming } : {}).surface.operations.map((row) => ({
    operationId: row.operationId,
    method: row.method,
    path: row.path,
    resource: lang === "py" ? row.semantic.py.resource : row.semantic.ts.resource,
    name: lang === "py" ? row.semantic.py.method : row.semantic.ts.method,
    kind: row.kind,
  }));
}
