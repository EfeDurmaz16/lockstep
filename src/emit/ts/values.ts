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
function kindOfUse(ctx: EmitContext, use: Use, depth = 0): { kind: string; fields?: readonly Field[] } | undefined {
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
    case "enum": return { kind: typeof shape.values[0] === "number" ? "number" : "string" };
    case "scalar": return kindOfUse(ctx, { scalar: shape.scalar } as Use, depth + 1);
    case "alias": return kindOfUse(ctx, shape.target, depth + 1);
    default: return undefined;
  }
}

/**
 * The variants of a union, the ones the example fits first: the same JSON kind, and for an object the most example
 * members the variant has (an enum member that the example names counts as a match). Ties keep the declared order.
 */
function byFit(ctx: EmitContext, variants: readonly Use[], example: JsonValue | undefined): readonly Use[] {
  if (example === undefined || example === null) return variants;
  const kind = Array.isArray(example) ? "array" : typeof example === "object" ? "object" : typeof example;
  const score = (use: Use): number => {
    const seen = kindOfUse(ctx, use);
    if (!seen || seen.kind !== kind) return -1;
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
    // The example's text as a file named after its field, the part the contract sends for a binary field's text.
    case "binary": return { code: code`new File([${writer.string(typeof example === "string" ? example : "example")}], ${writer.string(name ?? "upload")})`, json: undefined, file: true };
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

function valueOf(ctx: EmitContext, use: Use, example: JsonValue | undefined, depth: number, seen: ReadonlySet<TypeId>, variant: TypeVariant, name?: string): Value | undefined {
  if (!isTypeRef(use)) return scalarValue(use.scalar, example, name);
  const decl = ctx.graph.types.get(use.id);
  if (!decl || seen.has(use.id) || depth > MAX_DEPTH) return use.nullable ? json(null) : undefined;
  const planned = ctx.types.types.get(`${use.id}|${variant}`) ?? ctx.types.types.get(`${use.id}|${variant === "input" ? "output" : "input"}`);
  const built = declValue(ctx, decl, example, depth, new Set([...seen, use.id]), planned?.variant ?? variant, name);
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
        if (!field.required && (shown === undefined || shown === null)) continue;
        const value = valueOf(ctx, fieldTypeOf(ctx.graph, ctx.types.tags, decl.id, field), shown ?? field.examples?.[0], depth + 1, seen, variant, field.wire);
        if (!value) {
          if (field.required) return undefined;
          continue;
        }
        parts.push(code`${propertyKey(field.wire)}: ${value.code}`);
        if (value.json === undefined) jsonOk = false;
        else out[field.wire] = value.json;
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
      // Every item the example gives (at most MAX_ITEMS), else one built item.
      const shown = Array.isArray(example) && example.length ? example.slice(0, MAX_ITEMS) : [undefined];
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
