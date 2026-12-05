/**
 * Python annotations for graph uses (design-pr6 5.7), one typing style on the
 * 3.9 floor (D12): Optional, Union, List, Dict and Literal from typing.
 *
 *   output object -> the named lenient pydantic model ; input object -> the named TypedDict
 *   enum, output  -> Union[Literal[...], str] (open) ; enum, input -> Literal[...] (closed)
 *   nullable      -> Optional[...] ; int64 -> int ; date-time -> str (see notes)
 *   an object the type plan names once and both ways -> the model for outputs and its TypedDict
 *   twin (`<name>Param`) for inputs, because a request body is sent as plain data
 *
 * A use whose decl has no planned name is written structurally. Pure.
 */
import { code, join, type Part } from "../../codegen/file.js";
import { sym, type Sym } from "../../codegen/sym.js";
import { pyString } from "../../codegen/writers/py.js";
import { isTypeRef, type Scalar, type TypeDecl, type TypeId, type Use } from "../../graph/types.js";
import type { EmitContext } from "../pack.js";
import { unionMembers, type EmittedType, type TypeVariant } from "../types.js";
import { T, type PyLayout } from "./layout.js";

export type Side = "output" | "input";

/** The suffix of the TypedDict twin of an object the plan emits once for both directions. Collisions throw (Scope). */
export const TWIN_SUFFIX = "Param";

export interface AnnOptions {
  /** The module the annotation is written in. In a type module, another type module's alias (not a class) is written out, not imported. */
  readonly from?: string;
  /** Symbols to quote: not defined yet at that point of the module, or imported for type checkers only. */
  readonly quote?: (symbol: Sym) => boolean;
  /** Symbols imported for type checkers only: written as their name, and handed to `onTypeOnly`, so no run-time import is made. */
  readonly typeOnly?: (symbol: Sym) => boolean;
  readonly onTypeOnly?: (symbol: Sym) => void;
}

export interface Typing {
  /** The annotation of `use` as `side` reads it. */
  ann(use: Use, side: Side, options?: AnnOptions): Part;
  /** The emitted entry `use` names directly, if any, after twin resolution, as module `from` sees it. */
  named(use: Use, side: Side, from?: string): { entry: EmittedType; symbol: Sym; twin: boolean } | undefined;
  /** A named decl's own shape, written out (the right-hand side of its alias declaration). */
  structural(decl: TypeDecl, side: Side, options?: AnnOptions): Part;
  /** Whether the use can hold None (so an optional field does not wrap it twice). */
  nullable(use: Use): boolean;
  /** Objects whose TypedDict twin some input reaches: id to the twin's name. */
  readonly twins: ReadonlyMap<TypeId, string>;
}

const MAX_DEPTH = 24;

/** The plan's entry of a decl in one direction; the other direction when that one is missing (an alias planned one way). */
function entryOf(ctx: EmitContext, id: TypeId, variant: TypeVariant): EmittedType | undefined {
  const first = ctx.types.types.get(`${id}|${variant}`) ?? ctx.types.types.get(`${id}|${variant === "output" ? "input" : "output"}`);
  // A declared alias (its own name, declared beside its target) is referenced by that name.
  if (!first?.aliasOf || first.declared) return first;
  return ctx.types.types.get(`${first.aliasOf}|${variant}`) ?? ctx.types.types.get(`${first.aliasOf}|${variant === "output" ? "input" : "output"}`) ?? first;
}

function literalPart(value: string | number | boolean): string {
  if (typeof value === "string") return pyString(value);
  if (typeof value === "boolean") return value ? "True" : "False";
  return String(value);
}

