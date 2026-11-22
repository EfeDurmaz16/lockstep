import { type ApiIR, type AuthScheme, type Operation, type OperationKind, type Resource, type Schema, IDEMPOTENCY_HEADER } from "../ir.js";
import { jsIdent, pyIdent, PY_TYPE_RESERVED, TS_TYPE_RESERVED } from "../ident.js";
import { generateGoKit } from "../go/emit.js";
import { generateAdapterPy, generateAdapterTs } from "../adapter.js";
import { parsePythonFloor, pythonRequires } from "../python-floor.js";
import { asObject, listItemsPath, resolveSchema, unionArraySchema } from "../schema.js";
import { parseLockstepActionPin, renderReleaseWorkflow } from "../ci-workflow.js";
import { generatorIdentity } from "../generator-identity.js";
import { renderCanonicalNpmScript } from "../canonical-npm.js";
import { packageArtifactFiles, packageNamesOf } from "../package-artifacts.js";
import { cliNames } from "../cli-kit/model.js";
import { buildMcpServerPlan, generateMcpDoc, generateMcpServer, generateMcpServerBin, mcpServerBinName, type McpServerConfig } from "../mcp-server.js";
import { isPortablePackageVersion, renderArtifactManifest, renderReleaseManifest } from "../release-artifacts.js";
import { kitBrand } from "../kit-brand.js";
import type { ExampleHints } from "../example-synth.js";
import { viewExampleHints } from "../graph/legacy.js";
import type { PublishConfig } from "../project.js";
import { tsSdkModuleFiles } from "../ts-sdk-modules.js";
import { nameSurfaceOperation, pascalSeg, type NamingOverlay } from "../client/names/overlay.js";
import { tsMemberIdent } from "../client/names/words.js";
import { buildLockfile, formatLockfile, LOCKFILE_NAME, namingFromLock, namingUnit, type Lockfile, recordAliases } from "../lockfile.js";
import { MCP_CLASSIC_MAX, type McpMode, type GenerateStyle } from "../kit/options.js";
import { GENERATED_ERROR_TYPES, GENERATED_TS_RUNTIME_TYPES, GENERATED_PY_RUNTIME_TYPES, JS_CLIENT_MEMBERS, PY_CLIENT_MEMBERS, PY_OPERATION_CONTROL_NAMES, reserveClientMember, schemaTypeName, pascalTypeName, uniqueIdent, pathSegments } from "./shared.js";
import { TS_MODULE_MARK, tsSdkBrand, stripTsModuleMarks } from "./ts.js";
import { generateTsSdkMarked } from "./ts-runtime.js";
import { generatePySdk } from "./py.js";
import { generateCli } from "./cli.js";
import { generateMcp, mcpServerAuthSchemes, mcpOperationSeeds, generateClassicMcp } from "./mcp-code.js";
import { generateQuickstarts, kitDocFiles } from "./docs.js";
import { generateWebhooksTs, generateWebhooksPy } from "./webhooks.js";
import { bind, type EmittedSymbols } from "../client/bind.js";
import type { PlannerSettings } from "../client/plan.js";
import { legacyMember, legacyNames, type LegacyNames } from "./adapter.js";

/** Handwritten auto-pager name from C1 pins. Semantic pairs have none. */
export const PAGER_PRIMARY = { js: "paginate", py: "paginate" } as const;

/** Namespace pager names: a single list keeps the classic paginate/listAll pair;
 *  several lists each get paginate<Alias>, so no pageable op loses its pager. */
export function nsPagerName(lang: "js" | "py", alias: string, single: boolean): string {
  if (single) return PAGER_PRIMARY[lang];
  const pascal = alias.replace(/[^A-Za-z0-9]+(.)/g, (_, c: string) => c.toUpperCase()).replace(/^./, (c) => c.toUpperCase());
  return lang === "py" ? `paginate_${alias}` : `paginate${pascal}`;
}
export const PAGER_DEPRECATED = { js: "listAll", py: "list_all" } as const;

export function authOf(api: ApiIR): AuthScheme {
  return api.authScheme ?? { kind: api.auth };
}

export function credentialNames(api: ApiIR): { headers: string[]; query: string[] } {
  const headers = new Set(["authorization", "proxy-authorization", "cookie", "set-cookie"]);
  const query = new Set<string>();
  // Every declared scheme is redacted, not only the legacy projection: a credential
  // sent for a non-legacy scheme must never survive into lastRequest or a report.
  for (const auth of [...Object.values(api.authSchemes ?? {}), authOf(api)]) {
    if (auth.kind === "apiKey" && auth.name) {
      if (auth.in === "query") query.add(auth.name.toLowerCase());
      else headers.add(auth.name.toLowerCase());
    }
  }
  return { headers: [...headers].sort(), query: [...query].sort() };
}

