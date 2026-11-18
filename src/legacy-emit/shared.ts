import { type ApiIR, type Operation, type Param, type Resource, type Schema, IDEMPOTENCY_HEADER, SAFE_METHODS } from "../ir.js";
import { jsIdent } from "../ident.js";
import { declaredArg, dispatchParams, pickUnionVariant, resolveSchema, scalarKind, UNRESOLVED_REF_TYPE } from "../schema.js";
import { seedId } from "../serve.js";
import { lookupUnit, operationSourceHash, operationUnitKey, type LockDocs, type Lockfile } from "../lockfile.js";
import type { GenerateStyle } from "../kit/options.js";

/** The idempotency rule is written here once and emitted into both languages. See DECISIONS.md. */
export const TS_UNSAFE_EXPR = SAFE_METHODS.map((method) => `method !== ${JSON.stringify(method)}`).join(" && ");
export const IDEMPOTENCY_HEADER_JSON = JSON.stringify(IDEMPOTENCY_HEADER);

/**
 * Error classes the generated module always emits at module scope (both languages use these
 * exact names). A vendor schema that sanitizes to one of them would produce two declarations
 * of the same identifier (TS2300 / TS2415), so schema naming reserves them.
 */
export const GENERATED_ERROR_TYPES = [
  "ApiError", "AuthenticationError", "ForbiddenError", "RateLimitError",
  "BadRequestError", "UnprocessableEntityError", "TimeoutError", "RequestAbortedError", "ApiConnectionError", "AuthProviderError",
  "InternalServerError", "ResponseDecodeError", "NotFoundError", "ConflictError",
  "LogicalError", "GraphqlError", "ValidationError",
];
export const GENERATED_TS_RUNTIME_TYPES = [
  "APIResponse", "APIResponseHandle", "APIPromise", "ClientOptions", "Fetch", "Transport", "TransportContext",
  "RetryContext", "RetryPolicy", "BearerAuth", "ApiKeyAuth", "BasicAuth", "AuthCredential",
  "AuthProvider", "AuthContext", "AuthSchemeSpec", "AuthRequirementSpec", "SSEStream", "PagePromise", "ListPage",
  "WebhookEvent", "WebhookHeaderBag", "WebhookHeaders", "WebhookVerificationError", "VerifyWebhookOptions",
];
export const GENERATED_PY_RUNTIME_TYPES = [
  "ApiResponse", "BearerAuth", "ApiKeyAuth", "BasicAuth", "AuthCredential", "AuthProvider",
  "AsyncAuthProvider", "AuthConfig", "AsyncAuthConfig", "RetryContext", "Backoff", "AsyncBackoff",
  "Sleep", "AsyncSleep", "AuthProviderError", "UnprocessableEntityError",
];

/** Instance members the emitted JS client owns. A resource accessor may not shadow one. */
export const JS_CLIENT_MEMBERS = new Set(["request", "requestResult", "send", "raw", "lastRequest", "lastResponse", "lastEventId", "options", "constructor", "close", "call", "execute", "withOptions", "checkResponse", "responseValidator"]);
/**
 * Instance members the emitted Python client owns (the request method is `_request`, so it is safe).
 * A resource named like one takes a suffix: an instance attribute would shadow the method.
 */
export const PY_CLIENT_MEMBERS = new Set(["raw", "last_request", "last_response", "with_raw_response", "with_options", "copy", "close", "aclose", "base_url", "max_retries", "timeout", "last_event_id"]);
export const TS_OPERATION_CONTROL_NAMES = new Set(["body", "query", "headers", "cookies", "opts", "urlPath"]);
export const PY_OPERATION_CONTROL_NAMES = new Set([
  "self", "body", "query", "headers", "cookies", "extra_body", "max_retries", "timeout", "idempotency_key", "last_event_id", "with_response",
]);
export const PYDANTIC_MODEL_RESERVED = new Set([
  "construct", "copy", "dict", "from_orm", "json", "parse_file", "parse_obj", "parse_raw", "schema", "schema_json", "update_forward_refs", "validate",
]);

/** Deterministic suffix so a resource accessor never collides with a built-in client member. */
export function reserveClientMember(name: string, reserved: Set<string>): string {
  if (!reserved.has(name)) return name;
  let n = 2;
  let out = `${name}_${n}`;
  while (reserved.has(out)) { n += 1; out = `${name}_${n}`; }
  return out;
}

/** Wire name of a required boolean ok/success discriminator on a 200 schema, else undefined. See DECISIONS.md. */
const LOGICAL_ERROR_DISCRIMINATORS = ["ok", "success"] as const;

export function logicalErrorDiscriminator(success: Schema, schemas: Record<string, Schema>): string | undefined {
  const object = resolveSchema(success, schemas);
  if (!object || object.kind !== "object") return undefined;
  for (const name of LOGICAL_ERROR_DISCRIMINATORS) {
    if (!object.required.includes(name)) continue;
    const prop = object.properties[name];
    if (prop && resolveSchema(prop, schemas)?.kind === "boolean") return name;
  }
  return undefined;
}