/** A name Python can declare: an identifier that is not a keyword. */
export function pyIdentifier(name: string): boolean {
  if (!name || PY_HARD_KEYWORDS.has(name)) return false;
  for (let index = 0; index < name.length; index += 1) {
    const ch = name[index]!;
    const letter = (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_";
    if (!letter && !(index > 0 && ch >= "0" && ch <= "9")) return false;
  }
  return true;
}

const PY_HARD_KEYWORDS: ReadonlySet<string> = new Set([
  "False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else", "except",
  "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try",
  "while", "with", "yield",
]);

export function pyTyping(ctx: EmitContext, layout: PyLayout): Typing {
  const graph = ctx.graph;
  const twins = new Map<TypeId, string>();
  const symbolOf = (entry: EmittedType, name = entry.name): Sym => sym(layout.moduleOf(entry.module), name, "both");

  const isObject = (id: TypeId): boolean => graph.types.get(id)?.shape.kind === "object";

  const typesRoot = `${layout.pkg}/types/`;
  const named = (use: Use, side: Side, from?: string): { entry: EmittedType; symbol: Sym; twin: boolean } | undefined => {
    if (!isTypeRef(use)) return undefined;
    const entry = entryOf(ctx, use.id, side);
    // A planned name Python cannot spell (a model bug, reported upstream) is not declared: the use is written out.
    if (!entry || !pyIdentifier(entry.name)) return undefined;
    const target = entry.aliasOf ?? entry.id;
    // Between type modules only classes are imported: an alias of another module is written out, so aliases never make an import cycle.
    if (from?.startsWith(typesRoot) && layout.moduleOf(entry.module) !== from && !isObject(target)) return undefined;
    if (side === "input" && entry.variant === "output" && isObject(target)) {
      const twin = twins.get(target);
      if (twin) return { entry, symbol: symbolOf(entry, twin), twin: true };
    }
    return { entry, symbol: symbolOf(entry), twin: false };
  };

  const scalarAnn = (scalar: Scalar, side: Side): Part => {
    switch (scalar.kind) {
      case "string": return "str";
      case "integer": return "int";
      case "number": return "float";
      case "boolean": return "bool";
      case "literal": return code`${T.Literal}[${literalPart(scalar.value)}]`;
      case "binary": return side === "input" ? code`${T.Union}[bytes, ${layout.rt("Upload", "type")}, ${T.IO}[bytes]]` : "str";
      case "null": return "None";
      case "unknown": return "object";
    }
  };

  const enumAnn = (decl: TypeDecl, side: Side): Part => {
    const shape = decl.shape;
    if (shape.kind !== "enum") return "object";
    const base = shape.base === "string" ? "str" : shape.base === "integer" ? "int" : "float";
    const literal = shape.values.filter((value) => typeof value === "string" || Number.isInteger(value));
    if (!literal.length || literal.length !== shape.values.length) return base;
    const closed = code`${T.Literal}[${join(literal.map(literalPart), ", ")}]`;
    return side === "input" ? closed : code`${T.Union}[${closed}, ${base}]`;
  };

  const optional = (part: Part): Part => code`${T.Optional}[${part}]`;

  const structural = (decl: TypeDecl, side: Side, quote: AnnOptions, depth: number): Part => {
    const shape = decl.shape;
    switch (shape.kind) {
      case "object": return code`${T.Dict}[str, object]`;
      case "map": return code`${T.Dict}[str, ${ann(shape.values, side, quote, depth + 1)}]`;
      case "array": return code`${T.List}[${ann(shape.items, side, quote, depth + 1)}]`;
      case "tuple": return code`${T.List}[object]`;
      case "enum": return enumAnn(decl, side);
      case "scalar": return scalarAnn(shape.scalar, side);
      case "alias": return ann(shape.target, side, quote, depth + 1);
      case "union": {
        const members = unionMembers(graph, decl.id);
        if (!members.length) return "object";
        const variants = members.filter((variant) => !(!isTypeRef(variant) && variant.scalar.kind === "null"));
        const nullable = variants.length !== members.length;
        const parts = variants.map((variant) => ann(variant, side, quote, depth + 1));
        const union = parts.length === 0 ? "None" : parts.length === 1 ? parts[0] : code`${T.Union}[${join(parts, ", ")}]`;
        return nullable && parts.length ? optional(union) : union;
      }
    }
  };

  const ann = (use: Use, side: Side, quote: AnnOptions = {}, depth = 0): Part => {
    if (depth > MAX_DEPTH) return "object";
    if (!isTypeRef(use)) {
      const part = scalarAnn(use.scalar, side);
      return use.nullable && use.scalar.kind !== "null" ? optional(part) : part;
    }
    const decl = graph.types.get(use.id);
    const nullable = use.nullable || Boolean(decl?.nullable);
    let part: Part;
    const found = named(use, side, quote.from);
    if (found && quote.typeOnly?.(found.symbol)) {
      quote.onTypeOnly?.(found.symbol);
      part = quote.quote ? `"${found.symbol.name}"` : found.symbol.name;
    } else if (found) part = quote.quote?.(found.symbol) ? code`"${found.symbol}"` : found.symbol;
    else if (decl) part = structural(decl, side, quote, depth);
    else part = "object";
    return nullable ? optional(part) : part;
  };

  // Twins: every object an input reaches whose only planned entry is the output model.
  const visited = new Set<string>();
  const reach = (use: Use | undefined, depth: number): void => {
    if (!use || depth > MAX_DEPTH || !isTypeRef(use)) return;
    const decl = graph.types.get(use.id);
    if (!decl) return;
    const entry = entryOf(ctx, use.id, "input");
    const target = entry?.aliasOf ?? use.id;
    const targetDecl = graph.types.get(target) ?? decl;
    if (visited.has(target)) return;
    visited.add(target);
    if (entry && entry.variant === "output" && targetDecl.shape.kind === "object") twins.set(target, `${entry.name}${TWIN_SUFFIX}`);
    walkShape(targetDecl, (child) => reach(child, depth + 1));
  };
  for (const contract of ctx.model.operations.values()) {
    if (!contract.names.python) continue;
    for (const field of contract.fields) reach(field.type, 0);
    if (contract.body) reach(contract.body.type, 0);
  }

  const nullable = (use: Use, depth = 0): boolean => {
    if (depth > MAX_DEPTH) return false;
    if (!isTypeRef(use)) return use.nullable || use.scalar.kind === "null";
    const decl = graph.types.get(use.id);
    if (use.nullable || decl?.nullable) return true;
    const shape = decl?.shape;
    if (shape?.kind === "alias") return nullable(shape.target, depth + 1);
    return shape?.kind === "union" && shape.variants.some((variant) => !isTypeRef(variant) && variant.scalar.kind === "null");
  };
  return { ann: (use, side, options) => ann(use, side, options), nullable: (use) => nullable(use), structural: (decl, side, options = {}) => structural(decl, side, options, 0), named, twins };
}

/** Each use directly under a decl's shape. */
export function walkShape(decl: TypeDecl, visit: (use: Use) => void): void {
  const shape = decl.shape;
  switch (shape.kind) {
    case "object": for (const field of shape.fields) visit(field.type); return;
    case "map": visit(shape.values); return;
    case "array": visit(shape.items); return;
    case "tuple": for (const item of shape.prefix) visit(item); if (shape.rest) visit(shape.rest); return;
    case "union": for (const variant of shape.variants) visit(variant); return;
    case "alias": visit(shape.target); return;
    default: return;
  }
}
