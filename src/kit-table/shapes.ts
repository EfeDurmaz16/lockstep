/**
 * Graph types as kit table rows (design-pr7 4.8 and 5.1). Each decl is copied once and a reference is never
 * expanded, so the table grows with the spec, not with how often a type is used: this is what removes the
 * inlined output schemas of the legacy MCP server (4.6 MB on GitHub, 168 MB on Stripe).
 *
 * The projection is total: every Shape and Scalar kind, and every key of every variant, has a row form. The
 * KEY_MAP below is typed so that a key the graph adds and this file does not place fails the build.
 *
 * Pure: no file read, no environment.
 */
import { isTypeRef, type GraphIndex, type Scalar, type Shape, type TagMapping, type TypeId, type Use } from "../graph/types.js";
import type { FieldShapeRow, ScalarRow, ShapeRow, TagRow, TypeKey, TypeRow, UseRow } from "../kit-runtime/core/row.js";

type ShapeOf<K extends Shape["kind"]> = Extract<Shape, { kind: K }>;
type RowOf<K extends ShapeRow["k"]> = Extract<ShapeRow, { k: K }>;
type ScalarOf<K extends Scalar["kind"]> = Extract<Scalar, { kind: K }>;
type ScalarRowOf<K extends ScalarRow["k"]> = Extract<ScalarRow, { k: K }>;
/** Every key of a graph variant (but its tag) names the row keys it lands in. A missing key is a type error. */
type KeysOf<T, Tag extends string> = { readonly [K in Exclude<keyof T, Tag>]-?: readonly string[] };

/**
 * Where each key of each graph Shape and Scalar variant lands in the row. Checked twice: the type requires every
 * graph key (a new key fails the build), and test/kit-table.test.ts checks that each named row key exists.
 */
export const KEY_MAP = {
  shape: {
    object: { fields: ["fields"], extra: ["extra"], requiredOneOf: ["requiredOneOf"], requiredUndeclared: ["requiredUndeclared"], discriminator: ["discriminator"] } as const satisfies KeysOf<ShapeOf<"object">, "kind">,
    map: { values: ["values"], keys: ["keyPattern", "keyEnum"] } as const satisfies KeysOf<ShapeOf<"map">, "kind">,
    array: { items: ["items"], constraints: ["minItems", "maxItems", "uniqueItems"] } as const satisfies KeysOf<ShapeOf<"array">, "kind">,
    tuple: { prefix: ["prefix"], rest: ["rest"] } as const satisfies KeysOf<ShapeOf<"tuple">, "kind">,
    enum: { base: ["base"], values: ["values"], open: ["open"], deprecatedValues: ["deprecated"], format: ["format"] } as const satisfies KeysOf<ShapeOf<"enum">, "kind">,
    union: { variants: ["variants"], mode: ["mode"], discriminator: ["discriminator"] } as const satisfies KeysOf<ShapeOf<"union">, "kind">,
    scalar: { scalar: ["scalar"] } as const satisfies KeysOf<ShapeOf<"scalar">, "kind">,
    alias: { target: ["target"] } as const satisfies KeysOf<ShapeOf<"alias">, "kind">,
  } satisfies { readonly [K in Shape["kind"]]: object },
  scalar: {
    string: { format: ["format"], constraints: ["minLength", "maxLength", "pattern"] } as const satisfies KeysOf<ScalarOf<"string">, "kind">,
    integer: { format: ["format"], constraints: ["min", "max", "xmin", "xmax", "multipleOf"] } as const satisfies KeysOf<ScalarOf<"integer">, "kind">,
    number: { format: ["format"], constraints: ["min", "max", "xmin", "xmax", "multipleOf"] } as const satisfies KeysOf<ScalarOf<"number">, "kind">,
    boolean: {} as const satisfies KeysOf<ScalarOf<"boolean">, "kind">,
    literal: { value: ["value"] } as const satisfies KeysOf<ScalarOf<"literal">, "kind">,
    binary: { media: ["media"] } as const satisfies KeysOf<ScalarOf<"binary">, "kind">,
    null: {} as const satisfies KeysOf<ScalarOf<"null">, "kind">,
    // An unknown's reason is for diagnostics; a kit has nothing to do with it.
    unknown: { reason: [] } as const satisfies KeysOf<ScalarOf<"unknown">, "kind">,
  } satisfies { readonly [K in Scalar["kind"]]: object },
} as const;

