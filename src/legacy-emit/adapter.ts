/**
 * The adapter (design-pr3 1 and 5.3 M1.5): the ClientModel projected into the
 * shapes the legacy emitters read today. The model decides every name; this
 * file only looks them up and arranges them, so no legacy emitter keeps a
 * decider of its own once stage m1-switch points it here.
 *
 *   adapterSurfacePlan      the SurfacePlan the emitters and surface-manifest.json read
 *   adapterMember           resourceAliasMaps, surfaceNs, aliasName
 *   adapterMethodIds        methodIds, methodId
 *   adapterRawPagers        pagerMethodId
 *   adapterNamespacePager   nsPagerName (`paginate`, `paginate<Alias>`)
 *   adapterFieldNames       the semantic parameter, keyword, Go field, CLI flag and MCP property names
 *   adapterRawPathParams    uniqueParamNames on the raw methods' path parameters
 *   adapterGo               the Go service and method generateGoKit writes, the name change impact prints
 *   adapterCli              cliNames and FlagNames
 *   adapterMcpTool          buildMcpServerPlan's tool names; adapterClassicTool: classicToolName
 *   adapterDocsAnchor       the docs anchor of an operation
 *   adapterIdentity         every brand string a surface prints: the product, the one env prefix, the one
 *                           credential and base URL names, packages, bins, client classes, the version, the
 *                           Go package and module, and the MCP server's names
 *   adapterPageable         isPageable; adapterPage: the page strategy
 *   adapterExamples         the example value set; adapterGoldenPath and legacyGoldenPath: the quickstart order
 *
 * Pure: no module state, no file, no environment. It imports src/client and is
 * never imported by it. Lookups are keyed by the graph's OperationKey; a
 * legacy operation built by toLegacyIr carries its key (adapterKey).
 *
 * Python keeps the path parameters in declared order in the SurfacePlan, as
 * the legacy SDK lists them, so kits stay byte-identical; the contract lists
 * them in URL order (design-pr3 4.10), which only the CLI reads positionally.
 */
import { graphOfView, legacyOperationKey } from "../graph/legacy.js";
import { componentTypeId } from "../graph/schema.js";
import { indexGraph } from "../graph/index.js";
import { declaredPathWires, sentMedia } from "../graph/resolve.js";
import type { ApiGraph, GraphIndex, OperationNode } from "../graph/types.js";
import { IDEMPOTENCY_HEADER, type ApiIR, type AuthRequirement, type AuthScheme, type Operation, type Resource } from "../ir.js";
import { lockedClientConfig, lockOfText, migrateLockV1, type LockV2 } from "../lock/v2.js";
import type { LockfileV1 } from "../lock/v1-types.js";
import { surfaceOperationKeys } from "../surface/manifest.js";
import { generationClientConfig, legacyResources, planClient, type ClientConfig, type GenerationSettings } from "../client/plan.js";
import type { OperationKey } from "../match/key.js";
import type { ClientModel, ExampleValues, OperationContract, PageStrategy, TargetSymbol, WireField } from "../client/model.js";
import { childAccessor, namespaceOf, type MemberTarget } from "../client/names/collisions.js";
import { goTypeStem, rawMethodIds, rawPagerIds, rawPathParamNames, resourceClassNames, type RawPagers, type ResourceClassNames } from "../client/names/legacy.js";
import { flatIdent } from "../client/names/solve.js";
import { resourceNodes } from "../client/resources.js";
import type { TargetId } from "../client/targets/registry.js";
import type {
  PythonSemanticFieldPlan,
  PythonSemanticInputPlan,
  SurfaceNamespacePlan,
  SurfaceOperationPlan,
  SurfacePlan,
} from "./plan.js";

/* ------------------------------------------------------------------------
 * Keys and contracts.
 * --------------------------------------------------------------------- */

/** The graph key of a legacy operation. Throws for an operation toLegacyIr did not build. */
export function adapterKey(op: Operation): OperationKey {
  const key = legacyOperationKey(op);
  if (!key) throw new Error(`adapter: ${op.method.toUpperCase()} ${op.path} was not built by toLegacyIr, so it has no graph key`);
  return key;
}

/** The contract of one operation. Throws when the model does not hold it. */
export function adapterContract(model: ClientModel, key: OperationKey): OperationContract {
  const contract = model.operations.get(key);
  if (!contract) throw new Error(`adapter: the client model has no operation ${key}`);
  return contract;
}

function symbolOf(model: ClientModel, key: OperationKey, target: TargetId): TargetSymbol | undefined {
  return adapterContract(model, key).names[target];
}

