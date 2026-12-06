/**
 * The example call of one operation as language-neutral data (design-pr6 4.7),
 * from the model's ExampleValues. Each pack renders it in its own syntax
 * (LanguagePack.example); the docs code reaches it through a call-site edit.
 * Pure.
 */
import type { OperationContract } from "../client/model.js";
import { isTypeRef, type Scalar, type TypeId, type Use } from "../graph/types.js";
import type { JsonValue } from "../source/json.js";
import type { OperationKey } from "../match/key.js";
import type { EmitContext } from "./pack.js";
import { fieldTypeOf } from "./types.js";

export interface ExampleCall {
  readonly key: OperationKey;
  /** Path argument values, in URL order. */
  readonly path: readonly (string | number | boolean)[];
  /** Keyed by WireField id; query, header and cookie fields that have an example value. */
  readonly params: Readonly<Record<string, JsonValue>>;
  readonly body?: JsonValue;
  readonly response?: JsonValue;
}

export function exampleCall(contract: OperationContract): ExampleCall {
  const examples = contract.examples;
  const path: (string | number | boolean)[] = [];
  const params: Record<string, JsonValue> = {};
  for (const field of contract.fields) {
    if (field.in === "path") {
      const value = examples.path[field.wire];
      if (value !== undefined) path.push(value);
      continue;
    }
    if (field.in === "query" && examples.query[field.wire] !== undefined) params[field.id] = examples.query[field.wire]!;
    else if (field.in === "header" && examples.headers[field.wire] !== undefined) params[field.id] = examples.headers[field.wire]!;
  }
  return {
    key: contract.key,
    path,
    params,
    ...(examples.body !== undefined ? { body: examples.body } : {}),
    ...(examples.response !== undefined ? { response: examples.response } : {}),
  };
}

const SAMPLE_DEPTH = 4;

/**
 * A minimal JSON value of a type, built from the graph, for the emitted tests of every pack: required members
 * only, so it fits the spec. `output` is what a server answers (writeOnly members left out); `input` is what a
 * caller sends (readOnly members left out, and binary members too, since bytes have no JSON form; a pack that
 * sends a top-level file builds that value itself). A cycle or a deep type ends in null when nullable, else {}.
 */
export function sampleJson(ctx: EmitContext, use: Use | undefined, side: "input" | "output", depth = 0, seen: ReadonlySet<TypeId> = new Set()): JsonValue {
  if (!use) return {};
  if (!isTypeRef(use)) return sampleScalar(use.scalar);
  const decl = ctx.graph.types.get(use.id);
  if (!decl || seen.has(use.id) || depth > SAMPLE_DEPTH) return use.nullable ? null : {};
  const next = new Set([...seen, use.id]);
  const shape = decl.shape;
  switch (shape.kind) {
    case "object": {
      const out: Record<string, JsonValue> = {};
      for (const field of shape.fields) {
        if (!field.required) continue;
        if (field.access === (side === "input" ? "readOnly" : "writeOnly")) continue;
        if (side === "input" && isBinary(ctx, field.type)) continue;
        out[field.wire] = sampleJson(ctx, fieldTypeOf(ctx.graph, ctx.types.tags, decl.id, field), side, depth + 1, next);
      }
      return out;
    }
    case "map": return {};
    case "array": return side === "input" && isBinary(ctx, shape.items) ? [] : [sampleJson(ctx, shape.items, side, depth + 1, next)];
    case "tuple": return shape.prefix.map((item) => sampleJson(ctx, item, side, depth + 1, next));
    case "enum": return shape.values[0] ?? "value";
    case "union": return shape.variants[0] ? sampleJson(ctx, shape.variants[0], side, depth + 1, next) : {};
    case "scalar": return sampleScalar(shape.scalar);
    case "alias": return sampleJson(ctx, shape.target, side, depth + 1, next);
  }
}

/** Whether a use is a binary scalar, directly or through a named scalar or alias. */
export function isBinary(ctx: EmitContext, use: Use): boolean {
  const resolved = ctx.index.resolve(use);
  const scalar = resolved.scalar ?? (resolved.decl?.shape.kind === "scalar" ? resolved.decl.shape.scalar : undefined);
  return scalar?.kind === "binary";
}

/** Whether a multipart field is a file ("one"), a list of files ("many"), or neither. */
export function fileField(ctx: EmitContext, use: Use): "one" | "many" | undefined {
  if (isBinary(ctx, use)) return "one";
  const shape = ctx.index.resolve(use).decl?.shape;
  return shape?.kind === "array" && isBinary(ctx, shape.items) ? "many" : undefined;
}

function sampleScalar(scalar: Scalar): JsonValue {
  switch (scalar.kind) {
    case "string": return scalar.format === "date-time" ? "2024-01-01T00:00:00Z" : scalar.format === "date" ? "2024-01-01" : "string";
    case "binary": return "data";
    case "unknown": return "value";
    case "integer": return 1;
    case "number": return 1.5;
    case "boolean": return true;
    case "literal": return scalar.value;
    case "null": return null;
  }
}
