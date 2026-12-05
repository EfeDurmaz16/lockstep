/**
 * The type plan (design-pr6 4.7 and 5.7): which decls become which emitted
 * types in one target, and which kit module declares each. The same decision
 * for the three languages; each pack renders it in its own syntax.
 *
 *   sameAs set                          -> no declaration; references use the target's symbol
 *   usage only output, error or event   -> one output type
 *   usage only input                    -> one input type
 *   both, no readOnly or writeOnly      -> one type used both ways
 *   both, with such a field             -> output (planned name) and input (TypeSymbol.inputNames)
 *
 * Module of a type: <modelsRoot>/<first resource segment of the first operation that uses it, in graph
 * order>; a type used by operations of two or more top-level resources, or by none, goes to
 * <modelsRoot>/shared. A module above maxLinesPerModule (estimated from field counts) is split by the
 * second resource segment, then into numbered parts in name order.
 *
 * Pure. No name is decided here: every name is the model's.
 */
import type { ClientModel, TypeSymbol } from "../client/model.js";
import { isTypeRef, type ApiGraph, type Field, type GraphIndex, type TypeDecl, type TypeId, type Use } from "../graph/types.js";
import type { OperationKey } from "../match/key.js";
import type { SdkTarget } from "./contract.js";

export type TypeVariant = "output" | "input";

/** A reference to an emitted declaration: the shape of src/codegen's Sym (stage W), so one converts to the other as is. */
export interface TypeSym {
  /** `${module}#${name}`. */
  readonly id: string;
  readonly name: string;
  /** Kit-relative module path without extension ("sdk/models/orders"). */
  readonly module: string;
  readonly kind: "type";
}

export interface EmittedType {
  readonly id: TypeId;
  readonly variant: TypeVariant;
  /** From TypeSymbol.names[target] (output, or input when the type has one shape) or TypeSymbol.inputNames[target]. */
  readonly name: string;
  /** Kit module that declares it (for an alias: the module of the type it is emitted as). */
  readonly module: string;
  /** The decl this one is emitted as (TypeSymbol.sameAs): references use the target's Sym. */
  readonly aliasOf?: TypeId;
  /**
   * An alias with a name of its own: listed in its target's module and declared there as an alias of the target
   * (TypeScript `type A = B`, Python `A = B`, Go `type A = B`). Without it the alias is not declared at all.
   */
  readonly declared?: true;
}
export interface TypePlan {
  readonly target: SdkTarget;
  /** Keyed `${TypeId}|${TypeVariant}`. A type with one shape has both keys pointing at one entry. */
  readonly types: ReadonlyMap<string, EmittedType>;
  /** Module to the types it declares, in a stable order (graph order of first use); declared aliases last, after their targets. */
  readonly modules: ReadonlyMap<string, readonly EmittedType[]>;
  /** Discriminator tags (discriminatorTags): decl id to tag property to the tag values that name the decl. */
  readonly tags: DiscriminatorTags;
  ref(id: TypeId, variant: TypeVariant): TypeSym;
}

export type DiscriminatorTags = ReadonlyMap<TypeId, ReadonlyMap<string, readonly string[]>>;

/**
 * The tag values each variant of a discriminated union answers to, by tag property: a union's mapping read
 * backwards (`ITEM -> CatalogItem` gives CatalogItem `type: ITEM`). A variant reached through an alias decl is
 * the decl the alias names. Pure, and the same for every target.
 */