const KIND_RANK: Record<OperationKind, number> = {
  create: 0,
  get: 1,
  update: 2,
  delete: 3,
  list: 4,
  action: 5,
};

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

export function orderOperations(ops: Operation[], conventional?: boolean): Operation[] {
  if (!conventional) return ops;
  return [...ops].sort((left, right) => {
    const rank = KIND_RANK[left.kind] - KIND_RANK[right.kind];
    if (rank !== 0) return rank;
    return left.path.localeCompare(right.path) || left.method.localeCompare(right.method) || left.id.localeCompare(right.id);
  });
}

export function schemaAliases(api: ApiIR): Map<string, string> {
  const reserved = new Set([
    ...GENERATED_ERROR_TYPES, ...GENERATED_TS_RUNTIME_TYPES,
    clientClassName(api), "Upload", "UploadValue", "RequestOptions", ...TS_TYPE_RESERVED,
  ]);
  const used = new Set(reserved);
  const aliases = new Map<string, string>();
  for (const name of Object.keys(api.schemas).sort()) {
    let base = schemaTypeName(name);
    if (used.has(base)) base = `${base}Schema`;
    let ident = base;
    let n = 2;
    while (used.has(ident)) {
      ident = `${base}${n}`;
      n += 1;
    }
    used.add(ident);
    aliases.set(name, ident);
  }
  return aliases;
}

export function pySchemaAliases(api: ApiIR): Map<string, string> {
  const reserved = new Set([
    ...GENERATED_ERROR_TYPES,
    ...GENERATED_PY_RUNTIME_TYPES,
    clientClassName(api), asyncClientClassName(api),
    "RawAPI", "AsyncRawAPI", "Upload", "_NotGiven", "NOT_GIVEN", "JsonNull", "JSON_NULL",
    ...PY_TYPE_RESERVED,
  ]);
  const used = new Set(reserved);
  const aliases = new Map<string, string>();
  for (const name of Object.keys(api.schemas).sort()) {
    // A schema type name carries a suffix so it can never equal a field name.
    // Python binds a model field to its Field() value in the class body, so a
    // field named after its own type shadows that type when pydantic resolves
    // the postponed annotation, and the module fails to import.
    let base = `${pascalTypeName(name.replace(/\.(ya?ml|json)$/i, ""))}Type`;
    if (used.has(base)) base = `${base}Schema`;
    let ident = base;
    let n = 2;
    while (used.has(ident)) {
      ident = `${base}${n}`;
      n += 1;
    }
    used.add(ident);
    aliases.set(name, ident);
  }
  return aliases;
}

function asciiName(name: string): string {
  return name.normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^A-Za-z0-9]+/g, " ").trim();
}

export function asyncClientClassName(api: ApiIR): string {
  return `Async${clientClassName(api)}`;
}

const TITLE_NOISE = new Set(["api", "apis", "rest", "http", "documentation", "docs", "reference", "specification", "spec", "openapi", "platform", "service", "web"]);

/** The words of info.title that name the API: boilerplate words and version tokens dropped. */
export function apiNameParts(api: ApiIR): string[] {
  const parts = asciiName(api.name.replace(/\bOpen\s*API\b/gi, " "))
    .split(" ")
    .filter(Boolean)
    .filter((part) => !/^v?\d[\d.]*$/.test(part));
  while (parts.length > 1 && TITLE_NOISE.has(parts.at(-1)?.toLowerCase() ?? "")) parts.pop();
  return parts;
}

export function clientClassName(api: ApiIR): string {
  // An info.title is prose ("ElevenLabs API Documentation 1.0"), not a name.
  // Drop the boilerplate words and version tokens; keep what identifies the API.
  const parts = apiNameParts(api);
  const pascal = parts.map((p) => p[0]?.toUpperCase() + p.slice(1)).join("") || "Api";
  const withClient = pascal.endsWith("Client") ? pascal : `${pascal}Client`;
  return /^[A-Za-z_]/.test(withClient) ? withClient : `Api${withClient}`;
}

function resourceAlias(
  op: Operation,
  lang: "js" | "py",
  naming?: NamingOverlay,
): string {
  if (op.graphql) return aliasIdent(op.graphql.field, lang);
  const named = nameSurfaceOperation(op, naming);
  return aliasIdent(named.method, lang);
}

function lastPathHint(op: Operation): string {
  if (op.graphql) return op.graphql.field;
  const lastSeg = op.path.split("/").filter(Boolean).at(-1) ?? "";
  if (lastSeg.startsWith("{") && lastSeg.endsWith("}")) return lastSeg.slice(1, -1);
  return lastSeg.replace(/[{}]/g, "");
}