function requiredSymbol(model: ClientModel, key: OperationKey, target: TargetId): TargetSymbol {
  const found = symbolOf(model, key, target);
  if (!found) throw new Error(`adapter: ${key} has no ${target} name`);
  return found;
}

/* ------------------------------------------------------------------------
 * Names per target.
 * --------------------------------------------------------------------- */

export interface AdapterMember {
  /** The flat namespace the SDK keys the resource class on: surfaceNs. */
  readonly namespace: string;
  /** The method member: resourceAliasMaps. */
  readonly method: string;
  /** The chain from the client: `[namespace, method]` when flat, one accessor per segment when nested. */
  readonly path: readonly string[];
}

/** The TypeScript or Python resource namespace and method of an operation. */
export function adapterMember(model: ClientModel, key: OperationKey, target: MemberTarget): AdapterMember {
  const symbol = requiredSymbol(model, key, target);
  return { namespace: symbol.namespace ?? symbol.path[0] ?? "", method: symbol.name, path: symbol.path };
}

/** methodIds: the raw client method per operation, keyed by OperationKey. */
export function adapterMethodIds(model: ClientModel, target: MemberTarget): ReadonlyMap<OperationKey, string> {
  return rawMethodIds(model, target);
}

/** pagerMethodId: the raw primary and deprecated pagers of every paged operation. */
export function adapterRawPagers(model: ClientModel, target: MemberTarget): ReadonlyMap<OperationKey, RawPagers> {
  return rawPagerIds(model, target);
}

/**
 * uniqueParamNames on a raw method: the path parameter names in declared order. TypeScript's equal the contract's;
 * Python's raw methods keep the identifier of the wire name where the semantic method snake-cases it.
 */
export function adapterRawPathParams(graph: ApiGraph, key: OperationKey, target: MemberTarget, sanitize = true): readonly { wire: string; name: string }[] {
  const node = graph.operations.get(key);
  if (!node) throw new Error(`adapter: the graph has no operation ${key}`);
  const wires = declaredPathWires(node);
  const names = rawPathParamNames(wires, target, sanitize);
  return wires.map((wire, at) => ({ wire, name: names[at]! }));
}

/** nsPagerName: the namespace pager (`paginate`, `paginate<Alias>`, Go `<Method>AutoPaging`, CLI `--all`). */
export function adapterNamespacePager(model: ClientModel, key: OperationKey, target: TargetId): string | undefined {
  return adapterContract(model, key).page?.symbols[target]?.name;
}

/** The parameter, keyword, flag or tool property name of every field of an operation on one target, by WireField id. */
export function adapterFieldNames(model: ClientModel, key: OperationKey, target: TargetId): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const field of adapterContract(model, key).fields) {
    const name = field.symbols[target]?.name;
    if (name !== undefined) out.set(field.id, name);
  }
  return out;
}

export interface AdapterGo { readonly service: string; readonly method: string; readonly pager?: string }

/** The Go service field and method; absent for an operation Go emits no method for. */
export function adapterGo(model: ClientModel, key: OperationKey): AdapterGo | undefined {
  const symbol = symbolOf(model, key, "go");
  if (!symbol) return undefined;
  const pager = adapterNamespacePager(model, key, "go");
  return { service: symbol.path[0] ?? "", method: symbol.name, ...(pager ? { pager } : {}) };
}

/** The stem of an operation's Go types: `<stem>Params`, `<stem>Body`, `<stem>Item`. */
export function adapterGoTypeStem(model: ClientModel, key: OperationKey): string {
  return goTypeStem(model, key);
}

/** `Service.Method`, the Go name `lockstep names` and change impact print. */
export function adapterGoSymbol(model: ClientModel, key: OperationKey): string | undefined {
  const go = adapterGo(model, key);
  return go ? `${go.service}.${go.method}` : undefined;
}

export interface AdapterCli {
  readonly group: string;
  readonly command: string;
  /** Flag names without `--`, by WireField id; path fields are the positionals. */
  readonly flags: ReadonlyMap<string, string>;
  /** The command walks every page with `--all`. */
  readonly all: boolean;
}

/** cliNames and FlagNames. */
export function adapterCli(model: ClientModel, key: OperationKey): AdapterCli {
  const symbol = requiredSymbol(model, key, "cli");
  const contract = adapterContract(model, key);
  return { group: symbol.path[0] ?? "", command: symbol.name, flags: adapterFieldNames(model, key, "cli"), all: contract.page?.symbols.cli !== undefined };
}

/** The MCP server's tool name (buildMcpServerPlan). */
export function adapterMcpTool(model: ClientModel, key: OperationKey): string {
  return adapterContract(model, key).mcp.tool;
}