/** The row kinds match the graph kinds one for one (the type test in test/kit-table.test.ts asserts equality). */
export type ShapeKindsMatch = [Shape["kind"]] extends [ShapeRow["k"]] ? ([ShapeRow["k"]] extends [Shape["kind"]] ? true : false) : false;
export type ScalarKindsMatch = [Scalar["kind"]] extends [ScalarRow["k"]] ? ([ScalarRow["k"]] extends [Scalar["kind"]] ? true : false) : false;

function assertNever(value: never, what: string): never {
  throw new Error(`kit table: no row form for ${what} ${JSON.stringify(value)}`);
}

export function scalarRow(scalar: Scalar): ScalarRow {
  switch (scalar.kind) {
    case "string": {
      const c = scalar.constraints;
      const row: ScalarRowOf<"string"> = { k: "string" };
      if (scalar.format !== undefined) row.format = scalar.format;
      if (c?.minLength !== undefined) row.minLength = c.minLength;
      if (c?.maxLength !== undefined) row.maxLength = c.maxLength;
      if (c?.pattern !== undefined) row.pattern = c.pattern;
      return row;
    }
    case "integer":
    case "number": {
      const c = scalar.constraints;
      const bounds = {
        ...(c?.minimum !== undefined ? { min: c.minimum } : {}),
        ...(c?.maximum !== undefined ? { max: c.maximum } : {}),
        ...(c?.exclusiveMinimum !== undefined ? { xmin: c.exclusiveMinimum } : {}),
        ...(c?.exclusiveMaximum !== undefined ? { xmax: c.exclusiveMaximum } : {}),
        ...(c?.multipleOf !== undefined ? { multipleOf: c.multipleOf } : {}),
      };
      if (scalar.kind === "integer") {
        // "unspecified" is the absence of a format.
        const row: ScalarRowOf<"integer"> = { k: "integer", ...(scalar.format !== "unspecified" ? { format: scalar.format } : {}), ...bounds };
        return row;
      }
      const row: ScalarRowOf<"number"> = { k: "number", ...(scalar.format !== undefined ? { format: scalar.format } : {}), ...bounds };
      return row;
    }
    case "boolean": return { k: "boolean" };
    case "literal": return { k: "literal", value: scalar.value };
    case "binary": return scalar.media !== undefined ? { k: "binary", media: scalar.media } : { k: "binary" };
    case "null": return { k: "null" };
    case "unknown": return { k: "unknown" };
    default: return assertNever(scalar, "scalar");
  }
}

/** A use as a row: a reference stays a reference. */
export function useRow(use: Use): UseRow {
  if (isTypeRef(use)) return use.nullable ? { ref: use.id, nullable: true } : { ref: use.id };
  return {
    scalar: scalarRow(use.scalar),
    ...(use.nullable ? { nullable: true as const } : {}),
    ...(use.default !== undefined ? { default: use.default } : {}),
  };
}

function tagRow(tag: TagMapping): TagRow {
  return { property: tag.property, mapping: { ...tag.mapping } };
}

function docText(doc: { description?: string; summary?: string; title?: string } | undefined): string | undefined {
  return doc?.description ?? doc?.summary ?? doc?.title;
}

