import { createServer, type IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import {
  identityPathParam,
  schemaNullable,
  type ApiIR,
  type AuthScheme,
  type Operation,
  type Resource,
  type Schema,
  operationAnswersNothing,
} from "./ir.js";
import { asObject, carriesIdentity, declaredArg, ENVELOPE_SKIP, envelopeItemKey, isAfterParam, LIST_ITEM_KEYS, listItemsPath, resolveSchema, scalarKind, schemaName, dispatchParams, unionArraySchema } from "./schema.js";
import { compileRoutes, matchAll, type RouteTable } from "./match/route.js";
import { specWireFindings } from "./spec-wire.js";
import { encodeSse, REFERENCE_STREAM_EVENTS } from "./sse.js";
import { lexSdl } from "./graphql.js";
import type { ObservedRequest } from "./raw-oracle.js";
import { answerMedia } from "./client/plan.js";
import { indexGraph } from "./graph/index.js";
import { graphOfView } from "./graph/legacy.js";

export const REFERENCE_TOKEN = "LOCKSTEP_TOKEN";
const CLOCK = "2026-08-20T12:00:00Z";
const SEED_COUNT = 5;

function cookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    if (trimmed.slice(0, eq) === name) return trimmed.slice(eq + 1);
  }
  return undefined;
}

function authSchemesForOperation(ir: ApiIR, op: Operation): AuthScheme[][] {
  const requirements = op.authRequirements ?? ir.authRequirements;
  if (requirements !== undefined) {
    if (!requirements.length) return [];
    return requirements.map((alternative) => alternative.schemes.flatMap((required) => {
      const scheme = ir.authSchemes?.[required.name];
      return scheme ? [scheme] : [];
    }));
  }
  const legacy: AuthScheme = ir.authScheme ?? { kind: ir.auth };
  return legacy.kind === "none" ? [] : [[legacy]];
}

function authorized(req: IncomingMessage, url: URL, ir: ApiIR, op: Operation, token: string): boolean {
  const alternatives = authSchemesForOperation(ir, op);
  if (!alternatives.length || alternatives.some((alternative) => !alternative.length)) return true;
  return alternatives.some((alternative) => alternative.every((auth) => {
    if (auth.kind === "apiKey" && auth.in === "query" && auth.name) return url.searchParams.get(auth.name) === token;
    if (auth.kind === "apiKey" && auth.in === "cookie" && auth.name) return cookieValue(req.headers.cookie, auth.name) === token;
    if (auth.kind === "apiKey" && auth.name) return req.headers[auth.name.toLowerCase()] === token;
    if (auth.kind === "basic") {
      const raw = token.includes(":") ? token : `${token}:`;
      return (req.headers.authorization ?? "") === `Basic ${Buffer.from(raw).toString("base64")}`;
    }
    return auth.kind === "bearer" && (req.headers.authorization ?? "") === (token.includes(" ") ? token : `Bearer ${token}`);
  }));
}

export interface ServeHandle {
  url: string;
  token: string;
  close: () => Promise<void>;
  armRateLimit: (method: string, path: string) => void;
  armConflict: (method: string, path: string) => void;
  armHang: (method: string, path: string) => void;
  armFieldError: (field: string, key: string) => void;
  reset: () => void;
}

/** Bodies the observe hook already drained, so the handlers can still read them. */
const observedBodies = new WeakMap<IncomingMessage, Buffer>();

function readBody(req: IncomingMessage): Promise<string> {
  const observed = observedBodies.get(req);
  if (observed) return Promise.resolve(observed.toString("utf8"));
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * Parse a request body by its Content-Type so the reference server round-trips
 * whatever a generated client actually sent. A form-encoded write is read as
 * form fields, not JSON.parsed into a single garbage key.
 */
function parseBody(req: IncomingMessage, raw: string): Record<string, unknown> {
  const ct = String(req.headers["content-type"] ?? "");
  if (ct.includes("application/x-www-form-urlencoded")) {
    return Object.fromEntries(new URLSearchParams(raw));
  }
  if (ct.includes("multipart/form-data")) {
    // Text parts only, mirroring what the generated clients marshal. Without
    // this the server 500s on every multipart op and a client that sends the
    // same wrong bytes still reads as agreeing with HTTP.
    const boundary = /boundary="?([^";]+)"?/.exec(ct)?.[1];
    if (!boundary) return {};
    const out: Record<string, unknown> = {};
    for (const part of raw.split(`--${boundary}`)) {
      const name = /Content-Disposition:[^\n]*name="([^"]+)"/i.exec(part)?.[1];
      const split = part.indexOf("\r\n\r\n");
      if (!name || split < 0) continue;
      out[name] = part.slice(split + 4).replace(/\r\n$/, "");
    }
    return out;
  }
  return JSON.parse(raw) as Record<string, unknown>;
}

/** One route table per IR, built on first use: the kernel matcher (src/match/route.ts) routes every request. */
const ROUTES = new WeakMap<ApiIR, RouteTable<{ resource: Resource; op: Operation }>>();

function routesOf(ir: ApiIR): RouteTable<{ resource: Resource; op: Operation }> {
  let table = ROUTES.get(ir);
  if (!table) {
    table = compileRoutes(ir.resources.flatMap((resource) => resource.operations.map((op) => ({ method: op.method.toUpperCase(), path: op.path, value: { resource, op } }))));
    ROUTES.set(ir, table);
  }
  return table;
}

function bodyError(
  body: Record<string, unknown>,
  schema: Schema | undefined,
  schemas: Record<string, Schema>,
  checkRequired: boolean,
): string | undefined {
  const object = schema ? asObject(schema, schemas, body) : undefined;
  if (!object) return undefined;
  if (checkRequired) {
    for (const key of object.required) {
      if (body[key] === undefined) return key;
    }
  }
  for (const [key, field] of Object.entries(object.properties)) {
    const value = body[key];
    if (value === undefined) continue;
    const resolved = resolveSchema(field, schemas);
    if (resolved.kind === "string" && resolved.enum && typeof value === "string" && !resolved.enum.includes(value)) {
      return key;
    }
  }
  return undefined;
}

function firstError(op: Operation, fallback: number): number {
  return op.errorStatuses.find((status) => status >= 400 && status < 500) ?? fallback;
}