function compactPathIdent(path: string): string {
  return path
    .split("/")
    .filter(Boolean)
    .map((seg) => pascalSeg(seg.replace(/[{}]/g, "")))
    .join("");
}

export function aliasIdent(raw: string, lang: "js" | "py"): string {
  // A method is a class member. TypeScript reserves no word in member position
  // (`client.items.delete()` is legal), so nothing gets a trailing underscore.
  return lang === "py" ? pyIdent(camelToSnake(raw)) : tsMemberIdent(raw);
}

/** The client property a resource chain is stored under, per language. */
function nsIdentOf(resource: string, lang: "js" | "py"): string {
  return lang === "py"
    ? reserveClientMember(pyIdent(camelToSnake(resource)), PY_CLIENT_MEMBERS)
    : reserveClientMember(jsIdent(resource), JS_CLIENT_MEMBERS);
}

/** The member a parent resource exposes for one child namespace. */
function accessorIdent(segment: string, lang: "js" | "py"): string {
  const ident = aliasIdent(segment, lang);
  // The emitted resource classes keep their client under these names.
  return ident === (lang === "py" ? "_client" : "client") ? `${ident}_` : ident;
}

/** Public aliases disambiguate with HTTP method or path. Never a collision integer. */
function takeResourceAlias(op: Operation, preferred: string, used: Set<string>, lang: "js" | "py", fallbacks?: readonly string[]): string {
  // The naming engine already settled every twin inside a namespace. What is
  // left is a word the emitter itself owns there (a pager, a stream helper, a
  // child accessor), and the engine supplied the spellings to step to. No raw
  // operationId and no bare HTTP verb is ever a candidate on this path.
  if (fallbacks) {
    for (const raw of [preferred, ...fallbacks]) {
      const name = raw === preferred ? preferred : aliasIdent(raw, lang);
      if (name && !used.has(name)) {
        used.add(name);
        return name;
      }
    }
    return uniqueIdent(aliasIdent(`${fallbacks.at(-1) ?? preferred}${compactPathIdent(op.path)}`, lang), used);
  }
  const hint = lastPathHint(op);
  // When the preferred verb is taken, the author's own operationId names the
  // sibling better than a bare HTTP method ever does: a two-op dispatch family
  // reads create + deleteWidget, not create + post.
  // The authored id supplies the words; the surface keeps the house style, so
  // add_selected_repo becomes addSelectedRepo on the js surface, not a leak of
  // the vendor's casing.
  // The authored id supplies the words; each surface keeps its own house
  // style: addSelectedRepo on js, add_selected_repo on py.
  const authored = !op.idAuthored
    ? ""
    : lang === "py"
      ? camelToSnake(op.id)
      : op.id
          .replace(/[-_]+([A-Za-z0-9])/g, (_, ch: string) => ch.toUpperCase())
          .replace(/^[A-Z](?=[a-z])/, (ch) => ch.toLowerCase());
  const candidates = [
    preferred,
    authored,
    op.method,
    hint && hint.toLowerCase() !== preferred.toLowerCase() ? `${preferred}${pascalSeg(hint)}` : "",
    hint ? `${op.method}${pascalSeg(hint)}` : "",
    `${op.method}${compactPathIdent(op.path)}`,
  ].filter(Boolean);
  for (const raw of candidates) {
    const name = raw === preferred ? preferred : aliasIdent(raw, lang);
    if (name && !used.has(name)) {
      used.add(name);
      return name;
    }
  }
  // No candidate is guaranteed unique once wire paths can collide, so the last
  // resort counts instead of colliding.
  return uniqueIdent(aliasIdent(`${op.method}${compactPathIdent(op.path)}${op.pathParams.map((param) => pascalSeg(param.name)).join("")}`, lang), used);
}

export function methodIds(api: ApiIR, lang: "js" | "py", sanitize: boolean, naming?: NamingOverlay): Map<string, string> {
  const used = new Set(
    [
      ...(lang === "js" ? JS_CLIENT_MEMBERS : PY_CLIENT_MEMBERS),
      ...api.resources.flatMap((resource) =>
      resource.operations.map((op) => surfaceNs(op, lang, naming, resource.name)),
      ),
    ],
  );
  const ids = new Map<string, string>();
  for (const resource of api.resources) {
    for (const op of resource.operations) {
      const key = `${resource.name}\0${op.method}\0${op.path}\0${op.id}`;
      const raw = sanitize ? (lang === "js" ? jsIdent(op.id) : pyIdent(op.id)) : op.id;
      ids.set(key, uniqueIdent(raw, used));
    }
  }
  return ids;
}

