/**
 * The kit's error body: the declared error schema the API's operations share (G6-04 row 8, design-pr6 5.6).
 *
 * Every language types the body of its API error class with this one schema, decoded leniently by the runtime
 * from the error response (unknown fields kept, a value that does not fit kept as it is), so a caller narrows a
 * failed call to the API error class and reads a typed body without a cast. The schema is the object type the
 * most operations declare for an error status; a tie goes to the one met first in model order. An API that
 * declares no object error schema keeps the untyped body.
 */
import type { ClientModel } from "../client/model.js";
import { isTypeRef, type ApiGraph, type TypeId, type TypeRef } from "../graph/types.js";

export function kitErrorBody(model: ClientModel, graph: ApiGraph): TypeRef | undefined {
  const counts = new Map<TypeId, { ref: TypeRef; count: number }>();
  for (const op of model.operations.values()) {
    const declared = new Map<TypeId, TypeRef>();
    for (const error of op.errors) if (error.type && isTypeRef(error.type) && !declared.has(error.type.id)) declared.set(error.type.id, error.type);
    for (const [id, ref] of declared) {
      if (graph.types.get(id)?.shape.kind !== "object") continue;
      const seen = counts.get(id);
      if (seen) seen.count += 1;
      else counts.set(id, { ref: { ...ref, nullable: false }, count: 1 });
    }
  }
  let best: { ref: TypeRef; count: number } | undefined;
  for (const entry of counts.values()) if (!best || entry.count > best.count) best = entry;
  return best?.ref;
}
