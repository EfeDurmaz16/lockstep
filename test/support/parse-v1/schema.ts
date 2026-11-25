// Frozen copy of src/schema.ts at 6f9db3e6. Test only; deleted by PR 10 with toLegacyIr.
import type { ApiIR, Discriminator, Schema } from "../../../src/ir.js";

export function resolveSchema(
  schema: Schema,
  schemas: Record<string, Schema>,
  seen = new Set<string>(),
): Schema {
  if (schema.kind !== "ref") return schema;
  if (seen.has(schema.name)) return { kind: "any" };
  const target = schemas[schema.name];
  if (!target) return schema;
  seen.add(schema.name);
  const resolved = resolveSchema(target, schemas, seen);
  // A nullable ref resolves to a nullable view of its target.
  if (schema.nullable && resolved.kind !== "any" && resolved.kind !== "ref" && !resolved.nullable) {
    return { ...resolved, nullable: true };
  }
  return resolved;
}

/** What a `$ref` the document never declares compiles to. `resolveSchema` hands such a ref
 * back unresolved, and an undeclared schema says nothing about its fields, so neither
 * emitter may claim any and both must still compile. One source read by the TypeScript and
 * the Python emitter, so a kit cannot type-check in one language and fail in the other. */
export const UNRESOLVED_REF_TYPE = {
  ts: "Record<string, unknown>",
  py: "dict[str, object]",
} as const;

export function walkSchema(schema: Schema, visit: (node: Schema) => void): void {
  visit(schema);
  if (schema.kind === "array") walkSchema(schema.items, visit);
  if (schema.kind === "object") {
    for (const field of Object.values(schema.properties)) walkSchema(field, visit);
  }
  if (schema.kind === "union") {
    for (const variant of schema.variants) walkSchema(variant, visit);
  }
}

export function schemaName(schema: Schema): string | undefined {
  if (schema.kind === "ref" || schema.kind === "object") return schema.name;
  return undefined;
}

export function pickUnionVariant(
  schema: Extract<Schema, { kind: "union" }>,
  value: unknown,
  schemas: Record<string, Schema> = {},
  depth = 0,
): Schema | undefined {
  const disc = schema.discriminator;
  if (!disc) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const tag = (value as Record<string, unknown>)[disc.property];
  if (typeof tag !== "string") return undefined;
  const mapped = disc.mapping[tag];
  if (mapped) {
    const named = schema.variants.find((variant) => schemaName(variant) === mapped);
    if (named) return named;
    if (schemas[mapped]) return schemas[mapped];
  }
  for (const variant of schema.variants) {
    // Carry the depth so a variant that loops back is stopped by asObject's
    // ceiling; the guard set stays fresh so non-cyclic resolution is unchanged.
    const object = asObject(variant, schemas, undefined, new Set(), depth + 1);
    const field = object?.properties[disc.property];
    if (field?.kind === "string" && field.enum?.includes(tag)) return variant;
  }
  return undefined;
}

export function countDiscriminators(schema: Schema): number {
  let n = 0;
  walkSchema(schema, (node) => {
    if ((node.kind === "union" || node.kind === "object") && node.discriminator) n += 1;
  });
  return n;
}

export function countIrDiscriminators(ir: ApiIR): number {
  let n = 0;
  for (const schema of Object.values(ir.schemas)) n += countDiscriminators(schema);
  for (const resource of ir.resources) {
    for (const op of resource.operations) {
      if (op.body) n += countDiscriminators(op.body);
      n += countDiscriminators(op.success);
    }
  }
  return n;
}

// No real schema nests unions this deep; past it a cycle a caller failed to
// break degrades to an opaque record instead of overflowing the stack.
const MAX_SCHEMA_DEPTH = 100;

export function asObject(
  schema: Schema,
  schemas: Record<string, Schema>,
  value?: unknown,
  seen = new Set<string>(),
  depth = 0,
): Extract<Schema, { kind: "object" }> | undefined {
  if (depth > MAX_SCHEMA_DEPTH) return undefined;
  // A ref already on this path renders as an opaque record; the depth ceiling
  // above is the backstop for cycles through inline (unnamed) unions.
  if (schema.kind === "ref") {
    if (seen.has(schema.name)) return undefined;
    seen.add(schema.name);
  }
  const resolved = resolveSchema(schema, schemas);
  if (resolved.kind === "object") return resolved;
  if (resolved.kind === "union") {
    const picked = pickUnionVariant(resolved, value, schemas, depth + 1);
    if (picked) return asObject(picked, schemas, value, seen, depth + 1);
    for (const variant of resolved.variants) {
      const object = asObject(variant, schemas, value, seen, depth + 1);
      if (object) return object;
    }
  }
  return undefined;
}