export function methodId(op: Operation, lang: "js" | "py", sanitize: boolean, ids?: Map<string, string>, resourceName?: string): string {
  if (ids && resourceName) {
    return ids.get(`${resourceName}\0${op.method}\0${op.path}\0${op.id}`) ?? (sanitize ? (lang === "js" ? jsIdent(op.id) : pyIdent(op.id)) : op.id);
  }
  if (!sanitize) return op.id;
  return lang === "js" ? jsIdent(op.id) : pyIdent(op.id);
}

export function uniqueParamNames(params: { name: string }[], ident: (raw: string) => string, reserved: Iterable<string> = []): string[] {
  const used = new Set<string>(reserved);
  return params.map((param) => uniqueIdent(ident(param.name), used));
}

export function opKey(resource: Resource, op: Operation): string {
  return `${resource.name}\0${op.method}\0${op.path}\0${op.id}`;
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
  if (!text) return buildSurfacePlan(api);
  const parsed = JSON.parse(text) as Partial<SurfacePlan>;
  if (parsed.version !== 1 || !Array.isArray(parsed.operations)) {
    throw new Error("surface-manifest.json is not a Lockstep surface plan");
  }
  return freezeSurfaceValue(parsed as SurfacePlan);
}

function surfaceResourceClassNames(api: ApiIR, names: string[], lang: "js" | "py"): Map<string, { sync: string; async?: string }> {
  const schemaNames = lang === "js" ? schemaAliases(api).values() : pySchemaAliases(api).values();
  const used = new Set<string>([
    ...schemaNames,
    ...GENERATED_ERROR_TYPES,
    ...(lang === "js" ? GENERATED_TS_RUNTIME_TYPES : GENERATED_PY_RUNTIME_TYPES),
    "Upload",
    "UploadValue",
    "RequestOptions",
    "RawAPI",
    "AsyncRawAPI",
    clientClassName(api),
    asyncClientClassName(api),
  ]);
  const out = new Map<string, { sync: string; async?: string }>();
  for (const name of names) {
    const base = `${pascalTypeName(name)}Resource`;
    const sync = uniqueIdent(lang === "py" ? pyIdent(base) : jsIdent(base), used);
    const asyncName = lang === "py" ? uniqueIdent(`Async${sync}`, used) : undefined;
    out.set(name, Object.freeze({ sync, ...(asyncName ? { async: asyncName } : {}) }));
  }
  return out;
}

function pythonSemanticInputs(api: ApiIR, op: Operation, sanitize: boolean): PythonSemanticInputPlan {
  const pathNames = sanitize
    ? uniqueParamNames(op.pathParams, (name) => aliasIdent(name, "py"), PY_OPERATION_CONTROL_NAMES)
    : uniqueParamNames(op.pathParams, (name) => name, PY_OPERATION_CONTROL_NAMES);
  const path = op.pathParams.map((param, index) => Object.freeze({
    wire: param.name,
    name: pathNames[index] ?? param.name,
    required: true,
  }));
  const used = new Set([...pathNames, ...PY_OPERATION_CONTROL_NAMES]);
  const fields = (params: Array<{ name: string; required: boolean }>): readonly PythonSemanticFieldPlan[] =>
    Object.freeze(params.map((param) => Object.freeze({
      wire: param.name,
      name: uniqueIdent(aliasIdent(param.name, "py"), used),
      required: param.required,
    })));
  let body: PythonSemanticInputPlan["body"];
  if (op.body) {
    const schema = resolveSchema(op.body, api.schemas);
    const optional = !op.bodyRequired;
    if (schema.kind === "object" && Object.keys(schema.properties).length > 0) {
      body = Object.freeze({
        kind: "fields" as const,
        required: op.bodyRequired,
        optional,
        ...(schema.additional ? { extraBody: "extra_body" as const } : {}),
        ...("nullable" in schema && schema.nullable ? { nullableBody: "body" as const } : {}),
        ...(schema.nullable || optional ? { bodySelector: Object.freeze({
          name: "body" as const,
          accepts: Object.freeze(schema.nullable ? ["object", "json_null"] as const : ["object"] as const),
        }) } : {}),
        fields: fields(Object.keys(schema.properties).map((name) => ({
          name,
          // Nullable makes JSON_NULL an alternative to the object branch. It
          // does not make required properties optional inside that branch.
          required: schema.required.includes(name),
        }))),
      });
    } else {
      body = Object.freeze({
        kind: "value" as const,
        name: "body" as const,
        required: op.bodyRequired,
        optional,
        // An unconstrained ("any") body admits JSON null, so the explicit-null
        // branch must exist for it too.
        ...(schema.kind === "any" || ("nullable" in schema && schema.nullable) ? { nullableBody: "body" as const } : {}),
      });
    }
  }
  const query = fields(op.queryParams);
  const headers = fields(op.headerParams.filter((param) => param.name.toLowerCase() !== IDEMPOTENCY_HEADER));
  const cookies = fields(op.cookieParams);
  return Object.freeze({ path: Object.freeze(path), ...(body ? { body } : {}), query, headers, cookies });
}