export function notFoundStatus(op: Operation): number {
  if (op.errorStatuses.includes(404)) return 404;
  const clientError = op.errorStatuses.find((status) => status >= 400 && status < 500 && status !== 402);
  return clientError ?? 404;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const EXAMPLE_DEPTH = 10;

function pickUnionExample(
  schema: Extract<Schema, { kind: "union" }>,
  index: number,
  schemas: Record<string, Schema>,
): { variant: Schema; tag?: string } | undefined {
  const disc = schema.discriminator;
  const tags = disc ? Object.keys(disc.mapping) : [];
  const tag = tags[index % Math.max(tags.length, 1)];
  const mapped = tag && disc ? disc.mapping[tag] : undefined;
  if (mapped) {
    const variant =
      schema.variants.find((item) => (item.kind === "object" || item.kind === "ref") && item.name === mapped) ??
      schemas[mapped] ??
      schema.variants.find((item) => schemaName(item) === mapped);
    if (variant) return { variant, tag };
  }
  const objects = schema.variants.filter((variant) => resolveSchema(variant, schemas).kind === "object");
  const scalars = schema.variants.filter((variant) => {
    const kind = resolveSchema(variant, schemas).kind;
    return kind === "string" || kind === "integer" || kind === "number" || kind === "boolean";
  });
  // Expandable fields are string | Object. Prefer the id, not the expanded object.
  if (scalars.length && objects.length) return { variant: scalars[index % scalars.length]! };
  if (objects.length) return { variant: objects[index % objects.length]! };
  const fallback = schema.variants[index % Math.max(schema.variants.length, 1)];
  return fallback ? { variant: fallback } : undefined;
}

/** A guard fired, so the value stops growing here. It must still carry every
 *  required field: spec-wire walks the value, and a required key the stub skipped
 *  reads as the server contradicting its own schema. Recursion terminates on schema
 *  identity, so a required cycle bottoms out at {} rather than never returning. */
function requiredStub(
  resolved: Extract<Schema, { kind: "object" }>,
  index: number,
  schemas: Record<string, Schema>,
  seen: Set<Schema>,
): Record<string, unknown> {
  const next = new Set(seen);
  next.add(resolved);
  const stub: Record<string, unknown> = {};
  for (const field of resolved.required) {
    const fieldSchema = resolved.properties[field] ?? { kind: "string" as const, nullable: false };
    stub[field] = stubValue(fieldSchema, field, index, schemas, next);
  }
  return stub;
}

function stubValue(
  schema: Schema,
  key: string,
  index: number,
  schemas: Record<string, Schema>,
  seen: Set<Schema>,
): unknown {
  const resolved = resolveSchema(schema, schemas);
  if ("nullable" in resolved && resolved.nullable) return null;
  if (seen.has(resolved)) return resolved.kind === "array" ? [] : {};
  if (resolved.kind === "array") return [];
  if (resolved.kind === "object") return requiredStub(resolved, index, schemas, seen);
  if (resolved.kind === "union") {
    const picked = pickUnionExample(resolved, index, schemas);
    if (!picked) return {};
    const next = new Set(seen);
    next.add(resolved);
    const inner = stubValue(picked.variant, key, index, schemas, next);
    const disc = resolved.discriminator;
    if (disc && picked.tag && isRecord(inner)) return { ...inner, [disc.property]: picked.tag };
    return inner;
  }
  if (resolved.kind === "any" || resolved.kind === "ref") return {};
  return exampleValue(resolved, key, index, schemas, 0, seen);
}

export function requiredExampleValue(
  schema: Schema,
  key: string,
  index: number,
  schemas: Record<string, Schema>,
): unknown {
  return stubValue(schema, key, index, schemas, new Set());
}

/** A declared string format is a contract on the value, not prose. `created_at_1`
 *  in a `date-time` field is a lie a published client's own validator rejects, so
 *  the stub answers with a value of the declared shape. The clock matches the one
 *  `seedRecord` stamps, so a seeded timestamp and a shaped one never disagree. */
function formattedExample(format: string, index: number): string | undefined {
  if (format === "date-time" || format === "datetime") return CLOCK;
  if (format === "date") return CLOCK.slice(0, 10);
  if (format === "time") return CLOCK.slice(11, 19);
  if (/^uuid/.test(format)) return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
  if (format === "uri" || format === "url" || format === "uri-reference") return `https://example.com/${index}`;
  return undefined;
}

export function exampleValue(
  schema: Schema,
  key: string,
  index: number,
  schemas: Record<string, Schema> = {},
  depth = 0,
  seen: Set<Schema> = new Set(),
): unknown {
  const resolved = resolveSchema(schema, schemas);
  if ("nullable" in resolved && resolved.nullable && depth > 0) return null;
  if (depth > EXAMPLE_DEPTH) {
    if (resolved.kind === "array") return [];
    if (resolved.kind === "object") return requiredStub(resolved, index, schemas, seen);
    if (resolved.kind === "union" || resolved.kind === "any" || resolved.kind === "ref") {
      return "nullable" in resolved && resolved.nullable ? null : stubValue(resolved, key, index, schemas, seen);
    }
  }
  if (resolved.kind === "string") {
    if (resolved.enum?.length) return resolved.enum[index % resolved.enum.length];
    if (resolved.format === "email" || key === "email") return `user${index}@example.com`;
    const formatted = resolved.format ? formattedExample(resolved.format, index) : undefined;
    if (formatted !== undefined) return formatted;
    if (key === "id") return `${key}_${index}`;
    return `${key}_${index}`;
  }
  if (resolved.kind === "integer" || resolved.kind === "number") return index;
  if (resolved.kind === "boolean") return true;
  if (resolved.kind === "array") {
    return resolved.items ? [exampleValue(resolved.items, key, index, schemas, depth + 1, seen)] : [];
  }
  if (resolved.kind === "union") {
    const disc = resolved.discriminator;
    const picked = pickUnionExample(resolved, index, schemas);
    if (!picked) return resolved.nullable ? null : {};
    const inner = exampleValue(picked.variant, key, index, schemas, depth + 1, seen);
    if (disc && picked.tag && isRecord(inner)) return { ...inner, [disc.property]: picked.tag };
    return inner;
  }
  if (resolved.kind === "object") {
    if (seen.has(resolved) && depth > 0) return requiredStub(resolved, index, schemas, seen);
    const next = new Set(seen);
    next.add(resolved);
    const record: Record<string, unknown> = {};
    for (const [field, fieldSchema] of Object.entries(resolved.properties)) {
      const fieldKind = resolveSchema(fieldSchema, schemas).kind;
      if (ENVELOPE_SKIP.has(field) && fieldKind === "array") {
        record[field] = [];
        continue;
      }
      record[field] = exampleValue(fieldSchema, field, index, schemas, depth + 1, next);
    }
    for (const field of resolved.required) {
      if (field in record) continue;
      const fieldSchema = resolved.properties[field] ?? { kind: "string" as const, nullable: false };
      record[field] = exampleValue(fieldSchema, field, index, schemas, depth + 1, next);
    }
    return record;
  }
  return {};
}

/** A PATCH body merges into the stored record before shaping: plain objects
 *  merge recursively, arrays and scalars replace. A shallow spread dropped a
 *  nested sibling (`settings.lang`) and the index-1 stub value answered and
 *  persisted in its place. Not RFC 7386: null is a value, never a deletion. */
export function deepMerge(base: unknown, patch: unknown): unknown {
  if (!isRecord(base) || !isRecord(patch)) return patch;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) out[key] = deepMerge(out[key], value);
  return out;
}

function mergeCompatible(
  schema: Schema,
  base: unknown,
  overlay: unknown,
  schemas: Record<string, Schema>,
): unknown {
  const resolved = resolveSchema(schema, schemas);
  if (overlay === undefined) return base;
  // An untyped schema cannot contradict the overlay; keeping the base here served
  // an empty stub in place of every seeded row on schema-less list pages.
  if (resolved.kind === "any") return overlay;
  if (!isRecord(overlay)) {
    return specWireFindings(resolved, overlay, schemas).some((finding) => finding.kind === "type") ? base : overlay;
  }
  const object = asObject(resolved, schemas, overlay);
  if (!object) return base;
  const out = isRecord(base) ? { ...base } : {};
  for (const [key, value] of Object.entries(overlay)) {
    const field = object.properties[key];
    if (!field) continue;
    const fieldResolved = resolveSchema(field, schemas);
    if (fieldResolved.kind === "object" && isRecord(value) && isRecord(out[key])) {
      out[key] = mergeCompatible(fieldResolved, out[key], value, schemas);
      continue;
    }
    const bad = specWireFindings(fieldResolved, value, schemas).some(
      (finding) => finding.kind === "type" || finding.kind === "missing_required",
    );
    if (!bad) out[key] = value;
  }
  return out;
}

