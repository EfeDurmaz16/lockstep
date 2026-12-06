/**
 * toJsonSchema() (design-pr7 4.4): the shape table as JSON Schema 2020-12, in two forms.
 *
 * - full: exactly the rules of core/shapes.ts validateValue (test/kit-runtime-validate.test.ts runs both against ajv
 *   on seeded values). Every decl a use reaches appears once under $defs; a recursive decl is a $ref to its own def.
 * - advertised: what an MCP client is shown. Always a relaxation of the full form (anything the full form accepts, the
 *   advertised form accepts): descriptions are cut to their first sentence, defs deeper than maxDepth references
 *   become {} (cut "depth"), and while the text is over maxChars the largest optional properties are collapsed to {}
 *   (cut "optional-collapsed"), then the largest remaining ones (cut "budget"). Every cut is reported.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import type { FieldShapeRow, ScalarRow, ShapeRow, TagRow, TypeKey, TypeRow, UseRow } from "./row.js";
import { compiledPattern, LOSSLESS_DIGITS, objectMember, validBound, validLength, validMultiple, type Direction, type TypeLookup } from "./shapes.js";

export type JsonSchema = Record<string, unknown>;
export interface SchemaCut { path: string; reason: "optional-collapsed" | "depth" | "budget" }
export interface SchemaOptions { direction: Direction; form: "full" | "advertised"; maxChars?: number; maxDepth?: number }

export const JSON_SCHEMA_DIALECT = "https://json-schema.org/draft/2020-12/schema";
export const DEFAULT_ADVERTISED_DEPTH = 8;
export const DEFAULT_ADVERTISED_CHARS = 24_000;
const DESCRIPTION_CHARS = 300;

function firstSentence(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const end = flat.search(/[.!?](\s|$)/);
  const sentence = end >= 0 ? flat.slice(0, end + 1) : flat;
  return sentence.length > DESCRIPTION_CHARS ? `${sentence.slice(0, DESCRIPTION_CHARS - 3)}...` : sentence;
}

function escapePointer(text: string): string {
  return text.replace(/~/g, "~0").replace(/\//g, "~1");
}

class SchemaWriter {
  private readonly names = new Map<TypeKey, string>();
  private readonly taken = new Set<string>();
  readonly defs: Record<string, JsonSchema> = {};
  private readonly pending: TypeKey[] = [];

  constructor(private readonly types: TypeLookup, private readonly direction: Direction, private readonly advertised: boolean) {}

  /** The $defs name of a type: its name made safe, unique per writer. */
  defName(id: TypeKey): string {
    let name = this.names.get(id);
    if (name === undefined) {
      const type = this.types(id);
      const base = (type.name || "Type").replace(/[^A-Za-z0-9_.-]/g, "_") || "Type";
      name = base;
      for (let n = 2; this.taken.has(name); n += 1) name = `${base}_${n}`;
      this.taken.add(name);
      this.names.set(id, name);
      this.pending.push(id);
    }
    return name;
  }

  ref(id: TypeKey): JsonSchema {
    return { $ref: `#/$defs/${escapePointer(this.defName(id))}` };
  }

  /** Writes every def reached so far, and the ones they reach. */
  flush(): void {
    while (this.pending.length) {
      const id = this.pending.shift()!;
      const type = this.types(id);
      const name = this.names.get(id)!;
      this.defs[name] = {}; // reserved before recursion: a recursive decl is a $ref to this def
      let body = this.shape(type.shape, type);
      if (type.nullable) body = { anyOf: [body, { type: "null" }] };
      const doc = this.doc(type.doc);
      this.defs[name] = { ...(type.name ? { title: type.name } : {}), ...(doc ? { description: doc } : {}), ...body };
    }
  }

  private doc(text: string | undefined): string | undefined {
    if (!text) return undefined;
    return this.advertised ? firstSentence(text) : text;
  }

  use(use: UseRow): JsonSchema {
    let schema: JsonSchema;
    if ("scalar" in use) {
      schema = this.scalar(use.scalar);
      if (use.default !== undefined) schema = { ...schema, default: use.default };
    } else schema = this.ref(use.ref);
    return use.nullable ? { anyOf: [schema, { type: "null" }] } : schema;
  }

  private field(field: FieldShapeRow): JsonSchema {
    const skipped = (this.direction === "request" && field.access === "readOnly") || (this.direction === "response" && field.access === "writeOnly");
    const doc = this.doc(field.doc);
    const notes: JsonSchema = {
      ...(doc ? { description: doc } : {}),
      ...(field.deprecated ? { deprecated: true } : {}),
      ...(field.default !== undefined ? { default: field.default } : {}),
    };
    if (skipped) return { ...notes, ...(field.access === "readOnly" ? { readOnly: true } : { writeOnly: true }) };
    const inner = this.use(field.type);
    if (!Object.keys(notes).length) return inner;
    // The notes sit beside the type's own keywords, so a reader of the property sees its bounds; a $ref keeps them in
    // an allOf, since a $ref with siblings is ignored by draft-07 readers.
    return "$ref" in inner ? { ...notes, allOf: [inner] } : { ...inner, ...notes };
  }

  private tagged(tag: TagRow, otherwise: JsonSchema | undefined, selfId: TypeKey | undefined): JsonSchema {
    const keys = Object.keys(tag.mapping).filter((key) => tag.mapping[key] !== selfId);
    const branches = keys.map((key) => ({ if: { properties: { [tag.property]: { const: key } } }, then: this.ref(tag.mapping[key]!) }));
    if (otherwise === undefined) {
      return { type: "object", required: [tag.property], properties: { [tag.property]: { enum: Object.keys(tag.mapping) } }, allOf: branches };
    }
    if (!keys.length) return otherwise;
    return {
      if: { type: "object", required: [tag.property], properties: { [tag.property]: { enum: keys } } },
      then: branches.length === 1 ? branches[0]! : { allOf: branches },
      else: otherwise,
    };
  }

  shape(shape: ShapeRow, type?: TypeRow): JsonSchema {
    switch (shape.k) {
      case "object": {
        const properties: Record<string, JsonSchema> = {};
        const required: string[] = [];
        for (const field of shape.fields) {
          properties[field.wire] = this.field(field);
          const skipped = (this.direction === "request" && field.access === "readOnly") || (this.direction === "response" && field.access === "writeOnly");
          if (field.required && !skipped) required.push(field.wire);
        }
        for (const name of shape.requiredUndeclared ?? []) if (!required.includes(name)) required.push(name);
        const base: JsonSchema = {
          type: "object",
          ...(shape.fields.length ? { properties } : {}),
          ...(required.length ? { required } : {}),
          ...(shape.extra === "closed" ? { additionalProperties: false } : shape.extra === "open" ? {} : { additionalProperties: this.use(shape.extra.values) }),
          ...(shape.requiredOneOf?.length ? { anyOf: shape.requiredOneOf.map((group) => ({ required: [...group] })) } : {}),
        };
        return shape.discriminator ? this.tagged(shape.discriminator, base, type?.id) : base;
      }
      case "map": {
        const names: JsonSchema = {};
        if (shape.keyPattern !== undefined && compiledPattern(shape.keyPattern)) names.pattern = shape.keyPattern;
        if (shape.keyEnum) names.enum = [...shape.keyEnum];
        return { type: "object", additionalProperties: this.use(shape.values), ...(Object.keys(names).length ? { propertyNames: names } : {}) };
      }
      case "array": {
        const min = validLength(shape.minItems);
        const max = validLength(shape.maxItems);
        return {
          type: "array",
          items: this.use(shape.items),
          ...(min !== undefined ? { minItems: min } : {}),
          ...(max !== undefined ? { maxItems: max } : {}),
          ...(shape.uniqueItems ? { uniqueItems: true } : {}),
        };
      }
      case "tuple":
        return { type: "array", prefixItems: shape.prefix.map((use) => this.use(use)), ...(shape.rest ? { items: this.use(shape.rest) } : {}) };
      case "enum": {
        const type = shape.base;
        if (shape.open) return { type, ...(this.advertised ? {} : { examples: [...shape.values] }), ...(shape.format ? { format: shape.format } : {}) };
        return { type, enum: [...shape.values], ...(shape.format ? { format: shape.format } : {}), ...(shape.deprecated?.length ? { "x-deprecated-values": [...shape.deprecated] } : {}) };
      }
      case "union": {
        if (!shape.discriminator) return { anyOf: shape.variants.map((variant) => this.use(variant)) };
        const tagged = this.tagged(shape.discriminator, undefined, undefined);
        // A member that is not an object takes a value that is not an object by its own schema (core/shapes.ts union).
        const others = shape.variants.filter((variant) => !objectMember(variant, this.types));
        return others.length ? { anyOf: [tagged, { not: { type: "object" }, anyOf: others.map((variant) => this.use(variant)) }] } : tagged;
      }
      case "scalar":
        return this.scalar(shape.scalar);
      case "alias":
        return this.use(shape.target);
    }
  }

  scalar(scalar: ScalarRow): JsonSchema {
    switch (scalar.k) {
      case "string": {
        const min = validLength(scalar.minLength);
        const max = validLength(scalar.maxLength);
        return {
          type: "string",
          ...(scalar.format ? { format: scalar.format } : {}),
          ...(min !== undefined ? { minLength: min } : {}),
          ...(max !== undefined ? { maxLength: max } : {}),
          ...(scalar.pattern !== undefined && compiledPattern(scalar.pattern) ? { pattern: scalar.pattern } : {}),
        };
      }
      case "integer":
      case "number": {
        const min = validBound(scalar.min);
        const max = validBound(scalar.max);
        const xmin = validBound(scalar.xmin);
        const xmax = validBound(scalar.xmax);
        const multiple = validMultiple(scalar.multipleOf);
        // In a response an integer past 2^53 arrives as its decimal text (core/shapes.ts LOSSLESS_DIGITS).
        const type = this.direction === "response" ? { type: [scalar.k, "string"], pattern: LOSSLESS_DIGITS } : { type: scalar.k };
        return {
          ...type,
          ...(scalar.format ? { format: scalar.format } : {}),
          ...(min !== undefined ? { minimum: min } : {}),
          ...(max !== undefined ? { maximum: max } : {}),
          ...(xmin !== undefined ? { exclusiveMinimum: xmin } : {}),
          ...(xmax !== undefined ? { exclusiveMaximum: xmax } : {}),
          ...(multiple !== undefined ? { multipleOf: multiple } : {}),
        };
      }
      case "boolean":
        return { type: "boolean" };
      case "literal":
        return { const: scalar.value };
      case "binary":
        return { type: "string", ...(scalar.media ? { contentMediaType: scalar.media } : {}) };
      case "null":
        return { type: "null" };
      case "unknown":
        return {};
    }
  }
}

