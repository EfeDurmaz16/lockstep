/**
 * Example values for the emitted tests and the example call (design-pr6 5.11).
 * A value is built from the type it fills, so a call written with it
 * type-checks under the kit's strict settings; a spec example is used where it
 * fits the type (a scalar of the right kind, an enum member). Each value is
 * kept twice: as source code for the call, and as the JSON that reaches the
 * wire, which the test asserts on.
 */
import { code, join, type Part } from "../../codegen/file.js";
import { isTypeRef, type Field, type Scalar, type TypeDecl, type TypeId, type Use } from "../../graph/types.js";
import type { JsonValue } from "../../source/json.js";
import { sampleJson } from "../examples.js";
import type { EmitContext } from "../pack.js";
import { fieldTypeOf, type TypeVariant } from "../types.js";
import { propertyKey, TS_KIT_WRITER } from "./layout.js";

const writer = TS_KIT_WRITER;
const MAX_DEPTH = 4;
const MAX_ITEMS = 8;

/** The JSON kind a use takes, through aliases: object, array, string, number, boolean, or undefined when it cannot tell. */
function kindOfUse(ctx: EmitContext, use: Use, depth = 0): { kind: string; fields?: readonly Field[]; values?: readonly JsonValue[] } | undefined {
  if (!isTypeRef(use)) {
    const scalar = use.scalar.kind;
    return scalar === "integer" || scalar === "number" ? { kind: "number" } : scalar === "string" || scalar === "boolean" ? { kind: scalar } : undefined;
  }
  const decl = ctx.graph.types.get(use.id);
  if (!decl || depth > MAX_DEPTH) return undefined;
  const shape = decl.shape;
  switch (shape.kind) {
    case "object": return { kind: "object", fields: shape.fields };
    case "map": return { kind: "object" };
    case "array":
    case "tuple": return { kind: "array" };
    case "enum": return { kind: typeof shape.values[0] === "number" ? "number" : "string", values: shape.values };
    case "scalar": return kindOfUse(ctx, { scalar: shape.scalar } as Use, depth + 1);
    case "alias": return kindOfUse(ctx, shape.target, depth + 1);
    default: return undefined;
  }
}

/**
 * The variants of a union, the ones the example fits first: the same JSON kind, an enum that lists the example (a
 * oneOf of one-member enums is GitHub's budget_type), and for an object the most example members the variant has (an
 * enum member that the example names counts as a match). Ties keep the declared order.
 */
function byFit(ctx: EmitContext, variants: readonly Use[], example: JsonValue | undefined): readonly Use[] {
  if (example === undefined || example === null) return variants;
  const kind = Array.isArray(example) ? "array" : typeof example === "object" ? "object" : typeof example;
  const score = (use: Use): number => {
    const seen = kindOfUse(ctx, use);
    if (!seen || seen.kind !== kind) return -1;
    if (seen.values?.length && !seen.values.includes(example)) return -1;
    if (kind !== "object" || !seen.fields) return 0;
    const given = example as Record<string, JsonValue>;
    let hits = 0;
    for (const field of seen.fields) {
      if (given[field.wire] === undefined) continue;
      const type = isTypeRef(field.type) ? ctx.graph.types.get(field.type.id)?.shape : undefined;
      if (type?.kind === "enum" && !type.values.includes(given[field.wire] as never)) return -1;
      hits += 1;
    }
    return hits;
  };
  return variants.map((use, index) => ({ use, index, fit: score(use) })).sort((a, b) => b.fit - a.fit || a.index - b.index).map((entry) => entry.use);
}

export interface Value {
  /** Source code of the value. */
  readonly code: Part;
  /** What reaches the wire as JSON; undefined when the value is a file or has no JSON form. */
  readonly json: JsonValue | undefined;
  /** A file part (multipart). */
  readonly file?: true;
}

function json(value: JsonValue): Value {
  return { code: writer.literal(value), json: value };
}

function fits(scalar: Scalar, example: JsonValue | undefined): boolean {
  if (example === undefined || example === null) return false;
  switch (scalar.kind) {
    case "string": return typeof example === "string";
    case "integer": return typeof example === "number" && Number.isSafeInteger(example);
    case "number": return typeof example === "number";
    case "boolean": return typeof example === "boolean";
    default: return false;
  }
}