function setItems(page: unknown, itemsPath: string, rows: unknown[], invent = false): unknown {
  if (itemsPath === "$") {
    if (Array.isArray(page)) return rows;
    if (!isRecord(page)) return page;
    for (const key of LIST_ITEM_KEYS) {
      if (Array.isArray(page[key])) {
        page[key] = rows;
        return page;
      }
    }
    for (const [key, value] of Object.entries(page)) {
      if (ENVELOPE_SKIP.has(key)) continue;
      if (Array.isArray(value)) {
        page[key] = rows;
        return page;
      }
    }
    // No array slot anywhere (a schema-less or empty-object page). The rows still have
    // to reach the wire or every walk against this server is vacuous: plant them under
    // the first loose key, which the harness and both emitted pagers read. Only where
    // the schema tolerates an extra key, and never over a declared non-array field
    // (autodealerdata types `data` as an object; clobbering it lies about the schema).
    if (invent && page.data === undefined) page.data = rows;
    return page;
  }
  if (!isRecord(page)) return { [itemsPath.replace(/^\$\./, "")]: rows };
  const key = itemsPath.replace(/^\$\./, "").split(".")[0] || "data";
  page[key] = rows;
  return page;
}

export function shapeSuccess(
  schema: Schema,
  schemas: Record<string, Schema>,
  options?: { index?: number; overlay?: unknown; itemsPath?: string; items?: unknown[] },
): unknown {
  const index = options?.index ?? 1;
  const itemsPath = options?.itemsPath ?? listItemsPath(schema, schemas);
  const resolved = resolveSchema(schema, schemas);
  if (itemsPath === "$" && options?.items) {
    if (resolved.kind === "array") return options.items;
    // An untyped success declares no shape to violate, and the rows still have to
    // reach the wire: serve them under the first loose key both row readers know.
    if (resolved.kind === "any") return { data: options.items };
    if (resolved.kind !== "object") return exampleValue(schema, "value", index, schemas);
  }
  const shaped = exampleValue(schema, "value", index, schemas);
  const inventRows = resolved.kind !== "object" || resolved.additional;
  const withItems = options?.items ? setItems(shaped, itemsPath, options.items, inventRows) : shaped;
  const wrapKey = envelopeItemKey(schema, schemas);
  if (options?.overlay !== undefined && wrapKey && isRecord(withItems)) {
    const field = asObject(schema, schemas)?.properties[wrapKey];
    // Wrap the overlay under the envelope key only when it fits the wrapped field at
    // least as well as the outer schema. An identity-less item (Asana's Goal, GitHub's
    // advisory) otherwise reads as an envelope and the whole record lands inside its
    // first object-valued property (owner, cvss), so every page re-serves index-stamped
    // top-level fields and a page walk sees the same ids on every page.
    const outer = asObject(schema, schemas);
    const inner = field ? asObject(field, schemas) : undefined;
    const overlayKeys = isRecord(options.overlay) ? Object.keys(options.overlay) : [];
    const outerHits = overlayKeys.filter((key) => outer?.properties[key]).length;
    const innerHits = overlayKeys.filter((key) => inner?.properties[key]).length;
    if (field && (!overlayKeys.length || innerHits >= outerHits)) {
      withItems[wrapKey] = mergeCompatible(field, withItems[wrapKey], options.overlay, schemas);
      return withItems;
    }
  }
  return options?.overlay !== undefined ? mergeCompatible(schema, withItems, options.overlay, schemas) : withItems;
}

export function itemSchema(
  schema: Schema | undefined,
  schemas: Record<string, Schema>,
  itemsPath?: string,
): Schema | undefined {
  if (!schema) return undefined;
  const resolved = resolveSchema(schema, schemas);
  if (resolved.kind === "array") return resolveSchema(resolved.items, schemas);
  const object = asObject(resolved, schemas);
  // A declared itemsPath names the rows outright, and identity on the envelope
  // does not veto it: callfire history carries an id beside `calls`, and the
  // rows are the calls, not copies of the envelope.
  if (object && itemsPath && itemsPath !== "$") {
    const key = itemsPath.replace(/^\$\./, "").split(".")[0];
    const field = key ? object.properties[key] : undefined;
    const viaArray = field ? unionArraySchema(field, schemas) : undefined;
    if (viaArray) return resolveSchema(viaArray.items, schemas);
    // The declared rows field is untyped (Jotform's Envelope `content`). There is no
    // item shape to shape rows against, and falling through would return the envelope
    // itself, so every row would be a copy of the page.
    if (field && resolveSchema(field, schemas).kind === "any") return undefined;
  }
  // A schema that carries its own identity is the item, not an envelope around one.
  // The same answer `envelopeItemKey` and `listItemsPath` read: without it Polar's
  // Product unwrapped to the item type of its first array field, and every write
  // shaped against that foreign schema dropped the request body.
  if (object && !carriesIdentity(object, schemas)) {
    for (const key of LIST_ITEM_KEYS) {
      const field = object.properties[key];
      if (!field) continue;
      const inner = resolveSchema(field, schemas);
      if (inner.kind === "array") return resolveSchema(inner.items, schemas);
    }
    for (const [key, field] of Object.entries(object.properties)) {
      if (ENVELOPE_SKIP.has(key)) continue;
      const inner = resolveSchema(field, schemas);
      if (inner.kind === "array") return resolveSchema(inner.items, schemas);
    }
    const wrap = envelopeItemKey(object, schemas);
    if (wrap) {
      const field = object.properties[wrap];
      if (field) return asObject(field, schemas) ?? resolveSchema(field, schemas);
    }
  }
  return resolved;
}

function typedSeedId(item: Schema | undefined, resource: Resource, index: number, schemas: Record<string, Schema>): string | number | boolean {
  const idField = item ? asObject(item, schemas)?.properties.id : undefined;
  const seedForKind = (schema: Schema): string | number | boolean | undefined => {
    const kind = scalarKind(schema, schemas);
    if (kind === "integer" || kind === "number") return index;
    // A boolean address has two values. The seed takes the true side.
    if (kind === "boolean") return true;
    return undefined;
  };
  if (idField) {
    const seeded = seedForKind(idField);
    if (seeded !== undefined) return seeded;
  }
  // A path param the spec types as a number cannot be addressed by a synthetic string id,
  // even when the response body carries no id field to copy the type from. The identity is
  // the last parameter in the path, which is not always the last one declared.
  const get = resource.operations.find((op) => op.kind === "get");
  const identity = get ? identityPathParam(get) : undefined;
  const addressed = identity ? get?.pathParams.find((param) => param.name === identity) : undefined;
  if (addressed) {
    // A path param that declares an enum, example, or default accepts only those
    // values, so the first seeded record is addressed by the same value the docs, the
    // CLI, and MCP use. Later seeds keep the synthetic id, which only has to be distinct.
    const declared = index === 1 ? declaredArg(addressed) : undefined;
    if (declared !== undefined) return declared;
    const seeded = seedForKind(addressed.schema);
    if (seeded !== undefined) return seeded;
  }
  return `${resource.singular}_${index}`;
}