/** classicToolName: the tool name classic mode's mcp.ts declares. */
export function adapterClassicTool(model: ClientModel, key: OperationKey): string {
  return adapterContract(model, key).mcp.classicTool;
}

export function adapterDocsAnchor(model: ClientModel, key: OperationKey): string {
  return adapterContract(model, key).docs.anchor;
}

/* ------------------------------------------------------------------------
 * Pages, examples, the golden path.
 * --------------------------------------------------------------------- */

/** isPageable: the SDKs walk this list. */
export function adapterPageable(model: ClientModel, key: OperationKey): boolean {
  return adapterContract(model, key).page !== undefined;
}

export function adapterPage(model: ClientModel, key: OperationKey): PageStrategy | undefined {
  return adapterContract(model, key).page;
}

export function adapterExamples(model: ClientModel, key: OperationKey): ExampleValues {
  return adapterContract(model, key).examples;
}

/** The quickstart order for README, the quickstart files and CLI.md; [0] is the quickstart operation. */
export function adapterGoldenPath(model: ClientModel): readonly OperationKey[] {
  return model.goldenPath;
}

/* ------------------------------------------------------------------------
 * Identity.
 * --------------------------------------------------------------------- */

export interface AdapterIdentity {
  /** The docs' brand strings: the product and the one env prefix, credential and base URL names. */
  readonly brand: { readonly product: string; readonly envPrefix: string; readonly apiKeyEnv: string; readonly baseUrlEnv: string };
  /** packageNames. */
  readonly packages: { readonly npm: string; readonly npmBin: string; readonly pythonDistribution: string; readonly pythonImport: string; readonly pythonPath: string };
  /** clientClassName, asyncClientClassName, and the Go client type. */
  readonly clientClass: { readonly ts: string; readonly python: string; readonly pythonAsync: string; readonly go: string };
  /** kitVersion. */
  readonly version: string;
  /** tsSdkBrand. */
  readonly ts: { readonly packageName: string; readonly version: string; readonly envPrefix: string; readonly tokenEnv: string; readonly baseUrlEnv: string; readonly userAgent: string };
  /** pythonBrand. `logEnv` is the one env prefix with `_LOG`, the Python runtime's log switch. */
  readonly python: { readonly importName: string; readonly distribution: string; readonly version: string; readonly tokenEnv: string; readonly baseUrlEnv: string; readonly logEnv: string; readonly userAgent: string };
  /** The Go package, module and env names. */
  readonly go: { readonly packageName: string; readonly module: string; readonly envPrefix: string; readonly tokenEnv: string; readonly baseUrlEnv: string; readonly userAgent: string };
  /** cliEnvNames, with the bin. */
  readonly cli: { readonly bin: string; readonly env: { readonly apiKey: string; readonly baseUrl: string; readonly profile: string; readonly configDir: string; readonly debug: string }; readonly userAgent: string };
  /**
   * The MCP server: its name (KitIdentity.slug), bin and env. Tool names are not built from this: they keep today's
   * rule (`<snake of the title without " API", or mcp.serverName>_<namespace>_<verb>`) and are read from the
   * contract (adapterMcpTool).
   */
  readonly mcp: { readonly name: string; readonly bin: string; readonly tokenEnv: string; readonly baseUrlEnv: string; readonly userAgent: string };
}

/**
 * Every brand string a legacy emitter prints, from KitIdentity alone. There is
 * one credential name and one env prefix (design-pr3 decision 3): every target
 * reads the same `tokenEnv` and `baseUrlEnv`, which is the kit change stage
 * m1-switch makes when it turns identity on (M1.7).
 */