/** Build the one immutable naming authority consumed by every generated surface. */
export function buildSurfacePlan(
  api: ApiIR,
  sanitize = true,
  namingInput?: NamingOverlay,
): SurfacePlan {
  // Every caller gets the naming engine's plan, whether or not it threaded one.
  const naming = namingInput?.plan ? namingInput : namingFromLock(api, lockForAliases.get(api), namingInput);
  const tsIds = methodIds(api, "js", sanitize, naming);
  const pyIds = methodIds(api, "py", sanitize, naming);
  const tsAliases = resourceAliasMaps(api, "js", sanitize, tsIds, naming);
  const pyAliases = resourceAliasMaps(api, "py", sanitize, pyIds, naming);
  const tsResources = [...new Set(api.resources.flatMap((resource) => resource.operations.map((op) => surfaceNs(op, "js", naming, resource.name))))];
  const pyResources = [...new Set(api.resources.flatMap((resource) => resource.operations.map((op) => surfaceNs(op, "py", naming, resource.name))))];
  const nodes = [...(naming.plan?.nodes.values() ?? [])];
  const nested = nodes.some((node) => node.children.length > 0);
  const extra = (lang: "js" | "py", have: string[]): string[] =>
    nested ? [...new Set(nodes.map((node) => nsIdentOf(node.resource, lang)))].filter((name) => !have.includes(name)) : [];
  const tsClasses = surfaceResourceClassNames(api, [...tsResources, ...extra("js", tsResources)], "js");
  const pyClasses = surfaceResourceClassNames(api, [...pyResources, ...extra("py", pyResources)], "py");
  const namespaces = nested
    ? nodes.map((node): SurfaceNamespacePlan => {
        const tsResource = nsIdentOf(node.resource, "js");
        const pyResource = nsIdentOf(node.resource, "py");
        return Object.freeze({
          path: Object.freeze([...node.path]),
          hasOperations: tsResources.includes(tsResource),
          ts: Object.freeze({
            resource: tsResource,
            accessor: accessorIdent(node.segment, "js"),
            resourceClass: tsClasses.get(tsResource)?.sync ?? "ApiResource",
          }),
          py: Object.freeze({
            resource: pyResource,
            accessor: accessorIdent(node.segment, "py"),
            resourceClass: pyClasses.get(pyResource)?.sync ?? "ApiResource",
            asyncResourceClass: pyClasses.get(pyResource)?.async ?? "AsyncApiResource",
          }),
          children: Object.freeze(node.children.map((child) => nsIdentOf(child, "js"))),
        });
      })
    : undefined;
  const cliSpelling = cliNames(api.resources.flatMap((resource) => resource.operations.map((op) => ({
    resource: surfaceNs(op, "js", naming, resource.name),
    method: tsAliases.get(opKey(resource, op)) ?? resourceAlias(op, "js", naming),
  }))));
  let cliIndex = 0;
  const operations = api.resources.flatMap((resource) => resource.operations.map((op): SurfaceOperationPlan => {
    const key = opKey(resource, op);
    const cli = cliSpelling[cliIndex++]!;
    const tsResource = surfaceNs(op, "js", naming, resource.name);
    const pyResource = surfaceNs(op, "py", naming, resource.name);
    const tsMethod = tsAliases.get(key) ?? resourceAlias(op, "js", naming);
    const pyMethod = pyAliases.get(key) ?? resourceAlias(op, "py", naming);
    return Object.freeze({
      operationId: op.id,
      method: op.method.toUpperCase(),
      path: op.path,
      kind: op.kind,
      sourceResource: resource.name,
      raw: Object.freeze({ ts: tsIds.get(key) ?? jsIdent(op.id), py: pyIds.get(key) ?? pyIdent(op.id) }),
      ...(op.body ? (() => {
        const body = resolveSchema(op.body, api.schemas);
        return { requestBody: Object.freeze({
          required: op.bodyRequired,
          nullable: body.kind === "any" || Boolean(body.nullable),
        }) };
      })() : {}),
      semantic: Object.freeze({
        ts: Object.freeze({ resource: tsResource, method: tsMethod, resourceClass: tsClasses.get(tsResource)?.sync ?? "ApiResource" }),
        py: Object.freeze({
          resource: pyResource,
          method: pyMethod,
          resourceClass: pyClasses.get(pyResource)?.sync ?? "ApiResource",
          asyncResourceClass: pyClasses.get(pyResource)?.async ?? "AsyncApiResource",
          inputs: pythonSemanticInputs(api, op, sanitize),
        }),
      }),
      cli: Object.freeze({ resource: cli.resource, command: cli.command }),
      mcp: Object.freeze({ resource: tsResource, verb: tsMethod }),
      docs: Object.freeze({ resource: tsResource, method: tsMethod }),
    });
  }));
  const plan: SurfacePlan = Object.freeze({
    version: 1,
    operations: Object.freeze(operations),
    ...(namespaces ? { namespaces: Object.freeze(namespaces) } : {}),
  });
  return plan;
}

