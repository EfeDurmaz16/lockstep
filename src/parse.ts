import { existsSync, readFileSync } from "node:fs";
import { dirname, normalize, resolve, sep } from "node:path";
import { parse as parseYaml } from "yaml";
import { HTTP_METHODS, bodyEncodingForContentType } from "./ir.js";
import type {
  ApiIR,
  AuthRequirement,
  AuthScheme,
  BodyEncoding,
  Discriminator,
  HttpMethod,
  Omission,
  Operation,
  OperationKind,
  Pagination,
  Resource,
  Schema,
  Webhook,
  WebhookSignature,
} from "./ir.js";
import { asObject, listCursorPath, listItemsPath, listPageTerminalPaths, mergeTags, stampDiscriminator, walkSchema, constantParams, dispatchParams, resolveSchema } from "./schema.js";
import { firstUsableTag, kindFromPath, resourceName, sortResources, tagShares, pathForNaming } from "./shape.js";
import { applyOverlay, applyOverlayOperationIds, rewriteRef, type SpecOverlay } from "./overlay.js";

/** Every key OpenAPI lets a path item use for an operation. Anything here and not in HTTP_METHODS is refused, loudly. */
const TRANSPORT_HEADERS = new Set(["content-type", "accept", "authorization"]);

const PATH_ITEM_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace", "query"];

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function scalarHint(value: unknown): string | number | boolean | undefined {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  return undefined;
}

function paramHints(param: Json): { example?: string | number | boolean; default?: string | number | boolean } {
  const schema = isRecord(param.schema) ? param.schema : {};
  const example = scalarHint(param.example) ?? scalarHint(schema.example);
  const fallback = scalarHint(param.default) ?? scalarHint(schema.default);
  return {
    ...(example !== undefined ? { example } : {}),
    ...(fallback !== undefined ? { default: fallback } : {}),
  };
}

function decodePointer(part: string): string {
  return part.replace(/~1/g, "/").replace(/~0/g, "~");
}