export function seedId(resource: Resource, index: number, schemas: Record<string, Schema>): string | number | boolean {
  const record = seedRecord(resource, index, schemas);
  if (
    record.id !== undefined
    && (typeof record.id === "string" || typeof record.id === "number" || typeof record.id === "boolean")
  ) {
    return record.id;
  }
  const get = resource.operations.find((op) => op.kind === "get");
  const idField = get ? asObject(get.success, schemas)?.properties.id : undefined;
  const item = itemSchema(get?.success, schemas);
  return typedSeedId(item ?? (idField ? get!.success : undefined), resource, index, schemas);
}

export function seedRecord(resource: Resource, index: number, schemas: Record<string, Schema>): Record<string, unknown> {
  const getItem = itemSchema(resource.operations.find((op) => op.kind === "get")?.success, schemas);
  const listOp = resource.operations.find((op) => op.kind === "list" || op.kind === "create");
  const listItem = itemSchema(listOp?.success, schemas, listOp?.pagination?.itemsPath);
  const item = getItem ?? listItem;
  // The id's type comes from the schema that declares an id. The first get op can be a
  // foreign entity (callfire's /contacts/dncs/universals/{toNumber} has none), and an id
  // seeded off it contradicts the list item's type, so the merge drops it and every page
  // re-serves index-stamped ids.
  const idBearing = [getItem, listItem].find((schema) => schema && asObject(schema, schemas)?.properties.id);
  const id = typedSeedId(idBearing ?? getItem ?? listItem, resource, index, schemas);
  const record: Record<string, unknown> = {};
  for (const schema of [listItem, getItem]) {
    if (!schema) continue;
    const value = exampleValue(schema, resource.singular, index, schemas);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) Object.assign(record, value);
  }
  const object = item ? asObject(item, schemas, record) : undefined;
  record.id = id;
  const get = resource.operations.find((op) => op.kind === "get");
  const pathKey = get ? identityPathParam(get) : undefined;
  if (pathKey && pathKey !== "id") record[pathKey] = id;
  if (object?.properties.created_at && record.created_at === undefined) {
    record.created_at = CLOCK;
  }
  if (item && !object?.properties.created_at) delete record.created_at;
  if (Object.keys(record).length === 1) return { id };
  return record;
}

function hasProp(schema: Schema | undefined, key: string, schemas: Record<string, Schema>): boolean {
  return Boolean(schema && asObject(schema, schemas)?.properties[key]);
}

function usableSuccess(schema: Schema, schemas: Record<string, Schema>): boolean {
  return resolveSchema(schema, schemas).kind !== "any";
}

/** The one body every surface documents and replays for a write op. Shared so the
 *  documented example, the comparable-call check, and the predicted response all
 *  derive from the same value. */
export function exampleBody(op: Operation, schemas: Record<string, Schema>): Record<string, unknown> {
  const value = op.body ? exampleValue(op.body, "body", 1, schemas) : {};
  return isRecord(value) ? (value as Record<string, unknown>) : {};
}


/** One filter rule for every list surface: a key no record carries is an input
 *  (a dispatch or scoping param), not a filter; a carried key must match. */
export function applyListFilter(
  rows: Record<string, unknown>[],
  entries: Iterable<[string, string]>,
  skip: (key: string) => boolean,
): Record<string, unknown>[] {
  let out = rows;
  for (const [key, value] of entries) {
    if (skip(key)) continue;
    if (!out.some((row) => key in row)) continue;
    out = out.filter((row) => String(row[key] ?? "") === value);
  }
  return out;
}


/** Form and multipart marshaling stringifies every value. A body of plain
 *  single-line strings survives the round trip (undici normalizes a bare
 *  newline to CRLF, so multiline values do not); anything else would come back
 *  retyped. One predicate for the server, the prediction, and the surfaces. */
export function encodedBodySurvives(op: Operation, schemas: Record<string, Schema>): boolean {
  if (op.bodyEncoding !== "form" && op.bodyEncoding !== "multipart") return true;
  const hasBinary = (schema: Schema, seen = new Set<Schema>()): boolean => {
    const resolved = resolveSchema(schema, schemas);
    if (seen.has(resolved)) return false;
    seen.add(resolved);
    if (resolved.kind === "string") return resolved.format === "binary";
    if (resolved.kind === "array") return resolved.items ? hasBinary(resolved.items, seen) : false;
    if (resolved.kind === "object") return Object.values(resolved.properties).some((child) => hasBinary(child, new Set(seen)));
    if (resolved.kind === "union") return resolved.variants.some((child) => hasBinary(child, new Set(seen)));
    return false;
  };
  if (op.body && hasBinary(op.body)) return false;
  return Object.values(exampleBody(op, schemas)).every((value) => typeof value === "string" && !/[\r\n]/.test(value));
}

/** The same round-trip rule as encodedBodySurvives, for a body the caller chose. */
export function bodySurvivesEncoding(op: Operation, body: Record<string, unknown>): boolean {
  if (op.bodyEncoding !== "form" && op.bodyEncoding !== "multipart") return true;
  return Object.values(body).every((value) => typeof value === "string" && !/[\r\n]/.test(value));
}

export function referenceExample(
  ir: ApiIR,
  resource: Resource,
  op: Operation,
  query?: Record<string, string | number | boolean>,
  /** The body the documented call sends. Defaults to the shared exampleBody. */
  sent?: Record<string, unknown>,
): unknown | undefined {
  if (op.stream) return undefined;
  if (op.kind === "create" && (sent ? bodySurvivesEncoding(op, sent) : encodedBodySurvives(op, ir.schemas)) && !op.graphql) {
    // Mirrors the live create handler exactly: same overlay recipe, counter at 1
    // (the docs claim resets the store first), same CLOCK stamp. A bodyless create
    // is just as predictable: exampleBody is {} and the overlay is the seeded id.
    const itemType = itemSchema(op.success, ir.schemas) ?? op.success;
    const body = sent ?? exampleBody(op, ir.schemas);
    // The reset store seeds SEED_COUNT records per resource, so the first
    // create after a reset lands on SEED_COUNT + 1.
    const idValue = typedSeedId(itemType, resource, SEED_COUNT + 1, ir.schemas);
    const item = shapeSuccess(itemType, ir.schemas, { index: 1, overlay: { ...body, id: idValue } });
    const stored = isRecord(item) ? (item as Record<string, unknown>) : { id: idValue };
    if (asObject(itemType, ir.schemas)?.properties.id) stored.id = idValue;
    if (hasProp(itemType, "created_at", ir.schemas)) stored.created_at = CLOCK;
    return shapeSuccess(op.success, ir.schemas, { index: 1, overlay: stored });
  }
  if (op.kind === "get") {
    return shapeSuccess(op.success, ir.schemas, { index: 1, overlay: seedRecord(resource, 1, ir.schemas) });
  }
  if (op.kind === "list") {
    const seeded = [1, 2, 3, 4, 5]
      .map((index) => seedRecord(resource, index, ir.schemas))
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));
    // The documented call may carry required query keys; the prediction runs
    // them through the same filter the live server applies.
    const entries = Object.entries(query ?? {}).map(([key, value]) => [key, String(value)] as [string, string]);
    const rows = applyListFilter(seeded, entries, (key) => key === op.pagination?.param || key === op.pagination?.limitParam);
    // The live handler pages the filtered rows. A documented call that carries a
    // required limit or page key must shrink the prediction the same way, or
    // generate alone writes a README the reference server contradicts.
    const page = referencePage(op, rows, query);
    // The documented JSON must match what the live reference server serves; a
    // GraphQL list is a connection page, built by the same wrapper serve uses.
    return op.graphql
      ? wrapConnection(op, page.rows, page.next, ir.schemas)
      : wrapList(op, page.rows, page.next, ir.schemas, { currentPage: page.currentPage, limit: page.limit, totalItems: rows.length });
  }
  return undefined;
}