const TIME_FORMAT = /^(date|date-time|time)$/;

/** Property names the spec types as a date, date-time, or time anywhere in the
 *  schema, following refs. These drift between two stateful servers, so an
 *  oracle compare treats them as volatile even when their name looks stable. */
export function volatileFieldNames(
  schema: Schema,
  schemas: Record<string, Schema>,
  seen = new Set<string>(),
  out = new Set<string>(),
  depth = 0,
): Set<string> {
  if (depth > MAX_SCHEMA_DEPTH) return out;
  const resolved = resolveSchema(schema, schemas);
  if (resolved.kind === "array") return volatileFieldNames(resolved.items, schemas, seen, out, depth + 1);
  if (resolved.kind === "union") {
    for (const variant of resolved.variants) volatileFieldNames(variant, schemas, seen, out, depth + 1);
    return out;
  }
  if (resolved.kind === "object") {
    if (resolved.name) {
      if (seen.has(resolved.name)) return out;
      seen.add(resolved.name);
    }
    for (const [name, field] of Object.entries(resolved.properties)) {
      const leaf = resolveSchema(field, schemas);
      if ((leaf.kind === "string" || leaf.kind === "number") && leaf.format && TIME_FORMAT.test(leaf.format)) {
        out.add(name);
      }
      volatileFieldNames(field, schemas, seen, out, depth + 1);
    }
  }
  return out;
}

/** The tag property a discriminator names accepts what the schema declares and what
 *  the mapping points here under. Overwriting the declared list with the tags made
 *  one copy of a component disagree with another (Adyen maps five tags at a variant
 *  whose component enumerates four), and the stub and the validation table then read
 *  different schemas for one field. */
export function mergeTags(declared: Schema | undefined, tags: string[]): string[] {
  const existing = declared?.kind === "string" ? declared.enum ?? [] : [];
  return [...new Set([...existing, ...tags])];
}

export function stampDiscriminator(schema: Schema, disc: Discriminator): Schema {
  if (schema.kind !== "object") return schema;
  const tags = Object.entries(disc.mapping)
    .filter(([, name]) => name === schema.name)
    .map(([tag]) => tag);
  if (!tags.length) return schema;
  const required = schema.required.includes(disc.property)
    ? schema.required
    : [...schema.required, disc.property];
  return {
    ...schema,
    properties: {
      ...schema.properties,
      [disc.property]: { kind: "string", enum: mergeTags(schema.properties[disc.property], tags), nullable: false },
    },
    required,
  };
}

export const LIST_ITEM_KEYS = ["items", "data", "results", "result", "objects"];
export const ENVELOPE_SKIP = new Set([
  "errors",
  "error",
  "warnings",
  "messages",
  "pagination",
  "meta",
  "metadata",
  "links",
  "cursors",
  "cursor",
  "next_cursor",
  "success",
  "has_more",
  "result_info",
]);

/** The array a field names, looking through a nullable union: AWS models list
 *  fields as `union [T[], null]`, and a reader that sees only `union` walks zero rows. */
export function unionArraySchema(
  field: Schema,
  schemas: Record<string, Schema>,
): Extract<Schema, { kind: "array" }> | undefined {
  const resolved = resolveSchema(field, schemas);
  if (resolved.kind === "array") return resolved;
  if (resolved.kind !== "union") return undefined;
  for (const variant of resolved.variants) {
    const inner = resolveSchema(variant, schemas);
    if (inner.kind === "array") return inner;
  }
  return undefined;
}