/** The lockfile in force while this api's surfaces are emitted. Set once by
 *  generateSurfaces; every alias-map call site then sees the same pins without
 *  threading a parameter through twelve signatures. */
export const lockForAliases = new WeakMap<ApiIR, Lockfile>();

export function setLockForAliases(api: ApiIR, lock?: Lockfile): void {
  if (lock) lockForAliases.set(api, lock);
  else lockForAliases.delete(api);
}

function pinnedAlias(api: ApiIR, op: Operation, lang: "js" | "py"): string | undefined {
  // Hash-independent, like the frozen name: a doc edit must not move a shipped alias.
  return namingUnit(lockForAliases.get(api), op)?.alias?.[lang];
}

export function resourceAliasMaps(
  api: ApiIR,
  lang: "js" | "py",
  _sanitize: boolean,
  _ids: Map<string, string>,
  naming?: NamingOverlay,
): Map<string, string> {
  const out = new Map<string, string>();
  const usedByNs = new Map<string, Set<string>>();
  const rows: Array<{ resource: Resource; op: Operation; ns: string }> = [];
  for (const resource of api.resources) {
    for (const op of resource.operations) {
      const ns = surfaceNs(op, lang, naming, resource.name);
      rows.push({ resource, op, ns });
      if (!usedByNs.has(ns)) usedByNs.set(ns, new Set());
    }
  }
  // Locked aliases are reserved before anything else so an unlocked sibling's
  // fallback can never steal an established name.
  for (const row of rows) {
    const pinned = pinnedAlias(api, row.op, lang);
    if (pinned === undefined) continue;
    // A hand-edited or corrupt lock must not smuggle a non-identifier or a
    // reserved member onto the surface; a pin the sanitizer would rewrite is
    // ignored and the ladder re-derives.
    if (aliasIdent(pinned, lang) !== pinned && (lang !== "js" || jsIdent(pinned) !== pinned)) continue;
    if (pinned === PAGER_PRIMARY[lang] || pinned === PAGER_DEPRECATED[lang]) continue;
    // The TS resource class backing field; a pin may not shadow it either.
    if (lang === "js" && pinned === "client") continue;
    const used = usedByNs.get(row.ns);
    if (used && !used.has(pinned)) {
      used.add(pinned);
      out.set(opKey(row.resource, row.op), pinned);
    }
  }
  for (const row of rows) {
    if (isPageable(row.op, api.schemas)) {
      usedByNs.get(row.ns)?.add(lang === "py" ? PAGER_PRIMARY.py : PAGER_PRIMARY.js);
      usedByNs.get(row.ns)?.add(lang === "py" ? PAGER_DEPRECATED.py : PAGER_DEPRECATED.js);
    }
  }
  for (const [ns, nsRows] of usedByNs.entries()) {
    const pageable = rows.filter((row) => row.ns === ns && isPageable(row.op, api.schemas));
    if (pageable.length > 1) {
      for (const row of pageable) nsRows.add(nsPagerName(lang, out.get(opKey(row.resource, row.op)) ?? resourceAlias(row.op, lang, naming), false));
    }
  }
  // The emitted resource classes own helper members: the TypeScript backing
  // field `client`, and the `iterate` (TS) / `stream` + `iterate` (Python)
  // helpers a namespace with exactly one stream op gets. An operation alias
  // must not shadow them.
  for (const [ns, nsRows] of usedByNs.entries()) {
    if (lang === "js") nsRows.add("client");
    if (rows.filter((row) => row.ns === ns && row.op.stream).length === 1) {
      nsRows.add("iterate");
      if (lang === "py") nsRows.add("stream");
    }
  }
  // A child namespace is a member of its parent's class.
  for (const node of naming?.plan?.nodes.values() ?? []) {
    const used = usedByNs.get(nsIdentOf(node.resource, lang));
    if (!used) continue;
    for (const child of node.children) {
      const segment = naming?.plan?.nodes.get(child)?.segment;
      if (segment) used.add(accessorIdent(segment, lang));
    }
  }
  for (const { resource, op, ns } of rows) {
    if (out.has(opKey(resource, op))) continue;
    const used = usedByNs.get(ns) ?? new Set<string>();
    let preferred = resourceAlias(op, lang, naming);
    if (lang === "py") preferred = pyIdent(preferred);
    const fallbacks = op.graphql ? undefined : nameSurfaceOperation(op, naming).fallbacks;
    out.set(opKey(resource, op), takeResourceAlias(op, preferred, used, lang, fallbacks));
  }
  return out;
}