function scalarValue(scalar: Scalar, example: JsonValue | undefined, name?: string): Value {
  if (fits(scalar, example)) return json(example!);
  switch (scalar.kind) {
    case "string": return json(scalar.format === "date-time" ? "2024-01-01T00:00:00Z" : scalar.format === "date" ? "2024-01-01" : "example");
    case "integer": return json(1);
    case "number": return json(1.5);
    case "boolean": return json(true);
    case "literal": return json(scalar.value);
    // The example's text as a file named after its field, the part the contract sends for a binary field's text; a
    // value with no field (a raw body) is the bytes alone, as no name reaches the wire.
    case "binary": {
      const text = writer.string(typeof example === "string" ? example : "example");
      return { code: name === undefined ? code`new Blob([${text}])` : code`new File([${text}], ${writer.string(name)})`, json: undefined, file: true };
    }
    case "null": return json(null);
    case "unknown": return json("example");
  }
}

/**
 * A value of `use` for a request with `example` where it fits. The value
 * follows the type the call is checked against: a named type is read in the
 * variant the type plan emitted for it (an output-only type keeps its readOnly
 * members), so the literal compiles. When no value of the type can be built
 * inside the depth bound (a required member that only recurses), the result is
 * the nullable `null`, or a fallback that cannot type-check is avoided by the
 * caller: an array takes `[]`, a union tries its next variant.
 */
export function inputValue(ctx: EmitContext, use: Use, example?: JsonValue, name?: string): Value {
  return valueOf(ctx, use, example, 0, new Set(), "input", name) ?? json("example");
}

/** Whether `use` holds null: its own nullable mark or its declaration's, or the null scalar. */
export function holdsNull(ctx: EmitContext, use: Use): boolean {
  if (use.nullable) return true;
  if (!isTypeRef(use)) return use.scalar.kind === "null";
  return ctx.graph.types.get(use.id)?.nullable === true;
}

function valueOf(ctx: EmitContext, use: Use, example: JsonValue | undefined, depth: number, seen: ReadonlySet<TypeId>, variant: TypeVariant, name?: string): Value | undefined {
  if (!isTypeRef(use)) return scalarValue(use.scalar, example, name);
  const decl = ctx.graph.types.get(use.id);
  // The depth and cycle bounds stop a value built from the type alone. A value the example gives is followed as deep
  // as it goes (it is finite), and what is built under it starts its own depth count.
  const given = example !== undefined && example !== null;
  if (!decl || (!given && (seen.has(use.id) || depth > MAX_DEPTH))) return use.nullable ? json(null) : undefined;
  const planned = ctx.types.types.get(`${use.id}|${variant}`) ?? ctx.types.types.get(`${use.id}|${variant === "input" ? "output" : "input"}`);
  const built = declValue(ctx, decl, example, given ? 0 : depth, new Set([...seen, use.id]), planned?.variant ?? variant, name);
  return built ?? (use.nullable || decl.nullable ? json(null) : undefined);
}

function fieldKept(field: Field, variant: TypeVariant): boolean {
  return variant === "input" ? field.access !== "readOnly" : field.access !== "writeOnly";
}