function firstArrayKey(object: Extract<Schema, { kind: "object" }>, schemas: Record<string, Schema>): string | undefined {
  for (const key of LIST_ITEM_KEYS) {
    const field = object.properties[key];
    if (!field) continue;
    if (resolveSchema(field, schemas).kind === "array") return key;
  }
  for (const [key, field] of Object.entries(object.properties)) {
    if (ENVELOPE_SKIP.has(key)) continue;
    if (resolveSchema(field, schemas).kind === "array") return key;
  }
  // Arrays wrapped in nullable unions. When several compete, rows of objects beat
  // rows of scalars: profilingGroups is the list, profilingGroupNames is its index.
  const wrapped = Object.entries(object.properties)
    .filter(([key]) => !ENVELOPE_SKIP.has(key))
    .map(([key, field]) => [key, unionArraySchema(field, schemas)] as const)
    .filter((entry): entry is [string, Extract<Schema, { kind: "array" }>] => Boolean(entry[1]));
  const objectRows = wrapped.find(([, arr]) => asObject(arr.items, schemas));
  return (objectRows ?? wrapped[0])?.[0];
}

/** A schema that carries its own identity is the record, not an envelope around one.
 *  Every walk that asks where an operation keeps its rows reads this one answer:
 *  `listItemsPath`, `envelopeItemKey`, and the reference server's `itemSchema`. Split
 *  between two of them it let `GET /account` shape rows against `Account` and then
 *  write them into `$.entitlements`, so the stub and the walk that reads it back
 *  resolved one site to two schemas. */
export function carriesIdentity(schema: Schema, schemas: Record<string, Schema>): boolean {
  const object = asObject(schema, schemas);
  if (!object || !(object.properties.id || object.properties.$id)) return false;
  // An envelope can carry its own id and still be a page: an array under a list
  // key (britbox ItemList has `id` beside `items`) marks it a page, so identity
  // does not win there. An array under a non-list key (britbox Account carries
  // `entitlements`) says nothing, and the record reading stands.
  for (const key of LIST_ITEM_KEYS) {
    const field = object.properties[key];
    if (field && resolveSchema(field, schemas).kind === "array") return false;
  }
  return true;
}

export function listItemsPath(
  schema: Schema,
  schemas: Record<string, Schema>,
  options?: { paginated?: boolean },
): string {
  const resolved = resolveSchema(schema, schemas);
  if (resolved.kind === "array") return "$";
  const object = asObject(resolved, schemas);
  if (!object) return "$";
  // Declared pagination means the response is a page whatever keys it carries:
  // an id beside the rows (callfire history has `id` beside `calls`) must not
  // collapse the itemsPath to the envelope itself.
  if (!options?.paginated && carriesIdentity(object, schemas)) return "$";
  const key = firstArrayKey(object, schemas);
  if (key) return `$.${key}`;
  // A paginated response is a page, so its rows live somewhere. When the spec types
  // every field but one and leaves exactly one untyped (Jotform's Envelope `content`),
  // that field is the rows: an itemsPath of `$` here reads zero rows out of every page.
  // Two or more untyped fields stay ambiguous and keep `$`.
  if (options?.paginated) {
    const untyped = Object.entries(object.properties).filter(
      ([name, field]) => !ENVELOPE_SKIP.has(name) && resolveSchema(field, schemas).kind === "any",
    );
    if (untyped.length === 1) return `$.${untyped[0]![0]}`;
  }
  return "$";
}

export function envelopeItemKey(schema: Schema, schemas: Record<string, Schema>): string | undefined {
  const object = asObject(schema, schemas);
  if (!object) return undefined;
  if (carriesIdentity(object, schemas)) return undefined;
  for (const key of ["data", "payment", "customer", "order", "object"]) {
    const field = object.properties[key];
    if (field && asObject(field, schemas)) return key;
  }
  for (const [key, field] of Object.entries(object.properties)) {
    if (ENVELOPE_SKIP.has(key)) continue;
    if (asObject(field, schemas)) return key;
  }
  return undefined;
}

export function createdIdPath(schema: Schema, schemas: Record<string, Schema>): string {
  const object = asObject(schema, schemas);
  if (!object) return "$.id";
  if (object.properties.id) return "$.id";
  const data = object.properties.data;
  if (data) {
    const inner = asObject(data, schemas);
    if (inner?.properties.id) return "$.data.id";
  }
  const wrap = envelopeItemKey(schema, schemas);
  if (wrap) {
    const inner = asObject(object.properties[wrap] ?? { kind: "any" }, schemas);
    if (inner?.properties.id) return `$.${wrap}.id`;
  }
  return "$.id";
}

/** The scalar family a path param or id field is addressed by. One list, read by the
 * CLI emitter and by the reference server, so a generated address and a seeded
 * address can never disagree. */
