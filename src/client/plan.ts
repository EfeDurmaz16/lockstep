/**
 * planClient (design-pr3 3.10 and 4.10): the only function that decides a
 * name, an env variable, a package name, a call shape, a page strategy, an
 * auth plan, a retry policy, a safety class or an example value. The graph
 * says what the spec says; the model says what the kit will be.
 *
 * Pure: no file read, no environment read, no clock, no module state. The
 * same graph, config and lock give the same model, byte for byte when
 * serialized. Everything returned is frozen.
 *
 * Authority, highest first. A lock pin wins its slot on every target. Then
 * names.operations in lockstep.yaml, the legacy naming: overlay,
 * x-lockstep-name, an owner hint, inference (src/client/names/solve.ts).
 * Pagination in lockstep.yaml outranks the graph's (declared, owner hint or
 * inferred). Idempotency keys are the caller's unless the config says
 * `when-declared` (DECISIONS 2026-08-25). A spec that declares no auth scheme
 * gets a bearer fallback unless the config says `none` (decision 3).
 */
import { IDEMPOTENCY_HEADER, successAnswersNothing, type BodyEncoding } from "../ir.js";
import type { McpMode } from "../kit/options.js";
import type { OperationKey } from "../match/key.js";
import type { ProjectConfig, PublishConfig } from "../project.js";
import type { NamingOverlay } from "./names/overlay.js";
import { declEdges, indexGraph } from "../graph/index.js";
import { arrayOf, bodyTypeOf, declaredPathWires, objectOf, sentMedia, successBodyOf, unknownUse, v1ResourceGrouping } from "../graph/resolve.js";
import { deepFreeze } from "../graph/schema.js";
import { graphDigest } from "../graph/hash.js";
import {
  isTypeRef,
  type ApiGraph,
  type AuthModel,
  type GraphIndex,
  type MediaBody,
  type OperationNode,
  type PaginationFact,
  type ParamDecl,
  type TypeId,
  type Use,
  type ValuePath,
} from "../graph/types.js";
import type { LockUnitV2, LockV2 } from "../lock/v2.js";
import { exampleValues } from "./examples.js";
import { goldenPath } from "./golden-path.js";
import { kitIdentity, type IdentityConfig } from "./identity.js";
import { binaryMultipartBody, buildLedger, targetsWithoutMethod } from "./ledger.js";
import type {
  AuthPlan,
  ClientModel,
  ContractBodyEncoding,
  CredentialPlacement,
  IdempotencyPolicy,
  KitIdentity,
  OperationContract,
  PageStrategy,
  PartialSymbols,
  ResourceNode,
  ResponseShape,
  RetryPolicy,
  TargetSymbol,
  TypeSymbol,
  WireField,
} from "./model.js";
import { CLIENT_FORMAT } from "./model.js";
import { classicToolNames, mcpSlugOf, spellFields, spellPagers, spellTarget, spellTypes, SPELL_ORDER, type CommandFlagsOwned, type SpellRow } from "./names/collisions.js";
import { flatIdent, nameInputs, planNames, type CanonicalName, type CanonicalPlan, type FrozenName, type LegacyNaming, type NameInput, type NamesConfig } from "./names/solve.js";
import { camel, words } from "./names/words.js";
import { resourceTree } from "./resources.js";
import { safetyOf, selectsOperation, type SafetyConfig, type SafetySelectorNames } from "./safety.js";
import { PROFILES, TARGETS, type TargetId } from "./targets/registry.js";
import { operationUnitKeys, pinnedOperationUnit, typeUnitKeyFor } from "./units.js";
import { spellInputTypes } from "./names/inputs.js";
import { transportPlan } from "./transport.js";
import { sdkConfigOf, type SdkConfig } from "../emit/config.js";
import { contextParams, type ContextConfig } from "./context.js";
import { operationLinks } from "./links.js";
import { cliFieldFlags, type CliFlagChoice } from "./cli-verbs.js";
import type { LedgerRow } from "./ledger.js";

export interface ClientConfig {
  identity: IdentityConfig;
  /** lockstep.yaml `names:`. */
  names?: NamesConfig;
  /** lockstep.yaml `naming:` (still honored). */
  naming?: LegacyNaming;
  mcpMode: McpMode;
  /** Default mint "never": the key is the caller's (DECISIONS 2026-08-25). */
  idempotency?: { mint?: "never" | "when-declared"; header?: string };
  /** Default "bearer" (decision 3): a spec with no scheme sends `Authorization: Bearer` when the credential is set. */
  auth?: { fallback?: "bearer" | { header: string } | "none" };
  safety?: SafetyConfig;
  /** By operationId or OperationKey. Outranks the graph's pagination, hints included. */
  pagination?: Record<string, PaginationFact>;
  /** Default true (decision 2). */
  readOwnerHints?: boolean;
  /** Default "nested" (decision 4). generationClientConfig passes "flat" (the test kits of test/helpers/kit-gen.ts plan with it). */
  defaultNesting?: "flat" | "nested";
  /** The MCP server's name from the project's `mcp:` block: every tool name starts with it. Default: the API title. */
  mcpServerName?: string;
  /** lockstep.yaml `sdk:` (src/emit/config.ts): the transport and emitter settings of the generated SDKs. */
  sdk?: SdkConfig;
  /**
   * lockstep.yaml `cli:` (design-pr7 4.2). `context` adds, removes or sets the share of context parameters
   * (src/client/context.ts); `flags` renames one field's flag, keyed "<operationId or OperationKey>#<WireField.id>";
   * `verbs: standard` opts a kit with pinned names into the standard verbs (decision D6). Only `context` is read
   * by the planner today; `flags` and `verbs` are carried for the CLI front (stage c1).
   */
  cli?: CliConfig;
  /**
   * Which CLI command tree the planner spells (design-pr7 5.5, decision D6). "flat", the default: `<group>
   * <command>` from the TypeScript names, the only layout the legacy CLI renderer (src/cli-kit) dispatches.
   * "standard": nested groups from the route, the standard verb per kind, the reserved-flag rule, context
   * parameters out of the positionals, and every flat spelling kept as a hidden alias. The generation sets it
   * when the CLI comes from the contract renderer; stage x1-switch-cut makes "standard" the default.
   */
  cliTree?: "flat" | "standard";
}