/** The page the list handlers serve, in one place so the documented prediction
 *  and the served rows cannot drift. GraphQL keys off `first`/`after`, REST off
 *  the declared pagination params; both default the page size to 10. */
export function referencePage(
  op: Operation,
  rows: Record<string, unknown>[],
  query?: Record<string, unknown>,
): { rows: Record<string, unknown>[]; next: string | null; currentPage: number; limit: number } {
  if (op.graphql) {
    const limitRaw = Number(query?.[op.pagination?.limitParam ?? "first"] ?? 10);
    const size = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 10;
    const start = Math.max(0, Number(query?.[op.pagination?.param ?? "after"] ?? 0) || 0);
    return {
      rows: rows.slice(start, start + size),
      next: start + size < rows.length ? String(start + size) : null,
      currentPage: Math.floor(start / size) + 1,
      limit: size,
    };
  }
  const limit = Number(query?.[op.pagination?.limitParam ?? "limit"] ?? 10);
  const size = Number.isFinite(limit) && limit > 0 ? limit : 10;
  const style = op.pagination?.style ?? "cursor";
  const rawCursor = query?.[op.pagination?.param ?? "page"];
  const rawPage = Number(rawCursor ?? (style === "page" ? 1 : 0));
  let start = style === "page" ? Math.max(0, (rawPage - 1) * size) : Math.max(0, rawPage);
  // An after-style cursor that is not this server's own offset token is a row id, the
  // way Resend and Stripe continue a has_more page: the page starts after that row.
  if (style === "cursor" && isAfterParam(op.pagination?.param) && typeof rawCursor === "string" && rawCursor !== "" && !Number.isFinite(rawPage)) {
    const at = rows.findIndex((row) => String(row.id) === rawCursor);
    start = at >= 0 ? at + 1 : rows.length;
  }
  const hasMore = start + size < rows.length;
  return {
    rows: rows.slice(start, start + size),
    next: hasMore ? String(style === "page" ? rawPage + 1 : start + size) : null,
    currentPage: style === "page" ? rawPage : Math.floor(start / size) + 1,
    limit: size,
  };
}

function cursorValue(
  next: string | null,
  schema: Schema,
  schemas: Record<string, Schema>,
): unknown {
  const resolved = resolveSchema(schema, schemas);
  // A spec may declare its cursor as a link object rather than a bare token. Writing
  // the token there contradicts the schema, so the declared shape is built instead.
  if (resolved.kind === "object") {
    return next === null && schemaNullable(resolved) ? null : exampleValue(resolved, "cursor", 1, schemas);
  }
  if (next !== null) {
    // The token is a stringified offset. A spec is free to type its cursor as a number.
    if (resolved.kind === "integer" || resolved.kind === "number") {
      const numeric = Number(next);
      return Number.isFinite(numeric) ? numeric : next;
    }
    return next;
  }
  if (schemaNullable(resolved)) return null;
  return resolved.kind === "string" ? "" : undefined;
}

function wrapList(
  op: Operation,
  rows: Record<string, unknown>[],
  next: string | null,
  schemas: Record<string, Schema>,
  paginationMeta?: { currentPage: number; limit: number; totalItems: number },
): unknown {
  const itemsPath = op.pagination?.itemsPath ?? listItemsPath(op.success, schemas);
  // A param-free GET whose success schema is the record itself reads as a list to the
  // compiler and is not one: `GET /account`, `GET /me`, `GET /self`. There is nowhere
  // to write rows, so it answers with the stored record rather than an example page
  // whose first array field was overwritten with whole entities.
  if (itemsPath === "$" && carriesIdentity(op.success, schemas)) {
    return shapeSuccess(op.success, schemas, { index: 1, overlay: rows[0] });
  }
  const itemType = itemSchema(op.success, schemas, itemsPath);
  const items = itemType
    ? rows.map((row, index) => shapeSuccess(itemType, schemas, { index: index + 1, overlay: row }))
    : rows;
  const page = shapeSuccess(op.success, schemas, { index: 0, itemsPath, items });
  if (!isRecord(page)) return page;
  const successShape = asObject(op.success, schemas);
  // Honour the cursor field the spec names. Writing only next_cursor left camelCase
  // envelopes without a cursor, so page two was never reachable from page one.
  const cursorPath = op.pagination?.cursorPath;
  const topCursorKey = cursorPath?.startsWith("$.pagination.")
    ? undefined
    : (cursorPath?.replace(/^\$\./, "") ?? "next_cursor");
  const nextCursorSchema = topCursorKey ? successShape?.properties[topCursorKey] : undefined;
  if (topCursorKey && nextCursorSchema) {
    const value = cursorValue(next, nextCursorSchema, schemas);
    if (value !== undefined) page[topCursorKey] = value;
  }
  if (hasProp(op.success, "count", schemas)) page.count = rows.length;
  // A has_more flag says whether another page exists, so it is the wire truth, not an example.
  for (const key of ["has_more", "hasMore"]) {
    const flag = successShape?.properties[key];
    if (flag && resolveSchema(flag, schemas).kind === "boolean") page[key] = next !== null;
  }
  const nextSchema = successShape?.properties.next;
  if (nextSchema) {
    const value = cursorValue(next, nextSchema, schemas);
    if (value !== undefined) page.next = value;
  }
  // A first page has no previous cursor, which is the same state an exhausted next
  // is in, so it takes the same treatment: null only where the schema allows null.
  const previousSchema = successShape?.properties.previous;
  if (previousSchema) {
    const value = cursorValue(null, previousSchema, schemas);
    if (value !== undefined) page.previous = value;
  }
  if (hasProp(op.success, "pagination", schemas) && isRecord(page.pagination)) {
    const paginationSchema = asObject(op.success, schemas)?.properties.pagination;
    const paginationShape = paginationSchema ? asObject(paginationSchema, schemas) : undefined;
    const nestedCursorKey = cursorPath?.startsWith("$.pagination.")
      ? cursorPath.slice("$.pagination.".length)
      : "next_cursor";
    const nestedNextCursor = paginationShape?.properties[nestedCursorKey];
    if (nestedNextCursor) {
      const value = cursorValue(next, nestedNextCursor, schemas);
      if (value !== undefined) page.pagination[nestedCursorKey] = value;
    }
    const nestedNext = paginationShape?.properties.next;
    if (nestedNext) {
      const value = cursorValue(next, nestedNext, schemas);
      if (value !== undefined) page.pagination.next = value;
    }
    if (paginationShape?.properties.total_count) page.pagination.total_count = rows.length;
    // The last page number: a page-number pager stops on it, so it is the real count of pages when the list knows it.
    if (paginationShape?.properties.max_page) {
      page.pagination.max_page = paginationMeta ? Math.max(1, Math.ceil(paginationMeta.totalItems / paginationMeta.limit)) : next ? 2 : 1;
    }
    if (paginationMeta) {
      if (paginationShape?.properties.currentPage) page.pagination.currentPage = paginationMeta.currentPage;
      if (paginationShape?.properties.current_page) page.pagination.current_page = paginationMeta.currentPage;
      if (paginationShape?.properties.limit) page.pagination.limit = paginationMeta.limit;
      if (paginationShape?.properties.totalItems) page.pagination.totalItems = paginationMeta.totalItems;
      if (paginationShape?.properties.total_items) page.pagination.total_items = paginationMeta.totalItems;
      const totalPages = Math.ceil(paginationMeta.totalItems / paginationMeta.limit);
      if (paginationShape?.properties.totalPages) page.pagination.totalPages = totalPages;
      if (paginationShape?.properties.total_pages) page.pagination.total_pages = totalPages;
    }
  }
  return page;
}