/** The IR resource that owns a GraphQL op, for call sites without one in scope. */
export function gqlResourceOf(api: ApiIR, op: Operation): string | undefined {
  if (!op.graphql) return undefined;
  return api.resources.find((resource) => resource.operations.includes(op))?.name;
}

export function surfaceNs(op: Operation, lang: "js" | "py", naming?: NamingOverlay, gqlResource?: string): string {
  // A GraphQL op's route is always POST /graphql, so the path classifier cannot
  // name it; the SDL front end already grouped ops by the type graph.
  const resource = op.graphql && gqlResource ? gqlResource : nameSurfaceOperation(op, naming).resource;
  return nsIdentOf(resource, lang);
}

/** The operations of each namespace an SDK emits, in resource order (the model's namespaces). */
export function groupSurfaceEntries(
  planned: LegacyNames,
  api: ApiIR,
  target: "ts" | "python",
  conventional?: boolean,
): Array<[string, Array<{ resource: Resource; op: Operation }>]> {
  const groups = new Map<string, Array<{ resource: Resource; op: Operation }>>();
  for (const resource of api.resources) {
    for (const op of orderOperations(resource.operations, conventional)) {
      const ns = legacyMember(planned, op, target).namespace;
      const rows = groups.get(ns) ?? [];
      rows.push({ resource, op });
      groups.set(ns, rows);
    }
  }
  return [...groups.entries()];
}

export function aliasName(maps: Map<string, string>, resource: Resource, op: Operation): string {
  return maps.get(opKey(resource, op)) ?? op.kind;
}

export function camelToSnake(raw: string): string {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .toLowerCase();
}

export function pagerMethodId(
  op: Operation,
  lang: "js" | "py",
  sanitize: boolean,
  ids?: Map<string, string>,
  resourceName?: string,
  kind: "primary" | "deprecated" = "primary",
): string {
  const base = methodId(op, lang, sanitize, ids, resourceName);
  let candidate: string;
  if (lang === "js") {
    const prefix = kind === "primary" ? "paginate" : "listAll";
    candidate = base.startsWith("list") ? `${prefix}${base.slice(4)}` : `${prefix}${base[0]?.toUpperCase()}${base.slice(1)}`;
  } else {
    const prefix = kind === "primary" ? "paginate" : "list_all";
    const snake = camelToSnake(base);
    candidate = snake.startsWith("list_")
      ? `${prefix}_${snake.slice(5)}`
      : snake.startsWith("list") && snake.length > 4
        ? `${prefix}_${snake.slice(4)}`
        : `${prefix}_${snake}`;
  }
  // A pager shares its class with every base method, and the candidate derivation is not
  // injective: distinct base ids can collapse to one pager name (py snake-casing folds
  // list_things/listThings together; js folds foo/listFoo into paginateFoo). Python would
  // silently last-def-win and page the wrong endpoint. Dedupe in a per-ids-map space seeded
  // with every base id, memoized per (lang, kind, base) so sync/async classes and the
  // namespace exposure all agree on the same name.
  if (ids) {
    let state = pagerIdState.get(ids);
    if (!state) {
      state = { used: new Set(ids.values()), assigned: new Map() };
      pagerIdState.set(ids, state);
    }
    const key = `${lang}\0${kind}\0${base}`;
    const memo = state.assigned.get(key);
    if (memo) return memo;
    const name = uniqueIdent(candidate, state.used);
    state.assigned.set(key, name);
    return name;
  }
  return candidate;
}

const pagerIdState = new WeakMap<Map<string, string>, { used: Set<string>; assigned: Map<string, string> }>();

/** JSON body pagination is explicit in the IR and carries its own pager. Any other
 * request-body slot, including an optional one, occupies the query position that
 * pagers inject into, and GraphQL variables still have no generic pager contract. */
function requiresUnsupportedPagerBody(op: Operation): boolean {
  if (op.graphql) return true;
  if (op.pagination?.location === "body") return op.bodyEncoding !== undefined && op.bodyEncoding !== "json";
  return Boolean(op.body);
}

/**
 * Which list ops get an async-generator pager. Emission requires declared continuation
 * authority and a response row shape. JSON body pagination carries its own stable clone;
 * other body-bearing operations and GraphQL remain on the plain operation method, which
 * still exists and can receive an explicit body and query.
 */