export function scalarKind(
  schema: Schema,
  schemas: Record<string, Schema>,
): "string" | "integer" | "number" | "boolean" {
  const resolved = resolveSchema(schema, schemas);
  if (resolved.kind === "integer") return "integer";
  if (resolved.kind === "number") return "number";
  if (resolved.kind === "boolean") return "boolean";
  if (resolved.kind === "union") {
    // A union is only worth parsing when every member that is not null agrees.
    const kinds = new Set(
      resolved.variants
        .map((variant) => resolveSchema(variant, schemas))
        .filter((variant) => variant.kind !== "any")
        .map((variant) => scalarKind(variant, schemas)),
    );
    if (kinds.size === 1) return [...kinds][0] ?? "string";
    // integer and number are one family on the wire. The looser parse wins.
    if ([...kinds].every((kind) => kind === "integer" || kind === "number")) return "number";
  }
  return "string";
}

/** Cursor field names we have seen on the wire, most specific first, both casings. */
export const CURSOR_KEYS = [
  "next_cursor",
  "nextCursor",
  "next_page_token",
  "nextPageToken",
  "next_page",
  "nextPage",
  "end_cursor",
  "endCursor",
  "cursor",
];

/**
 * A cursor parameter that takes the id of the last row seen (`after`, `starting_after`,
 * `after_id`). A `has_more` page without a cursor field is continued through it. Read by
 * the generated pagers and the harness walk, so both continue the same pages.
 */
export function isAfterParam(name: string | undefined): boolean {
  return Boolean(name && /after/i.test(name));
}

/** Objects a response hangs its `pagination` block under, outermost first. `""` is the
 * response body itself. One list, read by the parser and by both emitted fallbacks, so a
 * spec read and a wire read cannot disagree about where a cursor lives. A body that puts
 * its cursor in `meta.pagination` and a reader that only looks at the top level walk one
 * page and call it the whole list. */
export const CURSOR_ENVELOPES = ["", "meta", "data"];

/** A nested `next` is a cursor. A top-level `next` is usually a link and is read elsewhere. */
export const NESTED_CURSOR_KEYS = [...CURSOR_KEYS, "next"];

/** Envelope keys a row read falls back to when a paginated body is an object and the
 * IR carries no itemsPath for the rows. One list, read by the harness `itemsFromPage`
 * and by both emitted pagers, so the harness and a generated pager can never count a
 * page's rows differently when the itemsPath is `$`. */
export const LOOSE_ROW_KEYS = ["data", "items", "results"];

function firstCursorKey(
  object: Extract<Schema, { kind: "object" }>,
  keys: readonly string[],
): string | undefined {
  return keys.find((key) => object.properties[key]);
}

export function listCursorPath(schema: Schema, schemas: Record<string, Schema>): string | undefined {
  const object = asObject(schema, schemas);
  if (!object) return undefined;
  const top = firstCursorKey(object, CURSOR_KEYS);
  if (top) return `$.${top}`;
  for (const envelope of CURSOR_ENVELOPES) {
    const holder = envelope ? asObject(object.properties[envelope] ?? { kind: "any" }, schemas) : object;
    const block = holder?.properties.pagination;
    const inner = block ? asObject(block, schemas) : undefined;
    const nested = inner ? firstCursorKey(inner, NESTED_CURSOR_KEYS) : undefined;
    if (nested) return `$.${envelope ? `${envelope}.` : ""}pagination.${nested}`;
  }
  return undefined;
}

/**
 * Exact response paths for page-number terminal metadata. The generated pager reads
 * only the pair committed to the IR. It never probes runtime response keys.
 */
export function listPageTerminalPaths(
  schema: Schema,
  schemas: Record<string, Schema>,
): { currentPagePath: string; totalPagesPath: string } | undefined {
  const object = asObject(schema, schemas);
  if (!object) return undefined;
  const pairs = [
    ["currentPage", "totalPages"],
    ["current_page", "total_pages"],
    ["page", "totalPages"],
    ["page", "total_pages"],
    ["page", "pages"],
    ["page", "pageCount"],
    ["page", "page_count"],
    ["page", "lastPage"],
    ["page", "last_page"],
  ] as const;
  for (const envelope of CURSOR_ENVELOPES) {
    const holder = envelope ? asObject(object.properties[envelope] ?? { kind: "any" }, schemas) : object;
    if (!holder) continue;
    const candidates = [
      { object: holder, prefix: `$.${envelope ? `${envelope}.` : ""}` },
      {
        object: asObject(holder.properties.pagination ?? { kind: "any" }, schemas),
        prefix: `$.${envelope ? `${envelope}.` : ""}pagination.`,
      },
    ];
    for (const candidate of candidates) {
      if (!candidate.object) continue;
      const pair = pairs.find(([current, total]) => candidate.object?.properties[current] && candidate.object.properties[total]);
      if (pair) {
        return {
          currentPagePath: `${candidate.prefix}${pair[0]}`,
          totalPagesPath: `${candidate.prefix}${pair[1]}`,
        };
      }
    }
  }
  return undefined;
}