export interface CliConfig {
  readonly context?: ContextConfig;
  readonly flags?: Readonly<Record<string, string>>;
  readonly verbs?: "pinned" | "standard";
}

/** Retries the generated runtimes make on a retryable call: 408, 409, 429 and the 5xx they meet. */
const RETRY_STATUSES: readonly number[] = Object.freeze([408, 409, 429, 500, 502, 503, 504]);
const SENDABLE_KINDS = new Set(["bearer", "basic", "apiKey", "inferredHeaderKey", "oauth2", "openIdConnect"]);

/* ------------------------------------------------------------------------
 * Config.
 * --------------------------------------------------------------------- */

/**
 * The auth fallback for a spec that declares no scheme: the project's `auth.fallback`, else its `mcp.auth`
 * (`none` or `header:<name>`), the older setting that said the same thing for the MCP server alone and is read
 * as an alias of `auth.fallback` for every surface. Absent: the bearer default (decision 3).
 */
function fallbackOf(project: ProjectConfig | undefined): ClientConfig["auth"] {
  const declared = project?.auth?.fallback;
  if (declared !== undefined) return { fallback: declared };
  const raw = project?.mcp?.auth;
  if (raw === "none") return { fallback: "none" };
  if (raw?.startsWith("header:")) return { fallback: { header: raw.slice("header:".length) } };
  return undefined;
}

/**
 * The planner's settings from the project file (design-pr3 3.10) and the command line. Reads `api.tokenEnv`,
 * `publish:`, `names:` and `naming:`, `generate.mcp`, `mcp.serverName`, `hints:`, `safety:`, `pagination:`,
 * `idempotency:` and `auth:`. `name:` is not read: kit names stay the spec's until the owner opts in.
 */
export function clientConfigOf(project: ProjectConfig | undefined, flags?: { mcpMode?: McpMode; version?: string }): ClientConfig {
  const naming = project?.naming;
  const legacy = naming?.resources || naming?.methods ? { ...(naming.resources ? { resources: naming.resources } : {}), ...(naming.methods ? { methods: naming.methods } : {}) } : undefined;
  const auth = fallbackOf(project);
  return {
    identity: {
      ...(project?.tokenEnv ? { tokenEnv: project.tokenEnv } : {}),
      ...(project?.publish ? { publish: project.publish } : {}),
      ...(flags?.version ? { version: flags.version } : {}),
    },
    ...(naming?.names ? { names: naming.names } : {}),
    ...(legacy ? { naming: legacy } : {}),
    mcpMode: flags?.mcpMode ?? project?.mcpMode ?? "code",
    ...(project?.idempotency ? { idempotency: { ...project.idempotency } } : {}),
    ...(auth ? { auth } : {}),
    ...(project?.safety || project?.mcp?.destructive?.length
      ? { safety: { ...(project.safety ? { operations: { ...project.safety } } : {}), ...(project.mcp?.destructive?.length ? { destructive: [...project.mcp.destructive] } : {}) } }
      : {}),
    ...(project?.pagination ? { pagination: { ...project.pagination } } : {}),
    ...(project?.hints !== undefined ? { readOwnerHints: project.hints } : {}),
    ...(project?.mcp?.serverName ? { mcpServerName: project.mcp.serverName } : {}),
    ...(project?.sdk ? { sdk: sdkConfigOf(project) } : {}),
    ...(project?.cli ? { cli: project.cli } : {}),
  };
}

/** The names a `mcp.destructive` selector may use for one operation: the dotted names, the TypeScript path and the tool names. */
function safetySelectorNames(node: OperationNode, name: CanonicalName, symbols: Partial<Record<TargetId, TargetSymbol>>, classic: string | undefined): SafetySelectorNames {
  const ids = new Set<string>([name.full]);
  if (name.flat) ids.add(`${name.flat.resource}.${name.flat.method}`);
  if (symbols.ts?.path.length) ids.add(symbols.ts.path.join("."));
  if (symbols.mcp?.name) ids.add(symbols.mcp.name);
  if (classic) ids.add(classic);
  return { key: node.key, ...(node.operationId ? { operationId: node.operationId.value } : {}), ids: [...ids] };
}

/** Planner settings a generation may set beyond the compat defaults; the product path sets nesting and owner hints (M1.7). */
export type PlannerSettings = Partial<Pick<ClientConfig, "defaultNesting" | "readOwnerHints" | "auth" | "idempotency" | "safety" | "pagination" | "cli" | "cliTree">>;

/** What a generation hands the planner: generate's naming overlay, identity and MCP options, and planner settings. */
export interface GenerationSettings {
  readonly naming?: NamingOverlay;
  readonly tokenEnv?: string;
  readonly publish?: PublishConfig;
  readonly mcpMode?: McpMode;
  readonly mcpServer?: { readonly serverName?: string };
  readonly client?: PlannerSettings;
}

/**
 * The planner's config for one generation. The defaults are the compat ones (flat names, owner hints off), which
 * give the names every kit shipped before the client model; `client` overrides them.
 */
export function generationClientConfig(settings: GenerationSettings = {}): ClientConfig {
  const naming = settings.naming;
  const legacy = naming?.resources || naming?.methods
    ? { ...(naming.resources ? { resources: naming.resources } : {}), ...(naming.methods ? { methods: naming.methods } : {}) }
    : undefined;
  return {
    identity: {
      ...(settings.tokenEnv ? { tokenEnv: settings.tokenEnv } : {}),
      ...(settings.publish ? { publish: settings.publish } : {}),
    },
    ...(naming?.names ? { names: naming.names } : {}),
    ...(legacy ? { naming: legacy } : {}),
    mcpMode: settings.mcpMode ?? "code",
    defaultNesting: "flat",
    readOwnerHints: false,
    ...(settings.mcpServer?.serverName ? { mcpServerName: settings.mcpServer.serverName } : {}),
    ...settings.client,
  };
}

/**
 * The product defaults (design-pr3 decisions 2 and 4) with the project's planner blocks: nested resources with flat
 * deprecated aliases, owner hints read unless `hints: off`, and the project's auth, idempotency, safety and
 * pagination settings. `lockstep generate` plans with these; the compat defaults stay flat with hints off.
 */