export function discriminatorTags(graph: ApiGraph): DiscriminatorTags {
  const out = new Map<TypeId, Map<string, string[]>>();
  const target = (id: TypeId): TypeId => {
    const seen = new Set<TypeId>();
    let current = id;
    for (;;) {
      const decl = graph.types.get(current);
      if (!decl || decl.shape.kind !== "alias" || !isTypeRef(decl.shape.target) || seen.has(current)) return current;
      seen.add(current);
      current = decl.shape.target.id;
    }
  };
  for (const decl of graph.types.values()) {
    if (decl.shape.kind !== "union" || !decl.shape.discriminator) continue;
    const { property, mapping } = decl.shape.discriminator;
    for (const [tag, id] of Object.entries(mapping)) {
      const variant = target(id);
      const byProperty = out.get(variant) ?? new Map<string, string[]>();
      const values = byProperty.get(property) ?? [];
      if (!values.includes(tag)) values.push(tag);
      byProperty.set(property, values);
      out.set(variant, byProperty);
    }
  }
  return out;
}

/**
 * The type a field of `declId` is emitted with: a variant's tag field is the literal tag that names it, so a
 * union narrows by its tag and a decoder picks the variant by it (design-pr6 5.7, discriminated). Only a tag
 * field written as a string or a string enum is narrowed, and only when one tag names the variant; any other
 * field keeps its own type.
 */
export function fieldTypeOf(graph: ApiGraph, tags: DiscriminatorTags, declId: TypeId, field: Field): Use {
  const values = tags.get(declId)?.get(field.wire);
  if (!values || values.length !== 1) return field.type;
  const use = field.type;
  const stringLike = isTypeRef(use)
    ? (() => {
      const shape = graph.types.get(use.id)?.shape;
      return shape?.kind === "enum" && shape.base === "string" && shape.values.includes(values[0]!);
    })()
    : use.scalar.kind === "string" && use.scalar.format === undefined;
  if (!stringLike) return use;
  return { scalar: { kind: "literal", value: values[0]! }, nullable: Boolean(use.nullable), origin: use.origin };
}

const SHARED = "shared";
/** Rough lines per declared field and per declaration, for the split estimate. */
const LINES_PER_FIELD = 2;
const LINES_PER_TYPE = 4;

function estimateLines(decl: TypeDecl | undefined): number {
  if (!decl) return LINES_PER_TYPE;
  const shape = decl.shape;
  const members = shape.kind === "object" ? shape.fields.length
    : shape.kind === "enum" ? shape.values.length
    : shape.kind === "union" ? shape.variants.length
    : 1;
  return LINES_PER_TYPE + members * LINES_PER_FIELD;
}

const key = (id: TypeId, variant: TypeVariant): string => `${id}|${variant}`;