/* ------------------------------------------------------------------------
 * The advertised form's cuts
 * --------------------------------------------------------------------- */

function size(value: unknown): number {
  return JSON.stringify(value).length;
}

/** Def names a schema value references directly. */
function refsIn(value: unknown, out: Set<string>): Set<string> {
  if (Array.isArray(value)) for (const item of value) refsIn(item, out);
  else if (value !== null && typeof value === "object") {
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      if (key === "$ref" && typeof inner === "string" && inner.startsWith("#/$defs/")) out.add(inner.slice("#/$defs/".length).replace(/~1/g, "/").replace(/~0/g, "~"));
      else refsIn(inner, out);
    }
  }
  return out;
}

/** Keeps only the defs the root (the document without its own $defs) reaches. */
function prune(root: JsonSchema, defs: Record<string, JsonSchema>): void {
  const reached = new Set<string>();
  const top = Object.fromEntries(Object.entries(root).filter(([key]) => key !== "$defs"));
  const stack = [...refsIn(top, new Set())];
  while (stack.length) {
    const name = stack.pop()!;
    if (reached.has(name) || !defs[name]) continue;
    reached.add(name);
    for (const next of refsIn(defs[name], new Set())) stack.push(next);
  }
  for (const name of Object.keys(defs)) if (!reached.has(name)) delete defs[name];
}