export function productPlannerSettings(project: ProjectConfig | undefined): PlannerSettings {
  const config = clientConfigOf(project);
  return {
    defaultNesting: "nested",
    readOwnerHints: config.readOwnerHints ?? true,
    ...(config.auth ? { auth: config.auth } : {}),
    ...(config.idempotency ? { idempotency: config.idempotency } : {}),
    ...(config.safety ? { safety: config.safety } : {}),
    ...(config.pagination ? { pagination: config.pagination } : {}),
    ...(config.cli ? { cli: config.cli } : {}),
  };
}

/* ------------------------------------------------------------------------
 * Reading the graph.
 * --------------------------------------------------------------------- */

/** The success media a client answers with (its kind decides the response shape): the picked media type, else the first JSON one, else the first typed one. */
/** The media a success answers with: the chosen media type, else the JSON one, else the first that declares a type. */
export function answerMedia(node: OperationNode, index: GraphIndex): MediaBody | undefined {
  if (!node.success || node.success.empty) return undefined;
  const content = index.response(node.success.response).content;
  return content.find((media) => media.mediaType === node.success?.mediaType)
    ?? content.find((media) => media.kind === "json")
    ?? content.find((media) => media.type !== undefined);
}

/** The rows of a list answer at `itemsPath` (listResponseField): the body when it is an array, else the field the path names. */
function listField(success: Use, itemsPath: ValuePath, index: GraphIndex): Use | undefined {
  if (arrayOf(success, index)) return success;
  let current = success;
  for (const segment of itemsPath) {
    const field = objectOf(current, index)?.fields.find((candidate) => candidate.wire === String(segment));
    if (!field) return undefined;
    current = field.type;
  }
  return current;
}

/**
 * The isPageable rule: a list with a page strategy, no stream, a row field at
 * the items path, and no request body besides a JSON one that carries the page
 * slot. Path parameters travel with every page (design-pr6 4.12: the stepper
 * edits only its own slot). An operation whose strategy the owner declared (an
 * extension or the project config) pages whatever its kind: a POST search that
 * declares `x-fern-pagination` is a list the owner named. GraphQL has no pager yet.
 */
function pageableOf(node: OperationNode, page: { fact: PaginationFact; source: PageStrategy["source"] } | undefined, index: GraphIndex): boolean {
  if (!page || node.stream || node.graphql) return false;
  const pagination = page.fact;
  if (node.kind.value !== "list" && page.source !== "owner-hint" && page.source !== "config") return false;
  const slot = "in" in pagination.scheme ? pagination.scheme.in : undefined;
  if (slot?.in === "body") {
    if (node.body?.encoding !== undefined && node.body.encoding !== "json") return false;
  } else if (node.body) return false;
  // v1 types an undeclared success body as `any`, and pages it when the items path is the body itself.
  const success = successBodyOf(node, index) ?? unknownUse(node.pointer);
  return listField(success, pagination.itemsPath, index) !== undefined;
}

function nonJsonSuccess(node: OperationNode): boolean {
  return node.success?.mediaType !== undefined && !/json/i.test(node.success.mediaType);
}

function spellRowOf(node: OperationNode, input: NameInput, pageable: boolean, index: GraphIndex): SpellRow {
  const success = successBodyOf(node, index);
  const answersArray = success !== undefined && index.resolve(success).decl?.shape.kind === "array";
  const jsonValue = !node.stream && !nonJsonSuccess(node);
  return {
    key: node.key,
    operationId: input.operationId,
    idAuthored: input.idAuthored,
    method: node.route.method,
    path: node.route.path,
    pathParams: declaredPathWires(node),
    ...(node.graphql ? { graphql: { field: node.graphql.field, resource: input.resource } } : {}),
    stream: node.stream !== undefined,
    pageable,
    rows: jsonValue && (pageable || answersArray),
    goPager: pageable && jsonValue,
    kind: node.kind.value,
  };
}

/* ------------------------------------------------------------------------
 * The lock.
 * --------------------------------------------------------------------- */

/** The engine's frozen key: method, wire path and operationId (solve.ts operationKey). */
function engineKey(input: NameInput): string {
  return `${input.method.toUpperCase()} ${input.path} ${input.operationId}`;
}

/* ------------------------------------------------------------------------
 * One operation.
 * --------------------------------------------------------------------- */

/** Path parameters in the order the route names them; one the route does not name keeps its declared place after. */
function pathOrder(node: OperationNode): ParamDecl[] {
  const routeOffset = (param: ParamDecl): number => {
    const found = node.route.path.indexOf(`{${param.wire}}`);
    return found < 0 ? Number.MAX_SAFE_INTEGER : found;
  };
  return node.params
    .filter((param) => param.in === "path")
    .map((param, declared) => ({ param, declared, at: routeOffset(param) }))
    .sort((left, right) => left.at - right.at || left.declared - right.declared)
    .map((row) => row.param);
}

type Field = Omit<WireField, "symbols">;

function isBodyEncoding(kind: string): kind is BodyEncoding {
  return kind === "json" || kind === "form" || kind === "multipart";
}

function roleOf(param: { in: string; wire: string }, node: OperationNode, page: PaginationFact | undefined): WireField["role"] {
  if (param.in === "path" && node.route.path.replace(/\/+$/, "").endsWith(`{${param.wire}}`)) return "identity";
  if (param.in === "header" && (param.wire.toLowerCase() === IDEMPOTENCY_HEADER || param.wire === node.retry.idempotencyHeader?.value)) return "idempotency-key";
  if (!page) return undefined;
  const location = param.in === "body" ? "body" : param.in;
  if (page.limit && page.limit.in === location && page.limit.name === param.wire) return "page-size";
  const slot = "in" in page.scheme ? page.scheme.in : undefined;
  if (slot && slot.in === location && slot.name === param.wire) {
    if (page.scheme.kind === "page") return "page";
    if (page.scheme.kind === "offset") return "offset";
    return "cursor";
  }
  return undefined;
}

