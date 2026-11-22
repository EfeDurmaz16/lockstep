import { type ApiIR, type Operation, type OperationKind, type Resource } from "../ir.js";
import { generateGoKit } from "../go/emit.js";
import { generateAdapterPy, generateAdapterTs } from "../adapter.js";
import { parsePythonFloor, pythonRequires } from "../python-floor.js";
import { parseLockstepActionPin, renderReleaseWorkflow } from "../ci-workflow.js";
import { generatorIdentity } from "../generator-identity.js";
import { renderCanonicalNpmScript } from "../canonical-npm.js";
import { packageArtifactFiles, packageNamesOf } from "../package-artifacts.js";
import { buildMcpServerPlan, generateMcpDoc, generateMcpServer, generateMcpServerBin, mcpServerBinName, type McpServerConfig } from "../mcp-server.js";
import { renderArtifactManifest, renderReleaseManifest } from "../release-artifacts.js";
import type { ExampleHints } from "../example-synth.js";
import { graphOfView, viewExampleHints } from "../graph/legacy.js";
import { kitIdentity, versionOf } from "../client/identity.js";
import type { PublishConfig } from "../project.js";
import { tsSdkModuleFiles } from "../ts-sdk-modules.js";
import type { NamingOverlay } from "../client/names/overlay.js";
import { buildLockfile, formatLockfile, LOCKFILE_NAME, operationUnitKey, type Lockfile, recordAliases } from "../lockfile.js";
import { flatIdent } from "../client/names/solve.js";
import { MCP_CLASSIC_MAX, type McpMode, type GenerateStyle } from "../kit/options.js";
import { PAGER_DEPRECATED, PAGER_PRIMARY, aliasIdent, apiNameParts, authOf, camelToSnake, credentialNames, declaredRegistries, groupSurfaceEntries, isPageable, kitSourceName, nsPagerName, opKey, orderOperations } from "./shared.js";

// Re-exported for the importers of their old home: the emitters import them from shared.ts, so plan.ts is no cycle's middle.
export { PAGER_DEPRECATED, PAGER_PRIMARY, aliasIdent, apiNameParts, authOf, camelToSnake, credentialNames, declaredRegistries, groupSurfaceEntries, isPageable, kitSourceName, nsPagerName, opKey, orderOperations };
import { TS_MODULE_MARK, tsSdkBrand, stripTsModuleMarks } from "./ts.js";
import { generateTsSdkMarked } from "./ts-runtime.js";
import { generatePySdk } from "./py.js";
import { generateCli } from "./cli.js";
import { generateMcp, mcpServerAuthSchemes, mcpOperationSeeds, generateClassicMcp } from "./mcp-code.js";
import { generateQuickstarts, kitDocFiles } from "./docs.js";
import { generateWebhooksTs, generateWebhooksPy } from "./webhooks.js";
import { bind, type EmittedSymbols } from "../client/bind.js";
import type { PlannerSettings } from "../client/plan.js";
import type { LedgerRow } from "../client/ledger.js";
import { legacyMember, legacyNames, legacyNamesOfKit } from "./adapter.js";

export interface GenerateOptions {
  publish?: PublishConfig;
  pythonLie?: boolean;
  sanitizeIds?: boolean;
  pythonFloor?: string;
  specText?: string;
  naming?: NamingOverlay;
  style?: GenerateStyle;
  lockfile?: Lockfile;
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

function applyErrorNames(source: string, errors: Record<string, string>): string {
  let out = source;
  for (const [from, to] of Object.entries(errors)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(from) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(to)) continue;
    out = out.split(from).join(to);
  }
  return out;
}

/** Round trips the declared scheme so a regenerate from the kit keeps the verifier. */
function kitWebhooksBlock(api: ApiIR): string {
  const signature = api.webhooks?.signature;
  if (!signature) return "";
  const rows = [
    `    algorithm: ${signature.algorithm}`,
    `    header: ${JSON.stringify(signature.header)}`,
    `    timestampHeader: ${JSON.stringify(signature.timestampHeader)}`,
    ...(signature.prefix ? [`    prefix: ${JSON.stringify(signature.prefix)}`] : []),
    `    signedPayload: ${JSON.stringify(signature.signedPayload)}`,
    `    toleranceSeconds: ${signature.toleranceSeconds}`,
    `    secretEnv: ${signature.secretEnv}`,
  ];
  return `
# Inbound deliveries. The secret comes from the environment named below.
webhooks:
  signature:
${rows.join("\n")}
`;
}