/** `name` is the field the value fills: a file is named after it. */
function declValue(ctx: EmitContext, decl: TypeDecl, example: JsonValue | undefined, depth: number, seen: ReadonlySet<TypeId>, variant: TypeVariant, name?: string): Value | undefined {
  const shape = decl.shape;
  switch (shape.kind) {
    case "object": {
      const parts: Part[] = [];
      const out: Record<string, JsonValue> = {};
      let jsonOk = true;
      const given = example !== null && typeof example === "object" && !Array.isArray(example) ? example : undefined;
      for (const field of shape.fields) {
        if (!fieldKept(field, variant)) continue;
        // A required field always; an optional one when the example gives it, so the call sends what the example says.
        const shown = given?.[field.wire];
        const type = fieldTypeOf(ctx.graph, ctx.types.tags, decl.id, field);
        if (!field.required && shown === undefined) continue;
        // An optional null the type holds is sent as the example writes it; one it does not hold is left out.
        if (!field.required && shown === null) {
          if (holdsNull(ctx, type)) {
            parts.push(code`${propertyKey(field.wire)}: null`);
            out[field.wire] = null;
          }
          continue;
        }
        const value = valueOf(ctx, type, shown ?? field.examples?.[0], depth + 1, seen, variant, field.wire);
        if (!value) {
          if (field.required) return undefined;
          continue;
        }
        parts.push(code`${propertyKey(field.wire)}: ${value.code}`);
        if (value.json === undefined) jsonOk = false;
        else out[field.wire] = value.json;
      }
      // Members the example gives that the type does not declare, in an object the schema leaves open: as written
      // where the type reads any key, else spread in, so the literal still type-checks (a spread member is not an
      // excess property) and the call sends what the example says. With no declared member beside them the spread
      // is an `object`: a type whose members are all optional refuses a literal that shares none of them.
      const declared = new Set(shape.fields.map((field) => field.wire));
      const extra = Object.entries(given ?? {}).filter(([key, item]) => !declared.has(key) && item !== undefined);
      if (extra.length && shape.extra !== "closed") {
        const written = extra.map(([key, item]) => code`${propertyKey(key)}: ${writer.literal(item)}`);
        if (typeof shape.extra === "object" || !shape.fields.length) parts.push(...written);
        else if (parts.length) parts.push(code`...{ ${join(written, ", ")} }`);
        else parts.push(code`...({ ${join(written, ", ")} } as object)`);
        for (const [key, item] of extra) out[key] = item;
      }
      return { code: parts.length ? code`{ ${join(parts, ", ")} }` : "{}", json: jsonOk ? out : undefined };
    }
    case "map": {
      // The entries the example gives (at most MAX_ITEMS), each valued as the map's value type.
      const given = example !== null && typeof example === "object" && !Array.isArray(example) ? Object.entries(example).slice(0, MAX_ITEMS) : [];
      const parts: Part[] = [];
      const out: Record<string, JsonValue> = {};
      for (const [key, entry] of given) {
        const value = valueOf(ctx, shape.values, entry, depth + 1, seen, variant);
        if (!value || value.json === undefined) return json({});
        parts.push(code`${propertyKey(key)}: ${value.code}`);
        out[key] = value.json;
      }
      return parts.length ? { code: code`{ ${join(parts, ", ")} }`, json: out } : json({});
    }
    case "array": {
      // Every item the example gives (at most MAX_ITEMS): none for an empty one; one built item when it gives no array.
      if (Array.isArray(example) && !example.length) return json([]);
      const shown = Array.isArray(example) ? example.slice(0, MAX_ITEMS) : [undefined];
      const items: Value[] = [];
      for (const entry of shown) {
        const item = valueOf(ctx, shape.items, entry, depth + 1, seen, variant, name);
        if (!item) return items.length ? undefined : json([]);
        items.push(item);
      }
      const values = items.map((item) => item.json);
      return { code: code`[${join(items.map((item) => item.code), ", ")}]`, json: values.every((value) => value !== undefined) ? (values as JsonValue[]) : undefined };
    }
    case "tuple": {
      const items: Value[] = [];
      for (const use of shape.prefix) {
        const item = valueOf(ctx, use, undefined, depth + 1, seen, variant);
        if (!item) return undefined;
        items.push(item);
      }
      const values = items.map((item) => item.json);
      return { code: code`[${join(items.map((item) => item.code), ", ")}]`, json: values.every((value) => value !== undefined) ? (values as JsonValue[]) : undefined };
    }
    case "enum": {
      const chosen = typeof example === "string" || typeof example === "number" ? shape.values.find((value) => value === example) : undefined;
      const value = chosen ?? shape.values[0];
      return value === undefined ? undefined : json(value);
    }
    case "union": {
      for (const item of byFit(ctx, shape.variants, example)) {
        const value = valueOf(ctx, item, example, depth + 1, seen, variant, name);
        if (value) return value;
      }
      return undefined;
    }
    case "scalar": return scalarValue(shape.scalar, example ?? decl.examples?.[0], name);
    case "alias": return valueOf(ctx, shape.target, example, depth + 1, seen, variant, name);
  }
}

/** A JSON body a server can answer with: one built from the success type (src/emit/examples.ts sampleJson). */
export function outputJson(ctx: EmitContext, use: Use | undefined): JsonValue {
  return sampleJson(ctx, use, "output");
}