function paramField(param: ParamDecl, node: OperationNode, page: PaginationFact | undefined): Field {
  const role = roleOf(param, node, page);
  const doc = param.doc?.description ?? param.doc?.summary;
  return {
    id: `${param.in}:${param.wire}`,
    in: param.in,
    wire: param.wire,
    type: param.type,
    required: param.required || param.in === "path",
    style: param.style,
    ...(role ? { role } : {}),
    ...(param.default !== undefined ? { default: param.default } : {}),
    ...(doc ? { doc } : {}),
    ...(param.deprecated ? { deprecated: param.deprecated.message ?? "deprecated" } : {}),
  };
}

/** Header names the auth plan sends for this operation: its API key headers, declared or inferred. Lower case. */
function authHeadersOf(graph: ApiGraph, node: OperationNode): Set<string> {
  const out = new Set<string>();
  for (const requirement of node.auth.requirements) {
    for (const { scheme } of requirement.schemes) {
      const declared = graph.auth.schemes.get(scheme);
      if ((declared?.kind === "apiKey" && declared.in === "header") || declared?.kind === "inferredHeaderKey") out.add(declared.name.toLowerCase());
    }
  }
  return out;
}

/**
 * A parameter no caller passes: a one-value constant the client sends on its own
 * (`dispatch`), or a header the auth plan fills. The legacy view drops the same
 * ones (src/graph/legacy.ts), so the SDKs, the CLI and the MCP tools never list them.
 */
function callerPasses(param: ParamDecl, node: OperationNode, authHeaders: ReadonlySet<string>): boolean {
  if (param.in === "query") return !(param.wire in (node.dispatch?.query ?? {}));
  if (param.in === "header") return !(param.wire in (node.dispatch?.headers ?? {})) && !authHeaders.has(param.wire.toLowerCase());
  return true;
}

/** Path fields in URL order, then query, header, cookie, then body fields; the body mode with them. */
function fieldsOf(graph: ApiGraph, node: OperationNode, index: GraphIndex, page: PaginationFact | undefined): { fields: Field[]; mode?: "fields" | "value"; body?: MediaBody } {
  const fields: Field[] = pathOrder(node).map((param) => paramField(param, node, page));
  const authHeaders = authHeadersOf(graph, node);
  for (const location of ["query", "header", "cookie"] as const) {
    for (const param of node.params) if (param.in === location && callerPasses(param, node, authHeaders)) fields.push(paramField(param, node, page));
  }
  const body = sentMedia(node.body);
  if (!body) return { fields };
  // pythonSemanticInputs, for every target: a body that resolves to an object with fields is passed field by field.
  const decl = body.type ? index.resolve(body.type).decl : undefined;
  if (decl?.shape.kind === "object" && decl.shape.fields.length > 0) {
    for (const field of decl.shape.fields) {
      const role = roleOf({ in: "body", wire: field.wire }, node, page);
      const doc = field.doc?.description ?? field.doc?.summary;
      fields.push({
        id: `body:${field.wire}`,
        in: "body",
        wire: field.wire,
        type: field.type,
        required: field.required,
        ...(role ? { role } : {}),
        ...(field.default !== undefined ? { default: field.default } : {}),
        ...(doc ? { doc } : {}),
        ...(field.deprecated ? { deprecated: field.deprecated.message ?? "deprecated" } : {}),
      });
    }
    return { fields, mode: "fields", body };
  }
  fields.push({ id: "body", in: "body", wire: "body", type: body.type ?? unknownUse(body.pointer), required: node.body?.required ?? false });
  return { fields, mode: "value", body };
}

function responseOf(node: OperationNode, index: GraphIndex, fields: readonly Field[]): ResponseShape {
  const media = answerMedia(node, index);
  if (node.stream) {
    const event = node.stream.event;
    if (node.stream.alsoJson) {
      const json = index.response(node.success!.response).content.find((entry) => entry.kind === "json")?.type ?? media?.type;
      // The caller picks the stream with a `stream` field: in the body when the body has one, else in the query.
      const flag = fields.some((field) => field.id === "query:stream") && !fields.some((field) => field.id === "body:stream")
        ? { in: "query" as const, name: "stream" }
        : { in: "body" as const, name: "stream" };
      if (json) return { kind: "jsonOrSse", type: json, ...(event ? { event } : {}), flag };
    }
    return { kind: "sse", ...(event ? { event } : {}) };
  }
  if (!media) {
    // No declared content: empty when the success answers nothing (successAnswersNothing), else a read whose body
    // the spec did not describe, decoded as unknown (an empty body is still undefined).
    const status = node.success?.status;
    const empty = status === undefined || successAnswersNothing(node.route.method, status, true);
    return empty ? { kind: "empty" } : { kind: "json", type: unknownUse(node.pointer) };
  }
  if (media.kind === "text") return { kind: "text" };
  if (media.kind === "bytes" || media.kind === "other" || nonJsonSuccess(node)) return { kind: "bytes", media: media.mediaType };
  if (media.type) return { kind: "json", type: media.type };
  // A declared JSON answer with no schema still carries a body: it decodes as unknown, never as nothing (data loss).
  return media.kind === "json" ? { kind: "json", type: unknownUse(media.pointer) } : { kind: "empty" };
}

function placementOf(auth: AuthModel, scheme: string): CredentialPlacement | undefined {
  const decl = auth.schemes.get(scheme);
  if (!decl) return undefined;
  switch (decl.kind) {
    case "bearer":
    case "oauth2":
    case "openIdConnect":
      return "bearer";
    case "basic": return "basic";
    case "apiKey": return decl.in === "header" ? { header: decl.name } : decl.in === "query" ? { query: decl.name } : { cookie: decl.name };
    case "inferredHeaderKey": return { header: decl.name };
    case "unsupported": return undefined;
  }
}

/**
 * authPlan (4.12): an alternative is kept when a client can send every scheme
 * in it (bearer, basic, an API key, or an OAuth2 or OpenID Connect token sent as
 * a bearer, as the runtimes do). The first scheme of an alternative reads the
 * one credential name; a scheme sent beside it reads its own. A spec that
 * declares no scheme gets the fallback.
 */