export function shapeRow(shape: Shape): ShapeRow {
  switch (shape.kind) {
    case "object": {
      const fields = shape.fields.map((field): FieldShapeRow => {
        const doc = docText(field.doc);
        return {
          wire: field.wire,
          type: useRow(field.type),
          ...(field.required ? { required: true as const } : {}),
          ...(field.access !== "readWrite" ? { access: field.access } : {}),
          ...(doc !== undefined ? { doc } : {}),
          ...(field.deprecated ? { deprecated: true as const } : {}),
          ...(field.default !== undefined ? { default: field.default } : {}),
        };
      });
      const row: RowOf<"object"> = {
        k: "object",
        fields,
        extra: shape.extra === "closed" || shape.extra === "open" ? shape.extra : { values: useRow(shape.extra.values) },
        ...(shape.requiredOneOf ? { requiredOneOf: shape.requiredOneOf.map((group) => [...group]) } : {}),
        ...(shape.requiredUndeclared ? { requiredUndeclared: [...shape.requiredUndeclared] } : {}),
        ...(shape.discriminator ? { discriminator: tagRow(shape.discriminator) } : {}),
      };
      return row;
    }
    case "map":
      return {
        k: "map",
        values: useRow(shape.values),
        ...(shape.keys?.pattern !== undefined ? { keyPattern: shape.keys.pattern } : {}),
        ...(shape.keys?.enum ? { keyEnum: [...shape.keys.enum] } : {}),
      };
    case "array":
      return {
        k: "array",
        items: useRow(shape.items),
        ...(shape.constraints?.minItems !== undefined ? { minItems: shape.constraints.minItems } : {}),
        ...(shape.constraints?.maxItems !== undefined ? { maxItems: shape.constraints.maxItems } : {}),
        ...(shape.constraints?.uniqueItems ? { uniqueItems: true as const } : {}),
      };
    case "tuple":
      return { k: "tuple", prefix: shape.prefix.map(useRow), ...(shape.rest ? { rest: useRow(shape.rest) } : {}) };
    case "enum":
      return {
        k: "enum",
        base: shape.base,
        values: [...shape.values],
        ...(shape.open ? { open: true as const } : {}),
        ...(shape.deprecatedValues?.length ? { deprecated: [...shape.deprecatedValues] } : {}),
        ...(shape.format !== undefined ? { format: shape.format } : {}),
      };
    case "union":
      return { k: "union", variants: shape.variants.map(useRow), mode: shape.mode, ...(shape.discriminator ? { discriminator: tagRow(shape.discriminator) } : {}) };
    case "scalar":
      return { k: "scalar", scalar: scalarRow(shape.scalar) };
    case "alias":
      return { k: "alias", target: useRow(shape.target) };
    default:
      return assertNever(shape, "shape");
  }
}

/** Every reference a use, a shape or a type row holds, in order. */
export function refsOfUse(use: UseRow | undefined, out: TypeKey[] = []): TypeKey[] {
  if (use && "ref" in use) out.push(use.ref);
  return out;
}
export function refsOfShape(shape: ShapeRow, out: TypeKey[] = []): TypeKey[] {
  switch (shape.k) {
    case "object":
      for (const field of shape.fields) refsOfUse(field.type, out);
      if (typeof shape.extra === "object") refsOfUse(shape.extra.values, out);
      if (shape.discriminator) out.push(...Object.values(shape.discriminator.mapping));
      return out;
    case "map": return refsOfUse(shape.values, out);
    case "array": return refsOfUse(shape.items, out);
    case "tuple":
      for (const use of shape.prefix) refsOfUse(use, out);
      return refsOfUse(shape.rest, out);
    case "union":
      for (const use of shape.variants) refsOfUse(use, out);
      if (shape.discriminator) out.push(...Object.values(shape.discriminator.mapping));
      return out;
    case "alias": return refsOfUse(shape.target, out);
    case "enum":
    case "scalar":
      return out;
    default:
      return assertNever(shape, "shape row");
  }
}

/**
 * The type rows of `roots` and everything they reach, each once, in the graph's type order. `nameOf` gives a
 * type's display name (the model's TypeScript name); the component's authored name, then the id, otherwise.
 */
export function shapeRows(index: GraphIndex, roots: Iterable<TypeId>, nameOf?: (id: TypeId) => string | undefined): TypeRow[] {
  const reached = new Set<TypeId>();
  for (const root of roots) {
    if (reached.has(root)) continue;
    for (const id of index.closure(root)) reached.add(id);
  }

  const rows: TypeRow[] = [];
  // Graph order (the declaration map's order), so a regeneration writes the same file.
  for (const id of index.graph.types.keys()) {
    if (!reached.has(id)) continue;
    const decl = index.type(id);
    const doc = docText(decl.doc);
    rows.push({
      id,
      name: nameOf?.(id) ?? decl.hint.authored ?? id,
      shape: shapeRow(decl.shape),
      ...(decl.nullable ? { nullable: true as const } : {}),
      ...(doc !== undefined ? { doc } : {}),
      ...(index.recursive(id) ? { recursive: true as const } : {}),
    });
  }
  return rows;
}