/* --------------------------------------------------------------- graphql */

/** The root field of a document is the dispatch key: one endpoint, one POST, and
 *  the body says which operation this is. Read with the SDL lexer so a client that
 *  reformats or renames the document still lands on the same operation. */
export function rootFieldOf(query: string): string | undefined {
  const tokens = lexSdl(query);
  let parens = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const value = tokens[i]!.value;
    if (value === "(") parens += 1;
    else if (value === ")") parens -= 1;
    else if (value === "{" && parens === 0) {
      const next = tokens[i + 1];
      return next?.kind === "name" ? next.value : undefined;
    }
  }
  return undefined;
}

function graphqlIndexOf(ir: ApiIR): Map<string, { resource: Resource; op: Operation }> {
  const index = new Map<string, { resource: Resource; op: Operation }>();
  for (const resource of ir.resources) {
    for (const op of resource.operations) {
      if (op.graphql) index.set(op.graphql.field, { resource, op });
    }
  }
  return index;
}

function scalarVariables(variables: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(variables)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") out[key] = String(value);
  }
  return out;
}

/** A connection page. The cursor lives under `pageInfo`, and `hasNextPage` is the
 *  signal that a page is not the last one; a Relay `endCursor` stays non-null on
 *  the final page, so cursor emptiness cannot be the stop condition. */
function wrapConnection(op: Operation, rows: Record<string, unknown>[], next: string | null, schemas: Record<string, Schema>): unknown {
  const itemsPath = op.pagination?.itemsPath ?? listItemsPath(op.success, schemas);
  const itemType = itemSchema(op.success, schemas, itemsPath);
  const items = itemType
    ? rows.map((row, index) => shapeSuccess(itemType, schemas, { index: index + 1, overlay: row }))
    : rows;
  const page = shapeSuccess(op.success, schemas, { index: 0, itemsPath, items });
  if (!isRecord(page)) return page;
  const shape = asObject(op.success, schemas);
  const pageInfoKey = op.pagination?.cursorPath?.replace(/^\$\./, "").split(".")[0] ?? "pageInfo";
  const pageInfoShape = shape?.properties[pageInfoKey] ? asObject(shape.properties[pageInfoKey]!, schemas) : undefined;
  if (pageInfoShape) {
    const info: Record<string, unknown> = {};
    if (pageInfoShape.properties.endCursor) info.endCursor = next ?? String(rows.length);
    if (pageInfoShape.properties.startCursor) info.startCursor = "0";
    if (pageInfoShape.properties.hasNextPage) info.hasNextPage = next !== null;
    if (pageInfoShape.properties.hasPreviousPage) info.hasPreviousPage = false;
    page[pageInfoKey] = info;
  }
  return page;
}

/**
 * The operations whose success the spec answers as text (text/plain, text/csv), by "METHOD path", with the media
 * type: the reference server sends such a body as text, as the generated clients decode it (response kind text).
 */
function textAnswerMedia(ir: ApiIR): Map<string, string> {
  const out = new Map<string, string>();
  const graph = graphOfView(ir);
  const index = indexGraph(graph);
  for (const node of graph.operations.values()) {
    const media = answerMedia(node, index);
    if (media?.kind === "text") out.set(`${node.route.method.toUpperCase()} ${node.route.path}`, media.mediaType);
  }
  return out;
}

/** The object-typed property a mutation payload carries its subject in. */
function payloadSubjectKey(schema: Schema, schemas: Record<string, Schema>): string | undefined {
  const object = asObject(schema, schemas);
  if (!object) return undefined;
  for (const [key, field] of Object.entries(object.properties)) {
    if (ENVELOPE_SKIP.has(key)) continue;
    if (asObject(field, schemas)) return key;
  }
  return undefined;
}

function matchOp(
  ir: ApiIR,
  method: string,
  pathname: string,
  query?: URLSearchParams,
  headers?: Record<string, string | string[] | undefined>,
): { resource: Resource; op: Operation; args: Record<string, string> } | undefined {
  const verb = method.toLowerCase();
  // Every operation with this method whose template matches, most specific template first (a
  // literal segment beats a hole). Only the exact method: HEAD does not borrow a GET route here.
  const candidates = matchAll(routesOf(ir), method, pathname)
    .filter((hit) => hit.value.op.method === verb)
    .map((hit) => ({ resource: hit.value.resource, op: hit.value.op, args: hit.params }));
  if (candidates.length <= 1) return candidates[0];
  const sentQuery = (name: string): string | undefined => query?.get(name) ?? undefined;
  const sentHeader = (name: string): string | undefined => {
    const raw = headers?.[name.toLowerCase()];
    return Array.isArray(raw) ? raw[0] : raw;
  };
  let fallback: { resource: Resource; op: Operation; args: Record<string, string> } | undefined;
  for (const candidate of candidates) {
    const keys = dispatchParams(candidate.op);
    const entries = [...Object.entries(keys.query).map(([name, value]) => [sentQuery(name), value] as const),
      ...Object.entries(keys.headers).map(([name, value]) => [sentHeader(name), value] as const)];
    if (!entries.length) {
      fallback ??= candidate;
      continue;
    }
    if (entries.every(([sent, declared]) => sent === declared)) return candidate;
  }
  // Every candidate declared a dispatch key and none matched: the request names
  // no operation, and serving an arbitrary sibling would hide a client that
  // stopped sending its key. No route is the honest answer.
  return fallback;
}