export function adapterIdentity(model: ClientModel): AdapterIdentity {
  const identity = model.identity;
  const { packages, clientClass, userAgent, version } = identity;
  return {
    brand: { product: identity.product, envPrefix: identity.envPrefix, apiKeyEnv: identity.credentialEnv, baseUrlEnv: identity.baseUrlEnv },
    packages: { npm: packages.npm, npmBin: identity.bins.cli, pythonDistribution: packages.pypi, pythonImport: packages.pyImport, pythonPath: packages.pyImport.split(".").join("/") },
    clientClass: { ts: clientClass.ts, python: clientClass.python, pythonAsync: clientClass.pythonAsync, go: clientClass.go },
    version,
    ts: { packageName: packages.npm, version, envPrefix: identity.envPrefix, tokenEnv: identity.credentialEnv, baseUrlEnv: identity.baseUrlEnv, userAgent: userAgent.ts },
    python: {
      importName: packages.pyImport,
      distribution: packages.pypi,
      version,
      tokenEnv: identity.credentialEnv,
      baseUrlEnv: identity.baseUrlEnv,
      logEnv: `${identity.envPrefix}_LOG`,
      userAgent: userAgent.python,
    },
    go: { packageName: packages.goPackage, module: packages.goModule, envPrefix: identity.envPrefix, tokenEnv: identity.credentialEnv, baseUrlEnv: identity.baseUrlEnv, userAgent: userAgent.go },
    cli: {
      bin: identity.bins.cli,
      env: { apiKey: identity.credentialEnv, baseUrl: identity.baseUrlEnv, profile: identity.cliEnv.profile, configDir: identity.cliEnv.configDir, debug: identity.cliEnv.debug },
      userAgent: userAgent.cli,
    },
    mcp: { name: identity.slug, bin: identity.bins.mcp, tokenEnv: identity.credentialEnv, baseUrlEnv: identity.baseUrlEnv, userAgent: userAgent.mcp },
  };
}

/** The name the legacy emitters already give the one scheme of a spec that declares none. */
const FALLBACK_SCHEME = "$default";

/**
 * Whether `api` is the view `adapterAuthView` wrote a fallback into: its one scheme is the fallback,
 * so the spec itself declares none. A declared scheme cannot carry this name, because OpenAPI
 * component names do not allow `$`. The docs read it to keep saying the API declares no
 * authentication while they name the one optional credential.
 */
export function isAuthFallbackView(api: ApiIR): boolean {
  const names = Object.keys(api.authSchemes ?? {});
  return names.length === 1 && names[0] === FALLBACK_SCHEME;
}

/** A copy with `patch` applied that keeps every own property, the non-enumerable graph links included. */
function withPatch<T extends object>(value: T, patch: Partial<T>): T {
  return Object.assign(Object.create(Object.getPrototypeOf(value) as object | null, Object.getOwnPropertyDescriptors(value)) as T, patch);
}

/**
 * The view the SDK, CLI and docs emitters read, with the model's auth fallback
 * (design-pr3 4.12, decision 3) written in. A spec that declares no scheme
 * gives the legacy view no scheme, so those emitters sent nothing while the
 * MCP server sent the fallback itself. Here every operation the fallback
 * covers gets `$default` or anonymous: a client sends the one credential as
 * `Authorization: Bearer` (or the configured header) when it is set, and calls
 * without it when it is not. The view is returned as it is when no operation
 * has a fallback, so the kit of a spec that declares a scheme does not change.
 * The MCP server plan keeps reading the view itself: it sends the fallback on
 * its own and says so in its notices.
 */
export function adapterAuthView(api: ApiIR, model: ClientModel): ApiIR {
  const fallbackOf = (op: Operation) => {
    const key = legacyOperationKey(op);
    return key ? model.operations.get(key)?.auth.fallback : undefined;
  };
  const first = api.resources.flatMap((resource) => resource.operations).map(fallbackOf).find((found) => found !== undefined);
  if (!first) return api;
  const scheme: AuthScheme = first.placement === "bearer"
    ? { kind: "bearer", in: "header", name: "Authorization", scheme: "bearer" }
    : { kind: "apiKey", in: "header", name: first.placement.header };
  const optional = (): AuthRequirement[] => [{ schemes: [{ name: FALLBACK_SCHEME, scopes: [] }] }, { schemes: [] }];
  return withPatch(api, {
    auth: scheme.kind,
    authScheme: scheme,
    authSchemes: { [FALLBACK_SCHEME]: scheme },
    authRequirements: optional(),
    resources: api.resources.map((resource) => withPatch(resource, {
      operations: resource.operations.map((op) => (fallbackOf(op) ? withPatch(op, { authRequirements: optional() }) : op)),
    })),
  });
}

/* ------------------------------------------------------------------------
 * The SurfacePlan.
 * --------------------------------------------------------------------- */

function pythonField(field: WireField): PythonSemanticFieldPlan {
  return Object.freeze({ wire: field.wire, name: field.symbols.python?.name ?? field.wire, required: field.required });
}