/** Pure. Partition rule above. */
export function planTypes(model: ClientModel, graph: ApiGraph, index: GraphIndex, target: SdkTarget,
  layout: { modelsRoot: string; maxLinesPerModule: number; segment?: (raw: string) => string }): TypePlan {
  const segment = layout.segment ?? ((raw: string) => raw);
  const order = new Map<OperationKey, number>();
  [...graph.operations.keys()].forEach((opKey, position) => order.set(opKey, position));

  // The resource segments of the first operation that uses a type, and whether two top-level resources do.
  const placement = (id: TypeId): { first: number; segments: readonly string[] } => {
    const users = [...index.operationsUsing(id)].sort((left, right) => (order.get(left) ?? 0) - (order.get(right) ?? 0));
    const tops = new Set<string>();
    let segments: readonly string[] | undefined;
    for (const opKey of users) {
      const resource = model.operations.get(opKey)?.resource ?? [];
      tops.add(resource[0] ?? SHARED);
      segments ??= resource;
    }
    const first = users.length ? order.get(users[0]!) ?? Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER;
    if (!segments || tops.size !== 1 || !segments.length) return { first, segments: [SHARED] };
    return { first, segments };
  };

  interface Draft { readonly type: Omit<EmittedType, "module">; readonly segments: readonly string[]; readonly first: number; readonly lines: number }
  const drafts: Draft[] = [];
  const aliases: Omit<EmittedType, "module">[] = [];
  const placements = new Map<TypeId, { first: number; segments: readonly string[] }>();
  const placed = (id: TypeId) => {
    let found = placements.get(id);
    if (!found) placements.set(id, (found = placement(id)));
    return found;
  };
  const both = new Set<TypeId>();
  for (const symbol of model.types.values()) {
    const name = symbol.names[target]?.name;
    if (!name) continue;
    if (symbol.sameAs) {
      aliases.push({ id: symbol.id, variant: "output", name, aliasOf: symbol.sameAs });
      continue;
    }
    const where = placed(symbol.id);
    const lines = estimateLines(graph.types.get(symbol.id));
    const variants = variantsOf(symbol, target);
    for (const variant of variants) {
      const variantName = variant === "input" && symbol.inputNames?.[target] && variants.length === 2 ? symbol.inputNames[target]!.name : name;
      drafts.push({ type: { id: symbol.id, variant, name: variantName }, segments: where.segments, first: where.first, lines });
    }
    if (variants.length === 1 && symbol.usage.includes("input") && symbol.usage.includes("output")) both.add(symbol.id);
  }

  // Group by the first segment, then split groups that are too long.
  const stable = [...drafts].sort((left, right) => left.first - right.first);
  const groups = new Map<string, Draft[]>();
  for (const draft of stable) {
    const head = draft.segments[0]!;
    const list = groups.get(head) ?? [];
    list.push(draft);
    groups.set(head, list);
  }
  const modules = new Map<string, EmittedType[]>();
  const types = new Map<string, EmittedType>();
  const place = (module: string, list: readonly Draft[]): void => {
    const rows = modules.get(module) ?? [];
    for (const draft of list) {
      const emitted: EmittedType = { ...draft.type, module };
      rows.push(emitted);
      types.set(key(emitted.id, emitted.variant), emitted);
      if (both.has(emitted.id)) types.set(key(emitted.id, "input"), emitted);
    }
    modules.set(module, rows);
  };
  const total = (list: readonly Draft[]): number => list.reduce((sum, draft) => sum + draft.lines, 0);
  for (const [head, list] of groups) {
    const base = `${layout.modelsRoot}/${segment(head)}`;
    if (total(list) <= layout.maxLinesPerModule) {
      place(base, list);
      continue;
    }
    const bySecond = new Map<string, Draft[]>();
    for (const draft of list) {
      const second = draft.segments[1] ?? "";
      const rows = bySecond.get(second) ?? [];
      rows.push(draft);
      bySecond.set(second, rows);
    }
    for (const [second, rows] of bySecond) {
      const module = second ? `${base}/${segment(second)}` : base;
      if (total(rows) <= layout.maxLinesPerModule) {
        place(module, rows);
        continue;
      }
      const byName = [...rows].sort((left, right) => (left.type.name < right.type.name ? -1 : left.type.name > right.type.name ? 1 : 0));
      let part = 1;
      let chunk: Draft[] = [];
      let lines = 0;
      for (const draft of byName) {
        if (chunk.length && lines + draft.lines > layout.maxLinesPerModule) {
          place(`${module}_${part}`, chunk);
          part += 1;
          chunk = [];
          lines = 0;
        }
        chunk.push(draft);
        lines += draft.lines;
      }
      if (chunk.length) place(`${module}_${part}`, chunk);
    }
  }
  for (const alias of aliases) {
    let found = false;
    const outputOf = types.get(key(alias.aliasOf!, "output"));
    let declared: EmittedType | undefined;
    for (const variant of ["output", "input"] as const) {
      const of = types.get(key(alias.aliasOf!, variant));
      if (!of) continue;
      found = true;
      // A member with a name of its own (an inline shape named by where it sits) is declared as an alias of the type
      // it is emitted as, in that type's module, so its name exists whichever member represents the group. A split
      // input type (its own inputNames) is referenced as the target's.
      const own = alias.name !== of.name && !(variant === "input" && outputOf !== undefined && outputOf !== of);
      if (!own) {
        types.set(key(alias.id, variant), { id: alias.id, variant, name: of.name, module: of.module, aliasOf: alias.aliasOf! });
        continue;
      }
      if (!declared) {
        declared = { id: alias.id, variant: of.variant, name: alias.name, module: of.module, aliasOf: alias.aliasOf!, declared: true };
        const rows = modules.get(of.module) ?? [];
        rows.push(declared);
        modules.set(of.module, rows);
      }
      types.set(key(alias.id, variant), declared);
    }
    // The type it is emitted as has no name in this target: the alias keeps its own name in the shared module.
    if (!found) types.set(key(alias.id, "output"), { ...alias, module: `${layout.modelsRoot}/${SHARED}` });
  }

  const frozenModules = new Map<string, readonly EmittedType[]>([...modules].map(([module, rows]) => [module, Object.freeze(rows)] as const));
  return {
    target,
    types,
    modules: frozenModules,
    tags: discriminatorTags(graph),
    ref(id: TypeId, variant: TypeVariant): TypeSym {
      let emitted = types.get(key(id, variant));
      if (!emitted) throw new Error(`planTypes: ${id} has no ${variant} type in ${target}`);
      // An alias is referenced through the type it is emitted as, unless it is declared under a name of its own.
      if (emitted.aliasOf && !emitted.declared) emitted = types.get(key(emitted.aliasOf, variant)) ?? emitted;
      return { id: `${emitted.module}#${emitted.name}`, name: emitted.name, module: emitted.module, kind: "type" };
    },
  };
}

