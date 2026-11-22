/**
 * The adapter (design-pr3 1 and 5.3 M1.5): the ClientModel projected into the
 * shapes the legacy emitters read today. The model decides every name; this
 * file only looks them up and arranges them, so no legacy emitter keeps a
 * decider of its own once stage m1-switch points it here.
 *
 *   adapterSurfacePlan      buildSurfacePlan (the SurfacePlan type stays as this output)
 *   adapterMember           resourceAliasMaps, surfaceNs, aliasName
 *   adapterMethodIds        methodIds, methodId
 *   adapterRawPagers        pagerMethodId and its pagerIdState WeakMap
 *   adapterNamespacePager   nsPagerName (`paginate`, `paginate<Alias>`)
 *   adapterFieldNames       the semantic parameter, keyword, Go field, CLI flag and MCP property names
 *   adapterRawPathParams    uniqueParamNames on the raw methods' path parameters
 *   adapterGo               goMethodNames (src/legacy-emit/go.ts and src/go/emit.ts), goSymbolFor
 *   adapterCli              cliNames and FlagNames
 *   adapterMcpTool          buildMcpServerPlan's tool names; adapterClassicTool: classicToolName
 *   adapterDocsAnchor       the docs anchor of an operation
 *   adapterIdentity         kitBrand, envPrefixFor, productNameFor, tsSdkBrand, tsEnvPrefix, pythonBrand,
 *                           pythonEnvPrefix, goPackageName, goModulePath, goEnvPrefix, cliEnvPrefix, cliEnvNames,
 *                           packageNames, clientClassName, asyncClientClassName, kitVersion, the MCP server identity
 *   adapterPageable         isPageable; adapterPage: the page strategy
 *   adapterExamples         the example value set; adapterGoldenPath: rankedExampleCandidates and pickExample
 *
 * Pure: no module state, no file, no environment. It imports src/client and is
 * never imported by it. Lookups are keyed by the graph's OperationKey; a
 * legacy operation built by toLegacyIr carries its key (adapterKey).
 *
 * Python keeps the path parameters in declared order in the SurfacePlan, as
 * the legacy SDK lists them, so kits stay byte-identical; the contract lists
 * them in URL order (design-pr3 4.10), which only the CLI reads positionally.
 */
import { legacyOperationKey } from "../graph/legacy.js";
import { indexGraph } from "../graph/index.js";
import { sentMedia } from "../graph/resolve.js";
import type { ApiGraph, GraphIndex, OperationNode } from "../graph/types.js";
import { IDEMPOTENCY_HEADER, type Operation } from "../ir.js";
import type { OperationKey } from "../match/key.js";
import type { ClientModel, ExampleValues, OperationContract, PageStrategy, ResourceNode, TargetSymbol, WireField } from "../client/model.js";
import { childAccessor, namespaceOf, type MemberTarget } from "../client/names/collisions.js";
import { rawMethodIds, rawPagerIds, rawPathParamNames, resourceClassNames, type RawPagers, type ResourceClassNames } from "../client/names/legacy.js";
import { flatIdent } from "../client/names/solve.js";
import { legacyResources } from "../client/plan.js";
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
export function adapterRawPathParams(graph: ApiGraph, key: OperationKey, target: MemberTarget): readonly { wire: string; name: string }[] {
  const node = graph.operations.get(key);
  if (!node) throw new Error(`adapter: the graph has no operation ${key}`);
  const wires = node.params.filter((param) => param.in === "path").map((param) => param.wire);
  const names = rawPathParamNames(wires, target);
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

/** goMethodNames and goSymbolFor: the Go service field and method; absent for an operation Go emits no method for. */
export function adapterGo(model: ClientModel, key: OperationKey): AdapterGo | undefined {
  const symbol = symbolOf(model, key, "go");
  if (!symbol) return undefined;
  const pager = adapterNamespacePager(model, key, "go");
  return { service: symbol.path[0] ?? "", method: symbol.name, ...(pager ? { pager } : {}) };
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
  /** kitBrand. */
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
  /** goPackageName, goModulePath, goEnvPrefix. */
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

/** pythonSemanticInputs, read off the contract: names from the model, path parameters in declared order. */
function pythonInputs(contract: OperationContract, node: OperationNode, index: GraphIndex): PythonSemanticInputPlan {
  const byId = new Map(contract.fields.map((field) => [field.id, field] as const));
  const path = node.params.filter((param) => param.in === "path").map((param) => pythonField(byId.get(`path:${param.wire}`)!));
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

/** Resource tree nodes in the order the plan made them: depth first, parents before children. */
function treeNodes(root: ResourceNode): ResourceNode[] {
  const out: ResourceNode[] = [];
  const gatherNodes = (node: ResourceNode): void => {
    if (node.path.length) out.push(node);
    node.children.forEach(gatherNodes);
  };
  gatherNodes(root);
  return out;
}

function classOf(classes: ReadonlyMap<string, ResourceClassNames>, name: string, kind: "sync" | "async"): string {
  const found = classes.get(name);
  if (kind === "async") return found?.async ?? "AsyncApiResource";
  return found?.sync ?? "ApiResource";
}

/**
 * buildSurfacePlan, from the model: one row per operation in model order, the
 * namespaces of the resource tree when any node nests. The graph supplies what
 * only the legacy Python SDK reads of a request body (whether it may be null,
 * whether extra keys are allowed) and the declared order of path parameters.
 */
export function adapterSurfacePlan(model: ClientModel, graph: ApiGraph): SurfacePlan {
  const index = indexGraph(graph);
  const tsIds = rawMethodIds(model, "ts");
  const pyIds = rawMethodIds(model, "python");
  const keys = [...model.operations.keys()];
  const tsResources = [...new Set(keys.map((key) => adapterMember(model, key, "ts").namespace))];
  const pyResources = [...new Set(keys.map((key) => adapterMember(model, key, "python").namespace))];
  const nodes = treeNodes(model.resources);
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
          inputs: pythonInputs(contract, node, index),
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