/** Defs whose shortest $ref distance from the root is more than `maxDepth` become {}. */
function cutDepth(root: JsonSchema, defs: Record<string, JsonSchema>, maxDepth: number, cuts: SchemaCut[]): void {
  const depth = new Map<string, number>();
  let frontier = [...refsIn(root, new Set())];
  for (let level = 1; frontier.length; level += 1) {
    const next: string[] = [];
    for (const name of frontier) {
      if (depth.has(name) || !defs[name]) continue;
      depth.set(name, level);
      next.push(...refsIn(defs[name], new Set()));
    }
    frontier = next;
  }
  for (const [name, level] of depth) {
    if (level > maxDepth) {
      const title = defs[name]!.title;
      defs[name] = typeof title === "string" ? { title } : {};
      cuts.push({ path: `#/$defs/${escapePointer(name)}`, reason: "depth" });
    }
  }
}

interface Slot { path: string; owner: Record<string, unknown>; key: string; required: boolean; size: number }

/** Every property schema of every object in the document, with whether its object requires it. */
function propertySlots(node: unknown, path: string, out: Slot[]): Slot[] {
  if (Array.isArray(node)) node.forEach((item, at) => propertySlots(item, `${path}/${at}`, out));
  else if (node !== null && typeof node === "object") {
    const record = node as Record<string, unknown>;
    const properties = record.properties;
    if (properties !== null && typeof properties === "object" && !Array.isArray(properties)) {
      const required = new Set(Array.isArray(record.required) ? (record.required as string[]) : []);
      for (const [key, schema] of Object.entries(properties as Record<string, unknown>)) {
        out.push({ path: `${path}/properties/${escapePointer(key)}`, owner: properties as Record<string, unknown>, key, required: required.has(key), size: size(schema) });
      }
    }
    for (const [key, inner] of Object.entries(record)) propertySlots(inner, `${path}/${escapePointer(key)}`, out);
  }
  return out;
}