function authPlanOf(graph: ApiGraph, node: OperationNode, identity: KitIdentity, config: ClientConfig): AuthPlan {
  const alternatives: { scheme: string; env: string; placement: CredentialPlacement }[][] = [];
  const dropped: string[] = [];
  let open = false;
  for (const requirement of node.auth.requirements) {
    if (!requirement.schemes.length) {
      open = true;
      continue;
    }
    const sendable = requirement.schemes.every((entry) => SENDABLE_KINDS.has(graph.auth.schemes.get(entry.scheme)?.kind ?? ""));
    if (!sendable) {
      dropped.push(requirement.schemes.map((entry) => entry.scheme).join(" + "));
      continue;
    }
    alternatives.push(requirement.schemes.map((entry, position) => ({
      scheme: entry.scheme,
      env: position === 0 ? identity.credentialEnv : identity.extraCredentialEnv[entry.scheme] ?? identity.credentialEnv,
      placement: placementOf(graph.auth, entry.scheme)!,
    })));
  }
  const degraded = node.auth.degraded ?? (dropped.length ? `no generated client can send ${dropped.join(", ")}` : undefined);
  const setting = config.auth?.fallback;
  const fallback = graph.auth.schemes.size === 0 && setting !== "none"
    ? {
      placement: setting && setting !== "bearer" ? { header: setting.header } : ("bearer" as const),
      env: identity.credentialEnv,
      source: setting ? ("config" as const) : ("default" as const),
    }
    : undefined;
  return {
    required: alternatives.length > 0 && !open,
    alternatives,
    ...(fallback ? { fallback } : {}),
    ...(degraded ? { degraded } : {}),
  };
}

function retryOf(node: OperationNode, config: ClientConfig): { retry: RetryPolicy; idempotency: IdempotencyPolicy } {
  const header = node.retry.idempotencyHeader?.value ?? config.idempotency?.header;
  const hint = node.retry.ownerHint?.value;
  const statuses = hint && (hint.statuses.length || hint.ranges.length)
    ? [...new Set([...hint.statuses, ...RETRY_STATUSES.filter((status) => hint.ranges.includes(`${Math.floor(status / 100)}XX` as never))])].sort((a, b) => a - b)
    : [...RETRY_STATUSES];
  const kind: RetryPolicy["class"] = node.retry.safe ? "safe" : node.retry.idempotent ? "idempotent" : header ? "with-key" : "never";
  return {
    retry: { class: kind, statuses, respectRetryAfter: true },
    idempotency: { ...(header ? { header } : {}), mint: config.idempotency?.mint ?? "never" },
  };
}

function pageOf(node: OperationNode, config: ClientConfig): { fact: PaginationFact; source: PageStrategy["source"]; confidence: PageStrategy["confidence"] } | undefined {
  const configured = (node.operationId ? config.pagination?.[node.operationId.value] : undefined) ?? config.pagination?.[node.key];
  if (configured) return { fact: configured, source: "config", confidence: "high" };
  if (!node.pagination) return undefined;
  return { fact: node.pagination.value, source: node.pagination.source, confidence: node.pagination.confidence };
}

/* ------------------------------------------------------------------------
 * Types.
 * --------------------------------------------------------------------- */

type Usage = TypeSymbol["usage"][number];

/** Which roles each decl plays: every decl reachable from a request, a success, an error or an event. */
function typeUsage(graph: ApiGraph): Map<TypeId, Set<Usage>> {
  const roots: Record<Usage, TypeId[]> = { input: [], output: [], error: [], event: [] };
  const addUsage = (usage: Usage, use: Use | undefined): void => {
    if (use && isTypeRef(use)) roots[usage].push(use.id);
  };
  for (const node of graph.operations.values()) {
    for (const param of node.params) addUsage("input", param.type);
    for (const media of node.body?.media ?? []) addUsage("input", media.type);
    const errors = new Set(node.errors.map((error) => error.response));
    for (const use of node.responses) {
      const decl = graph.responses.byId.get(use.response);
      if (!decl) continue;
      const usage: Usage = errors.has(use.response) ? "error" : "output";
      for (const media of decl.content) addUsage(usage, media.type);
      for (const header of decl.headers) addUsage(usage, header.type);
    }
    addUsage("output", node.stream?.event);
  }
  for (const delivery of graph.events.deliveries) addUsage("event", delivery.body);
  const out = new Map<TypeId, Set<Usage>>();
  for (const usage of ["input", "output", "error", "event"] as const) {
    const queue = [...roots[usage]];
    const seen = new Set<TypeId>();
    while (queue.length) {
      const id = queue.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const decl = graph.types.get(id);
      if (!decl) continue;
      (out.get(id) ?? out.set(id, new Set()).get(id)!).add(usage);
      for (const next of declEdges(decl)) if (!seen.has(next)) queue.push(next);
    }
  }
  return out;
}

/* ------------------------------------------------------------------------
 * planClient.
 * --------------------------------------------------------------------- */

interface Planned {
  node: OperationNode;
  input: NameInput;
  canonical: CanonicalName;
  page?: { fact: PaginationFact; source: PageStrategy["source"]; confidence: PageStrategy["confidence"] };
  pageable: boolean;
  fields: Field[];
  mode?: "fields" | "value";
  body?: MediaBody;
  unit?: LockUnitV2;
}

/** Pins per target from the lock: the pinned symbol path, its last entry the identifier. */
function lockPins(planned: readonly Planned[]): { names: Record<TargetId, Map<OperationKey, readonly string[]>>; pagers: Record<TargetId, Map<OperationKey, string>> } {
  const names = Object.fromEntries(TARGETS.map((target) => [target, new Map<OperationKey, readonly string[]>()])) as Record<TargetId, Map<OperationKey, readonly string[]>>;
  const pagers = Object.fromEntries(TARGETS.map((target) => [target, new Map<OperationKey, string>()])) as Record<TargetId, Map<OperationKey, string>>;
  for (const entry of planned) {
    const unit = entry.unit;
    if (!unit) continue;
    for (const target of TARGETS) {
      const pinned = unit.symbols[target];
      if (pinned?.name) names[target].set(entry.node.key, [...pinned.path.slice(0, -1), pinned.name]);
      const pager = unit.pager?.[target];
      if (pager) pagers[target].set(entry.node.key, pager);
    }
  }
  return { names, pagers };
}

