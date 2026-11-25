import { type ApiIR, type AuthRequirement, type AuthScheme, type Operation, type OperationKind, type Param, type Resource, type Schema, IDEMPOTENCY_HEADER, SAFE_METHODS } from "../ir.js";
import { jsIdent, pyIdent } from "../ident.js";
import { tsMemberIdent } from "../client/names/words.js";
import { legacyMember, type LegacyNames } from "./adapter.js";
import type { GenerateOptions } from "./plan.js";
import { typePascalOf } from "../client/names/collisions.js";
import { asObject, declaredArg, dispatchParams, listItemsPath, pickUnionVariant, resolveSchema, scalarKind, unionArraySchema, UNRESOLVED_REF_TYPE } from "../schema.js";
import { seedId } from "./reference-values.js";
import type { LockDocs } from "../lock/v2.js";
import type { GenerateStyle } from "../kit/options.js";

/** The idempotency rule is written here once and emitted into both languages. See DECISIONS.md. */
export const TS_UNSAFE_EXPR = SAFE_METHODS.map((method) => `method !== ${JSON.stringify(method)}`).join(" && ");
export const IDEMPOTENCY_HEADER_JSON = JSON.stringify(IDEMPOTENCY_HEADER);

/**
 * Error classes and runtime types the generated modules declare themselves, so
 * schema naming reserves them (a vendor schema that sanitizes to one would
 * declare the same identifier twice, TS2300 / TS2415). Defined in the target
 * registry, which the client model's type names read too.
 */
export { GENERATED_ERROR_TYPES, GENERATED_PY_RUNTIME_TYPES, GENERATED_TS_RUNTIME_TYPES } from "../client/targets/registry.js";

/**
 * The requirements a generated call sends: the operation's own, else the API's,
 * else the first compiled scheme alone, else none. Both runtimes write this
 * list next to each request (without an operation: the client default).
 */
export function sentAuthRequirements(api: ApiIR, compiledSchemes: Record<string, unknown>, op?: Operation): AuthRequirement[] {
  const first = Object.keys(compiledSchemes).sort()[0];
  return op?.authRequirements ?? api.authRequirements ?? (first !== undefined ? [{ schemes: [{ name: first, scopes: [] }] }] : []);
}

/** Client members and operation control names the runtimes own: defined in the target registry. */
export { JS_CLIENT_MEMBERS, PY_CLIENT_MEMBERS, PY_OPERATION_CONTROL_NAMES, PYDANTIC_MODEL_RESERVED, TS_OPERATION_CONTROL_NAMES } from "../client/targets/registry.js";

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
  return /^\d/.test(clean) ? clean : typePascalOf(clean.toLowerCase());
}

/** The identifier with each `_` word capitalized and the `_` dropped. One rule, in src/client/names/collisions.ts. */
export { typePascalOf as pascalTypeName };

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

/**
 * The docs an operation's comments print, from the kit's lock: the unit's docs when the lock carries them
 * (polished prose, which travels only while the operation's contract is unchanged), else the default docs
 * the spec gives (summary, description, parameter descriptions and the success description).
 */
export interface OperationDocs {
  readonly docs: LockDocs;
  /** Written by `lockstep polish`: shown even when the style turns full docs off. */
  readonly polished: boolean;
}

/** One generation's docs per legacy operation (src/legacy-emit/kit.ts builds it from the written lock). */
export type DocsLookup = (op: Operation) => OperationDocs | undefined;

/** The default docs of an operation the lock carries none for: what v1's lock wrote into every fresh unit. */
export function defaultOperationDocs(op: Operation): LockDocs {
  return {
    summary: op.summary ?? op.name,
    description: op.description,
    params: Object.fromEntries(
      [...op.pathParams, ...op.queryParams]
        .filter((param) => param.description)
        .map((param) => [param.name, param.description!]),
    ),
    returns: op.successDescription ?? "The operation response.",
  };
}

export function lockDocsFor(op: Operation, docs?: DocsLookup, style?: GenerateStyle): LockDocs | undefined {
  const found = docs?.(op);
  if (!found) return undefined;
  if (found.polished) return found.docs;
  if (style?.fullDocs === false) return undefined;
  return found.docs;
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

export function orderOperations(ops: Operation[], conventional?: boolean): Operation[] {
  if (!conventional) return ops;
  return [...ops].sort((left, right) => {
    const rank = KIND_RANK[left.kind] - KIND_RANK[right.kind];
    if (rank !== 0) return rank;
    return left.path.localeCompare(right.path) || left.method.localeCompare(right.method) || left.id.localeCompare(right.id);
  });
}

function asciiName(name: string): string {
  return name.normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^A-Za-z0-9]+/g, " ").trim();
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

export function aliasIdent(raw: string, lang: "js" | "py"): string {
  // A method is a class member. TypeScript reserves no word in member position
  // (`client.items.delete()` is legal), so nothing gets a trailing underscore.
  return lang === "py" ? pyIdent(camelToSnake(raw)) : tsMemberIdent(raw);
}

export function opKey(resource: Resource, op: Operation): string {
  return `${resource.name}\0${op.method}\0${op.path}\0${op.id}`;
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

export function camelToSnake(raw: string): string {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .toLowerCase();
}

export function kitSourceName(api: ApiIR): "openapi.yaml" | "schema.graphql" {
  return api.source.openapi === "graphql" ? "schema.graphql" : "openapi.yaml";
}

/**
 * The scalar kind of a paged list's cursor or limit field, so a pager sends the value it advances in the type the
 * spec declares: the request body property when the list pages through its body, else the query parameter.
 */
export function pageFieldKind(api: ApiIR, op: Operation, name: string): "string" | "integer" | "number" | "boolean" | undefined {
  const body = op.pagination?.location === "body" ? asObject(op.body ?? { kind: "any" }, api.schemas) : undefined;
  const schema = body?.properties[name] ?? op.queryParams.find((param) => param.name === name)?.schema;
  return schema ? scalarKind(schema, api.schemas) : undefined;
}

/** Which registries the project declared: explicit, else an explicit registry name in `publish`. */
export function declaredRegistries(options: Pick<GenerateOptions, "registries" | "publish"> | undefined): { npm: boolean; pypi: boolean } {
  return options?.registries ?? { npm: Boolean(options?.publish?.npm?.name), pypi: Boolean(options?.publish?.pypi?.distribution) };
}

/**
 * The credential the docs teach. The global scheme when the spec declares one.
 * Otherwise the scheme most operations require on their own (Vercel declares
 * security per operation only), so a README never says "no authentication" for
 * an API that wants a key on every call.
 */
export function docsAuthScheme(api: ApiIR): AuthScheme {
  const global = api.authScheme ?? { kind: api.auth };
  if (global.kind !== "none") return global;
  const counts = new Map<string, number>();
  for (const resource of api.resources) {
    for (const op of resource.operations) {
      const single = (op.authRequirements ?? []).find((alternative) =>
        alternative.schemes.length === 1 && api.authSchemes?.[alternative.schemes[0]!.name]?.kind !== undefined
          && api.authSchemes[alternative.schemes[0]!.name]!.kind !== "none");
      if (single) counts.set(single.schemes[0]!.name, (counts.get(single.schemes[0]!.name) ?? 0) + 1);
    }
  }
  let best: string | undefined;
  for (const [name, count] of counts) if (best === undefined || count > counts.get(best)!) best = name;
  return (best && api.authSchemes?.[best]) || global;
}