/** The declared registry names only: a name the release manifest fills in for a regeneration is not a declaration. */
function declaredPublish(options: GenerateOptions | undefined): PublishConfig | undefined {
  const registries = declaredRegistries(options);
  const publish = options?.publish;
  return {
    ...(registries.npm && publish?.npm?.name ? { npm: { name: publish.npm.name } } : {}),
    ...(registries.pypi && publish?.pypi?.distribution ? { pypi: { distribution: publish.pypi.distribution } } : {}),
  };
}

/** The registry names a project declared, so the kit's own lockstep.yaml keeps them and a regeneration reads them back. */
function kitPublishBlock(publish: PublishConfig | undefined): string {
  const npm = publish?.npm?.name;
  const pypi = publish?.pypi?.distribution;
  if (!npm && !pypi) return "";
  return [
    "publish:",
    ...(npm ? ["  npm:", `    name: ${JSON.stringify(npm)}`] : []),
    ...(pypi ? ["  pypi:", `    distribution: ${JSON.stringify(pypi)}`] : []),
    "",
  ].join("\n");
}

function generateKitProject(api: ApiIR, floor: string, mode: McpMode, credentialEnv: string, publish?: PublishConfig): string {
  const auth = authOf(api).kind !== "none";
  const sourceName = kitSourceName(api);
  return `# ${api.name} kit. You own this folder.
${auth ? "# Token comes from the environment named in api.tokenEnv. Do not commit it.\n" : ""}

name: ${JSON.stringify(api.name)}

api:
  spec: ./${sourceName}
${auth ? `  tokenEnv: ${credentialEnv}\n` : ""}

generate:
  out: .
${mode === "classic" ? "  mcp: classic\n" : ""}
python:
  floor: ${JSON.stringify(floor)}
${kitPublishBlock(publish)}${kitWebhooksBlock(api)}
# Names are yours. The generator reads only this file.
# naming:
#   resources:
#     customers: customers
#   methods:
#     "GET /v1/customers/{id}": retrieve
#   errors:
#     NotFoundError: ResourceNotFound
`;
}

/** The spec description as a single-line package.json summary: first sentence,
 *  whitespace collapsed, capped. Empty when the spec gives none (never invented). */
function packageDescription(api: ApiIR): string | undefined {
  const raw = api.description?.replace(/\s+/g, " ").trim();
  if (!raw) return undefined;
  const sentence = raw.split(/(?<=\.)\s/)[0] ?? raw;
  return sentence.length > 160 ? `${sentence.slice(0, 157)}...` : sentence;
}

/**
 * The published version of the kit a legacy view generates, as its identity decides it (src/client/identity.ts
 * versionOf): an override when npm and Python can both carry it, else the spec's own version when they can, else 0.1.0.
 */
export function kitVersion(api: ApiIR, override?: string): string {
  return versionOf(api.version, override);
}


/** The tsconfig a consumer needs to typecheck the kit as-is: the surfaces import
 *  each other by ".ts" path, so allowImportingTsExtensions is required. The rest
 *  mirrors the options the compile gate uses, so `tsc -p tsconfig.json` agrees. */
function generateTsConfig(): string {
  return `${JSON.stringify(
    {
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "Bundler",
        allowImportingTsExtensions: true,
        lib: ["ES2022", "DOM", "DOM.Iterable"],
        skipLibCheck: true,
      },
      include: ["*.ts", "sdk/**/*.ts"],
    },
    null,
    2,
  )}\n`;
}