function collapsed(schema: unknown): JsonSchema {
  const description = schema !== null && typeof schema === "object" ? (schema as Record<string, unknown>).description : undefined;
  return typeof description === "string" ? { description } : {};
}

/**
 * Collapse property schemas until the document fits: optional properties first (their description kept), then
 * required ones, then the descriptions themselves. Largest first, a few at a time.
 */
function fitBudget(document: JsonSchema, defs: Record<string, JsonSchema>, maxChars: number, cuts: SchemaCut[]): void {
  const passes = [
    { reason: "optional-collapsed" as const, required: false, to: collapsed },
    { reason: "budget" as const, required: true, to: collapsed },
    { reason: "budget" as const, required: true, to: (): JsonSchema => ({}) },
  ];
  for (const pass of passes) {
    while (size(document) > maxChars) {
      const slots = propertySlots(document, "#", []).filter((slot) => (pass.required || !slot.required) && slot.size > size(pass.to(slot.owner[slot.key])));
      if (!slots.length) break;
      slots.sort((a, b) => b.size - a.size || (a.path < b.path ? -1 : 1));
      // Collapse the largest few at once: the walk is over the whole document each round.
      const excess = size(document) - maxChars;
      let freed = 0;
      for (const slot of slots) {
        if (freed >= excess && freed > 0) break;
        const before = slot.size;
        slot.owner[slot.key] = pass.to(slot.owner[slot.key]);
        freed += before - size(slot.owner[slot.key]);
        cuts.push({ path: slot.path, reason: pass.reason });
      }
      prune(document, defs);
    }
  }
}

/** JSON Schema 2020-12. Every referenced decl appears once under $defs; a recursive decl is a $ref to its own def. */
export function toJsonSchema(use: UseRow, types: TypeLookup, options: SchemaOptions): { schema: JsonSchema; cuts: SchemaCut[] } {
  const advertised = options.form === "advertised";
  const writer = new SchemaWriter(types, options.direction, advertised);
  const root = writer.use(use);
  writer.flush();
  const defs = writer.defs;
  const cuts: SchemaCut[] = [];
  const document: JsonSchema = { $schema: JSON_SCHEMA_DIALECT, ...root };
  if (Object.keys(defs).length) document.$defs = defs;
  if (!advertised) return { schema: document, cuts };
  cutDepth(root, defs, options.maxDepth ?? DEFAULT_ADVERTISED_DEPTH, cuts);
  prune(root, defs);
  fitBudget(document, defs, options.maxChars ?? DEFAULT_ADVERTISED_CHARS, cuts);
  if (!Object.keys(defs).length) delete document.$defs;
  return { schema: document, cuts };
}

/** The JSON Schema of one shape, for a caller that builds an object of several inputs (an MCP tool's arguments). */
export function schemaWriter(types: TypeLookup, direction: Direction, form: "full" | "advertised"): {
  use(use: UseRow): JsonSchema;
  /** Call once after every use(): the $defs the uses reached. */
  defs(): Record<string, JsonSchema>;
} {
  const writer = new SchemaWriter(types, direction, form === "advertised");
  return {
    use: (use) => writer.use(use),
    defs: () => {
      writer.flush();
      return writer.defs;
    },
  };
}