/** The request body as the legacy view hands it to pythonSemanticInputs: what it resolves to, and whether it may be null. */
function bodyFacts(node: OperationNode, index: GraphIndex): { present: boolean; required: boolean; nullable: boolean; any: boolean; object?: { open: boolean; fields: readonly string[] } } {
  const media = sentMedia(node.body);
  if (!media) return { present: false, required: false, nullable: false, any: false };
  const required = node.body?.required ?? false;
  if (!media.type) return { present: true, required, nullable: false, any: true };
  const resolved = index.resolve(media.type);
  const any = !resolved.decl && (resolved.scalar === undefined || resolved.scalar.kind === "unknown");
  const shape = resolved.decl?.shape;
  return {
    present: true,
    required,
    nullable: resolved.nullable,
    any,
    ...(shape?.kind === "object" && shape.fields.length > 0 ? { object: { open: shape.extra !== "closed", fields: shape.fields.map((field) => field.wire) } } : {}),
  };
}

/**
 * pythonSemanticInputs, read off the contract: names from the model, path parameters in declared order.
 * Unsanitized ids keep the path parameters' wire names, as the raw methods do.
 */
function pythonInputs(contract: OperationContract, node: OperationNode, index: GraphIndex, sanitize: boolean): PythonSemanticInputPlan {
  const byId = new Map(contract.fields.map((field) => [field.id, field] as const));
  const wires = declaredPathWires(node);
  const rawPath = sanitize ? undefined : rawPathParamNames(wires, "python", false);
  const path = wires.map((wire, at) => {
    const field = pythonField(byId.get(`path:${wire}`)!);
    return rawPath ? Object.freeze({ ...field, name: rawPath[at]! }) : field;
  });
  const inLocation = (location: WireField["in"]): readonly PythonSemanticFieldPlan[] => Object.freeze(contract.fields
    .filter((field) => field.in === location && !(location === "header" && field.wire.toLowerCase() === IDEMPOTENCY_HEADER))
    .map(pythonField));
  const facts = bodyFacts(node, index);
  let body: PythonSemanticInputPlan["body"];
  if (facts.present) {
    const optional = !facts.required;
    if (facts.object) {
      const fields = facts.object.fields.map((wire) => pythonField(byId.get(`body:${wire}`)!));
      body = Object.freeze({
        kind: "fields" as const,
        required: facts.required,
        optional,
        ...(facts.object.open ? { extraBody: "extra_body" as const } : {}),
        ...(facts.nullable ? { nullableBody: "body" as const } : {}),
        ...(facts.nullable || optional ? { bodySelector: Object.freeze({
          name: "body" as const,
          accepts: Object.freeze(facts.nullable ? ["object", "json_null"] as const : ["object"] as const),
        }) } : {}),
        fields: Object.freeze(fields),
      });
    } else {
      body = Object.freeze({
        kind: "value" as const,
        name: "body" as const,
        required: facts.required,
        optional,
        ...(facts.any || facts.nullable ? { nullableBody: "body" as const } : {}),
      });
    }
  }
  return Object.freeze({ path: Object.freeze(path), ...(body ? { body } : {}), query: inLocation("query"), headers: inLocation("header"), cookies: inLocation("cookie") });
}

function classOf(classes: ReadonlyMap<string, ResourceClassNames>, name: string, kind: "sync" | "async"): string {
  const found = classes.get(name);
  if (kind === "async") return found?.async ?? "AsyncApiResource";
  return found?.sync ?? "ApiResource";
}

/**
 * The SurfacePlan, from the model: one row per operation in model order, the
 * namespaces of the resource tree when any node nests. The graph supplies what
 * only the legacy Python SDK reads of a request body (whether it may be null,
 * whether extra keys are allowed) and the declared order of path parameters.
 */
