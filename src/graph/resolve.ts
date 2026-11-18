import { isTypeRef, type Resolved, type TypeDecl, type TypeId, type Use } from "./types.js";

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