function listResponseField(op: Operation, schemas: Record<string, Schema>): Schema | undefined {
  const direct = unionArraySchema(op.success, schemas);
  if (direct) return direct;
  const path = op.pagination?.itemsPath ?? listItemsPath(op.success, schemas);
  if (path === "$") return op.success;
  let current = op.success;
  for (const segment of pathSegments(path)) {
    const object = asObject(current, schemas);
    const field = object?.properties[segment];
    if (!field) return undefined;
    current = field;
  }
  return current;
}

function hasListResponseShape(op: Operation, schemas: Record<string, Schema>): boolean {
  const field = listResponseField(op, schemas);
  if (!field) return false;
  // An explicit pagination contract is authoritative even when the response
  // envelope is intentionally loose and rows must be located at runtime.
  if (op.pagination) return true;
  if (unionArraySchema(field, schemas)) return true;
  return false;
}

export function isPageable(op: Operation, schemas: Record<string, Schema>): boolean {
  return Boolean(op.pagination) && op.kind === "list" && op.pathParams.length === 0 && !op.stream
    && !requiresUnsupportedPagerBody(op) && hasListResponseShape(op, schemas);
}

export function classicToolName(ns: string, verb: string, taken: Set<string>): string {
  const base = `${ns}_${verb}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
  let name = base;
  for (let i = 2; taken.has(name); i += 1) name = `${base.slice(0, 61)}_${i}`;
  taken.add(name);
  return name;
}

export function kitSourceName(api: ApiIR): "openapi.yaml" | "schema.graphql" {
  return api.source.openapi === "graphql" ? "schema.graphql" : "openapi.yaml";
}

export interface GenerateResult {
  files: Record<string, string>;
  /** Things the operator should know about the generated kit, printed by `generate`. */
  notices?: string[];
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

/** Which registries the project declared: explicit, else an explicit registry name in `publish`. */
export function declaredRegistries(options: GenerateOptions | undefined): { npm: boolean; pypi: boolean } {
  return options?.registries ?? { npm: Boolean(options?.publish?.npm?.name), pypi: Boolean(options?.publish?.pypi?.distribution) };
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

function generateKitProject(api: ApiIR, floor: string, mode: McpMode, publish?: PublishConfig): string {
  const auth = authOf(api).kind !== "none";
  const sourceName = kitSourceName(api);
  return `# ${api.name} kit. You own this folder.
${auth ? "# Token comes from the environment named in api.tokenEnv. Do not commit it.\n" : ""}

name: ${JSON.stringify(api.name)}

api:
  spec: ./${sourceName}
${auth ? `  tokenEnv: ${kitBrand(api).apiKeyEnv}\n` : ""}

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

/** The published version: the spec's own version when npm and Python can both
 *  represent it deterministically, else 0.1.0.
 *  A date-styled API version (Stripe's 2026-07-29.dahlia) is real information but
 *  not a package version; it stays visible in the README header. */
export function kitVersion(api: ApiIR, override?: string): string {
  if (override) {
    if (!isPortablePackageVersion(override)) throw new Error(`publish version ${override} is not portable across npm and Python`);
    return override;
  }
  return isPortablePackageVersion(api.version) ? api.version : "0.1.0";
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
  // The written lock pins the surfaces' final aliases, read from the model.
  recordAliases(lock, api, (_resource, op, lang) => legacyMember(planned, op, lang === "js" ? "ts" : "python").method);
  const surfacePlan = planned.surface;
  const errorNames = options?.naming?.errors;
  // Read once: the TSDoc examples and the docs share these hints (the projection of the view's graph).
  const hints = options?.exampleHints ?? viewExampleHints(api, options?.specText);
  let sdkMarked = generateTsSdkMarked(api, planned, options?.style, lock, tsSdkBrand(api, identity, options?.publish), hints, emitted);
  const pyOut = generatePySdk(api, options?.pythonLie, planned, pythonFloor, options?.style, lock, {
    distribution: identity.packages.pypi,
    importName: identity.packages.pyImport,
    version: identity.version,
    tokenEnv: options?.tokenEnv,
  }, emitted);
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
    files["lockstep.yaml"] = generateKitProject(api, pythonFloor, mode, declaredPublish(options));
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
  return { files, ...(mcpPlan.notices.length ? { notices: mcpPlan.notices } : {}) };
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
  return buildSurfacePlan(api, true, naming).operations.map((row) => ({
    operationId: row.operationId,
    method: row.method,
    path: row.path,
    resource: lang === "py" ? row.semantic.py.resource : row.semantic.ts.resource,
    name: lang === "py" ? row.semantic.py.method : row.semantic.ts.method,
    kind: row.kind,
  }));
}
