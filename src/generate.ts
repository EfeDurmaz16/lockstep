import type { ApiIR, AuthScheme, Operation, OperationKind, Param, Resource, Schema, WebhookAlgorithm } from "./ir.js";
import { kitValidationTables, pyValidationSource, qualifiesForValidation, tsValidationSource } from "./kit-validate.js";
import { IDEMPOTENCY_HEADER, SAFE_METHODS, operationsOf } from "./ir.js";
import { FORM_MARSHAL_TS } from "./formbody.js";
import { goIdent, jsIdent, pyIdent, PY_TYPE_RESERVED, TS_TYPE_RESERVED } from "./ident.js";
import { renderTs, tsPropertyKey, type TypeNode } from "./typenode.js";
import { generateAdapterPy, generateAdapterTs, omissionLine } from "./adapter.js";
import { fidelityReadme } from "./fidelity.js";
import { parsePythonFloor, pyOptional, pythonRequires, pyUnion, usesPep604 } from "./python-floor.js";
import { asObject, CURSOR_ENVELOPES, CURSOR_KEYS, declaredArg, dispatchParams, ENVELOPE_SKIP, isAfterParam, listItemsPath, LOOSE_ROW_KEYS, NESTED_CURSOR_KEYS, pickUnionVariant, resolveSchema, scalarKind, unionArraySchema, UNRESOLVED_REF_TYPE } from "./schema.js";
import { encodedBodySurvives, exampleBody, itemSchema, referenceExample, seedId, seedRecord } from "./serve.js";
import { renderReleaseWorkflow } from "./ci-workflow.js";
import { renderCanonicalNpmScript } from "./canonical-npm.js";
import { packageArtifactFiles, packageNames } from "./package-artifacts.js";
import { canonicalIrSha256, isPortablePackageVersion, renderArtifactManifest, renderChangelog, renderReleaseManifest } from "./release-artifacts.js";
import type { PublishConfig } from "./project.js";
import { tsSdkModuleFiles } from "./ts-sdk-modules.js";
import { nameSurfaceOperation, pascalSeg, type NamingOverlay } from "./semantic-name.js";
import { fromIdent, kebab, tsMemberIdent } from "./naming/words.js";
import {
  buildLockfile,
  formatLockfile,
  LOCKFILE_NAME,
  lookupUnit,
  namingFromLock,
  namingUnit,
  operationSourceHash,
  operationUnitKey,
  type LockDocs,
  type Lockfile,
  recordAliases,
} from "./lockfile.js";

const SKILL_PER_RESOURCE_MAX = 16;
const COMPACT_DOCS_OPS = 80;

/** The idempotency rule is written here once and emitted into both languages. See DECISIONS.md. */
const TS_UNSAFE_EXPR = SAFE_METHODS.map((method) => `method !== ${JSON.stringify(method)}`).join(" && ");
const PY_UNSAFE_EXPR = `method not in (${SAFE_METHODS.map((method) => JSON.stringify(method)).join(", ")})`;
const IDEMPOTENCY_HEADER_JSON = JSON.stringify(IDEMPOTENCY_HEADER);

/**
 * Error classes the generated module always emits at module scope (both languages use these
 * exact names). A vendor schema that sanitizes to one of them would produce two declarations
 * of the same identifier (TS2300 / TS2415), so schema naming reserves them.
 */
const GENERATED_ERROR_TYPES = [
  "ApiError", "AuthenticationError", "ForbiddenError", "RateLimitError",
  "BadRequestError", "UnprocessableEntityError", "TimeoutError", "RequestAbortedError", "ApiConnectionError", "AuthProviderError",
  "InternalServerError", "ResponseDecodeError", "NotFoundError", "ConflictError",
  "LogicalError", "GraphqlError", "ValidationError",
];
const GENERATED_TS_RUNTIME_TYPES = [
  "APIResponse", "APIResponseHandle", "APIPromise", "ClientOptions", "Fetch", "Transport", "TransportContext",
  "RetryContext", "RetryPolicy", "BearerAuth", "ApiKeyAuth", "BasicAuth", "AuthCredential",
  "AuthProvider", "AuthContext", "AuthSchemeSpec", "AuthRequirementSpec", "SSEStream", "PagePromise", "ListPage",
  "WebhookEvent", "WebhookHeaderBag", "WebhookHeaders", "WebhookVerificationError", "VerifyWebhookOptions",
];
const GENERATED_PY_RUNTIME_TYPES = [
  "ApiResponse", "BearerAuth", "ApiKeyAuth", "BasicAuth", "AuthCredential", "AuthProvider",
  "AsyncAuthProvider", "AuthConfig", "AsyncAuthConfig", "RetryContext", "Backoff", "AsyncBackoff",
  "Sleep", "AsyncSleep", "AuthProviderError", "UnprocessableEntityError",
];

/** Instance members the emitted JS client owns. A resource accessor may not shadow one. */
const JS_CLIENT_MEMBERS = new Set(["request", "requestResult", "send", "raw", "lastRequest", "lastResponse", "lastEventId", "options", "constructor", "close", "call", "execute", "withOptions", "checkResponse", "responseValidator"]);
/** Instance members the emitted Python client owns (the request method is `_request`, so it is safe). */
const PY_CLIENT_MEMBERS = new Set(["raw", "last_request", "last_response", "with_raw_response", "close", "aclose", "base_url", "max_retries", "timeout", "last_event_id"]);
const TS_OPERATION_CONTROL_NAMES = new Set(["body", "query", "headers", "cookies", "opts", "urlPath"]);
const PY_OPERATION_CONTROL_NAMES = new Set([
  "self", "body", "query", "headers", "cookies", "extra_body", "max_retries", "timeout", "idempotency_key", "last_event_id", "with_response",
]);
const PYDANTIC_MODEL_RESERVED = new Set([
  "construct", "copy", "dict", "from_orm", "json", "parse_file", "parse_obj", "parse_raw", "schema", "schema_json", "update_forward_refs", "validate",
]);
// The Go client's struct fields and transport method; an operation named after one
// (an OAuth "Token" endpoint) must not shadow them.
const GO_CLIENT_MEMBERS = new Set(["BaseURL", "Token", "HTTP", "request"]);

/** Deterministic suffix so a resource accessor never collides with a built-in client member. */
function reserveClientMember(name: string, reserved: Set<string>): string {
  if (!reserved.has(name)) return name;
  let n = 2;
  let out = `${name}_${n}`;
  while (reserved.has(out)) { n += 1; out = `${name}_${n}`; }
  return out;
}

/** Wire name of a required boolean ok/success discriminator on a 200 schema, else undefined. See DECISIONS.md. */
const LOGICAL_ERROR_DISCRIMINATORS = ["ok", "success"] as const;

function logicalErrorDiscriminator(success: Schema, schemas: Record<string, Schema>): string | undefined {
  const object = resolveSchema(success, schemas);
  if (!object || object.kind !== "object") return undefined;
  for (const name of LOGICAL_ERROR_DISCRIMINATORS) {
    if (!object.required.includes(name)) continue;
    const prop = object.properties[name];
    if (prop && resolveSchema(prop, schemas)?.kind === "boolean") return name;
  }
  return undefined;
}

/** Classic mode emits one tool definition per modeled operation, so operation count is tool count. */
export const MCP_CLASSIC_MAX = 15;

export type McpMode = "code" | "classic";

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

function authOf(api: ApiIR): AuthScheme {
  return api.authScheme ?? { kind: api.auth };
}

function authLabel(api: ApiIR): string {
  const auth = authOf(api);
  if (auth.kind === "apiKey") {
    return `apiKey in ${auth.in ?? "header"} ${auth.name ?? "X-API-Key"}`;
  }
  if (auth.kind === "basic") return "basic (LOCKSTEP_TOKEN is the key; empty password)";
  return auth.kind;
}

function credentialNames(api: ApiIR): { headers: string[]; query: string[] } {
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

function goApplyAuth(api: ApiIR): string {
  const auth = authOf(api);
  if (auth.kind === "none") {
    return `\tif c.Token != "" {\n\t\treq.Header.Set("Authorization", "Bearer "+c.Token)\n\t}`;
  }
  if (auth.kind === "apiKey" && auth.in === "query" && auth.name) {
    return `\tif c.Token != "" {\n\t\tq := req.URL.Query()\n\t\tq.Set(${JSON.stringify(auth.name)}, c.Token)\n\t\treq.URL.RawQuery = q.Encode()\n\t}`;
  }
  if (auth.kind === "apiKey" && auth.in === "cookie" && auth.name) {
    return `\tif c.Token != "" {\n\t\treq.AddCookie(&http.Cookie{Name: ${JSON.stringify(auth.name)}, Value: c.Token})\n\t}`;
  }
  if (auth.kind === "apiKey" && auth.name) {
    return `\tif c.Token != "" {\n\t\treq.Header.Set(${JSON.stringify(auth.name)}, c.Token)\n\t}`;
  }
  if (auth.kind === "basic") {
    return `\tif c.Token != "" {\n\t\traw := c.Token\n\t\tif !strings.Contains(raw, ":") {\n\t\t\traw = raw + ":"\n\t\t}\n\t\treq.Header.Set("Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte(raw)))\n\t}`;
  }
  return `\tif c.Token != "" {\n\t\treq.Header.Set("Authorization", "Bearer "+c.Token)\n\t}`;
}

export interface GenerateStyle {
  fullDocs?: boolean;
  conventionalOrder?: boolean;
  blankLineRhythm?: boolean;
}

export const DEFAULT_GENERATE_STYLE: Required<GenerateStyle> = {
  fullDocs: true,
  conventionalOrder: false,
  blankLineRhythm: false,
};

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
}

export function resolveStyle(style?: GenerateStyle): Required<GenerateStyle> {
  return {
    fullDocs: style?.fullDocs ?? DEFAULT_GENERATE_STYLE.fullDocs,
    conventionalOrder: style?.conventionalOrder ?? DEFAULT_GENERATE_STYLE.conventionalOrder,
    blankLineRhythm: style?.blankLineRhythm ?? DEFAULT_GENERATE_STYLE.blankLineRhythm,
  };
}

export function orderOperations(ops: Operation[], conventional?: boolean): Operation[] {
  if (!conventional) return ops;
  return [...ops].sort((left, right) => {
    const rank = KIND_RANK[left.kind] - KIND_RANK[right.kind];
    if (rank !== 0) return rank;
    return left.path.localeCompare(right.path) || left.method.localeCompare(right.method) || left.id.localeCompare(right.id);
  });
}

function schemaTypeName(name: string): string {
  return jsIdent(name.replace(/\.(ya?ml|json)$/i, ""));
}

/** A status code reads as itself: `Error402`, `Error4XX`, `ErrorDefault`. */
function statusSeg(code: string): string {
  const clean = code.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  return /^\d/.test(clean) ? clean : pascalTypeName(clean.toLowerCase());
}

function pascalTypeName(raw: string): string {
  const ident = jsIdent(raw);
  const pascal = ident.replace(/(^|_)([A-Za-z0-9])/g, (_, __, ch: string) => ch.toUpperCase()).replace(/_/g, "");
  return pascal || "Op";
}

function schemaAliases(api: ApiIR): Map<string, string> {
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

function namedType(schema: Schema, aliases: Map<string, string>): string | undefined {
  if (schema.kind === "ref") return aliases.get(schema.name) ?? UNRESOLVED_REF_TYPE.ts;
  if (schema.kind === "object" && schema.name && aliases.has(schema.name)) {
    const ident = aliases.get(schema.name);
    if (!ident) return undefined;
    return schema.nullable ? `${ident} | null` : ident;
  }
  return undefined;
}

function withTsNull(schema: Schema, inner: string): string {
  if (schema.kind === "any" || !schema.nullable || /\| null\b/.test(inner)) return inner;
  return `${inner} | null`;
}

/**
 * Where hoisted interfaces accumulate while one file's types are rendered. `emitParamTypes`
 * prints them at module level, so a body is written once and referred to by name after that.
 */
interface TypeRegistry {
  types: Map<string, string>;
  used: Set<string>;
  /** Wanted name to the name it actually took, so one position always renders as one type. */
  taken: Map<string, string>;
  /** Objects open on the current path. A revisit is a cycle, and reuses the open name. */
  open: Map<Schema, string>;
}

/** The deterministic name an object at this position takes, plus where to put it. */
interface Hoist {
  name: string;
  reg: TypeRegistry;
}

function newTypeRegistry(used: Set<string> = new Set()): TypeRegistry {
  return { types: new Map(), used, taken: new Map(), open: new Map() };
}

function nestHoist(hoist: Hoist, segment: string): Hoist {
  return { name: hoist.name ? `${hoist.name}${segment}` : "", reg: hoist.reg };
}

/** First writer of a wanted name keeps it, so a later regeneration reads the same map. */
function takeTypeName(reg: TypeRegistry, want: string): string {
  const held = reg.taken.get(want);
  if (held) return held;
  const ident = uniqueIdent(want, reg.used);
  reg.taken.set(want, ident);
  return ident;
}

interface InputTypeContext {
  binaryType: string;
  schemas: Record<string, Schema>;
  refs?: Set<string>;
}

function schemaContainsBinary(schema: Schema, schemas: Record<string, Schema>, seen = new Set<string>()): boolean {
  if (schema.kind === "string") return schema.format === "binary";
  if (schema.kind === "array") return schemaContainsBinary(schema.items, schemas, seen);
  if (schema.kind === "object") return Object.values(schema.properties).some((field) => schemaContainsBinary(field, schemas, seen));
  if (schema.kind === "union") return schema.variants.some((variant) => schemaContainsBinary(variant, schemas, seen));
  if (schema.kind === "ref") {
    if (seen.has(schema.name)) return false;
    const target = schemas[schema.name];
    if (!target) return false;
    const next = new Set(seen);
    next.add(schema.name);
    return schemaContainsBinary(target, schemas, next);
  }
  return false;
}

function tsType(schema: Schema, aliases: Map<string, string>, expand = false, hoist?: Hoist, input?: InputTypeContext): string {
  if (!expand && !(input && schemaContainsBinary(schema, input.schemas))) {
    const named = namedType(schema, aliases);
    if (named) return withTsNull(schema, named);
  }
  const ctx: Hoist = hoist ?? { name: "", reg: newTypeRegistry() };
  let inner = "unknown";
  switch (schema.kind) {
    case "string":
      inner = input && schema.format === "binary"
        ? input.binaryType
        : schema.enum?.map((v) => JSON.stringify(v)).join(" | ") || "string";
      break;
    case "number":
    case "integer":
      inner = "number";
      break;
    case "boolean":
      inner = "boolean";
      break;
    case "array":
      inner = `Array<${tsType(schema.items, aliases, false, nestHoist(ctx, "Item"), input)}>`;
      break;
    case "object": {
      const entries = Object.entries(schema.properties);
      if (!entries.length) {
        inner = "Record<string, unknown>";
        break;
      }
      const open = ctx.reg.open.get(schema);
      // A schema already open on this path is a cycle. It closes on its own name when it has
      // one, which is what replaced the depth cap.
      if (open) return withTsNull(schema, open);
      // Named at module level when the caller asked for a name, so the body is written once.
      const ident = expand || !ctx.name ? undefined : takeTypeName(ctx.reg, ctx.name);
      ctx.reg.open.set(schema, ident ?? "unknown");
      const fields = entries.map(([key, value]) => {
        const optional = schema.required.includes(key) ? "" : "?";
        const child = ident ? { name: `${ident}${pascalTypeName(key)}`, reg: ctx.reg } : nestHoist(ctx, pascalTypeName(key));
        const field = `  ${tsPropertyKey(key)}${optional}: ${tsType(value, aliases, false, child, input)};`;
        return `${tsFieldDoc(schema.descriptions?.[key])}${field}`;
      });
      ctx.reg.open.delete(schema);
      inner = `{\n${fields.join("\n")}\n}`;
      if (ident) {
        ctx.reg.types.set(ident, inner);
        inner = ident;
      }
      break;
    }
    case "union":
      // Variants stay inline: a union member has no property name to be named after.
      inner = schema.variants.map((variant) => tsType(variant, aliases, false, { name: "", reg: ctx.reg }, input)).join(" | ") || "unknown";
      break;
    case "ref": {
      const target = input?.schemas[schema.name];
      if (input && target && !input.refs?.has(schema.name) && schemaContainsBinary(target, input.schemas)) {
        const refs = new Set(input.refs);
        refs.add(schema.name);
        inner = tsType(target, aliases, true, ctx, { ...input, refs });
      } else {
        inner = aliases.get(schema.name) ?? UNRESOLVED_REF_TYPE.ts;
      }
      break;
    }
    case "any":
      inner = "unknown";
      break;
  }
  return withTsNull(schema, inner);
}

function emitTsTypes(api: ApiIR, aliases: Map<string, string>, reg: TypeRegistry): string {
  const parts: string[] = [];
  for (const name of Object.keys(api.schemas).sort()) {
    const schema = api.schemas[name];
    if (!schema) continue;
    const ident = aliases.get(name) ?? schemaTypeName(name);
    const body = tsType(schema, aliases, true, { name: ident, reg });
    if (schema.kind === "object" && isPureObjectType(body) && !schema.nullable) {
      parts.push(`export interface ${ident} ${body}`);
    } else {
      parts.push(`export type ${ident} = ${schema.kind === "object" && schema.nullable && body.startsWith("{") ? `${body} | null` : body};`);
    }
  }
  return parts.length ? `${parts.join("\n\n")}\n\n` : "";
}

function pySchemaAliases(api: ApiIR): Map<string, string> {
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

function quoteIdent(ident: string, quote: boolean): string {
  return quote ? JSON.stringify(ident) : ident;
}

function pyNamedType(
  schema: Schema,
  aliases: Map<string, string>,
  pep604: boolean,
  quoteRefs = false,
  defining?: string,
): string | undefined {
  if (schema.kind === "ref") {
    const ident = aliases.get(schema.name);
    if (!ident) return undefined;
    return quoteIdent(ident, quoteRefs || ident === defining);
  }
  if (schema.kind === "object" && schema.name && aliases.has(schema.name)) {
    const ident = aliases.get(schema.name);
    if (!ident) return undefined;
    const named = quoteIdent(ident, quoteRefs || ident === defining);
    return schema.nullable ? pyOptional(named, pep604) : named;
  }
  return undefined;
}

function withPyNone(schema: Schema, inner: string, pep604: boolean): string {
  if (schema.kind === "any" || !schema.nullable) return inner;
  if (inner.includes("| None") || inner.startsWith("Optional[")) return inner;
  return pyOptional(inner, pep604);
}

function pyType(
  schema: Schema,
  aliases: Map<string, string> = new Map(),
  expand = false,
  pep604 = false,
  quoteRefs = false,
  defining?: string,
  hoist?: Hoist,
  input?: InputTypeContext,
): string {
  if (!expand && !(input && schemaContainsBinary(schema, input.schemas))) {
    const named = pyNamedType(schema, aliases, pep604, quoteRefs, defining);
    if (named) return withPyNone(schema, named, pep604);
  }
  let inner = "object";
  switch (schema.kind) {
    case "string":
      inner = input && schema.format === "binary"
        ? input.binaryType
        : schema.enum?.length
        ? `Literal[${schema.enum.map((value) => JSON.stringify(value)).join(", ")}]`
        : "str";
      break;
    case "number":
      inner = "float";
      break;
    case "integer":
      inner = "int";
      break;
    case "boolean":
      inner = "bool";
      break;
    case "array":
      inner = `list[${pyType(schema.items, aliases, false, pep604, quoteRefs, defining, hoist && nestHoist(hoist, "Item"), input)}]`;
      break;
    case "object": {
      const entries = Object.entries(schema.properties);
      const open = hoist?.reg.open.get(schema);
      if (open) {
        inner = quoteIdent(open, quoteRefs);
        break;
      }
      // Same rule as TypeScript: an inline shape with properties earns a name at module level.
      if (!hoist?.name || !entries.length) {
        inner = "dict[str, object]";
        break;
      }
      const ident = takeTypeName(hoist.reg, hoist.name);
      hoist.reg.open.set(schema, ident);
      hoist.reg.types.set(ident, pyTypedDict(ident, schema, aliases, pep604, hoist.reg, input));
      hoist.reg.open.delete(schema);
      inner = quoteIdent(ident, quoteRefs);
      break;
    }
    case "union":
      // Variants stay inline: a union member has no property name to be named after.
      inner = pyUnion(schema.variants.map((variant) => pyType(variant, aliases, false, pep604, quoteRefs, defining, undefined, input)), pep604);
      break;
    case "ref": {
      const target = input?.schemas[schema.name];
      if (input && target && !input.refs?.has(schema.name) && schemaContainsBinary(target, input.schemas)) {
        const refs = new Set(input.refs);
        refs.add(schema.name);
        inner = pyType(target, aliases, true, pep604, quoteRefs, defining, hoist, { ...input, refs });
      } else {
        const ident = aliases.get(schema.name);
        inner = ident === undefined
          ? UNRESOLVED_REF_TYPE.py
          : quoteIdent(ident, quoteRefs || ident === defining);
      }
      break;
    }
    case "any":
      inner = "object";
      break;
  }
  return withPyNone(schema, inner, pep604);
}

/**
 * Renders one TypedDict. The functional form is evaluated at import time, so it quotes
 * every reference; the class form is under `from __future__ import annotations` and does
 * not need to. Either way a declaration may sit anywhere in the file.
 */
function pyTypedDict(
  ident: string,
  schema: Extract<Schema, { kind: "object" }>,
  aliases: Map<string, string>,
  pep604: boolean,
  reg: TypeRegistry,
  input?: InputTypeContext,
): string {
  const entries = Object.entries(schema.properties);
  const classOk = entries.every(([key]) => pyIdent(key) === key);
  const fields = entries.map(([key, value]) => {
    const ty = pyType(value, aliases, false, pep604, !classOk, undefined, { name: `${ident}${pascalTypeName(key)}`, reg }, input);
    const annotated = schema.required.includes(key) ? ty : `NotRequired[${ty}]`;
    return classOk ? `    ${key}: ${annotated}` : `    ${JSON.stringify(key)}: ${annotated},`;
  });
  return classOk
    ? `class ${ident}(TypedDict):\n    \"\"\"Generated schema type.\"\"\"\n${fields.join("\n")}`
    : `${ident} = TypedDict(${JSON.stringify(ident)}, {\n${fields.join("\n")}\n})`;
}

function collectSchemaRefs(schema: Schema | undefined, into: Set<string>, root?: string): void {
  if (!schema) return;
  if (schema.kind === "ref") {
    into.add(schema.name);
    return;
  }
  if (schema.kind === "array") collectSchemaRefs(schema.items, into, root);
  if (schema.kind === "object") {
    if (schema.name && schema.name !== root) into.add(schema.name);
    for (const field of Object.values(schema.properties)) collectSchemaRefs(field, into, root);
  }
  if (schema.kind === "union") {
    for (const variant of schema.variants) collectSchemaRefs(variant, into, root);
  }
}

function orderSchemaNames(api: ApiIR): string[] {
  const names = Object.keys(api.schemas);
  const known = new Set(names);
  const deps = new Map<string, Set<string>>();
  for (const name of names) {
    const refs = new Set<string>();
    collectSchemaRefs(api.schemas[name], refs, name);
    refs.delete(name);
    for (const ref of [...refs]) {
      if (!known.has(ref)) refs.delete(ref);
    }
    deps.set(name, refs);
  }
  const remaining = new Set(names);
  const ordered: string[] = [];
  const rank = (name: string): number => (api.schemas[name]?.kind === "object" ? 0 : 1);
  const byKindThenName = (a: string, b: string): number => rank(a) - rank(b) || a.localeCompare(b);
  while (remaining.size) {
    const ready = [...remaining].filter((name) => [...(deps.get(name) ?? [])].every((dep) => !remaining.has(dep)));
    const batch = (ready.length ? ready : [...remaining]).sort(byKindThenName).slice(0, ready.length || 1);
    for (const name of batch) {
      remaining.delete(name);
      ordered.push(name);
    }
  }
  return ordered;
}

function emitPyTypes(api: ApiIR, aliases: Map<string, string>, pep604: boolean, reg: TypeRegistry): string {
  const parts: string[] = [];
  for (const name of orderSchemaNames(api)) {
    const schema = api.schemas[name];
    if (!schema) continue;
    const ident = aliases.get(name) ?? pyIdent(name);
    if (schema.kind === "object") {
      if (!Object.keys(schema.properties).length) {
        parts.push(`${ident} = dict[str, object]`);
        continue;
      }
      parts.push(pyTypedDict(ident, schema, aliases, pep604, reg));
    } else {
      parts.push(`${ident} = ${pyType(schema, aliases, true, pep604, true, ident)}`);
    }
  }
  return parts.length ? `${parts.join("\n\n")}\n\n` : "";
}

function assertObject(value: unknown, path: string): asserts value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${path}: expected object`);
  }
}

export function validateValue(schema: Schema, value: unknown, path = "$"): unknown {
  if (schema.kind !== "any" && schema.kind !== "ref" && schema.nullable && value === null) {
    return null;
  }
  switch (schema.kind) {
    case "string":
      if (typeof value !== "string") throw new Error(`${path}: expected string`);
      if (schema.enum && !schema.enum.includes(value)) {
        throw new Error(`${path}: expected one of ${schema.enum.join(", ")}`);
      }
      return value;
    case "number":
    case "integer":
      if (typeof value !== "number" || (schema.kind === "integer" && !Number.isInteger(value))) {
        throw new Error(`${path}: expected ${schema.kind}`);
      }
      return value;
    case "boolean":
      if (typeof value !== "boolean") throw new Error(`${path}: expected boolean`);
      return value;
    case "array":
      if (!Array.isArray(value)) throw new Error(`${path}: expected array`);
      return value.map((item, i) => validateValue(schema.items, item, `${path}[${i}]`));
    case "object": {
      assertObject(value, path);
      const out: Record<string, unknown> = {};
      for (const key of schema.required) {
        if (!(key in value)) throw new Error(`${path}.${key}: missing required field`);
      }
      for (const [key, field] of Object.entries(schema.properties)) {
        if (key in value) out[key] = validateValue(field, value[key], `${path}.${key}`);
      }
      return out;
    }
    case "union": {
      if (schema.discriminator) {
        const tag =
          typeof value === "object" && value !== null && !Array.isArray(value)
            ? (value as Record<string, unknown>)[schema.discriminator.property]
            : undefined;
        const picked = pickUnionVariant(schema, value);
        if (picked) return validateValue(picked, value, path);
        throw new Error(
          `${path}: unknown ${schema.discriminator.property} ${typeof tag === "string" ? tag : "value"}`,
        );
      }
      const errors: string[] = [];
      for (const variant of schema.variants) {
        try {
          return validateValue(variant, value, path);
        } catch (error) {
          errors.push(error instanceof Error ? error.message : String(error));
        }
      }
      throw new Error(`${path}: no union variant matched (${errors.join("; ")})`);
    }
    case "ref":
    case "any":
      return value;
  }
}

function asciiName(name: string): string {
  return name.normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^A-Za-z0-9]+/g, " ").trim();
}

export function asyncClientClassName(api: ApiIR): string {
  return `Async${clientClassName(api)}`;
}

const TITLE_NOISE = new Set(["api", "apis", "rest", "http", "documentation", "docs", "reference", "specification", "spec", "openapi", "platform", "service", "web"]);

/** The words of info.title that name the API: boilerplate words and version tokens dropped. */
function apiNameParts(api: ApiIR): string[] {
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

function aliasIdent(raw: string, lang: "js" | "py"): string {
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

function uniqueIdent(base: string, used: Set<string>): string {
  let ident = base || "op";
  let n = 2;
  while (used.has(ident)) {
    ident = `${base}_${n}`;
    n += 1;
  }
  used.add(ident);
  return ident;
}

function methodIds(api: ApiIR, lang: "js" | "py", sanitize: boolean, naming?: NamingOverlay): Map<string, string> {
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

function methodId(op: Operation, lang: "js" | "py", sanitize: boolean, ids?: Map<string, string>, resourceName?: string): string {
  if (ids && resourceName) {
    return ids.get(`${resourceName}\0${op.method}\0${op.path}\0${op.id}`) ?? (sanitize ? (lang === "js" ? jsIdent(op.id) : pyIdent(op.id)) : op.id);
  }
  if (!sanitize) return op.id;
  return lang === "js" ? jsIdent(op.id) : pyIdent(op.id);
}

function uniqueParamNames(params: { name: string }[], ident: (raw: string) => string, reserved: Iterable<string> = []): string[] {
  const used = new Set<string>(reserved);
  return params.map((param) => uniqueIdent(ident(param.name), used));
}

function opKey(resource: Resource, op: Operation): string {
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
  const cliNames = cliSpelling(api, tsAliases, naming);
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
  const operations = api.resources.flatMap((resource) => resource.operations.map((op): SurfaceOperationPlan => {
    const key = opKey(resource, op);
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
      cli: Object.freeze({ resource: cliNames.resource(tsResource), command: cliNames.verb(tsResource, tsMethod) }),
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
const lockForAliases = new WeakMap<ApiIR, Lockfile>();

export function setLockForAliases(api: ApiIR, lock?: Lockfile): void {
  if (lock) lockForAliases.set(api, lock);
  else lockForAliases.delete(api);
}

function pinnedAlias(api: ApiIR, op: Operation, lang: "js" | "py"): string | undefined {
  // Hash-independent, like the frozen name: a doc edit must not move a shipped alias.
  return namingUnit(lockForAliases.get(api), op)?.alias?.[lang];
}

function resourceAliasMaps(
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
function gqlResourceOf(api: ApiIR, op: Operation): string | undefined {
  if (!op.graphql) return undefined;
  return api.resources.find((resource) => resource.operations.includes(op))?.name;
}

function surfaceNs(op: Operation, lang: "js" | "py", naming?: NamingOverlay, gqlResource?: string): string {
  // A GraphQL op's route is always POST /graphql, so the path classifier cannot
  // name it; the SDL front end already grouped ops by the type graph.
  const resource = op.graphql && gqlResource ? gqlResource : nameSurfaceOperation(op, naming).resource;
  return nsIdentOf(resource, lang);
}

function groupSurfaceEntries(
  api: ApiIR,
  lang: "js" | "py",
  naming?: NamingOverlay,
  conventional?: boolean,
): Array<[string, Array<{ resource: Resource; op: Operation }>]> {
  const groups = new Map<string, Array<{ resource: Resource; op: Operation }>>();
  for (const resource of api.resources) {
    for (const op of orderOperations(resource.operations, conventional)) {
      const ns = surfaceNs(op, lang, naming, resource.name);
      const rows = groups.get(ns) ?? [];
      rows.push({ resource, op });
      groups.set(ns, rows);
    }
  }
  return [...groups.entries()];
}

function aliasName(maps: Map<string, string>, resource: Resource, op: Operation): string {
  return maps.get(opKey(resource, op)) ?? op.kind;
}

function tsHeadersType(params: { name: string; required: boolean }[]): string {
  return `{ ${params.map((param) => `${JSON.stringify(param.name)}${param.required ? "" : "?"}: string | number | boolean`).join("; ")} }`;
}

function camelToSnake(raw: string): string {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .toLowerCase();
}

function pagerMethodId(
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

/** One line when it fits, a wrapped block when it does not. Empty when the spec said nothing. */
function tsFieldDoc(raw: string | undefined): string {
  const text = raw ? docText(raw) : "";
  if (!text) return "";
  const lines = wrapDocLines(text, "  ");
  if (lines.length === 1) return `  /** ${text} */\n`;
  return `  /**\n${lines.join("\n")}\n   */\n`;
}

/** True only when the TypeScript type is a single object literal, not `{...} | T`. */
function isPureObjectType(body: string): boolean {
  const trimmed = body.trim();
  if (!trimmed.startsWith("{")) return false;
  let depth = 0;
  let quote: '"' | "'" | "`" | null = null;
  let escape = false;
  let comment = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    // Field docs carry spec prose, and prose carries braces and apostrophes.
    if (comment) {
      if (ch === "*" && trimmed[i + 1] === "/") {
        comment = false;
        i += 1;
      }
      continue;
    }
    if (!quote && ch === "/" && trimmed[i + 1] === "*") {
      comment = true;
      i += 1;
      continue;
    }
    if (quote) {
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === "\\") {
        escape = true;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i === trimmed.length - 1;
    }
  }
  return false;
}

function tsListItemType(op: Operation, api: ApiIR, aliases: Map<string, string>, hoist?: Hoist): string {
  const success = resolveSchema(op.success, api.schemas);
  const itemsPath = op.pagination?.itemsPath ?? (success.kind === "array" ? "$" : "$.data");
  let row = hoist;
  if (itemsPath === "$") {
    return success.kind === "array" ? tsType(success.items, aliases, false, row && nestHoist(row, "Item")) : "unknown";
  }
  let current = success;
  for (const segment of pathSegments(itemsPath)) {
    const field = asObject(current, api.schemas)?.properties[segment];
    if (!field) return "unknown";
    current = resolveSchema(field, api.schemas);
    row = row && nestHoist(row, pascalTypeName(segment));
  }
  return current.kind === "array" ? tsType(current.items, aliases, false, row && nestHoist(row, "Item")) : "unknown";
}

function pyListItemType(
  op: Operation,
  api: ApiIR,
  aliases: Map<string, string>,
  pep604: boolean,
  hoist?: Hoist,
): string {
  const success = resolveSchema(op.success, api.schemas);
  const itemsPath = op.pagination?.itemsPath ?? (success.kind === "array" ? "$" : "$.data");
  let row = hoist;
  if (itemsPath === "$") {
    return success.kind === "array" ? pyType(success.items, aliases, false, pep604, false, undefined, row && nestHoist(row, "Item")) : "object";
  }
  let current = success;
  for (const segment of pathSegments(itemsPath)) {
    const field = asObject(current, api.schemas)?.properties[segment];
    if (!field) return "object";
    current = resolveSchema(field, api.schemas);
    row = row && nestHoist(row, pascalTypeName(segment));
  }
  return current.kind === "array"
    ? pyType(current.items, aliases, false, pep604, false, undefined, row && nestHoist(row, "Item"))
    : "object";
}

function docText(raw: string): string {
  return raw.replace(/\s+/g, " ").replace(/\*\//g, "* /").trim();
}

function wrapDocLines(text: string, indent: string): string[] {
  const words = docText(text).split(" ").filter(Boolean);
  const lines: string[] = [];
  let current = "";
  const budget = 88 - indent.length - 3;
  for (const word of words) {
    if (!current) current = word;
    else if (current.length + 1 + word.length <= budget) current += ` ${word}`;
    else {
      lines.push(`${indent} * ${current}`);
      current = word;
    }
  }
  if (current) lines.push(`${indent} * ${current}`);
  return lines;
}

function escapePyDoc(raw: string): string {
  return raw.replace(/\s+/g, " ").replace(/\\/g, "\\\\").replace(/"""/g, '\\"\\"\\"').trim();
}

interface PythonDocParameter {
  name: string;
  wire: string;
  description?: string;
}

function lockDocsFor(op: Operation, lock?: Lockfile, style?: GenerateStyle): LockDocs | undefined {
  if (!lock) return undefined;
  const unit = lookupUnit(lock, operationUnitKey(op.method, op.path, op.id), operationSourceHash(op));
  if (!unit?.docs) return undefined;
  if (unit.polishVersion) return unit.docs;
  if (style?.fullDocs === false) return undefined;
  return unit.docs;
}

function pyDoc(
  op: Operation | string,
  fullDocs = false,
  lockDocs?: LockDocs,
  parameters: readonly PythonDocParameter[] = [],
): string {
  if (typeof op === "string") {
    const line = escapePyDoc(op) || "Generated operation.";
    return `        """${line}"""\n`;
  }
  const summary = escapePyDoc(lockDocs?.summary ?? op.summary ?? op.name) || "Generated operation.";
  const description = lockDocs?.description ?? op.description;
  const ret = lockDocs?.returns ?? op.successDescription ?? "The operation response.";
  if (!fullDocs && !lockDocs) return `        """${summary}"""\n`;
  const parts = [summary];
  if (description && escapePyDoc(description) && escapePyDoc(description) !== summary) {
    parts.push("", escapePyDoc(description));
  }
  const documented = parameters.flatMap((parameter) => {
    const description = lockDocs?.params?.[parameter.wire]
      ?? lockDocs?.params?.[parameter.name]
      ?? (fullDocs ? parameter.description : undefined);
    return description?.trim()
      ? [`    ${parameter.name}: ${escapePyDoc(description)}`]
      : [];
  });
  if (documented.length) parts.push("", "Args:", ...documented);
  parts.push("", `Returns: ${escapePyDoc(ret)}`);
  return `        """${parts.join("\n        ")}\n        """\n`;
}

function groupedPythonDescription(params: readonly { name: string; description?: string }[]): string | undefined {
  const descriptions = params.flatMap((param) =>
    param.description?.trim() ? [`${param.name}: ${param.description.trim()}`] : [],
  );
  return descriptions.length ? descriptions.join(" ") : undefined;
}

function pythonWireDocParameters(
  api: ApiIR,
  op: Operation,
  pathNames: readonly string[],
): PythonDocParameter[] {
  const body = op.body ? resolveSchema(op.body, api.schemas) : undefined;
  return [
    ...op.pathParams.map((param, index) => ({
      name: pathNames[index] ?? param.name,
      wire: param.name,
      description: param.description,
    })),
    ...(op.body ? [{
      name: "body",
      wire: "body",
      description: body?.kind === "object"
        ? groupedPythonDescription(Object.entries(body.descriptions ?? {}).map(([name, description]) => ({ name, description })))
        : undefined,
    }] : []),
    ...(op.queryParams.length ? [{ name: "query", wire: "query", description: groupedPythonDescription(op.queryParams) }] : []),
    ...(op.headerParams.length ? [{ name: "headers", wire: "headers", description: groupedPythonDescription(op.headerParams) }] : []),
    ...(op.cookieParams.length ? [{ name: "cookies", wire: "cookies", description: groupedPythonDescription(op.cookieParams) }] : []),
  ];
}

function pythonSemanticDocParameters(
  api: ApiIR,
  op: Operation,
  inputs: PythonSemanticInputPlan,
): PythonDocParameter[] {
  const body = op.body ? resolveSchema(op.body, api.schemas) : undefined;
  const bodyDescriptions = body?.kind === "object" ? body.descriptions ?? {} : {};
  const described = (
    params: readonly { name: string; description?: string }[],
    planned: readonly PythonSemanticFieldPlan[],
  ): PythonDocParameter[] => params.map((param, index) => ({
    name: planned[index]?.name ?? param.name,
    wire: param.name,
    description: param.description,
  }));
  return [
    ...described(op.pathParams, inputs.path),
    ...(inputs.body?.kind === "value" ? [{ name: inputs.body.name, wire: "body" }] : []),
    ...(inputs.body?.kind === "fields" ? [
      ...inputs.body.fields.map((field) => ({
        name: field.name,
        wire: field.wire,
        description: bodyDescriptions[field.wire],
      })),
      ...(inputs.body.bodySelector ? [{ name: inputs.body.bodySelector.name, wire: "body" }] : []),
    ] : []),
    ...described(op.queryParams, inputs.query),
    ...described(
      op.headerParams.filter((param) => param.name.toLowerCase() !== IDEMPOTENCY_HEADER),
      inputs.headers,
    ),
    ...described(op.cookieParams, inputs.cookies),
  ];
}

function tsProp(name: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : JSON.stringify(name);
}

/** A GraphQL op whose variables are all optional takes an optional body, so a
 *  documented `client.ns.field()` call compiles. */
function gqlOptionalBody(op: Operation): boolean {
  return Boolean(op.graphql && op.body && op.body.kind === "object" && op.body.required.length === 0);
}

/** The wire constants that name an operation, spread over whatever the caller
 *  passed so a caller can never drop or override them. */
/** Python mirror of `tsWireArgs`: the constants win over anything the caller passed. */
function pyWireArgs(op: Operation): { query: string; headers: string } {
  const dispatch = dispatchParams(op);
  const literal = (constants: Record<string, string>): string =>
    `{${Object.entries(constants).map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(", ")}}`;
  const merge = (constants: Record<string, string>, has: boolean, name: string): string => {
    if (!Object.keys(constants).length) return has ? name : "None";
    return has ? `{**(${name} or {}), **${literal(constants)}}` : literal(constants);
  };
  return {
    query: merge(dispatch.query, op.queryParams.length > 0, "query"),
    headers: merge(dispatch.headers, op.headerParams.length > 0, "headers"),
  };
}

function tsWireArgs(op: Operation): { query: string; headers: string } {
  const dispatch = dispatchParams(op);
  const merge = (constants: Record<string, string>, has: boolean, name: string): string => {
    if (!Object.keys(constants).length) return has ? name : "undefined";
    return has ? `{ ...${name}, ...${JSON.stringify(constants)} }` : JSON.stringify(constants);
  };
  return {
    query: merge(dispatch.query, op.queryParams.length > 0, "query"),
    headers: merge(dispatch.headers, op.headerParams.length > 0, "headers"),
  };
}

function tsOpContract(
  op: Operation,
  sanitize: boolean,
  typeAliases: Map<string, string>,
  named?: { query?: string; body?: string; response?: string; hoist?: Hoist },
): { params: string; names: string[]; pathNames: string[]; pathNameMap: Map<string, string>; ret: string } {
  const pathNames = sanitize
    ? uniqueParamNames(op.pathParams, jsIdent, TS_OPERATION_CONTROL_NAMES)
    : uniqueParamNames(op.pathParams, (name) => name, TS_OPERATION_CONTROL_NAMES);
  const pathNameMap = new Map(op.pathParams.map((param, i) => [param.name, pathNames[i] ?? param.name]));
  const pathArgs = op.pathParams.map((param, i) => `${pathNames[i] ?? param.name}: ${tsType(param.schema, typeAliases)}`).join(", ");
  const extra: string[] = [];
  const names = [...pathNames];
  if (op.body) {
    extra.push(`body${op.bodyRequired ? "" : "?"}: ${named?.body ?? tsType(op.body, typeAliases, false, named?.hoist)}`);
    names.push("body");
  }
  if (op.queryParams.length) {
    extra.push(`query?: ${named?.query ?? tsQueryType(op.queryParams, sanitize, typeAliases, named?.hoist)}`);
    names.push("query");
  }
  if (op.headerParams.length) {
    extra.push(`headers?: ${tsHeadersType(op.headerParams)}`);
    names.push("headers");
  }
  if (op.cookieParams.length) {
    extra.push(`cookies?: ${tsHeadersType(op.cookieParams)}`);
    names.push("cookies");
  }
  extra.push("opts?: RequestOptions");
  names.push("opts");
  return {
    params: [pathArgs, ...extra].filter(Boolean).join(", "),
    names,
    pathNames,
    pathNameMap,
    ret: tsContractReturn(op, typeAliases, named?.response),
  };
}

function tsContractReturn(op: Operation, typeAliases: Map<string, string>, named?: string): string {
  const kind = tsResponseKind(op);
  if (kind === "sse") return `Array<${tsSseItemType(op, typeAliases)}>`;
  // Bytes are never decoded as text. The caller gets the Response and picks
  // arrayBuffer(), blob() or the body stream.
  if (kind === "binary") return "Response";
  if (kind === "text") return "string";
  // The spec promises no body (a 204, or a success entry with no content): the call resolves to nothing.
  if (tsReturnsNothing(op)) return "void";
  return named ?? tsType(op.success, typeAliases);
}

/**
 * Split a row pager into a page walker and a row pager over it. The walker is the
 * generator tsListAll wrote with one change: where it yielded each row it yields the
 * page. The row pager then reads rows off the walker, so both see the same requests.
 */
function tsPagesWalker(text: string, primary: string, pages: string, pageType: string, item: string): string {
  const head = new RegExp(`^  async \\*${primary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\((.*)\\): AsyncGenerator<.*> \\{$`, "m").exec(text);
  if (!head) return text;
  const bodyStart = head.index + head[0].length;
  const bodyEnd = text.indexOf("\n  }\n", bodyStart);
  const body = text.slice(bodyStart, bodyEnd);
  const rowLoop = "for (const row of rows) yield row;";
  if (bodyEnd < 0 || !body.includes(rowLoop)) return text;
  const params = head[1] ?? "";
  // Parameter names in declaration order: `query: T = {}, opts?: RequestOptions` gives `query, opts`.
  const names = [...params.matchAll(/(?:^|, )([A-Za-z_$][\w$]*)\??:/g)].map((match) => match[1]).join(", ");
  const walker = `  /** The same walk as ${primary}, one page at a time: the response body and the rows read from it. */
  async *${pages}(${params}): AsyncGenerator<ListPage<${pageType}, ${item}>> {${body.replace(rowLoop, "yield { data: page, items: rows };")}
  }`;
  const rowPager = `  async *${primary}(${params}): AsyncGenerator<${item}> {
    for await (const page of this${/^[A-Za-z_$][\w$]*$/.test(pages) ? `.${pages}` : `[${JSON.stringify(pages)}]`}(${names})) yield* page.items;
  }`;
  return `${text.slice(0, head.index)}${rowPager}${text.slice(bodyEnd + "\n  }".length)}\n\n${walker}\n`;
}

/**
 * The call resolves to nothing: a 204 or 205, or a write whose success declares no
 * content. A GET with no declared content is a read whose body the spec did not
 * describe, so it stays `unknown` and the caller can still read what comes back.
 */
function tsReturnsNothing(op: Operation): boolean {
  return op.successStatus === 204 || op.successStatus === 205 || (op.successEmpty === true && op.method !== "get");
}

/** The example a caller copies, so an operation with required headers is shown with them. */
function tsSurfaceExample(resourceName: string, alias: string, op: Operation, schemas?: Record<string, Schema>): string | undefined {
  const member = tsMember(resourceName, alias);
  if (alias === PAGER_PRIMARY.js || alias === PAGER_DEPRECATED.js) {
    return `for await (const row of client.${member}()) {}`;
  }
  // With the schemas in hand every method gets a call that compiles: real required
  // fields with values of the right type, never a `{ ... }` placeholder.
  if (schemas) return tsCompilingExample(member, op, schemas);
  if (op.pathParams.length) return undefined;
  const required = op.headerParams.filter((param) => param.required);
  if (!required.length) {
    return op.body ? `await client.${member}({ ... })` : `await client.${member}()`;
  }
  // The headers bag sits after body and query in the signature, so hold their places.
  const args: string[] = [];
  if (op.body) args.push("{ ... }");
  if (op.queryParams.length) args.push("undefined");
  args.push(`{ ${required.map((param) => `${JSON.stringify(param.name)}: ${exampleHeaderValue(param.name)}`).join(", ")} }`);
  return `await client.${member}(${args.join(", ")})`;
}

/** A literal of the schema's type built from its required fields. Named values read like the thing they stand for. */
function tsExampleLiteral(schema: Schema, schemas: Record<string, Schema>, name = "", depth = 0): string {
  const resolved = resolveSchema(schema, schemas);
  const field = name.toLowerCase();
  if (resolved.kind === "string") {
    if (resolved.enum?.length) return JSON.stringify(resolved.enum[0]);
    if (resolved.format === "date-time") return '"2026-01-01T00:00:00Z"';
    if (resolved.format === "date") return '"2026-01-01"';
    if (resolved.format === "uuid") return '"3fa85f64-5717-4562-b3fc-2c963f66afa6"';
    if (resolved.format === "binary") return 'new Blob(["..."])';
    if (resolved.format === "email" || field.includes("email")) return '"ada@example.com"';
    if (resolved.format === "uri" || field.endsWith("url") || field.endsWith("uri")) return '"https://example.com"';
    if (field === "id" || field.endsWith("_id") || field.endsWith("id")) return JSON.stringify(`${(name.replace(/_?id$/i, "") || "item").replace(/[^A-Za-z0-9]+/g, "_").toLowerCase()}_123`);
    if (field.includes("name")) return '"Ada Lovelace"';
    if (field.includes("currency")) return '"usd"';
    return JSON.stringify(name ? name.replace(/[^A-Za-z0-9]+/g, " ").trim().toLowerCase() || "text" : "text");
  }
  if (resolved.kind === "integer" || resolved.kind === "number") return field.includes("limit") ? "20" : "1";
  if (resolved.kind === "boolean") return "true";
  if (resolved.kind === "array") return depth > 2 ? "[]" : `[${tsExampleLiteral(resolved.items, schemas, name.replace(/s$/, ""), depth + 1)}]`;
  if (resolved.kind === "union") return resolved.variants[0] ? tsExampleLiteral(resolved.variants[0], schemas, name, depth + 1) : "{}";
  if (resolved.kind === "object") {
    if (depth > 3) return "{}";
    const fields = resolved.required.flatMap((key) => {
      const value = resolved.properties[key];
      return value ? [`${tsPropertyKey(key)}: ${tsExampleLiteral(value, schemas, key, depth + 1)}`] : [];
    });
    return fields.length ? `{ ${fields.join(", ")} }` : "{}";
  }
  return "{}";
}

function tsCompilingExample(member: string, op: Operation, schemas: Record<string, Schema>): string {
  const args: string[] = op.pathParams.map((param) => tsExampleLiteral(param.schema, schemas, param.example === undefined ? param.name : "", 0));
  op.pathParams.forEach((param, index) => { if (param.example !== undefined) args[index] = JSON.stringify(param.example); });
  const requiredQuery = op.queryParams.filter((param) => param.required);
  const requiredHeaders = op.headerParams.filter((param) => param.required);
  const tail: string[] = [];
  if (op.body) tail.push(op.bodyRequired || requiredQuery.length || requiredHeaders.length ? tsExampleLiteral(op.body, schemas, "", 0) : "");
  if (op.queryParams.length) {
    tail.push(requiredQuery.length
      ? `{ ${requiredQuery.map((param) => `${tsPropertyKey(param.name)}: ${param.example !== undefined ? JSON.stringify(param.example) : tsExampleLiteral(param.schema, schemas, param.name, 1)}`).join(", ")} }`
      : requiredHeaders.length ? "undefined" : "");
  }
  if (requiredHeaders.length) tail.push(`{ ${requiredHeaders.map((param) => `${JSON.stringify(param.name)}: ${exampleHeaderValue(param.name)}`).join(", ")} }`);
  while (tail.length && tail[tail.length - 1] === "") tail.pop();
  const call = `client.${member}(${[...args, ...tail.map((arg) => arg || "undefined")].join(", ")})`;
  const kind = tsResponseKind(op);
  if (kind === "binary") return `const response = await ${call};\n * const bytes = new Uint8Array(await response.arrayBuffer());`;
  return `const result = await ${call};`;
}

function tsExampleValue(schema: Schema): string {
  if (schema.kind === "string") return schema.enum?.[0] ? JSON.stringify(schema.enum[0]) : '"..."';
  if (schema.kind === "number" || schema.kind === "integer") return "1";
  if (schema.kind === "boolean") return "false";
  if (schema.kind === "array") return "[]";
  if (schema.kind === "object") {
    const fields = schema.required.flatMap((name) => {
      const field = schema.properties[name];
      return field ? [`${JSON.stringify(name)}: ${tsExampleValue(field)}`] : [];
    });
    return `{ ${fields.join(", ")} }`;
  }
  return "undefined as never";
}

function tsPagerExample(resourceName: string, alias: string, op: Operation, deprecated: boolean): string {
  const member = tsMember(resourceName, alias);
  const args: string[] = [];
  const queryRequired = op.queryParams.some((param) => param.required);
  if (op.pagination?.location === "body") {
    const body = op.body?.kind === "object" ? op.body : undefined;
    const bodyRequired = Boolean(body?.required.length);
    if (bodyRequired || queryRequired) args.push(body ? tsExampleValue(body) : "undefined as never");
    if (queryRequired) {
      args.push(`{ ${op.queryParams.filter((param) => param.required).map((param) => `${JSON.stringify(param.name)}: ${tsExampleValue(param.schema)}`).join(", ")} }`);
    }
  } else if (queryRequired) {
    args.push(`{ ${op.queryParams.filter((param) => param.required).map((param) => `${JSON.stringify(param.name)}: ${tsExampleValue(param.schema)}`).join(", ")} }`);
  }
  const call = `client.${member}(${args.join(", ")})`;
  return deprecated ? `const rows = await ${call};` : `for await (const row of ${call}) {}`;
}

/** A key must be a stable id the caller owns, so the placeholder is one. */
function exampleHeaderValue(name: string): string {
  return name.toLowerCase() === IDEMPOTENCY_HEADER ? '"your-stable-request-id"' : '"..."';
}

function tsMember(resource: string, alias: string): string {
  const ns = jsIdent(resource);
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(alias) ? `${ns}.${alias}` : `${ns}[${JSON.stringify(alias)}]`;
}

function tsSurfaceDoc(
  resource: Resource,
  alias: string,
  op: Operation,
  indent: string,
  style?: GenerateStyle,
  lockDocs?: LockDocs,
  errorType?: string,
  schemas?: Record<string, Schema>,
): string {
  const summary = docText(lockDocs?.summary ?? op.summary ?? op.name) || "Generated operation.";
  const lines = [`${indent}/**`, `${indent} * ${summary}`];
  const description = lockDocs?.description ?? (style?.fullDocs ? op.description : undefined);
  if (description && docText(description) && docText(description) !== summary) {
    lines.push(`${indent} *`);
    lines.push(...wrapDocLines(description, indent));
  }
  for (const param of op.pathParams) {
    const locked = lockDocs?.params?.[param.name];
    const desc = locked
      ? docText(locked)
      : (style?.fullDocs || schemas) && param.description
        ? docText(param.description)
        : schemas ? `The ${param.name.replace(/[_-]+/g, " ")} in the path.` : "Path parameter.";
    lines.push(`${indent} * @param ${jsIdent(param.name)} ${desc}`);
  }
  if (op.body && op.method !== "get") {
    const bodyDesc = lockDocs?.params?.body ? docText(lockDocs.params.body) : "Request body.";
    lines.push(`${indent} * @param body ${bodyDesc}`);
  }
  if (op.queryParams.length) {
    const first = style?.fullDocs ? op.queryParams.find((param) => param.description)?.description : undefined;
    const queryDesc = lockDocs?.params?.query
      ? docText(lockDocs.params.query)
      : first
        ? docText(first)
        : "Query parameters.";
    lines.push(`${indent} * @param query ${queryDesc}`);
  }
  if (style?.fullDocs || lockDocs?.returns) {
    const ret = lockDocs?.returns
      ? docText(lockDocs.returns)
      : op.successDescription
        ? docText(op.successDescription)
        : "The operation response.";
    lines.push(`${indent} * @returns ${ret}`);
  }
  if (errorType) lines.push(`${indent} * @throws {ApiError} \`body\` is ${errorType} when the API declares one.`);
  const ns = surfaceNs(op, "js", undefined, resource.name) || resource.name;
  const example = lockDocs?.example ?? tsSurfaceExample(ns, alias, op, schemas);
  if (example) lines.push(`${indent} * @example`, ...example.split("\n * ").map((line) => `${indent} * ${line}`));
  if (op.deprecated && schemas) lines.push(`${indent} * @deprecated The API marks this operation deprecated.`);
  lines.push(`${indent} */`);
  return `${lines.join("\n")}\n`;
}

function tsPagerDoc(
  resourceName: string,
  op: Operation,
  alias: string,
  deprecated = false,
  style?: GenerateStyle,
  lockDocs?: LockDocs,
): string {
  const summary = op.summary ? `${op.summary} (all pages)` : "Walk every page";
  const pagerDocs: LockDocs = {
    ...lockDocs,
    summary,
    example: lockDocs?.example ?? tsPagerExample(resourceName, alias, op, deprecated),
  };
  const body = tsSurfaceDoc(
    { name: resourceName, singular: resourceName, operations: [op] },
    alias,
    { ...op, summary },
    "  ",
    style,
    pagerDocs,
  );
  if (!deprecated) return body;
  return body.replace("  /**\n", `  /**\n  * Every row across every page, collected into one array (buffered in memory). ${PAGER_PRIMARY.js} streams the same rows.\n`);
}

/** "$.pagination.next_cursor" -> "page?.pagination?.next_cursor" */
function tsPathRead(path: string): string {
  return pathSegments(path).reduce((expr, part) => `${expr}?.${part}`, "page");
}

/** The pager's items read, typed structurally: a paginated success is often a
 *  union whose error-envelope member lacks the items key, so a direct property
 *  read fails tsc. The cast names only the path down to the items array, keeps
 *  the item type, and is runtime-identical to the optional chain. */
function tsRowsRead(path: string, item: string): string {
  const parts = pathSegments(path);
  let shape = `Array<${item}>`;
  for (let i = parts.length - 1; i >= 0; i -= 1) shape = `{ ${JSON.stringify(parts[i])}?: ${shape} }`;
  const chain = parts.reduce((expr, part) => `${expr}?.[${JSON.stringify(part)}]`, `(page as ${shape} | undefined)`);
  return `${chain} ?? []`;
}

/** "$.pagination.next_cursor" -> '(page.get("pagination") or {}).get("next_cursor")' */
function pyPathRead(path: string): string {
  const parts = pathSegments(path);
  const last = parts.pop();
  if (!last) return "None";
  const base = parts.reduce((expr, part) => `(${expr}.get(${JSON.stringify(part)}) or {})`, "page");
  return `${base}.get(${JSON.stringify(last)})`;
}

function pathSegments(path: string): string[] {
  return path.replace(/^\$\.?/, "").split(".").filter(Boolean);
}

function hasPaginatedOps(api: ApiIR): boolean {
  return api.resources.some((resource) => resource.operations.some((op) => op.pagination && isPageable(op, api.schemas)));
}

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

function tsListAll(
  op: Operation,
  api: ApiIR,
  sanitize: boolean,
  aliases: Map<string, string>,
  ids: Map<string, string>,
  resourceName: string,
  queryTypeName?: string,
  bodyTypeName?: string,
  generateStyle?: GenerateStyle,
  lock?: Lockfile,
  hoist?: Hoist,
): string {
  const id = pagerMethodId(op, "js", sanitize, ids, resourceName, "primary");
  const deprecatedId = pagerMethodId(op, "js", sanitize, ids, resourceName, "deprecated");
  const list = methodId(op, "js", sanitize, ids, resourceName);
  const items = op.pagination?.itemsPath ?? "$";
  const style = op.pagination?.style ?? "cursor";
  const cursorKey = op.pagination?.param ?? "cursor";
  const limitKey = op.pagination?.limitParam;
  // The paginator advances a numeric counter or a wire cursor, but the spec may type
  // the declared query or body field as a string. Send the injected value in that
  // field's scalar type so the generated call type-checks.
  const paginationBody = op.pagination?.location === "body" ? asObject(op.body ?? { kind: "any" }, api.schemas) : undefined;
  const kindOf = (name: string): "string" | "integer" | "number" | "boolean" | undefined => {
    const schema = paginationBody?.properties[name] ?? op.queryParams.find((p) => p.name === name)?.schema;
    return schema ? scalarKind(schema, api.schemas) : undefined;
  };
  const coerce = (expr: string, kind: ReturnType<typeof kindOf>, nullable = false): string => {
    const wrap = kind === "string" ? `String(${expr})` : kind === "integer" || kind === "number" ? `Number(${expr})` : expr;
    if (wrap === expr) return expr;
    // The empty branch is a literal `undefined`, not the variable: under a non-strict
    // tsconfig the variable's `undefined` member is erased and the leftover string arm
    // fails TS2322 against a numeric param. The kit must typecheck where it is consumed,
    // strict or not.
    return nullable ? `(${expr} == null ? undefined : ${wrap})` : wrap;
  };
  // The counter and the read limit are already numbers, so only a string-typed
  // param needs a cast; a numeric param takes the value unchanged.
  const coerceNumeric = (expr: string, kind: ReturnType<typeof kindOf>): string =>
    kind === "string" ? `String(${expr})` : expr;
  const cursorKind = kindOf(cursorKey);
  const limitKind = limitKey ? kindOf(limitKey) : undefined;
  // No declared limit param means no limit to send. An undeclared query key is drift
  // we would be adding ourselves, and some APIs reject it.
  const limitRead = limitKey ? `    let limit = query[${JSON.stringify(limitKey)}];\n` : "";
  // Spread the key in only when there is a value. A linked next that omits the page
  // size leaves limit undefined, and a bare cast would put the literal "undefined" on
  // the wire; a `limit == null ? undefined` guard does not type-check against a
  // required param. Omitting the key is what the Python pager already does.
  const limitArg = limitKey ? `, ...(limit == null ? {} : { ${JSON.stringify(limitKey)}: ${coerceNumeric("limit", limitKind)} })` : "";
  const shortPageStop = limitKey
    ? `      const requestedSize = Number(limit);
      if (Number.isFinite(requestedSize) && requestedSize > 0 && rows.length < requestedSize) break;
`
    : "";
  const item = tsListItemType(op, api, aliases, hoist);
  const queryType = queryTypeName ?? (op.queryParams.length ? tsQueryType(op.queryParams, sanitize, aliases) : undefined);
  // Read the path the IR declares. A fixed list of envelope keys reads the wrong field
  // and yields nothing, which looks like an empty API rather than a generator bug. With
  // no declared path, looseRows reads the same keys the harness itemsFromPage reads, so
  // the two row counts cannot diverge on an object-bodied page. A pager with declared
  // pagination reads strictly: a page it cannot locate rows in throws instead of
  // silently ending the walk with zero rows, which is the money-bug shape.
  const rowsExpr = (strict: boolean): string =>
    items === "$" ? `looseRows(page${strict ? ", true" : ""}) as Array<${item}>` : tsRowsRead(items, item);
  const rows = rowsExpr(Boolean(op.pagination));
  const progressCheck = `      // A server that ignores its continuation can replay a page forever.
      // Reject the repeat before yielding duplicate rows. Only the previous page is
      // held, so a streaming walk stays O(1) in memory however long the list is.
      const pageKey = paginationPageKey(rows);
      if (pageKey === lastPageKey) throw new Error("pagination made no progress: repeated page");
      lastPageKey = pageKey;
`;
  const docs = lockDocsFor(op, lock, generateStyle);
  const doc = tsPagerDoc(resourceName, op, PAGER_PRIMARY.js, false, generateStyle, docs);
  const deprecatedDoc = tsPagerDoc(resourceName, op, PAGER_DEPRECATED.js, true, generateStyle, docs);
  // No `= {}` default when a parameter is required: an empty object is not assignable to a required-member type.
  const queryRequired = op.queryParams.some((param) => param.required);
  const paramsDefault = queryRequired ? "" : " = {}";
  const queryOptional = queryRequired ? "" : "?";
  const wrapArgs = queryType ? `query${queryOptional}: ${queryType}` : "";
  const wrapCall = queryType ? "query" : "";
  const wrap = `${deprecatedDoc}  async ${deprecatedId}(${wrapArgs}): Promise<Array<${item}>> {
    const rows: Array<${item}> = [];
    for await (const row of this.${id}(${wrapCall})) rows.push(row);
    return rows;
  }`;
  if (!op.pagination) {
    // Spread into a fresh literal: a named params type has no index signature to pass bare.
    const call = queryType ? `this.${list}({ ...query })` : `this.${list}()`;
    const args = queryType ? `query: ${queryType}${paramsDefault}` : "";
    return `${doc}  async *${id}(${args}): AsyncGenerator<${item}> {
    const page = await ${call};
    const rows = ${rows};
    for (const row of rows) yield row;
  }

${wrap}`;
  }
  const named = op.pagination?.cursorPath ? tsPathRead(op.pagination.cursorPath) : undefined;
  // When the spec names the cursor we read exactly that. Guessing a second field would
  // paper over spec-versus-wire drift, which is the thing lockstep is supposed to report.
  const next = named ?? "looseNext(page)";
  const pageQuery = queryType ?? "Record<string, string | number | boolean | undefined>";
  const terminal = op.pagination?.currentPagePath && op.pagination.totalPagesPath
    ? `      const declaredCurrentPage = Number(${tsPathRead(op.pagination.currentPagePath)});
      const declaredTotalPages = Number(${tsPathRead(op.pagination.totalPagesPath)});
      if (Number.isFinite(declaredCurrentPage) && Number.isFinite(declaredTotalPages) && declaredCurrentPage >= declaredTotalPages) break;
`
    : "";
  const pageCall = (body: string | undefined, query: string | undefined): string => {
    const args: string[] = [];
    if (op.body) args.push(body ?? "undefined");
    if (op.queryParams.length) args.push(query ?? "undefined");
    if (op.headerParams.length) args.push("undefined");
    if (op.cookieParams.length) args.push("undefined");
    args.push("opts");
    return `this.${list}(${args.join(", ")})`;
  };
  if (op.pagination.location === "body") {
    const bodyType = bodyTypeName ?? "Record<string, unknown>";
    const bodyRequired = Boolean(paginationBody?.required.length);
    const bodyQueryRequired = op.queryParams.some((param) => param.required);
    const bodyDefault = bodyRequired || bodyQueryRequired ? "" : " = {}";
    const extraQuery = queryType ? `, query${bodyQueryRequired ? "" : "?"}: ${queryType}` : "";
    const callQuery = queryType ? ", query" : "";
    const pageWrap = `${deprecatedDoc}  async ${deprecatedId}(body: ${bodyType}${bodyDefault}${extraQuery}, opts?: RequestOptions): Promise<Array<${item}>> {
    const rows: Array<${item}> = [];
    for await (const row of this.${id}(body${callQuery}, opts)) rows.push(row);
    return rows;
  }`;
    const bodyLimitRead = limitKey ? `    let limit = body[${JSON.stringify(limitKey)}];\n` : "";
    const bodyLimitArg = limitKey ? `, ...(limit == null ? {} : { ${JSON.stringify(limitKey)}: ${coerceNumeric("limit", limitKind)} })` : "";
    if (style === "page") {
      const advance = named
        ? `      const nextValue = ${named};
      if (rows.length === 0 || nextValue == null) break;
      const nextPage = Number(nextValue);
      if (!Number.isFinite(nextPage) || nextPage <= pageNo) break;
      pageNo = nextPage;`
        : `      if (rows.length === 0) break;
      pageNo += 1;`;
      return `${doc}  async *${id}(body: ${bodyType}${bodyDefault}${extraQuery}, opts?: RequestOptions): AsyncGenerator<${item}> {
    const template = { ...body };
    let pageNo = Number(body[${JSON.stringify(cursorKey)}] ?? 1);
    if (!Number.isFinite(pageNo) || pageNo < 1) pageNo = 1;
    let lastPageKey: string | undefined;
${bodyLimitRead}    for (;;) {
      const requestBody = { ...template, ${JSON.stringify(cursorKey)}: ${coerceNumeric("pageNo", cursorKind)}${bodyLimitArg} };
      const page = await ${pageCall("requestBody", queryType ? "query" : undefined)};
      const rows = ${rows};
${progressCheck}      for (const row of rows) yield row;
${terminal}${advance}
    }
  }

${pageWrap}`;
    }
    if (style === "offset") {
      return `${doc}  async *${id}(body: ${bodyType}${bodyDefault}${extraQuery}, opts?: RequestOptions): AsyncGenerator<${item}> {
    const template = { ...body };
    let offset = Number(body[${JSON.stringify(cursorKey)}] ?? 0) || 0;
    let lastPageKey: string | undefined;
${bodyLimitRead}    for (;;) {
      const requestBody = { ...template, ${JSON.stringify(cursorKey)}: ${coerceNumeric("offset", cursorKind)}${bodyLimitArg} };
      const page = await ${pageCall("requestBody", queryType ? "query" : undefined)};
      const rows = ${rows};
${progressCheck}      for (const row of rows) yield row;
      const rec = page && typeof page === "object" && !Array.isArray(page) ? page as { next?: unknown } : undefined;
      if (rec && "next" in rec && (rec.next === null || rec.next === "")) break;
      if (rows.length === 0) break;
${shortPageStop}      offset += rows.length;
    }
  }

${pageWrap}`;
    }
    return `${doc}  async *${id}(body: ${bodyType}${bodyDefault}${extraQuery}, opts?: RequestOptions): AsyncGenerator<${item}> {
    const template = { ...body };
    let cursor: string | number | undefined = body[${JSON.stringify(cursorKey)}] as string | number | undefined;
    const seenCursors = new Set<string>(cursor == null ? [] : [String(cursor)]);
    let lastPageKey: string | undefined;
${bodyLimitRead}    for (;;) {
      const requestBody = { ...template, ...(cursor == null ? {} : { ${JSON.stringify(cursorKey)}: ${coerce("cursor", cursorKind, false)} })${bodyLimitArg} };
      const page = await ${pageCall("requestBody", queryType ? "query" : undefined)};
      const rows = ${rows};
${progressCheck}      for (const row of rows) yield row;
      let next: unknown = ${next};
      if ((next == null || String(next) === "") && rows.length > 0) next = hasMoreNext(page, rows, ${isAfterParam(cursorKey)});
      if (next == null || String(next) === "" || rows.length === 0) break;
      const key = String(next);
      if (seenCursors.has(key)) break;
      seenCursors.add(key);
      cursor = ${coerce("next", cursorKind, true)};
    }
  }

${pageWrap}`;
  }
  const pageWrap = `${deprecatedDoc}  async ${deprecatedId}(query${queryOptional}: ${pageQuery}, opts?: RequestOptions): Promise<Array<${item}>> {
    const rows: Array<${item}> = [];
    for await (const row of this.${id}(query, opts)) rows.push(row);
    return rows;
  }`;
  if (style === "page") {
    const advance = named
      ? `      const nextValue = ${named};
      if (nextValue == null) break;
      const nextPage = Number(nextValue);
      if (!Number.isFinite(nextPage) || nextPage <= pageNo) break;
      pageNo = nextPage;`
      // Never stop on a short page: a server that caps per_page below the requested
      // value returns a short-but-full page with more to come.
      : `      pageNo += 1;`;
    return `${doc}  async *${id}(query: ${pageQuery}${paramsDefault}, opts?: RequestOptions): AsyncGenerator<${item}> {
    let q = { ...query };
    let pageNo = Number(query[${JSON.stringify(cursorKey)}] ?? 1);
    if (!Number.isFinite(pageNo) || pageNo < 1) pageNo = 1;
    let lastPageKey: string | undefined;
${limitRead}    for (;;) {
      const requestQuery = { ...q, ${JSON.stringify(cursorKey)}: ${coerceNumeric("pageNo", cursorKind)}${limitArg} };
      const page = await ${pageCall(undefined, "requestQuery")};
      const rows = ${rows};
${progressCheck}      for (const row of rows) yield row;
      // An empty page ends the walk even when the body still carries a continuation.
      // Following a next link past the end is an unbounded GET flood of a live API.
      if (rows.length === 0) break;
      const linkedNext = page && typeof page === "object" && !Array.isArray(page) ? (page as { next?: unknown }).next : undefined;
      const linked = continuationQuery(linkedNext, this.options.baseUrl, ${JSON.stringify(op.path)}, requestQuery);
      if (linked) {
        const linkedPage = Number(linked[${JSON.stringify(cursorKey)}]);
        if (!Number.isFinite(linkedPage) || linkedPage <= pageNo) break;
        q = linked as unknown as typeof q;
        pageNo = linkedPage;
${limitKey ? `        limit = q[${JSON.stringify(limitKey)}];` : ""}
        continue;
      }
${terminal}${advance}
    }
  }

${pageWrap}`;
  }
  if (style === "offset") {
    // An offset API carries no cursor on the wire: the client advances the offset
    // itself, by the rows it saw. Treating the offset param as a cursor (the old
    // fallthrough) never advanced and ended every walk on page one. Stops on an
    // empty page, and on a short page when the request carried a limit.
    return `${doc}  async *${id}(query: ${pageQuery}${paramsDefault}, opts?: RequestOptions): AsyncGenerator<${item}> {
    let q = { ...query };
    let offset = Number(query[${JSON.stringify(cursorKey)}] ?? 0) || 0;
    let lastPageKey: string | undefined;
${limitRead}    for (;;) {
      const requestQuery = { ...q, ${JSON.stringify(cursorKey)}: ${coerceNumeric("offset", cursorKind)}${limitArg} };
      const page = await ${pageCall(undefined, "requestQuery")};
      const rows = ${rows};
${progressCheck}      for (const row of rows) yield row;
      // An empty page ends the walk even when the body still carries a continuation.
      // Following a next link past the end is an unbounded GET flood of a live API.
      if (rows.length === 0) break;
      // An explicit next: null (or "") is the wire saying done. Absence says nothing
      // and the arithmetic continues, so a page that omits it cannot end the walk early.
      const rec = page && typeof page === "object" && !Array.isArray(page) ? page as { next?: unknown } : undefined;
      if (rec && "next" in rec && (rec.next === null || rec.next === "")) break;
      const linked = continuationQuery(rec?.next, this.options.baseUrl, ${JSON.stringify(op.path)}, requestQuery);
      if (linked) {
        const linkedOffset = Number(linked[${JSON.stringify(cursorKey)}]);
        if (!Number.isFinite(linkedOffset) || linkedOffset <= offset) break;
        q = linked as unknown as typeof q;
        offset = linkedOffset;
${limitKey ? `        limit = q[${JSON.stringify(limitKey)}];` : ""}
        continue;
      }
${shortPageStop}      offset += rows.length;
    }
  }

${pageWrap}`;
  }
  return `${doc}  async *${id}(query: ${pageQuery}${paramsDefault}, opts?: RequestOptions): AsyncGenerator<${item}> {
    let q = { ...query };
    let cursor: string | number | undefined = query[${JSON.stringify(cursorKey)}] as string | number | undefined;
    const seenCursors = new Set<string>(cursor == null ? [] : [String(cursor)]);
    let lastPageKey: string | undefined;
${limitRead}    for (;;) {
      const requestQuery = { ...q, ...(cursor == null ? {} : { ${JSON.stringify(cursorKey)}: ${coerce("cursor", cursorKind, false)} })${limitArg} };
      const page = await ${pageCall(undefined, "requestQuery")};
      const rows = ${rows};
${progressCheck}      for (const row of rows) yield row;
      let next: unknown = ${next};
      const linkedNext = page && typeof page === "object" && !Array.isArray(page) ? (page as { next?: unknown }).next : undefined;
      const linked = continuationQuery(linkedNext, this.options.baseUrl, ${JSON.stringify(op.path)}, requestQuery);
      if (linked) {
        q = linked as unknown as typeof q;
        next = linked[${JSON.stringify(cursorKey)}] as unknown as string | number | undefined;
${limitKey ? `        limit = q[${JSON.stringify(limitKey)}];` : ""}
      }
      if ((next == null || String(next) === "") && rows.length > 0) next = hasMoreNext(page, rows, ${isAfterParam(cursorKey)});
      if (next == null || String(next) === "" || rows.length === 0) break;
      const cursorKey = String(next);
      if (seenCursors.has(cursorKey)) break;
      seenCursors.add(cursorKey);
      // The injected value is coerced to the param type at the call, so the cursor
      // itself stays the loose wire type looseNext returns.
      cursor = ${coerce("next", cursorKind, true)};
    }
  }

${pageWrap}`;
}

function pyListAllFn(
  op: Operation,
  api: ApiIR,
  typeAliases: Map<string, string>,
  sanitize: boolean,
  ids: Map<string, string>,
  resourceName: string,
  pep604: boolean,
  bodyTypeName?: string,
  queryTypeName?: string,
  asyncMode = false,
  hoist?: Hoist,
): string {
  const id = pagerMethodId(op, "py", sanitize, ids, resourceName, "primary");
  const deprecatedId = pagerMethodId(op, "py", sanitize, ids, resourceName, "deprecated");
  const list = methodId(op, "py", sanitize, ids, resourceName);
  const items = op.pagination?.itemsPath ?? "$";
  const style = op.pagination?.style ?? "cursor";
  const cursorKey = op.pagination?.param ?? "cursor";
  const limitKey = op.pagination?.limitParam;
  const paginationBody = op.pagination?.location === "body" ? asObject(op.body ?? { kind: "any" }, api.schemas) : undefined;
  const kindOf = (name: string): "string" | "integer" | "number" | "boolean" | undefined => {
    const schema = paginationBody?.properties[name] ?? op.queryParams.find((param) => param.name === name)?.schema;
    return schema ? scalarKind(schema, api.schemas) : undefined;
  };
  const pyCoerce = (expr: string, kind: ReturnType<typeof kindOf>): string =>
    kind === "string" ? `str(${expr})` : kind === "integer" ? `int(${expr})` : kind === "number" ? `float(${expr})` : expr;
  const cursorKind = kindOf(cursorKey);
  const limitKind = limitKey ? kindOf(limitKey) : undefined;
  const pyLimitRead = limitKey ? `        limit = q.get(${JSON.stringify(limitKey)})
        if limit is not None:
            limit = ${pyCoerce("limit", limitKind)}
` : "";
  const pyLimitArg = limitKey ? `, **({${JSON.stringify(limitKey)}: limit} if limit is not None else {})` : "";
  const pyLinkedLimit = limitKey ? `                linked_limit = q.get(${JSON.stringify(limitKey)})
                limit = ${pyCoerce("linked_limit", limitKind)} if linked_limit is not None else None` : "";
  const pyShortPageStop = limitKey
    ? `
            try:
                _size = int(limit)  # type: ignore[arg-type]
            except (TypeError, ValueError):
                _size = 0
            if _size > 0 and len(rows) < _size:
                break`
    : "";
  const pyNextCursor = op.pagination?.cursorPath
    ? pyPathRead(op.pagination.cursorPath)
    : "_loose_cursor(page)";
  // A pager with declared pagination reads strictly: a page it cannot locate rows
  // in raises instead of silently ending the walk with zero rows.
  const rows = items === "$"
    ? (op.pagination ? "_loose_rows(page, True)" : "_loose_rows(page)")
    : `(${pyPathRead(items)} or []) if isinstance(page, dict) else []`;
  const progressCheck = `            page_key = _pagination_page_key(rows)
            if page_key == last_page_key:
                raise RuntimeError("pagination made no progress: repeated page")
            last_page_key = page_key
`;
  const queryRequired = op.queryParams.some((param) => param.required);
  const queryType = queryTypeName ?? "dict[str, object]";
  const queryArg = queryRequired ? `query: ${queryType}` : `query: ${pyOptional(queryType, pep604)} = None`;
  const controls = `max_retries: ${pyOptional("int", pep604)} = None, timeout: ${pyOptional("float", pep604)} = None`;
  const callControls = ", max_retries=max_retries, timeout=timeout";
  const def = asyncMode ? "async def" : "def";
  const item = pyListItemType(op, api, typeAliases, pep604, hoist);
  const iteratorType = asyncMode ? `AsyncIterator[${item}]` : `Iterator[${item}]`;
  const pyTerminal = op.pagination?.currentPagePath && op.pagination.totalPagesPath
    ? `            try:
                declared_current_page = int(${pyPathRead(op.pagination.currentPagePath)})
                declared_total_pages = int(${pyPathRead(op.pagination.totalPagesPath)})
            except (TypeError, ValueError):
                pass
            else:
                if declared_current_page >= declared_total_pages:
                    break
`
    : "";
  const awaitList = asyncMode ? "await " : "";
  const yieldRows = (indent: number) => {
    const pad = " ".repeat(indent);
    return asyncMode ? `${pad}for row in rows:\n${pad}    yield row` : `${pad}yield from rows`;
  };
  if (op.pagination?.location === "body") {
    const bodyObject = asObject(op.body ?? { kind: "any" }, api.schemas);
    const bodyType = bodyTypeName ?? "dict[str, object]";
    const bodyRequired = Boolean(bodyObject?.required.length);
    const bodyQueryRequired = queryRequired;
    const bodyAnnotation = bodyRequired ? bodyType : pyOptional(bodyType, pep604);
    const bodyDefault = bodyRequired || bodyQueryRequired ? "" : " = None";
    const extraArgs = op.queryParams.length ? `, ${queryArg}, *, ${controls}` : `, *, ${controls}`;
    const callQuery = op.queryParams.length ? ", query=query" : "";
    const delegateQuery = op.queryParams.length ? ", query" : "";
    const wrap = asyncMode
      ? `

    ${def} ${deprecatedId}(self, body: ${bodyAnnotation}${bodyDefault}${extraArgs}) -> list[${item}]:
        if max_retries is None and timeout is None:
            return [row async for row in self.${id}(body${delegateQuery})]
        return [row async for row in self.${id}(body${callQuery}${callControls})]`
      : `

    ${def} ${deprecatedId}(self, body: ${bodyAnnotation}${bodyDefault}${extraArgs}) -> list[${item}]:
        if max_retries is None and timeout is None:
            return list(self.${id}(body${delegateQuery}))
        return list(self.${id}(body${callQuery}${callControls}))`;
    const bodyLimitRead = limitKey ? `        limit = template.get(${JSON.stringify(limitKey)})
        if limit is not None:
            limit = ${pyCoerce("limit", limitKind)}
` : "";
    const bodyLimitArg = limitKey ? `, **({${JSON.stringify(limitKey)}: limit} if limit is not None else {})` : "";
    const optionalBodyKeys = [
      bodyObject?.required.includes(cursorKey) ? undefined : cursorKey,
      limitKey && !bodyObject?.required.includes(limitKey) ? limitKey : undefined,
    ].filter((key): key is string => Boolean(key));
    const bodyOptionalCleanup = optionalBodyKeys.length
      ? `${optionalBodyKeys.map((key) => `        if template.get(${JSON.stringify(key)}) is None:\n            template.pop(${JSON.stringify(key)}, None)`).join("\n")}\n`
      : "";
    if (style === "page") {
      const advance = op.pagination.cursorPath
        ? `            nxt = (${pyNextCursor}) if isinstance(page, dict) else None
            if not rows or nxt is None:
                break
            try:
                next_page = int(nxt)
            except (TypeError, ValueError):
                break
            if next_page <= page_no:
                break
            page_no = next_page`
        : `            if not rows:
                break
            page_no += 1`;
      return `    ${def} ${id}(self, body: ${bodyAnnotation}${bodyDefault}${extraArgs}) -> ${iteratorType}:
        template = dict(body or {})
${bodyOptionalCleanup}        try:
            page_no = int(template.get(${JSON.stringify(cursorKey)}, 1))  # type: ignore[arg-type]
        except (TypeError, ValueError):
            page_no = 1
        if page_no < 1:
            page_no = 1
        last_page_key = None
${bodyLimitRead}        while True:
            request_body = {**template, ${JSON.stringify(cursorKey)}: ${pyCoerce("page_no", cursorKind)}${bodyLimitArg}}
            page = ${awaitList}self.${list}(request_body${callQuery}${callControls})
            rows = ${rows}
${progressCheck}${yieldRows(12)}
${pyTerminal}${advance}${wrap}`;
    }
    if (style === "offset") {
      return `    ${def} ${id}(self, body: ${bodyAnnotation}${bodyDefault}${extraArgs}) -> ${iteratorType}:
        template = dict(body or {})
${bodyOptionalCleanup}        try:
            offset = int(template.get(${JSON.stringify(cursorKey)}) or 0)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            offset = 0
        last_page_key = None
${bodyLimitRead}        while True:
            request_body = {**template, ${JSON.stringify(cursorKey)}: ${pyCoerce("offset", cursorKind)}${bodyLimitArg}}
            page = ${awaitList}self.${list}(request_body${callQuery}${callControls})
            rows = ${rows}
${progressCheck}${yieldRows(12)}
            if isinstance(page, dict) and "next" in page and (page.get("next") is None or page.get("next") == ""):
                break
            if not rows:
                break${pyShortPageStop}
            offset += len(rows)${wrap}`;
    }
    return `    ${def} ${id}(self, body: ${bodyAnnotation}${bodyDefault}${extraArgs}) -> ${iteratorType}:
        template = dict(body or {})
${bodyOptionalCleanup}        cursor = template.get(${JSON.stringify(cursorKey)})
        if cursor is not None:
            cursor = ${pyCoerce("cursor", cursorKind)}
        seen_cursors = set() if cursor is None else {str(cursor)}
        last_page_key = None
${bodyLimitRead}        while True:
            request_body = {**template, **({${JSON.stringify(cursorKey)}: cursor} if cursor is not None else {})${bodyLimitArg}}
            page = ${awaitList}self.${list}(request_body${callQuery}${callControls})
            rows = ${rows}
${progressCheck}${yieldRows(12)}
            nxt = (${pyNextCursor}) if isinstance(page, dict) else None
            if (nxt is None or nxt == "") and rows:
                nxt = _has_more_next(page, rows, ${isAfterParam(cursorKey) ? "True" : "False"})
            if nxt is None or nxt == "" or not rows:
                break
            cursor_key = str(nxt)
            if cursor_key in seen_cursors:
                break
            seen_cursors.add(cursor_key)
            cursor = ${pyCoerce("nxt", cursorKind)}${wrap}`;
  }
  const noQuery = !op.pagination && !op.queryParams.length;
  const wrap = noQuery
    ? asyncMode
      ? `

    ${def} ${deprecatedId}(self, *, ${controls}) -> list[${item}]:
        \"\"\"Collect every item from the generated paginator.\"\"\"
        return [row async for row in self.${id}(max_retries=max_retries, timeout=timeout)]`
      : `

    ${def} ${deprecatedId}(self, *, ${controls}) -> list[${item}]:
        \"\"\"Collect every item from the generated paginator.\"\"\"
        return list(self.${id}(max_retries=max_retries, timeout=timeout))`
    : asyncMode
      ? `

    ${def} ${deprecatedId}(self, ${queryArg}, *, ${controls}) -> list[${item}]:
        \"\"\"Collect every item from the generated paginator.\"\"\"
        if max_retries is None and timeout is None:
            return [row async for row in self.${id}(query)]
        return [row async for row in self.${id}(query${callControls})]`
      : `

    ${def} ${deprecatedId}(self, ${queryArg}, *, ${controls}) -> list[${item}]:
        \"\"\"Collect every item from the generated paginator.\"\"\"
        if max_retries is None and timeout is None:
            return list(self.${id}(query))
        return list(self.${id}(query${callControls}))`;
  if (!op.pagination) {
    if (!op.queryParams.length) {
      return `    ${def} ${id}(self, *, ${controls}) -> ${iteratorType}:
        \"\"\"Iterate through every item returned by this operation.\"\"\"
        page = ${awaitList}self.${list}(max_retries=max_retries, timeout=timeout)
        rows = ${rows}
${yieldRows(8)}${wrap}`;
    }
    return `    ${def} ${id}(self, ${queryArg}, *, ${controls}) -> ${iteratorType}:
        \"\"\"Iterate through every item returned by this operation.\"\"\"
        page = ${awaitList}self.${list}(query, max_retries=max_retries, timeout=timeout)
        rows = ${rows}
${yieldRows(8)}${wrap}`;
  }
  if (style === "page") {
    const advance = op.pagination?.cursorPath
      ? `            nxt = (${pyNextCursor}) if isinstance(page, dict) else None
            if nxt is None:
                break
            try:
                next_page = int(nxt)
            except (TypeError, ValueError):
                break
            if next_page <= page_no:
                break
            page_no = next_page`
      // Never stop on a short page (a capped per_page returns a short full page).
      : `            page_no += 1`;
    return `    ${def} ${id}(self, ${queryArg}, *, ${controls}) -> ${iteratorType}:
        \"\"\"Iterate through every item returned by this operation.\"\"\"
        q = dict(query or {})
        try:
            page_no = int(q.get(${JSON.stringify(cursorKey)}, 1))  # type: ignore[arg-type]
        except (TypeError, ValueError):
            page_no = 1
        if page_no < 1:
            page_no = 1
        last_page_key = None
${pyLimitRead}        while True:
            request_q = {**q, ${JSON.stringify(cursorKey)}: ${pyCoerce("page_no", cursorKind)}${pyLimitArg}}
            page = ${awaitList}self.${list}(request_q${callControls})
            rows = ${rows}
${progressCheck}${yieldRows(12)}
            # An empty page ends the walk even when the body still carries a continuation.
            # Following a next link past the end is an unbounded GET flood of a live API.
            if not rows:
                break
            linked_next = page.get("next") if isinstance(page, dict) else None
            linked_query = _continuation_query(linked_next, self.base_url, ${JSON.stringify(op.path)}, request_q)
            if linked_query is not None:
                try:
                    linked_page = int(linked_query.get(${JSON.stringify(cursorKey)}, ""))
                except (TypeError, ValueError):
                    break
                if linked_page <= page_no:
                    break
                q = linked_query
                page_no = linked_page
${pyLinkedLimit}
                continue
${pyTerminal}${advance}${wrap}`;
  }
  if (style === "offset") {
    // An offset API carries no cursor on the wire: the client advances the offset
    // itself, by the rows it saw. Stops on an empty page, and on a short page when
    // the request carried a limit.
    return `    ${def} ${id}(self, ${queryArg}, *, ${controls}) -> ${iteratorType}:
        \"\"\"Iterate through every item returned by this operation.\"\"\"
        q = dict(query or {})
        try:
            offset = int(q.get(${JSON.stringify(cursorKey)}) or 0)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            offset = 0
        last_page_key = None
${pyLimitRead}        while True:
            request_q = {**q, ${JSON.stringify(cursorKey)}: ${pyCoerce("offset", cursorKind)}${pyLimitArg}}
            page = ${awaitList}self.${list}(request_q${callControls})
            rows = ${rows}
${progressCheck}${yieldRows(12)}
            # An empty page ends the walk even when the body still carries a continuation.
            # Following a next link past the end is an unbounded GET flood of a live API.
            if not rows:
                break
            # An explicit next of None (or "") is the wire saying done. Absence says nothing.
            if isinstance(page, dict) and "next" in page and (page.get("next") is None or page.get("next") == ""):
                break
            linked_query = _continuation_query(page.get("next") if isinstance(page, dict) else None, self.base_url, ${JSON.stringify(op.path)}, request_q)
            if linked_query is not None:
                try:
                    linked_offset = int(linked_query.get(${JSON.stringify(cursorKey)}, ""))
                except (TypeError, ValueError):
                    break
                if linked_offset <= offset:
                    break
                q = linked_query
                offset = linked_offset
${pyLinkedLimit}
                continue${pyShortPageStop}
            offset += len(rows)${wrap}`;
  }
  return `    ${def} ${id}(self, ${queryArg}, *, ${controls}) -> ${iteratorType}:
        \"\"\"Iterate through every item returned by this operation.\"\"\"
        q = dict(query or {})
        cursor = q.get(${JSON.stringify(cursorKey)})
        if cursor is not None:
            cursor = ${pyCoerce("cursor", cursorKind)}
        seen_cursors = set() if cursor is None else {str(cursor)}
        last_page_key = None
${pyLimitRead}        while True:
            request_q = {**q, **({${JSON.stringify(cursorKey)}: cursor} if cursor is not None else {})${pyLimitArg}}
            page = ${awaitList}self.${list}(request_q${callControls})
            rows = ${rows}
${progressCheck}${yieldRows(12)}
            nxt = (${pyNextCursor}) if isinstance(page, dict) else None
            linked_next = page.get("next") if isinstance(page, dict) else None
            linked_query = _continuation_query(linked_next, self.base_url, ${JSON.stringify(op.path)}, request_q)
            if linked_query is not None:
                q = linked_query
                nxt = linked_query.get(${JSON.stringify(cursorKey)})
${pyLinkedLimit}
            if (nxt is None or nxt == "") and rows:
                nxt = _has_more_next(page, rows, ${isAfterParam(cursorKey) ? "True" : "False"})
            if nxt is None or nxt == "" or not rows:
                break
            cursor_key = str(nxt)
            if cursor_key in seen_cursors:
                break
            seen_cursors.add(cursor_key)
            cursor = ${pyCoerce("nxt", cursorKind)}${wrap}`;
}

function tsParamFieldType(schema: Schema, aliases: Map<string, string>, hoist?: Hoist): string {
  if (schema.kind === "union") {
    const kept = schema.variants.filter((variant) => variant.kind !== "any");
    if (kept.length && kept.length < schema.variants.length) {
      return tsType({ ...schema, variants: kept }, aliases, false, hoist);
    }
  }
  return tsType(schema, aliases, false, hoist);
}

function tsQueryType(
  params: { name: string; schema: Schema; required: boolean }[],
  _sanitize: boolean,
  aliases: Map<string, string>,
  hoist?: Hoist,
): string {
  // Keyed by the wire name, not a sanitized identifier: three distinct range
  // filters (DateCreated, DateCreated<, DateCreated>) no longer collapse onto
  // one property and emit a duplicate-identifier interface. renderTs quotes a
  // key that is not a plain identifier, so each survives and reaches the wire.
  const node: TypeNode = {
    kind: "object",
    fields: params.map((param) => {
      const field = hoist ? nestHoist(hoist, `Params${pascalTypeName(param.name)}`) : undefined;
      return {
        wire: param.name,
        required: param.required,
        type: { kind: "raw", ts: tsParamFieldType(param.schema, aliases, field) },
      };
    }),
  };
  return renderTs(node);
}

function emitParamTypes(types: Map<string, string>): string {
  if (!types.size) return "";
  const parts = [...types.entries()].map(([name, body]) => {
    const trimmed = body.trim();
    if (isPureObjectType(trimmed)) return `export interface ${name} ${trimmed}`;
    return `export type ${name} = ${trimmed};`;
  });
  return `${parts.join("\n\n")}\n\n`;
}

function hasStreamOps(api: ApiIR): boolean {
  return api.resources.some((resource) => resource.operations.some((op) => op.stream));
}

/** Marks where one emitted module ends and the next begins. Stripped from the single-file form. */
const TS_MODULE_MARK = "//@@module ";

/** The names a kit carries so the SDK reads as the API owner's, never as the generator's. */
export interface TsSdkBrand {
  /** npm package name. Sent in the user agent and used to brand error identity. */
  packageName: string;
  version: string;
  /** Upper snake prefix for `<PREFIX>_API_KEY` and `<PREFIX>_BASE_URL`. */
  envPrefix: string;
}

/**
 * Upper snake case of the title's words. A word is never split on its inner capitals:
 * the owner writes OPENAI_API_KEY and ELEVENLABS_API_KEY, not OPEN_AI or ELEVEN_LABS.
 */
export function tsEnvPrefix(api: ApiIR): string {
  const prefix = apiNameParts(api).join("_").replace(/^[^A-Za-z]+/, "").toUpperCase();
  return prefix || "API";
}

export function tsSdkBrand(api: ApiIR, publish?: PublishConfig): TsSdkBrand {
  return {
    packageName: packageNames(api, publish).npm,
    version: kitVersion(api, publish?.version),
    envPrefix: publish?.envPrefix ?? tsEnvPrefix(api),
  };
}

/** How the success body reaches the caller. Read by the signature and by the request call. */
function tsResponseKind(op: Operation): "json" | "sse" | "binary" | "text" {
  if (op.stream) return "sse";
  const media = (op.successMediaType ?? "").split(";")[0]!.trim().toLowerCase();
  if (!media || /json/.test(media)) return "json";
  if (media.startsWith("text/") || media === "application/xml" || media.endsWith("+xml")) return "text";
  return "binary";
}

/**
 * One event of the stream. Read from the `text/event-stream` schema, never from
 * `success`: on an operation that also answers JSON, `success` is the JSON body.
 */
function tsSseItemType(op: Operation, typeAliases: Map<string, string>): string {
  return op.streamEvent ? tsType(op.streamEvent, typeAliases) : "unknown";
}

function stripTsModuleMarks(marked: string): string {
  return marked.split("\n").filter((line) => !line.startsWith(TS_MODULE_MARK)).join("\n");
}

function generateTsSdkMarked(api: ApiIR, sanitize: boolean, naming: NamingOverlay | undefined, style: GenerateStyle | undefined, lock: Lockfile | undefined, brand: TsSdkBrand): string {
  const resolved = resolveStyle(style);
  const surfacePlan = buildSurfacePlan(api, sanitize, naming);
  const className = clientClassName(api);
  const typeAliases = schemaAliases(api);
  const ids = methodIds(api, "js", sanitize, naming);
  const aliasesMap = resourceAliasMaps(api, "js", sanitize, ids, naming);
  const planFor = (resource: Resource, op: Operation): SurfaceOperationPlan => {
    const found = surfacePlan.operations.find((row) => row.sourceResource === resource.name && row.operationId === op.id && row.path === op.path && row.method === op.method.toUpperCase());
    if (!found) throw new Error(`surface plan missing ${op.method.toUpperCase()} ${op.path}`);
    return found;
  };
  const stream = hasStreamOps(api);
  const declaredAuthSchemes = api.authSchemes ?? {};
  const fallbackAuthName = "$default";
  const compiledAuthSchemes = Object.keys(declaredAuthSchemes).length
    ? declaredAuthSchemes
    : authOf(api).kind === "none"
      ? {}
      : { [fallbackAuthName]: authOf(api) };
  const authRequirementsFor = (op: Operation) => op.authRequirements ?? api.authRequirements ?? (
    Object.keys(compiledAuthSchemes).length ? [{ schemes: [{ name: Object.keys(compiledAuthSchemes).sort()[0]!, scopes: [] }] }] : []
  );
  const streamUsed = new Set(ids.values());
  const streamIds = new Map<Operation, string>();
  const streamManagerIds = new Map<Operation, string>();
  for (const resource of api.resources) {
    for (const op of resource.operations) {
      if (!op.stream) continue;
      const base = methodId(op, "js", sanitize, ids, resource.name);
      streamManagerIds.set(op, uniqueIdent(`${base}Stream`, streamUsed));
      streamIds.set(op, uniqueIdent(`${base}Iterator`, streamUsed));
    }
  }
  const paramUsed = new Set<string>([
    ...typeAliases.values(),
    ...surfacePlan.operations.map((row) => row.semantic.ts.resourceClass),
    "RequestOptions", "ApiError", className, "T",
  ]);
  const reg = newTypeRegistry(paramUsed);
  // Rendered first so a component's nested shapes claim their names before any operation does.
  const schemaTypes = emitTsTypes(api, typeAliases, reg);
  const paramTypes = reg.types;
  const queryByOp = new Map<string, string>();
  const bodyByOp = new Map<string, string>();
  const opCacheKey = (resource: Resource, op: Operation) => `${resource.name}\0${op.method}\0${op.path}\0${op.id}`;
  const rememberType = (name: string, inline: string): string => {
    const ident = takeTypeName(reg, name);
    paramTypes.set(ident, inline);
    return ident;
  };
  // The surface namespace plus the method alias, because that pair is unique by construction
  // while the resource name is not. A stranger reading `client.transfers.create` reads the
  // same words back off `TransfersCreateBody`.
  const opRoot = (op: Operation, alias: string) => `${pascalTypeName(surfaceNs(op, "js", naming, gqlResourceOf(api, op)))}${pascalTypeName(alias)}`;
  const hoistFor = (op: Operation, alias: string, suffix: string): Hoist => ({ name: `${opRoot(op, alias)}${suffix}`, reg });
  const namedQuery = (resource: Resource, op: Operation, alias: string): string | undefined => {
    if (!op.queryParams.length) return undefined;
    const key = opCacheKey(resource, op);
    const hit = queryByOp.get(key);
    if (hit) return hit;
    const ident = rememberType(
      `${opRoot(op, alias)}Params`,
      tsQueryType(op.queryParams, sanitize, typeAliases, { name: opRoot(op, alias), reg }),
    );
    queryByOp.set(key, ident);
    return ident;
  };
  const namedBody = (resource: Resource, op: Operation, alias: string): string | undefined => {
    if (!op.body) return undefined;
    const input = op.bodyEncoding === "multipart"
      ? { binaryType: "UploadValue", schemas: api.schemas }
      : undefined;
    const rendered = tsType(op.body, typeAliases, false, hoistFor(op, alias, "Body"), input);
    if (!rendered.trim().startsWith("{")) return rendered;
    const key = opCacheKey(resource, op);
    const hit = bodyByOp.get(key);
    if (hit) return hit;
    const ident = rememberType(`${opRoot(op, alias)}Body`, rendered);
    bodyByOp.set(key, ident);
    return ident;
  };
  const namedResponse = (op: Operation, alias: string): string | undefined =>
    op.stream ? undefined : tsType(op.success, typeAliases, false, hoistFor(op, alias, "Response"));
  // ApiError.body is unknown because one class serves every operation. This is the name a
  // caller casts it to, and it is where the spec's error schemas finally land.
  const namedError = (op: Operation, alias: string): string | undefined => {
    const declared = Object.entries(op.errorBodies ?? {});
    if (!declared.length) return undefined;
    const root = `${opRoot(op, alias)}Error`;
    const rendered = declared.map(([code, schema]) => tsType(schema, typeAliases, false, { name: `${root}${statusSeg(code)}`, reg }));
    return rememberType(root, [...new Set(rendered)].join(" | "));
  };
  const namedFor = (resource: Resource, op: Operation, alias: string) => ({
    query: namedQuery(resource, op, alias),
    body: namedBody(resource, op, alias),
    response: namedResponse(op, alias),
    hoist: hoistFor(op, alias, ""),
  });
  const errorNames = new Map<string, string | undefined>();
  const errorTypeFor = (resource: Resource, op: Operation, alias: string): string | undefined => {
    const key = opCacheKey(resource, op);
    if (!errorNames.has(key)) errorNames.set(key, namedError(op, alias));
    return errorNames.get(key);
  };
  const coreName = takeTypeName(reg, `${className.replace(/Client$/, "") || className}Core`);
  const operationsName = takeTypeName(reg, `${className}Operations`);
  const helpersName = takeTypeName(reg, `${className}Helpers`);
  const memberAccess = (name: string): string => /^[A-Za-z_$][\w$]*$/.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`;
  const escapeRe = (raw: string): string => raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const defaultAuthJson = JSON.stringify(api.authRequirements ?? (Object.keys(compiledAuthSchemes).length ? [{ schemes: [{ name: Object.keys(compiledAuthSchemes).sort()[0]!, scopes: [] }] }] : []));
  const requestCall = (op: Operation, contract: ReturnType<typeof tsOpContract>, generic: string, owned: boolean): string => {
    // Each value fills one segment: the tag encodes it, so "x/../other" cannot leave the segment.
    const pathExpr = op.path.replace(/\{([^}]+)\}/g, (_, name: string) => `\${${contract.pathNameMap.get(name) ?? (sanitize ? jsIdent(name) : name)}}`);
    const wire = tsWireArgs(op);
    const auth = JSON.stringify(authRequirementsFor(op));
    const disc = op.graphql ? undefined : logicalErrorDiscriminator(op.success, api.schemas);
    const accept = op.stream ? (owned ? op.successMediaType ?? "text/event-stream" : "text/event-stream") : op.successMediaType;
    // Only what differs from the default is written, so a resource file reads as the request it sends.
    const fields = [
      `method: ${JSON.stringify(op.method.toUpperCase())}`,
      contract.pathNames.length ? `path: urlPath\`${pathExpr}\`` : `path: ${JSON.stringify(op.path)}`,
      ...(op.body ? ["body"] : []),
      ...(wire.query === "undefined" ? [] : [wire.query === "query" ? "query" : `query: ${wire.query}`]),
      ...(wire.headers === "undefined" ? [] : [wire.headers === "headers" ? "headers" : `headers: ${wire.headers}`]),
      ...(op.cookieParams.length ? ["cookies"] : []),
      ...(op.idempotent ? ["idempotent: true"] : []),
      ...(op.bodyEncoding === "form" || op.bodyEncoding === "multipart" ? [`bodyEncoding: ${JSON.stringify(op.bodyEncoding)}`] : []),
      ...(accept ? [`accept: ${JSON.stringify(accept)}`] : []),
      ...(disc && !owned ? [`logicalError: ${JSON.stringify(disc)}`] : []),
      ...(op.graphql ? [`graphql: { query: GRAPHQL_DOCUMENTS[${JSON.stringify(op.id)}], field: ${JSON.stringify(op.graphql.field)} }`] : []),
      // Written only when the operation departs from the API's default requirement.
      ...(auth === defaultAuthJson ? [] : [`auth: ${auth}`]),
      ...(owned ? ["raw: true"] : []),
      ...(!owned && tsResponseKind(op) === "json" && qualifiesForValidation(op) ? [`check: ${JSON.stringify(op.id)}`] : []),
      "opts",
    ];
    return `this._client.execute<${generic}>({ ${fields.join(", ")} })`;
  };
  /** The flat operation-id names the client keeps for the CLI, the MCP module and older callers. */
  const compat: Array<{ name: string; type: string; bind: string }> = [];
  /** Pagers and stream helpers under their flat names. On the client only, never under raw. */
  const helpers: Array<{ name: string; type: string; bind: string }> = [];
  const surfaceGroups = groupSurfaceEntries(api, "js", naming, resolved.conventionalOrder);
  const namespacePlans = surfacePlan.namespaces ?? [];
  const namespaceByResource = new Map(namespacePlans.map((row) => [row.ts.resource, row]));
  const childNamespaces = (ns: string): SurfaceNamespacePlan[] =>
    (namespaceByResource.get(jsIdent(ns))?.children ?? []).flatMap((child) => namespaceByResource.get(child) ?? []);
  // Namespaces that hold children and no operation of their own.
  const holderNamespaces = namespacePlans.filter((row) => !row.hasOperations);
  // A child namespace is its own resource module. The parent holds an instance over the
  // same core, set in the constructor: a prototype getter would run under bindMethods, and
  // a resource module that imported the client class would pull every resource into a bundle.
  const tsChildFields = (ns: string): string[] =>
    childNamespaces(ns).map((child) => `  /** \`${child.path.join(".")}\` operations. */\n  readonly ${tsProp(child.ts.accessor)}: ${child.ts.resourceClass};`);
  const tsChildInits = (ns: string): string =>
    childNamespaces(ns).map((child) => `this${memberAccess(child.ts.accessor)} = new ${child.ts.resourceClass}(client); `).join("");
  const resourceFiles = new Set<string>();
  const moduleFile = (nsId: string): string => {
    let file = nsId.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "resource";
    for (let n = 2; resourceFiles.has(file); n += 1) file = `${file.replace(/-\d+$/, "")}-${n}`;
    resourceFiles.add(file);
    return file;
  };
  const resourceModules: Array<{ ns: string; classId: string; file: string; source: string }> = surfaceGroups.map(([ns, rows]) => {
    const classId = planFor(rows[0]!.resource, rows[0]!.op).semantic.ts.resourceClass;
    const nsId = jsIdent(ns);
    const handle = `this.${nsId}`;
    const lists = rows.filter(({ op }) => isPageable(op, api.schemas));
    const single = lists.length === 1;
    const usedPagerNames = new Set<string>();
    const pagers = new Map<Operation, { primary: string; all: string; pages: string; args: string; names: string; item: string }>();
    // The page walker is a new member, so it may not take a name an operation already has.
    const memberNames = new Set(rows.map((row) => aliasName(aliasesMap, row.resource, row.op)));
    for (const list of lists) {
      const alias = aliasName(aliasesMap, list.resource, list.op);
      const queryType = namedQuery(list.resource, list.op, alias);
      const bodyType = namedBody(list.resource, list.op, alias);
      const inBody = list.op.pagination?.location === "body";
      const bodyObject = inBody ? asObject(list.op.body ?? { kind: "any" }, api.schemas) : undefined;
      const queryRequired = list.op.queryParams.some((param) => param.required);
      const optional = inBody ? (bodyObject?.required.length || queryRequired ? "" : "?") : (queryRequired ? "" : "?");
      const primary = uniqueIdent(nsPagerName("js", alias, single), usedPagerNames);
      const all = single ? PAGER_DEPRECATED.js : uniqueIdent(`${primary}All`, usedPagerNames);
      let pagesName = single ? "pages" : `${primary}Pages`;
      while (memberNames.has(pagesName) || usedPagerNames.has(pagesName)) pagesName = `${pagesName}_`;
      usedPagerNames.add(pagesName);
      pagers.set(list.op, {
        primary,
        all,
        pages: pagesName,
        args: inBody
          ? `body${optional}: ${bodyType ?? "Record<string, unknown>"}${queryType ? `, query${queryRequired ? "" : "?"}: ${queryType}` : ""}, opts?: RequestOptions`
          : queryType ? `query${optional}: ${queryType}, opts?: RequestOptions` : "opts?: RequestOptions",
        names: inBody ? `body${queryType ? ", query" : ""}, opts` : queryType ? "query, opts" : "opts",
        item: tsListItemType(list.op, api, typeAliases, hoistFor(list.op, alias, "Response")),
      });
    }
    const streams = rows.filter(({ op }) => op.stream);
    const members: string[] = [];
    for (const { resource, op } of rows) {
      const id = methodId(op, "js", sanitize, ids, resource.name);
      const alias = aliasName(aliasesMap, resource, op);
      const contract = tsOpContract(op, sanitize, typeAliases, namedFor(resource, op, alias));
      const kind = tsResponseKind(op);
      const pager = pagers.get(op);
      // A list call that takes headers or cookies cannot be replayed by the pager, which
      // carries query and body only, so it stays a plain promise.
      const iterable = pager !== undefined && contract.names.join(", ") === pager.names;
      const ret = iterable ? `PagePromise<${contract.ret}, ${pager.item}>` : `APIPromise<${contract.ret}>`;
      const call = requestCall(op, contract, kind === "sse" || kind === "binary" ? "Response" : contract.ret, kind === "binary");
      const expr = kind === "sse"
        ? `${call}.map(async (response) => {
      const events: ${contract.ret} = [];
      for await (const event of readSseStream(response, (id) => { this._client.lastEventId = id; })) events.push(event as ${tsSseItemType(op, typeAliases)});
      return events;
    })`
        : call;
      const body = iterable
        ? `    return pagedPromise(
      () => ${expr},
      () => this${memberAccess(pager.primary)}(${pager.names.replace(/\b(body|query)\b/g, "$1!")}),
      () => this${memberAccess(pager.pages)}(${pager.names.replace(/\b(body|query)\b/g, "$1!")}),
    );`
        : `    return ${expr};`;
      members.push(`${tsSurfaceDoc(resource, alias, op, "  ", resolved, lockDocsFor(op, lock, resolved), errorTypeFor(resource, op, alias), api.schemas)}  ${tsProp(alias)}(${contract.params}): ${ret} {
${body}
  }`);
      compat.push({ name: id, type: `${classId}[${JSON.stringify(alias)}]`, bind: `${handle}${memberAccess(alias)}.bind(${handle})` });
    }
    for (const list of lists) {
      const pager = pagers.get(list.op)!;
      const alias = aliasName(aliasesMap, list.resource, list.op);
      const rawPrimary = pagerMethodId(list.op, "js", sanitize, ids, list.resource.name, "primary");
      const rawAll = pagerMethodId(list.op, "js", sanitize, ids, list.resource.name, "deprecated");
      const listId = methodId(list.op, "js", sanitize, ids, list.resource.name);
      let text = tsListAll(list.op, api, sanitize, typeAliases, ids, list.resource.name, namedQuery(list.resource, list.op, alias), namedBody(list.resource, list.op, alias), resolved, lock, hoistFor(list.op, alias, "Response"))
        .replace(new RegExp(`\\b${escapeRe(rawAll)}\\(`, "g"), `${pager.all}(`)
        .replace(new RegExp(`\\b${escapeRe(rawPrimary)}\\(`, "g"), `${pager.primary}(`)
        .replace(new RegExp(`this\\.${escapeRe(listId)}\\(`, "g"), `this${memberAccess(alias)}(`)
        .replaceAll("this.options.", "this._client.options.")
        // The examples must name the namespace and the helper this class really carries.
        .replace(/client\.[A-Za-z_$][\w$]*\.paginate\(/g, `client.${nsId}${memberAccess(pager.primary)}(`)
        .replace(/client\.[A-Za-z_$][\w$]*\.listAll\(/g, `client.${nsId}${memberAccess(pager.all)}(`);
      // The collect-all helper is emitted last. A namespace with several lists exposes
      // only the iterators, as before, so the collector is cut rather than renamed.
      const collector = single ? -1 : text.lastIndexOf("  /**", text.indexOf(`  async ${pager.all}(`));
      if (collector >= 0) text = text.slice(0, collector);
      members.push(tsPagesWalker(text, pager.primary, pager.pages, tsContractReturn(list.op, typeAliases, namedResponse(list.op, alias)), pager.item).replace(/\s+$/, ""));
      helpers.push({ name: rawPrimary, type: `${classId}[${JSON.stringify(pager.primary)}]`, bind: `${handle}${memberAccess(pager.primary)}.bind(${handle})` });
      if (single) helpers.push({ name: rawAll, type: `${classId}[${JSON.stringify(pager.all)}]`, bind: `${handle}${memberAccess(pager.all)}.bind(${handle})` });
    }
    for (const streamRow of streams) {
      const op = streamRow.op;
      const alias = aliasName(aliasesMap, streamRow.resource, op);
      const contract = tsOpContract(op, sanitize, typeAliases, namedFor(streamRow.resource, op, alias));
      const streamName = streams.length === 1 ? "stream" : `${alias}Stream`;
      const iterateName = streams.length === 1 ? "iterate" : `${alias}Iterate`;
      const item = tsSseItemType(op, typeAliases);
      members.push(`  /** Open the event stream. The caller owns it: iterate it, then close() or break. */
  async ${tsProp(streamName)}(${contract.params}): Promise<SSEStream<${item}>> {
    const response = await ${requestCall(op, contract, "Response", true)};
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("text/event-stream")) {
      void response.body?.cancel().catch(() => {});
      throw new ResponseDecodeError(response.status, { error: "expected text/event-stream" }, Object.fromEntries(response.headers.entries()), requestIdFrom(response.headers));
    }
    return new SSEStream<${item}>(response, (id) => { this._client.lastEventId = id; }, opts?.signal, opts?.timeout ?? this._client.options.timeout ?? 80_000);
  }

  /** Iterate the events of one call. The stream closes when the loop ends or breaks. */
  async *${tsProp(iterateName)}(${contract.params}): AsyncIterable<${item}> {
    const stream = await this${memberAccess(streamName)}(${contract.names.join(", ")});
    try { yield* stream; } finally { await stream.close(); }
  }`);
      helpers.push({ name: streamManagerIds.get(op)!, type: `${classId}[${JSON.stringify(streamName)}]`, bind: `${handle}${memberAccess(streamName)}.bind(${handle})` });
      helpers.push({ name: streamIds.get(op)!, type: `${classId}[${JSON.stringify(iterateName)}]`, bind: `${handle}${memberAccess(iterateName)}.bind(${handle})` });
    }
    const childFields = tsChildFields(ns);
    return {
      ns: nsId,
      classId,
      file: moduleFile(nsId),
      source: `/** \`client.${nsId}\`: ${rows.length} operation${rows.length === 1 ? "" : "s"}. */
export class ${classId} {
  private readonly _client: ${coreName};
${childFields.length ? `${childFields.join("\n")}\n` : ""}  constructor(client: ${coreName}) { this._client = client; ${tsChildInits(ns)}bindMethods(this); }

${members.join("\n\n")}
}

`,
    };
  }).concat(holderNamespaces.map((holder) => ({
    ns: holder.ts.resource,
    classId: holder.ts.resourceClass,
    file: moduleFile(holder.ts.resource),
    // Holds child namespaces and no operation of its own, so it keeps no core either.
    source: `/** \`client.${holder.ts.resource}\`: groups ${childNamespaces(holder.ts.resource).map((child) => child.path.join(".")).join(", ")}. */
export class ${holder.ts.resourceClass} {
${tsChildFields(holder.ts.resource).join("\n")}
  constructor(client: ${coreName}) { ${tsChildInits(holder.ts.resource)}}
}

`,
  })));
  const resourceClassDefs = resourceModules.map((row) => `${TS_MODULE_MARK}resources/${row.file}.ts\n${row.source}`).join("");
  const validationTables = kitValidationTables(api);
  const validationHelper = validationTables ? tsValidationSource(validationTables) : "";
  const clientClassDef = `/** Every operation under its operation id. \`client.raw\` and the client itself both carry these. */
export interface ${operationsName} {
${compat.map((row) => `  ${tsProp(row.name)}: ${row.type};`).join("\n")}
}

${helpers.length ? `/** Pagers and stream helpers under their operation-id names. */
export interface ${helpersName} {
${helpers.map((row) => `  ${tsProp(row.name)}: ${row.type};`).join("\n")}
}

` : ""}export interface ${className} extends ${operationsName}${helpers.length ? `, ${helpersName}` : ""} {}

/** The ${api.name} client: one field per resource, over ${coreName}. */
export class ${className} extends ${coreName} {
${resourceModules.map((row) => `  readonly ${row.ns}: ${row.classId};`).join("\n")}
  /** Operations by their exact operation id, for wire-level integrations. */
  readonly raw: ${operationsName};
  constructor(options: ClientOptions = {}) {
    super(options);
${validationHelper ? "    this.responseValidator = validateOperationResponse;\n" : ""}${resourceModules.map((row) => `    this.${row.ns} = new ${row.classId}(this);`).join("\n")}
    this.raw = {
${compat.map((row) => `      ${tsProp(row.name)}: ${row.bind},`).join("\n")}
    };
    Object.assign(this, this.raw${helpers.length ? `, {
${helpers.map((row) => `      ${tsProp(row.name)}: ${row.bind},`).join("\n")}
    }` : ""});
  }
}
`;

  const sseHelper = stream
    ? `async function* readSseStream(response: Response, onId: (id: string) => void, onReader?: (reader: ReadableStreamDefaultReader<Uint8Array>) => void): AsyncGenerator<unknown> {
  const body = response.body;
  if (!body) return;
  const reader = body.getReader();
  onReader?.(reader);
  const decoder = new TextDecoder();
  let pending = "";
  let data: string[] = [];
  let eventId: string | undefined;
  const parse = (raw: string): unknown => {
    try { return JSON.parse(raw); } catch { return raw; }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (value) pending += decoder.decode(value, { stream: true });
      if (done) pending += decoder.decode();
      let cut = pending.indexOf("\\n");
      while (cut >= 0) {
        const line = pending.slice(0, cut).replace(/\\r$/, "");
        pending = pending.slice(cut + 1);
        if (line === "") {
          const raw = data.join("\\n");
          data = [];
          if (raw && raw !== "[DONE]") {
            // Committed at dispatch, as EventSource does, so a resume asks for what comes after.
            if (eventId !== undefined) onId(eventId);
            yield parse(raw);
          }
          eventId = undefined;
        } else if (line.startsWith("data:")) {
          data.push(line.slice(5).replace(/^ /, ""));
        } else if (line.startsWith("id:")) {
          eventId = line.slice(3).trim();
        }
        cut = pending.indexOf("\\n");
      }
      if (done) break;
    }
    const tail = data.join("\\n");
    if (tail && tail !== "[DONE]") {
      if (eventId !== undefined) onId(eventId);
      yield parse(tail);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export interface SSEStream<T = unknown> extends AsyncIterable<T> {}

/** A live SSE response owned by one call. Breaks and aborts close the body. */
export class SSEStream<T = unknown> {
  readonly response: Response;
  lastEventId?: string;
  private reader?: ReadableStreamDefaultReader<Uint8Array>;
  private readonly iterator: AsyncGenerator<unknown>;
  private readonly signal?: AbortSignal;
  private readonly timeout: number;
  private readonly onAbort: () => void;
  private closed = false;
  constructor(response: Response, onId: (id: string) => void, signal?: AbortSignal, timeout = 80_000) {
    this.response = response;
    this.signal = signal;
    this.timeout = timeout;
    this.iterator = readSseStream(response, (id) => { this.lastEventId = id; onId(id); }, (reader) => { this.reader = reader; });
    this.onAbort = () => {
      const cancelled = this.reader ? this.reader.cancel() : this.response.body?.cancel();
      if (cancelled) void cancelled.catch(() => {});
    };
    if (signal?.aborted) this.onAbort();
    else signal?.addEventListener("abort", this.onAbort, { once: true });
    // Defined here, and typed by the interface above, so the emitted declaration names the iterator once.
    Object.defineProperty(this, Symbol.asyncIterator, { value: () => this });
  }
  async next(): Promise<IteratorResult<T>> {
    if (this.signal?.aborted) throw new RequestAbortedError(this.signal.reason);
    if (this.closed) return { done: true, value: undefined as T };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onReadAbort: (() => void) | undefined;
    try {
      const timed = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => { reject(new TimeoutError(new Error("stream read timed out"))); }, this.timeout);
      });
      const aborted = new Promise<never>((_resolve, reject) => {
        onReadAbort = () => reject(new RequestAbortedError(this.signal?.reason));
        this.signal?.addEventListener("abort", onReadAbort, { once: true });
      });
      const result = await Promise.race([this.iterator.next(), timed, aborted]) as IteratorResult<T>;
      if (this.signal?.aborted) throw new RequestAbortedError(this.signal.reason);
      return result;
    } catch (cause) {
      await this.close();
      if (cause instanceof ApiError) throw cause;
      if (this.signal?.aborted) throw new RequestAbortedError(this.signal.reason ?? cause);
      if (cause instanceof SyntaxError) {
        throw new ResponseDecodeError(this.response.status, { error: "invalid SSE event data" }, Object.fromEntries(this.response.headers.entries()), requestIdFrom(this.response.headers), cause);
      }
      throw new ApiConnectionError(cause);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (onReadAbort) this.signal?.removeEventListener("abort", onReadAbort);
    }
  }
  async return(): Promise<IteratorResult<T>> {
    await this.close();
    return { done: true, value: undefined as T };
  }
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.signal?.removeEventListener("abort", this.onAbort);
    if (this.reader) await this.reader.cancel().catch(() => {});
    else await this.response.body?.cancel().catch(() => {});
    await this.iterator.return(undefined).catch(() => {});
  }
}

`
    : "";
  // Only parse JSON when the response says it is JSON. A text/plain or octet-stream 2xx
  // (GitHub /zen, /octocat, raw file bodies) must come back as text, not throw a SyntaxError.
  // A 200 whose declared envelope reports failure (Slack: { ok: false }) is thrown, not returned.
  // The body is read as text first. An empty 2xx body is no body: it resolves to
  // undefined, never to a decode error raised after the server has done the work.
  const logicalReturn = `        const okText = await response.text();
        if (!graphql && okText.trim() === "") return finish(undefined as T);
        const okData = JSON.parse(okText) as unknown;
        if (graphql) {
          const envelope = okData && typeof okData === "object" && !Array.isArray(okData)
            ? okData as { data?: Record<string, unknown> | null; errors?: unknown[] }
            : undefined;
          const errors = envelope?.errors;
          const data = envelope?.data;
          const value = data && typeof data === "object" && !Array.isArray(data)
            ? data[graphql.field]
            : undefined;
          if (Array.isArray(errors) && errors.length) {
            responseMetadata.graphqlErrors = redactBody(errors) as unknown[];
            throw new GraphqlError(response.status, errors, data, Object.fromEntries(response.headers.entries()), requestId);
          }
          if (value === undefined) {
            throw new GraphqlError(
              response.status,
              [{ message: \`GraphQL response carried neither data for "\${graphql.field}" nor an error\` }],
              data,
              Object.fromEntries(response.headers.entries()),
              requestId,
            );
          }
          return finish(value as T);
        }
        if (logicalError && okData !== null && typeof okData === "object" && (okData as Record<string, unknown>)[logicalError] === false) {
          throw new LogicalError(response.status, okData, Object.fromEntries(response.headers.entries()), requestId);
        }
        return finish(okData as T);`;
  const okBody = stream || operationsOf(api).some((op) => tsResponseKind(op) === "binary")
    ? `        const ctype = response.headers.get("content-type") ?? "";
        if (ownedStream) return finish(response as T);
        if ((response.status === 204 || response.status === 205) && graphql) {
          throw new GraphqlError(response.status, [{ message: "GraphQL response was empty" }], undefined, Object.fromEntries(response.headers.entries()), requestId);
        }
        if (response.status === 204 || response.status === 205) return finish(undefined as T);
        if (ctype.includes("text/event-stream")) return finish(response as T);
        if (!graphql && ctype && !/\\bjson\\b/i.test(ctype)) return finish(await response.text() as T);
${logicalReturn}`
    : `        if ((response.status === 204 || response.status === 205) && graphql) {
          throw new GraphqlError(response.status, [{ message: "GraphQL response was empty" }], undefined, Object.fromEntries(response.headers.entries()), requestId);
        }
        if (response.status === 204 || response.status === 205) return finish(undefined as T);
        const ctype = response.headers.get("content-type") ?? "";
        if (!graphql && ctype && !/\\bjson\\b/i.test(ctype)) return finish(await response.text() as T);
${logicalReturn}`;

  const cursorHelper = hasPaginatedOps(api)
    ? `function looseNext(page: unknown): string | number | undefined {
  if (!page || typeof page !== "object") return undefined;
  const rec = page as Record<string, unknown>;
  const obj = (value: unknown): Record<string, unknown> =>
    value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const read = (from: Record<string, unknown>, keys: readonly string[]): string | number | undefined => {
    for (const key of keys) {
      const value = from[key];
      if (typeof value === "string" && value) return value;
      if (typeof value === "number" && Number.isFinite(value)) return value;
    }
    return undefined;
  };
  const top = read(rec, ${JSON.stringify(CURSOR_KEYS)});
  if (top !== undefined) return top;
  // A nested next is a cursor. A top-level next is usually a link.
  for (const envelope of ${JSON.stringify(CURSOR_ENVELOPES)}) {
    const nested = read(obj(obj(envelope ? rec[envelope] : rec).pagination), ${JSON.stringify(NESTED_CURSOR_KEYS)});
    if (nested !== undefined) return nested;
  }
  return undefined;
}

function continuationQuery(
  next: unknown,
  baseUrl: string,
  path: string,
  currentQuery: Record<string, unknown>,
): Record<string, string | string[]> | undefined {
  if (typeof next !== "string" || !next) return undefined;
  const lower = next.toLowerCase();
  const isReference = lower.startsWith("http://") || lower.startsWith("https://") ||
    next.startsWith("/") || next.startsWith("?") || next.startsWith("./") || next.startsWith("../") ||
    next.includes("?") || next.includes("/");
  if (!isReference) return undefined;
  const root = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const expected = new URL(root + (path.startsWith("/") ? path : "/" + path));
  for (const [key, value] of Object.entries(currentQuery)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) for (const item of value) expected.searchParams.append(key, String(item));
    else expected.searchParams.set(key, String(value));
  }
  const linked = new URL(next, expected);
  if (linked.origin !== expected.origin || linked.pathname !== expected.pathname) return undefined;
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of linked.searchParams) {
    const prior = out[key];
    out[key] = prior === undefined ? value : Array.isArray(prior) ? [...prior, value] : [prior, value];
  }
  return out;
}

function paginationPageKey(value: unknown): string {
  if (value === undefined) return "undefined";
  if (Array.isArray(value)) return "[" + value.map(paginationPageKey).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => JSON.stringify(key) + ":" + paginationPageKey(item))
      .join(",") + "}";
  }
  return JSON.stringify(value) ?? "undefined";
}

/**
 * The continuation of a page that says \`has_more: true\` and carries no cursor field
 * (Resend, Stripe, OpenAI lists): the last row's id, or a \`last_id\` beside the rows.
 * Only an after-style parameter takes an id, which the generator decides. Ending the
 * walk here would drop every remaining row without a word, so this throws instead.
 */
function hasMoreNext(page: unknown, rows: readonly unknown[], byLastId: boolean): string | number | undefined {
  if (!page || typeof page !== "object" || Array.isArray(page)) return undefined;
  const rec = page as Record<string, unknown>;
  if (rec.has_more !== true && rec.hasMore !== true) return undefined;
  if (byLastId) {
    const last = rows[rows.length - 1];
    const id = last && typeof last === "object" && !Array.isArray(last) ? (last as Record<string, unknown>).id : undefined;
    if ((typeof id === "string" && id) || (typeof id === "number" && Number.isFinite(id))) return id;
    for (const key of ["last_id", "lastId"]) {
      const value = rec[key];
      if (typeof value === "string" && value) return value;
    }
  }
  throw new Error(byLastId
    ? "pagination: the page says has_more but carries no cursor and its last row has no id to continue after"
    : "pagination: the page says has_more but carries no cursor to continue with");
}

`
    : "";

  // The pager's rows read for an undeclared itemsPath. The keys are the harness
  // itemsFromPage fallback (LOOSE_ROW_KEYS), so both readers count one page the
  // same way. Emitted only when a pager actually reads "$".
  const rowsHelper = api.resources.some((resource) =>
    resource.operations.some((op) => isPageable(op, api.schemas) && (op.pagination?.itemsPath ?? "$") === "$"))
    ? `function looseRows(page: unknown, strict = false): unknown[] {
  if (Array.isArray(page)) return page;
  if (!page || typeof page !== "object") return [];
  const rec = page as Record<string, unknown>;
  for (const key of ${JSON.stringify(LOOSE_ROW_KEYS)}) {
    const rows = rec[key];
    if (Array.isArray(rows)) return rows;
  }
  // One array-valued field outside the error/meta envelope keys is unambiguously the rows.
  const skip = ${JSON.stringify([...ENVELOPE_SKIP])};
  const arrays = Object.entries(rec).filter(([key, value]) => !skip.includes(key) && Array.isArray(value));
  const only = arrays.length === 1 ? arrays[0] : undefined;
  if (only) return only[1] as unknown[];
  // A paginated page whose rows cannot be located must not read as an empty API.
  if (strict) throw new Error("cannot locate rows in page; keys were [" + Object.keys(rec).join(", ") + "]");
  return [];
}

`
    : "";

  // The request method always references formBodyPairs (the body-encoding switch),
  // so the helper is emitted unconditionally, not gated on a form op existing.
  const formHelper = `${FORM_MARSHAL_TS}\n\n`;

  const gqlOps = operationsOf(api).filter((op) => op.graphql);
  const gqlDocs = gqlOps.length
    ? `const GRAPHQL_DOCUMENTS: Record<string, string> = ${JSON.stringify(Object.fromEntries(gqlOps.map((op) => [op.id, op.graphql?.document ?? ""])), null, 2)};\n\n`
    : "";

  const mark = (module: string, source: string): string => source ? `${TS_MODULE_MARK}${module}\n${source}` : "";
  return `${mark("types.ts", `${schemaTypes}${emitParamTypes(paramTypes)}`)}${mark("core/sse.ts", sseHelper)}${mark("core/form.ts", formHelper)}${mark("core/graphql.ts", gqlDocs)}${mark("core/pagination.ts", `${cursorHelper}${rowsHelper}`)}${mark("core/validation.ts", validationHelper ? `${validationHelper}/** Check one operation's decoded response against its schema. The full client installs this. */
function validateOperationResponse(operationId: string, value: unknown): void {
  validateResponse(RESPONSE_SCHEMAS[operationId] ?? { kind: "any" }, value);
}

` : "")}${TS_MODULE_MARK}core/options.ts
export type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface TransportContext {
  /** Zero-based attempt number. A transport may use this for tracing, never for replay policy. */
  attempt: number;
}

export interface Transport {
  send(request: Request, context: TransportContext): Promise<Response>;
}

export type BearerAuth = { kind: "bearer"; token: string };
export type ApiKeyAuth = { kind: "apiKey"; value: string };
export type BasicAuth = { kind: "basic"; username: string; password?: string };
export type AuthCredential = BearerAuth | ApiKeyAuth | BasicAuth;
export interface AuthContext { readonly attempt: number; readonly signal: AbortSignal }
export type AuthProvider = AuthCredential | ((context: AuthContext) => AuthCredential | Promise<AuthCredential>);
export type AuthSchemeSpec = { kind: "none" | "bearer" | "basic" | "apiKey"; in?: "header" | "query" | "cookie"; name?: string; scheme?: string };
export type AuthRequirementSpec = { schemes: Array<{ name: string; scopes: string[] }> };

const AUTH_SCHEMES: Record<string, AuthSchemeSpec> = ${JSON.stringify(compiledAuthSchemes)};
const LEGACY_AUTH_SCHEME = ${JSON.stringify(api.authRequirements?.[0]?.schemes[0]?.name ?? Object.keys(compiledAuthSchemes).sort()[0] ?? "")};
const AUTH_QUERY_NAMES: Set<string> = new Set<string>(${JSON.stringify(Object.values(compiledAuthSchemes)
    .filter((scheme) => scheme.kind === "apiKey" && scheme.in === "query" && scheme.name)
    .map((scheme) => scheme.name as string))});
const DEFAULT_BASE_URL = ${JSON.stringify(api.baseUrl)};
const DEFAULT_AUTH_REQUIREMENTS: AuthRequirementSpec[] = ${JSON.stringify(api.authRequirements ?? (Object.keys(compiledAuthSchemes).length ? [{ schemes: [{ name: Object.keys(compiledAuthSchemes).sort()[0]!, scopes: [] }] }] : []))};

/** The version of this package. */
export const VERSION = ${JSON.stringify(brand.version)};
const USER_AGENT = ${JSON.stringify(`${brand.packageName}/${brand.version}`)};
const API_KEY_ENV = ${JSON.stringify(`${brand.envPrefix}_API_KEY`)};
const BASE_URL_ENV = ${JSON.stringify(`${brand.envPrefix}_BASE_URL`)};

function envValue(name: string): string | undefined {
  const runtime = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return runtime?.env?.[name] || undefined;
}

function defaultBaseUrl(): string {
  return envValue(BASE_URL_ENV) ?? DEFAULT_BASE_URL;
}

export interface RetryContext {
  attempt: number;
  response?: Response;
  error?: unknown;
  retryAfter?: number;
}

export interface RetryPolicy {
  /** Delay before the next attempt. Return a non-negative number of milliseconds. */
  backoff?(context: RetryContext): number;
  /** Injectable clock boundary for deterministic tests. */
  sleep?(milliseconds: number, signal?: AbortSignal): Promise<void>;
  /** Optional wall-clock retry budget, including Retry-After sleeps. */
  maxElapsedTime?: number;
}

export interface ClientOptions {
  /** Explicit override. Defaults to ${brand.envPrefix}_BASE_URL, then the first server URL the API declares. */
  baseUrl?: string;
  /** The API credential. Defaults to ${brand.envPrefix}_API_KEY. Sent the way the API's default auth scheme asks. */
  apiKey?: string;
  /** Same credential as apiKey, kept for callers that already pass token. */
  token?: string;
  /** One provider for a single-scheme API, or providers keyed by OpenAPI security scheme name. */
  auth?: AuthProvider | Record<string, AuthProvider>;
  maxRetries?: number;
  timeout?: number;
  validate?: boolean;
  /** Headers sent on every request. A per-request header of the same name wins. */
  headers?: Record<string, string>;
  /** Query parameters sent on every request. A per-request value of the same name wins. */
  defaultQuery?: Record<string, string | number | boolean | undefined>;
  fetch?: Fetch;
  transport?: Transport;
  retryPolicy?: RetryPolicy;
}

${TS_MODULE_MARK}core/api-promise.ts
export interface APIResponse<T> {
  readonly data: T;
  /** Untouched clone of the final response. */
  readonly response: Response;
  readonly requestId?: string;
}

interface APIResponseHandle<T> {
  readonly response: Response;
  readonly requestId?: string;
  readonly ownedStream: boolean;
  readonly prepareRaw: () => Promise<void>;
  readonly data: () => Promise<T>;
}

export class APIPromise<T> extends Promise<T> {
  private readonly handlePromise: Promise<APIResponseHandle<T>>;
  private readonly resultPromise: Promise<APIResponse<T>>;
  private readonly startResult: () => void;
  constructor(handlePromise: Promise<APIResponseHandle<T>>) {
    let startResult = () => {};
    const gate = new Promise<void>((resolve) => { startResult = resolve; });
    const resultPromise = gate.then(() => handlePromise.then(async (handle) => Object.freeze({
      data: await handle.data(),
      response: handle.ownedStream ? handle.response : handle.response.clone(),
      requestId: handle.requestId,
    })));
    super((resolve, reject) => { void resultPromise.then((result) => resolve(result.data), reject); });
    this.handlePromise = handlePromise;
    this.resultPromise = resultPromise;
    this.startResult = startResult;
  }
  private result(): Promise<APIResponse<T>> {
    this.startResult();
    return this.resultPromise;
  }
  then<TResult1 = T, TResult2 = never>(
    onfulfilled?: ((value: T) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    this.startResult();
    return super.then(onfulfilled, onrejected);
  }
  catch<TResult = never>(onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null): Promise<T | TResult> {
    return this.then(undefined, onrejected);
  }
  finally(onfinally?: (() => void) | null): Promise<T> {
    return this.then((value) => value).finally(onfinally ?? undefined);
  }
  /** The pending transport result. Used by list calls to defer the first request. */
  _handle(): Promise<APIResponseHandle<T>> {
    return this.handlePromise;
  }
  withResponse(): Promise<APIResponse<T>> {
    const result = this.result().then((value) => Object.freeze({ ...value, response: value.response.clone() }));
    // withResponse() is the observed branch. Mark the Promise subclass branch as
    // handled too so one shared rejection does not surface as an unhandled twin.
    void this.catch(() => undefined);
    return result;
  }
  asResponse(): Promise<Response> {
    return this.handlePromise.then(async (handle) => {
      // REST raw access transfers body ownership at headers and deliberately skips
      // parsing. GraphQL must parse first because a non-empty errors array fails on
      // every surface, including asResponse(). Neither path issues another request.
      await handle.prepareRaw();
      return handle.ownedStream ? handle.response : handle.response.clone();
    });
  }
  map<U>(transform: (value: T) => U | Promise<U>): APIPromise<U> {
    return new APIPromise(this.handlePromise.then((handle) => Object.freeze({
      ...handle,
      data: async () => transform(await handle.data()),
    })));
  }
}

Object.defineProperty(APIPromise, Symbol.species, { configurable: true, value: Promise });

/** One page of a list call: the response body as the API sent it, and the rows read from it. */
export interface ListPage<T, Item> {
  /** The whole response body, so a cursor or a total the API sends is still in reach. */
  readonly data: T;
  /** The rows of this page. */
  readonly items: Item[];
}

/**
 * A list call. Await it for the first page, iterate it with for await for every row
 * across pages, or walk it one page at a time with pages(). Nothing is sent until one of
 * those happens, and iterating never fetches a page twice.
 */
export class PagePromise<T, Item> extends APIPromise<T> {
  private readonly iteratePages: () => AsyncIterable<ListPage<T, Item>>;
  constructor(handlePromise: Promise<APIResponseHandle<T>>, iterate: () => AsyncIterable<Item>, pages: () => AsyncIterable<ListPage<T, Item>>) {
    super(handlePromise);
    this.iteratePages = pages;
    // Defined here, and typed by the interface below, so the emitted declaration names the iterator once.
    Object.defineProperty(this, Symbol.asyncIterator, { value: () => iterate()[Symbol.asyncIterator]() });
  }

  /** Every page, one request each, fetched as the loop asks for it. Break to stop paying for pages. */
  pages(): AsyncIterable<ListPage<T, Item>> {
    return this.iteratePages();
  }
}

export interface PagePromise<T, Item> extends AsyncIterable<Item> {}

function pagedPromise<T, Item>(start: () => APIPromise<T>, iterate: () => AsyncIterable<Item>, pages: () => AsyncIterable<ListPage<T, Item>>): PagePromise<T, Item> {
  let started: Promise<APIResponseHandle<T>> | undefined;
  const run = (): Promise<APIResponseHandle<T>> => (started ??= start()._handle());
  const lazy = {
    then: (ok?: ((value: APIResponseHandle<T>) => unknown) | null, fail?: ((reason: unknown) => unknown) | null) => run().then(ok, fail),
    catch: (fail?: ((reason: unknown) => unknown) | null) => run().catch(fail),
    finally: (done?: (() => void) | null) => run().finally(done),
    [Symbol.toStringTag]: "Promise",
  };
  return new PagePromise<T, Item>(lazy as unknown as Promise<APIResponseHandle<T>>, iterate, pages);
}

${TS_MODULE_MARK}core/options.ts
export interface RequestOptions {
  maxRetries?: number;
  /** Milliseconds for one attempt, body read included. */
  timeout?: number;
  signal?: AbortSignal;
  /** Sent as the idempotency key on an unsafe call, and reused on every retry of it. */
  idempotencyKey?: string;
  lastEventId?: string;
  maxElapsedTime?: number;
  /** Extra headers for this request. undefined removes a default header. */
  headers?: Record<string, string | undefined>;
  /** Extra query parameters for this request. */
  query?: Record<string, string | number | boolean | undefined>;
}

/** One request, as a generated resource method describes it. */
export interface RequestSpec {
  method: string;
  path: string;
  body?: unknown;
  query?: object;
  headers?: Record<string, string | number | boolean | undefined>;
  cookies?: Record<string, string | number | boolean | undefined>;
  /** The API says a repeat is safe, so a failure may be retried without an idempotency key. */
  idempotent?: boolean;
  bodyEncoding?: "form" | "multipart";
  accept?: string;
  /** Field of a 200 envelope that reports failure when false. */
  logicalError?: string;
  graphql?: { query: string; field: string };
  /** Security alternatives the operation accepts. Absent means the API's default; empty means no credential is needed. */
  auth?: AuthRequirementSpec[];
  /** Operation id whose response schema the decoded value is checked against when validate is on. */
  check?: string;
  /** Hand the Response to the caller untouched: binary bodies and event streams. */
  raw?: boolean;
  opts?: RequestOptions;
}

/** Build a request path. Each value fills exactly one segment: its slashes are encoded, so it cannot address another endpoint. */
function urlPath(parts: TemplateStringsArray, ...values: Array<string | number | boolean>): string {
  // An empty segment changes the route: get("") would read the collection, delete_("")
  // would delete it. Refused before anything is sent, like a dot segment.
  for (const value of values as unknown[]) {
    if (value === undefined || value === null || value === "") throw new TypeError("path parameter cannot be empty, null or undefined");
  }
  return parts.reduce((out, part, index) => out + part + (index < values.length ? encodeURIComponent(String(values[index])) : ""), "");
}

/** Methods keep working when pulled off the resource, as in const { list } = client.items. */
function bindMethods(target: object): void {
  const proto = Object.getPrototypeOf(target) as Record<string, unknown>;
  for (const name of Object.getOwnPropertyNames(proto)) {
    const member = proto[name];
    if (name !== "constructor" && typeof member === "function") {
      Object.defineProperty(target, name, { value: (member as (...args: unknown[]) => unknown).bind(target), writable: true, configurable: true });
    }
  }
}

${TS_MODULE_MARK}core/errors.ts
/** Response headers that carry a request id, in the order they are tried. */
const REQUEST_ID_HEADERS = ["x-request-id", "request-id", "x-amzn-requestid", "x-amz-request-id", "x-correlation-id", "cf-ray"];

function requestIdFrom(headers: Headers): string | undefined {
  for (const name of REQUEST_ID_HEADERS) {
    const value = headers.get(name);
    if (value) return value;
  }
  return undefined;
}

/** Shared by every copy of this package, so an error from the CJS build is still recognised by the ESM one. */
const ERROR_BRAND = Symbol.for(${JSON.stringify(`${brand.packageName}.error`)});

function errorCode(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const rec = body as Record<string, unknown>;
  const nested = rec.error && typeof rec.error === "object" ? rec.error as Record<string, unknown> : rec;
  const value = nested.code ?? rec.code;
  return typeof value === "string" ? value : undefined;
}

function errorParam(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const rec = body as Record<string, unknown>;
  const nested = rec.error && typeof rec.error === "object" ? rec.error as Record<string, unknown> : rec;
  const value = nested.param ?? rec.param;
  return typeof value === "string" ? value : undefined;
}

const SENSITIVE_HEADER_NAMES: Set<string> = new Set<string>(${JSON.stringify(credentialNames(api).headers)});
const SENSITIVE_QUERY_NAMES: Set<string> = new Set<string>(${JSON.stringify(credentialNames(api).query)});
const ALWAYS_SENSITIVE_HEADER_NAMES: Set<string> = new Set(["authorization", "proxy-authorization", "cookie", "set-cookie"]);

function credentialLike(name: string): boolean {
  const compact = name.toLowerCase().replace(/[-_]/g, "");
  return compact === "password" || compact === "privatekey" || compact.endsWith("secret") || compact.endsWith("key") || compact.includes("token") || compact.includes("credential") || compact.endsWith("signature");
}

function bodyCredentialLike(name: string): boolean {
  const compact = name.toLowerCase().replace(/[-_]/g, "");
  return credentialLike(name) || compact === "password" || compact.endsWith("secret") || compact === "privatekey";
}

function redactHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([key, value]) => [
    key,
    ALWAYS_SENSITIVE_HEADER_NAMES.has(key.toLowerCase()) || SENSITIVE_HEADER_NAMES.has(key.toLowerCase()) || credentialLike(key) ? "[REDACTED]" : value,
  ]));
}

function redactUrl(url: URL, pathTemplate?: string): string {
  const copy = new URL(url.toString());
  if (pathTemplate) {
    const actual = copy.pathname.split("/");
    const template = pathTemplate.split("/");
    const start = actual.length - template.length;
    for (let index = 0; index < template.length; index += 1) {
      const match = /^\\{([^}]+)\\}$/.exec(template[index] ?? "");
      const actualIndex = start + index;
      if (!match || actualIndex < 0 || !credentialLike(match[1]!)) continue;
      actual[actualIndex] = "[REDACTED]";
    }
    copy.pathname = actual.join("/");
  }
  for (const key of [...copy.searchParams.keys()]) {
    if (SENSITIVE_QUERY_NAMES.has(key.toLowerCase()) || credentialLike(key)) copy.searchParams.set(key, "[REDACTED]");
  }
  return copy.toString();
}

function redactBody(value: unknown, seen: WeakSet<object> = new WeakSet<object>()): unknown {
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Blob || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return "[BINARY]";
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => redactBody(item, seen));
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [
    key,
    bodyCredentialLike(key) ? "[REDACTED]" : key === "data" && isUploadValue(value) ? "[BINARY]" : redactBody(item, seen),
  ]));
}

function parseRetryAfter(headers: Record<string, string>): number | undefined {
  const rawMs = headers["retry-after-ms"] ?? headers["Retry-After-Ms"];
  if (rawMs !== undefined && rawMs.trim() !== "") {
    const ms = Number(rawMs);
    if (Number.isFinite(ms) && ms >= 0) return ms;
  }
  const raw = headers["retry-after"] ?? headers["Retry-After"];
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  if (/^[+-]?(?:\\d+\\.?\\d*|\\.\\d+)$/.test(raw.trim())) return undefined;
  const when = Date.parse(raw);
  return Number.isFinite(when) ? Math.max(0, when - Date.now()) : undefined;
}

function apiErrorMessage(status: number, body: unknown, requestId?: string): string {
  const record = body && typeof body === "object" ? body as Record<string, unknown> : undefined;
  const nested = record?.error && typeof record.error === "object" ? record.error as Record<string, unknown> : undefined;
  const candidate = nested?.message ?? record?.message ?? (typeof record?.error === "string" ? record.error : undefined);
  const detail = typeof candidate === "string" ? candidate.replace(/\\s+/g, " ").trim().slice(0, 512) : undefined;
  return [String(status), requestId, detail].filter(Boolean).join(" ");
}

export class ApiError extends Error {
  readonly status!: number;
  readonly body: unknown;
  readonly headers!: Record<string, string>;
  readonly code?: string;
  readonly type?: string;
  readonly requestId?: string;
  constructor(status: number, body: unknown, headers: Record<string, string> = {}, requestId?: string, code?: string, type?: string, cause?: unknown) {
    super(apiErrorMessage(status, redactBody(body), requestId));
    Object.assign(this, { name: "ApiError", status, body: redactBody(body), headers: redactHeaders(headers), requestId, code: code ?? errorCode(body), type });
    if (cause !== undefined) (this as Error & { cause?: unknown }).cause = cause;
    const lineage: string[] = [];
    for (let proto = Object.getPrototypeOf(this) as { constructor: { name: string } } | null; proto && proto !== Error.prototype; proto = Object.getPrototypeOf(proto) as typeof proto) lineage.push(proto.constructor.name);
    Object.defineProperty(this, ERROR_BRAND, { value: lineage });
  }
  /**
   * True when sending the same call again could succeed: connection failure, timeout, 408,
   * 409, 429 or 5xx. A server that answered \`x-should-retry\` decides, as it did for the retry.
   */
  get retryable(): boolean {
    const advice = this.headers?.["x-should-retry"];
    if (advice === "true") return true;
    if (advice === "false") return false;
    if (this.status === 0) return this.type === "timeout" || this.type === "connection_error";
    return this.status === 408 || this.status === 409 || this.status === 429 || this.status >= 500;
  }
  /**
   * Like instanceof, but also true for an error thrown by another copy of this package
   * (the CJS build next to the ESM one, or two installed versions).
   */
  static isInstance<T>(this: { readonly prototype: T; readonly name: string }, value: unknown): value is T {
    if (value instanceof (this as unknown as abstract new () => object)) return true;
    const lineage = value && typeof value === "object" ? (value as Record<symbol, unknown>)[ERROR_BRAND] : undefined;
    return Array.isArray(lineage) && lineage.includes(this.name);
  }
  toJSON(): { name: string; message: string; status: number; code?: string; type?: string; requestId?: string; retryable: boolean; body: unknown } {
    return { name: this.name, message: this.message, status: this.status, code: this.code, type: this.type, requestId: this.requestId, retryable: this.retryable, body: this.body };
  }
}

export class AuthenticationError extends ApiError {
  readonly type = "authentication_error";
}

export class AuthProviderError extends ApiError {
  readonly type = "auth_provider_error";
  constructor(message: string, cause?: unknown) {
    super(0, { error: message }, {}, undefined, undefined, "auth_provider_error", cause);
    this.name = "AuthProviderError";
    this.message = message;
  }
}

export class ForbiddenError extends ApiError {
  readonly type = "permission_error";
}

export class RateLimitError extends ApiError {
  readonly type = "rate_limit_error";
  retryAfter?: number;
}

export class BadRequestError extends ApiError {
  readonly type: string = "invalid_request";
  param?: string;
}

export class UnprocessableEntityError extends BadRequestError {
  readonly type = "unprocessable_entity";
}

export class TimeoutError extends ApiError {
  readonly type = "timeout";
  readonly aborted = false;
  constructor(cause?: unknown) {
    super(0, { error: "timeout" }, {}, undefined, undefined, "timeout", cause);
    this.name = "TimeoutError";
  }
}

export class RequestAbortedError extends ApiError {
  readonly type = "request_aborted";
  readonly aborted = true;
  constructor(cause?: unknown) {
    super(0, { error: "request aborted" }, {}, undefined, undefined, "request_aborted", cause);
    this.name = "RequestAbortedError";
  }
}

export class ApiConnectionError extends ApiError {
  readonly type = "connection_error";
  constructor(cause?: unknown) {
    super(0, { error: "connection failed" }, {}, undefined, undefined, "connection_error", cause);
    this.name = "ApiConnectionError";
  }
}

export class InternalServerError extends ApiError {
  readonly type = "server_error";
}

export class ResponseDecodeError extends ApiError {
  readonly type = "response_decode_error";
  constructor(status: number, body: unknown, headers: Record<string, string>, requestId?: string, cause?: unknown) {
    super(status, body, headers, requestId, undefined, "response_decode_error", cause);
    this.name = "ResponseDecodeError";
  }
}

export class NotFoundError extends ApiError {
  readonly type = "not_found";
}

export class ConflictError extends ApiError {
  readonly type = "conflict";
}

/** HTTP was 200 but the declared response envelope reported failure (e.g. { ok: false }). */
export class LogicalError extends ApiError {
  readonly type = "logical_error";
  constructor(status: number, body: unknown, headers: Record<string, string> = {}, requestId?: string) {
    super(status, body, headers, requestId, errorCode(body), "logical_error");
    this.name = "LogicalError";
  }
}

export class GraphqlError extends ApiError {
  readonly type = "graphql_error";
  readonly errors: unknown[];
  readonly partialData: unknown;
  constructor(status: number, errors: unknown[], partialData: unknown, headers: Record<string, string> = {}, requestId?: string) {
    super(status, { errors }, headers, requestId, undefined, "graphql_error");
    this.name = "GraphqlError";
    this.errors = redactBody(errors) as unknown[];
    this.partialData = redactBody(partialData);
  }
}

function errorFromStatus(status: number, body: unknown, requestId?: string, headers: Record<string, string> = {}): ApiError {
  if (status === 401) {
    const err = new AuthenticationError(status, body, headers, requestId, errorCode(body), "authentication_error");
    err.name = "AuthenticationError";
    return err;
  }
  // 403 is authenticated-but-forbidden. Kept distinct so a retry policy that refreshes the
  // token on 401 does not loop forever on a permission error re-auth cannot fix.
  if (status === 403) {
    const err = new ForbiddenError(status, body, headers, requestId, errorCode(body), "permission_error");
    err.name = "ForbiddenError";
    return err;
  }
  if (status === 429) {
    const err = new RateLimitError(status, body, headers, requestId, errorCode(body), "rate_limit_error");
    err.name = "RateLimitError";
    err.retryAfter = parseRetryAfter(headers);
    return err;
  }
  if (status === 400) {
    const err = new BadRequestError(status, body, headers, requestId, errorCode(body), "invalid_request");
    err.name = "BadRequestError";
    err.param = errorParam(body);
    return err;
  }
  if (status === 422) {
    const err = new UnprocessableEntityError(status, body, headers, requestId, errorCode(body), "unprocessable_entity");
    err.name = "UnprocessableEntityError";
    err.param = errorParam(body);
    return err;
  }
  if (status === 404) {
    const err = new NotFoundError(status, body, headers, requestId, errorCode(body), "not_found");
    err.name = "NotFoundError";
    return err;
  }
  if (status === 409) {
    const err = new ConflictError(status, body, headers, requestId, errorCode(body), "conflict");
    err.name = "ConflictError";
    return err;
  }
  if (status >= 500) {
    const err = new InternalServerError(status, body, headers, requestId, errorCode(body), "server_error");
    err.name = "InternalServerError";
    return err;
  }
  return new ApiError(status, body, headers, requestId);
}

${TS_MODULE_MARK}core/client.ts
/**
 * The transport every resource sends through: auth, retries, timeouts and errors.
 * It knows no operation, so a bundle that imports one resource carries only this and that resource.
 */
export class ${coreName} {
  lastRequest?: { method: string; url: string; headers: Record<string, string>; body?: unknown };
  lastResponse?: { status: number; headers: Record<string, string>; requestId?: string; graphqlErrors?: unknown[] };
  /** Id of the last SSE event yielded. Pass it back as Last-Event-ID to resume. */
  lastEventId?: string;
  readonly options: ClientOptions & { baseUrl: string };
  /**
   * Checks a decoded response against the API's schemas. The full client sets it. A core
   * used on its own leaves it unset, so a bundle of one resource does not carry every schema.
   */
  responseValidator?: (operationId: string, value: unknown) => void;
  constructor(options: ClientOptions = {}) {
    if (options.maxRetries !== undefined && (!Number.isInteger(options.maxRetries) || options.maxRetries < 0)) throw new TypeError("maxRetries must be a non-negative integer");
    if (options.timeout !== undefined && (!Number.isFinite(options.timeout) || options.timeout <= 0)) throw new TypeError("timeout must be a positive number");
    if (options.fetch && options.transport) throw new TypeError("provide fetch or transport, not both");
    // An explicit credential always wins. The environment is read only when the caller passed none.
    const token = options.token ?? options.apiKey ?? (options.auth === undefined ? envValue(API_KEY_ENV) : undefined);
    this.options = { ...options, ...(token === undefined ? {} : { token }), baseUrl: options.baseUrl ?? defaultBaseUrl() };
  }

  /** Release client-owned resources. The fetch transport owns no persistent handle. */
  close(): void {}

  /** Run response validation for one operation when the validate option is on. */
  checkResponse(operationId: string, value: unknown): void {
    if (!this.options.validate) return;
    if (!this.responseValidator) throw new TypeError("validate is on but no response schemas are loaded: use the full client, or set responseValidator");
    this.responseValidator(operationId, value);
  }

  /**
   * A copy of this client with some options replaced. The original is not changed.
   *
   * @example
   * const result = await client.withOptions({ timeout: 10_000 }).call("GET", "/");
   */
  withOptions(options: ClientOptions): this {
    const Self = this.constructor as new (options: ClientOptions) => this;
    const merged: ClientOptions = { ...this.options, ...options };
    // The stored token is the resolved credential, so a new apiKey must replace it.
    if (options.apiKey !== undefined && options.token === undefined) merged.token = options.apiKey;
    // Headers add to the client's own; a header set to undefined is dropped.
    if (options.headers) merged.headers = { ...this.options.headers, ...options.headers };
    // fetch and transport are one choice: setting one replaces the other.
    if (options.transport) delete merged.fetch;
    if (options.fetch) delete merged.transport;
    const next = new Self(merged);
    next.responseValidator ??= this.responseValidator;
    return next;
  }

  /**
   * Call a path the SDK has no method for yet. Auth, retries, timeouts and typed errors all apply.
   *
   * @example
   * const result = await client.call<{ id: string }>("POST", "/v1/new-thing", { body: { name: "a" } });
   */
  call<T = unknown>(method: string, path: string, params: RequestOptions & { body?: unknown } = {}): APIPromise<T> {
    const { body, ...opts } = params;
    const verb = method.toUpperCase();
    return this.request<T>(verb, path, body, undefined, verb === "GET" || verb === "HEAD", undefined, undefined, opts, "", undefined, undefined, undefined, DEFAULT_AUTH_REQUIREMENTS);
  }

  /** Send one request described by name. The generated resources call this. */
  execute<T>(spec: RequestSpec): APIPromise<T> {
    const sent = this.request<T>(spec.method, spec.path, spec.body, spec.query, spec.idempotent ?? false, spec.headers, spec.cookies, spec.opts, spec.bodyEncoding ?? "", spec.accept, spec.logicalError, spec.graphql, spec.auth ?? DEFAULT_AUTH_REQUIREMENTS, spec.raw ?? false);
    const operationId = spec.check;
    if (operationId === undefined) return sent;
    return sent.map((value) => {
      this.checkResponse(operationId, value);
      return value;
    });
  }

  /** The positional request primitive under execute(). Prefer a resource method, or call() for an undeclared path. */
  request<T>(method: string, path: string, body?: unknown, query?: object, retry = false, extraHeaders?: Record<string, string | number | boolean | undefined>, extraCookies?: Record<string, string | number | boolean | undefined>, opts?: RequestOptions, bodyEncoding: "" | "form" | "multipart" = "", accept?: string, logicalError?: string, graphql?: { query: string; field: string }, authRequirements: AuthRequirementSpec[] = [], ownedStream = false): APIPromise<T> {
    return new APIPromise(this.requestResult<T>(method, path, body, query, retry, extraHeaders, extraCookies, opts, bodyEncoding, accept, logicalError, graphql, authRequirements, ownedStream));
  }

  private async resolveCredential(provider: AuthProvider, context: AuthContext, timedOut: () => boolean): Promise<AuthCredential> {
    try {
      if (typeof provider !== "function") return provider;
      const pending = Promise.resolve(provider(context));
      return await new Promise<AuthCredential>((resolve, reject) => {
        const abort = () => reject(timedOut() ? new TimeoutError(context.signal.reason) : new RequestAbortedError(context.signal.reason));
        if (context.signal.aborted) return abort();
        context.signal.addEventListener("abort", abort, { once: true });
        pending.then(
          (credential) => { context.signal.removeEventListener("abort", abort); resolve(credential); },
          (cause) => { context.signal.removeEventListener("abort", abort); reject(cause); },
        );
      });
    } catch (cause) {
      if (cause instanceof TimeoutError || cause instanceof RequestAbortedError) throw cause;
      throw new AuthProviderError("authentication provider failed", cause);
    }
  }

  private legacyCredential(scheme: AuthSchemeSpec): AuthCredential | undefined {
    const token = this.options.token;
    if (!token) return undefined;
    if (scheme.kind === "basic") {
      const cut = token.indexOf(":");
      return cut < 0
        ? { kind: "basic", username: token, password: "" }
        : { kind: "basic", username: token.slice(0, cut), password: token.slice(cut + 1) };
    }
    if (scheme.kind === "apiKey") return { kind: "apiKey", value: token };
    return { kind: "bearer", token };
  }

  private async applyAuth(url: URL, headers: Record<string, string>, requirements: AuthRequirementSpec[], context: AuthContext, timedOut: () => boolean): Promise<void> {
    if (!requirements.length) return;
    const configured = this.options.auth;
    const isCredential = (value: unknown): value is AuthCredential =>
      Boolean(value && typeof value === "object" && ["bearer", "basic", "apiKey"].includes((value as { kind?: unknown }).kind as string));
    const providerMap = configured && typeof configured === "object" && !isCredential(configured)
      ? configured as Record<string, AuthProvider>
      : undefined;
    // An anonymous alternative permits the call without credentials, but must not
    // discard auth the caller explicitly configured: authenticated alternatives run first.
    let anonymousAllowed = false;
    for (const alternative of requirements) {
      if (!alternative.schemes.length) { anonymousAllowed = true; continue; }
      const resolved: Array<{ scheme: AuthSchemeSpec; credential: AuthCredential }> = [];
      let complete = true;
      for (const required of alternative.schemes) {
        const scheme = AUTH_SCHEMES[required.name];
        if (!scheme || scheme.kind === "none") { complete = false; break; }
        const explicit = (scheme.kind === "bearer" || scheme.kind === "basic")
          ? headers.authorization !== undefined
          : scheme.in === "query" && scheme.name
            ? url.searchParams.has(scheme.name)
            : scheme.in === "cookie" && scheme.name
              ? (headers.cookie ?? "").split(";").some((part) => part.trim().startsWith(\`\${scheme.name}=\`))
              : scheme.name
                ? headers[scheme.name.toLowerCase()] !== undefined
                : false;
        if (explicit) continue;
        const provider = providerMap?.[required.name] ?? (
          alternative.schemes.length === 1 && configured && (typeof configured === "function" || isCredential(configured))
            ? configured as AuthProvider
            : undefined
        );
        const credential = provider
          ? await this.resolveCredential(provider, context, timedOut)
          : required.name === LEGACY_AUTH_SCHEME || alternative.schemes.length === 1
            ? this.legacyCredential(scheme)
            : undefined;
        if (!credential || credential.kind !== scheme.kind) { complete = false; break; }
        resolved.push({ scheme, credential });
      }
      if (!complete) continue;
      for (const { scheme, credential } of resolved) {
        if (credential.kind === "bearer" && headers.authorization === undefined) headers.authorization = credential.token.includes(" ") ? credential.token : \`Bearer \${credential.token}\`;
        else if (credential.kind === "basic" && headers.authorization === undefined) headers.authorization = \`Basic \${btoa(\`\${credential.username}:\${credential.password ?? ""}\`)}\`;
        else if (credential.kind === "apiKey" && scheme.in === "query" && scheme.name && !url.searchParams.has(scheme.name)) url.searchParams.set(scheme.name, credential.value);
        else if (credential.kind === "apiKey" && scheme.in === "cookie" && scheme.name) {
          const present = (headers.cookie ?? "").split(";").some((part) => part.trim().startsWith(\`\${scheme.name}=\`));
          if (!present) headers.cookie = [headers.cookie, \`\${scheme.name}=\${credential.value}\`].filter(Boolean).join("; ");
        } else if (credential.kind === "apiKey" && scheme.name && headers[scheme.name.toLowerCase()] === undefined) headers[scheme.name.toLowerCase()] = credential.value;
      }
      return;
    }
    if (anonymousAllowed) return;
    throw new AuthProviderError(\`authentication required; provide auth for one declared security alternative. Pass apiKey to the client or set \${API_KEY_ENV}.\`);
  }

  private async send(url: URL, init: RequestInit, attempt: number): Promise<Response> {
    let current = new URL(url);
    let currentInit = init;
    for (let redirects = 0; redirects <= 5; redirects += 1) {
      const request = new Request(current, { ...currentInit, redirect: "manual" });
      const response = await this.settleOnAbort(this.options.transport
        ? this.options.transport.send(request, { attempt })
        : (this.options.fetch ?? globalThis.fetch)(request), currentInit.signal);
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      const location = response.headers.get("location");
      if (!location) return response;
      if (redirects === 5) throw new ApiConnectionError(new Error("too many redirects"));
      const next = new URL(location, current);
      if (next.origin !== current.origin) {
        await response.body?.cancel().catch(() => {});
        throw new ApiConnectionError(new Error("refused cross-origin redirect from authenticated SDK request"));
      }
      for (const name of AUTH_QUERY_NAMES) {
        if (next.searchParams.has(name)) continue;
        for (const value of current.searchParams.getAll(name)) next.searchParams.append(name, value);
      }
      await response.body?.cancel().catch(() => {});
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && currentInit.method === "POST")) {
        currentInit = { ...currentInit, method: "GET", body: undefined };
      }
      current = next;
    }
    throw new ApiConnectionError(new Error("too many redirects"));
  }

  /**
   * Settles when the signal aborts, whatever the fetch or transport does. A Request follows
   * the SDK's signal only through a weak reference, so after a garbage collection a custom
   * fetch that waits on request.signal never hears the timeout, and a transport may ignore
   * the signal outright. A response that arrives after the abort has its body cancelled.
   */
  private settleOnAbort(pending: Promise<Response>, signal: AbortSignal | null | undefined): Promise<Response> {
    if (!signal) return pending;
    return new Promise<Response>((resolve, reject) => {
      const abort = () => {
        reject(signal.reason ?? new Error("request aborted"));
        void pending.then((late) => late.body?.cancel().catch(() => {}), () => {});
      };
      if (signal.aborted) {
        abort();
        return;
      }
      signal.addEventListener("abort", abort, { once: true });
      pending.then(
        (response) => { signal.removeEventListener("abort", abort); resolve(response); },
        (error: unknown) => { signal.removeEventListener("abort", abort); reject(error); },
      );
    });
  }

  private async sleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
    if (!Number.isFinite(milliseconds) || milliseconds < 0) throw new TypeError("retry delay must be a non-negative number");
    if (this.options.retryPolicy?.sleep) return this.options.retryPolicy.sleep(milliseconds, signal);
    if (signal?.aborted) throw new RequestAbortedError(signal.reason);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, milliseconds);
      const abort = () => { clearTimeout(timer); reject(new RequestAbortedError(signal?.reason)); };
      signal?.addEventListener("abort", abort, { once: true });
      if (signal) setTimeout(() => signal.removeEventListener("abort", abort), milliseconds);
    });
  }

  private async requestResult<T>(method: string, path: string, body?: unknown, query?: object, retry = false, extraHeaders?: Record<string, string | number | boolean | undefined>, extraCookies?: Record<string, string | number | boolean | undefined>, opts?: RequestOptions, bodyEncoding: "" | "form" | "multipart" = "", accept?: string, logicalError?: string, graphql?: { query: string; field: string }, authRequirements: AuthRequirementSpec[] = [], ownedStream = false): Promise<APIResponseHandle<T>> {
    // A path parameter must never change the route: "." and ".." segments are refused before anything is sent.
    for (const segment of path.split("?")[0]!.split("/")) {
      const plain = segment.replace(/%2e/gi, ".");
      if (plain === "." || plain === "..") throw new TypeError("path parameter cannot be a dot segment");
    }
    const root = this.options.baseUrl.endsWith("/") ? this.options.baseUrl.slice(0, -1) : this.options.baseUrl;
    const baseUrl = new URL(root + (path.startsWith("/") ? path : \`/\${path}\`));
    const mergedQuery = this.options.defaultQuery || opts?.query ? { ...this.options.defaultQuery, ...query, ...opts?.query } : query;
    if (mergedQuery) {
      for (const [key, value] of Object.entries(mergedQuery)) {
        // Omit undefined and null (never serialize the literal "null").
        if (value === undefined || value === null) continue;
        if (Array.isArray(value)) {
          // OpenAPI form/explode default: one key per item, not a comma-joined value.
          for (const item of value) {
            if (item !== undefined && item !== null) baseUrl.searchParams.append(key, String(item));
          }
        } else {
          baseUrl.searchParams.set(key, String(value));
        }
      }
    }
    const baseHeaders: Record<string, string> = { accept: accept ?? "application/json", "user-agent": USER_AGENT };
    const bodyValue = method === "GET" || method === "HEAD" ? undefined : body;
    // A GraphQL request is a document; the caller's body is the variables.
    const payload = graphql ? { query: graphql.query, variables: bodyValue ?? {} } : bodyValue;
    // multipart lets fetch set its own Content-Type (with the boundary); we set the others.
    const formBody = payload === undefined ? undefined : bodyEncoding === "form" ? new URLSearchParams(formBodyPairs(payload)).toString() : bodyEncoding === "multipart" ? (() => { const fd = new FormData(); appendMultipartBody(fd, payload); return fd; })() : undefined;
    for (const [key, value] of Object.entries(this.options.headers ?? {})) baseHeaders[key.toLowerCase()] = value;
    if (payload !== undefined && bodyEncoding !== "multipart") baseHeaders["content-type"] = bodyEncoding === "form" ? "application/x-www-form-urlencoded" : "application/json";
    if (extraHeaders) {
      for (const [key, value] of Object.entries(extraHeaders)) {
        // Header names are case-insensitive on the wire; a spec-declared
        // Content-Type must overwrite the transport default, not join it.
        if (value !== undefined) baseHeaders[key.toLowerCase()] = String(value);
      }
    }
    if (bodyEncoding === "multipart") {
      for (const key of Object.keys(baseHeaders)) {
        if (key.toLowerCase() === "content-type") delete baseHeaders[key];
      }
    }
    if (opts?.lastEventId !== undefined && !Object.keys(baseHeaders).some((key) => key.toLowerCase() === "last-event-id")) {
      baseHeaders["Last-Event-ID"] = opts.lastEventId;
    }
    // A header the caller set to undefined is removed, including one auth would add.
    const droppedHeaders = new Set<string>();
    if (opts?.headers) {
      for (const [key, value] of Object.entries(opts.headers)) {
        if (value === undefined) {
          delete baseHeaders[key.toLowerCase()];
          droppedHeaders.add(key.toLowerCase());
        } else baseHeaders[key.toLowerCase()] = value;
      }
    }
    if (extraCookies) {
      const parts = Object.entries(extraCookies).filter(([, value]) => value !== undefined).map(([key, value]) => \`\${encodeURIComponent(key)}=\${encodeURIComponent(String(value))}\`);
      // Append: cookie-borne auth may already occupy the header.
      if (parts.length) baseHeaders.cookie = [baseHeaders.cookie, ...parts].filter(Boolean).join("; ");
    }
    const unsafe = ${TS_UNSAFE_EXPR};
    if (unsafe) {
      const existing = Object.keys(baseHeaders).find((key) => key.toLowerCase() === ${IDEMPOTENCY_HEADER_JSON});
      const supplied = opts?.idempotencyKey ?? (existing === undefined ? undefined : baseHeaders[existing]);
      if (existing !== undefined) delete baseHeaders[existing];
      if (supplied !== undefined) baseHeaders[${IDEMPOTENCY_HEADER_JSON}] = String(supplied);
    }
    const requested = opts?.maxRetries ?? this.options.maxRetries ?? (retry || (unsafe && baseHeaders[${IDEMPOTENCY_HEADER_JSON}] !== undefined) ? 2 : 0);
    if (!Number.isInteger(requested) || requested < 0) throw new TypeError("maxRetries must be a non-negative integer");
    // The key is a ceiling on the budget, not a default the caller can raise past. An unsafe
    // write the spec does not call idempotent, sent without a key, has nothing to dedupe on,
    // so an ambiguous 429 or 5xx is handed back rather than replayed.
    const maxRetries = unsafe && !retry && baseHeaders[${IDEMPOTENCY_HEADER_JSON}] === undefined ? 0 : requested;
    const timeoutMs = opts?.timeout ?? this.options.timeout ?? 80_000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError("timeout must be a positive number");
    const maxElapsedTime = opts?.maxElapsedTime ?? this.options.retryPolicy?.maxElapsedTime ?? Number.POSITIVE_INFINITY;
    if (Number.isNaN(maxElapsedTime) || maxElapsedTime <= 0) throw new TypeError("maxElapsedTime must be a positive number");
    const started = Date.now();
    let last: ApiError | undefined;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const url = new URL(baseUrl);
      const headers = { ...baseHeaders };
      // Lets the API owner tell a retry from new traffic.
      if (attempt > 0) headers["x-retry-count"] = String(attempt);
      const controller = new AbortController();
      let timedOut = false;
      const attemptDeadline = Date.now() + timeoutMs;
      const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
      const onAbort = () => controller.abort();
      if (opts?.signal) {
        if (opts.signal.aborted) {
          clearTimeout(timer);
          throw new RequestAbortedError(opts.signal.reason);
        }
        opts.signal.addEventListener("abort", onAbort, { once: true });
      }
      try {
        await this.applyAuth(url, headers, authRequirements, { attempt, signal: controller.signal }, () => timedOut);
        for (const key of Object.keys(headers)) if (droppedHeaders.has(key.toLowerCase())) delete headers[key];
      } catch (cause) {
        clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", onAbort);
        throw cause;
      }
      this.lastRequest = { method, url: redactUrl(url, path), headers: redactHeaders(headers), body: redactBody(payload) };
      let response: Response;
      try {
        response = await this.send(url, {
          method,
          headers,
          body: payload === undefined ? undefined : bodyEncoding !== "" ? formBody : JSON.stringify(payload),
          signal: controller.signal,
        }, attempt);
      } catch (err) {
        clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", onAbort);
        if (opts?.signal?.aborted) throw new RequestAbortedError(opts.signal.reason ?? err);
        const failure = timedOut ? new TimeoutError(err) : err instanceof ApiError ? err : new ApiConnectionError(err);
        last = failure;
        const replayable = retry || !unsafe || baseHeaders[${IDEMPOTENCY_HEADER_JSON}] !== undefined;
        if (!replayable || attempt >= maxRetries) throw failure;
        const baseDelay = Math.min(1000 * 2 ** attempt, 8000);
        const delay = this.options.retryPolicy?.backoff?.({ attempt, error: failure }) ?? Math.max(0, baseDelay - Math.random() * 0.2 * baseDelay);
        if (Date.now() - started + delay > maxElapsedTime) throw failure;
        await this.sleep(delay, opts?.signal);
        continue;
      }
      const responseHeaders = Object.fromEntries(response.headers.entries());
      const requestId = requestIdFrom(response.headers);
      if (response.ok && accept === "text/event-stream" && !(response.headers.get("content-type") ?? "").toLowerCase().includes("text/event-stream")) {
        this.lastResponse = { status: response.status, headers: redactHeaders(responseHeaders), requestId };
        const bodyStream = response.body;
        // Not awaited: a cloned body never settles its cancel, and the call must still fail.
        if (bodyStream) void bodyStream.cancel().catch(() => {});
        clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", onAbort);
        throw new ResponseDecodeError(response.status, { error: "expected text/event-stream" }, responseHeaders, requestId);
      }
      if (response.ok) {
        const responseMetadata = { status: response.status, headers: redactHeaders(responseHeaders), requestId, graphqlErrors: undefined as unknown[] | undefined };
        this.lastResponse = responseMetadata;
        clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", onAbort);
        const rawResponse = response;
        let dataPromise: Promise<T> | undefined;
        const data = (): Promise<T> => {
          dataPromise ??= (async () => {
            // Parsing owns a clone for ordinary calls. Raw REST access instead transfers
            // body ownership at headers. Re-arm only the remaining attempt budget so a
            // lazy body read cannot double the configured timeout.
            const response = ownedStream ? rawResponse : rawResponse.clone();
            const finish = (value: T): T => value;
            const remaining = attemptDeadline - Date.now();
            if (opts?.signal?.aborted) {
              controller.abort();
              throw new RequestAbortedError(opts.signal.reason);
            }
            if (remaining <= 0) {
              timedOut = true;
              controller.abort();
              throw new TimeoutError(new Error("response body read timed out"));
            }
            let bodyAbort: "caller" | "timeout" | undefined;
            const bodyTimer = setTimeout(() => {
              if (bodyAbort === undefined) bodyAbort = "timeout";
              timedOut = true;
              controller.abort();
            }, remaining);
            const onBodyAbort = () => {
              if (bodyAbort === undefined) bodyAbort = "caller";
              controller.abort();
            };
            opts?.signal?.addEventListener("abort", onBodyAbort, { once: true });
            try {
${okBody}
            } catch (cause) {
              if (cause instanceof ApiError) throw cause;
              if (bodyAbort === "caller" || (bodyAbort === undefined && opts?.signal?.aborted)) throw new RequestAbortedError(opts?.signal?.reason ?? cause);
              if (bodyAbort === "timeout" || timedOut) throw new TimeoutError(cause);
              throw new ResponseDecodeError(response.status, { error: "invalid response body" }, responseHeaders, requestId, cause);
            } finally {
              clearTimeout(bodyTimer);
              opts?.signal?.removeEventListener("abort", onBodyAbort);
            }
          })();
          return dataPromise;
        };
        const prepareRaw = graphql
          ? async (): Promise<void> => { await data(); }
          : async (): Promise<void> => {};
        return Object.freeze({ response: rawResponse, requestId, ownedStream, prepareRaw, data });
      }
      const responseClone = response.clone();
      const responseMetadata = { status: response.status, headers: redactHeaders(responseHeaders), requestId, graphqlErrors: undefined as unknown[] | undefined };
      this.lastResponse = responseMetadata;
      let parsed: unknown = undefined;
      let rawError: string;
      try {
        rawError = await response.text();
      } catch (cause) {
        clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", onAbort);
        if (opts?.signal?.aborted) throw new RequestAbortedError(opts.signal.reason ?? cause);
        if (timedOut) throw new TimeoutError(cause);
        throw new ApiConnectionError(cause);
      }
      if (rawError) {
        try { parsed = JSON.parse(rawError); } catch { parsed = rawError; }
      }
      clearTimeout(timer);
      opts?.signal?.removeEventListener("abort", onAbort);
      if (graphql && parsed && typeof parsed === "object") {
        const envelope = parsed as { data?: unknown; errors?: unknown[] };
        if (envelope.errors && envelope.errors.length) {
          // The errors belong to THIS response: responseMetadata is the lastResponse
          // record created for this attempt, never a stale one from a previous call.
          responseMetadata.graphqlErrors = redactBody(envelope.errors) as unknown[];
          throw new GraphqlError(response.status, envelope.errors, envelope.data, responseHeaders, requestId);
        }
      }
      last = errorFromStatus(response.status, parsed, requestId, responseHeaders);
      const replayable = retry || !unsafe || baseHeaders[${IDEMPOTENCY_HEADER_JSON}] !== undefined;
      // The server's own verdict wins over the status table.
      const verdict = (responseHeaders["x-should-retry"] ?? "").toLowerCase();
      const retryableStatus = verdict === "true" ? true : verdict === "false" ? false : response.status === 408 || response.status === 409 || response.status === 429 || response.status >= 500;
      if (!replayable || !retryableStatus || attempt >= maxRetries) break;
      const retryAfter = parseRetryAfter(responseHeaders);
      const baseDelay = Math.min(1000 * 2 ** attempt, 8000);
      const delay = this.options.retryPolicy?.backoff?.({ attempt, response: responseClone, retryAfter })
        ?? (retryAfter !== undefined ? Math.min(60_000, retryAfter) : Math.max(0, baseDelay - Math.random() * 0.2 * baseDelay));
      if (Date.now() - started + delay > maxElapsedTime) break;
      await this.sleep(delay, opts?.signal);
    }
    throw last ?? new ApiError(0, undefined);
  }

}

${resourceClassDefs}${TS_MODULE_MARK}client.ts
${clientClassDef}`;
}

function generatePySdk(api: ApiIR, buggyEmail = false, sanitize = false, pythonFloor = "3.9", naming?: NamingOverlay, style?: GenerateStyle, lock?: Lockfile): string {
  const declaredAuthSchemes = api.authSchemes ?? {};
  const compatibilityScheme = authOf(api);
  const compiledAuthSchemes = Object.keys(declaredAuthSchemes).length
    ? declaredAuthSchemes
    : compatibilityScheme.kind === "none"
      ? {}
      : { legacy: compatibilityScheme };
  const legacyAuthScheme = api.authRequirements?.[0]?.schemes[0]?.name
    ?? Object.keys(compiledAuthSchemes).sort()[0]
    ?? "";
  const authRequirementsFor = (op: Operation) => op.authRequirements ?? api.authRequirements ?? (
    Object.keys(compiledAuthSchemes).length
      ? [{ schemes: [{ name: Object.keys(compiledAuthSchemes).sort()[0]!, scopes: [] }] }]
      : []
  );
  const surfacePlan = buildSurfacePlan(api, sanitize, naming);
  const planFor = (resource: Resource, op: Operation): SurfaceOperationPlan => {
    const found = surfacePlan.operations.find((row) => row.sourceResource === resource.name && row.operationId === op.id && row.path === op.path && row.method === op.method.toUpperCase());
    if (!found) throw new Error(`surface plan missing ${op.method.toUpperCase()} ${op.path}`);
    return found;
  };
  const pyGqlOps = operationsOf(api).filter((op) => op.graphql);
  const pyGqlDocs = pyGqlOps.length
    ? `_GRAPHQL_DOCUMENTS = ${JSON.stringify(Object.fromEntries(pyGqlOps.map((op) => [op.id, op.graphql?.document ?? ""])), null, 2)}\n\n\n`
    : "";
  const resolved = resolveStyle(style);
  const floor = parsePythonFloor(pythonFloor);
  const pep604 = usesPep604(floor);
  const opt = (inner: string) => pyOptional(inner, pep604);
  // One transport policy behind two classes, so _prepare is emitted once.
  const pyPrepare = `    def _prepare(self, method: str, path: str, body: object = None, query: ${opt("dict[str, object]")} = None, extra_headers: ${opt("dict[str, object]")} = None, extra_cookies: ${opt("dict[str, object]")} = None, idempotency_key: ${opt("str")} = None, accept: str = "application/json", last_event_id: ${opt("str")} = None, form: bool = False, multipart: bool = False, graphql_query: ${opt("str")} = None):
        """Build the url, headers and encoded body for one request. Shared so every path applies the same policy."""
        if body is NOT_GIVEN:
            body = None
        url = self.base_url + path
        if query:
            def wire_query(value):
                if isinstance(value, bool):
                    return "true" if value else "false"
                if isinstance(value, (list, tuple)):
                    return [wire_query(item) for item in value]
                return value
            encoded = urlencode({key: wire_query(value) for key, value in query.items() if value is not None}, doseq=True)
            if encoded:
                url = url + ("&" if "?" in url else "?") + encoded
        headers = {"accept": accept, "user-agent": "lockstep-generated/0.1"}
        for key, value in self._default_headers.items():
            headers[key.lower()] = str(value)
        data = None
        wire_body = body
        if graphql_query is not None:
            headers["content-type"] = "application/json"
            variables = None if body is JSON_NULL else (body if body is not None else {})
            wire_body = {"query": graphql_query, "variables": variables}
            data = json.dumps(wire_body).encode()
        elif body is JSON_NULL or (method not in ("GET", "HEAD") and body is not None):
            if body is JSON_NULL:
                headers["content-type"] = "application/json"
                wire_body = None
                data = b"null"
            elif multipart:
                pairs = _multipart_pairs(body)
                boundary = _multipart_boundary(pairs)
                segments = []
                for key, value in pairs:
                    safe_key = _safe_multipart_metadata(key, "field name")
                    if isinstance(value, Upload):
                        safe_name = _safe_multipart_metadata(value.filename, "filename")
                        safe_type = _safe_multipart_metadata(value.content_type, "content type")
                        head = f'--{boundary}\\r\\nContent-Disposition: form-data; name="{safe_key}"; filename="{safe_name}"\\r\\nContent-Type: {safe_type}\\r\\n\\r\\n'
                        segments.extend((head.encode(), value.data, b"\\r\\n"))
                    elif isinstance(value, (bytes, bytearray, memoryview)):
                        head = f'--{boundary}\\r\\nContent-Disposition: form-data; name="{safe_key}"; filename="blob"\\r\\nContent-Type: application/octet-stream\\r\\n\\r\\n'
                        segments.extend((head.encode(), bytes(value), b"\\r\\n"))
                    else:
                        segments.append(f'--{boundary}\\r\\nContent-Disposition: form-data; name="{safe_key}"\\r\\n\\r\\n{value}\\r\\n'.encode())
                segments.append(f"--{boundary}--\\r\\n".encode())
                headers["content-type"] = f"multipart/form-data; boundary={boundary}"
                data = b"".join(segments)
            elif form:
                headers["content-type"] = "application/x-www-form-urlencoded"
                data = urlencode(_form_pairs(body)).encode()
            else:
                headers["content-type"] = "application/json"
                data = json.dumps(body).encode()
        if extra_headers:
            for key, value in extra_headers.items():
                if value is not None:
                    headers[str(key)] = str(value)
        if multipart and data is not None:
            for key in list(headers):
                if key.lower() == "content-type":
                    del headers[key]
            headers["content-type"] = f"multipart/form-data; boundary={boundary}"
        if last_event_id is not None and not any(key.lower() == "last-event-id" for key in headers):
            headers["Last-Event-ID"] = str(last_event_id)
        if extra_cookies:
            cookie = "; ".join(f"{_path_seg(key)}={_path_seg(value)}" for key, value in extra_cookies.items() if value is not None)
            if cookie:
                headers["cookie"] = "; ".join(part for part in (headers.get("cookie"), cookie) if part)
        if ${PY_UNSAFE_EXPR}:
            existing = next((key for key in headers if key.lower() == ${IDEMPOTENCY_HEADER_JSON}), None)
            supplied = idempotency_key if idempotency_key is not None else (headers[existing] if existing is not None else None)
            if existing is not None:
                del headers[existing]
            if supplied is not None:
                headers[${IDEMPOTENCY_HEADER_JSON}] = str(supplied)
        self.last_request = {"method": method, "url": _redact_url(url, path), "headers": _redact_headers(headers), "body": _redact_body(wire_body)}
        return url, headers, data`;
  // Retries are decided after _prepare: whether a replay is safe depends on the key.
  const pySetup = (acceptExpr: string) => `        unsafe = ${PY_UNSAFE_EXPR}
        url, headers, data = self._prepare(method, path, body, query, extra_headers, extra_cookies, idempotency_key, ${acceptExpr}, last_event_id, form, multipart, graphql_query)
        requested = max_retries if max_retries is not None else (self.max_retries if self.max_retries is not None else (2 if (retry or (unsafe and ${IDEMPOTENCY_HEADER_JSON} in headers)) else 0))
        if not isinstance(requested, int) or isinstance(requested, bool) or requested < 0:
            raise TypeError("max_retries must be a non-negative integer")
        # The key is a ceiling on the budget, not a default the caller can raise past.
        retries = 0 if (unsafe and not retry and ${IDEMPOTENCY_HEADER_JSON} not in headers) else requested`;
  const className = clientClassName(api);
  const typeAliases = pySchemaAliases(api);
  const ids = methodIds(api, "py", sanitize, naming);
  const pyValidationTables = kitValidationTables(api);
  const pyValidationHelper = pyValidationTables ? pyValidationSource(pyValidationTables) : "";
  const aliasesMap = resourceAliasMaps(api, "py", sanitize, ids, naming);
  const reg = newTypeRegistry(new Set([
    ...typeAliases.values(),
    ...surfacePlan.operations.flatMap((row) => [row.semantic.py.resourceClass, row.semantic.py.asyncResourceClass]),
    ...PY_TYPE_RESERVED,
    "ApiError", className, `Async${className}`, "RawAPI", "AsyncRawAPI", "JsonNull",
  ]));
  // Rendered first so a component's nested shapes claim their names before any operation does.
  const schemaTypes = emitPyTypes(api, typeAliases, pep604, reg);
  const pyRoot = (op: Operation, alias: string) => `${pascalTypeName(surfaceNs(op, "py", naming, gqlResourceOf(api, op)))}${pascalTypeName(alias)}`;
  const pyHoist = (op: Operation, alias: string, suffix: string): Hoist => ({ name: `${pyRoot(op, alias)}${suffix}`, reg });
  const pyWireQueryTypes = new Map<Operation, string>();
  const pyWireQueryType = (op: Operation, alias: string): string => {
    const cached = pyWireQueryTypes.get(op);
    if (cached) return cached;
    const descriptions = Object.fromEntries(op.queryParams.flatMap((param) =>
      param.description ? [[param.name, param.description]] : []));
    const schema: Extract<Schema, { kind: "object" }> = {
      kind: "object",
      properties: Object.fromEntries(op.queryParams.map((param) => [param.name, param.schema])),
      ...(Object.keys(descriptions).length ? { descriptions } : {}),
      required: op.queryParams.filter((param) => param.required).map((param) => param.name),
      additional: false,
      nullable: false,
    };
    const rendered = pyType(schema, typeAliases, false, pep604, false, undefined, pyHoist(op, alias, "Params"));
    pyWireQueryTypes.set(op, rendered);
    return rendered;
  };
  const nullableBody = (op: Operation): boolean => {
    if (!op.body) return false;
    const body = resolveSchema(op.body, api.schemas);
    // An unconstrained body admits JSON null, so the explicit-null branch must exist.
    return body.kind === "any" || Boolean(body.nullable);
  };
  const pyWireBodySchema = (op: Operation): Schema => {
    if (!op.body) return { kind: "any" };
    const body = resolveSchema(op.body, api.schemas);
    return body.kind === "any" ? body : { ...body, nullable: false };
  };
  const pyWireBodyTypes = new Map<Operation, string>();
  const pyWireBodyType = (op: Operation, alias: string): string => {
    const cached = pyWireBodyTypes.get(op);
    if (cached) return cached;
    const rendered = pyType(pyWireBodySchema(op), typeAliases, false, pep604, false, undefined, pyHoist(op, alias, "Body"), op.bodyEncoding === "multipart" ? { binaryType: "Upload", schemas: api.schemas } : undefined);
    pyWireBodyTypes.set(op, rendered);
    return rendered;
  };
  const pyBodyType = (op: Operation, alias: string): string => pyUnion([
    pyWireBodyType(op, alias),
    ...(nullableBody(op) ? ["JsonNull"] : []),
    ...(op.bodyRequired ? [] : ["_NotGiven"]),
  ], pep604);
  const pyBodyDefault = (op: Operation): string => op.bodyRequired ? "" : " = NOT_GIVEN";
  // The shape ApiError.body carries. Unquoted: a single member alias to a quoted name is a
  // string at runtime, not a type, and the shapes it names are registered before it.
  const pyErrorType = (op: Operation, alias: string): string | undefined => {
    const declared = Object.entries(op.errorBodies ?? {});
    if (!declared.length) return undefined;
    const root = `${pyRoot(op, alias)}Error`;
    const rendered = declared.map(([code, schema]) =>
      pyType(schema, typeAliases, false, pep604, false, undefined, { name: `${root}${statusSeg(code)}`, reg }));
    const ident = takeTypeName(reg, root);
    reg.types.set(ident, `${ident} = ${pyUnion([...new Set(rendered)], pep604)}`);
    return ident;
  };
  const stream = hasStreamOps(api);
  const streamUsed = new Set(ids.values());
  const pyStreamIds = new Map<Operation, { stream: string; iterate: string }>();
  for (const resource of api.resources) {
    for (const op of resource.operations) {
      if (!op.stream) continue;
      const base = methodId(op, "py", sanitize, ids, resource.name);
      pyStreamIds.set(op, {
        stream: uniqueIdent(`${base}_stream`, streamUsed),
        iterate: uniqueIdent(`${base}_iter`, streamUsed),
      });
    }
  }
  const emitOps = (asyncMode: boolean) =>
    api.resources.flatMap((resource) =>
      orderOperations(resource.operations, resolved.conventionalOrder).map((op) => {
        const id = methodId(op, "py", sanitize, ids, resource.name);
        const opAlias = aliasName(aliasesMap, resource, op);
        const queryType = op.queryParams.length ? pyWireQueryType(op, opAlias) : undefined;
        const pathNames = sanitize
          ? uniqueParamNames(op.pathParams, pyIdent, PY_OPERATION_CONTROL_NAMES)
          : uniqueParamNames(op.pathParams, (name) => name, PY_OPERATION_CONTROL_NAMES);
        const pathNameMap = new Map(op.pathParams.map((p, i) => [p.name, pathNames[i] ?? p.name]));
        const args = [
          "self",
          ...op.pathParams.map((p, i) => `${pathNames[i] ?? p.name}: ${pyType(p.schema, typeAliases, false, pep604)}`),
          ...(op.body ? [`body: ${pyBodyType(op, opAlias)}${pyBodyDefault(op)}`] : []),
          ...(queryType ? [`query: ${opt(queryType)} = None`] : []),
          ...(op.headerParams.length ? [`headers: ${opt("dict[str, object]")} = None`] : []),
          ...(op.cookieParams.length ? [`cookies: ${opt("dict[str, object]")} = None`] : []),
        ];
        const path = op.path
          .replace(/</g, "%3C")
          .replace(/>/g, "%3E")
          .replace(/\{([^}]+)\}/g, (_, name: string) => `{_path_seg(${pathNameMap.get(name) ?? (sanitize ? pyIdent(name) : name)})}`);
        const lie = buggyEmail && op.kind === "get"
          ? `
        if isinstance(data, dict) and "email" in data:
            data = dict(data)
            data["email"] = None
`
          : "";
        const bodyArg = op.body ? "body" : "None";
        const pyWire = pyWireArgs(op);
        const queryArg = pyWire.query;
        args.push(
          `max_retries: ${opt("int")} = None`,
          `timeout: ${opt("float")} = None`,
          `idempotency_key: ${opt("str")} = None`,
          ...(op.stream ? [`last_event_id: ${opt("str")} = None`] : []),
        );
        const extraArgs = `, ${pyWire.headers}, ${op.cookieParams.length ? "cookies" : "None"}, max_retries, timeout, idempotency_key${op.stream ? ", last_event_id" : ""}`;
        const def = asyncMode ? "async def" : "def";
        const call = asyncMode ? "await self._arequest" : "self._request";
        const pyRet = op.stream ? "list[object]" : pyType(op.success, typeAliases, false, pep604, false, undefined, pyHoist(op, opAlias, "Response"));
        const bodyGuard = op.bodyRequired
          ? `        if body is NOT_GIVEN or body is None:\n            raise TypeError("body is required")\n`
          : op.body
            ? `        if body is None:\n            raise TypeError("body=None is ambiguous; use JSON_NULL or NOT_GIVEN")\n`
            : "";
        pyErrorType(op, opAlias);
        return `    ${def} ${id}(${args.join(", ")}) -> ${pyRet}:
${pyDoc(op, resolved.fullDocs, lockDocsFor(op, lock, resolved), pythonWireDocParameters(api, op, pathNames))}${bodyGuard}        data = ${call}(${JSON.stringify(op.method.toUpperCase())}, f"${path}", ${bodyArg}, ${queryArg}, ${op.idempotent ? "True" : "False"}${extraArgs}${op.bodyEncoding === "form" ? ", form=True" : op.bodyEncoding === "multipart" ? ", multipart=True" : ""}${op.graphql ? `, graphql_query=_GRAPHQL_DOCUMENTS[${JSON.stringify(op.id)}], graphql_field=${JSON.stringify(op.graphql.field)}` : ""}${op.stream ? `, accept=${JSON.stringify("text/event-stream")}` : op.successMediaType ? `, accept=${JSON.stringify(op.successMediaType)}` : ""}, auth_requirements=${JSON.stringify(authRequirementsFor(op))})
${qualifiesForValidation(op) ? `        if self._validate:
            _validate_response(_KIT_VALIDATION["responses"][${JSON.stringify(op.id)}], data)
` : ""}${lie}        return data`;
      }),
    );
  const methods = emitOps(false);
  const asyncMethods = emitOps(true);
  const pyListAll = api.resources.flatMap((resource) =>
    resource.operations
      .filter((op) => isPageable(op, api.schemas))
      .map((op) => {
        const alias = aliasName(aliasesMap, resource, op);
        return pyListAllFn(
          op,
          api,
          typeAliases,
          sanitize,
          ids,
          resource.name,
          pep604,
          op.body ? pyWireBodyType(op, alias) : undefined,
          op.queryParams.length ? pyWireQueryType(op, alias) : undefined,
          false,
          pyHoist(op, alias, "Response"),
        );
      }),
  );
  const asyncListAll = api.resources.flatMap((resource) =>
    resource.operations
      .filter((op) => isPageable(op, api.schemas))
      .map((op) => {
        const alias = aliasName(aliasesMap, resource, op);
        return pyListAllFn(
          op,
          api,
          typeAliases,
          sanitize,
          ids,
          resource.name,
          pep604,
          op.body ? pyWireBodyType(op, alias) : undefined,
          op.queryParams.length ? pyWireQueryType(op, alias) : undefined,
          true,
          pyHoist(op, alias, "Response"),
        );
      }),
  );
  const pyStreamHelpers = (asyncMode: boolean) =>
    api.resources.flatMap((resource) =>
      resource.operations.filter((op) => op.stream).map((op) => {
        const alias = aliasName(aliasesMap, resource, op);
        const queryType = op.queryParams.length ? pyWireQueryType(op, alias) : undefined;
        const pathNames = sanitize
          ? uniqueParamNames(op.pathParams, pyIdent, PY_OPERATION_CONTROL_NAMES)
          : uniqueParamNames(op.pathParams, (name) => name, PY_OPERATION_CONTROL_NAMES);
        const args = [
          "self",
          ...op.pathParams.map((param, index) => `${pathNames[index] ?? param.name}: ${pyType(param.schema, typeAliases, false, pep604)}`),
          ...(op.body ? [`body: ${pyBodyType(op, alias)}${pyBodyDefault(op)}`] : []),
          ...(queryType ? [`query: ${opt(queryType)} = None`] : []),
          ...(op.headerParams.length ? [`headers: ${opt("dict[str, object]")} = None`] : []),
          ...(op.cookieParams.length ? [`cookies: ${opt("dict[str, object]")} = None`] : []),
          `max_retries: ${opt("int")} = None`,
          `timeout: ${opt("float")} = None`,
          `idempotency_key: ${opt("str")} = None`,
          `last_event_id: ${opt("str")} = None`,
        ];
        const names = [
          ...pathNames,
          ...(op.body ? ["body"] : []),
          ...(op.queryParams.length ? ["query"] : []),
          ...(op.headerParams.length ? ["headers"] : []),
          ...(op.cookieParams.length ? ["cookies"] : []),
          "max_retries",
          "timeout",
          "idempotency_key",
          "last_event_id",
        ];
        const helper = pyStreamIds.get(op)!;
        const streamPathMap = new Map(op.pathParams.map((param, index) => [param.name, pathNames[index] ?? param.name]));
        const streamPath = op.path
          .replace(/</g, "%3C")
          .replace(/>/g, "%3E")
          .replace(/\{([^}]+)\}/g, (_, name: string) => `{_path_seg(${streamPathMap.get(name) ?? (sanitize ? pyIdent(name) : name)})}`);
        const streamMethod = JSON.stringify(op.method.toUpperCase());
        const streamQuery = op.queryParams.length ? "query" : "None";
        const streamHeaders = op.headerParams.length ? "headers" : "None";
        const streamBody = op.body ? "body" : "None";
        const streamCookies = op.cookieParams.length ? "cookies" : "None";
        const open = `lambda: self._open_sse(${streamMethod}, f"${streamPath}", ${streamBody}, ${streamQuery}, ${op.idempotent ? "True" : "False"}, ${streamHeaders}, ${streamCookies}, max_retries, timeout, idempotency_key, last_event_id, auth_requirements=${JSON.stringify(authRequirementsFor(op))})`;
        if (asyncMode) {
          return `    def ${helper.stream}(${args.join(", ")}) -> _AsyncSseStream:
        """Open the Server-Sent Events stream for this operation."""
        return _AsyncSseStream(${open}, self._set_last_event_id)

    async def ${helper.iterate}(${args.join(", ")}) -> AsyncIterator[object]:
        """Iterate decoded events and close the stream on exit."""
        async with self.${helper.stream}(${names.join(", ")}) as stream:
            async for event in stream:
                yield event`;
        }
        return `    def ${helper.stream}(${args.join(", ")}) -> _SseStream:
        """Open the Server-Sent Events stream for this operation."""
        return _SseStream(${open}, self._set_last_event_id)

    def ${helper.iterate}(${args.join(", ")}) -> Iterator[object]:
        """Iterate decoded events and close the stream on exit."""
        with self.${helper.stream}(${names.join(", ")}) as stream:
            yield from stream`;
      }),
    );
  const syncStreamHelpers = pyStreamHelpers(false);
  const asyncStreamHelpers = pyStreamHelpers(true);

  const pyGroups = groupSurfaceEntries(api, "py", naming, resolved.conventionalOrder);
  const responseModels = new Map<string, { name: string; nullable: boolean; array: boolean; itemNullable: boolean }>();
  const modelNames = reg.used;
  const pyModelDefs = api.resources.flatMap((resource) => resource.operations.flatMap((op) => {
    // A model exists only where the kit validates: with validation on, an op
    // outside that set (stream, GraphQL, vendor media type) hands back raw JSON.
    if (!qualifiesForValidation(op)) return [];
    const schema = resolveSchema(op.success, api.schemas);
    const itemSchema = schema.kind === "array" ? resolveSchema(schema.items, api.schemas) : schema;
    if (itemSchema.kind !== "object") return [];
    const planned = planFor(resource, op);
    const alias = aliasName(aliasesMap, resource, op);
    const base = planned.semantic.py.resourceClass.replace(/Resource$/, "");
    const model = uniqueIdent(`${base}${pascalTypeName(alias)}ResponseModel`, modelNames);
    responseModels.set(opKey(resource, op), {
      name: model,
      nullable: schema.kind === "array" || schema.kind === "object" ? schema.nullable : false,
      array: schema.kind === "array",
      itemNullable: schema.kind === "array" && itemSchema.nullable,
    });
    const usedFields = new Set<string>(PYDANTIC_MODEL_RESERVED);
    const rejectExplicitNull: string[] = [];
    // An optional field is written as `name: T = _Field(...)`, which binds `name`
    // in the class body. Pydantic resolves the postponed annotations against that
    // namespace, so a field named after anything an annotation reads (a builtin
    // like `list`, a typing name, a generated type) makes the whole module fail
    // to import. Render every annotation first, then rename any attribute that a
    // sibling annotation needs. The wire name survives on the alias.
    const plannedFields = Object.entries(itemSchema.properties).map(([wire, field]) => ({
      wire,
      field,
      rendered: pyType(field, typeAliases, false, pep604, false, undefined, pyHoist(op, alias, `Response${pascalTypeName(wire)}`)),
    }));
    const annotationNames = new Set<string>();
    for (const row of plannedFields) {
      for (const token of row.rendered.match(/[A-Za-z_][A-Za-z_0-9]*/g) ?? []) annotationNames.add(token);
    }
    const fields = plannedFields.map(({ wire, field, rendered }) => {
      const candidate = pyIdent(wire);
      const safe = candidate.startsWith("model_") ? `field_${candidate}` : candidate;
      let attr = uniqueIdent(safe, usedFields);
      if (annotationNames.has(attr)) {
        usedFields.add(attr);
        attr = uniqueIdent(attr, usedFields);
      }
      const required = itemSchema.required.includes(wire);
      const aliasArg = attr === wire ? "" : `, alias=${JSON.stringify(wire)}`;
      const resolvedField = resolveSchema(field, api.schemas);
      if (!required && resolvedField.kind !== "any" && !resolvedField.nullable) {
        rejectExplicitNull.push(attr);
      }
      return required
        ? `    ${attr}: ${rendered}${aliasArg ? ` = _Field(${aliasArg.slice(2)})` : ""}`
        : `    ${attr}: ${opt(rendered)} = _Field(default=None${aliasArg})`;
    });
    const rejectNullValidator = rejectExplicitNull.length
      ? `
    @_field_validator(${rejectExplicitNull.map((field) => JSON.stringify(field)).join(", ")}, mode="before")
    @classmethod
    def ${uniqueIdent("_reject_explicit_null", usedFields)}(cls, value: object) -> object:
        if value is None:
            raise ValueError("field may be omitted but may not be null")
        return value`
      : "";
    return [`class ${model}(_BaseModel):
    """Validated semantic response. Unknown server fields are preserved."""
    model_config: _ConfigDict = _ConfigDict(extra="allow", validate_by_alias=True, validate_by_name=True)
${fields.length ? fields.join("\n") : "    pass"}${rejectNullValidator}

    def __getitem__(self, key: str) -> object:
        return self.model_dump(by_alias=True)[key]`];
  }));

  const pySemanticContract = (resource: Resource, op: Operation, alias: string) => {
    const inputs = planFor(resource, op).semantic.py.inputs;
    const pathNames = inputs.path.map((field) => field.name);
    const args: string[] = [
      "self",
      ...op.pathParams.map((param, index) => `${pathNames[index] ?? param.name}: ${pyType(param.schema, typeAliases, false, pep604)}`),
    ];
    const used = new Set([...pathNames, "self", "max_retries", "timeout", "idempotency_key", "last_event_id"]);
    const setup: string[] = [];
    const callArgs = [...pathNames];
    const bag = (
      label: string,
      params: Array<{ name: string; schema: Schema; required: boolean }>,
      planned: readonly PythonSemanticFieldPlan[],
      fieldType: (param: { name: string; schema: Schema; required: boolean }) => string,
      initial = "{}",
    ): string | undefined => {
      if (!params.length) return undefined;
      const entries = params.map((param, index) => {
        const name = planned[index]?.name ?? uniqueIdent(aliasIdent(param.name, "py"), used);
        const rendered = fieldType(param);
        args.push(param.required
          ? `${name}: ${rendered}`
          : `${name}: ${pyUnion([rendered, "_NotGiven"], pep604)} = NOT_GIVEN`);
        return { wire: param.name, name };
      });
      const local = `_${label}`;
      setup.push(`        ${local} = ${initial}`);
      for (const entry of entries) {
        setup.push(`        if ${entry.name} is not NOT_GIVEN: ${local}[${JSON.stringify(entry.wire)}] = ${entry.name}`);
      }
      return local;
    };

    if (op.body) {
      const bodySchema = resolveSchema(op.body, api.schemas);
      if (bodySchema.kind === "object" && Object.keys(bodySchema.properties).length > 0) {
        const optionalBody = !op.bodyRequired;
        const fields = Object.entries(bodySchema.properties).map(([name, schema]) => ({
          name,
          schema,
          required: !optionalBody && !bodySchema.nullable && bodySchema.required.includes(name),
        }));
        const plannedBody = inputs.body?.kind === "fields" ? inputs.body : undefined;
        const extraBody = plannedBody?.extraBody;
        const bodySelector = plannedBody?.bodySelector?.name ?? (op.stream ? uniqueIdent("body", used) : undefined);
        if (bodySelector && op.stream) {
          args.push(`${bodySelector}: ${pyUnion(["dict[str, object]", ...(bodySchema.nullable ? ["JsonNull"] : []), "_NotGiven"], pep604)} = NOT_GIVEN`);
        }
        args.push("*");
        const bodyBag = bag("body", bodySelector ? fields.map((field) => ({ ...field, required: false })) : fields, plannedBody?.fields ?? [], (param) => pyType(
          param.schema,
          typeAliases,
          false,
          pep604,
          false,
          undefined,
          pyHoist(op, alias, `Body${pascalTypeName(param.name)}`),
          op.bodyEncoding === "multipart" ? { binaryType: "Upload", schemas: api.schemas } : undefined,
        ), extraBody ? `({} if ${extraBody} is NOT_GIVEN else dict(${extraBody}))` : "{}") ?? "{}";
        if (extraBody) args.push(`${extraBody}: ${pyUnion(["dict[str, object]", "_NotGiven"], pep604)} = NOT_GIVEN`);
        const bodyFieldInputs = plannedBody?.fields.map((field) => field.name) ?? [];
        const objectBranchInputs = [
          ...bodyFieldInputs.map((name) => `${name} is not NOT_GIVEN`),
          ...(extraBody ? [`${extraBody} is not NOT_GIVEN`] : []),
        ];
        const objectBranchSelected = objectBranchInputs.length ? objectBranchInputs.join(" or ") : "False";
        if (bodySelector) {
          if (!op.stream) {
            args.push(`${bodySelector}: ${pyUnion(["dict[str, object]", ...(bodySchema.nullable ? ["JsonNull"] : []), "_NotGiven"], pep604)} = NOT_GIVEN`);
          }
          if (bodySchema.nullable) {
            setup.push(`        if ${bodySelector} is JSON_NULL:`);
            setup.push(`            if ${objectBranchSelected}: raise ValueError("body cannot be combined with body fields or extra_body")`);
            setup.push(`            ${bodyBag} = JSON_NULL`);
            setup.push(`        elif ${bodySelector} is not NOT_GIVEN:`);
          } else {
            setup.push(`        if ${bodySelector} is not NOT_GIVEN:`);
          }
          setup.push(`            if ${objectBranchSelected}: raise ValueError("body cannot be combined with body fields or extra_body")`);
          setup.push(`            if not isinstance(${bodySelector}, dict): raise TypeError("body must be a dict${bodySchema.nullable ? ", JSON_NULL" : ""}, or NOT_GIVEN")`);
          setup.push(`            ${bodyBag} = dict(${bodySelector})`);
        }
        const bodyPresent = "_body_present";
        const bodyPresenceInputs = [
          ...objectBranchInputs,
          ...(bodySelector ? [`${bodySelector} is not NOT_GIVEN`] : []),
        ];
        setup.push(`        ${bodyPresent} = ${bodyPresenceInputs.length ? bodyPresenceInputs.join(" or ") : "False"}`);
        // Presence is the only client-side body gate, mirroring the TypeScript signature that
        // makes a required body a compile error. A partial body (a PATCH with one nullable
        // field) is sent as given, because HTTP and the TypeScript surface accept it.
        const requiredObjectFields = plannedBody?.fields.filter((field) => field.required) ?? [];
        if (!optionalBody && requiredObjectFields.length) {
          setup.push(`        if not ${bodyPresent}: raise TypeError("body is required")`);
        }
        callArgs.push(optionalBody
          ? `${bodyBag} if ${bodyPresent} else NOT_GIVEN`
          : bodyBag);
      } else {
        args.push(`body: ${pyBodyType(op, alias)}${pyBodyDefault(op)}`);
        callArgs.push("body");
      }
    }
    if (!args.includes("*")) args.push("*");
    const query = bag("query", op.queryParams, inputs.query, (param) => pyType(param.schema, typeAliases, false, pep604));
    if (query) callArgs.push(query);
    const semanticHeaders = op.headerParams.filter((param) => param.name.toLowerCase() !== IDEMPOTENCY_HEADER);
    const headers = bag("headers", semanticHeaders, inputs.headers, (param) => pyType(param.schema, typeAliases, false, pep604));
    if (headers) callArgs.push(headers);
    else if (op.headerParams.length) callArgs.push("None");
    const cookies = bag("cookies", op.cookieParams, inputs.cookies, (param) => pyType(param.schema, typeAliases, false, pep604));
    if (cookies) callArgs.push(cookies);
    // A spec-required Idempotency-Key stays required on the typed surface: the
    // control parameter replaces the header input, so it inherits its requiredness.
    const idempotencyRequired = op.headerParams.some((param) => param.required && param.name.toLowerCase() === IDEMPOTENCY_HEADER);
    args.push(
      `max_retries: ${opt("int")} = None`,
      `timeout: ${opt("float")} = None`,
      idempotencyRequired ? "idempotency_key: str" : `idempotency_key: ${opt("str")} = None`,
      ...(op.stream ? [`last_event_id: ${opt("str")} = None`] : []),
    );
    callArgs.push("max_retries", "timeout", "idempotency_key", ...(op.stream ? ["last_event_id"] : []));
    return { args, callArgs, setup };
  };

  const pyRawApiDefs = [false, true].map((asyncMode) => {
    const apiClass = asyncMode ? "AsyncRawAPI" : "RawAPI";
    const clientType = asyncMode ? `Async${className}` : className;
    const members = api.resources.flatMap((resource) => resource.operations.map((op) => {
      const alias = aliasName(aliasesMap, resource, op);
      const raw = planFor(resource, op).raw.py;
      const queryType = op.queryParams.length ? pyWireQueryType(op, alias) : undefined;
      const pathNames = sanitize
        ? uniqueParamNames(op.pathParams, pyIdent, PY_OPERATION_CONTROL_NAMES)
        : uniqueParamNames(op.pathParams, (name) => name, PY_OPERATION_CONTROL_NAMES);
      const args = [
        "self",
        ...op.pathParams.map((param, index) => `${pathNames[index] ?? param.name}: ${pyType(param.schema, typeAliases, false, pep604)}`),
        ...(op.body ? [`body: ${pyBodyType(op, alias)}${pyBodyDefault(op)}`] : []),
        ...(queryType ? [`query: ${opt(queryType)} = None`] : []),
        ...(op.headerParams.length ? [`headers: ${opt("dict[str, object]")} = None`] : []),
        ...(op.cookieParams.length ? [`cookies: ${opt("dict[str, object]")} = None`] : []),
        `max_retries: ${opt("int")} = None`,
        `timeout: ${opt("float")} = None`,
        `idempotency_key: ${opt("str")} = None`,
        ...(op.stream ? [`last_event_id: ${opt("str")} = None`] : []),
      ];
      const names = [
        ...pathNames,
        ...(op.body ? ["body"] : []),
        ...(op.queryParams.length ? ["query"] : []),
        ...(op.headerParams.length ? ["headers"] : []),
        ...(op.cookieParams.length ? ["cookies"] : []),
        "max_retries", "timeout", "idempotency_key",
        ...(op.stream ? ["last_event_id"] : []),
      ];
      const ret = op.stream ? "list[object]" : pyType(op.success, typeAliases, false, pep604, false, undefined, pyHoist(op, alias, "Response"));
      return `    ${asyncMode ? "async " : ""}def ${raw}(${args.join(", ")}) -> ${ret}:
${pyDoc(op, resolved.fullDocs, lockDocsFor(op, lock, resolved), pythonWireDocParameters(api, op, pathNames))}        return ${asyncMode ? "await " : ""}self._client.${raw}(${names.join(", ")})`;
    }));
    return `class ${apiClass}:
    """Exact operation-level compatibility surface."""
    def __init__(self, client: ${clientType}) -> None:
        self._client = client

${members.join("\n\n")}`;
  });

  const pyNamespacePlans = surfacePlan.namespaces ?? [];
  const pyNamespaceByResource = new Map(pyNamespacePlans.map((row) => [row.py.resource, row]));
  const pyNamespaceByTs = new Map(pyNamespacePlans.map((row) => [row.ts.resource, row]));
  const pyHolderNamespaces = pyNamespacePlans.filter((row) => !row.hasOperations);
  const pyChildProperties = (ns: string, asyncMode: boolean): string[] =>
    (pyNamespaceByResource.get(pyIdent(ns))?.children ?? []).flatMap((child) => {
      const row = pyNamespaceByTs.get(child);
      if (!row) return [];
      const cls = asyncMode ? row.py.asyncResourceClass : row.py.resourceClass;
      return [`    @property
    def ${row.py.accessor}(self) -> "${cls}":
        """\`${row.path.join(".")}\` operations."""
        return self._client.${row.py.resource}`];
    });
  const pyResourceDefs = pyGroups.flatMap(([ns, rows]) => [false, true].map((asyncMode) => {
    const firstPlan = planFor(rows[0]!.resource, rows[0]!.op);
    const resourceClass = asyncMode ? firstPlan.semantic.py.asyncResourceClass : firstPlan.semantic.py.resourceClass;
    const clientType = asyncMode ? `Async${className}` : className;
    const members = rows.map(({ resource, op }) => {
      const planned = planFor(resource, op);
      const alias = aliasName(aliasesMap, resource, op);
      const contract = pySemanticContract(resource, op, alias);
      const model = responseModels.get(opKey(resource, op));
      const rawReturn = op.stream ? "list[object]" : pyType(op.success, typeAliases, false, pep604, false, undefined, pyHoist(op, alias, "Response"));
      const modelType = model
        ? model.array
          ? `list[${model.itemNullable ? opt(model.name) : model.name}]`
          : model.name
        : undefined;
      // Honest annotation: the decoded body comes back by default, the model only with validation on.
      const returnType = model && modelType ? pyUnion([rawReturn, model.nullable ? opt(modelType) : modelType], pep604) : rawReturn;
      const invoke = `self._client.raw.${planned.raw.py}(${contract.callArgs.join(", ")})`;
      const call = asyncMode ? `await ${invoke}` : invoke;
      const setup = contract.setup.length ? `${contract.setup.join("\n")}\n` : "";
      const validated = model?.array
        ? `[${model.itemNullable ? `None if item is None else ` : ""}${model.name}.model_validate(item, strict=self._client._strict_response_validation) for item in data]`
        : `${model?.name}.model_validate(data, strict=self._client._strict_response_validation)`;
      // With validation off, hand back the raw decoded body exactly like the
      // TypeScript surface: no lax Pydantic coercion, no foreign exception
      // type. Models materialize only when the caller opted into validation,
      // and a strict parse failure surfaces as the kit's own ValidationError.
      const modelReturn = `        try:
            return ${validated}
        except _PydanticValidationError as error:
            raise ValidationError("$", "$: response does not match the declared schema") from error`;
      const body = model
        ? `${setup}        data = ${call}\n${model.nullable ? "        if data is None:\n            return None\n" : ""}        if not self._client._validate and not self._client._strict_response_validation:\n            return data\n${modelReturn}`
        : `${setup}        return ${call}`;
      return `    ${asyncMode ? "async " : ""}def ${planned.semantic.py.method}(${contract.args.join(", ")}) -> ${returnType}:
${pyDoc(op, resolved.fullDocs, lockDocsFor(op, lock, resolved), pythonSemanticDocParameters(api, op, planned.semantic.py.inputs))}${body}`;
    });
    const lists = rows.filter(({ op }) => isPageable(op, api.schemas));
    const single = lists.length === 1;
    const usedPagers = new Set<string>();
    for (const list of lists) {
      const alias = aliasName(aliasesMap, list.resource, list.op);
      const primary = uniqueIdent(nsPagerName("py", alias, single), usedPagers);
      const rawPrimary = pagerMethodId(list.op, "py", sanitize, ids, list.resource.name, "primary");
      const bodyObject = list.op.pagination?.location === "body" ? asObject(list.op.body ?? { kind: "any" }, api.schemas) : undefined;
      const bodyType = list.op.body ? pyWireBodyType(list.op, alias) : "dict[str, object]";
      const queryType = list.op.queryParams.length ? pyWireQueryType(list.op, alias) : undefined;
      const bodyRequired = Boolean(bodyObject?.required.length);
      const queryRequired = list.op.queryParams.some((param) => param.required);
      const bodyArg = bodyRequired || queryRequired ? `body: ${bodyType}` : `body: ${opt(bodyType)} = None`;
      const queryArg = queryType
        ? (queryRequired ? `query: ${queryType}` : `query: ${opt(queryType)} = None`)
        : undefined;
      const controls = `max_retries: ${opt("int")} = None, timeout: ${opt("float")} = None`;
      const args = list.op.pagination?.location === "body"
        ? (queryArg ? `${bodyArg}, ${queryArg}, *, ${controls}` : `${bodyArg}, *, ${controls}`)
        : `${queryArg ?? `query: ${opt("dict[str, object]")} = None`}, *, ${controls}`;
      const names = list.op.pagination?.location === "body"
        ? `body${list.op.queryParams.length ? ", query=query" : ""}, max_retries=max_retries, timeout=timeout`
        : "query, max_retries=max_retries, timeout=timeout";
      const item = pyListItemType(list.op, api, typeAliases, pep604, pyHoist(list.op, alias, "Response"));
      members.push(`    def ${primary}(self, ${args}) -> ${asyncMode ? `AsyncIterator[${item}]` : `Iterator[${item}]`}:
        """Iterate through every item returned by this resource."""
        return self._client.${rawPrimary}(${names})`);
      if (single) {
        const rawDeprecated = pagerMethodId(list.op, "py", sanitize, ids, list.resource.name, "deprecated");
        members.push(`    ${asyncMode ? "async " : ""}def ${PAGER_DEPRECATED.py}(self, ${args}) -> list[${item}]:
        """Collect every item from the generated paginator."""
        return ${asyncMode ? "await " : ""}self._client.${rawDeprecated}(${names})`);
      }
    }
    const streams = rows.filter(({ op }) => op.stream);
    if (streams.length === 1 && streams[0]) {
      const streamRow = streams[0];
      const helper = pyStreamIds.get(streamRow.op)!;
      const streamAlias = aliasName(aliasesMap, streamRow.resource, streamRow.op);
      const contract = pySemanticContract(streamRow.resource, streamRow.op, streamAlias);
      const setup = contract.setup.length ? `${contract.setup.join("\n")}\n` : "";
      members.push(`    def stream(${contract.args.join(", ")}) -> ${asyncMode ? "_AsyncSseStream" : "_SseStream"}:
        """Open the Server-Sent Events stream for this resource."""
${setup}        return self._client.${helper.stream}(${contract.callArgs.join(", ")})`);
      members.push(`    def iterate(${contract.args.join(", ")}) -> ${asyncMode ? "AsyncIterator[object]" : "Iterator[object]"}:
        """Iterate decoded events for this resource."""
${setup}        return self._client.${helper.iterate}(${contract.callArgs.join(", ")})`);
    }
    members.push(...pyChildProperties(ns, asyncMode));
    return `class ${resourceClass}:
    """Typed operations for this API resource."""

    def __init__(self, client: ${clientType}) -> None:
        self._client = client

${members.join("\n\n")}`;
  })).concat(pyHolderNamespaces.flatMap((holder) => [false, true].map((asyncMode) => `class ${asyncMode ? holder.py.asyncResourceClass : holder.py.resourceClass}:
    """Namespace for \`${holder.path.join(".")}\` resources."""

    def __init__(self, client: ${asyncMode ? `Async${className}` : className}) -> None:
        self._client = client

${pyChildProperties(holder.py.resource, asyncMode).join("\n\n")}`)));

  const pyWithRawApiDefs = [false, true].map((asyncMode) => {
    const apiClass = asyncMode ? "_AsyncWithRawRawAPI" : "_WithRawRawAPI";
    const wrappedType = asyncMode ? "AsyncRawAPI" : "RawAPI";
    const members = api.resources.flatMap((resource) => resource.operations.map((op) => {
      const alias = aliasName(aliasesMap, resource, op);
      const raw = planFor(resource, op).raw.py;
      const queryType = op.queryParams.length ? pyWireQueryType(op, alias) : undefined;
      const pathNames = sanitize
        ? uniqueParamNames(op.pathParams, pyIdent, PY_OPERATION_CONTROL_NAMES)
        : uniqueParamNames(op.pathParams, (name) => name, PY_OPERATION_CONTROL_NAMES);
      const args = [
        "self",
        ...op.pathParams.map((param, index) => `${pathNames[index] ?? param.name}: ${pyType(param.schema, typeAliases, false, pep604)}`),
        ...(op.body ? [`body: ${pyBodyType(op, alias)}${pyBodyDefault(op)}`] : []),
        ...(queryType ? [`query: ${opt(queryType)} = None`] : []),
        ...(op.headerParams.length ? [`headers: ${opt("dict[str, object]")} = None`] : []),
        ...(op.cookieParams.length ? [`cookies: ${opt("dict[str, object]")} = None`] : []),
        `max_retries: ${opt("int")} = None`,
        `timeout: ${opt("float")} = None`,
        `idempotency_key: ${opt("str")} = None`,
        ...(op.stream ? [`last_event_id: ${opt("str")} = None`] : []),
      ];
      const names = [
        ...pathNames,
        ...(op.body ? ["body"] : []),
        ...(op.queryParams.length ? ["query"] : []),
        ...(op.headerParams.length ? ["headers"] : []),
        ...(op.cookieParams.length ? ["cookies"] : []),
        "max_retries", "timeout", "idempotency_key",
        ...(op.stream ? ["last_event_id"] : []),
      ];
      const resultType = op.stream ? "list[object]" : pyType(op.success, typeAliases, false, pep604, false, undefined, pyHoist(op, alias, "Response"));
      return `    ${asyncMode ? "async " : ""}def ${raw}(${args.join(", ")}) -> ApiResponse[${resultType}]:
${pyDoc(op, resolved.fullDocs, lockDocsFor(op, lock, resolved), pythonWireDocParameters(api, op, pathNames))}        token = _CAPTURED_RESPONSE.set(None)
        try:
            data = ${asyncMode ? "await " : ""}self._wrapped.${raw}(${names.join(", ")})
            return _captured_with_data(data)
        finally:
            _CAPTURED_RESPONSE.reset(token)`;
    }));
    return `class ${apiClass}:
    """Operation-level results paired with their underlying HTTP response."""

    def __init__(self, wrapped: ${wrappedType}) -> None:
        self._wrapped = wrapped

${members.join("\n\n")}`;
  });

  const pyWithRawResourceDefs = pyGroups.flatMap(([_ns, rows]) => [false, true].map((asyncMode) => {
    const firstPlan = planFor(rows[0]!.resource, rows[0]!.op);
    const resourceClass = asyncMode ? firstPlan.semantic.py.asyncResourceClass : firstPlan.semantic.py.resourceClass;
    const wrapperClass = `_WithRaw${resourceClass}`;
    const members = rows.map(({ resource, op }) => {
      const alias = aliasName(aliasesMap, resource, op);
      const planned = planFor(resource, op);
      const contract = pySemanticContract(resource, op, alias);
      const model = responseModels.get(opKey(resource, op));
      const rawReturn = op.stream ? "list[object]" : pyType(op.success, typeAliases, false, pep604, false, undefined, pyHoist(op, alias, "Response"));
      const modelType = model
        ? model.array
          ? `list[${model.itemNullable ? opt(model.name) : model.name}]`
          : model.name
        : undefined;
      const resultType = model && modelType ? (model.nullable ? opt(modelType) : modelType) : rawReturn;
      const publicNames = contract.args.slice(1).filter((arg) => arg !== "*").map((arg) => (arg.split(":", 1)[0] ?? "").trim());
      const positional = publicNames.slice(0, op.pathParams.length);
      const keyword = publicNames.slice(op.pathParams.length).map((name) => `${name}=${name}`);
      return `    ${asyncMode ? "async " : ""}def ${planned.semantic.py.method}(${contract.args.join(", ")}) -> ApiResponse[${resultType}]:
${pyDoc(op, resolved.fullDocs, lockDocsFor(op, lock, resolved), pythonSemanticDocParameters(api, op, planned.semantic.py.inputs))}        token = _CAPTURED_RESPONSE.set(None)
        try:
            data = ${asyncMode ? "await " : ""}self._wrapped.${planned.semantic.py.method}(${[...positional, ...keyword].join(", ")})
            return _captured_with_data(data)
        finally:
            _CAPTURED_RESPONSE.reset(token)`;
    });
    return `class ${wrapperClass}:
    """Operation results paired with their underlying HTTP response."""

    def __init__(self, wrapped: ${resourceClass}) -> None:
        self._wrapped = wrapped

${members.join("\n\n")}`;
  }));

  const pyWithRawContainer = (asyncMode: boolean) => {
    const cls = asyncMode ? "_AsyncWithRawResponse" : "_WithRawResponse";
    const clientType = asyncMode ? `Async${className}` : className;
    const rawWrapper = asyncMode ? "_AsyncWithRawRawAPI" : "_WithRawRawAPI";
    const aliases = pyGroups.map(([ns, rows]) => {
      const planned = planFor(rows[0]!.resource, rows[0]!.op);
      const resourceClass = asyncMode ? planned.semantic.py.asyncResourceClass : planned.semantic.py.resourceClass;
      return `        self.${pyIdent(ns)}: _WithRaw${resourceClass} = _WithRaw${resourceClass}(client.${pyIdent(ns)})`;
    });
    return `class ${cls}:
    """Raw-response accessors for one generated client."""

    def __init__(self, client: ${clientType}) -> None:
        self.raw: ${rawWrapper} = ${rawWrapper}(client.raw)
${aliases.join("\n")}`;
  };

  const pyAliases = (asyncMode: boolean) => pyGroups.map(([ns, rows]) => {
    const planned = planFor(rows[0]!.resource, rows[0]!.op);
    const cls = asyncMode ? planned.semantic.py.asyncResourceClass : planned.semantic.py.resourceClass;
    const compatibility = rows.map(({ resource, op }) => `        # semantic compatibility: ${aliasName(aliasesMap, resource, op)}=self.${planFor(resource, op).raw.py}`);
    return `        self.${pyIdent(ns)}: ${cls} = ${cls}(self)\n${compatibility.join("\n")}`;
  }).concat(pyHolderNamespaces.map((holder) => {
    const cls = asyncMode ? holder.py.asyncResourceClass : holder.py.resourceClass;
    return `        self.${holder.py.resource}: ${cls} = ${cls}(self)`;
  }));

  // Hoisted shapes come after the component types. Nothing here is order sensitive: a
  // class body annotation is a string, and the functional form quotes what it names.
  const hoisted = [...reg.types.values()];
  const types = `${schemaTypes}${hoisted.length ? `${hoisted.join("\n\n")}\n\n` : ""}${pyModelDefs.length ? `${pyModelDefs.join("\n\n")}\n\n` : ""}`;
  const resourceTypes = pyGroups.flatMap(([_ns, rows]) => {
    const planned = planFor(rows[0]!.resource, rows[0]!.op);
    return [planned.semantic.py.resourceClass, planned.semantic.py.asyncResourceClass];
  }).concat(pyHolderNamespaces.flatMap((holder) => [holder.py.resourceClass, holder.py.asyncResourceClass]));
  const asyncClassName = `Async${className}`;
  const publicNames = [...new Set([
    "NOT_GIVEN", "JsonNull", "JSON_NULL", "BearerAuth", "ApiKeyAuth", "BasicAuth", "ApiResponse",
    "AuthCredential", "AuthProvider", "AsyncAuthProvider", "AuthConfig", "AsyncAuthConfig", "RetryContext",
    "Backoff", "AsyncBackoff", "Sleep", "AsyncSleep", "Upload",
    ...typeAliases.values(), ...reg.types.keys(), ...[...responseModels.values()].map((model) => model.name),
    ...(pyValidationTables ? ["ValidationError"] : []),
    "ApiError", "AuthenticationError", "ForbiddenError", "RateLimitError", "BadRequestError",
    "UnprocessableEntityError", "TimeoutError", "RequestAbortedError", "ApiConnectionError", "AuthProviderError",
    "ResponseDecodeError", "InternalServerError", "NotFoundError", "ConflictError", "GraphqlError",
    "RawAPI", "AsyncRawAPI", className, asyncClassName, ...resourceTypes,
  ])].sort();
  const extras = ["Any", "AsyncIterator", "Awaitable", "Callable", "Generic", "Iterator", "Mapping", "TypeVar", "Union"];
  if (!pep604) extras.push("Optional");
  if (types.includes("Literal[")) extras.push("Literal");
  const typing = types.includes("TypedDict")
    ? `from typing import ${extras.join(", ")}

from typing_extensions import NotRequired, TypedDict`
    : `from typing import ${extras.join(", ")}

from typing_extensions import TypedDict`;
  return `from __future__ import annotations

# This package ships a sync client and an async client. Sync is the default import.
import asyncio
import base64
import inspect
import json
import math
import os
import random
import secrets
import socket
import time
from contextvars import ContextVar
from email.utils import parsedate_to_datetime
from typing import NamedTuple
from urllib.parse import parse_qsl, quote as _urlquote, urlencode, urljoin, urlsplit, urlunsplit
import httpx
${typing}
from pydantic import BaseModel as _BaseModel, ConfigDict as _ConfigDict, Field as _Field, ValidationError as _PydanticValidationError, field_validator as _field_validator

__doc__ = "Generated HTTP client. Sync is the default import. ${asyncClassName} is the async client. Both share these types."
__all__ = ${JSON.stringify(publicNames, null, 4)}

class _NotGiven:
    """Sentinel type for an omitted optional request value."""

    __slots__ = ()


NOT_GIVEN = _NotGiven()

class JsonNull:
    """Explicit JSON null request body. Distinct from an omitted body."""
    __slots__ = ()


JSON_NULL = JsonNull()


class BearerAuth(NamedTuple):
    """Bearer credential supplied to a declared authentication scheme."""

    token: str
    kind: str = "bearer"


class ApiKeyAuth(NamedTuple):
    """API key credential supplied to a declared authentication scheme."""

    value: str
    kind: str = "apiKey"


class BasicAuth(NamedTuple):
    """Basic authentication credential."""

    username: str
    password: str = ""
    kind: str = "basic"


_ResponseT = TypeVar("_ResponseT")


class ApiResponse(tuple[_ResponseT, httpx.Response, ${opt("str")}], Generic[_ResponseT]):
    """Call-scoped result. The default SDK methods continue to return data directly."""
    __slots__ = ()

    def __new__(cls, data: _ResponseT, response: httpx.Response, request_id: ${opt("str")} = None) -> ApiResponse[_ResponseT]:
        return tuple.__new__(cls, (data, response, request_id))

    @property
    def data(self) -> _ResponseT:
        return self[0]

    @property
    def response(self) -> httpx.Response:
        return self[1]

    @property
    def request_id(self) -> ${opt("str")}:
        return self[2]


AuthCredential = Union[BearerAuth, ApiKeyAuth, BasicAuth]
AuthProvider = Union[AuthCredential, Callable[[], AuthCredential]]
AsyncAuthProvider = Union[AuthCredential, Callable[[], Union[AuthCredential, Awaitable[AuthCredential]]]]
AuthConfig = Union[AuthProvider, Mapping[str, AuthProvider]]
AsyncAuthConfig = Union[AsyncAuthProvider, Mapping[str, AsyncAuthProvider]]


class RetryContext(TypedDict, total=False):
    """Inputs supplied to a caller-provided retry backoff function."""

    attempt: int
    response: httpx.Response
    error: object
    retry_after: float


Backoff = Callable[[RetryContext], float]
AsyncBackoff = Callable[[RetryContext], Union[float, Awaitable[float]]]
Sleep = Callable[[float], None]
AsyncSleep = Callable[[float], Union[None, Awaitable[None]]]


_CAPTURED_RESPONSE: ContextVar[${opt("ApiResponse[Any]")}] = ContextVar("lockstep_captured_response", default=None)
_AUTH_SCHEMES = ${JSON.stringify(compiledAuthSchemes, null, 2)}
_LEGACY_AUTH_SCHEME = ${JSON.stringify(legacyAuthScheme)}

def _path_seg(value: object) -> str:
    return _urlquote(str(value), safe="-_.!~*'()")


_SENSITIVE_HEADER_NAMES = set(${JSON.stringify(credentialNames(api).headers)})
_SENSITIVE_QUERY_NAMES = set(${JSON.stringify(credentialNames(api).query)})


def _credential_like(name: object) -> bool:
    compact = str(name).lower().replace("-", "").replace("_", "")
    return compact == "password" or compact == "privatekey" or compact.endswith("secret") or compact.endswith("key") or "token" in compact or "credential" in compact or compact.endswith("signature")


def _body_credential_like(name: object) -> bool:
    compact = str(name).lower().replace("-", "").replace("_", "")
    return _credential_like(name) or compact == "password" or compact.endswith("secret") or compact == "privatekey"


def _redact_headers(headers: object) -> dict[str, str]:
    items = headers.items() if hasattr(headers, "items") else []
    return {
        str(key): "[REDACTED]" if str(key).lower() in _SENSITIVE_HEADER_NAMES or _credential_like(key) else str(value)
        for key, value in items
    }


def _redact_url(url: str, path_template: str = "") -> str:
    parsed = urlsplit(url)
    path = parsed.path
    if path_template:
        actual = path.split("/")
        template = path_template.split("/")
        start = len(actual) - len(template)
        for index, segment in enumerate(template):
            if segment.startswith("{") and segment.endswith("}") and _credential_like(segment[1:-1]):
                actual_index = start + index
                if actual_index >= 0:
                    actual[actual_index] = "%5BREDACTED%5D"
        path = "/".join(actual)
    query = [
        (key, "[REDACTED]" if key.lower() in _SENSITIVE_QUERY_NAMES or _credential_like(key) else value)
        for key, value in parse_qsl(parsed.query, keep_blank_values=True)
    ]
    return urlunsplit((parsed.scheme, parsed.netloc, path, urlencode(query, doseq=True), parsed.fragment))


${types}class Upload:
    """A binary multipart part with explicit wire metadata."""
    def __init__(self, data: bytes, filename: str, content_type: str = "application/octet-stream") -> None:
        self.data: bytes = bytes(data)
        self.filename: str = filename
        self.content_type: str = content_type


def _redact_body(value: object, seen=None) -> object:
    if isinstance(value, (Upload, bytes, bytearray, memoryview)):
        if isinstance(value, Upload):
            return {"data": "[BINARY]", "filename": value.filename, "content_type": value.content_type}
        return "[BINARY]"
    if not isinstance(value, (dict, list, tuple)):
        return value
    seen = set() if seen is None else seen
    marker = id(value)
    if marker in seen:
        return "[CIRCULAR]"
    seen.add(marker)
    if isinstance(value, dict):
        return {
            key: "[REDACTED]" if _body_credential_like(key) else _redact_body(item, seen)
            for key, item in value.items()
        }
    return [_redact_body(item, seen) for item in value]


def _form_pairs(body):
    """Flatten a form/multipart body to wire pairs (style=form, explode=true), mirroring the TS client."""
    out = []

    def walk(prefix, value):
        if value is None:
            return
        if isinstance(value, (list, tuple)):
            for item in value:
                walk(prefix, item)
        elif isinstance(value, dict):
            for key, inner in value.items():
                walk(f"{prefix}[{key}]" if prefix else str(key), inner)
        else:
            out.append((prefix, str(value)))

    if isinstance(body, dict):
        for key, value in body.items():
            walk(str(key), value)
    return out


def _multipart_pairs(body):
    """Flatten multipart values while preserving Upload and raw byte values."""
    out = []

    def walk(prefix, value):
        if value is None:
            return
        if isinstance(value, (Upload, bytes, bytearray, memoryview)):
            out.append((prefix, value))
        elif isinstance(value, (list, tuple)):
            for item in value:
                walk(prefix, item)
        elif isinstance(value, dict):
            for key, inner in value.items():
                walk(f"{prefix}[{key}]" if prefix else str(key), inner)
        else:
            out.append((prefix, str(value)))

    if isinstance(body, dict):
        for key, value in body.items():
            walk(str(key), value)
    return out


def _multipart_boundary(pairs):
    """Choose a runtime boundary that cannot occur in any part payload."""
    payloads = []
    for _, value in pairs:
        if isinstance(value, Upload):
            payloads.append(value.data)
        elif isinstance(value, (bytes, bytearray, memoryview)):
            payloads.append(bytes(value))
        else:
            payloads.append(str(value).encode())
    while True:
        boundary = "----lockstep-" + secrets.token_hex(16)
        marker = boundary.encode()
        if all(marker not in payload for payload in payloads):
            return boundary


def _safe_multipart_metadata(value, label):
    text = str(value)
    if "\\r" in text or "\\n" in text:
        raise ValueError(f"multipart {label} must not contain CR or LF")
    return text.replace('"', "%22")


${stream
    ? `def _sse_value(payload: str) -> object:
    try:
        return json.loads(payload)
    except Exception:
        return payload


def _sse_frames(lines, on_id):
    data = []
    event_id = None
    for raw in lines:
        line = raw.decode() if isinstance(raw, (bytes, bytearray)) else raw
        line = line.rstrip("\\r\\n")
        if line == "":
            payload = "\\n".join(data)
            data = []
            if payload and payload != "[DONE]":
                # Committed at dispatch, as EventSource does, so a resume asks for what comes after.
                if event_id is not None:
                    on_id(event_id)
                yield _sse_value(payload)
            event_id = None
        elif line.startswith("data:"):
            value = line[5:]
            data.append(value[1:] if value.startswith(" ") else value)
        elif line.startswith("id:"):
            event_id = line[3:].strip()
    payload = "\\n".join(data)
    if payload and payload != "[DONE]":
        if event_id is not None:
            on_id(event_id)
        yield _sse_value(payload)


async def _asse_frames(lines, on_id):
    data = []
    event_id = None
    async for raw in lines:
        line = raw.decode() if isinstance(raw, (bytes, bytearray)) else raw
        line = line.rstrip("\\r\\n")
        if line == "":
            payload = "\\n".join(data)
            data = []
            if payload and payload != "[DONE]":
                if event_id is not None:
                    on_id(event_id)
                yield _sse_value(payload)
            event_id = None
        elif line.startswith("data:"):
            value = line[5:]
            data.append(value[1:] if value.startswith(" ") else value)
        elif line.startswith("id:"):
            event_id = line[3:].strip()
    payload = "\\n".join(data)
    if payload and payload != "[DONE]":
        if event_id is not None:
            on_id(event_id)
        yield _sse_value(payload)


def _parse_sse(text: str) -> list[object]:
    return list(_sse_frames(text.splitlines(), lambda _event_id: None))



class _SseStream:
    def __init__(self, open_response, on_id) -> None:
        self._open_response = open_response
        self._on_id = on_id
        self._response = None
        self._events = None
        self.last_event_id = None

    def _record_id(self, event_id: str) -> None:
        self.last_event_id = event_id
        self._on_id(event_id)

    def __enter__(self):
        self._response = self._open_response()
        self._events = _sse_frames(self._response.iter_lines(), self._record_id)
        return self

    def __iter__(self):
        if self._events is None:
            raise RuntimeError("use stream inside with")
        return self

    def __next__(self):
        if self._events is None:
            raise RuntimeError("use stream inside with")
        try:
            return next(self._events)
        except httpx.TimeoutException as cause:
            self.close()
            raise TimeoutError(cause) from cause
        except httpx.TransportError as cause:
            self.close()
            raise ApiConnectionError(cause) from cause

    def close(self) -> None:
        response, self._response = self._response, None
        self._events = None
        if response is not None:
            response.close()

    def __exit__(self, exc_type, exc, traceback) -> None:
        self.close()


class _AsyncSseStream:
    def __init__(self, open_response, on_id) -> None:
        self._open_response = open_response
        self._on_id = on_id
        self._response = None
        self._events = None
        self.last_event_id = None

    def _record_id(self, event_id: str) -> None:
        self.last_event_id = event_id
        self._on_id(event_id)

    async def __aenter__(self):
        response = await self._open_response()
        self._response = response
        self._events = _asse_frames(response.aiter_lines(), self._record_id)
        return self

    def __aiter__(self):
        return self

    async def __anext__(self):
        if self._events is None:
            raise RuntimeError("use stream inside async with")
        try:
            return await self._events.__anext__()
        except asyncio.CancelledError:
            await self.aclose()
            raise
        except httpx.TimeoutException as cause:
            await self.aclose()
            raise TimeoutError(cause) from cause
        except httpx.TransportError as cause:
            await self.aclose()
            raise ApiConnectionError(cause) from cause

    async def aclose(self) -> None:
        events, self._events = self._events, None
        response, self._response = self._response, None
        if events is not None:
            await events.aclose()
        if response is not None:
            await response.aclose()

    async def __aexit__(self, exc_type, exc, traceback) -> None:
        await self.aclose()


`
    : ""}_BuiltinTimeoutError = TimeoutError


${pyGqlDocs}def _error_code(body: object) -> ${opt("str")}:
    if not isinstance(body, dict):
        return None
    nested = body.get("error") if isinstance(body.get("error"), dict) else body
    value = nested.get("code") if isinstance(nested, dict) else None
    return value if isinstance(value, str) else None


def _error_param(body: object) -> ${opt("str")}:
    if not isinstance(body, dict):
        return None
    nested = body.get("error") if isinstance(body.get("error"), dict) else body
    value = nested.get("param") if isinstance(nested, dict) else None
    return value if isinstance(value, str) else None


def _retry_after_ms(headers: object) -> ${opt("float")}:
    get = getattr(headers, "get", None)
    if not callable(get):
        return None
    raw_ms = get("Retry-After-Ms")
    if raw_ms is None:
        raw_ms = get("retry-after-ms")
    if raw_ms is not None:
        try:
            value = float(raw_ms)
            if math.isfinite(value) and value >= 0:
                return value
        except (TypeError, ValueError):
            pass
    raw = get("Retry-After")
    if raw is None:
        raw = get("retry-after")
    if raw is None:
        return None
    try:
        seconds = float(raw)
        return seconds * 1000.0 if math.isfinite(seconds) and seconds >= 0 else None
    except (TypeError, ValueError):
        try:
            return max(0.0, (parsedate_to_datetime(str(raw)).timestamp() - time.time()) * 1000.0)
        except (TypeError, ValueError, OverflowError):
            return None


${pyValidationHelper}class ApiError(RuntimeError):
    """Base error raised for an API or transport failure."""

    def __init__(self, status: int, body: object = None, request_id: ${opt("str")} = None, headers: ${opt("dict[str, str]")} = None, code: ${opt("str")} = None, type: ${opt("str")} = None, cause: object = None) -> None:
        self.status: int = status
        self.body: object = _redact_body(body)
        self.request_id: ${opt("str")} = request_id
        self.headers: dict[str, str] = _redact_headers(headers or {})
        self.code: ${opt("str")} = code if code is not None else _error_code(body)
        self.type: ${opt("str")} = type
        self.__cause__: ${opt("BaseException")}
        if cause is not None:
            self.__cause__ = cause if isinstance(cause, BaseException) else RuntimeError(str(cause))
        super().__init__(f"{status}" + (f" {request_id}" if request_id else ""))


class AuthenticationError(ApiError):
    """The server rejected the supplied authentication."""

    def __init__(self, status: int, body: object = None, request_id: ${opt("str")} = None, headers: ${opt("dict[str, str]")} = None) -> None:
        super().__init__(status, body, request_id, headers, _error_code(body), "authentication_error")


class ForbiddenError(ApiError):
    """The authenticated caller lacks permission."""

    def __init__(self, status: int, body: object = None, request_id: ${opt("str")} = None, headers: ${opt("dict[str, str]")} = None) -> None:
        super().__init__(status, body, request_id, headers, _error_code(body), "permission_error")


class RateLimitError(ApiError):
    """The server rate limited the request."""

    def __init__(self, status: int, body: object = None, request_id: ${opt("str")} = None, headers: ${opt("dict[str, str]")} = None, retry_after: ${opt("float")} = None) -> None:
        super().__init__(status, body, request_id, headers, _error_code(body), "rate_limit_error")
        self.retry_after: ${opt("float")} = retry_after if retry_after is not None else _retry_after_ms(headers or {})


class BadRequestError(ApiError):
    """The server rejected the request as invalid."""

    def __init__(self, status: int, body: object = None, request_id: ${opt("str")} = None, headers: ${opt("dict[str, str]")} = None) -> None:
        super().__init__(status, body, request_id, headers, _error_code(body), "invalid_request")
        self.param: ${opt("str")} = _error_param(body)


class UnprocessableEntityError(BadRequestError):
    """The request was well formed but could not be processed."""

    def __init__(self, status: int, body: object = None, request_id: ${opt("str")} = None, headers: ${opt("dict[str, str]")} = None) -> None:
        super().__init__(status, body, request_id, headers)
        self.type: ${opt("str")} = "unprocessable_entity"


class TimeoutError(ApiError):
    """The request exceeded its configured timeout."""

    def __init__(self, cause: object = None) -> None:
        super().__init__(0, {"error": "timeout"}, None, None, None, "timeout", cause)
        self.aborted: bool = False


class RequestAbortedError(ApiError):
    """The caller cancelled or aborted the request."""

    def __init__(self, cause: object = None) -> None:
        super().__init__(0, {"error": "request aborted"}, None, None, None, "request_aborted", cause)
        self.aborted: bool = True


class ApiConnectionError(ApiError):
    """The transport could not complete the request."""

    def __init__(self, cause: object = None) -> None:
        super().__init__(0, {"error": "connection failed"}, None, None, None, "connection_error", cause)


class AuthProviderError(ApiError):
    """A caller-provided authentication provider failed."""

    def __init__(self, message: str, cause: object = None) -> None:
        super().__init__(0, {"error": message}, None, None, None, "auth_provider_error", cause)


class ResponseDecodeError(ApiError):
    """A successful response could not be decoded as declared."""

    def __init__(self, status: int, headers: object, request_id: ${opt("str")} = None, cause: object = None) -> None:
        super().__init__(status, {"error": "invalid response body"}, request_id, dict(headers.items()) if hasattr(headers, "items") else {}, None, "response_decode_error", cause)


class InternalServerError(ApiError):
    """The server returned an internal failure."""

    def __init__(self, status: int, body: object = None, request_id: ${opt("str")} = None, headers: ${opt("dict[str, str]")} = None) -> None:
        super().__init__(status, body, request_id, headers, _error_code(body), "server_error")


class NotFoundError(ApiError):
    """The requested resource was not found."""

    def __init__(self, status: int, body: object = None, request_id: ${opt("str")} = None, headers: ${opt("dict[str, str]")} = None) -> None:
        super().__init__(status, body, request_id, headers, _error_code(body), "not_found")


class ConflictError(ApiError):
    """The request conflicted with current server state."""

    def __init__(self, status: int, body: object = None, request_id: ${opt("str")} = None, headers: ${opt("dict[str, str]")} = None) -> None:
        super().__init__(status, body, request_id, headers, _error_code(body), "conflict")


class GraphqlError(ApiError):
    """A GraphQL response carried errors or omitted the selected field."""

    def __init__(self, status: int, errors: object = None, partial_data: object = None, request_id: ${opt("str")} = None, headers: ${opt("dict[str, str]")} = None) -> None:
        super().__init__(status, {"errors": errors}, request_id, headers, None, "graphql_error")
        self.errors: object = _redact_body(errors)
        self.partial_data: object = _redact_body(partial_data)


def _graphql_unwrap(payload: object, field: str, last_response: object) -> object:
    """A GraphQL error or missing selected field fails and preserves partial data."""
    data = payload.get("data") if isinstance(payload, dict) else None
    errors = payload.get("errors") if isinstance(payload, dict) else None
    status = int(last_response.get("status", 200)) if isinstance(last_response, dict) else 200
    request_id = last_response.get("request_id") if isinstance(last_response, dict) else None
    headers = last_response.get("headers", {}) if isinstance(last_response, dict) else {}
    if errors:
        if isinstance(last_response, dict):
            last_response["graphql_errors"] = _redact_body(errors)
        raise GraphqlError(status, errors, data, request_id, headers)
    if not isinstance(data, dict) or field not in data:
        raise GraphqlError(status, [{"message": f'GraphQL response carried neither data for "{field}" nor an error'}], data, request_id, headers)
    return data[field]


def _error_from_status(status: int, body: object = None, request_id: ${opt("str")} = None, headers: object = None) -> ApiError:
    hdrs = dict(headers.items()) if headers is not None and hasattr(headers, "items") else {}
    if status == 401:
        return AuthenticationError(status, body, request_id, hdrs)
    if status == 403:
        return ForbiddenError(status, body, request_id, hdrs)
    if status == 429:
        return RateLimitError(status, body, request_id, hdrs)
    if status == 400:
        return BadRequestError(status, body, request_id, hdrs)
    if status == 422:
        return UnprocessableEntityError(status, body, request_id, hdrs)
    if status == 404:
        return NotFoundError(status, body, request_id, hdrs)
    if status == 409:
        return ConflictError(status, body, request_id, hdrs)
    if status >= 500:
        return InternalServerError(status, body, request_id, hdrs)
    return ApiError(status, body, request_id, hdrs)


def _cursor_value(holder: dict, keys: list) -> object:
    for key in keys:
        value = holder.get(key)
        if isinstance(value, str) and value:
            return value
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return value
    return None


def _has_more_next(page: object, rows: list, by_last_id: bool) -> object:
    """The continuation of a has_more page with no cursor field: the last row's id, or a
    last_id beside the rows. Raises rather than ending the walk with rows left behind."""
    if not isinstance(page, dict) or (page.get("has_more") is not True and page.get("hasMore") is not True):
        return None
    if by_last_id:
        last = rows[-1] if rows else None
        row_id = last.get("id") if isinstance(last, dict) else None
        if (isinstance(row_id, str) and row_id) or (isinstance(row_id, (int, float)) and not isinstance(row_id, bool)):
            return row_id
        for key in ("last_id", "lastId"):
            value = page.get(key)
            if isinstance(value, str) and value:
                return value
        raise RuntimeError("pagination: the page says has_more but carries no cursor and its last row has no id to continue after")
    raise RuntimeError("pagination: the page says has_more but carries no cursor to continue with")


def _loose_cursor(page: dict) -> object:
    """Read the next cursor from the one shared list of names and envelopes."""
    top = _cursor_value(page, ${JSON.stringify(CURSOR_KEYS)})
    if top is not None:
        return top
    # A nested next is a cursor. A top-level next is usually a link.
    for envelope in ${JSON.stringify(CURSOR_ENVELOPES)}:
        holder = page if not envelope else page.get(envelope)
        if not isinstance(holder, dict):
            continue
        block = holder.get("pagination")
        if not isinstance(block, dict):
            continue
        nested = _cursor_value(block, ${JSON.stringify(NESTED_CURSOR_KEYS)})
        if nested is not None:
            return nested
    return None


def _wire_origin(parts) -> tuple:
    """URL.origin, which the TypeScript pager compares: host casing and a default port carry no meaning."""
    default = {"http": 80, "https": 443}.get(parts.scheme.lower())
    return (parts.scheme.lower(), (parts.hostname or "").lower(), parts.port or default)


def _continuation_query(next_value: object, base_url: str, path: str, current_query: dict) -> object:
    if not isinstance(next_value, str) or not next_value:
        return None
    lower = next_value.lower()
    if not (lower.startswith("http://") or lower.startswith("https://") or next_value.startswith(("/", "?", "./", "../")) or "?" in next_value or "/" in next_value):
        return None
    root = base_url[:-1] if base_url.endswith("/") else base_url
    expected_url = root + (path if path.startswith("/") else "/" + path)
    current_url = expected_url + (("?" + urlencode(current_query, doseq=True)) if current_query else "")
    expected = urlsplit(expected_url)
    linked = urlsplit(urljoin(current_url, next_value))
    if (_wire_origin(linked), linked.path) != (_wire_origin(expected), expected.path):
        return None
    out = {}
    for key, value in parse_qsl(linked.query, keep_blank_values=True):
        if key not in out:
            out[key] = value
        elif isinstance(out[key], list):
            out[key].append(value)
        else:
            out[key] = [out[key], value]
    return out


def _loose_rows(page: object, strict: bool = False) -> list:
    """Rows for an undeclared itemsPath: the same keys the harness reads."""
    if isinstance(page, list):
        return page
    if not isinstance(page, dict):
        return []
    for key in ${JSON.stringify(LOOSE_ROW_KEYS)}:
        rows = page.get(key)
        if isinstance(rows, list):
            return rows
    # One array-valued field outside the error/meta envelope keys is unambiguously the rows.
    skip = ${JSON.stringify([...ENVELOPE_SKIP])}
    arrays = [value for key, value in page.items() if key not in skip and isinstance(value, list)]
    if len(arrays) == 1:
        return arrays[0]
    # A paginated page whose rows cannot be located must not read as an empty API.
    if strict:
        raise RuntimeError("cannot locate rows in page; keys were [" + ", ".join(page.keys()) + "]")
    return []


def _pagination_page_key(rows: list) -> str:
    """Canonical row content used to reject a replayed page before yielding it twice."""
    return json.dumps(rows, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _retry_delay(attempt: int, headers: object) -> float:
    retry_after_ms = _retry_after_ms(headers)
    if retry_after_ms is not None:
        return min(60.0, retry_after_ms / 1000.0)
    base = min(1.0 * (2 ** attempt), 8.0)
    jitter = random.random() * 0.2 * base
    return max(0.0, base - jitter)


def _is_credential(value: object) -> bool:
    if isinstance(value, (BearerAuth, ApiKeyAuth, BasicAuth)):
        return True
    return isinstance(value, dict) and value.get("kind") in ("bearer", "apiKey", "basic")


def _origin(url: str) -> tuple:
    """Effective HTTP origin: scheme and host case-insensitive, default ports explicit.
    http://API.example.com:80 and http://api.example.com are the same origin."""
    parts = urlsplit(url)
    scheme = (parts.scheme or "").lower()
    try:
        port = parts.port
    except ValueError:
        port = None
    if port is None:
        port = {"http": 80, "https": 443}.get(scheme)
    return (scheme, (parts.hostname or "").lower(), port)


def _credential_kind(value: object) -> object:
    return value.get("kind") if isinstance(value, dict) else getattr(value, "kind", None)


def _credential_value(value: object, name: str, default: object = None) -> object:
    return value.get(name, default) if isinstance(value, dict) else getattr(value, name, default)


def _legacy_credential(token: ${opt("str")}, scheme: dict) -> object:
    if not token:
        return None
    kind = scheme.get("kind")
    if kind == "basic":
        username, separator, password = token.partition(":")
        return BasicAuth(username, password if separator else "")
    if kind == "apiKey":
        return ApiKeyAuth(token)
    return BearerAuth(token)


def _provider_for(configured: object, scheme_name: str, alternative_size: int) -> object:
    if isinstance(configured, dict) and not _is_credential(configured):
        return configured.get(scheme_name)
    return configured if alternative_size == 1 else None


def _has_explicit_auth(url: str, headers: dict, scheme: dict) -> bool:
    lowered = {str(key).lower(): str(value) for key, value in headers.items()}
    kind = scheme.get("kind")
    if kind in ("bearer", "basic"):
        return "authorization" in lowered
    if kind != "apiKey" or not scheme.get("name"):
        return False
    wire_name = str(scheme.get("name"))
    if scheme.get("in") == "query":
        return any(key == wire_name for key, _value in parse_qsl(urlsplit(url).query, keep_blank_values=True))
    if scheme.get("in") == "cookie":
        return any(part.strip().startswith(wire_name + "=") for part in lowered.get("cookie", "").split(";") if part.strip())
    return wire_name.lower() in lowered


def _apply_credentials(url: str, headers: dict, resolved: list) -> tuple:
    parsed = urlsplit(url)
    query = list(parse_qsl(parsed.query, keep_blank_values=True))
    query_names = {key for key, _ in query}
    for scheme, credential in resolved:
        kind = scheme.get("kind")
        if kind == "bearer" and "authorization" not in {key.lower() for key in headers}:
            raw = str(_credential_value(credential, "token", ""))
            headers["authorization"] = raw if " " in raw else "Bearer " + raw
        elif kind == "basic" and "authorization" not in {key.lower() for key in headers}:
            raw = str(_credential_value(credential, "username", "")) + ":" + str(_credential_value(credential, "password", ""))
            headers["authorization"] = "Basic " + base64.b64encode(raw.encode()).decode()
        elif kind == "apiKey":
            wire_name = scheme.get("name")
            value = str(_credential_value(credential, "value", ""))
            if scheme.get("in") == "query" and wire_name and wire_name not in query_names:
                query.append((wire_name, value))
                query_names.add(wire_name)
            elif scheme.get("in") == "cookie" and wire_name:
                current = headers.get("cookie", "")
                present = any(part.strip().startswith(str(wire_name) + "=") for part in current.split(";") if part.strip())
                if not present:
                    headers["cookie"] = "; ".join(part for part in (current, str(wire_name) + "=" + value) if part)
            elif wire_name and str(wire_name).lower() not in {key.lower() for key in headers}:
                headers[str(wire_name).lower()] = value
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, urlencode(query, doseq=True), parsed.fragment)), headers


def _response_result(response: httpx.Response, data: _ResponseT) -> ApiResponse[_ResponseT]:
    result = ApiResponse(data=data, response=response, request_id=response.headers.get("x-request-id"))
    _CAPTURED_RESPONSE.set(result)
    return result


def _captured_with_data(data: _ResponseT) -> ApiResponse[_ResponseT]:
    captured = _CAPTURED_RESPONSE.get()
    if captured is None:
        raise RuntimeError("no response was captured for this call")
    return ApiResponse(data=data, response=captured.response, request_id=captured.request_id)


${pyRawApiDefs.join("\n\n")}


${pyResourceDefs.join("\n\n")}


${pyWithRawApiDefs.join("\n\n")}


${pyWithRawResourceDefs.join("\n\n")}


${pyWithRawContainer(false)}


${pyWithRawContainer(true)}


class ${className}:
    """Synchronous generated client for ${escapePyDoc(api.name)}."""

    def __init__(self, base_url: ${opt("str")} = None, token: ${opt("str")} = None, max_retries: ${opt("int")} = None, timeout: ${opt("float")} = None, validate: bool = False, strict_response_validation: bool = False, headers: ${opt("dict[str, str]")} = None, auth: ${opt("AuthConfig")} = None, http_client: ${opt("httpx.Client")} = None, backoff: ${opt("Backoff")} = None, sleep: ${opt("Sleep")} = None, max_elapsed_time: ${opt("float")} = None) -> None:
        if max_retries is not None and (not isinstance(max_retries, int) or isinstance(max_retries, bool) or max_retries < 0):
            raise TypeError("max_retries must be a non-negative integer")
        if timeout is not None and (not math.isfinite(timeout) or timeout <= 0):
            raise TypeError("timeout must be a positive number")
        if max_elapsed_time is not None and (not math.isfinite(max_elapsed_time) or max_elapsed_time <= 0):
            raise TypeError("max_elapsed_time must be a positive number")
        self._validate = validate
        self._strict_response_validation = strict_response_validation
        self._default_headers = headers or {}
        self.base_url: str = (base_url if base_url is not None else os.environ.get("LOCKSTEP_BASE_URL") or ${JSON.stringify(api.baseUrl)}).rstrip("/")
        self._token = os.environ.get("LOCKSTEP_TOKEN") if token is None else (token or None)
        self._auth = auth
        self._http = http_client if http_client is not None else httpx.Client(follow_redirects=False)
        self._owns_http = http_client is None
        self._closed = False
        self._backoff = backoff
        self._sleep = sleep or time.sleep
        self._max_elapsed_time = float("inf") if max_elapsed_time is None else max_elapsed_time
        self.max_retries: ${opt("int")} = max_retries
        self.timeout: float = 80.0 if timeout is None else timeout
        self.last_request: ${opt("dict[str, object]")} = None
        self.last_response: ${opt("dict[str, object]")} = None
${stream ? `        self.last_event_id: ${opt("str")} = None\n` : ""}
        self.raw: RawAPI = RawAPI(self)
${pyAliases(false).join("\n")}
        self.with_raw_response: _WithRawResponse = _WithRawResponse(self)

    def close(self) -> None:
        """Close the owned synchronous HTTP transport."""
        if self._closed:
            return
        self._closed = True
        if self._owns_http:
            self._http.close()

    def __enter__(self) -> ${className}:
        if self._closed:
            raise RuntimeError("client is closed")
        return self

    def __exit__(self, exc_type: object, exc: object, traceback: object) -> None:
        self.close()

    def _apply_auth(self, url: str, headers: dict, requirements: list) -> tuple:
        if not requirements:
            return url, headers
        # An anonymous alternative permits the call without credentials, but must not
        # discard auth the caller explicitly configured: authenticated alternatives run first.
        anonymous_allowed = False
        for alternative in requirements:
            required_schemes = alternative.get("schemes", [])
            if not required_schemes:
                anonymous_allowed = True
                continue
            resolved = []
            complete = True
            for required in required_schemes:
                scheme_name = required.get("name")
                scheme = _AUTH_SCHEMES.get(scheme_name)
                if not isinstance(scheme, dict) or scheme.get("kind") == "none":
                    complete = False
                    break
                if _has_explicit_auth(url, headers, scheme):
                    continue
                provider = _provider_for(self._auth, scheme_name, len(required_schemes))
                credential = None
                if provider is not None:
                    try:
                        credential = provider() if callable(provider) else provider
                    except BaseException as cause:
                        raise AuthProviderError("authentication provider failed", cause) from cause
                    if inspect.isawaitable(credential):
                        close = getattr(credential, "close", None)
                        if callable(close):
                            close()
                        raise AuthProviderError("async authentication provider requires the async client")
                elif scheme_name == _LEGACY_AUTH_SCHEME or len(required_schemes) == 1:
                    credential = _legacy_credential(self._token, scheme)
                if credential is None or _credential_kind(credential) != scheme.get("kind"):
                    complete = False
                    break
                resolved.append((scheme, credential))
            if complete:
                return _apply_credentials(url, headers, resolved)
        if anonymous_allowed:
            return url, headers
        raise AuthProviderError("authentication required; provide auth for one declared security alternative")

    def _send(self, method: str, url: str, data: object, headers: dict, timeout: float, stream: bool = False) -> httpx.Response:
        current_url = url
        current_method = method
        current_data = data
        auth_query_names = {str(scheme.get("name")) for scheme in _AUTH_SCHEMES.values() if scheme.get("kind") == "apiKey" and scheme.get("in") == "query" and scheme.get("name")}
        for redirects in range(6):
            request = self._http.build_request(current_method, current_url, content=current_data, headers=headers, timeout=timeout)
            response = self._http.send(request, stream=stream, follow_redirects=False)
            if response.status_code not in (301, 302, 303, 307, 308) or not response.headers.get("location"):
                return response
            if redirects == 5:
                response.close()
                raise ApiConnectionError(ValueError("too many redirects"))
            next_url = urljoin(current_url, response.headers["location"])
            if _origin(next_url) != _origin(current_url):
                response.close()
                raise ApiConnectionError(ValueError("refused cross-origin redirect from authenticated SDK request"))
            previous_query = dict(parse_qsl(urlsplit(current_url).query, keep_blank_values=True))
            next_parts = urlsplit(next_url)
            next_query = list(parse_qsl(next_parts.query, keep_blank_values=True))
            next_names = {key for key, _value in next_query}
            for name in auth_query_names:
                if name in previous_query and name not in next_names:
                    next_query.append((name, previous_query[name]))
            next_url = urlunsplit((next_parts.scheme, next_parts.netloc, next_parts.path, urlencode(next_query, doseq=True), next_parts.fragment))
            response.close()
            if response.status_code == 303 or (response.status_code in (301, 302) and current_method == "POST"):
                current_method = "GET"
                current_data = None
            current_url = next_url
        raise ApiConnectionError(ValueError("too many redirects"))

    def _wait_before_retry(self, attempt: int, response: object = None, error: object = None, started: float = 0.0) -> bool:
        retry_after = _retry_after_ms(response.headers) / 1000.0 if response is not None and _retry_after_ms(response.headers) is not None else None
        if self._backoff is not None:
            delay = self._backoff({"attempt": attempt, "response": response, "error": error, "retry_after": retry_after})
        else:
            delay = retry_after if retry_after is not None else _retry_delay(attempt, {})
        if not isinstance(delay, (int, float)) or isinstance(delay, bool) or not math.isfinite(delay) or delay < 0:
            raise TypeError("retry delay must be a non-negative finite number")
        if time.monotonic() - started + delay > self._max_elapsed_time:
            return False
        self._sleep(delay)
        return True

${stream
    ? `    def _set_last_event_id(self, event_id: str) -> None:
        self.last_event_id = event_id

    def _open_sse(self, method: str, path: str, body: ${opt("dict[str, object]")} = None, query: ${opt("dict[str, object]")} = None, retry: bool = False, extra_headers: ${opt("dict[str, object]")} = None, extra_cookies: ${opt("dict[str, object]")} = None, max_retries: ${opt("int")} = None, timeout: ${opt("float")} = None, idempotency_key: ${opt("str")} = None, last_event_id: ${opt("str")} = None, form: bool = False, multipart: bool = False, graphql_query: ${opt("str")} = None, graphql_field: ${opt("str")} = None, auth_requirements: list = None):
        """Open a Server-Sent Events response and hand back the live stream, unread."""
${pySetup('"text/event-stream"')}
        if self._closed:
            raise RuntimeError("client is closed")
        timeout_s = self.timeout if timeout is None else timeout
        last: ${opt("ApiError")} = None
        started = time.monotonic()
        for attempt in range(retries + 1):
            attempt_url, attempt_headers = self._apply_auth(url, dict(headers), auth_requirements or [])
            try:
                response = self._send(method, attempt_url, data, attempt_headers, timeout_s, stream=True)
            except httpx.TimeoutException as cause:
                last = TimeoutError(cause)
                replayable = retry or not unsafe or ${IDEMPOTENCY_HEADER_JSON} in headers
                if not replayable or attempt >= retries or not self._wait_before_retry(attempt, error=last, started=started):
                    raise last from cause
                continue
            except httpx.TransportError as cause:
                last = ApiConnectionError(cause)
                replayable = retry or not unsafe or ${IDEMPOTENCY_HEADER_JSON} in headers
                if not replayable or attempt >= retries or not self._wait_before_retry(attempt, error=last, started=started):
                    raise last from cause
                continue
            self.last_response = {"status": int(response.status_code), "headers": _redact_headers(response.headers), "request_id": response.headers.get("x-request-id")}
            if response.status_code >= 400:
                raw_error = response.read()
                response.close()
                try:
                    parsed = json.loads(raw_error.decode()) if raw_error else None
                except Exception:
                    parsed = raw_error.decode(errors="replace") if raw_error else None
                last = _error_from_status(response.status_code, parsed, response.headers.get("x-request-id"), response.headers)
                replayable = retry or not unsafe or ${IDEMPOTENCY_HEADER_JSON} in headers
                retryable_status = response.status_code in (408, 409, 429) or response.status_code >= 500
                if not replayable or not retryable_status or attempt >= retries or not self._wait_before_retry(attempt, response=response, started=started):
                    raise last
                continue
            if "text/event-stream" not in (response.headers.get("content-type") or "").lower():
                status = response.status_code
                response.close()
                raise ResponseDecodeError(status, response.headers, response.headers.get("x-request-id"), ValueError("expected text/event-stream"))
            return response
        raise last if last else ApiError(0)

`
    : ""}${pyPrepare}

    def _request(self, method: str, path: str, body: ${opt("dict[str, object]")} = None, query: ${opt("dict[str, object]")} = None, retry: bool = False, extra_headers: ${opt("dict[str, object]")} = None, extra_cookies: ${opt("dict[str, object]")} = None, max_retries: ${opt("int")} = None, timeout: ${opt("float")} = None, idempotency_key: ${opt("str")} = None, last_event_id: ${opt("str")} = None, form: bool = False, multipart: bool = False, graphql_query: ${opt("str")} = None, graphql_field: ${opt("str")} = None, accept: str = "application/json", auth_requirements: list = None) -> Any:
${pySetup("accept")}
        if self._closed:
            raise RuntimeError("client is closed")
        timeout_s = self.timeout if timeout is None else timeout
        if not math.isfinite(timeout_s) or timeout_s <= 0:
            raise TypeError("timeout must be a positive number")
        last: ${opt("ApiError")} = None
        started = time.monotonic()
        for attempt in range(retries + 1):
            attempt_url, attempt_headers = self._apply_auth(url, dict(headers), auth_requirements or [])
            self.last_request = {"method": method, "url": _redact_url(attempt_url, path), "headers": _redact_headers(attempt_headers), "body": self.last_request.get("body") if isinstance(self.last_request, dict) else None}
            try:
                response = self._send(method, attempt_url, data, attempt_headers, timeout_s)
            except httpx.TimeoutException as cause:
                last = TimeoutError(cause)
                replayable = retry or not unsafe or ${IDEMPOTENCY_HEADER_JSON} in headers
                if not replayable or attempt >= retries or not self._wait_before_retry(attempt, error=last, started=started):
                    raise last from cause
                continue
            except httpx.TransportError as cause:
                last = ApiConnectionError(cause)
                replayable = retry or not unsafe or ${IDEMPOTENCY_HEADER_JSON} in headers
                if not replayable or attempt >= retries or not self._wait_before_retry(attempt, error=last, started=started):
                    raise last from cause
                continue
            request_id = response.headers.get("x-request-id")
            self.last_response = {"status": int(response.status_code), "headers": _redact_headers(response.headers), "request_id": request_id}
            raw = response.content
            ctype = (response.headers.get("content-type") or "").lower()
            if response.status_code < 400 and accept == "text/event-stream" and "text/event-stream" not in ctype:
                raise ResponseDecodeError(response.status_code, response.headers, request_id, ValueError("expected text/event-stream"))
            parsed: object = None
            if raw:
                try:
                    if ctype and "json" not in ctype and "text/event-stream" not in ctype:
                        parsed = raw.decode()
                    elif "text/event-stream" in ctype:
                        parsed = _parse_sse(raw.decode())
                    else:
                        parsed = json.loads(raw.decode())
                except Exception as cause:
                    if response.status_code >= 400:
                        parsed = raw.decode(errors="replace")
                    else:
                        raise ResponseDecodeError(response.status_code, response.headers, request_id, cause) from cause
            else:
                parsed = {}
            if graphql_field is not None and isinstance(parsed, dict) and parsed.get("errors"):
                _graphql_unwrap(parsed, graphql_field, self.last_response)
            if response.status_code >= 400:
                last = _error_from_status(response.status_code, parsed, request_id, response.headers)
                replayable = retry or not unsafe or ${IDEMPOTENCY_HEADER_JSON} in headers
                retryable_status = response.status_code in (408, 409, 429) or response.status_code >= 500
                if not replayable or not retryable_status or attempt >= retries or not self._wait_before_retry(attempt, response=response, started=started):
                    raise last
                continue
            if graphql_field is not None:
                parsed = _graphql_unwrap(parsed, graphql_field, self.last_response)
            return _response_result(response, parsed).data
        raise last if last else ApiError(0)

${methods.join("\n\n")}

${pyListAll.join("\n\n")}

${syncStreamHelpers.join("\n\n")}


class ${asyncClassName}:
    """Asynchronous generated client for ${escapePyDoc(api.name)}."""

    def __init__(self, base_url: ${opt("str")} = None, token: ${opt("str")} = None, max_retries: ${opt("int")} = None, timeout: ${opt("float")} = None, validate: bool = False, strict_response_validation: bool = False, headers: ${opt("dict[str, str]")} = None, auth: ${opt("AsyncAuthConfig")} = None, http_client: ${opt("httpx.AsyncClient")} = None, backoff: ${opt("AsyncBackoff")} = None, sleep: ${opt("AsyncSleep")} = None, max_elapsed_time: ${opt("float")} = None) -> None:
        if max_retries is not None and (not isinstance(max_retries, int) or isinstance(max_retries, bool) or max_retries < 0):
            raise TypeError("max_retries must be a non-negative integer")
        if timeout is not None and (not math.isfinite(timeout) or timeout <= 0):
            raise TypeError("timeout must be a positive number")
        if max_elapsed_time is not None and (not math.isfinite(max_elapsed_time) or max_elapsed_time <= 0):
            raise TypeError("max_elapsed_time must be a positive number")
        self._validate = validate
        self._strict_response_validation = strict_response_validation
        self._default_headers = headers or {}
        self.base_url: str = (base_url if base_url is not None else os.environ.get("LOCKSTEP_BASE_URL") or ${JSON.stringify(api.baseUrl)}).rstrip("/")
        self._token = os.environ.get("LOCKSTEP_TOKEN") if token is None else (token or None)
        self._auth = auth
        self._http = http_client if http_client is not None else httpx.AsyncClient(follow_redirects=False)
        self._owns_http = http_client is None
        self._http_loop = None
        self._closed = False
        self._backoff = backoff
        self._sleep = sleep or asyncio.sleep
        self._max_elapsed_time = float("inf") if max_elapsed_time is None else max_elapsed_time
        self.max_retries: ${opt("int")} = max_retries
        self.timeout: float = 80.0 if timeout is None else timeout
        self.last_request: ${opt("dict[str, object]")} = None
        self.last_response: ${opt("dict[str, object]")} = None
${stream ? `        self.last_event_id: ${opt("str")} = None\n` : ""}
        self.raw: AsyncRawAPI = AsyncRawAPI(self)
${pyAliases(true).join("\n")}
        self.with_raw_response: _AsyncWithRawResponse = _AsyncWithRawResponse(self)

    async def aclose(self) -> None:
        """Close the owned asynchronous HTTP transport."""
        if self._closed:
            return
        self._closed = True
        if self._owns_http:
            if self._http_loop is None or not self._http_loop.is_closed():
                await self._http.aclose()

    async def __aenter__(self) -> ${asyncClassName}:
        if self._closed:
            raise RuntimeError("client is closed")
        return self

    async def __aexit__(self, exc_type: object, exc: object, traceback: object) -> None:
        await self.aclose()

    async def _ensure_http_client(self) -> None:
        """Keep one owned pool per event loop; injected clients remain exactly caller-owned."""
        if not self._owns_http:
            return
        loop = asyncio.get_running_loop()
        if self._http_loop is None:
            self._http_loop = loop
            return
        if self._http_loop is loop:
            return
        if not self._http_loop.is_closed():
            raise RuntimeError("async client cannot be shared across active event loops")
        try:
            await self._http.aclose()
        except RuntimeError as cause:
            # httpx marks the pool closed before an asyncio transport tries to
            # schedule its final callback on the already-closed owner loop.
            if "event loop is closed" not in str(cause).lower():
                raise
        self._http = httpx.AsyncClient(follow_redirects=False)
        self._http_loop = loop

    async def _apply_auth(self, url: str, headers: dict, requirements: list) -> tuple:
        if not requirements:
            return url, headers
        # An anonymous alternative permits the call without credentials, but must not
        # discard auth the caller explicitly configured: authenticated alternatives run first.
        anonymous_allowed = False
        for alternative in requirements:
            required_schemes = alternative.get("schemes", [])
            if not required_schemes:
                anonymous_allowed = True
                continue
            resolved = []
            complete = True
            for required in required_schemes:
                scheme_name = required.get("name")
                scheme = _AUTH_SCHEMES.get(scheme_name)
                if not isinstance(scheme, dict) or scheme.get("kind") == "none":
                    complete = False
                    break
                if _has_explicit_auth(url, headers, scheme):
                    continue
                provider = _provider_for(self._auth, scheme_name, len(required_schemes))
                credential = None
                if provider is not None:
                    try:
                        credential = provider() if callable(provider) else provider
                        if inspect.isawaitable(credential):
                            credential = await credential
                    except asyncio.CancelledError:
                        raise
                    except BaseException as cause:
                        raise AuthProviderError("authentication provider failed", cause) from cause
                elif scheme_name == _LEGACY_AUTH_SCHEME or len(required_schemes) == 1:
                    credential = _legacy_credential(self._token, scheme)
                if credential is None or _credential_kind(credential) != scheme.get("kind"):
                    complete = False
                    break
                resolved.append((scheme, credential))
            if complete:
                return _apply_credentials(url, headers, resolved)
        if anonymous_allowed:
            return url, headers
        raise AuthProviderError("authentication required; provide auth for one declared security alternative")

    async def _asend(self, method: str, url: str, data: object, headers: dict, timeout: float, stream: bool = False) -> httpx.Response:
        current_url = url
        current_method = method
        current_data = data
        auth_query_names = {str(scheme.get("name")) for scheme in _AUTH_SCHEMES.values() if scheme.get("kind") == "apiKey" and scheme.get("in") == "query" and scheme.get("name")}
        for redirects in range(6):
            request = self._http.build_request(current_method, current_url, content=current_data, headers=headers, timeout=timeout)
            response = await self._http.send(request, stream=stream, follow_redirects=False)
            if response.status_code not in (301, 302, 303, 307, 308) or not response.headers.get("location"):
                return response
            if redirects == 5:
                await response.aclose()
                raise ApiConnectionError(ValueError("too many redirects"))
            next_url = urljoin(current_url, response.headers["location"])
            if _origin(next_url) != _origin(current_url):
                await response.aclose()
                raise ApiConnectionError(ValueError("refused cross-origin redirect from authenticated SDK request"))
            previous_query = dict(parse_qsl(urlsplit(current_url).query, keep_blank_values=True))
            next_parts = urlsplit(next_url)
            next_query = list(parse_qsl(next_parts.query, keep_blank_values=True))
            next_names = {key for key, _value in next_query}
            for name in auth_query_names:
                if name in previous_query and name not in next_names:
                    next_query.append((name, previous_query[name]))
            next_url = urlunsplit((next_parts.scheme, next_parts.netloc, next_parts.path, urlencode(next_query, doseq=True), next_parts.fragment))
            await response.aclose()
            if response.status_code == 303 or (response.status_code in (301, 302) and current_method == "POST"):
                current_method = "GET"
                current_data = None
            current_url = next_url
        raise ApiConnectionError(ValueError("too many redirects"))

    async def _wait_before_retry(self, attempt: int, response: object = None, error: object = None, started: float = 0.0) -> bool:
        retry_after = _retry_after_ms(response.headers) / 1000.0 if response is not None and _retry_after_ms(response.headers) is not None else None
        if self._backoff is not None:
            delay = self._backoff({"attempt": attempt, "response": response, "error": error, "retry_after": retry_after})
            if inspect.isawaitable(delay):
                delay = await delay
        else:
            delay = retry_after if retry_after is not None else _retry_delay(attempt, {})
        if not isinstance(delay, (int, float)) or isinstance(delay, bool) or not math.isfinite(delay) or delay < 0:
            raise TypeError("retry delay must be a non-negative finite number")
        if time.monotonic() - started + delay > self._max_elapsed_time:
            return False
        try:
            waited = self._sleep(delay)
            if inspect.isawaitable(waited):
                await waited
        except asyncio.CancelledError as cause:
            raise RequestAbortedError(cause) from cause
        return True

${stream
    ? `    def _set_last_event_id(self, event_id: str) -> None:
        self.last_event_id = event_id

    async def _open_sse(self, method: str, path: str, body: ${opt("dict[str, object]")} = None, query: ${opt("dict[str, object]")} = None, retry: bool = False, extra_headers: ${opt("dict[str, object]")} = None, extra_cookies: ${opt("dict[str, object]")} = None, max_retries: ${opt("int")} = None, timeout: ${opt("float")} = None, idempotency_key: ${opt("str")} = None, last_event_id: ${opt("str")} = None, form: bool = False, multipart: bool = False, graphql_query: ${opt("str")} = None, graphql_field: ${opt("str")} = None, auth_requirements: list = None):
        """Open a Server-Sent Events response from the pooled client, unread."""
${pySetup('"text/event-stream"')}
        if self._closed:
            raise RuntimeError("client is closed")
        await self._ensure_http_client()
        timeout_s = self.timeout if timeout is None else timeout
        last: ${opt("ApiError")} = None
        started = time.monotonic()
        for attempt in range(retries + 1):
            attempt_url, attempt_headers = await self._apply_auth(url, dict(headers), auth_requirements or [])
            try:
                response = await self._asend(method, attempt_url, data, attempt_headers, timeout_s, stream=True)
            except asyncio.CancelledError as cause:
                raise RequestAbortedError(cause) from cause
            except httpx.TimeoutException as cause:
                last = TimeoutError(cause)
                replayable = retry or not unsafe or ${IDEMPOTENCY_HEADER_JSON} in headers
                if not replayable or attempt >= retries or not await self._wait_before_retry(attempt, error=last, started=started):
                    raise last from cause
                continue
            except httpx.TransportError as cause:
                last = ApiConnectionError(cause)
                replayable = retry or not unsafe or ${IDEMPOTENCY_HEADER_JSON} in headers
                if not replayable or attempt >= retries or not await self._wait_before_retry(attempt, error=last, started=started):
                    raise last from cause
                continue
            if response.status_code >= 400:
                raw_error = await response.aread()
                await response.aclose()
                try:
                    parsed = json.loads(raw_error.decode()) if raw_error else None
                except Exception:
                    parsed = raw_error.decode(errors="replace") if raw_error else None
                last = _error_from_status(response.status_code, parsed, response.headers.get("X-Request-Id"), response.headers)
                replayable = retry or not unsafe or ${IDEMPOTENCY_HEADER_JSON} in headers
                retryable_status = response.status_code in (408, 409, 429) or response.status_code >= 500
                if not replayable or not retryable_status or attempt >= retries or not await self._wait_before_retry(attempt, response=response, started=started):
                    raise last
                continue
            self.last_response = {"status": int(response.status_code), "headers": _redact_headers(response.headers), "request_id": response.headers.get("X-Request-Id")}
            if "text/event-stream" not in (response.headers.get("content-type") or "").lower():
                status = response.status_code
                await response.aclose()
                raise ResponseDecodeError(status, response.headers, response.headers.get("x-request-id"), ValueError("expected text/event-stream"))
            return response
        raise last if last else ApiError(0)

`
    : ""}${pyPrepare}

    async def _arequest(self, method: str, path: str, body: ${opt("dict[str, object]")} = None, query: ${opt("dict[str, object]")} = None, retry: bool = False, extra_headers: ${opt("dict[str, object]")} = None, extra_cookies: ${opt("dict[str, object]")} = None, max_retries: ${opt("int")} = None, timeout: ${opt("float")} = None, idempotency_key: ${opt("str")} = None, last_event_id: ${opt("str")} = None, form: bool = False, multipart: bool = False, graphql_query: ${opt("str")} = None, graphql_field: ${opt("str")} = None, accept: str = "application/json", auth_requirements: list = None) -> Any:
${pySetup("accept")}
        if self._closed:
            raise RuntimeError("client is closed")
        await self._ensure_http_client()
        timeout_s = self.timeout if timeout is None else timeout
        if not math.isfinite(timeout_s) or timeout_s <= 0:
            raise TypeError("timeout must be a positive number")
        last: ${opt("ApiError")} = None
        started = time.monotonic()
        for attempt in range(retries + 1):
            attempt_url, attempt_headers = await self._apply_auth(url, dict(headers), auth_requirements or [])
            self.last_request = {"method": method, "url": _redact_url(attempt_url, path), "headers": _redact_headers(attempt_headers), "body": self.last_request.get("body") if isinstance(self.last_request, dict) else None}
            try:
                response = await self._asend(method, attempt_url, data, attempt_headers, timeout_s)
            except asyncio.CancelledError as cause:
                raise RequestAbortedError(cause) from cause
            except httpx.TimeoutException as cause:
                last = TimeoutError(cause)
                replayable = retry or not unsafe or ${IDEMPOTENCY_HEADER_JSON} in headers
                if not replayable or attempt >= retries or not await self._wait_before_retry(attempt, error=last, started=started):
                    raise last from cause
                continue
            except httpx.TransportError as cause:
                last = ApiConnectionError(cause)
                replayable = retry or not unsafe or ${IDEMPOTENCY_HEADER_JSON} in headers
                if not replayable or attempt >= retries or not await self._wait_before_retry(attempt, error=last, started=started):
                    raise last from cause
                continue
            request_id = response.headers.get("x-request-id")
            self.last_response = {"status": int(response.status_code), "headers": _redact_headers(response.headers), "request_id": request_id}
            raw = response.content
            ctype = (response.headers.get("content-type") or "").lower()
            if response.status_code < 400 and accept == "text/event-stream" and "text/event-stream" not in ctype:
                raise ResponseDecodeError(response.status_code, response.headers, request_id, ValueError("expected text/event-stream"))
            parsed: object = None
            if raw:
                try:
                    if ctype and "json" not in ctype and "text/event-stream" not in ctype:
                        parsed = raw.decode()
                    elif "text/event-stream" in ctype:
                        parsed = _parse_sse(raw.decode())
                    else:
                        parsed = json.loads(raw.decode())
                except Exception as cause:
                    if response.status_code >= 400:
                        parsed = raw.decode(errors="replace")
                    else:
                        raise ResponseDecodeError(response.status_code, response.headers, request_id, cause) from cause
            else:
                parsed = {}
            if graphql_field is not None and isinstance(parsed, dict) and parsed.get("errors"):
                _graphql_unwrap(parsed, graphql_field, self.last_response)
            if response.status_code >= 400:
                last = _error_from_status(response.status_code, parsed, request_id, response.headers)
                replayable = retry or not unsafe or ${IDEMPOTENCY_HEADER_JSON} in headers
                retryable_status = response.status_code in (408, 409, 429) or response.status_code >= 500
                if not replayable or not retryable_status or attempt >= retries or not await self._wait_before_retry(attempt, response=response, started=started):
                    raise last
                continue
            if graphql_field is not None:
                parsed = _graphql_unwrap(parsed, graphql_field, self.last_response)
            return _response_result(response, parsed).data
        raise last if last else ApiError(0)

${asyncMethods.join("\n\n")}

${asyncListAll.join("\n\n")}

${asyncStreamHelpers.join("\n\n")}
`;
}

function cliFlags(op: Operation, schemas: Record<string, Schema>): string {
  return [
    ...op.pathParams.map((p) => `--${p.name} <${p.name}>`),
    ...op.queryParams.map((p) => `--${p.name} <${p.name}>`),
    ...op.headerParams.map((p) => `--${p.name} <${p.name}>`),
    ...op.cookieParams.map((p) => `--${p.name} <${p.name}>`),
    ...(op.body ? [op.bodyEncoding === "multipart" && schemaContainsBinary(op.body, schemas) ? "[binary upload: SDK only]" : "--body <json>"] : []),
  ].join(" ");
}

/** A CLI word is kebab-case: the SDK's `listItems` is typed `list-items`. */
export function cliWord(ident: string): string {
  return ident.split(".").map((part) => kebab(fromIdent(part)) || part).join(".");
}

/**
 * How the CLI spells each resource and command. The dispatcher's keys stay the
 * SDK's member names, so a kit that already taught `orders listItems` keeps
 * working; the kebab spelling is what help, completion and docs show, and both
 * are accepted. A kebab word that would shadow another name is not used.
 */
export interface CliSpelling {
  resource(ns: string): string;
  verb(ns: string, verb: string): string;
  /** kebab resource to dispatcher key. */
  readonly resourceAliases: Record<string, string>;
  /** dispatcher resource key, then kebab command to dispatcher verb. */
  readonly verbAliases: Record<string, Record<string, string>>;
}

function aliasTable(names: readonly string[]): Map<string, string> {
  const taken = new Set(names);
  const byKebab = new Map<string, string[]>();
  for (const name of new Set(names)) {
    const word = cliWord(name);
    if (word === name || taken.has(word)) continue;
    byKebab.set(word, [...(byKebab.get(word) ?? []), name]);
  }
  const shown = new Map<string, string>();
  for (const [word, owners] of byKebab) if (owners.length === 1) shown.set(owners[0]!, word);
  return shown;
}

export function cliSpelling(api: ApiIR, aliasesMap: Map<string, string>, naming?: NamingOverlay): CliSpelling {
  const groups = groupSurfaceEntries(api, "js", naming);
  const resources = aliasTable(groups.map(([ns]) => ns));
  const verbs = new Map<string, Map<string, string>>();
  for (const [ns, rows] of groups) verbs.set(ns, aliasTable(rows.map(({ resource, op }) => aliasName(aliasesMap, resource, op))));
  const invert = (table: Map<string, string>) => Object.fromEntries([...table].map(([name, word]) => [word, name]));
  return {
    resource: (ns) => resources.get(ns) ?? ns,
    verb: (ns, verb) => verbs.get(ns)?.get(verb) ?? verb,
    resourceAliases: invert(resources),
    verbAliases: Object.fromEntries([...verbs].filter(([, table]) => table.size > 0).map(([ns, table]) => [ns, invert(table)])),
  };
}

function cliResourceHelp(namespace: string, rows: Array<{ resource: Resource; op: Operation }>, aliasesMap: Map<string, string>, schemas: Record<string, Schema>, spelling: CliSpelling): string {
  const ns = spelling.resource(namespace);
  const shown = (resource: Resource, op: Operation) => spelling.verb(namespace, aliasName(aliasesMap, resource, op));
  const lines = [ns, ""];
  for (const { resource, op } of rows) {
    const verb = shown(resource, op);
    const flags = cliFlags(op, schemas);
    lines.push(`  ${verb}${flags ? ` ${flags}` : ""}`);
  }
  const list = rows.find(({ op }) => op.kind === "list");
  const get = rows.find(({ op }) => op.kind === "get" && op.pathParams[0]);
  lines.push("", "Examples");
  if (list) lines.push(`  ${ns} ${shown(list.resource, list.op)} --json`);
  if (get && get.op.pathParams[0]) {
    lines.push(`  ${ns} ${shown(get.resource, get.op)} --${get.op.pathParams[0].name} ID --json`);
  }
  const first = rows[0];
  if (!list && !get && first) {
    lines.push(`  ${ns} ${shown(first.resource, first.op)} --json`);
  }
  return lines.join("\n");
}

function cliRootHelp(api: ApiIR, aliasesMap: Map<string, string>, naming: NamingOverlay | undefined, spelling: CliSpelling): string {
  const lines = [
    `${api.name} CLI`,
    "",
    "Usage",
    "  <resource> <command> [flags] [--json|--jsonl]",
    "  <resource> --help",
    "  completion <bash|zsh|fish|powershell>",
    "",
    "Env",
    `  LOCKSTEP_BASE_URL${authOf(api).kind === "none" ? "" : "  LOCKSTEP_TOKEN"}`,
    "",
    "Exit",
    "  0 ok",
    "  1 API error",
    "  2 usage",
    "",
    "Resources",
  ];
  for (const [ns, rows] of groupSurfaceEntries(api, "js", naming)) {
    const verbs = [...new Set(rows.map(({ resource, op }) => spelling.verb(ns, aliasName(aliasesMap, resource, op))))];
    lines.push(`  ${spelling.resource(ns).padEnd(16)} ${verbs.join(", ")}`);
  }
  return lines.join("\n");
}

/** A path param declared as a number or a boolean cannot be handed over as the raw flag string. */
const CLI_COERCERS = { integer: "cliInteger", number: "cliNumber", boolean: "cliBoolean", string: "" } as const;

function generateCli(api: ApiIR, sanitize: boolean, naming?: NamingOverlay): string {
  const className = clientClassName(api);
  const ids = methodIds(api, "js", sanitize, naming);
  const aliasesMap = resourceAliasMaps(api, "js", sanitize, ids, naming);
  const spelling = cliSpelling(api, aliasesMap, naming);
  const commands = api.resources.flatMap((resource) =>
    resource.operations.map((op) => {
      const verb = aliasName(aliasesMap, resource, op);
      return {
        resource: surfaceNs(op, "js", naming, resource.name),
        verb,
        id: methodId(op, "js", sanitize, ids, resource.name),
        pathParams: op.pathParams.map((p) => {
          const resolved = resolveSchema(p.schema, api.schemas);
          const enumValues = resolved.kind === "string" && resolved.enum?.length ? resolved.enum : undefined;
          return { name: p.name, kind: scalarKind(p.schema, api.schemas), enumValues };
        }),
        queryParams: op.queryParams.map((p) => p.name),
        headerParams: op.headerParams.map((p) => p.name),
        cookieParams: op.cookieParams.map((p) => p.name),
        hasBody: Boolean(op.body),
        bodyRequired: op.bodyRequired,
        binaryBody: Boolean(op.body && op.bodyEncoding === "multipart" && schemaContainsBinary(op.body, api.schemas)),
      };
    }),
  );
  const resourceHelp = Object.fromEntries(
    groupSurfaceEntries(api, "js", naming).map(([namespace, rows]) => [
      namespace,
      cliResourceHelp(namespace, rows, aliasesMap, api.schemas, spelling),
    ]),
  );
  const rootHelp = cliRootHelp(api, aliasesMap, naming, spelling);

  const switchCases = commands.map((cmd) => {
    const args = cmd.pathParams
      .map((p) =>
        p.enumValues
          ? `cliEnum(${JSON.stringify(p.name)}, flags[${JSON.stringify(p.name)}], ${JSON.stringify(p.enumValues)} as const)`
          : p.kind === "string"
            ? `flags[${JSON.stringify(p.name)}]`
            : `${CLI_COERCERS[p.kind]}(${JSON.stringify(p.name)}, flags[${JSON.stringify(p.name)}])`,
      )
      .join(", ");
    const body = cmd.hasBody
      ? `${args ? ", " : ""}${cmd.bodyRequired ? "JSON.parse(String(flags.body ?? \"{}\"))" : "flags.body === undefined ? undefined : JSON.parse(flags.body)"}`
      : "";
    const query = cmd.queryParams.length
      ? `${args || cmd.hasBody ? ", " : ""}Object.fromEntries(${JSON.stringify(cmd.queryParams)}.map((name) => [name, flags[name]]).filter(([, value]) => value !== undefined && value !== ""))`
      : "";
    const headers = cmd.headerParams.length
      ? `${args || cmd.hasBody || cmd.queryParams.length ? ", " : ""}Object.fromEntries(${JSON.stringify(cmd.headerParams)}.map((name) => [name, flags[name]]).filter(([, value]) => value !== undefined && value !== ""))`
      : "";
    const cookies = cmd.cookieParams.length
      ? `${args || cmd.hasBody || cmd.queryParams.length || cmd.headerParams.length ? ", " : ""}Object.fromEntries(${JSON.stringify(cmd.cookieParams)}.map((name) => [name, flags[name]]).filter(([, value]) => value !== undefined && value !== ""))`
      : "";
    return `  if (verb === ${JSON.stringify(cmd.verb)}) {
${cmd.binaryBody ? "      process.stderr.write(\"binary multipart uploads are not accepted as JSON; use the TypeScript or Python SDK\\n\");\n      process.exit(2);\n" : ""}
      const result = await client.${cmd.id}(${args}${body}${query}${headers}${cookies});
      print(result, jsonl, json);
      return true;
    }`;
  });

  // One runner per resource keeps every emitted function small: a single flat
  // dispatch on a large spec grows past what tsc will flow-analyze (TS2563),
  // which then degrades inference elsewhere in the file.
  const runnerName = new Map<string, string>();
  commands.forEach((cmd) => {
    if (!runnerName.has(cmd.resource)) runnerName.set(cmd.resource, `run_${runnerName.size}`);
  });
  const runnerBodies = new Map<string, string[]>();
  commands.forEach((cmd, index) => {
    const list = runnerBodies.get(cmd.resource) ?? [];
    list.push(switchCases[index] ?? "");
    runnerBodies.set(cmd.resource, list);
  });
  const runnerFns = [...runnerBodies.entries()].map(
    ([resource, cases]) => `async function ${runnerName.get(resource)}(verb: string, flags: Record<string, string>, json: boolean, jsonl: boolean, client: ${className}): Promise<boolean> {
${cases.join("\n")}
  return false;
}`,
  );
  const runnerMap = `const RESOURCE_RUNNERS: Record<string, (verb: string, flags: Record<string, string>, json: boolean, jsonl: boolean, client: ${className}) => Promise<boolean>> = {
${[...runnerName.entries()].map(([resource, fn]) => `  ${JSON.stringify(resource)}: ${fn},`).join("\n")}
};`;

  const usedKinds = new Set(commands.flatMap((cmd) => cmd.pathParams.map((p) => p.kind)));
  const cliCoercionHelpers = [
    usedKinds.has("integer") ? `function cliInteger(name: string, value: string | undefined): number {
  const parsed = Number(value);
  if (value === undefined || value.trim() === "" || !Number.isInteger(parsed)) {
    process.stderr.write(\`--\${name} must be an integer\\n\`);
    process.exit(2);
  }
  return parsed;
}` : "",
    usedKinds.has("number") ? `function cliNumber(name: string, value: string | undefined): number {
  const parsed = Number(value);
  if (value === undefined || value.trim() === "" || !Number.isFinite(parsed)) {
    process.stderr.write(\`--\${name} must be a number\\n\`);
    process.exit(2);
  }
  return parsed;
}` : "",
    usedKinds.has("boolean") ? `function cliBoolean(name: string, value: string | undefined): boolean {
  if (value === undefined) {
    process.stderr.write(\`--\${name} must be true or false\\n\`);
    process.exit(2);
  }
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  process.stderr.write(\`--\${name} must be true or false\\n\`);
  process.exit(2);
}` : "",
    commands.some((cmd) => cmd.pathParams.some((p) => p.enumValues)) ? `function cliEnum<T extends string>(name: string, value: string | undefined, allowed: readonly T[]): T {
  if (value === undefined || !(allowed as readonly string[]).includes(value)) {
    process.stderr.write(\`--\${name} must be one of \${allowed.join(", ")}\\n\`);
    process.exit(2);
  }
  return value as T;
}` : "",
  ].filter(Boolean).map((block) => `${block}\n\n`).join("");

  return `#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ${className} } from "./sdk.ts";

${cliCoercionHelpers}function print(value: unknown, jsonl: boolean, compact: boolean) {
  if (jsonl) {
    const rows = Array.isArray(value) ? value : value && typeof value === "object" ? (value as { data?: unknown[]; items?: unknown[] }).data ?? (value as { items?: unknown[] }).items : undefined;
    if (Array.isArray(rows)) {
      for (const item of rows) process.stdout.write(JSON.stringify(item) + "\\n");
      return;
    }
  }
  // A success with no body prints nothing, the way a shell command that succeeds quietly does.
  if (value === undefined) return;
  process.stdout.write(JSON.stringify(value, null, compact ? undefined : 2) + "\\n");
}

function parseArgs(argv: string[]) {
  const flags: Record<string, string> = {};
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json" || arg === "--jsonl" || arg === "--help" || arg === "-h") continue;
    if (arg?.startsWith("--")) {
      flags[arg.slice(2)] = argv[i + 1] ?? "";
      i += 1;
      continue;
    }
    if (arg) rest.push(arg);
  }
  return { flags, rest, json: argv.includes("--json"), jsonl: argv.includes("--jsonl"), help: argv.includes("--help") || argv.includes("-h") };
}

const RESOURCE_HELP: Record<string, string> = ${JSON.stringify(resourceHelp, null, 2)};
const ROOT_HELP = ${JSON.stringify(rootHelp)};
const COMPLETION: Record<string, string[]> = ${JSON.stringify(Object.fromEntries(
    [...new Set(commands.map((command) => command.resource))].map((resource) => [
      spelling.resource(resource),
      commands.filter((command) => command.resource === resource).map((command) => spelling.verb(resource, command.verb)),
    ]),
  ))};
// Kebab spellings of the SDK's member names. Both spellings run the same command.
const RESOURCE_ALIASES: Record<string, string> = ${JSON.stringify(spelling.resourceAliases)};
const VERB_ALIASES: Record<string, Record<string, string>> = ${JSON.stringify(spelling.verbAliases)};
const BIN = ${JSON.stringify(asciiName(api.name).split(" ").filter(Boolean).join("-").toLowerCase() || "lockstep")};

function writeCompletion(shell: string) {
  const resources = Object.keys(COMPLETION);
  const resourceWords = resources.join(" ");
  if (shell === "bash") {
    const cases = resources.map((name) => \`      \${name}) COMPREPLY=($(compgen -W "\${(COMPLETION[name] ?? []).join(" ")}" -- "$cur"));;\`).join("\\n");
    process.stdout.write(\`_\${BIN}() {
  local cur prev
  cur=\\\${COMP_WORDS[COMP_CWORD]}
  prev=\\\${COMP_WORDS[COMP_CWORD-1]}
  if [ \\\$COMP_CWORD -eq 1 ]; then
    COMPREPLY=($(compgen -W "\${resourceWords} completion" -- "$cur"))
  elif [ \\\$COMP_CWORD -eq 2 ]; then
    case "$prev" in
\${cases}
    esac
  fi
}
complete -F _\${BIN} \${BIN}
\`);
    return;
  }
  if (shell === "zsh") {
    const cases = resources.map((name) => \`        \${name}) _values verb \${(COMPLETION[name] ?? []).join(" ")} ;;\`).join("\\n");
    process.stdout.write(\`#compdef \${BIN}
_\${BIN}() {
  _arguments '1:resource:(\${resourceWords})' '2:verb:->verbs'
  case \$state in
    verbs)
      case \$words[2] in
\${cases}
      esac
      ;;
  esac
}
\`);
    return;
  }
  if (shell === "fish") {
    const lines = [\`complete -c \${BIN} -n "__fish_use_subcommand" -a "\${resourceWords}"\`];
    for (const name of resources) {
      lines.push(\`complete -c \${BIN} -n "__fish_seen_subcommand_from \${name}" -a "\${(COMPLETION[name] ?? []).join(" ")}"\`);
    }
    process.stdout.write(lines.join("\\n") + "\\n");
    return;
  }
  if (shell === "powershell") {
    process.stdout.write(\`Register-ArgumentCompleter -Native -CommandName \${BIN} -ScriptBlock {
  param(\$wordToComplete, \$commandAst, \$cursorPosition)
  @('\${resources.join("', '")}') | Where-Object { \$_ -like "\$wordToComplete*" }
}
\`);
    return;
  }
  process.stderr.write("usage: completion <bash|zsh|fish|powershell>\\n");
  process.exit(2);
}

${runnerFns.join("\n\n")}

${runnerMap}

export async function main(argv: string[] = process.argv.slice(2)) {
  const { flags, rest, json, jsonl, help } = parseArgs(argv);
  const [typedResource, typedVerb] = rest;
  const resource = typedResource !== undefined && Object.hasOwn(RESOURCE_ALIASES, typedResource) ? RESOURCE_ALIASES[typedResource] : typedResource;
  const verbs = resource !== undefined && Object.hasOwn(VERB_ALIASES, resource) ? VERB_ALIASES[resource] : undefined;
  const verb = typedVerb !== undefined && verbs && Object.hasOwn(verbs, typedVerb) ? verbs[typedVerb] : typedVerb;
  if (resource === "completion") {
    writeCompletion(verb ?? "");
    return;
  }
  if (help && resource && RESOURCE_HELP[resource]) {
    process.stdout.write(RESOURCE_HELP[resource] + "\\n");
    process.exit(0);
  }
  if (help || !resource) {
    process.stdout.write(ROOT_HELP + "\\n");
    process.exit(help ? 0 : 2);
  }
  if (!verb) {
    process.stdout.write((RESOURCE_HELP[resource] ?? ROOT_HELP) + "\\n");
    process.exit(2);
  }
  const client = new ${className}({
    baseUrl: process.env.LOCKSTEP_BASE_URL ?? ${JSON.stringify(api.baseUrl)},
    token: flags.token || process.env.LOCKSTEP_TOKEN,
  });
  const runner = Object.hasOwn(RESOURCE_RUNNERS, resource) ? RESOURCE_RUNNERS[resource] : undefined;
  if (runner && (await runner(verb, flags, json, jsonl, client))) return;
  process.stderr.write(\`unknown command: \${typedResource} \${typedVerb}\\n\`);
  process.exit(2);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  main().catch((error) => {
    const err = error as { status?: number; message?: string };
    process.stderr.write(JSON.stringify({ error: err.message ?? String(error), status: err.status }) + "\\n");
    process.exit(1);
  });
}
`;
}

/** The method each operation gets on the Go client. Go still names by operationId. */
export function goMethodNames(api: ApiIR): Map<Operation, string> {
  // Two operationIds can sanitize to one Go identifier (delete-webhook and
  // delete_webhook); Go rejects the duplicate method, so ids are deduped here.
  const usedGoIds = new Set(GO_CLIENT_MEMBERS);
  const out = new Map<Operation, string>();
  for (const resource of api.resources) {
    for (const op of resource.operations) {
      out.set(op, uniqueIdent(reserveClientMember(goIdent(op.id), GO_CLIENT_MEMBERS), usedGoIds));
    }
  }
  return out;
}

function generateGoSdk(api: ApiIR): string {
  const className = clientClassName(api);
  const goNames = goMethodNames(api);
  const methods = api.resources.flatMap((resource) =>
    resource.operations.map((op) => {
      const id = goNames.get(op) ?? goIdent(op.id);
      const params = op.pathParams.map((p) => `${goIdent(p.name)} string`).join(", ");
      const extra: string[] = [];
      if (op.body) extra.push("body any");
      const args = [params, ...extra].filter(Boolean).join(", ");
      let path = op.path;
      for (const param of op.pathParams) {
        path = path.replace(`{${param.name}}`, `" + url.PathEscape(${goIdent(param.name)}) + "`);
      }
      const bodyArg = op.body ? "body" : "nil";
      // The constants that select this operation on the wire (AWS Action, a
      // beta twin's ?beta=true, X-Amz-Target) are sent here as in TS and Python;
      // without them two methods would send one request.
      const dispatch = dispatchParams(op);
      const query = new URLSearchParams(Object.entries(dispatch.query).sort(([a], [b]) => a.localeCompare(b))).toString();
      const headerArgs = Object.entries(dispatch.headers)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, value]) => `, [2]string{${JSON.stringify(name)}, ${JSON.stringify(value)}}`)
        .join("");
      return `func (c *${className}) ${id}(${args}) (any, error) {
	return c.request(${JSON.stringify(op.method.toUpperCase())}, "${path}${query ? `?${query}` : ""}", ${bodyArg}, ${JSON.stringify(op.bodyEncoding === "form" || op.bodyEncoding === "multipart" ? op.bodyEncoding : "")}${headerArgs})
}`;
    }),
  );

  const auth = authOf(api);
  const needsB64 = auth.kind === "basic";
  return `package lockstep

import (
	"bytes"${needsB64 ? `\n	"encoding/base64"` : ""}
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
)

type ${className} struct {
	BaseURL string
	Token   string
	HTTP    *http.Client
}

// formPairs flattens a form/multipart body to wire pairs (style=form, explode=true), keys sorted for a deterministic wire.
func formPairs(body any) [][2]string {
	out := [][2]string{}
	var walk func(prefix string, value any)
	walk = func(prefix string, value any) {
		if value == nil {
			return
		}
		switch v := value.(type) {
		case []any:
			for _, item := range v {
				walk(prefix, item)
			}
		case map[string]any:
			keys := make([]string, 0, len(v))
			for k := range v {
				keys = append(keys, k)
			}
			sort.Strings(keys)
			for _, k := range keys {
				key := k
				if prefix != "" {
					key = prefix + "[" + k + "]"
				}
				walk(key, v[k])
			}
		default:
			out = append(out, [2]string{prefix, fmt.Sprint(v)})
		}
	}
	if m, ok := body.(map[string]any); ok {
		keys := make([]string, 0, len(m))
		for k := range m {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			walk(k, m[k])
		}
	}
	return out
}

func (c *${className}) request(method, path string, body any, enc string, headers ...[2]string) (any, error) {
	client := c.HTTP
	if client == nil {
		client = http.DefaultClient
	}
	var reader io.Reader
	contentType := ""
	if body != nil {
		switch enc {
		case "form":
			vals := url.Values{}
			for _, p := range formPairs(body) {
				vals.Add(p[0], p[1])
			}
			reader = strings.NewReader(vals.Encode())
			contentType = "application/x-www-form-urlencoded"
		case "multipart":
			// text parts only; a binary file (format: binary) is stringified, not streamed.
			boundary := "----lockstepFormBoundary7MA4YWxkTrZu0gW"
			var mb strings.Builder
			for _, p := range formPairs(body) {
				mb.WriteString("--" + boundary + "\\r\\n")
				mb.WriteString("Content-Disposition: form-data; name=\\"" + p[0] + "\\"\\r\\n\\r\\n")
				mb.WriteString(p[1] + "\\r\\n")
			}
			mb.WriteString("--" + boundary + "--\\r\\n")
			reader = strings.NewReader(mb.String())
			contentType = "multipart/form-data; boundary=" + boundary
		default:
			raw, err := json.Marshal(body)
			if err != nil {
				return nil, err
			}
			reader = bytes.NewReader(raw)
			contentType = "application/json"
		}
	}
	req, err := http.NewRequest(method, strings.TrimRight(c.BaseURL, "/")+path, reader)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "lockstep-generated/0.1")
	for _, h := range headers {
		req.Header.Set(h[0], h[1])
	}
${goApplyAuth(api)}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		return nil, fmt.Errorf("%s %s failed: %d", method, path, res.StatusCode)
	}
	if res.StatusCode == 204 || res.StatusCode == 205 {
		return map[string]any{}, nil
	}
	var out any
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		return nil, err
	}
	return out, nil
}

${methods.join("\n\n")}
`;
}

function catalogBodyFields(op: Operation, schemas: Record<string, Schema>): string[] {
  if (!op.body) return [];
  const object = asObject(op.body, schemas);
  return object ? Object.keys(object.properties) : [];
}

function executeExample(api: ApiIR, naming?: NamingOverlay): string {
  const example = exampleCall(api, naming);
  if (!example?.runnable) return "async () => undefined";
  return `async () => ${example.tsExpr}`;
}

function mcpMetaTools(api: ApiIR, naming?: NamingOverlay): { name: string; description: string; inputSchema: object }[] {
  const className = clientClassName(api);
  const example = executeExample(api, naming);
  const auth = authOf(api).kind !== "none";
  const canPage = api.resources.some((resource) => resource.operations.some((op) => isPageable(op, api.schemas)));
  const hasBinary = operationsOf(api).some((op) => op.body && op.bodyEncoding === "multipart" && schemaContainsBinary(op.body, api.schemas));
  return [
    {
      name: "search",
      description: `Search the ${api.name} catalog. Pass a JavaScript async function. The function receives spec: an array of {resource, verb, method, path, summary, pathParams, queryParams, body, operationId}. Return only the rows you need; at most ${MCP_CLASSIC_MAX} rows come back per call. The full catalog never enters the model context.`,
      inputSchema: {
        type: "object",
        properties: {
          code: { type: "string", description: "JavaScript async arrow function. Example: async () => spec.filter((op) => op.path.includes('/customers'))" },
        },
        required: ["code"],
      },
    },
    {
      name: "execute",
      description: `Run JavaScript against the generated ${className}. Pass an async function. The sandbox has client, spec, Client, and options. Call client[resource][verb] using the catalog verb, not the operationId. ${canPage ? "Compose calls, paginate, and return" : "Compose calls and return"} only the data the user asked for.${hasBinary ? " Binary multipart operations are marked binaryUpload in the catalog; the worker bridge forwards their bytes unchanged." : ""}${auth ? " The default client is already authenticated; the token is not readable from the sandbox. For an unauthenticated call, construct new Client({ baseUrl: options.baseUrl })." : ""}`,
      inputSchema: {
        type: "object",
        properties: {
          code: { type: "string", description: `JavaScript async arrow function. Example: ${example}` },
        },
        required: ["code"],
      },
    },
  ];
}

export function mcpToolsListJson(api: ApiIR): string {
  return JSON.stringify(mcpMetaTools(api));
}

/**
 * The credential environment contract of the code-mode MCP bridge: one env var per
 * required scheme, plus which scheme the compatibility LOCKSTEP_TOKEN fills. Shared by
 * the bridge and the generated skill so the documented names are the consumed names.
 */
function mcpRequiredAuth(api: ApiIR): { entries: Array<{ name: string; env: string; scheme: AuthScheme }>; legacy: string } {
  const declaredAuthSchemes = api.authSchemes ?? {};
  const compiledAuthSchemes = Object.keys(declaredAuthSchemes).length
    ? declaredAuthSchemes
    : authOf(api).kind === "none"
      ? {}
      : { $default: authOf(api) };
  const requiredAuthNames = new Set(operationsOf(api).flatMap((op) => (
    op.authRequirements ?? api.authRequirements ?? (
      Object.keys(compiledAuthSchemes).length
        ? [{ schemes: [{ name: Object.keys(compiledAuthSchemes).sort()[0]!, scopes: [] }] }]
        : []
    )
  ).flatMap((alternative) => alternative.schemes.map((scheme) => scheme.name))));
  const usedEnvNames = new Set<string>();
  const entries = Object.entries(compiledAuthSchemes)
    .filter(([name]) => requiredAuthNames.has(name))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, scheme]) => {
      const base = `LOCKSTEP_AUTH_${name.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase() || "DEFAULT"}`;
      return { name, env: uniqueIdent(base, usedEnvNames), scheme };
    });
  const legacy = api.authRequirements?.[0]?.schemes[0]?.name
    ?? Object.keys(compiledAuthSchemes).sort()[0]
    ?? "";
  return { entries, legacy };
}

/**
 * Parent-side auth swap for the code-mode proxy. The worker's default client carries a
 * non-secret ambient marker in the credential position; here, on a same-origin request,
 * that marker is replaced with the real token. A client the caller built without a token
 * carries no marker and stays unauthenticated, so a deliberate 401 is still reachable.
 * The token never enters the worker, so this is the only place it is attached.
 */
/**
 * The worker that runs caller-supplied JavaScript. It is created with `eval: true`, so
 * this is its whole program. It never receives the token: its `fetch` is forwarded to the
 * parent, which attaches auth. An escape here reaches a process whose env and realm hold
 * no credential. Static: every value it needs arrives on `workerData`.
 */
// one worker spawn + one SDK import per execute call.
function mcpWorkerSource(): string {
  return [
    'const { parentPort, workerData } = require("node:worker_threads");',
    'const vm = require("node:vm");',
    "let seq = 0;",
    "const pending = new Map();",
    "globalThis.fetch = async function (input, init) {",
    "  const request = input instanceof Request ? input : new Request(input, init);",
    "  const id = ++seq;",
    "  const url = request.url;",
    "  const headers = {};",
    "  request.headers.forEach(function (value, key) { headers[key] = value; });",
    "  // Bytes cross the thread boundary untouched: a UTF-8 decode here would corrupt binary multipart parts.",
    '  let body = request.method === "GET" || request.method === "HEAD" ? undefined : new Uint8Array(await request.arrayBuffer());',
    "  if (body && body.byteLength === 0) body = undefined;",
    "  return new Promise(function (resolve, reject) {",
    "    pending.set(id, { resolve: resolve, reject: reject });",
    '    parentPort.postMessage({ kind: "fetch", id: id, url: url, method: request.method, headers: headers, body: body });',
    "  });",
    "};",
    'parentPort.on("message", function (msg) {',
    '  if (msg.kind === "fetchResult") {',
    "    const p = pending.get(msg.id);",
    "    if (!p) return;",
    "    pending.delete(msg.id);",
    "    if (msg.error) { p.reject(new Error(msg.error)); return; }",
    "    const nullBody = msg.status === 204 || msg.status === 205 || msg.status === 304;",
    '    p.resolve(new Response(nullBody ? null : msg.body, { status: msg.status, statusText: msg.statusText || "", headers: msg.headers }));',
    "    return;",
    "  }",
    '  if (msg.kind !== "start") return;',
    "  (async function () {",
    "    try {",
    "      const trimmed = String(msg.code).trim();",
    '      const source = trimmed.startsWith("async") || trimmed.startsWith("(") ? "(" + trimmed + ")" : "(async () => { " + trimmed + "\\n })";',
    "      let sandbox;",
    '      if (msg.mode === "search") {',
    "        sandbox = { spec: workerData.spec };",
    "      } else {",
    "        const mod = await import(workerData.sdkUrl);",
    "        const Client = mod[workerData.className];",
    "        const options = { baseUrl: workerData.baseUrl };",
    "        const client = new Client({ baseUrl: workerData.baseUrl, auth: workerData.auth, token: workerData.token });",
    "        sandbox = { client: client, spec: workerData.spec, Client: Client, options: options };",
    "        sandbox[workerData.className] = Client;",
    "      }",
    "      const fn = vm.runInNewContext(source, sandbox, { timeout: 4000 });",
    '      if (typeof fn !== "function") throw new Error("code must be a function");',
    "      const value = await Promise.resolve(fn());",
    '      parentPort.postMessage({ kind: "result", ok: true, json: value === undefined ? undefined : JSON.stringify(value) });',
    "    } catch (error) {",
    '      const status = error && typeof error === "object" && "status" in error ? Number(error.status) : undefined;',
    '      const cause = error && typeof error === "object" && "cause" in error ? error.cause : undefined;',
    "      const message = cause instanceof Error ? cause.message : error instanceof Error ? error.message : String(error);",
    '      parentPort.postMessage({ kind: "result", ok: false, message: message, status: status });',
    "    }",
    "  })();",
    "});",
  ].join("\n");
}

function generateMcp(api: ApiIR, sanitize: boolean, naming?: NamingOverlay): string {
  const className = clientClassName(api);
  const ids = methodIds(api, "js", sanitize, naming);
  const aliasesMap = resourceAliasMaps(api, "js", sanitize, ids, naming);
  const catalog = api.resources.flatMap((resource) =>
    resource.operations.map((op) => ({
      resource: surfaceNs(op, "js", naming, resource.name),
      verb: aliasName(aliasesMap, resource, op),
      operation: methodId(op, "js", sanitize, ids, resource.name),
      operationId: op.id,
      method: op.method.toUpperCase(),
      path: op.path,
      summary: op.summary ?? `${resource.name} ${aliasName(aliasesMap, resource, op)}`,
      pathParams: op.pathParams.map((param) => param.name),
      queryParams: op.queryParams.map((param) => param.name),
      body: catalogBodyFields(op, api.schemas),
      binaryUpload: Boolean(op.body && op.bodyEncoding === "multipart" && schemaContainsBinary(op.body, api.schemas)),
    })),
  );
  const tools = mcpMetaTools(api, naming);
  const requiredAuth = mcpRequiredAuth(api);
  const mcpAuthSchemes = Object.fromEntries(requiredAuth.entries.map(({ name, env, scheme }, index) => (
    [name, { ...scheme, marker: `__lockstep_ambient_credential_${index}__`, env }]
  )));
  const legacyAuthScheme = requiredAuth.legacy;
  const hasAuth = Object.keys(mcpAuthSchemes).length > 0;

  return `import { Worker } from "node:worker_threads";

export const catalog = ${JSON.stringify(catalog, null, 2)} as const;

export const spec = catalog;

export const tools = ${JSON.stringify(tools, null, 2)} as const;

export function listTools() {
  return tools;
}

// node:vm is not a security boundary: any host object in the sandbox reopens the real
// process through \`constructor\` chains, and the token also sat in the sandbox directly.
// So caller code runs in a worker that holds no token. The worker's fetch is forwarded
// here; auth is attached only for the API's own origin, so an escaped call cannot post
// the token to another host. The token never enters the worker's env or realm.
const DEFAULT_BASE_URL = ${JSON.stringify(api.baseUrl)};
const SDK_URL = new URL("./sdk.ts", import.meta.url).href;
const CLASS_NAME = ${JSON.stringify(className)};
// A public, non-secret stand-in for the ambient credential. The default client carries
// it; the parent swaps it for the real token on same-origin requests. Reading it back
// reveals nothing worth stealing.
const AUTH_SCHEMES: Record<string, { kind: "none" | "bearer" | "basic" | "apiKey"; in?: "header" | "query" | "cookie"; name?: string; scheme?: string; marker: string; env: string }> = ${JSON.stringify(mcpAuthSchemes)};
const LEGACY_AUTH_SCHEME = ${JSON.stringify(legacyAuthScheme)};
// The compatibility token's public stand-in. The worker's SDK maps its token onto
// single-scheme requirements, so the marker can surface in any scheme position.
const LEGACY_TOKEN_MARKER = "__lockstep_ambient_token__";
const AUTH_QUERY_NAMES = Object.values(AUTH_SCHEMES)
  .filter((scheme) => scheme.kind === "apiKey" && scheme.in === "query" && scheme.name)
  .map((scheme) => scheme.name as string);
const WORKER_SOURCE = ${JSON.stringify(mcpWorkerSource())};

type WorkerMessage = {
  kind: string;
  id?: number;
  url?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array<ArrayBuffer>;
  ok?: boolean;
  json?: string;
  message?: string;
  status?: number;
};

function addAuth(url: string, headers: Record<string, string>, credentials: Record<string, string>, origin: string, legacyToken?: string): string {
  try { if (new URL(url).origin !== origin) return url; } catch { return url; }
  const target = new URL(url);
  for (const [name, scheme] of Object.entries(AUTH_SCHEMES)) {
    // A scheme position may carry its own marker (env credential) or the legacy token
    // marker (the SDK mapped the compatibility token onto a single-scheme requirement).
    const pick = (observed: string | undefined): string | undefined => {
      if (observed === scheme.marker) return credentials[name];
      if (observed === LEGACY_TOKEN_MARKER) return legacyToken;
      return undefined;
    };
    if (scheme.kind === "bearer") {
      const observed = headers.authorization?.startsWith("Bearer ") ? headers.authorization.slice("Bearer ".length) : undefined;
      const credential = pick(observed);
      if (credential) headers.authorization = credential.includes(" ") ? credential : "Bearer " + credential;
    } else if (scheme.kind === "basic") {
      const observed = headers.authorization === "Basic " + Buffer.from(scheme.marker + ":").toString("base64")
        ? scheme.marker
        : headers.authorization === "Basic " + Buffer.from(LEGACY_TOKEN_MARKER + ":").toString("base64")
          ? LEGACY_TOKEN_MARKER
          : undefined;
      const credential = pick(observed);
      if (credential) headers.authorization = "Basic " + Buffer.from(credential.includes(":") ? credential : credential + ":").toString("base64");
    } else if (scheme.kind === "apiKey" && scheme.in === "query" && scheme.name) {
      const credential = pick(target.searchParams.get(scheme.name) ?? undefined);
      if (credential) target.searchParams.set(scheme.name, credential);
    } else if (scheme.kind === "apiKey" && scheme.in === "cookie" && scheme.name && headers.cookie) {
      const prefix = scheme.name + "=";
      headers.cookie = headers.cookie.split(";").map((part) => part.trim()).filter(Boolean).map((part) => {
        const credential = part.startsWith(prefix) ? pick(part.slice(prefix.length)) : undefined;
        return credential ? prefix + credential : part;
      }).join("; ");
    } else if (scheme.kind === "apiKey" && scheme.name) {
      const header = scheme.name.toLowerCase();
      const credential = pick(headers[header]);
      if (credential) headers[header] = credential;
    }
  }
  return target.toString();
}

async function sameOriginFetch(url: string, init: RequestInit, origin: string): Promise<Response> {
  let current = url;
  let method = (init.method ?? "GET").toUpperCase();
  let body = init.body;
  const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) };
  for (let hop = 0; hop <= 5; hop += 1) {
    const response = await fetch(current, { ...init, method, headers, body, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    if (!location) return response;
    const next = new URL(location, current);
    if (next.origin !== origin) throw new Error("refused cross-origin redirect from authenticated MCP request");
    // A Location that drops the query must not shed a query API key: the SDK's own
    // redirect loop never sees these hops, so the credential is restored here.
    for (const name of AUTH_QUERY_NAMES) {
      if (next.searchParams.has(name)) continue;
      for (const value of new URL(current).searchParams.getAll(name)) next.searchParams.append(name, value);
    }
    if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
      method = "GET";
      body = undefined;
      // fetch drops the request-body headers with the body. Keeping content-type here
      // makes a strict redirect target reject the MCP call the direct SDK completes.
      for (const name of Object.keys(headers)) {
        if (/^(content-type|content-length|content-encoding|content-language|content-location)$/i.test(name)) delete headers[name];
      }
    }
    current = next.toString();
  }
  throw new Error("too many redirects from authenticated MCP request");
}

function runInWorker(mode: "search" | "execute", code: string): Promise<unknown> {
  // Read the environment per call, not at import: the token and base URL may be set
  // after this module loads, and the token must never be captured in a module constant.
  const baseUrl = process.env.LOCKSTEP_BASE_URL ?? DEFAULT_BASE_URL;
  const legacyToken = ${hasAuth ? "process.env.LOCKSTEP_TOKEN" : "undefined"};
  const credentials: Record<string, string> = {};
  const ambientAuth: Record<string, object> = {};
  for (const [name, scheme] of Object.entries(AUTH_SCHEMES)) {
    const credential = process.env[scheme.env] ?? (name === LEGACY_AUTH_SCHEME ? legacyToken : undefined);
    if (!credential) continue;
    credentials[name] = credential;
    ambientAuth[name] = scheme.kind === "bearer"
      ? { kind: "bearer", token: scheme.marker }
      : scheme.kind === "basic"
        ? { kind: "basic", username: scheme.marker, password: "" }
        : { kind: "apiKey", value: scheme.marker };
  }
  let origin = "";
  try { origin = new URL(baseUrl).origin; } catch { origin = ""; }
  return new Promise<unknown>((resolve, reject) => {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      env: { LOCKSTEP_BASE_URL: baseUrl },
      workerData: { sdkUrl: SDK_URL, className: CLASS_NAME, baseUrl, spec: catalog, auth: ambientAuth, token: legacyToken ? LEGACY_TOKEN_MARKER : undefined },
    });
    let settled = false;
    const stop = () => { clearTimeout(timer); void worker.terminate(); };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      stop();
      reject(new Error("execution timed out"));
    }, 4000);
    worker.on("message", async (msg: WorkerMessage) => {
      if (msg?.kind === "fetch") {
        try {
          const headers = msg.headers ?? {};
          const url = addAuth(msg.url ?? "", headers, credentials, origin, legacyToken ?? undefined);
          const res = await sameOriginFetch(url, { method: msg.method, headers, body: msg.body }, origin);
          const body = await res.text();
          worker.postMessage({ kind: "fetchResult", id: msg.id, status: res.status, statusText: res.statusText, headers: [...res.headers.entries()], body });
        } catch (error) {
          worker.postMessage({ kind: "fetchResult", id: msg.id, error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      if (msg?.kind === "result") {
        if (settled) return;
        settled = true;
        stop();
        if (msg.ok) resolve(msg.json === undefined ? undefined : JSON.parse(msg.json));
        else reject(Object.assign(new Error(msg.message), msg.status === undefined ? {} : { status: msg.status }));
      }
    });
    worker.on("error", (error: Error) => {
      if (settled) return;
      settled = true;
      stop();
      reject(error);
    });
    worker.postMessage({ kind: "start", mode, code });
  });
}

export async function search(code: string): Promise<unknown> {
  const value = await runInWorker("search", code);
  // The 15-row cap is shared with classic mode: an agent never loads an
  // unbounded operation list into its context through this tool.
  return Array.isArray(value) ? value.slice(0, ${MCP_CLASSIC_MAX}) : value;
}

export async function execute(code: string): Promise<unknown> {
  return runInWorker("execute", code);
}

export type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

export async function callTool(name: string, args: { code?: string }): Promise<ToolResult> {
  if (name !== "search" && name !== "execute") {
    throw new Error(\`unknown tool: \${name}\`);
  }
  if (typeof args?.code !== "string" || !args.code.trim()) {
    throw new Error("code is required");
  }
  try {
    const value = name === "search" ? await search(args.code) : await execute(args.code);
    return { content: [{ type: "text", text: JSON.stringify(value ?? null) }] };
  } catch (error) {
    const status = error && typeof error === "object" && "status" in error ? Number((error as { status: unknown }).status) : undefined;
    const message = error instanceof Error ? error.message : String(error);
    return { content: [{ type: "text", text: JSON.stringify({ message, status }) }], isError: true };
  }
}
`;
}

/** JSON Schema for one IR schema. A named ref is inlined once; a cycle stops at `{}`. */
function jsonSchemaOf(schema: Schema, schemas: Record<string, Schema>, seen: ReadonlySet<string> = new Set()): Record<string, unknown> {
  const nullable = "nullable" in schema && schema.nullable;
  const typed = (kind: string, rest: Record<string, unknown> = {}) => ({ type: nullable ? [kind, "null"] : kind, ...rest });
  switch (schema.kind) {
    case "ref": {
      if (seen.has(schema.name)) return {};
      const target = schemas[schema.name];
      return target ? jsonSchemaOf(target, schemas, new Set([...seen, schema.name])) : {};
    }
    case "any":
      return {};
    case "string":
      return typed("string", {
        ...(schema.enum ? { enum: schema.enum } : {}),
        ...(schema.format ? { format: schema.format } : {}),
      });
    case "number":
    case "integer":
    case "boolean":
      return typed(schema.kind);
    case "array":
      return typed("array", { items: jsonSchemaOf(schema.items, schemas, seen) });
    case "object":
      return typed("object", {
        properties: Object.fromEntries(
          Object.entries(schema.properties).map(([name, property]) => [name, jsonSchemaOf(property, schemas, seen)]),
        ),
        ...(schema.required.length ? { required: schema.required } : {}),
        ...(schema.additional ? {} : { additionalProperties: false }),
      });
    case "union":
      return {
        anyOf: [
          ...schema.variants.map((variant) => jsonSchemaOf(variant, schemas, seen)),
          ...(nullable ? [{ type: "null" }] : []),
        ],
      };
  }
}

/** Path, query, header, and cookie params sit at the top level. A request body sits under `body`. */
function classicToolSchema(op: Operation, schemas: Record<string, Schema>): { schema: Record<string, unknown>; required: string[] } {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  const add = (param: Param, always: boolean) => {
    if (param.name in properties) return;
    properties[param.name] = {
      ...jsonSchemaOf(param.schema, schemas),
      ...(param.description ? { description: param.description } : {}),
    };
    if (always || param.required) required.push(param.name);
  };
  for (const param of op.pathParams) add(param, true);
  for (const param of [...op.queryParams, ...op.headerParams, ...op.cookieParams]) add(param, false);
  if (op.body && !("body" in properties)) {
    properties.body = jsonSchemaOf(op.body, schemas);
    if (op.bodyRequired) required.push("body");
  }
  return {
    schema: { type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false },
    required,
  };
}

function classicToolName(ns: string, verb: string, taken: Set<string>): string {
  const base = `${ns}_${verb}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
  let name = base;
  for (let i = 2; taken.has(name); i += 1) name = `${base.slice(0, 61)}_${i}`;
  taken.add(name);
  return name;
}

function classicRows(api: ApiIR, sanitize: boolean, naming?: NamingOverlay): { tool: { name: string; description: string; inputSchema: object }; call: string; required: string[]; unsupported?: string }[] {
  const ids = methodIds(api, "js", sanitize, naming);
  const aliasesMap = resourceAliasMaps(api, "js", sanitize, ids, naming);
  const taken = new Set<string>();
  return api.resources.flatMap((resource) =>
    resource.operations.map((op) => {
      const verb = aliasName(aliasesMap, resource, op);
      const { schema, required } = classicToolSchema(op, api.schemas);
      const names = (params: Param[]) => JSON.stringify(params.map((param) => param.name));
      const binaryUpload = Boolean(op.body && op.bodyEncoding === "multipart" && schemaContainsBinary(op.body, api.schemas));
      const args = [
        ...op.pathParams.map((param) => `arg(args, ${JSON.stringify(param.name)})`),
        ...(op.body ? [`arg(args, "body")`] : []),
        ...(op.queryParams.length ? [`pick(args, ${names(op.queryParams)})`] : []),
        ...(op.headerParams.length ? [`pick(args, ${names(op.headerParams)})`] : []),
        ...(op.cookieParams.length ? [`pick(args, ${names(op.cookieParams)})`] : []),
      ].join(", ");
      return {
        tool: {
          name: classicToolName(surfaceNs(op, "js", naming, gqlResourceOf(api, op)), verb, taken),
          description: `${op.summary ? `${op.summary}. ` : ""}${op.method.toUpperCase()} ${op.path}.${binaryUpload ? " Binary upload requires the direct TypeScript or Python SDK; classic JSON tools refuse it." : ""}${op.deprecated ? " Deprecated." : ""}`,
          inputSchema: schema,
        },
        call: `client.${methodId(op, "js", sanitize, ids, resource.name)}(${args})`,
        required,
        ...(binaryUpload ? { unsupported: "binary multipart uploads require the direct TypeScript or Python SDK" } : {}),
      };
    }),
  );
}

function generateClassicMcp(api: ApiIR, sanitize: boolean, naming?: NamingOverlay): string {
  const className = clientClassName(api);
  const rows = classicRows(api, sanitize, naming);
  const branches = rows.map(
    (row) => `  if (name === ${JSON.stringify(row.tool.name)}) {
${row.unsupported ? `    throw new Error(${JSON.stringify(row.unsupported)});\n` : ""}${row.required.length ? `    requireAll(args, ${JSON.stringify(row.required)});\n` : ""}    return () => ${row.call};
  }`,
  );

  return `import { ${className} } from "./sdk.ts";

export const tools = ${JSON.stringify(rows.map((row) => row.tool), null, 2)} as const;

export function listTools() {
  return tools;
}

export type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

/** Tool arguments arrive as JSON, so the SDK's typed slots are cast at this boundary. */
function arg<T>(args: Record<string, unknown>, name: string): T {
  return args[name] as T;
}

function pick<T>(args: Record<string, unknown>, names: readonly string[]): T {
  return Object.fromEntries(names.map((name) => [name, args[name]]).filter(([, value]) => value !== undefined && value !== null)) as T;
}

function requireAll(args: Record<string, unknown>, names: readonly string[]): void {
  for (const name of names) {
    const value = args[name];
    if (value === undefined || value === null || value === "") throw new Error(\`\${name} is required\`);
  }
}

function plan(client: ${className}, name: string, args: Record<string, unknown>): () => Promise<unknown> {
${branches.join("\n")}
  throw new Error(\`unknown tool: \${name}\`);
}

export async function callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const client = new ${className}({
    baseUrl: process.env.LOCKSTEP_BASE_URL ?? ${JSON.stringify(api.baseUrl)},
${authOf(api).kind === "none" ? "" : "    token: process.env.LOCKSTEP_TOKEN,\n"}  });
  const call = plan(client, name, args ?? {});
  try {
    const value = await call();
    return { content: [{ type: "text", text: JSON.stringify(value ?? null) }] };
  } catch (error) {
    const status = error && typeof error === "object" && "status" in error ? Number((error as { status: unknown }).status) : undefined;
    const message = error instanceof Error ? error.message : String(error);
    return { content: [{ type: "text", text: JSON.stringify({ message, status }) }], isError: true };
  }
}
`;
}

/** One line per namespace: the whole callable surface, cheap enough to sit in
 *  a model's context. This is what lets an agent find products.get without
 *  grepping half a megabyte of sdk source. */
function agentSurfaceLines(api: ApiIR, sanitize: boolean, naming?: NamingOverlay): string[] {
  const ids = methodIds(api, "js", sanitize, naming);
  const aliasesMap = resourceAliasMaps(api, "js", sanitize, ids, naming);
  const lines: string[] = [];
  for (const [ns, rows] of groupSurfaceEntries(api, "js", naming, undefined)) {
    const members: string[] = [];
    for (const { resource, op } of rows) {
      const alias = aliasName(aliasesMap, resource, op);
      const args = [
        ...op.pathParams.map((param) => param.name),
        ...(op.body ? [op.bodyRequired ? "body" : "body?"] : []),
        ...(op.queryParams.length ? [op.queryParams.some((param) => param.required) ? "query" : "query?"] : []),
        ...(op.headerParams.some((param) => param.required) ? ["headers"] : []),
      ];
      members.push(`${alias}(${args.join(", ")})`);
    }
    const lists = rows.filter(({ op }) => isPageable(op, api.schemas));
    const pagerSig = (list: { resource: Resource; op: Operation }) => {
      const args: string[] = [];
      if (list.op.pagination?.location === "body") {
        const body = asObject(list.op.body ?? { kind: "any" }, api.schemas);
        args.push(body?.required.length || list.op.queryParams.some((param) => param.required) ? "body" : "body?");
      }
      if (list.op.queryParams.length) args.push(list.op.queryParams.some((param) => param.required) ? "query" : "query?");
      args.push("opts?");
      return `(${args.join(", ")})`;
    };
    if (lists.length === 1 && lists[0]) {
      const sig = pagerSig(lists[0]);
      members.push(`${PAGER_PRIMARY.js}${sig} [async iterator]`, `${PAGER_DEPRECATED.js}${sig} -> array (buffers every row)`);
    } else {
      for (const list of lists) {
        members.push(`${nsPagerName("js", aliasName(aliasesMap, list.resource, list.op), false)}${pagerSig(list)} [async iterator]`);
      }
    }
    lines.push(`- ${ns}: ${members.join(", ")}`);
  }
  return lines;
}

function kitSourceName(api: ApiIR): "openapi.yaml" | "schema.graphql" {
  return api.source.openapi === "graphql" ? "schema.graphql" : "openapi.yaml";
}

function generateAgentsMd(api: ApiIR, mode: McpMode, sanitize: boolean, naming?: NamingOverlay): string {
  const pagination = api.resources.some((resource) => resource.operations.some((op) => isPageable(op, api.schemas)))
    ? `
## Pagination

\`${PAGER_PRIMARY.js}(query, opts)\` is an async iterator: \`for await (const row of client.x.${PAGER_PRIMARY.js}({ limit }, { signal }))\`. \`opts\` applies timeout, retries, and abort to every request in the walk. \`await client.x.${PAGER_DEPRECATED.js}(query, opts)\` returns every row as one array; it walks all pages first and buffers them, so prefer ${PAGER_PRIMARY.js} for large collections. Do not read \`.length\` off a ${PAGER_PRIMARY.js} result; only ${PAGER_DEPRECATED.js} returns an array.
`
    : "";
  const sourceName = kitSourceName(api);
  return `# Agent notes

This folder is a generated Lockstep kit for ${api.name}.

Use the TypeScript SDK, the Python SDK (sync default, or \`Async*\` for async), the CLI, or the \`mcp.ts\` dispatch module. ${mode === "classic" ? `Classic dispatch exposes one tool definition and dispatch branch per modeled operation through shared \`callTool\`, ${api.source.operationCount} tools. It refuses more than ${MCP_CLASSIC_MAX} modeled operations.` : `Code-mode dispatch exposes two tool definitions, \`search\` and \`execute\`, over the full catalog. Search returns at most ${MCP_CLASSIC_MAX} catalog rows per call. The catalog lives in process, not in the model context.`} The module has no JSON-RPC transport or server entrypoint. Do not invent operations.

The customer owns this folder. Nothing here calls a Lockstep server.

## Commands

- Test: \`lockstep check\`
- Regenerate: \`lockstep generate\`
- Accept a naming bump: \`lockstep upgrade\`
- Inspect: \`lockstep inspect\`
- Drift: \`lockstep diff --observe\`
- Published clients: \`lockstep audit\`

On every spec change: update \`${sourceName}\`, regenerate, check, then \`diff --observe\`. Wire adapters before audit.
${authOf(api).kind === "none" ? "" : "\nToken is `LOCKSTEP_TOKEN`. Never write it into this folder, reports, or traces.\n"}

## Surface

TypeScript members below; Python mirrors them in snake_case on the same namespaces.

${agentSurfaceLines(api, sanitize, naming).join("\n")}${pagination}`;
}

interface ExampleCandidate {
  resource: Resource;
  op: Operation;
}

function rankedExampleCandidates(api: ApiIR): ExampleCandidate[] {
  // A collection read is the safest cold-start call against an independent API.
  // A generated item ID only exists in our reference store, so putting item GETs
  // first makes a runnable reference example fail for a new live integrator.
  const all = api.resources.flatMap((resource) => resource.operations.map((op) => ({ resource, op })));
  const safe = ({ op }: ExampleCandidate): boolean => !op.stream && op.method !== "delete" && !op.destructive;
  const tiers: Array<(candidate: ExampleCandidate) => boolean> = [
    ({ op }) => op.kind === "list" && op.pathParams.length === 0,
    ({ op }) => op.kind === "get" && op.pathParams.length > 0,
    ({ op }) => op.kind === "get",
    ({ op }) => !op.body,
    () => true,
  ];
  const ranked: ExampleCandidate[] = [];
  const seen = new Set<Operation>();
  for (const tier of tiers) {
    for (const candidate of all) {
      if (!seen.has(candidate.op) && safe(candidate) && tier(candidate)) {
        seen.add(candidate.op);
        ranked.push(candidate);
      }
    }
  }
  return ranked;
}

function pickExample(api: ApiIR, canCall: (op: Operation) => boolean = () => true): ExampleCandidate | undefined {
  return rankedExampleCandidates(api).find((candidate) => canCall(candidate.op));
}

/** The seed for one path parameter. A nested path can mix a string parent with a
 * numeric identity, so one seed for every parameter hands a number to a string. */
function seedArg(api: ApiIR, resource: Resource, param: Param): string | number | boolean {
  // An enum is a constraint: a seeded id would fail the kit's own CLI guard, so
  // the declared member wins. An example or default is only a hint; the seeded
  // id is the one value guaranteed to exist in the reference store, and every
  // surface (and the documented prediction) must agree on it.
  const schema = param.schema as Schema & { enum?: unknown[] };
  if (schema.enum?.length) {
    const declared = declaredArg(param);
    if (declared !== undefined) return declared;
  }
  const base = seedId(resource, 1, api.schemas);
  const kind = scalarKind(param.schema, api.schemas);
  if (kind === "integer" || kind === "number") return typeof base === "number" ? base : 1;
  if (kind === "boolean") return typeof base === "boolean" ? base : true;
  return String(base);
}

/** A JSON value as a Python literal: same shape the TS example documents. */
function pyLiteral(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(pyLiteral).join(", ")}]`;
  return `{${Object.entries(value as Record<string, unknown>).map(([key, item]) => `${JSON.stringify(key)}: ${pyLiteral(item)}`).join(", ")}}`;
}


interface GeneratedExample {
  ts: string;
  tsExpr: string;
  py: string;
  expected?: unknown;
  checkBody?: unknown;
  checkStatus: number;
  checkAuth: Array<{ name: string; kind: AuthScheme["kind"] }>;
  runnable: boolean;
}

function exampleCall(api: ApiIR, naming?: NamingOverlay): GeneratedExample | undefined {
  // The quickstart should show a call the reader can actually run. When the
  // preferred pick cannot (a required filter with no declared value), any other
  // runnable operation documents better than a placeholder. When none can, the
  // first pick still ships as a labeled unrunnable example: dropping it would
  // take the install instructions out of the README with it.
  const surfacePlan = buildSurfacePlan(api, true, naming);
  let fallback: GeneratedExample | undefined;
  for (const candidate of rankedExampleCandidates(api)) {
    const example = exampleFor(api, candidate.resource, candidate.op, naming, { surfacePlan });
    if (!example) continue;
    fallback ??= example;
    if (example.runnable) return example;
  }
  return fallback;
}

function exampleFor(
  api: ApiIR,
  resource: Resource,
  op: Operation,
  naming?: NamingOverlay,
  options?: {
    surfacePlan?: SurfacePlan;
    /** The caller passes Idempotency-Key itself (the idempotency section does), so
     *  its absence from the example does not make the example unrunnable. */
    keySupplied?: boolean;
  },
): GeneratedExample | undefined {
  if (op.method === "delete" || op.destructive) return undefined;
  const surfacePlan = options?.surfacePlan ?? buildSurfacePlan(api, true, naming);
  const planned = surfacePlan.operations.find((row) =>
    row.sourceResource === resource.name && row.operationId === op.id && row.method === op.method.toUpperCase() && row.path === op.path,
  );
  if (!planned) return undefined;
  const ns = planned.semantic.ts.resource;
  const pyNs = planned.semantic.py.resource;
  const verb = planned.semantic.ts.method;
  const pyVerb = planned.semantic.py.method;
  // bodyRequired answers "must the caller supply a body", not "should we send
  // one": the quickstart documents the body whenever a non-GET op models one.
  // Only a GraphQL op with no required variables legitimately omits it.
  const passBody = Boolean(op.body) && op.method !== "get" && !gqlOptionalBody(op);
  // A JSON create or a POST list documents the shared example body and runs: the
  // reference response is predictable either way, so the example carries real values
  // rather than the { ... } placeholder that makes the whole gate unrunnable.
  const runnableBody =
    (op.kind === "create" || op.kind === "list") &&
    passBody &&
    Boolean(op.body && asObject(op.body, api.schemas)) &&
    encodedBodySurvives(op, api.schemas) &&
    !op.graphql;
  const body = runnableBody ? exampleBody(op, api.schemas) : undefined;
  // Wire constants never appear in a documented call: the transport sends them
  // and the params type does not admit them.
  // The documented call must satisfy its own params type: every required query
  // key gets the spec's declared value or a seed. A seed is
  // only safe when the key cannot filter the served list (it names no item
  // field); a required filter with no declared value makes the example
  // unpredictable, so the gate stays unrunnable rather than documenting a lie.
  const itemFields = Object.keys(asObject(itemSchema(op.success, api.schemas) ?? op.success, api.schemas)?.properties ?? {});
  const seeded = seedRecord(resource, 1, api.schemas);
  const exampleQuery: Record<string, string | number | boolean> = {};
  let unpredictableQuery = false;
  for (const param of op.queryParams) {
    if (!param.required || exampleQuery[param.name] !== undefined) continue;
    // A field-named key filters the served list, so its value comes from the
    // first seeded record and the prediction runs the same filter. Anything
    // else is an input: the declared value or a seed.
    if (itemFields.includes(param.name)) {
      const fieldValue = seeded[param.name];
      if (typeof fieldValue === "string" || typeof fieldValue === "number" || typeof fieldValue === "boolean") {
        exampleQuery[param.name] = fieldValue;
      } else {
        unpredictableQuery = true;
      }
    } else {
      const declared = declaredArg(param);
      // The IR carries no pattern or bounds, so `format` is the only constraint a
      // seed can contradict. A required `uuid` or `date` filled with a seeded id
      // passes our own reference server and 4xxes an independent one, so the key
      // stays visible in the example and the gate stops calling it runnable.
      if (declared === undefined && typeof (param.schema as { format?: unknown }).format === "string") unpredictableQuery = true;
      exampleQuery[param.name] = declared ?? seedArg(api, resource, param);
    }
  }
  const exampleHeaders: Record<string, string | number | boolean> = {};
  const exampleCookies: Record<string, string | number | boolean> = {};
  let missingRequiredTransportParam = false;
  for (const [params, values] of [
    [op.headerParams, exampleHeaders],
    [op.cookieParams, exampleCookies],
  ] as const) {
    for (const param of params) {
      if (!param.required || values[param.name] !== undefined) continue;
      if (options?.keySupplied && param.name.toLowerCase() === IDEMPOTENCY_HEADER) continue;
      const declared = declaredArg(param);
      if (declared === undefined) missingRequiredTransportParam = true;
      else values[param.name] = declared;
    }
  }
  const hasDq = Object.keys(exampleQuery).length > 0;
  const hasDh = Object.keys(exampleHeaders).length > 0;
  const hasDc = Object.keys(exampleCookies).length > 0;
  const tsTail: Array<string | undefined> = [
    ...(op.body ? [passBody ? (body ? JSON.stringify(body) : "{ ... }") : undefined] : []),
    ...(op.queryParams.length ? [hasDq ? JSON.stringify(exampleQuery) : undefined] : []),
    ...(op.headerParams.length ? [hasDh ? JSON.stringify(exampleHeaders) : undefined] : []),
    ...(op.cookieParams.length ? [hasDc ? JSON.stringify(exampleCookies) : undefined] : []),
  ];
  while (tsTail.length && tsTail.at(-1) === undefined) tsTail.pop();
  const tsArgs = [
    ...op.pathParams.map((param) => JSON.stringify(seedArg(api, resource, param))),
    ...tsTail.map((value) => value ?? "undefined"),
  ].join(", ");
  const pyBody = planned.semantic.py.inputs.body;
  const pyBodyArgs = (() => {
    if (!passBody || !pyBody) return [];
    // An unrunnable example must not fabricate a body the spec does not describe,
    // so Python carries the same visible placeholder the TypeScript arm shows.
    if (pyBody.kind !== "fields") return [`${pyBody.name}=${body ? pyLiteral(body) : "{ ... }"}`];
    if (!body) return ["..."];
    const bodyArgs = pyBody.fields.flatMap((field) =>
      Object.hasOwn(body, field.wire) ? [`${field.name}=${pyLiteral(body[field.wire])}`] : [],
    );
    if (!pyBody.extraBody || !body) return bodyArgs;
    const known = new Set(pyBody.fields.map((field) => field.wire));
    const extra = Object.fromEntries(Object.entries(body).filter(([key]) => !known.has(key)));
    if (Object.keys(extra).length) bodyArgs.push(`${pyBody.extraBody}=${pyLiteral(extra)}`);
    return bodyArgs;
  })();
  const pyArgs = [
    ...op.pathParams.map((param) => pyLiteral(seedArg(api, resource, param))),
    ...pyBodyArgs,
    ...planned.semantic.py.inputs.query.flatMap((field) =>
      Object.hasOwn(exampleQuery, field.wire) ? [`${field.name}=${pyLiteral(exampleQuery[field.wire])}`] : [],
    ),
    ...planned.semantic.py.inputs.headers.flatMap((field) =>
      Object.hasOwn(exampleHeaders, field.wire) ? [`${field.name}=${pyLiteral(exampleHeaders[field.wire])}`] : [],
    ),
    ...planned.semantic.py.inputs.cookies.flatMap((field) =>
      Object.hasOwn(exampleCookies, field.wire) ? [`${field.name}=${pyLiteral(exampleCookies[field.wire])}`] : [],
    ),
  ].join(", ");
  const expected = referenceExample(api, resource, op, hasDq ? exampleQuery : undefined);
  const checkAuth = (op.authRequirements ?? api.authRequirements ?? [])[0]?.schemes.flatMap((required) => {
    const scheme = api.authSchemes?.[required.name] ?? authOf(api);
    return scheme.kind === "none" ? [] : [{ name: required.name, kind: scheme.kind }];
  }) ?? [];
  const tsExpr = `client.${ns}.${verb}(${tsArgs})`;
  return {
    ts: `const row = await ${tsExpr};`,
    tsExpr,
    py: `row = client.${pyNs}.${pyVerb}(${pyArgs})`,
    expected,
    checkBody: op.graphql ? { data: { [op.graphql.field]: expected } } : expected,
    checkStatus: op.successStatus,
    checkAuth,
    runnable:
      expected !== undefined &&
      (!op.body || op.method === "get" || gqlOptionalBody(op) || runnableBody) &&
      !op.stream &&
      !unpredictableQuery &&
      !missingRequiredTransportParam,
  };
}

export interface KitCall {
  resource: string;
  verb: string;
  seed: string;
  pathCount: number;
  tsExpr: string;
  cliArgs: string[];
  /** Classic MCP mode addresses the same operation by tool name and JSON arguments. */
  toolName: string;
  toolArgs: Record<string, string | number | boolean | Record<string, unknown>>;
  /** The same path values the CLI flags and the tool args carry. */
  pathArgs: (string | number | boolean)[];
  /** The positional args after the path params: body, dispatch query, dispatch
   *  headers, trimmed at trailing gaps. sdkValue replays exactly this. */
  tail: unknown[];
  /** JSON body for a mutating comparable call. The check resets the reference
   *  server before each surface replays it, so all three see identical state. */
  body?: Record<string, unknown>;
}

function toKitCall(
  api: ApiIR,
  resource: Resource,
  op: Operation,
  naming?: NamingOverlay,
  body?: Record<string, unknown>,
  surfacePlan: SurfacePlan = buildSurfacePlan(api, true, naming),
): KitCall {
  const planned = surfacePlan.operations.find((row) =>
    row.sourceResource === resource.name && row.operationId === op.id && row.method === op.method.toUpperCase() && row.path === op.path,
  );
  if (!planned) throw new Error(`surface plan missing ${op.method.toUpperCase()} ${op.path}`);
  const ns = planned.semantic.ts.resource;
  const verb = planned.semantic.ts.method;
  const seed = String(seedId(resource, 1, api.schemas));
  // The positional tail after the path args: body, query, headers, trimmed at
  // trailing gaps. sdkValue replays exactly this. Wire constants are not in it:
  // the transport sends them and no surface asks for them.
  const tail: unknown[] = [
    ...(op.body ? [body] : []),
    ...(op.queryParams.length ? [undefined] : []),
    ...(op.headerParams.length ? [undefined] : []),
  ];
  while (tail.length && tail[tail.length - 1] === undefined) tail.pop();
  const args = [
    ...op.pathParams.map((param) => JSON.stringify(seedArg(api, resource, param))),
    ...tail.map((value) => (value === undefined ? "undefined" : JSON.stringify(value))),
  ].join(", ");
  const flags = op.pathParams.flatMap((param) => [`--${param.name}`, String(seedArg(api, resource, param))]);
  return {
    resource: ns,
    verb,
    seed,
    pathCount: op.pathParams.length,
    pathArgs: op.pathParams.map((param) => seedArg(api, resource, param)),
    tsExpr: `client.${ns}.${verb}(${args})`,
    cliArgs: [ns, verb, ...flags, ...(body ? ["--body", JSON.stringify(body)] : []), "--json"],
    toolName: classicToolName(ns, verb, new Set()),
    toolArgs: {
      ...Object.fromEntries(op.pathParams.map((param) => [param.name, seedArg(api, resource, param)])),
      ...(body ? { body } : {}),
    },
    tail,
    ...(body ? { body } : {}),
  };
}

/**
 * The representative calls claims 2 and 3 replay. `canCall` narrows the pick:
 * check passes path arguments only, so it skips operations whose required
 * query or header inputs it would leave out.
 */
export function kitCalls(api: ApiIR, surfacePlan: SurfacePlan = buildSurfacePlan(api), canCall: (op: Operation) => boolean = () => true): KitCall[] {
  const calls: KitCall[] = [];
  for (const resource of api.resources) {
    const get = resource.operations.find((op) => canCall(op) && op.kind === "get" && op.pathParams.length > 0 && !op.stream);
    if (get) {
      calls.push(toKitCall(api, resource, get, undefined, undefined, surfacePlan));
      break;
    }
  }
  for (const resource of api.resources) {
    const list = resource.operations.find((op) => canCall(op) && op.kind === "list" && op.pathParams.length === 0 && !op.stream);
    if (list) {
      calls.push(toKitCall(api, resource, list, undefined, undefined, surfacePlan));
      break;
    }
  }
  if (!calls.length) {
    const picked = pickExample(api, canCall);
    if (picked && !picked.op.stream && !picked.op.body) {
      calls.push(toKitCall(api, picked.resource, picked.op, undefined, undefined, surfacePlan));
    }
  }
  // A spec with no safe read still has verifiable surfaces: replay one JSON
  // write against the reference server, reset before each surface, and the
  // deterministic store answers all three identically.
  if (!calls.length) {
    for (const withPathParams of [false, true]) {
      for (const resource of api.resources) {
        const write = resource.operations.find(
          (op) =>
            canCall(op) && op.method.toUpperCase() === "POST" && op.body && !op.stream && !op.graphql &&
            Boolean(asObject(op.body, api.schemas)) &&
            encodedBodySurvives(op, api.schemas) &&
            (op.pathParams.length > 0) === withPathParams,
        );
        if (write) {
          return [toKitCall(api, resource, write, undefined, exampleBody(write, api.schemas), surfacePlan)];
        }
      }
    }
  }
  return calls;
}

/** The README section a caller reads before their first write. */
function idempotencyDocs(api: ApiIR, pythonImport: string, naming?: NamingOverlay): string[] {
  const rows = api.resources.flatMap((resource) =>
    resource.operations
      .filter((op) => op.headerParams.some((param) => param.required && param.name.toLowerCase() === IDEMPOTENCY_HEADER))
      .map((op) => ({ resource, op })),
  );
  if (!rows.length) return [];
  const writes = api.resources.flatMap((resource) => resource.operations).filter((op) => !SAFE_METHODS.includes(op.method.toUpperCase() as (typeof SAFE_METHODS)[number]));
  const lines = [
    "## Idempotency",
    "",
    "A write is only safe to repeat when the server can recognize the repeat. This client sends the key you pass and never invents one, because a key it invented would not survive the crash that makes you retry. With no key, the request goes out once and its failure comes back to you.",
    "",
    `\`Idempotency-Key\` is required on ${rows.length} of the ${writes.length} write operations in this spec. Derive the value from something stable in your own system, an order id, not from a value that dies with the process.`,
    "",
  ];
  const picked = rows.find(({ op }) => !op.pathParams.length);
  if (picked) {
    const planned = buildSurfacePlan(api, true, naming).operations.find((row) =>
      row.sourceResource === picked.resource.name && row.operationId === picked.op.id && row.method === picked.op.method.toUpperCase() && row.path === picked.op.path,
    );
    if (!planned) return lines;
    const ns = planned.semantic.ts.resource;
    const pyNs = planned.semantic.py.resource;
    const verb = planned.semantic.ts.method;
    const pyVerb = planned.semantic.py.method;
    const body = picked.op.body ? "{ ... }, " : "";
    const query = picked.op.queryParams.length ? "undefined, " : "";
    const pythonExample = exampleFor(api, picked.resource, picked.op, naming, { keySupplied: true });
    const pythonCall = (() => {
      if (!pythonExample?.runnable) return undefined;
      const beforeClose = pythonExample.py.endsWith(")") ? pythonExample.py.slice(0, -1) : pythonExample.py;
      return `${beforeClose}${beforeClose.endsWith("(") ? "" : ", "}idempotency_key=order_id)`;
    })();
    lines.push(
      "```ts",
      "// unrunnable",
      `await client.${tsMember(ns, verb)}(${body}${query}{ "Idempotency-Key": orderId });`,
      "```",
      "",
      ...(pythonCall
        ? [
            "```python",
            "import os",
            `from ${pythonImport} import ${clientClassName(api)}`,
            "",
            `client = ${clientClassName(api)}(os.environ.get("LOCKSTEP_BASE_URL") or ${JSON.stringify(api.baseUrl)}${authOf(api).kind !== "none" ? ', token=os.environ.get("LOCKSTEP_TOKEN")' : ""})`,
            'order_id = "order-42"',
            pythonCall,
            "```",
            "",
          ]
        : [
            "```python",
            "# unrunnable",
            `client.${pyIdent(pyNs)}.${pyVerb}(idempotency_key=order_id)`,
            "```",
            "",
          ]),
    );
  }
  return lines;
}

/** The README section a caller reads before their first failed call. Generic on
 *  purpose (only the stable `ApiError` base is named) so the error taxonomy can be
 *  renamed without the docs drifting. */
function errorDocs(packageName: string): string[] {
  return [
    "## Errors",
    "",
    "Every failed call throws. Catch `ApiError` for any failure, or narrow to a typed subclass by status.",
    "",
    "```",
    `import { ApiError } from ${JSON.stringify(packageName)};`,
    "",
    "try {",
    "  // ... a client call",
    "} catch (err) {",
    "  if (err instanceof ApiError) {",
    "    console.error(err.status, err.code, err.requestId, err.body);",
    "  }",
    "}",
    "```",
    "",
    "`err.status` is the HTTP status, `err.body` the parsed error payload, `err.code` the API error code, and `err.requestId` the request id when the API returns one. Subclasses by status (auth, rate limit, not found, and so on) let you branch without reading the number.",
    "",
  ];
}

function generateDocs(api: ApiIR, publish?: PublishConfig, naming?: NamingOverlay): string {
  const className = clientClassName(api);
  const names = packageNames(api, publish);
  const packageName = names.npm;
  const pythonImport = names.pythonImport;
  const example = exampleCall(api, naming);
  const auth = authOf(api).kind !== "none";
  const ids = methodIds(api, "js", true, naming);
  const aliasesMap = resourceAliasMaps(api, "js", true, ids, naming);
  const sourceName = kitSourceName(api);
  const graphqlSource = sourceName === "schema.graphql";
  const releaseVersion = kitVersion(api, publish?.version);
  const initialReleaseAttestation = JSON.stringify({
    format: 1,
    initialRelease: true,
    version: releaseVersion,
    irSha256: canonicalIrSha256(api),
  }, null, 2);
  const lines = [
    `# ${api.name}`,
    "",
    api.description ?? "Generated by Lockstep.",
    "",
    `- Version: ${api.version}`,
    `- Base URL: ${api.baseUrl}`,
    `- Auth: ${authLabel(api)}`,
    `- Operations: ${api.source.operationCount}`,
    ...(api.omitted?.length
      ? [
          `- Omitted operations: ${api.omitted.length}`,
          "",
          "These are declared in the spec and are not in this kit:",
          "",
          ...api.omitted.map((row) => `- ${omissionLine(row)}`),
        ]
      : []),
    // After the omitted list a blank line starts a new list, so the rows do not run together.
    ...((reduced) => (reduced.length && api.omitted?.length ? ["", ...reduced] : reduced))(fidelityReadme(api)),
    "",
    `The npm name is \`${packageName}\`. The pip name is \`${names.pythonDistribution}\`. The Python import is \`${pythonImport}\`.`,
    "",
  ];
  if (example) {
    const fallback = `process.env.LOCKSTEP_BASE_URL ?? ${JSON.stringify(api.baseUrl)}`;
    const envPrefix = tsSdkBrand(api, publish).envPrefix;
    lines.push(
      "## Use",
      "",
      auth
        ? "From a consumer project, install this kit path for TypeScript or Python. Token is `LOCKSTEP_TOKEN`. Do not put it in this file. A token that already carries a scheme (`Basic xyz`) is sent verbatim, and constructor `headers` override the default headers except the body `Content-Type`, which the encoder owns, for APIs whose keys go raw in `Authorization`."
        : "From a consumer project, install this kit path for TypeScript or Python. This API does not declare authentication.",
      "",
      auth
        ? `The TypeScript SDK reads \`${envPrefix}_API_KEY\` and \`${envPrefix}_BASE_URL\` when the client is built without a key or a base URL. The examples below pass both from \`LOCKSTEP_TOKEN\` and \`LOCKSTEP_BASE_URL\`, the names the CLI, the MCP server and the Python SDK read.`
        : `The TypeScript SDK reads \`${envPrefix}_BASE_URL\` when the client is built without a base URL. The examples below pass it from \`LOCKSTEP_BASE_URL\`, the name the CLI, the MCP server and the Python SDK read.`,
      "",
      "TypeScript:",
      "",
      "```bash",
      `pnpm add /path/to/${packageName}-kit`,
      "```",
      "",
      "Python:",
      "",
      "```bash",
      `python -m pip install /path/to/${names.pythonDistribution}-kit`,
      "```",
      "",
      "<!-- lockstep:examples:start -->",
      "",
    );
    if (example.runnable && example.expected !== undefined) {
      const json = JSON.stringify(example.expected, null, 2);
      lines.push(
        "### TypeScript",
        "",
        "```ts",
        `import { ${className} } from ${JSON.stringify(packageName)};`,
        "",
        `const client = new ${className}({`,
        `  baseUrl: ${fallback},`,
        ...(auth ? ["  token: process.env.LOCKSTEP_TOKEN,"] : []),
        "});",
        example.ts,
        "console.log(JSON.stringify(row, null, 2));",
        "```",
        "",
        "Expected output from the Lockstep reference server:",
        "",
        "```json",
        json,
        "```",
        "",
        "### Python",
        "",
        "```python",
        "import json",
        "import os",
        `from ${pythonImport} import ${className}`,
        "",
        `client = ${className}(os.environ.get("LOCKSTEP_BASE_URL") or ${JSON.stringify(api.baseUrl)}${auth ? ', token=os.environ.get("LOCKSTEP_TOKEN")' : ""})`,
        example.py,
        "print(json.dumps(row, indent=2))",
        "```",
        "",
        `The default import is sync. \`${asyncClientClassName(api)}\` is the async client. Both share types. A fresh temporary generation represents both in \`lockstep check\`; that command does not read this kit.`,
        "",
        "Expected output from the Lockstep reference server:",
        "",
        "```json",
        json,
        "```",
        "",
        "### Python async",
        "",
        "```python",
        "import asyncio",
        "import json",
        "import os",
        `from ${pythonImport} import ${asyncClientClassName(api)}`,
        "",
        "async def main():",
        `    async with ${asyncClientClassName(api)}(os.environ.get("LOCKSTEP_BASE_URL") or ${JSON.stringify(api.baseUrl)}${auth ? ', token=os.environ.get("LOCKSTEP_TOKEN")' : ""}) as client:`,
        `        ${example.py.replace(/^row = /, "row = await ")}`,
        "        print(json.dumps(row, indent=2))",
        "",
        "asyncio.run(main())",
        "```",
        "",
        "Expected output from the Lockstep reference server:",
        "",
        "```json",
        json,
        "```",
        "",
      );
    } else {
      lines.push(
        "### TypeScript (unrunnable)",
        "",
        "```ts",
        "// unrunnable",
        `import { ${className} } from ${JSON.stringify(packageName)};`,
        example.ts,
        "```",
        "",
        "### Python (unrunnable)",
        "",
        "```python",
        "# unrunnable",
        "import os",
        `from ${pythonImport} import ${className}`,
        example.py,
        "```",
        "",
      );
    }
    lines.push(
      "### Go (unrunnable)",
      "",
      "Generated Go is outside the conformance guarantee.",
      "",
      "```go",
      "// unrunnable",
      `package main`,
      `// ${className} is generated in sdk.go. This example is not executed.`,
      "```",
      "",
      "<!-- lockstep:examples:end -->",
      "",
    );
  }
  lines.push(...errorDocs(packageName));
  lines.push(
    "## Native and raw surfaces",
    "",
    "Resource methods are the primary autocomplete surface. TypeScript exports each resource class. Python exports matching sync and async resource classes with keyword-first snake_case methods. Positional body and query bags are a breaking change on resource methods; `client.raw` keeps the exact positional operation surface.",
    "",
    "`client.raw` keeps the generated operation methods available for compatibility and exact wire-level integration. CLI, MCP, docs, and both SDKs use the names recorded in `surface-manifest.json`.",
    "",
    "By default Python resource methods hand back the decoded JSON body exactly like TypeScript. Pass `validate=True` or `strict_response_validation=True` and responses parse into exported Pydantic v2 models; unknown response fields are preserved, and `strict_response_validation=True` rejects coercion. Raw methods always return decoded JSON.",
    "",
  );
  if (kitValidationTables(api)) {
    lines.push(
      "## Validation",
      "",
      "Off by default: the typed surface already says what the server promised. Pass `validate: true` (TypeScript) or `validate=True` (Python) to the constructor and every JSON response is checked against the spec's success schema; a missing required field or a retyped value throws `ValidationError` naming the path. Unknown extra fields pass. Streams, GraphQL, and responses with a vendor-specific success media type are not validated.",
      "",
    );
  }
  lines.push(...idempotencyDocs(api, pythonImport, naming));
  lines.push(
    "## Ownership",
    "",
    auth
      ? "You own this folder. Nothing here requires calling Lockstep. Token is `LOCKSTEP_TOKEN`. Do not commit it."
      : "You own this folder. Nothing here requires calling Lockstep. This API does not declare authentication.",
    "",
    "## Regenerate",
    "",
    `Keep \`${sourceName}\` and \`lockstep.yaml\` in this folder.`,
    graphqlSource
      ? "When generation starts from a GraphQL file, `schema.graphql` is a copy of that input SDL, with a final newline added when needed. It is not emitted from the IR."
      : "When generation starts from an OpenAPI file, `openapi.yaml` is a copy of that input text, with a final newline added when needed. It is not emitted from the IR.",
    "",
    "```bash",
    "lockstep generate",
    "```",
    "",
    "That rewrites the surfaces in place. Review the diff. Then `lockstep check`.",
    "",
    "## Publish",
    "",
    "First release:",
    "",
    "```bash",
    "lockstep publish --npm --pypi --initial-release",
    "```",
    "",
    "Later releases must pass the previous reviewed manifest:",
    "",
    "```bash",
    "lockstep publish --npm --pypi --previous-manifest /path/to/previous-release-manifest.json",
    "```",
    "",
    "Dry run by default: it proves the kit strict-compiles, builds the artifacts, and shows what would upload. Add `--live` to publish the same proved bytes with your own npm and twine credentials. The version comes from the spec when it is semver, else from `publish.version` in `lockstep.yaml`.",
    "",
    "For the first CI release, review and commit `.lockstep-initial-release.json` with these exact contents:",
    "",
    "```json",
    initialReleaseAttestation,
    "```",
    "",
    "The attestation binds the first release to this version and IR hash. Later CI runs read the previous `release-manifest.json` from Git history and ignore the attestation.",
    "",
    "## Maintenance",
    "",
    "On every spec change:",
    "",
    `1. Update \`${sourceName}\`.`,
    "2. `lockstep generate`",
    "3. `lockstep check` regenerates fresh temporary surfaces from that spec and runs four sampled checks against its reference server. It does not read this kit or its lockfile.",
    "4. `lockstep diff --observe` records predicted drift.",
    "5. `lockstep audit` compares published clients to live HTTP after adapters are wired.",
    "",
    "Copy `ci/lockstep.yml` into `.github/workflows/` to run that loop on every pull request.",
    "",
    "## Limits",
    "",
    "This kit ships generated surfaces. It does not claim to beat a hand-written SDK. Go is generated only and is not executed. `lockstep check` supplies sampled evidence about a fresh temporary regeneration, not the exact files in this folder.",
    "",
  );
  const webhooks = api.webhooks;
  if (webhooks?.events.length) {
    const signature = webhooks.signature;
    lines.push(
      "## Webhooks",
      "",
      `Inbound. Your server receives these: ${webhooks.events.map((event) => `\`${event.name}\``).join(", ")}.`,
      "",
    );
    if (signature) {
      lines.push(
        `Deliveries are signed with ${signature.algorithm} over \`${signature.signedPayload}\`. The secret comes from \`${signature.secretEnv}\`. Do not commit it.`,
        "",
        "Pass the raw request body. A re-serialized object is not the bytes that were signed. Every failure throws or raises; there is no return value that means unverified.",
        "",
        "```ts",
        "// unrunnable",
        `import { verifyWebhook, WebhookVerificationError } from ${JSON.stringify(`${packageName}/webhooks`)};`,
        "",
        "try {",
        "  const event = verifyWebhook(rawBody, request.headers);",
        "} catch (error) {",
        "  if (error instanceof WebhookVerificationError) return new Response(null, { status: 400 });",
        "  throw error;",
        "}",
        "```",
        "",
        "```python",
        "# unrunnable",
        `from ${pythonImport}.webhooks import WebhookVerificationError, verify_webhook`,
        "",
        "try:",
        "    event = verify_webhook(raw_body, request.headers)",
        "except WebhookVerificationError:",
        "    return Response(status_code=400)",
        "```",
        "",
        "Go is generated only and gets no verifier. A signature check we do not execute is not proof.",
        "",
      );
    } else {
      lines.push(
        "No signature scheme is declared, so this kit ships payload types and no verifier. Add `webhooks.signature` to `lockstep.yaml` and regenerate. Lockstep does not guess a vendor scheme.",
        "",
      );
    }
  }
  lines.push("## Resources", "");
  const compact = api.source.operationCount > COMPACT_DOCS_OPS;
  const spelling = cliSpelling(api, aliasesMap, naming);
  for (const [group, rows] of groupSurfaceEntries(api, "js", naming)) {
    const namespace = spelling.resource(group);
    lines.push(`### ${namespace}`, "");
    if (compact) {
      const verbs = rows.map(({ resource, op }) => spelling.verb(group, aliasName(aliasesMap, resource, op)));
      lines.push(`${rows.length} operations: ${verbs.slice(0, 24).join(", ")}${verbs.length > 24 ? ", …" : ""}`);
      lines.push("");
      continue;
    }
    for (const { resource, op } of rows) {
      const verb = spelling.verb(group, aliasName(aliasesMap, resource, op));
      const extras = [
        ...op.headerParams.map((param) => `header ${param.name}`),
        ...op.cookieParams.map((param) => `cookie ${param.name}`),
      ];
      const label = op.summary ?? `${namespace} ${verb}`;
      lines.push(`- \`${namespace} ${verb}\` - \`${op.method.toUpperCase()} ${op.path}\` - ${label}${extras.length ? ` (${extras.join(", ")})` : ""}`);
    }
    lines.push("");
  }
  if (compact) {
    lines.push("## Agents", "", `Generated \`mcp.ts\` is a code-mode dispatch module with two tool definitions, \`search\` and \`execute\`, over the full catalog. Search returns at most ${MCP_CLASSIC_MAX} catalog rows per call. It has no JSON-RPC transport or server entrypoint. Do not load every operation into context.`, "");
  }
  return `${lines.join("\n")}\n`;
}

function generateQuickstarts(api: ApiIR, publish?: PublishConfig, naming?: NamingOverlay): Record<string, string> {
  const names = packageNames(api, publish);
  const className = clientClassName(api);
  const asyncClass = asyncClientClassName(api);
  const example = exampleCall(api, naming);
  const auth = authOf(api).kind !== "none";
  const runnableTs = example?.runnable
    ? example.ts
    : 'throw new Error("this API has no deterministic quickstart operation; choose an operation from README.md");';
  const runnablePy = example?.runnable
    ? example.py
    : 'raise RuntimeError("this API has no deterministic quickstart operation; choose an operation from README.md")';
  const runnableAsyncPy = runnablePy.replace(/^row = /, "row = await ");
  const pyClientArgs = "base_url";
  const checkBody = JSON.stringify(example?.checkBody ?? null);
  const expected = JSON.stringify(example?.expected ?? null);
  const checkStatus = example?.checkStatus ?? 200;
  const checkAuth = example?.checkAuth ?? [];
  const checkAuthTs = JSON.stringify(Object.fromEntries(checkAuth.map(({ name, kind }) => [
    name,
    kind === "bearer"
      ? { kind, token: "lockstep-check" }
      : kind === "apiKey"
        ? { kind, value: "lockstep-check" }
        : { kind: "basic", username: "lockstep-check", password: "" },
  ])));
  const pyAuthTypes = [...new Set(checkAuth.map(({ kind }) => kind === "bearer" ? "BearerAuth" : kind === "apiKey" ? "ApiKeyAuth" : "BasicAuth"))];
  const checkAuthPy = `{${checkAuth.map(({ name, kind }) => {
    const value = kind === "bearer"
      ? 'BearerAuth("lockstep-check")'
      : kind === "apiKey"
        ? 'ApiKeyAuth("lockstep-check")'
        : 'BasicAuth("lockstep-check")';
    return `${JSON.stringify(name)}: ${value}`;
  }).join(", ")}}`;
  const pythonServer = `CHECKING = "--check" in sys.argv
EXPECTED = json.loads(${JSON.stringify(expected)})
CHECK_BODY = ${JSON.stringify(checkBody)}.encode("utf-8")
CHECK_STATUS = ${checkStatus}


class CheckHandler(BaseHTTPRequestHandler):
    def handle_request(self):
        self.send_response(CHECK_STATUS)
        self.send_header("content-type", "application/json")
        self.end_headers()
        if CHECK_STATUS not in (204, 205):
            self.wfile.write(CHECK_BODY)

    do_GET = handle_request
    do_POST = handle_request
    do_PUT = handle_request
    do_PATCH = handle_request
    do_DELETE = handle_request

    def log_message(self, format, *args):
        pass


def start_check_server():
    if not CHECKING:
        return None, None
    server = ThreadingHTTPServer(("127.0.0.1", 0), CheckHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread
`;
  return {
    "tests/smoke.mjs": `import { ${className} } from ${JSON.stringify(names.npm)};

const client = new ${className}({ baseUrl: "http://127.0.0.1:1" });
if (typeof client !== "object") throw new Error("package did not export ${className}");
client.close();
console.log(JSON.stringify({ client: ${JSON.stringify(className)}, ok: true }));
`,
    "tests/smoke.py": `from ${names.pythonImport} import ${className}


with ${className}("http://127.0.0.1:1") as client:
    if client.__class__.__name__ != ${JSON.stringify(className)}:
        raise RuntimeError("package did not export ${className}")
print(${JSON.stringify(JSON.stringify({ client: className, ok: true }))})
`,
    "tests/typecheck.py": `# pyright: strict
from ${names.pythonImport} import ApiKeyAuth, Async${className}, BasicAuth, BearerAuth, ${className}, Upload


def build_sync_client() -> ${className}:
    """Construct a typed sync client from the installed distribution."""
    return ${className}("https://api.example.test")


def build_async_client() -> Async${className}:
    """Construct a typed async client from the installed distribution."""
    return Async${className}("https://api.example.test")


def build_credentials() -> tuple[BearerAuth, ApiKeyAuth, BasicAuth]:
    """Construct every public credential type."""
    return BearerAuth("token"), ApiKeyAuth("key"), BasicAuth("user")


def build_upload() -> Upload:
    """Construct a typed multipart upload."""
    return Upload(b"payload", "payload.bin")
`,
    "quickstart.mjs": `import { createServer } from "node:http";
import { ${className} } from ${JSON.stringify(names.npm)};

function stableJson(value) {
  if (Array.isArray(value)) return value.map(stableJson);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableJson(value[key])]));
  }
  return value;
}

const checking = process.argv.includes("--check");
const checkAuth = ${checkAuthTs};
const expected = ${expected};
const checkBody = ${checkBody};
const server = checking ? createServer((_request, response) => {
  response.statusCode = ${checkStatus};
  response.setHeader("content-type", "application/json");
  response.end(${checkStatus === 204 || checkStatus === 205 ? "undefined" : "JSON.stringify(checkBody)"});
}) : undefined;
if (server) await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
const address = server?.address();
const baseUrl = address && typeof address === "object"
  ? "http://127.0.0.1:" + address.port
  : process.env.LOCKSTEP_BASE_URL ?? ${JSON.stringify(api.baseUrl)};
const client = new ${className}({
  baseUrl,
${auth ? '  token: checking ? (Object.keys(checkAuth).length ? undefined : "lockstep-check") : process.env.LOCKSTEP_TOKEN,\n  auth: checking && Object.keys(checkAuth).length ? checkAuth : undefined,\n' : ""}});
try {
  ${runnableTs}
  const actualJson = JSON.stringify(stableJson(row));
  if (checking && actualJson !== JSON.stringify(stableJson(expected))) throw new Error("quickstart result did not match the generated check oracle");
  console.log(actualJson);
} finally {
  client.close();
  if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
`,
    "quickstart.py": `import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from ${names.pythonImport} import ${[className, ...pyAuthTypes].join(", ")}

${pythonServer}

def json_default(value):
    dump = getattr(value, "model_dump", None)
    if callable(dump):
        return dump(mode="json", by_alias=True, exclude_unset=True)
    raise TypeError(f"Object of type {value.__class__.__name__} is not JSON serializable")


def json_value(value):
    return json.loads(json.dumps(value, default=json_default, sort_keys=True, separators=(",", ":")))


CHECK_AUTH = ${checkAuthPy}
server, thread = start_check_server()
base_url = f"http://127.0.0.1:{server.server_port}" if server else os.environ.get("LOCKSTEP_BASE_URL") or ${JSON.stringify(api.baseUrl)}
try:
    with ${className}(${pyClientArgs}, auth=CHECK_AUTH if CHECKING and CHECK_AUTH else None${auth ? ', token=(None if CHECK_AUTH else "lockstep-check") if CHECKING else os.environ.get("LOCKSTEP_TOKEN")' : ""}) as client:
        ${runnablePy}
        actual = json_value(row)
        if CHECKING and actual != EXPECTED:
            raise RuntimeError("quickstart result did not match the generated check oracle")
        print(json.dumps(actual, sort_keys=True, separators=(",", ":")))
finally:
    if server:
        server.shutdown()
        server.server_close()
        thread.join()
`,
    "quickstart_async.py": `import asyncio
import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from ${names.pythonImport} import ${[asyncClass, ...pyAuthTypes].join(", ")}

${pythonServer}

def json_default(value):
    dump = getattr(value, "model_dump", None)
    if callable(dump):
        return dump(mode="json", by_alias=True, exclude_unset=True)
    raise TypeError(f"Object of type {value.__class__.__name__} is not JSON serializable")


def json_value(value):
    return json.loads(json.dumps(value, default=json_default, sort_keys=True, separators=(",", ":")))


async def main():
    CHECK_AUTH = ${checkAuthPy}
    server, thread = start_check_server()
    base_url = f"http://127.0.0.1:{server.server_port}" if server else os.environ.get("LOCKSTEP_BASE_URL") or ${JSON.stringify(api.baseUrl)}
    try:
        async with ${asyncClass}(${pyClientArgs}, auth=CHECK_AUTH if CHECKING and CHECK_AUTH else None${auth ? ', token=(None if CHECK_AUTH else "lockstep-check") if CHECKING else os.environ.get("LOCKSTEP_TOKEN")' : ""}) as client:
            ${runnableAsyncPy}
            actual = json_value(row)
            if CHECKING and actual != EXPECTED:
                raise RuntimeError("quickstart result did not match the generated check oracle")
            print(json.dumps(actual, sort_keys=True, separators=(",", ":")))
    finally:
        if server:
            server.shutdown()
            server.server_close()
            thread.join()


asyncio.run(main())
`,
  };
}

function generateSkill(resource: Resource, aliasesMap: Map<string, string>, naming?: NamingOverlay): string {
  // The advertised command must match the dispatcher, overlay renames included.
  const ns = resource.operations[0] ? surfaceNs(resource.operations[0], "js", naming, resource.name) : resource.name;
  const ops = resource.operations
    .map((op) => {
      const verb = aliasName(aliasesMap, resource, op);
      const headers = op.headerParams.map((param) => param.name).join(", ");
      return `- \`${ns} ${verb}\`: ${op.method.toUpperCase()} ${op.path}${op.summary ? ` - ${op.summary}` : ""}${headers ? ` Headers: ${headers}.` : ""}`;
    })
    .join("\n");
  return `# ${ns}

Use this command family when the task is about ${resource.singular} records.

${ops}

Prefer \`--json\` for agents. Use \`--jsonl\` for lists.
Do not invent identifiers. If a required path parameter is missing, ask.
`;
}

function generateCodeModeSkill(api: ApiIR, naming?: NamingOverlay): string {
  const names = api.resources.map((resource) =>
    resource.operations[0] ? surfaceNs(resource.operations[0], "js", naming, resource.name) : resource.name,
  );
  const shown = names.slice(0, 40).join(", ");
  const more = names.length > 40 ? `, and ${names.length - 40} more` : "";
  const requiredAuth = mcpRequiredAuth(api);
  const singleLegacy = requiredAuth.entries.length === 1 && requiredAuth.entries[0]!.name === requiredAuth.legacy;
  const authNote = !requiredAuth.entries.length
    ? " This API does not declare authentication."
    : singleLegacy
      ? " Token is `LOCKSTEP_TOKEN`."
      : ` Credentials come from the environment, one variable per scheme: ${requiredAuth.entries
          .map(({ name, env }) => `\`${env}\` fills ${name}${name === requiredAuth.legacy ? " (or set `LOCKSTEP_TOKEN`)" : ""}`)
          .join("; ")}. Never write them into this folder.`;
  return `# ${api.name} code mode

Do not load every endpoint into context. This API has ${api.source.operationCount} operations on ${api.resources.length} resources.

## MCP

Two tools.${authNote}

1. \`search\`: pass a JavaScript async function. \`spec\` is the catalog ({resource, verb, method, path, summary, pathParams, queryParams, body, operationId}). Return only matching rows.
2. \`execute\`: pass a JavaScript async function. \`client\` is the generated SDK. Call \`client[resource][verb]\` using the catalog verb. For no token, \`new Client({ baseUrl: options.baseUrl })\`.

Example search: \`async () => spec.filter((op) => op.resource === "customers")\`
Example execute: \`${executeExample(api)}\`

## CLI

\`<resource> <verb> --json\`. Resources include ${shown}${more}.

Prefer \`--json\` for agents. Use \`--jsonl\` for lists.
Do not invent identifiers. If a required path parameter is missing, ask.
`;
}

export interface GenerateResult {
  files: Record<string, string>;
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

function generateKitProject(api: ApiIR, floor: string, mode: McpMode): string {
  const auth = authOf(api).kind !== "none";
  const sourceName = kitSourceName(api);
  return `# ${api.name} kit. You own this folder.
${auth ? "# Token comes from the environment named in api.tokenEnv. Do not commit it.\n" : ""}

name: ${JSON.stringify(api.name)}

api:
  spec: ./${sourceName}
${auth ? "  tokenEnv: LOCKSTEP_TOKEN\n" : ""}

generate:
  out: .
${mode === "classic" ? "  mcp: classic\n" : ""}
python:
  floor: ${JSON.stringify(floor)}
${kitWebhooksBlock(api)}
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

const WEBHOOK_DIGESTS: Record<WebhookAlgorithm, { hash: string; hexLength: number }> = {
  "hmac-sha256": { hash: "sha256", hexLength: 64 },
  "hmac-sha512": { hash: "sha512", hexLength: 128 },
};

function webhookEventNames(api: ApiIR, alias: (name: string) => string, taken: Set<string>): Map<string, string> {
  const used = new Set(taken);
  const names = new Map<string, string>();
  for (const event of api.webhooks?.events ?? []) {
    names.set(event.name, uniqueIdent(`${pascalTypeName(alias(event.name))}Event`, used));
  }
  return names;
}

/** Named schemas the payload types lean on. They already live in the generated SDK. */
function webhookSchemaImports(api: ApiIR): string[] {
  const refs = new Set<string>();
  for (const event of api.webhooks?.events ?? []) collectSchemaRefs(event.body, refs);
  return [...refs].filter((name) => api.schemas[name]).sort();
}

function generateWebhooksTs(api: ApiIR): string {
  const webhooks = api.webhooks;
  if (!webhooks?.events.length) return "";
  const aliases = schemaAliases(api);
  const imported = webhookSchemaImports(api).map((name) => aliases.get(name) ?? schemaTypeName(name));
  const eventNames = webhookEventNames(api, schemaTypeName, new Set([...imported, ...TS_TYPE_RESERVED, "WebhookEvent"]));
  const payloads = webhooks.events.map((event) => {
    const ident = eventNames.get(event.name) ?? "WebhookPayload";
    const doc = event.summary ?? event.description;
    return `${doc ? `/** ${docText(doc)} */\n` : ""}export type ${ident} = ${tsType(event.body, aliases)};`;
  });
  const union = webhooks.events.map((event) => eventNames.get(event.name) ?? "unknown").join(" | ");
  const signature = webhooks.signature;
  const imports = [
    ...(signature ? [`import { createHmac, timingSafeEqual } from "node:crypto";`] : []),
    ...(imported.length ? [`import type { ${imported.join(", ")} } from "./sdk.ts";`] : []),
  ];
  const head = `// Inbound. Your server receives these; it does not call them.
// Event names: ${webhooks.events.map((event) => event.name).join(", ")}.
${imports.length ? `${imports.join("\n")}\n\n` : ""}${payloads.join("\n\n")}

export type WebhookEvent = ${union};
`;
  if (!signature) {
    return `${head}
// No signature scheme is declared. Add \`webhooks.signature\` to lockstep.yaml
// and regenerate to get a verifier. Lockstep does not guess a vendor scheme.
`;
  }
  const digest = WEBHOOK_DIGESTS[signature.algorithm];
  return `${head}
/** A delivery failed verification. The reason never carries the secret or the signature. */
export class WebhookVerificationError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "WebhookVerificationError";
  }
}

export interface WebhookHeaderBag {
  get(name: string): string | null | undefined;
}

export type WebhookHeaders = WebhookHeaderBag | Record<string, string | string[] | undefined>;

export interface VerifyWebhookOptions {
  /** Defaults to process.env.${signature.secretEnv}. */
  secret?: string;
  /** Seconds since the epoch. Defaults to the clock. */
  nowSeconds?: number;
}

const SIGNATURE_HEADER = ${JSON.stringify(signature.header.toLowerCase())};
const TIMESTAMP_HEADER = ${JSON.stringify(signature.timestampHeader.toLowerCase())};
const SIGNATURE_PREFIX = ${JSON.stringify(signature.prefix ?? "")};
const SIGNED_PAYLOAD = ${JSON.stringify(signature.signedPayload)};
const TOLERANCE_SECONDS = ${signature.toleranceSeconds};
const DIGEST_HEX_LENGTH = ${digest.hexLength};

function headerValue(headers: WebhookHeaders, name: string): string | undefined {
  const bag = headers as WebhookHeaderBag;
  if (typeof bag.get === "function") {
    const found = bag.get(name);
    return typeof found === "string" ? found : undefined;
  }
  let seen: string | undefined;
  for (const [key, value] of Object.entries(headers as Record<string, string | string[] | undefined>)) {
    if (key.toLowerCase() !== name) continue;
    // A repeated header lets a sender pick which copy we read. Refuse to choose.
    if (seen !== undefined || Array.isArray(value)) return undefined;
    if (typeof value === "string") seen = value;
  }
  return seen;
}

function reject(reason: string): never {
  throw new WebhookVerificationError(reason);
}

/**
 * Verifies one delivery and returns its payload.
 *
 * Pass the raw request body. A re-serialized object is not the bytes that were
 * signed. Every failure throws ${"`WebhookVerificationError`"}: there is no return value
 * that means "unverified".
 */
export function verifyWebhook(
  body: string | Uint8Array,
  headers: WebhookHeaders,
  options: VerifyWebhookOptions = {},
): WebhookEvent {
  const secret = options.secret ?? process.env.${signature.secretEnv};
  if (!secret) reject("no webhook secret; set ${signature.secretEnv}");
  const provided = headerValue(headers, SIGNATURE_HEADER);
  if (!provided) reject("missing signature header");
  if (!provided.startsWith(SIGNATURE_PREFIX)) reject("signature does not carry the ${signature.algorithm} prefix");
  const encoded = provided.slice(SIGNATURE_PREFIX.length);
  if (encoded.length !== DIGEST_HEX_LENGTH || !/^[0-9a-fA-F]+$/.test(encoded)) {
    reject("signature is not a ${signature.algorithm} digest");
  }
  const timestamp = headerValue(headers, TIMESTAMP_HEADER);
  if (!timestamp || !/^[0-9]+$/.test(timestamp)) reject("missing or unreadable timestamp header");
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > TOLERANCE_SECONDS) reject("timestamp outside the accepted window");
  const text = typeof body === "string" ? body : Buffer.from(body).toString("utf8");
  const signed = SIGNED_PAYLOAD.replaceAll("{timestamp}", () => timestamp).replaceAll("{body}", () => text);
  const expected = createHmac(${JSON.stringify(digest.hash)}, secret).update(signed, "utf8").digest();
  if (!timingSafeEqual(Buffer.from(encoded, "hex"), expected)) reject("signature does not match");
  try {
    return JSON.parse(text) as WebhookEvent;
  } catch {
    reject("verified delivery carried a body that is not JSON");
  }
}
`;
}

function generateWebhooksPy(api: ApiIR, pythonFloor: string): string {
  const webhooks = api.webhooks;
  if (!webhooks?.events.length) return "";
  const pep604 = usesPep604(parsePythonFloor(pythonFloor));
  const aliases = pySchemaAliases(api);
  const imported = webhookSchemaImports(api).map((name) => aliases.get(name) ?? pyIdent(name));
  const eventNames = webhookEventNames(api, pyIdent, new Set([...imported, ...PY_TYPE_RESERVED, "WebhookEvent"]));
  const payloads = webhooks.events.map((event) => {
    const ident = eventNames.get(event.name) ?? "WebhookPayload";
    return `${ident} = ${pyType(event.body, aliases, false, pep604)}`;
  });
  const union = pyUnion(
    webhooks.events.map((event) => eventNames.get(event.name) ?? "object"),
    pep604,
  );
  const signature = webhooks.signature;
  const imports = [
    ...(signature ? ["import hashlib", "import hmac", "import json", "import os", "import time"] : []),
    ...(pep604 ? [] : ["from typing import Optional, Union"]),
    ...(imported.length ? [`from sdk import ${imported.join(", ")}`] : []),
  ];
  const head = `"""Inbound. Your server receives these; it does not call them.

Event names: ${webhooks.events.map((event) => event.name).join(", ")}.
"""

from __future__ import annotations

${imports.join("\n")}

${payloads.join("\n")}

WebhookEvent = ${union}
`;
  if (!signature) {
    return `${head}
# No signature scheme is declared. Add \`webhooks.signature\` to lockstep.yaml
# and regenerate to get a verifier. Lockstep does not guess a vendor scheme.
`;
  }
  const digest = WEBHOOK_DIGESTS[signature.algorithm];
  const optStr = pyOptional("str", pep604);
  const optFloat = pyOptional("float", pep604);
  return `${head}
SIGNATURE_HEADER = ${JSON.stringify(signature.header.toLowerCase())}
TIMESTAMP_HEADER = ${JSON.stringify(signature.timestampHeader.toLowerCase())}
SIGNATURE_PREFIX = ${JSON.stringify(signature.prefix ?? "")}
SIGNED_PAYLOAD = ${JSON.stringify(signature.signedPayload)}
TOLERANCE_SECONDS = ${signature.toleranceSeconds}
DIGEST_HEX_LENGTH = ${digest.hexLength}
HEX_DIGITS = "0123456789abcdefABCDEF"


class WebhookVerificationError(Exception):
    """A delivery failed verification. The reason never carries the secret or the signature."""


def _header_value(headers: object, name: str) -> ${optStr}:
    items = getattr(headers, "items", None)
    if callable(items):
        seen = None
        for key, value in items():
            if str(key).lower() != name:
                continue
            # A repeated header lets a sender pick which copy we read. Refuse to choose.
            if seen is not None:
                return None
            seen = value
        return seen if isinstance(seen, str) else None
    getter = getattr(headers, "get", None)
    if callable(getter):
        found = getter(name)
        return found if isinstance(found, str) else None
    return None


def verify_webhook(
    body: object,
    headers: object,
    secret: ${optStr} = None,
    now_seconds: ${optFloat} = None,
) -> WebhookEvent:
    """Verify one delivery and return its payload.

    Pass the raw request body. A re-serialized object is not the bytes that were
    signed. Every failure raises WebhookVerificationError: there is no return
    value that means "unverified".
    """
    key = secret if secret is not None else os.environ.get(${JSON.stringify(signature.secretEnv)})
    if not key:
        raise WebhookVerificationError("no webhook secret; set ${signature.secretEnv}")
    provided = _header_value(headers, SIGNATURE_HEADER)
    if not provided:
        raise WebhookVerificationError("missing signature header")
    if not provided.startswith(SIGNATURE_PREFIX):
        raise WebhookVerificationError("signature does not carry the ${signature.algorithm} prefix")
    encoded = provided[len(SIGNATURE_PREFIX):]
    if len(encoded) != DIGEST_HEX_LENGTH or any(char not in HEX_DIGITS for char in encoded):
        raise WebhookVerificationError("signature is not a ${signature.algorithm} digest")
    stamp = _header_value(headers, TIMESTAMP_HEADER)
    if not stamp or not (stamp.isascii() and stamp.isdigit()):
        raise WebhookVerificationError("missing or unreadable timestamp header")
    now = time.time() if now_seconds is None else now_seconds
    if abs(now - int(stamp)) > TOLERANCE_SECONDS:
        raise WebhookVerificationError("timestamp outside the accepted window")
    text = body.decode("utf-8") if isinstance(body, (bytes, bytearray)) else str(body)
    signed = SIGNED_PAYLOAD.replace("{timestamp}", stamp).replace("{body}", text)
    expected = hmac.new(key.encode("utf-8"), signed.encode("utf-8"), hashlib.${digest.hash}).hexdigest()
    if not hmac.compare_digest(expected, encoded.lower()):
        raise WebhookVerificationError("signature does not match")
    try:
        return json.loads(text)
    except ValueError:
        raise WebhookVerificationError("verified delivery carried a body that is not JSON") from None
`;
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
  const sanitize = options?.sanitizeIds !== false;
  const pythonFloor = parsePythonFloor(options?.pythonFloor).text;
  const naming = namingFromLock(api, options?.lockfile, options?.naming);
  setLockForAliases(api, options?.lockfile);
  const lock = buildLockfile(api, { naming: options?.naming, lockfile: options?.lockfile });
  // The written lock pins the surfaces' final aliases; computing the maps here
  // is deterministic and identical to what the emitters below derive.
  {
    const jsAliases = resourceAliasMaps(api, "js", sanitize, methodIds(api, "js", sanitize, naming), naming);
    const pyAliases = resourceAliasMaps(api, "py", sanitize, methodIds(api, "py", sanitize, naming), naming);
    recordAliases(lock, api, (resource, op, lang) => (lang === "js" ? jsAliases : pyAliases).get(opKey(resource, op)));
  }
  const surfacePlan = buildSurfacePlan(api, sanitize, naming);
  let sdkMarked = generateTsSdkMarked(api, sanitize, naming, options?.style, lock, tsSdkBrand(api, options?.publish));
  let sdkPy = generatePySdk(api, options?.pythonLie, sanitize, pythonFloor, naming, options?.style, lock);
  if (naming.errors) {
    sdkMarked = applyErrorNames(sdkMarked, naming.errors);
    sdkPy = applyErrorNames(sdkPy, naming.errors);
  }
  // One emitter, two layouts: sdk.ts is the modules joined, sdk/ is the modules apart.
  const sdkTs = stripTsModuleMarks(sdkMarked);
  const sdkModules = tsSdkModuleFiles(sdkMarked, TS_MODULE_MARK);
  const cliTs = generateCli(api, sanitize, naming);
  const mcpTs = mode === "classic" ? generateClassicMcp(api, sanitize, naming) : generateMcp(api, sanitize, naming);
  const webhooksTs = api.webhooks?.events.length ? generateWebhooksTs(api) : undefined;
  const webhooksPy = api.webhooks?.events.length ? generateWebhooksPy(api, pythonFloor) : undefined;
  const artifacts = packageArtifactFiles(
    api,
    { sdkTs, sdkPy, cliTs, mcpTs, sdkModules, ...(webhooksTs ? { webhooksTs } : {}), ...(webhooksPy ? { webhooksPy } : {}) },
    {
      publish: options?.publish,
      version: kitVersion(api, options?.publish?.version),
      pythonRequires: pythonRequires(parsePythonFloor(pythonFloor)),
      description: packageDescription(api),
    },
  );
  const resolvedNames = packageNames(api, options?.publish);
  const version = kitVersion(api, options?.publish?.version);
  const files: Record<string, string> = {
    "sdk.ts": sdkTs,
    ...sdkModules,
    "sdk.py": sdkPy,
    "tsconfig.json": generateTsConfig(),
    "sdk.go": generateGoSdk(api),
    "cli.ts": cliTs,
    "mcp.ts": mcpTs,
    ...(api.webhooks?.events.length
      ? { "webhooks.ts": webhooksTs ?? "", "webhooks.py": webhooksPy ?? "" }
      : {}),
    "adapter.ts": generateAdapterTs(api),
    "adapter.py": generateAdapterPy(api),
    "README.md": generateDocs(api, options?.publish, naming),
    "CHANGELOG.md": renderChangelog(api, version),
    ...generateQuickstarts(api, options?.publish, naming),
    ...artifacts,
    "surface-manifest.json": `${JSON.stringify({ version: surfacePlan.version, operations: surfacePlan.operations, ...(surfacePlan.namespaces ? { namespaces: surfacePlan.namespaces } : {}) }, null, 2)}\n`,
    "AGENTS.md": generateAgentsMd(api, mode, sanitize, naming),
    "ci/lockstep.yml": renderReleaseWorkflow({
      publish: options?.publish ?? {},
      names: resolvedNames,
      version,
      pythonFloor,
      source: kitSourceName(api),
    }),
    "ci/canonicalize-npm.mjs": renderCanonicalNpmScript(),
    [LOCKFILE_NAME]: formatLockfile(lock),
  };
  if (options?.specText !== undefined) {
    files[kitSourceName(api)] = options.specText.endsWith("\n") ? options.specText : `${options.specText}\n`;
    files["lockstep.yaml"] = generateKitProject(api, pythonFloor, mode);
  }
  try {
    const irJson = JSON.stringify(api, null, 2);
    if (irJson.length < 1_500_000) files["ir.json"] = irJson;
    else files["ir.skipped.txt"] = `ir.json omitted (${irJson.length} bytes)\n`;
  } catch (error) {
    files["ir.skipped.txt"] = `ir.json omitted: ${error instanceof Error ? error.message : String(error)}\n`;
  }
  const skillIds = methodIds(api, "js", sanitize, naming);
  const skillAliases = resourceAliasMaps(api, "js", sanitize, skillIds, naming);
  if (api.resources.length > SKILL_PER_RESOURCE_MAX) {
    files["skills/code-mode/SKILL.md"] = generateCodeModeSkill(api, naming);
  } else {
    for (const resource of api.resources) {
      files[`skills/${resource.name}/SKILL.md`] = generateSkill(resource, skillAliases, naming);
    }
  }
  // The release manifest binds exact archive paths. The artifact manifest then
  // binds every generated byte except itself, avoiding a recursive hash.
  files["artifact-manifest.json"] = "";
  files["release-manifest.json"] = "";
  files["release-manifest.json"] = renderReleaseManifest(api, files, resolvedNames, version);
  files["artifact-manifest.json"] = renderArtifactManifest(api, files);
  return { files };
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
