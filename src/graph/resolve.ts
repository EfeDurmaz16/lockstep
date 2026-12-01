import { groupResources, type ResourceGrouping } from "../shape.js";
import type { JsonPointer } from "../source/pointers.js";
import {
  isTypeRef,
  type GraphIndex,
  type MediaBody,
  type OperationNode,
  type Resolved,
  type ResponseDecl,
  type ResponseId,
  type Shape,
  type TypeDecl,
  type TypeId,
  type Use,
} from "./types.js";

/**
 * The one alias-following resolver. The lowerer uses it while the type table is
 * being built (a form body is checked through it, never by `shape.kind` on a
 * ref), and `GraphIndex.resolve` delegates to it.
 *
 * Follows `alias` decls until it reaches a decl that is not an alias, a scalar,
 * or nothing. Nullability is true when the use or any alias decl or alias
 * target on the way is nullable. An alias cycle, or a ref to an id the lookup
 * does not know, resolves to nothing (`decl` and `scalar` both absent).
 */
export function resolveUse(lookup: (id: TypeId) => TypeDecl | undefined, use: Use): Resolved {
  let nullable = use.nullable;
  if (!isTypeRef(use)) return { scalar: use.scalar, nullable };
  const seen = new Set<TypeId>();
  let id = use.id;
  for (;;) {
    if (seen.has(id)) return { nullable };
    seen.add(id);
    const decl = lookup(id);
    if (!decl) return { nullable };
    nullable ||= decl.nullable;
    const { shape } = decl;
    if (shape.kind === "scalar") return { decl, scalar: shape.scalar, nullable };
    if (shape.kind !== "alias") return { decl, nullable };
    nullable ||= shape.target.nullable;
    if (!isTypeRef(shape.target)) return { decl, scalar: shape.target.scalar, nullable };
    id = shape.target.id;
  }
}

/*
 * Reading a lowered graph. Pagination, error types, the legacy view and the
 * client planner read shapes through these, so "the object a use reaches" and
 * "the body a response is read as" have one meaning everywhere.
 */

/** What a graph reader needs: alias-following types and the response table. GraphIndex is one. */
export type GraphReader = Pick<GraphIndex, "resolve" | "response">;

/** A reader over a graph that has no index yet (the lowerer, the legacy view). */
export function graphReader(lookup: (id: TypeId) => TypeDecl | undefined, responses: ReadonlyMap<ResponseId, ResponseDecl>, who: string): GraphReader {
  return {
    resolve: (use) => resolveUse(lookup, use),
    response: (id) => {
      const decl = responses.get(id);
      if (!decl) throw new Error(`${who}: response ${id} is not in the response table`);
      return decl;
    },
  };
}

type ObjectShape = Extract<Shape, { kind: "object" }>;
type ArrayShape = Extract<Shape, { kind: "array" }>;

const MAX_DEPTH = 100;

/** The object a use reaches, aliases followed; for a union, the first variant that is an object (v1 `asObject` with no value). */
export function objectOf(use: Use | undefined, reader: Pick<GraphReader, "resolve">, depth = 0): ObjectShape | undefined {
  if (!use || depth > MAX_DEPTH) return undefined;
  const shape = reader.resolve(use).decl?.shape;
  if (!shape) return undefined;
  if (shape.kind === "object") return shape;
  if (shape.kind === "union") {
    for (const variant of shape.variants) {
      const object = objectOf(variant, reader, depth + 1);
      if (object) return object;
    }
  }
  return undefined;
}

/** The array a use reaches, looking one level through a union: AWS models list fields as `[T[], null]`. */
export function arrayOf(use: Use, reader: Pick<GraphReader, "resolve">): ArrayShape | undefined {
  const shape = reader.resolve(use).decl?.shape;
  if (shape?.kind === "array") return shape;
  if (shape?.kind !== "union") return undefined;
  for (const variant of shape.variants) {
    const inner = reader.resolve(variant).decl?.shape;
    if (inner?.kind === "array") return inner;
  }
  return undefined;
}

/**
 * The body a response is read as: the named media type when it has a schema,
 * else the first JSON media with a schema, else the first media with a schema.
 */
export function bodyTypeOf(content: readonly MediaBody[], mediaType?: string): Use | undefined {
  return (mediaType !== undefined ? content.find((media) => media.mediaType === mediaType && media.type) : undefined)?.type
    ?? content.find((media) => media.kind === "json" && media.type)?.type
    ?? content.find((media) => media.type)?.type;
}

/** The type an operation's success answer is read as; nothing for an empty success. */
export function successBodyOf(node: Pick<OperationNode, "success">, reader: Pick<GraphReader, "response">): Use | undefined {
  if (!node.success || node.success.empty) return undefined;
  return bodyTypeOf(reader.response(node.success.response).content, node.success.mediaType);
}

/** A value the spec types no further. */
export function unknownUse(origin: JsonPointer): Use {
  return { scalar: { kind: "unknown" }, nullable: false, origin };
}

/** The request body media a client sends: the body's chosen media type, if it has one. */
export function sentMedia(body: OperationNode["body"]): MediaBody | undefined {
  return body?.chosen !== undefined ? body.media[body.chosen] : undefined;
}

/** The sent media when it is a raw body (text, or bytes such as octet-stream) with no structured encoding. */
export function rawBodyMedia(body: OperationNode["body"]): MediaBody | undefined {
  const media = sentMedia(body);
  return media && body?.encoding === undefined && (media.kind === "text" || media.kind === "bytes") ? media : undefined;
}

/** The path parameters' wire names in the order the operation declares them (the SDK methods take them in this order). */
export function declaredPathWires(node: Pick<OperationNode, "params">): string[] {
  return node.params.filter((param) => param.in === "path").map((param) => param.wire);
}

/**
 * v1's resource grouping of operations, in the order given: src/shape.ts
 * groupResources over the method, the wire path, the tags and an authored
 * operationId. The legacy view groups by it, and the planner walks in its order.
 */
export function v1ResourceGrouping(operations: readonly OperationNode[]): ResourceGrouping {
  return groupResources(operations.map((node) => ({
    method: node.route.method,
    path: node.route.path,
    tags: node.grouping.tags,
    ...(node.operationId?.authored ? { operationId: node.operationId.value } : {}),
  })));
}