function pointerGet(doc: unknown, pointer: string): unknown {
  if (!pointer || pointer === "#") return doc;
  const path = pointer.startsWith("#/") ? pointer.slice(2) : pointer.startsWith("#") ? pointer.slice(1) : pointer;
  if (!path) return doc;
  let cur = doc;
  for (const part of path.split("/").map(decodePointer)) {
    if (!isRecord(cur) || !(part in cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

function resolveRef(doc: Json, ref: string): unknown {
  if (!ref.startsWith("#")) return undefined;
  return pointerGet(doc, ref);
}

function parseDoc(text: string): unknown {
  return text.trimStart().startsWith("{") ? JSON.parse(text) : parseYaml(text);
}

function withinRoot(rootDir: string, file: string): boolean {
  const root = normalize(rootDir);
  const abs = normalize(file);
  return abs === root || abs.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

/** Inline relative `$ref` files next to the entry spec. `#/` refs stay for later deref. */
export function bundleExternalRefs(doc: Json, entryFile: string, refs?: Record<string, string>): Json {
  const entryAbs = resolve(entryFile);
  const rootDir = dirname(entryAbs);
  const cache = new Map<string, unknown>();
  cache.set(entryAbs, doc);

  function loadFile(abs: string): unknown {
    if (cache.has(abs)) return cache.get(abs);
    if (!existsSync(abs)) {
      cache.set(abs, undefined);
      return undefined;
    }
    const parsed = parseDoc(readFileSync(abs, "utf8"));
    cache.set(abs, parsed);
    return parsed;
  }

  function resolveExternal(ref: string, fromFile: string, stack: Set<string>): unknown {
    const mapped = refs && Object.keys(refs).length ? rewriteRef(ref, refs) : ref;
    const from = mapped !== ref ? entryAbs : fromFile;
    const hash = mapped.indexOf("#");
    const filePart = (hash === -1 ? mapped : mapped.slice(0, hash)).trim();
    const pointer = hash === -1 ? "" : mapped.slice(hash);
    const abs = filePart ? resolve(dirname(from), filePart) : from;
    if (!withinRoot(rootDir, abs)) return undefined;
    const key = `${abs}${pointer}`;
    if (stack.has(key)) return { $ref: ref };
    const loaded = loadFile(abs);
    if (loaded === undefined) return undefined;
    const target = pointerGet(loaded, pointer);
    if (target === undefined) return undefined;
    stack.add(key);
    const walked = walk(target, abs, stack);
    stack.delete(key);
    return walked;
  }

  function walk(node: unknown, fromFile: string, stack: Set<string>): unknown {
    if (Array.isArray(node)) return node.map((item) => walk(item, fromFile, stack));
    if (!isRecord(node)) return node;
    if (typeof node.$ref === "string" && !node.$ref.startsWith("#")) {
      const resolved = resolveExternal(node.$ref, fromFile, stack);
      if (resolved !== undefined) {
        const extras = { ...node };
        delete extras.$ref;
        if (isRecord(resolved) && Object.keys(extras).length) {
          return walk({ ...resolved, ...extras }, fromFile, stack);
        }
        return resolved;
      }
    }
    const out: Json = {};
    for (const [key, value] of Object.entries(node)) out[key] = walk(value, fromFile, stack);
    return out;
  }

  return walk(doc, entryAbs, new Set()) as Json;
}

export function schemaFromOpenApi(doc: Json, raw: unknown, seen = new Set<string>()): Schema {
  if (!isRecord(raw)) return { kind: "any" };
  if (typeof raw.$ref === "string") {
    const name = raw.$ref.split("/").at(-1) ?? raw.$ref;
    if (seen.has(raw.$ref)) return { kind: "ref", name };
    seen.add(raw.$ref);
    const resolved = resolveRef(doc, raw.$ref);
    if (resolved) {
      const inner = schemaFromOpenApi(doc, resolved, seen);
      if (inner.kind === "object") return { ...inner, name };
      return inner;
    }
    return { kind: "ref", name };
  }

  const choices = (raw.oneOf ?? raw.anyOf) as unknown;
  const nullable =
    raw.nullable === true ||
    raw.type === "null" ||
    (Array.isArray(raw.type) && raw.type.includes("null")) ||
    (Array.isArray(choices) && choices.some((item) => isRecord(item) && item.type === "null"));
  if (Array.isArray(raw.oneOf) || Array.isArray(raw.anyOf)) {
    const variants = ((raw.oneOf ?? raw.anyOf) as unknown[])
      .filter((item) => !isRecord(item) || item.type !== "null")
      .map((v) => schemaFromOpenApi(doc, v, seen));
    const discriminator = discriminatorFrom(raw, variants);
    return {
      kind: "union",
      variants: discriminator ? variants.map((variant) => stampDiscriminator(variant, discriminator)) : variants,
      nullable,
      discriminator,
    };
  }
  if (Array.isArray(raw.allOf) && raw.allOf.length === 1) {
    const inner = allOfPartSchema(doc, raw.allOf[0], seen);
    const discriminator = discriminatorFrom(raw, inner.kind === "union" ? inner.variants : [inner]);
    if (inner.kind === "union") return { ...inner, nullable, discriminator: discriminator ?? inner.discriminator };
    if (inner.kind === "object") return { ...inner, nullable, discriminator: discriminator ?? inner.discriminator };
    // The OpenAPI 3.0 nullable-ref idiom: nullable: true beside allOf: [$ref].
    // Dropping the flag made the typed surface lie and opt-in validation throw
    // on a legitimate null.
    if (inner.kind === "ref" && nullable) return { ...inner, nullable: true };
    return inner;
  }
  if (Array.isArray(raw.allOf) && raw.allOf.length > 1) {
    const parts = raw.allOf.map((item) => allOfPartSchema(doc, item, seen));
    const objects = parts.filter((part): part is Extract<Schema, { kind: "object" }> => part.kind === "object");
    const discriminator = discriminatorFrom(raw, parts);
    if (objects.length === parts.length && objects.length > 0) {
      const properties: Record<string, Schema> = {};
      const descriptions: Record<string, string> = {};
      const required: string[] = [];
      for (const object of objects) {
        Object.assign(properties, object.properties);
        Object.assign(descriptions, object.descriptions);
        required.push(...object.required);
      }
      return {
        kind: "object",
        properties,
        ...(Object.keys(descriptions).length ? { descriptions } : {}),
        required: [...new Set(required)],
        additional: objects.some((object) => object.additional),
        nullable,
        discriminator,
      };
    }
    return {
      kind: "union",
      variants: discriminator ? parts.map((part) => stampDiscriminator(part, discriminator)) : parts,
      nullable,
      discriminator,
    };
  }

  const type = Array.isArray(raw.type) ? raw.type.find((t) => t !== "null") : raw.type;

  if (type === "array") {
    return {
      kind: "array",
      items: schemaFromOpenApi(doc, raw.items ?? {}, seen),
      nullable,
    };
  }
  // A declared scalar type wins over stray sibling properties (some specs attach
  // documentation-only properties to a string param); only an object type, or
  // properties with no type at all, produce an object schema.
  if (type === "object" || (!type && raw.properties)) {
    const properties: Record<string, Schema> = {};
    const descriptions: Record<string, string> = {};
    const props = isRecord(raw.properties) ? raw.properties : {};
    for (const [key, value] of Object.entries(props)) {
      properties[key] = schemaFromOpenApi(doc, value, seen);
      // Read before deref, then through it: a $ref sibling description wins over the target's.
      const prose = (isRecord(value) ? asString(value.description) : "")
        || (isRecord(deref(doc, value)) ? asString((deref(doc, value) as Json).description) : "");
      if (prose) descriptions[key] = prose;
    }
    const additional = raw.additionalProperties !== false;
    const declared = Array.isArray(raw.required) ? raw.required.filter((x): x is string => typeof x === "string") : [];
    return {
      kind: "object",
      name: asString(raw.title) || undefined,
      properties,
      ...(Object.keys(descriptions).length ? { descriptions } : {}),
      // A required name the schema never declares, on an object that also forbids extra
      // keys, cannot be satisfied: serving it is an extra field and omitting it is a
      // missing one. Airbyte requires json_schema beside a property called jsonSchema.
      required: additional ? declared : declared.filter((name) => name in properties),
      additional,
      nullable,
      discriminator: discriminatorFrom(raw, []),
    };
  }
  if (type === "integer") return { kind: "integer", nullable };
  if (type === "number") return { kind: "number", format: asString(raw.format) || undefined, nullable };
  if (type === "boolean") return { kind: "boolean", nullable };
  // A numeric or boolean `const` types an otherwise untyped field the way the
  // string case below does. The IR carries no numeric enum, so the kind is
  // pinned and the member is not.
  if (!type && typeof raw.const === "number") {
    return Number.isInteger(raw.const) ? { kind: "integer", nullable } : { kind: "number", nullable };
  }
  if (!type && typeof raw.const === "boolean") return { kind: "boolean", nullable };
  // JSON Schema `const` is a one-member enum. Reading it is what keeps the stub
  // and the validation table on the same value: Polar types a media discriminator
  // as `const: product_media`, and dropping it let the server serve `service_1`.
  // An untyped enum of booleans or numbers is typed by its members, the way an
  // untyped `const` is above. Reading it as a string enum kept only the string
  // members, which for `{ enum: [true] }` is none, and an empty enum is a
  // validator that rejects every value: Catena's `POST /feedback` answers
  // `{ success: true }` and the generated client refused its own server.
  const members = Array.isArray(raw.enum) ? raw.enum.filter((x) => x !== null) : [];
  if (!type && members.length && !members.some((x) => typeof x === "string")) {
    if (members.every((x) => typeof x === "boolean")) return { kind: "boolean", nullable };
    if (members.every((x) => typeof x === "number")) {
      return members.every((x) => Number.isInteger(x)) ? { kind: "integer", nullable } : { kind: "number", nullable };
    }
  }
  if (type === "string" || raw.enum || typeof raw.const === "string") {
    const stringEnum = Array.isArray(raw.enum)
      ? raw.enum.filter((x): x is string => typeof x === "string")
      : typeof raw.const === "string"
        ? [raw.const]
        : undefined;
    return {
      kind: "string",
      // Never emit an empty enum: it admits nothing, so no server could answer
      // and no client could send. A string field with no usable members is a
      // plain string.
      enum: stringEnum && stringEnum.length ? stringEnum : undefined,
      format: asString(raw.format) || undefined,
      nullable,
    };
  }
  return { kind: "any" };
}

/**
 * One allOf part, with discriminated-hierarchy bases reduced to their own fields.
 * A part that resolves to `oneOf(subtypes) + properties` is a base whose union arm the
 * subtype itself satisfies; contributing the union instead would make the subtype a
 * self-referential union alias (TS2456), and allOf means AND, not OR.
 */
function allOfPartSchema(doc: Json, item: unknown, seen: Set<string>): Schema {
  const target = deref(doc, item);
  if (
    isRecord(target) &&
    (Array.isArray(target.oneOf) || Array.isArray(target.anyOf)) &&
    isRecord(target.properties)
  ) {
    const { oneOf: _oneOf, anyOf: _anyOf, discriminator: _disc, ...fields } = target;
    return schemaFromOpenApi(doc, fields, seen);
  }
  return schemaFromOpenApi(doc, item, seen);
}

/**
 * A GET with no trailing id reads as `list` from its path alone, but `/me`,
 * `/policy`, or `/accounts/{id}/balance` answer one object, not a collection.
 * Once the success shape and pagination are known, a list-kind GET that pages
 * nothing and carries no top-level array is a singleton read: kind `get`, so
 * the generated surface says `me.get()` and `accounts.getBalance(id)` instead
 * of `me.list()` and `accounts.listBalance(id)`.
 */
function refineSingletonGets(ir: ApiIR): void {
  const carriesCollection = (schema: Schema): boolean => {
    const resolved = resolveSchema(schema, ir.schemas);
    if (!resolved) return false;
    if (resolved.kind === "array") return true;
    if (resolved.kind === "union") return resolved.variants.some((variant) => carriesCollection(variant));
    if (resolved.kind !== "object") return false;
    return Object.values(resolved.properties).some((property) => resolveSchema(property, ir.schemas)?.kind === "array");
  };
  // An object with no declared properties says nothing about cardinality, so a
  // bare `type: object` (or an unmodeled body) keeps the path's verdict.
  const declaresShape = (schema: Schema): boolean => {
    const resolved = resolveSchema(schema, ir.schemas);
    if (!resolved) return false;
    if (resolved.kind === "union") return resolved.variants.some((variant) => declaresShape(variant));
    return resolved.kind === "object" && Object.keys(resolved.properties).length > 0;
  };
  // A plural leaf names a collection whatever a minimal response says, so
  // `/widgets` answering `{ id }` stays a list; `/me`, `/policy`, `/token`, and
  // `/accounts/{id}/balance` are the singular reads this is for.
  const pluralLeaf = (path: string): boolean => {
    const leaf = path.split("/").filter((segment) => segment && !segment.startsWith("{")).at(-1) ?? "";
    return singularize(leaf) !== leaf;
  };
  for (const resource of ir.resources) {
    for (const op of resource.operations) {
      if (op.method !== "get" || op.kind !== "list" || op.pagination || pluralLeaf(op.path)) continue;
      if (!declaresShape(op.success) || carriesCollection(op.success)) continue;
      op.kind = "get";
      op.name = opName("get", resource.name);
    }
  }
}

function inferKind(method: HttpMethod, path: string): OperationKind {
  return kindFromPath(method, path);
}

function singularize(name: string): string {
  if (name.endsWith("ies")) return `${name.slice(0, -3)}y`;
  if (name.endsWith("ses")) return name.slice(0, -2);
  if (name.endsWith("s") && !name.endsWith("ss")) return name.slice(0, -1);
  return name;
}

function opName(kind: OperationKind, resource: string): string {
  if (kind === "action") return `${resource}.action`;
  return `${resource}.${kind}`;
}

/** Newest versioned `...+json` media type key (Atlas: application/vnd.atlas.DATE+json), for the Accept header. */
function pickVersionedJson(content: Record<string, unknown>): string | undefined {
  const keys = Object.keys(content).filter((key) => {
    const base = (key.split(";")[0] ?? "").trim().toLowerCase();
    return base !== "application/json" && /\+json$/.test(base);
  });
  if (!keys.length) return undefined;
  const dateOf = (key: string): string => key.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? "";
  return keys.slice().sort((a, b) => dateOf(b).localeCompare(dateOf(a)))[0];
}

const PREFERRED_SUCCESS_CODES = ["200", "201", "204"] as const;

function successResponseRange(responses: unknown): string | undefined {
  if (!isRecord(responses)) return undefined;
  return Object.keys(responses).find((code) => /^2xx$/i.test(code));
}

/**
 * 206 is only legal in answer to a `Range` request and must carry `Content-Range`
 * or a `multipart/byteranges` body. Nothing in the pipeline sends `Range` or
 * synthesizes a range, so selecting it would make the reference server answer a
 * plain GET with an invalid partial response. It stays unmodeled until it is.
 */
const UNMODELED_SUCCESS_CODES = new Set(["206"]);

/** 204 and 205 carry no body on the wire, so no schema is read from them. */
function isBodylessStatus(status: number): boolean {
  return status === 204 || status === 205;
}

function successResponseCodes(responses: Record<string, unknown>): string[] {
  const preferred = PREFERRED_SUCCESS_CODES.filter((code) => isRecord(responses[code]));
  const preferredSet = new Set<string>(PREFERRED_SUCCESS_CODES);
  const remaining = Object.keys(responses)
    .filter((code) => {
      if (preferredSet.has(code) || UNMODELED_SUCCESS_CODES.has(code) || !isRecord(responses[code])) return false;
      const status = Number(code);
      return /^\d{3}$/.test(code) && Number.isInteger(status) && status >= 200 && status <= 299;
    })
    .sort((a, b) => Number(a) - Number(b));
  return [...preferred, ...remaining];
}

function successFromResponses(
  doc: Json,
  responses: unknown,
): { schema: Schema; status: number; description?: string; mediaType?: string; empty?: boolean } {
  if (!isRecord(responses)) return { schema: { kind: "any" }, status: 200 };
  const successCodes = successResponseCodes(responses);
  const preferred = successCodes.length > 0 ? successCodes : ["default"];
  let bodylessFallback: { schema: Schema; status: number; description?: string; empty?: boolean } | undefined;
  for (const code of preferred) {
    const entry = responses[code];
    if (!isRecord(entry)) continue;
    const status = code === "default" ? 200 : Number(code);
    const description = asString(entry.description) || undefined;
    if (isBodylessStatus(status)) {
      return {
        schema: { kind: "object", properties: {}, required: [], additional: false, nullable: false },
        status,
        description,
      };
    }
    const content = isRecord(entry.content) ? entry.content : {};
    const json = content["application/json"] ?? content["application/json; charset=utf-8"];
    if (isRecord(json) && json.schema) {
      return { schema: schemaFromOpenApi(doc, json.schema), status, description };
    }
    const versioned = pickVersionedJson(content);
    if (versioned) {
      const cv = content[versioned];
      const schema = isRecord(cv) && cv.schema ? schemaFromOpenApi(doc, cv.schema) : { kind: "any" as const };
      return { schema, status, description, mediaType: versioned };
    }
    const sse = content["text/event-stream"];
    if (isRecord(sse) && sse.schema) {
      return { schema: schemaFromOpenApi(doc, sse.schema), status, description };
    }
    // No JSON variant at all (an audio or binary endpoint): the client must ask
    // for what the operation actually serves, not application/json.
    const nonJson = Object.keys(content).find((key) => {
      const base = (key.split(";")[0] ?? "").trim().toLowerCase();
      return base && !/json/.test(base) && base !== "text/event-stream";
    });
    if (nonJson && Object.keys(content).length > 0 && !Object.keys(content).some((key) => /json/i.test(key))) {
      const cv = content[nonJson];
      const schema = isRecord(cv) && cv.schema ? schemaFromOpenApi(doc, cv.schema) : ({ kind: "any" } as const);
      return { schema, status, description, mediaType: nonJson };
    }
    if (entry.schema) {
      return { schema: schemaFromOpenApi(doc, entry.schema), status, description };
    }
    // A success entry with no content at all promises no body. That is different
    // from `application/json: {}`, which promises JSON of an unstated shape.
    bodylessFallback ??= { schema: { kind: "any" }, status, description, ...(Object.keys(content).length ? {} : { empty: true }) };
  }
  return bodylessFallback ?? { schema: { kind: "any" }, status: 200 };
}

/**
 * The schema of one event of the operation's event stream. Success entries are read
 * first, in the order successFromResponses reads them, then any other entry.
 */
function sseEventSchema(doc: Json, responses: unknown): Schema | undefined {
  if (!isRecord(responses)) return undefined;
  const successCodes = successResponseCodes(responses);
  const order = [...successCodes, ...(successCodes.length ? [] : ["default"]), ...Object.keys(responses)];
  for (const code of new Set(order)) {
    const entry = responses[code];
    if (!isRecord(entry) || !isRecord(entry.content)) continue;
    const sse = entry.content["text/event-stream"];
    if (isRecord(sse) && sse.schema) return schemaFromOpenApi(doc, sse.schema);
  }
  return undefined;
}

function responsesHaveSse(responses: unknown): boolean {
  if (!isRecord(responses)) return false;
  for (const entry of Object.values(responses)) {
    if (!isRecord(entry) || !isRecord(entry.content)) continue;
    if (entry.content["text/event-stream"]) return true;
  }
  return false;
}

const ERROR_CODE = /^(default|[45](?:\d\d|XX))$/i;

/**
 * The declared error bodies. `default` is skipped when no success code is declared, because
 * there it is the success response and `successFromResponses` already read it.
 */
function errorBodiesFrom(doc: Json, responses: unknown): Record<string, Schema> | undefined {
  if (!isRecord(responses)) return undefined;
  const hasSuccess = successResponseCodes(responses).length > 0;
  const out: Record<string, Schema> = {};
  for (const code of Object.keys(responses).sort()) {
    if (!ERROR_CODE.test(code)) continue;
    if (code.toLowerCase() === "default" && !hasSuccess) continue;
    const entry = responses[code];
    if (!isRecord(entry)) continue;
    const content = isRecord(entry.content) ? entry.content : {};
    const json = content["application/json"] ?? content["application/json; charset=utf-8"];
    const raw = isRecord(json) && json.schema ? json.schema : entry.schema;
    if (!raw) continue;
    out[code] = schemaFromOpenApi(doc, raw);
  }
  return Object.keys(out).length ? out : undefined;
}

function errorStatusesFrom(responses: unknown): number[] {
  if (!isRecord(responses)) return [];
  return Object.keys(responses)
    .map((code) => Number(code))
    .filter((code) => Number.isInteger(code) && code >= 400 && code <= 599)
    .sort((a, b) => a - b);
}

function authSchemeFromDeclaration(raw: unknown): AuthScheme {
  const scheme = isRecord(raw) ? raw : {};
  const type = asString(scheme.type).toLowerCase();
  const httpScheme = asString(scheme.scheme).toLowerCase();
  if ((type === "http" && httpScheme === "bearer") || type === "oauth2" || type === "openidconnect") {
    return { kind: "bearer", in: "header", name: "Authorization", scheme: "bearer" };
  }
  if ((type === "http" && httpScheme === "basic") || type === "basic") {
    return { kind: "basic", in: "header", name: "Authorization", scheme: "basic" };
  }
  if (type === "apikey") {
    const loc = scheme.in === "query" || scheme.in === "cookie" ? scheme.in : "header";
    return { kind: "apiKey", in: loc, name: asString(scheme.name) || (loc === "header" ? "X-API-Key" : "api_key") };
  }
  return { kind: "none", ...(type || httpScheme ? { scheme: httpScheme || type } : {}) };
}

/** The declared registry. Sorting makes JSON snapshots independent of YAML key order. */
function authSchemesFromDoc(doc: Json): Record<string, AuthScheme> {
  const fromComponents = isRecord(doc.components) && isRecord(doc.components.securitySchemes)
    ? doc.components.securitySchemes
    : {};
  const fromSwagger = isRecord(doc.securityDefinitions) ? doc.securityDefinitions : {};
  const declared = { ...fromSwagger, ...fromComponents };
  const out: Record<string, AuthScheme> = {};
  for (const name of Object.keys(declared).sort()) {
    out[name] = authSchemeFromDeclaration(deref(doc, declared[name]));
  }
  return out;
}

/**
 * OpenAPI security is OR across array entries and AND across keys in an entry.
 * `undefined` means the level did not declare security, while `[]` is an
 * explicit no-auth override. Scope and key order are normalized because they
 * are sets in the OpenAPI model.
 */
function authRequirementsFrom(
  raw: unknown,
  schemes: Record<string, AuthScheme>,
  context: string,
): AuthRequirement[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new Error(`${context}: security must be an array`);
  return raw.map((alternative, index) => {
    if (!isRecord(alternative)) throw new Error(`${context}: security alternative ${index + 1} must be an object`);
    return {
      schemes: Object.keys(alternative)
        .sort()
        .map((name) => {
          const scheme = schemes[name];
          if (!scheme) throw new Error(`${context}: security requirement references unknown scheme ${name}`);
          if (scheme.kind === "none") {
            throw new Error(`${context}: security scheme ${name} is not supported (${scheme.scheme ?? "unknown type"})`);
          }
          const rawScopes = alternative[name];
          if (!Array.isArray(rawScopes)) {
            throw new Error(`${context}: security requirement ${name} must list scopes as an array`);
          }
          if (rawScopes.some((scope) => typeof scope !== "string")) {
            throw new Error(`${context}: security requirement ${name} scopes must be strings`);
          }
          return {
            name,
            scopes: [...new Set(rawScopes as string[])].sort(),
          };
        }),
    };
  }).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
}

function compatibilityAuth(
  requirements: AuthRequirement[],
  schemes: Record<string, AuthScheme>,
): AuthScheme {
  // An anonymous alternative means callers may choose no auth. The legacy
  // single-scheme projection must therefore remain unauthenticated.
  if (!requirements.length || requirements.some((alternative) => alternative.schemes.length === 0)) {
    return { kind: "none" };
  }
  for (const alternative of requirements) {
    for (const required of alternative.schemes) {
      const scheme = schemes[required.name];
      if (scheme && scheme.kind !== "none") return scheme;
    }
  }
  return { kind: "none" };
}

const KEY_HEADER = /^(x[-_]|xi[-_])?[a-z0-9_-]*(api[-_]?key|apikey|access[-_]?token|auth[-_]?token)$/i;

/** Some specs (ElevenLabs) declare no security scheme at all and carry the key
 *  as a plain header parameter on every operation. When a key-shaped header
 *  param covers most operations, it IS the auth: the constructor token flows
 *  into that header instead of a Bearer fallback the API would 401. */
function inferHeaderKeyAuth(doc: Json): AuthScheme | undefined {
  if (!isRecord(doc.paths)) return undefined;
  const componentParams = isRecord(doc.components) && isRecord(doc.components.parameters) ? doc.components.parameters : {};
  const counts = new Map<string, number>();
  let operations = 0;
  for (const methods of Object.values(doc.paths)) {
    if (!isRecord(methods)) continue;
    const shared = Array.isArray(methods.parameters) ? methods.parameters : [];
    for (const [method, op] of Object.entries(methods)) {
      if (!["get", "post", "put", "patch", "delete", "head", "options", "query"].includes(method) || !isRecord(op)) continue;
      operations += 1;
      const params = [...shared, ...(Array.isArray(op.parameters) ? op.parameters : [])];
      for (let param of params) {
        if (isRecord(param) && typeof param.$ref === "string") {
          const target = componentParams[param.$ref.split("/").at(-1) ?? ""];
          if (isRecord(target)) param = target;
        }
        if (!isRecord(param) || param.in !== "header") continue;
        const name = asString(param.name);
        if (name && KEY_HEADER.test(name)) counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
  }
  if (!operations) return undefined;
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (!best || best[1] < operations * 0.5) return undefined;
  return { kind: "apiKey", in: "header", name: best[0] };
}

function baseUrlFromDoc(doc: Json): string {
  const servers = Array.isArray(doc.servers) ? doc.servers : [];
  const firstServer = isRecord(servers[0]) ? asString(servers[0].url) : "";
  if (firstServer) return firstServer;
  if (typeof doc.host === "string" && doc.host) {
    const scheme = Array.isArray(doc.schemes) && typeof doc.schemes[0] === "string" ? doc.schemes[0] : "https";
    const basePath = typeof doc.basePath === "string" ? doc.basePath : "";
    return `${scheme}://${doc.host}${basePath}`;
  }
  return "http://127.0.0.1";
}

function deref(doc: Json, raw: unknown): unknown {
  if (isRecord(raw) && typeof raw.$ref === "string") {
    return resolveRef(doc, raw.$ref) ?? raw;
  }
  return raw;
}

function collectParams(doc: Json, pathItem: Json, op: Json): Json[] {
  const fromPath = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];
  const fromOp = Array.isArray(op.parameters) ? op.parameters : [];
  const byKey = new Map<string, Json>();
  let anon = 0;
  for (const raw of [...fromPath, ...fromOp]) {
    const resolved = deref(doc, raw);
    if (!isRecord(resolved)) continue;
    const loc = asString(resolved.in, "query");
    const name = asString(resolved.name);
    const key = name ? `${loc}:${name}` : `${loc}:anon${anon++}`;
    byKey.set(key, resolved);
  }
  return [...byKey.values()];
}

/** OpenAPI 3.1 keys webhooks by name at the document root. Each value is a path item. */
function webhooksFromDoc(doc: Json): Webhook[] {
  const raw = isRecord(doc.webhooks) ? doc.webhooks : {};
  const events: Webhook[] = [];
  for (const [name, rawItem] of Object.entries(raw)) {
    const item = deref(doc, rawItem);
    if (!isRecord(item)) continue;
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (!isRecord(op)) continue;
      const requestBody = deref(doc, op.requestBody);
      const content = isRecord(requestBody) && isRecord(requestBody.content)
        ? requestBody.content["application/json"] ?? Object.values(requestBody.content)[0]
        : undefined;
      events.push({
        name,
        method,
        body: isRecord(content) ? schemaFromOpenApi(doc, content.schema) : { kind: "any" },
        summary: asString(op.summary) || undefined,
        description: asString(op.description) || undefined,
      });
      break;
    }
  }
  return events;
}

/** Encodable when a named-field object (or any); a top-level array/scalar has no keys to bracket, so it is refused. */
function isEncodableFormBody(schema: Schema): boolean {
  return schema.kind === "object" || schema.kind === "any";
}

/** Required properties of a request body whose schema admits exactly one value. */
function bodyConstants(body: Schema | undefined): Record<string, string> {
  if (!body || body.kind !== "object") return {};
  const out: Record<string, string> = {};
  for (const [name, schema] of Object.entries(body.properties)) {
    if (!body.required.includes(name)) continue;
    const values = (schema as Schema & { enum?: unknown[] }).enum;
    if (values?.length === 1) out[name] = String(values[0]);
  }
  return out;
}

export function parseOpenApi(
  source: string,
  text: string,
  overlay?: SpecOverlay,
  webhookSignature?: WebhookSignature,
): ApiIR {
  let doc = parseDoc(text) as Json;
  if (overlay) doc = applyOverlay(isRecord(doc) ? doc : {}, overlay);
  const entry = existsSync(source) ? resolve(source) : "";
  if (entry) doc = bundleExternalRefs(isRecord(doc) ? doc : {}, entry, overlay?.refs);
  if (overlay) doc = applyOverlayOperationIds(isRecord(doc) ? doc : {}, overlay);
  // A YAML file that is not an OpenAPI document must refuse loudly; silently
  // generating an empty kit from it once overwrote a real output directory.
  if (typeof doc.openapi !== "string" && typeof doc.swagger !== "string" && !isRecord(doc.paths) && !isRecord(doc.webhooks)) {
    throw new Error(`${source} is not an OpenAPI document: no openapi or swagger version and no paths.`);
  }
  if (doc.paths !== undefined && !isRecord(doc.paths)) {
    throw new Error(`${source} is not an OpenAPI document: paths must be an object.`);
  }
  const info = isRecord(doc.info) ? doc.info : {};
  const paths = isRecord(doc.paths) ? doc.paths : {};
  const firstServer = baseUrlFromDoc(doc);
  const authSchemes = authSchemesFromDoc(doc);
  const declaredGlobalAuth = authRequirementsFrom(doc.security, authSchemes, "OpenAPI root");
  // Without root security, an operation that omits `security` is public under
  // OpenAPI semantics. When a sibling operation declares its own security the
  // spec is authoring auth per operation, so the omitting operations inherit an
  // explicit empty requirement list instead of the ambient scheme their secured
  // siblings elected, and trust does not group public operations into it.
  const operationSecurityDeclared = Object.values(paths).some((item) =>
    isRecord(item) && HTTP_METHODS.some((method) => isRecord(item[method]) && Array.isArray((item[method] as Json).security)));
  let globalAuthRequirements = declaredGlobalAuth ?? [];
  if (declaredGlobalAuth === undefined) {
    if (!Object.keys(authSchemes).length) {
      const inferred = inferHeaderKeyAuth(doc);
      if (inferred) {
        const inferredName = "__lockstep_inferred_header";
        authSchemes[inferredName] = inferred;
        globalAuthRequirements = [{ schemes: [{ name: inferredName, scopes: [] }] }];
      }
    } else {
      // Declared schemes with no security block still mean the API authenticates.
      // Keep the first declared usable scheme; [] would read as explicit no-auth
      // and compile every surface to anonymous calls.
      const fallback = Object.keys(authSchemes).find((name) => authSchemes[name]!.kind !== "none");
      if (fallback) globalAuthRequirements = [{ schemes: [{ name: fallback, scopes: [] }] }];
    }
  }

  const schemas: Record<string, Schema> = {};
  const components = isRecord(doc.components) ? doc.components : {};
  const rawSchemas = isRecord(components.schemas)
    ? components.schemas
    : isRecord(doc.definitions)
      ? doc.definitions
      : {};
  for (const [name, raw] of Object.entries(rawSchemas)) {
    const parsed = schemaFromOpenApi(doc, raw);
    schemas[name] = parsed.kind === "object" ? { ...parsed, name } : parsed;
  }

  const pending: Array<{
    path: string;
    namingPath: string;
    tags: unknown;
    method: HttpMethod;
    kind: OperationKind;
    op: Json;
    pathParams: Operation["pathParams"];
    queryParams: Operation["queryParams"];
    headerParams: Operation["headerParams"];
    cookieParams: Operation["cookieParams"];
    body?: Schema;
    bodyRequired: boolean;
    bodyEncoding?: BodyEncoding;
    success: Schema;
    successStatus: number;
    successMediaType?: string;
    successEmpty?: boolean;
    successDescription?: string;
    errorStatuses: number[];
    errorBodies?: Record<string, Schema>;
    stream: boolean;
    streamEvent?: Schema;
    authRequirements: AuthRequirement[];
  }> = [];

  const omitted: Omission[] = [];
  for (const [path, rawItem] of Object.entries(paths)) {
    const item = deref(doc, rawItem);
    if (!isRecord(item)) {
      omitted.push({ path, reason: "path item is not an object" });
      continue;
    }
    // Spec order, so the omissions read in the order the author wrote them.
    for (const [method, raw] of Object.entries(item)) {
      if (!PATH_ITEM_METHODS.includes(method)) continue;
      if (!isRecord(raw)) omitted.push({ method, path, reason: "operation is not an object" });
      else if (method === "head" && (raw.requestBody !== undefined || collectParams(doc, item, raw).some((param) => asString(param.in) === "body"))) {
        omitted.push({ method, path, reason: "HEAD request body is not supported by generated transports" });
      }
      else if (!(HTTP_METHODS as string[]).includes(method)) omitted.push({ method, path, reason: "method not supported" });
    }
    // apis.guru AWS specs key colliding ops as /#Action=Name or /path#param. A
    // fragment never reaches the wire (fetch and urllib both drop it), so the op
    // routes on the stripped path and the params carry the disambiguation.
    const wirePath = pathForNaming(path) || "/";
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (!isRecord(op)) continue;
      const unsupportedSuccessRange = successResponseRange(op.responses);
      if (unsupportedSuccessRange) {
        omitted.push({
          method,
          path,
          reason: `success response range ${unsupportedSuccessRange} is not supported; exact success status required`,
        });
        continue;
      }
      const kind = inferKind(method, path);
      const authRequirements = authRequirementsFrom(op.security, authSchemes, `${method.toUpperCase()} ${path}`)
        ?? (declaredGlobalAuth === undefined && operationSecurityDeclared ? [] : globalAuthRequirements);
      const credentialHeaders = new Set(authRequirements.flatMap((requirement) => requirement.schemes.flatMap((scheme) => {
        const declared = authSchemes[scheme.name];
        return declared?.kind === "apiKey" && declared.in === "header" && declared.name ? [declared.name.toLowerCase()] : [];
      })));
      const pathParams = [];
      const queryParams = [];
      const headerParams = [];
      const cookieParams = [];
      let body: Schema | undefined;
      let bodyRequired = false;
      for (const param of collectParams(doc, item, op)) {
        const loc = asString(param.in);
        const name = asString(param.name);
        if (!name && loc !== "body") continue;
        const schema = schemaFromOpenApi(
          doc,
          param.schema ?? (param.type ? { type: param.type, enum: param.enum, format: param.format } : { type: "string" }),
        );
        const parsed = {
          name,
          schema,
          required: param.required === true || loc === "path",
          description: asString(param.description) || undefined,
          ...paramHints(param),
        };
        if (loc === "path") pathParams.push(parsed);
        if (loc === "query") queryParams.push(parsed);
        // OpenAPI 3: a header parameter named Content-Type, Accept, or
        // Authorization SHALL be ignored; the transport owns those, and a
        // converter-emitted copy would fight it (a multipart op with a declared
        // Content-Type has no boundary to declare).
        // A header that is the operation's own API-key scheme is the credential. The
        // client sends it from its config, so it is not an input of every call.
        if (loc === "header" && !TRANSPORT_HEADERS.has(name.toLowerCase()) && !credentialHeaders.has(name.toLowerCase())) headerParams.push(parsed);
        if (loc === "cookie") cookieParams.push(parsed);
        if (loc === "body") {
          body = schema;
          bodyRequired = param.required === true;
        }
      }
      for (const match of wirePath.matchAll(/\{([^}]+)\}/g)) {
        const name = match[1];
        if (!name || pathParams.some((param) => param.name === name)) continue;
        pathParams.push({ name, schema: { kind: "string" as const, nullable: false }, required: true });
      }
      const requestBody = deref(doc, op.requestBody);
      const contentMap = isRecord(requestBody) && isRecord(requestBody.content) ? requestBody.content : undefined;
      if (contentMap && isRecord(requestBody)) bodyRequired = requestBody.required === true;
      let bodyEncoding: BodyEncoding | undefined;
      if (!body && contentMap) {
        const entries = Object.entries(contentMap);
        // Prefer a content-type we can send; fall back to the first declared so an
        // unsupported-only body is named in `omitted` instead of silently sent as JSON.
        const chosen = entries.find(([ct]) => bodyEncodingForContentType(ct) !== undefined) ?? entries[0];
        if (chosen) {
          const [contentType, media] = chosen;
          bodyEncoding = bodyEncodingForContentType(contentType);
          if (bodyEncoding === undefined) {
            omitted.push({ method, path, reason: `request body content-type ${contentType} is not supported` });
            continue;
          }
          body = isRecord(media) ? schemaFromOpenApi(doc, media.schema) : { kind: "any" };
          if ((bodyEncoding === "form" || bodyEncoding === "multipart") && !isEncodableFormBody(body)) {
            omitted.push({ method, path, reason: `${bodyEncoding} body is not a named-field object; nothing to bracket-encode against` });
            continue;
          }
        }
      }
      if (body && method === "get") {
        omitted.push({
          method,
          path,
          reason: "GET request body is not supported by generated transports",
        });
        continue;
      }
      const success = successFromResponses(doc, op.responses);
      if (!body) bodyRequired = false;
      pending.push({
        path: wirePath,
        namingPath: path,
        tags: op.tags,
        method,
        kind,
        op,
        pathParams,
        queryParams,
        headerParams,
        cookieParams,
        body,
        bodyRequired,
        bodyEncoding,
        success: success.schema,
        successStatus: success.status,
        successMediaType: success.mediaType,
        successEmpty: success.empty,
        successDescription: success.description,
        errorStatuses: errorStatusesFrom(op.responses),
        errorBodies: errorBodiesFrom(doc, op.responses),
        stream: responsesHaveSse(op.responses),
        streamEvent: responsesHaveSse(op.responses) ? sseEventSchema(doc, op.responses) : undefined,
        authRequirements,
      });
    }
  }

  const shares = tagShares(pending);
  const grouped = new Map<string, Resource>();
  pending.forEach((item, index) => {
    const tag = firstUsableTag(item.tags);
    const resName = resourceName(
      item.namingPath,
      item.tags,
      tag ? shares.get(tag) ?? 0 : 0,
      pending.length,
      asString(item.op.operationId) || undefined,
    );
    const resource = grouped.get(resName) ?? {
      name: resName,
      singular: singularize(resName),
      operations: [],
    };
    const dispatchQuery = constantParams(item.queryParams);
    const dispatchHeaders = constantParams(item.headerParams);
    resource.operations.push({
      id: asString(item.op.operationId, `${resName}_${item.kind}_${index + 1}`),
      idAuthored: Boolean(asString(item.op.operationId)),
      name: opName(item.kind, resName),
      kind: item.kind,
      method: item.method,
      path: item.path,
      pathParams: item.pathParams,
      // A required param with a one-value enum is how a query-protocol API names
      // the operation on the wire (AWS keys Action in the query and X-Amz-Target
      // in a header). It is a constant, not an input: the transport sends it and
      // the caller never sees it, so it leaves the param lists here.
      queryParams: item.queryParams.filter((param) => !(param.name in dispatchQuery)),
      headerParams: item.headerParams.filter((param) => !(param.name in dispatchHeaders)),
      cookieParams: item.cookieParams,
      ...(Object.keys(dispatchQuery).length || Object.keys(dispatchHeaders).length
        ? {
          dispatch: {
            ...(Object.keys(dispatchQuery).length ? { query: dispatchQuery } : {}),
            ...(Object.keys(dispatchHeaders).length ? { headers: dispatchHeaders } : {}),
          },
        }
        : {}),
      body: item.body,
      bodyRequired: item.bodyRequired,
      bodyEncoding: item.bodyEncoding,
      success: item.success,
      successStatus: item.successStatus,
      successMediaType: item.successMediaType,
      ...(item.successEmpty ? { successEmpty: true } : {}),
      destructive: item.method === "delete",
      idempotent:
        item.method === "get" || item.method === "put" || item.method === "delete" || item.method === "query",
      summary: asString(item.op.summary) || undefined,
      description: asString(item.op.description) || undefined,
      successDescription: item.successDescription,
      deprecated: item.op.deprecated === true,
      errorStatuses: item.errorStatuses,
      errorBodies: item.errorBodies,
      stream: item.stream || undefined,
      ...(item.streamEvent ? { streamEvent: item.streamEvent } : {}),
      authRequirements: item.authRequirements,
    });
    grouped.set(resName, resource);
  });

  // Two operations that produce the same request are not addressable: a client
  // calling either one sends identical bytes, so no generated surface and no
  // conformance run can tell them apart. The apis.guru conversions of the AWS
  // query protocol hide the identity in a URL fragment the wire never carries,
  // and stripping it collapses a whole service onto one method and path. Where a
  // wire constant separates them the pair is fine; where nothing does, refuse
  // both rather than ship a client that cannot mean what it says.
  for (const resource of grouped.values()) {
    const seen = new Map<string, Operation[]>();
    for (const op of resource.operations) {
      const dispatch = dispatchParams(op);
      const key = [
        op.method,
        op.path,
        JSON.stringify(Object.entries(dispatch.query).sort()),
        JSON.stringify(Object.entries(dispatch.headers).sort()),
        // A required body field with a one-value enum tells two operations apart
        // as surely as a query key does. It stays in the body, where the generated
        // type already pins it to that literal, so it is read here for identity
        // only. Box declares `/oauth2/token` and `/oauth2/token#refresh` this way.
        JSON.stringify(Object.entries(bodyConstants(op.body)).sort()),
      ].join(" ");
      seen.set(key, [...(seen.get(key) ?? []), op]);
    }
    const unaddressable = new Set<Operation>();
    for (const group of seen.values()) {
      if (group.length < 2) continue;
      const ids = group.map((op) => op.id).sort();
      for (const op of group) {
        unaddressable.add(op);
        omitted.push({
          method: op.method,
          path: op.path,
          reason: `operation is not addressable: it sends the same request as ${ids.filter((id) => id !== op.id).join(", ")}, and no parameter distinguishes them`,
        });
      }
    }
    if (unaddressable.size) resource.operations = resource.operations.filter((op) => !unaddressable.has(op));
  }

  // `auth` and `authScheme` are the pre-authority compatibility projection.
  // The declared-schemes-without-security fallback above already picked the
  // first usable scheme, so the projection reads straight off the requirements.
  const authScheme = compatibilityAuth(globalAuthRequirements, authSchemes);
  const webhooks = webhooksFromDoc(doc);
  const ir: ApiIR = {
    name: asString(info.title, "API"),
    version: asString(info.version, "0.0.0"),
    baseUrl: firstServer,
    description: asString(info.description) || undefined,
    auth: authScheme.kind,
    authScheme,
    ...(Object.keys(authSchemes).length ? { authSchemes } : {}),
    authRequirements: globalAuthRequirements,
    resources: sortResources([...grouped.values()]),
    ...(webhooks.length || webhookSignature
      ? { webhooks: { events: webhooks, ...(webhookSignature ? { signature: webhookSignature } : {}) } }
      : {}),
    schemas,
    ...(omitted.length ? { omitted } : {}),
    source: {
      openapi: asString(doc.openapi, asString(doc.swagger, "unknown")),
      pathCount: Object.keys(paths).length,
      operationCount: pending.length,
    },
  };
  attachPagination(ir);
  refineSingletonGets(ir);
  stampNamedSchemas(ir);
  // sdk.py builds URLs as base + path + "?" + query; that concatenation is only
  // correct while no wire path smuggles a fragment or query-string past the strip.
  for (const resource of ir.resources) {
    for (const op of resource.operations) {
      if (op.path.includes("#") || op.path.includes("?")) {
        throw new Error(`${op.method.toUpperCase()} ${op.path}: a wire path must not carry # or ?`);
      }
    }
  }
  return ir;
}

function discriminatorFrom(raw: Json, variants: Schema[]): Discriminator | undefined {
  if (!isRecord(raw.discriminator)) return undefined;
  const property = asString(raw.discriminator.propertyName);
  if (!property) return undefined;
  const mapping: Record<string, string> = {};
  if (isRecord(raw.discriminator.mapping)) {
    for (const [key, value] of Object.entries(raw.discriminator.mapping)) {
      if (typeof value !== "string") continue;
      mapping[key] = value.split("/").at(-1) ?? value;
    }
  }
  if (!Object.keys(mapping).length) {
    for (const variant of variants) {
      const name = variant.kind === "object" || variant.kind === "ref" ? variant.name : undefined;
      if (name) mapping[name] = name;
    }
  }
  return { property, mapping };
}

/** Every schema node in the IR, walked once: the component table and both sides of
 *  every operation. A `$ref` compiles to an inlined copy, so one component name has
 *  many nodes and anything stamped on one of them has to reach all of them. */
function walkIr(ir: ApiIR, visit: (node: Schema) => void): void {
  for (const schema of Object.values(ir.schemas)) walkSchema(schema, visit);
  for (const resource of ir.resources) {
    for (const op of resource.operations) {
      if (op.body) walkSchema(op.body, visit);
      walkSchema(op.success, visit);
    }
  }
}

function stampNamedSchemas(ir: ApiIR): void {
  const unions: Array<Extract<Schema, { kind: "union" }>> = [];
  const named = new Map<string, Extract<Schema, { kind: "object" }>[]>();
  walkIr(ir, (node) => {
    if (node.kind === "union" && node.discriminator) unions.push(node);
    if (node.kind !== "object" || !node.name) return;
    const copies = named.get(node.name);
    if (copies) copies.push(node);
    else named.set(node.name, [node]);
  });
  for (const union of unions) {
    const disc = union.discriminator;
    if (!disc) continue;
    for (const [tag, name] of Object.entries(disc.mapping)) {
      // The tag lands on every copy of the mapping target, not only the table entry.
      // The reference server stubs the inlined site view while the generated
      // validation table reads the component, so a tag written to one and not the
      // other left the two disagreeing about the same field on the same response.
      for (const schema of named.get(name) ?? []) {
        schema.properties[disc.property] = {
          kind: "string",
          enum: mergeTags(schema.properties[disc.property], [tag]),
          nullable: false,
        };
        if (!schema.required.includes(disc.property)) schema.required.push(disc.property);
      }
    }
  }
}

const CURSOR_QUERY = new Set([
  "cursor",
  "starting_after",
  "after",
  "page_token",
  "pageToken",
  "next_token",
  "nextToken",
  "next_cursor",
  "nextCursor",
  "continuation",
  "continuationToken",
  "next",
]);
// Timestamp-style continuation params. Only treated as the cursor when no explicit
// cursor/page/offset param exists, and only in this order, so a `since`/`before`
// date *filter* on a page-numbered list (e.g. GitHub /user/repos) never wins over `page`.
const TIME_CURSOR_QUERY = ["until", "since", "before"];
const PAGE_QUERY = new Set(["page"]);
const OFFSET_QUERY = new Set(["offset"]);
const LIMIT_QUERY = new Set(["limit", "per_page", "page_size", "pageSize"]);

function attachPagination(ir: ApiIR): void {
  for (const resource of ir.resources) {
    for (const op of resource.operations) {
      if (op.kind !== "list") continue;
      const pagination = paginationFrom(op, ir.schemas);
      if (pagination) op.pagination = pagination;
    }
  }
}

function paginationFrom(op: Operation, schemas: Record<string, Schema>): Pagination | undefined {
  const body = op.bodyEncoding === undefined || op.bodyEncoding === "json"
    ? asObject(op.body ?? { kind: "any" }, schemas)
    : undefined;
  const bodyParams = body
    ? Object.entries(body.properties).map(([name, schema]) => ({ name, schema }))
    : [];
  const source = op.queryParams.some((param) =>
    CURSOR_QUERY.has(param.name)
    || PAGE_QUERY.has(param.name)
    || OFFSET_QUERY.has(param.name)
    || TIME_CURSOR_QUERY.includes(param.name))
    ? op.queryParams
    : bodyParams;
  const location: Pagination["location"] = source === op.queryParams ? "query" : "body";
  const cursor = source.find((param) => CURSOR_QUERY.has(param.name));
  const page = source.find((param) => PAGE_QUERY.has(param.name));
  const offset = source.find((param) => OFFSET_QUERY.has(param.name));
  const limit = source.find((param) => LIMIT_QUERY.has(param.name));
  // A timestamp continuation only counts when nothing more explicit is declared.
  const timeCursor = cursor || page || offset
    ? undefined
    : TIME_CURSOR_QUERY.map((name) => source.find((param) => param.name === name)).find(Boolean);
  const continuation = cursor ?? timeCursor;
  // No continuation, page, or offset param means there is no declared way to reach page 2.
  // A limit alone paginates nothing. Do not emit a pager or invent a `cursor` key the
  // spec never declared (which loops forever against a real server).
  if (!continuation && !page && !offset) return undefined;
  const style = continuation ? "cursor" : page ? "page" : "offset";
  const terminal = style === "page" ? listPageTerminalPaths(op.success, schemas) : undefined;
  const itemsPath = listItemsPath(op.success, schemas, { paginated: true });
  // A page whose declared shape has nowhere for rows is not a page the generated
  // pager can walk: an offset param beside a bare `type: object` (FastAPI `-> dict`,
  // Sardis `GET /ledger/entries`) reads the whole envelope as one row, and every
  // page looks like the last. The rows are undeclared, so the pager is too; the
  // params stay plain arguments. An object that declares fields keeps its pager:
  // a nested or untyped rows field is still a declared place an overlay can name.
  const envelope = asObject(op.success, schemas);
  if (itemsPath === "$" && envelope && Object.keys(envelope.properties).length === 0) return undefined;
  return {
    style,
    param: (continuation ?? page ?? offset)!.name,
    ...(location === "body" ? { location } : {}),
    limitParam: limit?.name,
    itemsPath,
    cursorPath: listCursorPath(op.success, schemas),
    ...terminal,
  };
}