export function adapterSurfacePlan(model: ClientModel, graph: ApiGraph, sanitize = true): SurfacePlan {
  const index = indexGraph(graph);
  const tsIds = rawMethodIds(model, "ts", sanitize);
  const pyIds = rawMethodIds(model, "python", sanitize);
  const keys = [...model.operations.keys()];
  const tsResources = [...new Set(keys.map((key) => adapterMember(model, key, "ts").namespace))];
  const pyResources = [...new Set(keys.map((key) => adapterMember(model, key, "python").namespace))];
  const nodes = resourceNodes(model.resources).filter((node) => node.path.length > 0);
  const nested = nodes.some((node) => node.children.length > 0);
  const holderOnlyNamespaces = (target: MemberTarget, have: readonly string[]): string[] =>
    nested ? [...new Set(nodes.map((node) => namespaceOf(flatIdent(node.path), target)))].filter((name) => !have.includes(name)) : [];
  const tsClasses = resourceClassNames(model, "ts", [...tsResources, ...holderOnlyNamespaces("ts", tsResources)]);
  const pyClasses = resourceClassNames(model, "python", [...pyResources, ...holderOnlyNamespaces("python", pyResources)]);
  const namespaces = nested
    ? nodes.map((node): SurfaceNamespacePlan => {
        const tsResource = namespaceOf(flatIdent(node.path), "ts");
        const pyResource = namespaceOf(flatIdent(node.path), "python");
        return Object.freeze({
          path: Object.freeze([...node.path]),
          hasOperations: tsResources.includes(tsResource),
          ts: Object.freeze({ resource: tsResource, accessor: childAccessor(node.segment, "ts"), resourceClass: classOf(tsClasses, tsResource, "sync") }),
          py: Object.freeze({
            resource: pyResource,
            accessor: childAccessor(node.segment, "python"),
            resourceClass: classOf(pyClasses, pyResource, "sync"),
            asyncResourceClass: classOf(pyClasses, pyResource, "async"),
          }),
          children: Object.freeze(node.children.map((child) => namespaceOf(flatIdent(child.path), "ts"))),
        });
      })
    : undefined;
  const sources = legacyResourceNames(graph);
  const operations = [...model.operations.values()].map((contract): SurfaceOperationPlan => {
    const node = index.op(contract.key);
    const ts = adapterMember(model, contract.key, "ts");
    const py = adapterMember(model, contract.key, "python");
    const cli = requiredSymbol(model, contract.key, "cli");
    const facts = bodyFacts(node, index);
    return Object.freeze({
      operationId: contract.operationId ?? contract.key,
      method: contract.route.method.toUpperCase(),
      path: contract.route.path,
      kind: contract.kind,
      sourceResource: sources.get(contract.key) ?? "",
      raw: Object.freeze({ ts: tsIds.get(contract.key)!, py: pyIds.get(contract.key)! }),
      ...(facts.present ? { requestBody: Object.freeze({ required: facts.required, nullable: facts.any || facts.nullable }) } : {}),
      semantic: Object.freeze({
        ts: Object.freeze({ resource: ts.namespace, method: ts.method, resourceClass: classOf(tsClasses, ts.namespace, "sync") }),
        py: Object.freeze({
          resource: py.namespace,
          method: py.method,
          resourceClass: classOf(pyClasses, py.namespace, "sync"),
          asyncResourceClass: classOf(pyClasses, py.namespace, "async"),
          inputs: pythonInputs(contract, node, index, sanitize),
        }),
      }),
      cli: Object.freeze({ resource: cli.path[0] ?? "", command: cli.name }),
      mcp: Object.freeze({ resource: ts.namespace, verb: ts.method }),
      docs: Object.freeze({ resource: ts.namespace, method: ts.method }),
    });
  });
  return Object.freeze({
    version: 1,
    operations: Object.freeze(operations),
    ...(namespaces ? { namespaces: Object.freeze(namespaces) } : {}),
  });
}

/**
 * The legacy resource each operation sits in (`SurfaceOperationPlan.sourceResource`): the
 * resource the legacy IR recorded when the graph came from one, else v1's grouping.
 */
function legacyResourceNames(graph: ApiGraph): Map<OperationKey, string> {
  const names = legacyResources(graph);
  return new Map([...graph.operations.values()].map((node, position) => [node.key, names[position]!] as const));
}

/* ------------------------------------------------------------------------
 * One generation's names: planned once, looked up by legacy operation.
 * --------------------------------------------------------------------- */

/** The generation settings that reach the planner (GenerateOptions' naming, lock, identity and MCP fields), and the id spelling. */
export interface LegacyNamesOptions extends GenerationSettings {
  readonly sanitizeIds?: boolean;
  /** The kit's lock. A format 1 lock is migrated in memory against the view's own graph (nothing is written). */
  readonly lockfile?: LockV2 | LockfileV1;
}

/** The model of one legacy view and every lookup table the legacy emitters read, keyed by the graph's OperationKey. */
export interface LegacyNames {
  readonly model: ClientModel;
  readonly graph: ApiGraph;
  readonly sanitize: boolean;
  readonly surface: SurfacePlan;
  /** The raw client method per operation (methodIds). */
  readonly raw: Readonly<Record<MemberTarget, ReadonlyMap<OperationKey, string>>>;
  /** The raw pagers of every paged operation (pagerMethodId). */
  readonly pagers: Readonly<Record<MemberTarget, ReadonlyMap<OperationKey, RawPagers>>>;
  /** Component schema name to its type name (schemaAliases, pySchemaAliases). */
  readonly types: Readonly<Record<MemberTarget, ReadonlyMap<string, string>>>;
  readonly keys: ReadonlyMap<Operation, OperationKey>;
  readonly routes: ReadonlyMap<string, OperationKey>;
  /** Each key's legacy operation and the resource it sits in. */
  readonly ops: ReadonlyMap<OperationKey, { readonly resource: Resource; readonly op: Operation }>;
  readonly rows: ReadonlyMap<OperationKey, SurfaceOperationPlan>;
}

