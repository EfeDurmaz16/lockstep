/**
 * Example values for the emitted tests and the example call (design-pr6 5.11).
 * A value is built from the type it fills, so a call written with it
 * type-checks under the kit's strict settings; a spec example is used where it
 * fits the type (a scalar of the right kind, an enum member). Each value is
 * kept twice: as source code for the call, and as the JSON that reaches the
 * wire, which the test asserts on.
 */
import { code, join, type Part } from "../../codegen/file.js";
import { isTypeRef, type Scalar, type TypeDecl, type TypeId, type Use } from "../../graph/types.js";
import type { JsonValue } from "../../source/json.js";
import { sampleJson } from "../examples.js";
import type { EmitContext } from "../pack.js";
import { propertyKey, TS_KIT_WRITER } from "./layout.js";

const writer = TS_KIT_WRITER;
const MAX_DEPTH = 4;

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

function scalarValue(scalar: Scalar, example: JsonValue | undefined): Value {
  if (fits(scalar, example)) return json(example!);
  switch (scalar.kind) {
    case "string": return json(scalar.format === "date-time" ? "2024-01-01T00:00:00Z" : scalar.format === "date" ? "2024-01-01" : "example");
    case "integer": return json(1);
    case "number": return json(1.5);
    case "boolean": return json(true);
    case "literal": return json(scalar.value);
    case "binary": return { code: code`new Blob(["example"], { type: "text/plain" })`, json: undefined, file: true };
    case "null": return json(null);
    case "unknown": return json("example");
  }
}

/** A value of `use` for a request (input variant) with `example` where it fits. */
export function inputValue(ctx: EmitContext, use: Use, example?: JsonValue, depth = 0, seen: ReadonlySet<TypeId> = new Set()): Value {
  if (!isTypeRef(use)) return scalarValue(use.scalar, example);
  const decl = ctx.graph.types.get(use.id);
  if (!decl || seen.has(use.id) || depth > MAX_DEPTH) return use.nullable ? json(null) : json("example");
  return declValue(ctx, decl, example, depth, new Set([...seen, use.id]));
}

function declValue(ctx: EmitContext, decl: TypeDecl, example: JsonValue | undefined, depth: number, seen: ReadonlySet<TypeId>): Value {
  const shape = decl.shape;
  switch (shape.kind) {
    case "object": {
      const parts: Part[] = [];
      const out: Record<string, JsonValue> = {};
      let jsonOk = true;
      const given = example !== null && typeof example === "object" && !Array.isArray(example) ? example : undefined;
      for (const field of shape.fields) {
        if (!field.required || field.access === "readOnly") continue;
        const value = inputValue(ctx, field.type, given?.[field.wire] ?? field.examples?.[0], depth + 1, seen);
        parts.push(code`${propertyKey(field.wire)}: ${value.code}`);
        if (value.json === undefined) jsonOk = false;
        else out[field.wire] = value.json;
      }
      return { code: parts.length ? code`{ ${join(parts, ", ")} }` : "{}", json: jsonOk ? out : undefined };
    }
    case "map": return json({});
    case "array": {
      const item = inputValue(ctx, shape.items, Array.isArray(example) ? example[0] : undefined, depth + 1, seen);
      return { code: code`[${item.code}]`, json: item.json === undefined ? undefined : [item.json] };
    }
    case "tuple": {
      const items = shape.prefix.map((use) => inputValue(ctx, use, undefined, depth + 1, seen));
      const values = items.map((item) => item.json);
      return { code: code`[${join(items.map((item) => item.code), ", ")}]`, json: values.every((value) => value !== undefined) ? (values as JsonValue[]) : undefined };
    }
    case "enum": {
      const chosen = typeof example === "string" || typeof example === "number" ? shape.values.find((value) => value === example) : undefined;
      return json(chosen ?? shape.values[0] ?? "example");
    }
    case "union": {
      const first = shape.variants[0];
      return first ? inputValue(ctx, first, example, depth + 1, seen) : json("example");
    }
    case "scalar": return scalarValue(shape.scalar, example ?? decl.examples?.[0]);
    case "alias": return inputValue(ctx, shape.target, example, depth + 1, seen);
  }
}

/** A JSON body a server can answer with: one built from the success type (src/emit/examples.ts sampleJson). */
export function outputJson(ctx: EmitContext, use: Use | undefined): JsonValue {
  return sampleJson(ctx, use, "output");
}