export function schemaTypeName(name: string): string {
  return jsIdent(name.replace(/\.(ya?ml|json)$/i, ""));
}

/** A status code reads as itself: `Error402`, `Error4XX`, `ErrorDefault`. */
export function statusSeg(code: string): string {
  const clean = code.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  return /^\d/.test(clean) ? clean : pascalTypeName(clean.toLowerCase());
}

export function pascalTypeName(raw: string): string {
  const ident = jsIdent(raw);
  const pascal = ident.replace(/(^|_)([A-Za-z0-9])/g, (_, __, ch: string) => ch.toUpperCase()).replace(/_/g, "");
  return pascal || "Op";
}

export function namedType(schema: Schema, aliases: Map<string, string>): string | undefined {
  if (schema.kind === "ref") return aliases.get(schema.name) ?? UNRESOLVED_REF_TYPE.ts;
  if (schema.kind === "object" && schema.name && aliases.has(schema.name)) {
    const ident = aliases.get(schema.name);
    if (!ident) return undefined;
    return schema.nullable ? `${ident} | null` : ident;
  }
  return undefined;
}

export function withTsNull(schema: Schema, inner: string): string {
  if (schema.kind === "any" || !schema.nullable || /\| null\b/.test(inner)) return inner;
  return `${inner} | null`;
}

/**
 * Where hoisted interfaces accumulate while one file's types are rendered. `emitParamTypes`
 * prints them at module level, so a body is written once and referred to by name after that.
 */
export interface TypeRegistry {
  types: Map<string, string>;
  used: Set<string>;
  /** Wanted name to the name it actually took, so one position always renders as one type. */
  taken: Map<string, string>;
  /** Objects open on the current path. A revisit is a cycle, and reuses the open name. */
  open: Map<Schema, string>;
}

/** The deterministic name an object at this position takes, plus where to put it. */
export interface Hoist {
  name: string;
  reg: TypeRegistry;
}

export function newTypeRegistry(used: Set<string> = new Set()): TypeRegistry {
  return { types: new Map(), used, taken: new Map(), open: new Map() };
}

export function nestHoist(hoist: Hoist, segment: string): Hoist {
  return { name: hoist.name ? `${hoist.name}${segment}` : "", reg: hoist.reg };
}

/** First writer of a wanted name keeps it, so a later regeneration reads the same map. */
export function takeTypeName(reg: TypeRegistry, want: string): string {
  const held = reg.taken.get(want);
  if (held) return held;
  const ident = uniqueIdent(want, reg.used);
  reg.taken.set(want, ident);
  return ident;
}

export interface InputTypeContext {
  binaryType: string;
  schemas: Record<string, Schema>;
  refs?: Set<string>;
}

export function schemaContainsBinary(schema: Schema, schemas: Record<string, Schema>, seen = new Set<string>()): boolean {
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

export function collectSchemaRefs(schema: Schema | undefined, into: Set<string>, root?: string): void {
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

export function uniqueIdent(base: string, used: Set<string>): string {
  let ident = base || "op";
  let n = 2;
  while (used.has(ident)) {
    ident = `${base}_${n}`;
    n += 1;
  }
  used.add(ident);
  return ident;
}

export function docText(raw: string): string {
  return raw.replace(/\s+/g, " ").replace(/\*\//g, "* /").trim();
}

export function wrapDocLines(text: string, indent: string): string[] {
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

export function lockDocsFor(op: Operation, lock?: Lockfile, style?: GenerateStyle): LockDocs | undefined {
  if (!lock) return undefined;
  const unit = lookupUnit(lock, operationUnitKey(op.method, op.path, op.id), operationSourceHash(op));
  if (!unit?.docs) return undefined;
  if (unit.polishVersion) return unit.docs;
  if (style?.fullDocs === false) return undefined;
  return unit.docs;
}

/** The wire constants that name an operation, spread over whatever the caller
 *  passed so a caller can never drop or override them. */
/** Python mirror of `tsWireArgs`: the constants win over anything the caller passed. */
export function pyWireArgs(op: Operation): { query: string; headers: string } {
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

export function tsWireArgs(op: Operation): { query: string; headers: string } {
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

export function pathSegments(path: string): string[] {
  return path.replace(/^\$\.?/, "").split(".").filter(Boolean);
}

export function hasStreamOps(api: ApiIR): boolean {
  return api.resources.some((resource) => resource.operations.some((op) => op.stream));
}

/** The seed for one path parameter. A nested path can mix a string parent with a
 * numeric identity, so one seed for every parameter hands a number to a string. */
export function seedArg(api: ApiIR, resource: Resource, param: Param): string | number | boolean {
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
export function pyLiteral(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(pyLiteral).join(", ")}]`;
  return `{${Object.entries(value as Record<string, unknown>).map(([key, item]) => `${JSON.stringify(key)}: ${pyLiteral(item)}`).join(", ")}}`;
}