function routeText(op: Pick<Operation, "method" | "path" | "id">): string {
  return `${op.method.toUpperCase()} ${op.path} ${op.id}`;
}

/** Each legacy operation's graph key: the one toLegacyIr stamped on it, else the key graphFromLegacyIr gives it. */
export function legacyKeys(api: ApiIR): Map<Operation, OperationKey> {
  const ops = api.resources.flatMap((resource) => resource.operations);
  const fallback = surfaceOperationKeys(ops.map((op) => ({ method: op.method.toUpperCase(), path: op.path, operationId: op.id })));
  return new Map(ops.map((op, at) => [op, legacyOperationKey(op) ?? (fallback[at] as OperationKey)] as const));
}

/** The lookup tables of a model already planned for `api`. */
export function legacyNamesOf(api: ApiIR, graph: ApiGraph, model: ClientModel, sanitize = true): LegacyNames {
  const keys = legacyKeys(api);
  const ops = new Map(api.resources.flatMap((resource) => resource.operations.map((op) => [keys.get(op)!, { resource, op }] as const)));
  const surface = adapterSurfacePlan(model, graph, sanitize);
  const raw = { ts: rawMethodIds(model, "ts", sanitize), python: rawMethodIds(model, "python", sanitize) };
  const typeNames = (target: MemberTarget): Map<string, string> => {
    const out = new Map<string, string>();
    for (const name of Object.keys(api.schemas)) {
      const found = model.types.get(componentTypeId(name))?.names[target]?.name;
      if (found) out.set(name, found);
    }
    return out;
  };
  return {
    model,
    graph,
    sanitize,
    surface,
    raw,
    pagers: { ts: rawPagerIds(model, "ts", raw.ts), python: rawPagerIds(model, "python", raw.python) },
    types: { ts: typeNames("ts"), python: typeNames("python") },
    keys,
    routes: new Map([...keys].map(([op, key]) => [routeText(op), key] as const)),
    ops,
    rows: new Map([...model.operations.keys()].map((key, at) => [key, surface.operations[at]!] as const)),
  };
}

/**
 * Plan the kit a legacy view generates, once: the graph behind the view (graphFromLegacyIr for an IR built by
 * hand), the config from the generation options, and a format 1 lock's pins migrated in memory (nothing is written).
 */
export function legacyNames(api: ApiIR, options: LegacyNamesOptions = {}): LegacyNames {
  const graph = graphOfView(api);
  const config = lockedClientConfig(generationClientConfig(options), options.lockfile);
  const lock = lockFor(options.lockfile, graph, config);
  return legacyNamesOf(api, graph, planClient(graph, config, lock), options.sanitizeIds !== false);
}

/** A format 2 lock as it is; a format 1 lock migrated in memory against `graph` (its notes are the caller's to print). */
function lockFor(lock: LockV2 | LockfileV1 | undefined, graph: ApiGraph, config: ClientConfig): LockV2 | undefined {
  if (!lock) return undefined;
  return lock.format === 1 ? migrateLockV1(lock, graph, config).lock : lock;
}

/**
 * The plan of a kit already on disk or in memory: the view planned with the kit's own lockstep.lock pins, so a
 * reader of the kit (the Go harness, the surface checks) names what the kit's emitters wrote.
 */
export function legacyNamesOfKit(api: ApiIR, files: Readonly<Record<string, string>>): LegacyNames {
  const lockText = files["lockstep.lock"];
  const found = lockText ? lockOfText(lockText) : undefined;
  return legacyNames(api, found ? { lockfile: found.lock ?? found.v1 } : {});
}

/** The graph key of a legacy operation of the view `names` was planned for. */
export function legacyKeyOf(names: LegacyNames, op: Operation): OperationKey {
  const key = names.keys.get(op) ?? legacyOperationKey(op) ?? names.routes.get(routeText(op));
  if (!key) throw new Error(`adapter: ${op.method.toUpperCase()} ${op.path} is not an operation of the planned view`);
  return key;
}

/** The TypeScript or Python namespace and method (resourceAliasMaps, surfaceNs). */
export function legacyMember(names: LegacyNames, op: Operation, target: MemberTarget): AdapterMember {
  return adapterMember(names.model, legacyKeyOf(names, op), target);
}

/** The raw client method (methodId). */
export function legacyRawId(names: LegacyNames, op: Operation, target: MemberTarget): string {
  const found = names.raw[target].get(legacyKeyOf(names, op));
  if (found === undefined) throw new Error(`adapter: ${op.method.toUpperCase()} ${op.path} has no raw ${target} method`);
  return found;
}