function variantsOf(symbol: TypeSymbol, target: SdkTarget): TypeVariant[] {
  const input = symbol.usage.includes("input");
  const output = symbol.usage.some((role) => role !== "input");
  if (input && output) return symbol.inputNames?.[target] ? ["output", "input"] : ["output"];
  if (input) return ["input"];
  return ["output"];
}

/**
 * The members a union decl is emitted with. A union that reaches itself through unions and aliases alone
 * (`Node = Node | Leaf`, or `A = B | x` with `B = A | y`) has no spelling in TypeScript (TS2456) or Python, and a
 * member that is the union again adds no value it can hold. Such a union is written as the members its cycle
 * reaches that are not themselves on the cycle (`Node = Leaf`; `A = x | y`). Any other union keeps its members
 * as the spec wrote them. Pure, and the same for every target.
 */
export function unionMembers(graph: ApiGraph, id: TypeId): readonly Use[] {
  const shape = graph.types.get(id)?.shape;
  if (shape?.kind !== "union") return [];
  // Decls a union or alias reaches through unions and aliases only.
  const through = (use: Use): readonly Use[] | undefined => {
    if (!isTypeRef(use)) return undefined;
    const next = graph.types.get(use.id)?.shape;
    return next?.kind === "union" ? next.variants : next?.kind === "alias" ? [next.target] : undefined;
  };
  const reachesSelf = (start: Use): boolean => {
    const seen = new Set<TypeId>();
    const stack: Use[] = [start];
    while (stack.length) {
      const use = stack.pop()!;
      if (!isTypeRef(use)) continue;
      if (use.id === id) return true;
      if (seen.has(use.id)) continue;
      seen.add(use.id);
      stack.push(...(through(use) ?? []));
    }
    return false;
  };
  if (!shape.variants.some(reachesSelf)) return shape.variants;
  const out: Use[] = [];
  const kept = new Set<string>();
  const expanded = new Set<TypeId>([id]);
  const visit = (use: Use): void => {
    if (isTypeRef(use) && through(use) && reachesSelf(use)) {
      if (expanded.has(use.id)) return;
      expanded.add(use.id);
      for (const member of through(use)!) visit(member);
      return;
    }
    const key = isTypeRef(use) ? `ref:${use.id}:${use.nullable}` : `scalar:${JSON.stringify(use.scalar)}:${use.nullable}`;
    if (kept.has(key)) return;
    kept.add(key);
    out.push(use);
  };
  for (const variant of shape.variants) visit(variant);
  return out;
}