export function generateSurfaces(api: ApiIR, options?: GenerateOptions): GenerateResult {
  for (const op of api.resources.flatMap((resource) => resource.operations)) {
    if (op.stream && op.method === "get" && op.body) {
      throw new Error(`GET SSE operation ${op.id} cannot declare a request body`);
    }
  }
  const mode: McpMode = options?.mcpMode ?? "code";
  if (mode === "classic" && api.source.operationCount > MCP_CLASSIC_MAX) {
    throw new Error(
      `classic MCP mode refuses ${api.source.operationCount} operations: the cap is ${MCP_CLASSIC_MAX} tools. Use code mode, which is the default, for an API this size.`,
    );
  }
  const pythonFloor = parsePythonFloor(options?.pythonFloor).text;
  // Planned once: every emitter below looks its names, identity and page strategy up in this model.
  const planned = legacyNames(api, options);
  const identity = planned.model.identity;
  const emitted: EmittedSymbols[] = [];
  const lock = buildLockfile(api, { naming: options?.naming, lockfile: options?.lockfile });
  // The written lock pins the model's canonical names and the surfaces' final aliases, so a regeneration that
  // migrates this lock pins what this kit ships, nested chains included.
  for (const [key, { op }] of planned.ops) {
    const unit = lock.units[operationUnitKey(op.method, op.path, op.id)];
    const contract = planned.model.operations.get(key);
    if (!unit || !contract || contract.graphql) continue;
    const method = contract.canonical.full.split(".").at(-1) ?? "";
    if (!method || !contract.resource.length) continue;
    const { resourcePath: _drop, ...rest } = unit;
    lock.units[operationUnitKey(op.method, op.path, op.id)] = {
      ...rest,
      resource: flatIdent(contract.resource),
      ...(contract.resource.length > 1 ? { resourcePath: [...contract.resource] } : {}),
      method,
    };
  }
  recordAliases(lock, api, (_resource, op, lang) => legacyMember(planned, op, lang === "js" ? "ts" : "python").method);
  const surfacePlan = planned.surface;
  const errorNames = options?.naming?.errors;
  // Read once: the TSDoc examples and the docs share these hints (the projection of the view's graph).
  const hints = options?.exampleHints ?? viewExampleHints(api, options?.specText);
  let sdkMarked = generateTsSdkMarked(api, planned, options?.style, lock, tsSdkBrand(identity), hints, emitted);
  const pyOut = generatePySdk(api, options?.pythonLie, planned, pythonFloor, options?.style, lock, emitted);
  let sdkPy = pyOut.singleFile;
  let pyModules = pyOut.modules;
  if (errorNames) {
    sdkMarked = applyErrorNames(sdkMarked, errorNames);
    sdkPy = applyErrorNames(sdkPy, errorNames);
    pyModules = Object.fromEntries(Object.entries(pyModules).map(([file, text]) => [file, applyErrorNames(text, errorNames)]));
  }
  // One emitter, two layouts: sdk.ts is the modules joined, sdk/ is the modules apart.
  const sdkTs = stripTsModuleMarks(sdkMarked);
  const sdkModules = tsSdkModuleFiles(sdkMarked, TS_MODULE_MARK);
  const version = identity.version;
  const resolvedNames = packageNamesOf(identity);
  const cli = generateCli(api, planned, resolvedNames.npmBin, version, emitted);
  const cliTs = cli.cliTs;
  const mcpTs = mode === "classic" ? generateClassicMcp(api, planned) : generateMcp(api, planned);
  const mcpPlan = buildMcpServerPlan(api, mcpOperationSeeds(api, planned), {
    config: options?.mcpServer,
    version,
    authSchemes: mcpServerAuthSchemes(api),
    bin: mcpServerBinName(resolvedNames.npmBin),
    kit: identity,
  });
  // The MCP server's tool table, for bind: one tool per operation.
  emitted.push({
    target: "mcp",
    operations: mcpPlan.operations.flatMap((row) => {
      const key = planned.routes.get(`${row.method.toUpperCase()} ${row.path} ${row.operationId}`);
      return key ? [{ key, path: [row.tool] }] : [];
    }),
  });
  const mcpServerTs = generateMcpServer(mcpPlan, identity.clientClass.ts);
  const webhooksTs = api.webhooks?.events.length ? generateWebhooksTs(api, planned) : undefined;
  const webhooksPy = api.webhooks?.events.length ? generateWebhooksPy(api, planned, pythonFloor) : undefined;
  const artifacts = packageArtifactFiles(
    api,
    { sdkTs, sdkPy, pyModules, cliTs, mcpTs, mcpServerTs, sdkModules, ...(webhooksTs ? { webhooksTs } : {}), ...(webhooksPy ? { webhooksPy } : {}) },
    {
      publish: options?.publish,
      names: resolvedNames,
      version,
      pythonRequires: pythonRequires(parsePythonFloor(pythonFloor)),
      description: packageDescription(api),
    },
  );
  const goKit = generateGoKit(api, {
    planned,
    version,
    product: identity.clientClass.ts.replace(/Client$/, "") || api.name,
    repository: options?.publish?.repository,
  });
  emitted.push(goKit.emitted);
  const files: Record<string, string> = {
    "sdk.ts": sdkTs,
    ...sdkModules,
    "sdk.py": sdkPy,
    "tsconfig.json": generateTsConfig(),
    ...goKit.files,
    "cli.ts": cliTs,
    "CLI.md": cli.reference,
    "mcp.ts": mcpTs,
    "mcp-server.ts": mcpServerTs,
    [`bin/${mcpServerBinName(resolvedNames.npmBin)}.mjs`]: generateMcpServerBin(),
    "MCP.md": generateMcpDoc(mcpPlan, { npm: resolvedNames.npm, bin: mcpServerBinName(resolvedNames.npmBin) }),
    ...(api.webhooks?.events.length
      ? { "webhooks.ts": webhooksTs ?? "", "webhooks.py": webhooksPy ?? "" }
      : {}),
    "adapter.ts": generateAdapterTs(api),
    "adapter.py": generateAdapterPy(api),
    ...generateQuickstarts(api, options?.publish, planned),
    ...artifacts,
    "surface-manifest.json": `${JSON.stringify({ version: surfacePlan.version, operations: surfacePlan.operations, ...(surfacePlan.namespaces ? { namespaces: surfacePlan.namespaces } : {}) }, null, 2)}\n`,
    "ci/lockstep.yml": renderReleaseWorkflow({
      publish: options?.publish ?? {},
      names: resolvedNames,
      version,
      pythonFloor,
      source: kitSourceName(api),
      lockstepAction: options?.lockstepAction,
      auth: authOf(api).kind !== "none",
    }),
    "ci/canonicalize-npm.mjs": renderCanonicalNpmScript(),
    [LOCKFILE_NAME]: formatLockfile(lock),
  };
  if (options?.specText !== undefined) {
    files[kitSourceName(api)] = options.specText.endsWith("\n") ? options.specText : `${options.specText}\n`;
    files["lockstep.yaml"] = generateKitProject(api, pythonFloor, mode, identity.credentialEnv, declaredPublish(options));
  }
  try {
    // The length is counted before any string is built: the legacy view of a Stripe-sized spec is more
    // than 1 GB of JSON, and building it ran generate out of memory (design-pr3 G4.7, AR-01).
    const length = prettyJsonLength(api, MAX_STRING_LENGTH);
    if (length > MAX_STRING_LENGTH) throw new RangeError("Invalid string length");
    if (length < 1_500_000) files["ir.json"] = JSON.stringify(api, null, 2);
    else files["ir.skipped.txt"] = `ir.json omitted (${length} bytes)\n`;
  } catch (error) {
    files["ir.skipped.txt"] = `ir.json omitted: ${error instanceof Error ? error.message : String(error)}\n`;
  }
  Object.assign(files, kitDocFiles(api, { planned, mode, names: resolvedNames, version, pythonFloor, options: hints ? { ...options, exampleHints: hints } : options }, emitted));
  // Every emitter's own account of what it wrote, against the model: a missing or different name fails here,
  // before any file leaves this function (design-pr3 4.16).
  bind(planned.model, emitted);
  // The release manifest binds exact archive paths. The artifact manifest then
  // binds every generated byte except itself, avoiding a recursive hash.
  files["artifact-manifest.json"] = "";
  files["release-manifest.json"] = "";
  files["release-manifest.json"] = renderReleaseManifest(api, files, resolvedNames, version);
  files["artifact-manifest.json"] = renderArtifactManifest(api, files, generatorIdentity(parseLockstepActionPin(files["ci/lockstep.yml"] ?? "")));
  return { files, ...(mcpPlan.notices.length ? { notices: mcpPlan.notices } : {}), ledger: planned.model.ledger };
}

/** V8's longest string (String::kMaxLength on 64-bit): JSON.stringify throws "Invalid string length" past it. */
const MAX_STRING_LENGTH = 2 ** 29 - 24;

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