/**
 * The legacy resource each operation is grouped under, in graph order: the one
 * the legacy IR recorded when the graph came from one (graphFromLegacyIr keeps
 * it as a group hint with no vendor), else v1's grouping as toLegacyIr applies
 * it (src/shape.ts groupResources over the method, the wire path, the tags and
 * an authored operationId).
 */
export function legacyResources(graph: ApiGraph): string[] {
  const nodes = [...graph.operations.values()];
  const grouping = v1ResourceGrouping(nodes);
  return nodes.map((node, position) => {
    const hints = node.grouping.hints;
    return (hints && !hints.vendor ? hints.group?.value[0] : undefined) ?? grouping.names[position]!;
  });
}

/**
 * The order operations are planned and listed in: legacy resources by name,
 * document order inside each, which is the order toLegacyIr lists them and
 * every legacy emitter walks them (src/shape.ts groupResources). Collision steps
 * that cross namespaces (Go service fields, CLI groups, MCP tools, docs anchors,
 * raw method ids) then land where they land in the kits today. GraphQL graphs
 * come from the SDL front end already in that order and keep it.
 */
function legacyWalkOrder(graph: ApiGraph): number[] {
  const nodes = [...graph.operations.values()];
  const positions = nodes.map((_node, position) => position);
  if (nodes.some((node) => node.graphql)) return positions;
  const resources = legacyResources(graph);
  const rank = new Map([...new Set(resources)].sort((a, b) => a.localeCompare(b)).map((name, at) => [name, at] as const));
  return positions.sort((left, right) => rank.get(resources[left]!)! - rank.get(resources[right]!)! || left - right);
}

/**
 * The standard tree's CLI flag per field of one operation (cliFieldFlags): the page size of a paged list and the
 * Idempotency-Key header take their global flags, and lockstep.yaml `cli.flags` names a field by
 * "<operationId or OperationKey>#<field id>".
 */
function cliFlagsOf(node: OperationNode, fields: readonly Omit<WireField, "symbols">[], owned: CommandFlagsOwned, configured: Readonly<Record<string, string>> | undefined): Map<string, CliFlagChoice> {
  const explicit = new Map<string, string>();
  for (const field of fields) {
    const name = configured?.[`${node.operationId?.value ?? ""}#${field.id}`] ?? configured?.[`${node.key}#${field.id}`];
    if (name !== undefined) explicit.set(field.id, name);
  }
  return cliFieldFlags(fields, {
    ...(owned.limitWire !== undefined ? { limitWire: owned.limitWire } : {}),
    ...(owned.binaryBody ? { binaryBody: true } : {}),
    ...(explicit.size ? { explicit } : {}),
  });
}

export function planClient(graph: ApiGraph, config: ClientConfig, lock?: LockV2): ClientModel {
  return planClientNames(graph, config, lock).model;
}