/** The raw pagers (pagerMethodId); absent for an operation the SDKs do not page. */
export function legacyRawPager(names: LegacyNames, op: Operation, target: MemberTarget): RawPagers | undefined {
  return names.pagers[target].get(legacyKeyOf(names, op));
}

/** isPageable. */
export function legacyPageable(names: LegacyNames, op: Operation): boolean {
  return adapterPageable(names.model, legacyKeyOf(names, op));
}

/** The operation's SurfacePlan row. */
export function legacyRow(names: LegacyNames, op: Operation): SurfaceOperationPlan {
  const row = names.rows.get(legacyKeyOf(names, op));
  if (!row) throw new Error(`adapter: ${op.method.toUpperCase()} ${op.path} has no surface plan row`);
  return row;
}

/** The raw methods' path parameter names in declared order (uniqueParamNames). */
export function legacyPathParams(names: LegacyNames, op: Operation, target: MemberTarget): string[] {
  return adapterRawPathParams(names.graph, legacyKeyOf(names, op), target, names.sanitize).map((param) => param.name);
}

/** `Service.Method`, the Go name a legacy operation gets; absent for an operation Go emits no method for. */
export function legacyGoSymbol(names: LegacyNames, op: Operation): string | undefined {
  return adapterGoSymbol(names.model, legacyKeyOf(names, op));
}

/** The golden path's legacy operations (design-pr3 4.14): [0] is the quickstart operation of README, the quickstarts and CLI.md. */
export function legacyGoldenPath(names: LegacyNames): Array<{ resource: Resource; op: Operation }> {
  return names.model.goldenPath.flatMap((key) => {
    const found = names.ops.get(key);
    return found ? [found] : [];
  });
}

/** One deprecated flat alias an SDK keeps for a nested name (design-pr3 decision 4): member `member` on the flat namespace `namespace`. */
export interface LegacyAlias {
  readonly namespace: string;
  readonly member: string;
  readonly op: Operation;
  /** The operation's own flat namespace and method, where the alias forwards. */
  readonly target: AdapterMember;
}

/**
 * The flat aliases the model keeps on one SDK target, by the flat namespace that carries them. An alias that is the
 * operation's own namespace and method already exists and is left out.
 */
export function legacyAliases(names: LegacyNames, target: MemberTarget): Map<string, LegacyAlias[]> {
  const out = new Map<string, LegacyAlias[]>();
  for (const [key, { op }] of names.ops) {
    const symbol = names.model.operations.get(key)?.names[target];
    if (!symbol?.aliases) continue;
    const own = adapterMember(names.model, key, target);
    for (const path of symbol.aliases) {
      const namespace = path[0];
      const member = path.at(-1);
      if (!namespace || !member || path.length !== 2 || (namespace === own.namespace && member === own.method)) continue;
      const rows = out.get(namespace) ?? out.set(namespace, []).get(namespace)!;
      rows.push({ namespace, member, op, target: own });
    }
  }
  return out;
}

/** The Go `Service.Method` of every operation Go emits a method for, by the legacy operation id. */
export function legacyGoSymbols(names: LegacyNames): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, { op }] of names.ops) {
    const go = adapterGoSymbol(names.model, key);
    if (go) out.set(op.id, go);
  }
  return out;
}

/** The namespace pager (nsPagerName under the namespace's collision step). */
export function legacyPager(names: LegacyNames, op: Operation, target: TargetId): string | undefined {
  return adapterNamespacePager(names.model, legacyKeyOf(names, op), target);
}

/**
 * The chain the client reaches a flat namespace through, as the SDK emitters write it: `[ns]` when nothing
 * nests, else the client's attribute for the root namespace and one accessor per level below it.
 */
export function legacyChain(surface: SurfacePlan, ns: string, target: MemberTarget): string[] {
  const rows = surface.namespaces;
  if (!rows?.length) return [ns];
  const namespaceSide = (row: SurfaceNamespacePlan): { resource: string; accessor: string } => (target === "ts" ? row.ts : row.py);
  const node = rows.find((row) => namespaceSide(row).resource === ns);
  if (!node) return [ns];
  const byPath = new Map(rows.map((row) => [row.path.join("\0"), row] as const));
  return node.path.map((_segment, at) => {
    const row = byPath.get(node.path.slice(0, at + 1).join("\0"));
    if (!row) return ns;
    return at === 0 ? namespaceSide(row).resource : namespaceSide(row).accessor;
  });
}