export async function startReferenceServer(
  ir: ApiIR,
  port = 0,
  options?: {
    seed?: boolean;
    token?: string;
    /** Sees every request before routing. Check hands the raw-spec oracle in here. */
    observe?: (request: ObservedRequest) => void;
  },
): Promise<ServeHandle> {
  const token = options?.token ?? REFERENCE_TOKEN;
  const stores = new Map<string, Map<string, Record<string, unknown>>>();
  const counters = new Map<string, number>();
  const textAnswers = textAnswerMedia(ir);
  let pending429: { method: string; path: string } | undefined;
  let pending409: { method: string; path: string } | undefined;
  let pendingHang: { method: string; path: string } | undefined;
  let pendingFieldError: { field: string; key: string } | undefined;

  const reset = () => {
    stores.clear();
    counters.clear();
    pending429 = undefined;
    pending409 = undefined;
    pendingHang = undefined;
    pendingFieldError = undefined;
    for (const resource of ir.resources) {
      const store = new Map<string, Record<string, unknown>>();
      stores.set(resource.name, store);
      counters.set(resource.name, 0);
      if (options?.seed !== false) {
        for (let i = 1; i <= SEED_COUNT; i += 1) {
          const record = seedRecord(resource, i, ir.schemas);
          store.set(String(record.id), record);
          counters.set(resource.name, i);
        }
      }
    }
  };
  reset();

  const graphql = graphqlIndexOf(ir);
  const graphqlPath = [...graphql.values()][0]?.op.path ?? "/graphql";

  /**
   * One endpoint, one verb. Everything that distinguishes two operations is in the
   * body, so dispatch reads the document rather than the route, and a resolver
   * failure answers 200 with `errors` the way a GraphQL server does.
   */
  const serveGraphqlRequest = async (
    req: IncomingMessage,
    url: URL,
    send: (status: number, body?: unknown) => void,
  ): Promise<void> => {
    if ((req.method ?? "GET").toUpperCase() !== "POST" || url.pathname !== graphqlPath) {
      return send(404, { errors: [{ message: `no GraphQL endpoint at ${url.pathname}` }] });
    }
    const raw = (await readBody(req)) || "{}";
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return send(400, { errors: [{ message: "malformed request body" }] });
    }
    if (!isRecord(parsed) || typeof parsed.query !== "string") {
      return send(400, { errors: [{ message: "must provide a query string" }] });
    }
    const field = rootFieldOf(parsed.query);
    const found = field ? graphql.get(field) : undefined;
    if (!found) {
      return send(200, { errors: [{ message: `Cannot query field "${field ?? ""}" on type "Query".` }] });
    }
    if (!authorized(req, url, ir, found.op, token)) {
      return send(401, { errors: [{ message: "unauthorized" }] });
    }
    const { resource, op } = found;
    const variables = isRecord(parsed.variables) ? parsed.variables : {};
    const store = stores.get(resource.name) ?? new Map<string, Record<string, unknown>>();
    const notFound = (message: string) => send(200, { data: { [field!]: null }, errors: [{ message }] });
    const lookup = (value: unknown) => (value === undefined || value === null ? undefined : store.get(String(value)));

    /** An armed resolver failure on a nullable field: the entity still resolves, the
     *  field is null, and `errors` names its path. It is the only shape that carries
     *  usable data next to a complaint, so it is the shape the response rule turns on. */
    const ok = (payload: unknown) => {
      const body: Record<string, unknown> = { data: { [field!]: payload } };
      if (pendingFieldError && pendingFieldError.field === field) {
        const { key } = pendingFieldError;
        pendingFieldError = undefined;
        if (isRecord(payload)) payload[key] = null;
        body.errors = [{ message: `resolver failed for ${key}`, path: [field, key] }];
      }
      return send(200, body);
    };

    if (op.kind === "list") {
      let rows = [...store.values()].sort((a, b) => String(a.id).localeCompare(String(b.id)));
      const skip = new Set([op.pagination?.param, op.pagination?.limitParam, "before", "last", "orderBy", "includeArchived"]);
      rows = applyListFilter(rows, Object.entries(scalarVariables(variables)), (key) => skip.has(key));
      const page = referencePage(op, rows, variables);
      return ok(wrapConnection(op, page.rows, page.next, ir.schemas));
    }

    if (op.kind === "get") {
      if (!op.body) {
        return ok(shapeSuccess(op.success, ir.schemas, { index: 1, overlay: seedRecord(resource, 1, ir.schemas) }));
      }
      const record = lookup(variables.id);
      if (!record) return notFound(`Entity not found: ${resource.singular}`);
      return ok(shapeSuccess(op.success, ir.schemas, { index: 1, overlay: record }));
    }

    if (op.kind === "create") {
      const input = isRecord(variables.input) ? variables.input : variables;
      const n = (counters.get(resource.name) ?? 0) + 1;
      counters.set(resource.name, n);
      const entity = { ...seedRecord(resource, n, ir.schemas), ...input };
      store.set(String(entity.id), entity);
      return ok(mutationPayload(op, entity));
    }

    if (op.kind === "update") {
      const record = lookup(variables.id);
      if (!record) return notFound(`Entity not found: ${resource.singular}`);
      const input = isRecord(variables.input) ? variables.input : variables;
      const next = { ...record, ...input, id: record.id };
      store.set(String(next.id), next);
      return ok(mutationPayload(op, next));
    }

    if (op.kind === "delete") {
      const record = lookup(variables.id);
      if (!record) return notFound(`Entity not found: ${resource.singular}`);
      store.delete(String(record.id));
      return ok(mutationPayload(op, record));
    }

    const record = lookup(variables.id);
    return ok(mutationPayload(op, record ?? {}));
  };

  /** A mutation answers with a payload wrapper, not with the entity. */
  const mutationPayload = (op: Operation, entity: Record<string, unknown>): unknown => {
    const shaped = shapeSuccess(op.success, ir.schemas, { index: 1 });
    if (!isRecord(shaped)) return shaped;
    if ("success" in shaped) shaped.success = true;
    // exampleValue nulls a nullable object, and a payload subject is usually nullable.
    // The subject is the one field a caller needs after a mutation, so fill it.
    const key = payloadSubjectKey(op.success, ir.schemas);
    const subject = key ? asObject(op.success, ir.schemas)?.properties[key] : undefined;
    if (key && subject && entity.id !== undefined) {
      // The caller reads the mutation's result off this field. Stamping only the id
      // over a seeded stub loses the input the mutation just wrote, the same way the
      // REST update path did.
      shaped[key] = shapeSuccess(subject, ir.schemas, { index: 1, overlay: entity });
    }
    return shaped;
  };

  const sockets = new Set<Socket>();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    // The matched operation's success answers nothing (operationAnswersNothing).
    let emptySuccess = false;
    // The text media type the matched operation's success declares (text/plain, text/csv), if any.
    let textAnswer: string | undefined;
    const send = (status: number, body?: unknown) => {
      res.statusCode = status;
      // 204 and 205 are null-body statuses: fetch hands the caller a null body,
      // so a JSON payload sent with one would only make the client throw. Guard
      // it here, where every success path already routes through. A success the
      // spec declares without content carries none either: the reference server
      // answers what the spec says, and a typed client returns nothing for it.
      if (body === undefined || status === 204 || status === 205 || (emptySuccess && status >= 200 && status < 300)) {
        res.end();
        return;
      }
      // A success declared as text goes out as that text, the way a typed client decodes it.
      if (textAnswer && status >= 200 && status < 300 && typeof body === "string") {
        res.setHeader("content-type", textAnswer);
        res.end(body);
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(body));
    };

    try {
      if (options?.observe) {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        const body = Buffer.concat(chunks);
        observedBodies.set(req, body);
        options.observe({ method: req.method ?? "GET", path: url.pathname, query: url.searchParams, headers: req.headers, body });
      }
      if (graphql.size) return await serveGraphqlRequest(req, url, send);
      const hit = matchOp(ir, req.method ?? "GET", url.pathname, url.searchParams, req.headers);
      if (!hit) return send(404, { error: "no_route" });
      const { resource, op, args } = hit;
      emptySuccess = operationAnswersNothing(op);
      textAnswer = textAnswers.get(`${op.method.toUpperCase()} ${op.path}`);
      const probe = /health|ready|livez|readyz/i.test(`${op.id} ${op.path}`);
      if (!probe && !authorized(req, url, ir, op, token)) {
        return send(401, { error: "unauthorized" });
      }
      if (
        pendingHang &&
        op.method === pendingHang.method &&
        op.path === pendingHang.path
      ) {
        pendingHang = undefined;
        return;
      }
      if (
        pending409 &&
        op.method === pending409.method &&
        op.path === pending409.path
      ) {
        pending409 = undefined;
        res.setHeader("x-request-id", "ref-409");
        return send(409, { error: "conflict" });
      }
      if (
        pending429 &&
        op.method === pending429.method &&
        op.path === pending429.path
      ) {
        pending429 = undefined;
        res.setHeader("retry-after", "0");
        res.setHeader("x-request-id", "ref-429");
        return send(429, { error: "rate_limited" });
      }

      const store = stores.get(resource.name) ?? new Map<string, Record<string, unknown>>();
      const idField = identityPathParam(op) ?? "id";
      const id = args[idField];
      const lookup = (value: unknown) => {
        if (value === undefined || value === null) return undefined;
        const key = String(value);
        return store.get(key) ?? [...store.values()].find((row) => String(row.id) === key || String(row[idField]) === key);
      };

      if (op.stream) {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        res.end(encodeSse(REFERENCE_STREAM_EVENTS));
        return;
      }

      if (op.kind === "list") {
        const authQueryNames = new Set(authSchemesForOperation(ir, op)
          .flat()
          .filter((scheme) => scheme.kind === "apiKey" && scheme.in === "query" && scheme.name)
          .map((scheme) => scheme.name!));
        let rows = [...store.values()].sort((a, b) => String(a.id).localeCompare(String(b.id)));
        const body = op.pagination?.location === "body"
          ? parseBody(req, (await readBody(req)) || "{}")
          : undefined;
        const invalid = body === undefined ? undefined : bodyError(body, op.body, ir.schemas, true);
        if (invalid) return send(firstError(op, 422), { error: "invalid", field: invalid });
        const bodyRecord = isRecord(body) ? body : {};
        const entries: Iterable<[string, string]> = op.pagination?.location === "body"
          ? Object.entries(bodyRecord).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)])
          : url.searchParams.entries();
        rows = applyListFilter(rows, entries, (key) =>
          key === op.pagination?.param || key === op.pagination?.limitParam ||
          authQueryNames.has(key));
        // searchParams.get takes the first of a repeated key; fromEntries takes the last.
        const query = op.pagination?.location === "body"
          ? bodyRecord
          : Object.fromEntries([...url.searchParams.keys()].map((key) => [key, url.searchParams.get(key)]));
        const page = referencePage(op, rows, query);
        return send(op.successStatus || 200, wrapList(op, page.rows, page.next, ir.schemas, { currentPage: page.currentPage, limit: page.limit, totalItems: rows.length }));
      }

      if (op.kind === "create") {
        const raw = (await readBody(req)) || "{}";
        const body = parseBody(req, raw);
        const invalid = bodyError(body, op.body, ir.schemas, true);
        if (invalid) return send(firstError(op, 422), { error: "invalid", field: invalid });
        const n = (counters.get(resource.name) ?? 0) + 1;
        counters.set(resource.name, n);
        const itemType = itemSchema(op.success, ir.schemas) ?? op.success;
        const idValue = typedSeedId(itemType, resource, n, ir.schemas);
        const item = shapeSuccess(itemType, ir.schemas, { index: 1, overlay: { ...body, id: idValue } });
        const stored = isRecord(item) ? item : { id: idValue };
        if (asObject(itemType, ir.schemas)?.properties.id) stored.id = idValue;
        if (hasProp(itemType, "created_at", ir.schemas)) stored.created_at = CLOCK;
        store.set(String(stored.id ?? idValue), stored);
        return send(op.successStatus || 201, shapeSuccess(op.success, ir.schemas, { index: 1, overlay: stored }));
      }

      if (op.kind === "get") {
        // A singleton read (`GET /me`, `GET /policy`, `GET /accounts/{id}/balance`)
        // names no record of its own: it answers with the resource's first stored
        // record, the same row the list path used to serve for it.
        if (!op.pathParams.length) {
          const first = [...store.values()].sort((a, b) => String(a.id).localeCompare(String(b.id)))[0];
          return send(op.successStatus || 200, shapeSuccess(op.success, ir.schemas, { index: 1, overlay: first ?? seedRecord(resource, 1, ir.schemas) }));
        }
        const record = lookup(id);
        return record
          ? send(op.successStatus || 200, shapeSuccess(op.success, ir.schemas, { index: 1, overlay: record }))
          : send(notFoundStatus(op), { error: "not_found" });
      }

      if (op.kind === "update") {
        const record = lookup(id);
        if (!record) return send(notFoundStatus(op), { error: "not_found" });
        const raw = (await readBody(req)) || "{}";
        const body = parseBody(req, raw);
        const invalid = bodyError(body, op.body, ir.schemas, false);
        if (invalid) return send(firstError(op, 422), { error: "invalid", field: invalid });
        const itemType = itemSchema(op.success, ir.schemas) ?? op.success;
        const mergedRaw = deepMerge(record, body);
        const merged = isRecord(mergedRaw) ? mergedRaw : { ...record, ...body };
        const nextRaw = shapeSuccess(itemType, ir.schemas, { index: 1, overlay: { ...merged, id: record.id } });
        const next = isRecord(nextRaw) ? nextRaw : merged;
        if (record.id !== undefined) next.id = record.id;
        store.set(String(next.id ?? id), next);
        return send(op.successStatus || 200, shapeSuccess(op.success, ir.schemas, { index: 1, overlay: next }));
      }

      if (op.kind === "delete") {
        const record = lookup(id);
        if (!record || !store.delete(String(record.id ?? id))) return send(notFoundStatus(op), { error: "not_found" });
        return op.successStatus === 204 ? send(204) : send(op.successStatus || 200, {});
      }

      const record = lookup(id);
      if (id && !record) return send(notFoundStatus(op), { error: "not_found" });
      if (op.successStatus === 204) return send(204);
      const raw = req.method === "GET" ? "{}" : (await readBody(req)) || "{}";
      const body = parseBody(req, raw);
      if (!usableSuccess(op.success, ir.schemas)) {
        return send(op.successStatus || 200, { ok: true });
      }
      return send(
        op.successStatus || 200,
        shapeSuccess(op.success, ir.schemas, { index: 1, overlay: { ...(record ?? {}), ...body } }),
      );
    } catch (error) {
      if (process.env.LOCKSTEP_SERVE_DEBUG) process.stderr.write(`serve 500: ${error instanceof Error ? error.stack : error}\n`);
      send(500, { error: "server" });
    }
  });

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  await new Promise<void>((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("reference server failed to bind");
  return {
    url: `http://127.0.0.1:${address.port}`,
    token,
    armRateLimit: (method, path) => {
      pending429 = { method, path };
    },
    armConflict: (method, path) => {
      pending409 = { method, path };
    },
    armHang: (method, path) => {
      pendingHang = { method, path };
    },
    armFieldError: (field, key) => {
      pendingFieldError = { field, key };
    },
    reset,
    close: () =>
      new Promise((resolve, reject) => {
        for (const socket of sockets) socket.destroy();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