export function itemIdPath(itemsPath: string, idField = "id"): string {
  return itemsPath === "$" ? `$.0.${idField}` : `${itemsPath}.0.${idField}`;
}

export function schemaRisk(schema: Schema, schemas: Record<string, Schema>, depth = 0): number {
  if (depth > 4) return 0;
  const resolved = resolveSchema(schema, schemas);
  switch (resolved.kind) {
    case "union":
      return 3 + resolved.variants.reduce((sum, variant) => sum + schemaRisk(variant, schemas, depth + 1), 0);
    case "string":
      return (resolved.enum?.length ? 2 : 0) + (resolved.nullable ? 1 : 0);
    case "array":
      return schemaRisk(resolved.items, schemas, depth + 1);
    case "object":
      return Object.values(resolved.properties).reduce(
        (sum, field) => sum + schemaRisk(field, schemas, depth + 1),
        resolved.nullable ? 1 : 0,
      );
    default:
      return "nullable" in resolved && resolved.nullable ? 1 : 0;
  }
}

function isScalarHint(value: unknown): value is string | number | boolean {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

/** The value a spec declares for one parameter: its own example, then the schema's
 *  example, first enum member, and default. Undefined when nothing is declared, so
 *  the caller keeps its own seed. Shared by scenario proposal and by the documented
 *  examples, which must not disagree about what value the parameter accepts. */
export function declaredArg(param: {
  schema: Schema;
  example?: unknown;
  default?: unknown;
}): string | number | boolean | undefined {
  const schema = param.schema as Schema & { example?: unknown; default?: unknown; enum?: unknown[] };
  // An enum is the contract: a hint outside it would fail the kit's own guards,
  // so out-of-enum examples and defaults lose to the first member.
  const admits = (value: unknown): boolean => !schema.enum?.length || schema.enum.includes(value);
  if (isScalarHint(param.example) && admits(param.example)) return param.example;
  if (isScalarHint(schema.example) && admits(schema.example)) return schema.example;
  if (schema.kind === "string" && isScalarHint(schema.enum?.[0])) return schema.enum[0] as string;
  if (isScalarHint(schema.default) && admits(schema.default)) return schema.default;
  if (isScalarHint(param.default) && admits(param.default)) return param.default;
  return undefined;
}

/** Required params with a one-element enum are dispatch keys, not inputs: the
 *  spec admits exactly one legal value (AWS keys Action in the query and
 *  X-Amz-Target in a header). The server routes on them and every surface
 *  sends them unprompted. */
export function dispatchParams(op: {
  queryParams: { name: string; required?: boolean; schema: Schema }[];
  headerParams: { name: string; required?: boolean; schema: Schema }[];
  dispatch?: { query?: Record<string, string>; headers?: Record<string, string> };
}): { query: Record<string, string>; headers: Record<string, string> } {
  // Parse lifts the constants out of the param lists, so a current IR answers
  // from `dispatch`. An IR written before that still carries them as params,
  // and `check --ir` reads those files, so keep deriving as the fallback.
  if (op.dispatch) return { query: { ...op.dispatch.query }, headers: { ...op.dispatch.headers } };
  return { query: constantParams(op.queryParams), headers: constantParams(op.headerParams) };
}

/** A required param whose schema admits exactly one value carries no caller choice. */
export function constantParams(params: { name: string; required?: boolean; schema: Schema }[]): Record<string, string> {
  return Object.fromEntries(
    params
      .filter((param) => param.required && (param.schema as Schema & { enum?: unknown[] }).enum?.length === 1)
      .map((param) => [param.name, String((param.schema as Schema & { enum?: unknown[] }).enum![0])]),
  );
}