/** planClient, with the canonical name plan it was spelled from (the rules, reasons and alternatives `lockstep names` prints). */
export function planClientNames(graph: ApiGraph, config: ClientConfig, lock?: LockV2): { model: ClientModel; canonical: CanonicalPlan } {
  const index = indexGraph(graph);
  const identity = kitIdentity(graph, config.identity);
  const graphInputs = nameInputs(graph);
  const graphNodes = [...graph.operations.values()];
  const walk = legacyWalkOrder(graph);
  const inputs = walk.map((position) => graphInputs[position]!);
  const unitKeys = operationUnitKeys(graph);
  const nodes = walk.map((position) => graphNodes[position]!);

  const frozen = new Map<string, FrozenName>();
  const units = new Map<OperationKey, LockUnitV2>();
  nodes.forEach((node, position) => {
    const unit = pinnedOperationUnit(lock, unitKeys.get(node.key)!, node.key);
    if (!unit) return;
    units.set(node.key, unit);
    if (unit.canonical) {
      frozen.set(engineKey(inputs[position]!), {
        resource: flatIdent(unit.canonical.resourcePath),
        method: camel(unit.canonical.verb),
        resourcePath: [...unit.canonical.resourcePath],
      });
    }
  });

  const canonical: CanonicalPlan = planNames(inputs, {
    ...(config.names ? { config: config.names } : {}),
    ...(config.naming ? { legacy: config.naming } : {}),
    frozen,
    ...(config.defaultNesting ? { defaultNesting: config.defaultNesting } : {}),
    ...(config.readOwnerHints !== undefined ? { readOwnerHints: config.readOwnerHints } : {}),
  });

  const planned: Planned[] = nodes.map((node, position) => {
    const page = pageOf(node, config);
    const { fields, mode, body } = fieldsOf(graph, node, index, page?.fact);
    const unit = units.get(node.key);
    return {
      node,
      input: inputs[position]!,
      canonical: canonical.names.get(node.key)!,
      ...(page ? { page } : {}),
      pageable: pageableOf(node, page, index),
      fields,
      ...(mode ? { mode } : {}),
      ...(body ? { body } : {}),
      ...(unit ? { unit } : {}),
    };
  });
  const rows = planned.map((entry) => spellRowOf(entry.node, entry.input, entry.pageable, index));
  const pins = lockPins(planned);
  const mcpSlug = mcpSlugOf(graph.api.title, config.mcpServerName);
  const standardTree = config.cliTree === "standard";
  // The standard tree's flag for each field (design-pr7 5.5); a reserved name renamed is a degraded ledger row.
  const flagRows: LedgerRow[] = [];

  const names = {} as Record<TargetId, Map<OperationKey, TargetSymbol>>;
  for (const target of SPELL_ORDER) {
    names[target] = spellTarget(canonical, PROFILES[target], pins.names[target], {
      rows,
      ...(names.ts ? { ts: names.ts } : {}),
      mcpSlug,
      ...(standardTree ? { cliTree: "standard" as const } : {}),
      ...(config.cli?.verbs ? { cliVerbs: config.cli.verbs } : {}),
    });
  }
  const classic = classicToolNames(canonical, rows, names.ts);

  // Contracts without pager names first: the pager ladder reads the method names.
  const selectorRows: SafetySelectorNames[] = [];
  const drafts: OperationContract[] = planned.map((entry) => {
    const { node, canonical: name } = entry;
    const { retry, idempotency } = retryOf(node, config);
    const symbols: Partial<Record<TargetId, TargetSymbol>> = {};
    for (const target of TARGETS) {
      const found = names[target].get(node.key);
      if (found) symbols[target] = found;
    }
    const selectorNames = safetySelectorNames(node, name, symbols, classic.get(node.key));
    const safety = safetyOf(node, name, config.safety, selectorNames, index);
    selectorRows.push(selectorNames);
    let owned: CommandFlagsOwned = {
      pageable: entry.pageable,
      body: node.body !== undefined,
      write: node.route.method !== "get" && node.route.method !== "query",
      declaresKey: node.params.some((param) => param.in === "header" && param.wire.toLowerCase() === IDEMPOTENCY_HEADER),
      binaryBody: binaryMultipartBody(graph, node),
      ...(entry.pageable && entry.page?.fact.limit ? { limitWire: entry.page.fact.limit.name } : {}),
    };
    if (standardTree) {
      const cliFlags = cliFlagsOf(node, entry.fields, owned, config.cli?.flags);
      owned = { ...owned, cliFlags };
      for (const [id, choice] of cliFlags) {
        if (choice.how !== "renamed") continue;
        flagRows.push(Object.freeze({
          construct: "operation" as const,
          subject: node.key,
          target: "cli" as const,
          status: "degraded" as const,
          pointer: node.pointer,
          why: `field ${id} takes the flag --${choice.flag}: ${choice.reserved} is a flag the CLI owns (set cli.flags to name it)`,
        }));
      }
    }
    const spelled = TARGETS.map((target) => [target, spellFields(entry.fields, PROFILES[target], target === "cli" ? "command" : "params", owned)] as const);
    const fields: WireField[] = entry.fields.map((field) => {
      const fieldSymbols: Partial<Record<TargetId, TargetSymbol>> = {};
      for (const [target, map] of spelled) {
        const found = map.get(field.id);
        if (found) fieldSymbols[target] = found;
      }
      // A polished parameter doc in the lock (lockstep polish) wins over the spec's.
      const polished = entry.unit?.docs?.params?.[field.wire];
      return { ...field, ...(polished !== undefined ? { doc: polished } : {}), symbols: fieldSymbols };
    });
    const pageFact = entry.pageable ? entry.page : undefined;
    const item = pageFact ? (() => {
      const success = successBodyOf(node, index);
      const rowsUse = success ? listField(success, pageFact.fact.itemsPath, index) : undefined;
      return rowsUse ? arrayOf(rowsUse, index)?.items : undefined;
    })() : undefined;
    const cliSymbol = symbols.cli;
    const doc = node.doc;
    // The polished prose the lock carries (lockstep polish) wins over the spec's, field by field.
    const polished = entry.unit?.docs;
    // A raw body (text, or bytes such as octet-stream) is sent as it is: a string, or bytes or a stream; the CLI, MCP
    // and docs emit no method for it (targetsWithoutMethod). Any other media kind has no contract body.
    const bodyEncoding: ContractBodyEncoding | undefined = node.body?.encoding
      ?? (entry.body && (isBodyEncoding(entry.body.kind) || entry.body.kind === "bytes" || entry.body.kind === "text") ? entry.body.kind : undefined);
    return {
      key: node.key,
      ...(node.operationId ? { operationId: node.operationId.value } : {}),
      route: { method: node.route.method, path: node.route.path },
      kind: node.kind.value,
      resource: name.resourcePath,
      canonical: { verb: name.verb, full: name.full, rule: name.rules.method, why: name.why },
      names: symbols,
      fields,
      ...(node.dispatch ? { dispatch: node.dispatch } : {}),
      ...(entry.body && entry.mode && bodyEncoding
        ? { body: { encoding: bodyEncoding, required: node.body?.required ?? false, type: entry.body.type ?? unknownUse(entry.body.pointer), mode: entry.mode } }
        : {}),
      response: responseOf(node, index, entry.fields),
      ...(node.success ? { successStatus: node.success.status } : {}),
      ...(pageFact
        ? { page: { scheme: pageFact.fact.scheme, itemsPath: pageFact.fact.itemsPath, ...(item ? { item } : {}), ...(pageFact.fact.limit ? { limit: pageFact.fact.limit } : {}), source: pageFact.source, confidence: pageFact.confidence, symbols: {} } }
        : {}),
      auth: authPlanOf(graph, node, identity, config),
      retry,
      idempotency,
      safety,
      errors: node.errors.map((error) => {
        const type = bodyTypeOf(index.response(error.response).content);
        return { status: error.status, ...(error.errorType ? { errorType: error.errorType } : {}), ...(type ? { type } : {}) };
      }),
      ...(node.deprecated ? { deprecation: node.deprecated.message !== undefined ? { message: node.deprecated.message } : {} } : {}),
      cli: {
        group: cliSymbol ? cliSymbol.path.slice(0, -1) : [],
        command: cliSymbol?.name ?? "",
        flags: fields.filter((field) => field.in !== "path" && field.id !== "body").map((field) => field.id),
        subject: fields.filter((field) => field.in === "path").map((field) => field.id),
      },
      mcp: {
        tool: symbols.mcp?.name ?? "",
        classicTool: classic.get(node.key) ?? "",
        access: safety.class === "read" ? "read" : safety.class === "write" ? "write" : "destructive",
      },
      docs: { anchor: symbols.docs?.name ?? "", page: name.resourcePath },
      examples: exampleValues(node, index),
      prose: {
        ...((polished?.summary ?? doc?.summary) !== undefined ? { summary: polished?.summary ?? doc?.summary } : {}),
        ...((polished?.description ?? doc?.description) !== undefined ? { description: polished?.description ?? doc?.description } : {}),
        ...((polished?.returns ?? node.successDescription) !== undefined ? { returns: polished?.returns ?? node.successDescription } : {}),
      },
      ...(node.variant ? { variant: node.variant } : {}),
      ...(node.graphql ? { graphql: node.graphql } : {}),
    };
  });
  // A `mcp.destructive` selector that names no operation would leave the write it meant ungated: refuse it.
  for (const selector of config.safety?.destructive ?? []) {
    if (!selectorRows.some((row) => selectsOperation(selector, row))) {
      throw new Error(`mcp.destructive names ${JSON.stringify(selector)}, which selects no operation of this API, so the write it means would run without consent. Use an operationId, METHOD /path, a dotted name such as ${JSON.stringify(selectorRows[0]?.ids[0] ?? "orders.update")}, or a tool name; remove it if the operation is gone.`);
    }
  }

  const pagerNames = Object.fromEntries(TARGETS.map((target) => [target, spellPagers(drafts, PROFILES[target], pins.pagers[target])])) as Record<TargetId, Map<OperationKey, TargetSymbol>>;
  const withPagers = drafts.map((contract): OperationContract => {
    if (!contract.page) return contract;
    const symbols: Partial<Record<TargetId, TargetSymbol>> = {};
    for (const target of TARGETS) {
      const found = pagerNames[target].get(contract.key);
      if (found) symbols[target] = found;
    }
    return { ...contract, page: { ...contract.page, symbols } };
  });

  const ledger = [...buildLedger(graph, withPagers, PROFILES), ...flagRows];
  // A target that emits no method for an operation holds no symbol for it. A body or answer a target cannot carry
  // keeps its symbol: the emitters write the method and refuse the input at call time, and bind must see it.
  const operations = new Map<OperationKey, OperationContract>();
  for (const contract of withPagers) {
    const methodless = targetsWithoutMethod(graph.operations.get(contract.key)!);
    const kept: Partial<Record<TargetId, TargetSymbol>> = {};
    for (const target of TARGETS) {
      const found = contract.names[target];
      if (found && !methodless.has(target)) kept[target] = found;
    }
    // The CLI command is read from contract.cli (the kit table's cli column), so an operation with no CLI method
    // has no command either: the contract CLI neither dispatches nor reports it.
    const cli = methodless.has("cli") ? { ...contract.cli, group: [], command: "" } : contract.cli;
    operations.set(contract.key, { ...contract, names: kept as PartialSymbols, cli });
  }

  const tree = resourceTree(canonical, PROFILES);
  const resources: ResourceNode = {
    ...tree,
    classes: { ts: identity.clientClass.ts, python: identity.clientClass.python, pythonAsync: identity.clientClass.pythonAsync, go: identity.clientClass.go },
  };

  const clientClasses = { sync: identity.clientClass.ts, async: identity.clientClass.pythonAsync };
  const typePins = (target: TargetId): Map<TypeId, string> => {
    const out = new Map<TypeId, string>();
    if (!lock) return out;
    for (const id of graph.types.keys()) {
      const name = lock.units[typeUnitKeyFor(id)]?.symbols[target]?.name;
      if (name) out.set(id, name);
    }
    return out;
  };
  const resourceClasses = (target: "ts" | "python" | "go"): string[] => {
    const out: string[] = [];
    const visit = (node: ResourceNode): void => {
      if (node.path.length) {
        if (target === "python") out.push(node.classes.python, node.classes.pythonAsync);
        else out.push(node.classes[target]);
      }
      node.children.forEach(visit);
    };
    visit(tree);
    return out;
  };
  // An inline shape is named after the operation that owns it: its resource path and verb, the same words in every target.
  const operationWords = (key: OperationKey): readonly string[] | undefined => {
    const contract = operations.get(key);
    return contract ? [...contract.resource, ...contract.canonical.verb].flatMap((word) => words(word)) : undefined;
  };
  const typeNames = Object.fromEntries((["ts", "python", "go"] as const).map((target) => [target, spellTypes(graph, PROFILES[target], typePins(target), clientClasses, resourceClasses(target), operationWords)])) as Record<"ts" | "python" | "go", Map<TypeId, TargetSymbol>>;
  const usage = typeUsage(graph);
  const types = new Map<TypeId, TypeSymbol>();
  for (const decl of graph.types.values()) {
    const symbols: Partial<Record<TargetId, TargetSymbol>> = {};
    for (const target of ["ts", "python", "go"] as const) {
      const found = typeNames[target].get(decl.id);
      if (found) symbols[target] = found;
    }
    const roles = usage.get(decl.id);
    types.set(decl.id, {
      id: decl.id,
      names: symbols,
      usage: (["input", "output", "error", "event"] as const).filter((role) => roles?.has(role)),
      ...(decl.sameAs ? { sameAs: decl.sameAs } : {}),
    });
  }
  for (const [id, inputNames] of spellInputTypes(graph, types, PROFILES)) types.set(id, { ...types.get(id)!, inputNames });
  // Error code classes share the kit's export namespace with the types and resource classes, so they are named
  // after them and keep clear of every name they took.
  const takenByCodes = (target: "ts" | "python" | "go"): Set<string> => {
    const out = new Set<string>(resourceClasses(target));
    for (const symbol of types.values()) {
      const name = symbol.names[target]?.name;
      if (name) out.add(name);
      const input = symbol.inputNames?.[target]?.name;
      if (input) out.add(input);
    }
    return out;
  };
  const transport = transportPlan(graph, config, identity, { ts: takenByCodes("ts"), python: takenByCodes("python"), go: takenByCodes("go") });
  // After the operations are built (design-pr7 4.2): the CLI's context parameters and the links between operations.
  const context = contextParams(operations, identity, config.cli?.context, index);
  const links = operationLinks(graph, index, operations);
  // The standard tree: a field a context parameter fills is a flag, never a positional (design-pr7 5.5).
  if (standardTree && context.length) {
    for (const [key, contract] of operations) {
      const filled = new Set(context.flatMap((param) => (param.fields.has(key) ? [param.fields.get(key)!] : [])));
      if (!contract.cli.subject.some((id) => filled.has(id))) continue;
      const subject = contract.cli.subject.filter((id) => !filled.has(id));
      const flags = contract.fields.filter((field) => field.id !== "body" && !subject.includes(field.id)).map((field) => field.id);
      operations.set(key, { ...contract, cli: { ...contract.cli, subject, flags } });
    }
  }

  const model = deepFreeze<ClientModel>({
    format: CLIENT_FORMAT,
    graph: graphDigest(graph),
    identity,
    resources,
    operations,
    types,
    goldenPath: goldenPath(operations, resources),
    ledger,
    style: { nesting: canonical.style.nesting, maxDepth: canonical.style.maxDepth, mcpMode: config.mcpMode },
    transport,
    context,
    links,
  });
  return { model, canonical };
}
