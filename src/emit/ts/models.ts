/**
 * TypeScript models (design-pr6 4.7 and 5.7). One file per TypePlan module;
 * every type name is the model's (TypeSymbol.names.ts or inputNames.ts) and
 * a reference to another type is its Sym, so the file imports what it uses
 * and nothing else.
 *
 *   object        interface (type alias when the decl is nullable); unknown fields are not forbidden
 *   enum, output  open: 'a' | 'b' | (string & {})          enum, input: closed
 *   union         the variants' union
 *   nullable      | null
 *   int64 output  number | string (cut C4: the runtime returns an unsafe integer as a string)
 *   binary        input: the runtime's Uploadable; output: string
 *
 * A decl with no TypeSymbol in this target is written inline where it is used.
 */
import { code, indent, join, lines, SourceFile, type Part } from "../../codegen/file.js";
import { sym, type Sym } from "../../codegen/sym.js";
import { isTypeRef, type Field, type Scalar, type Shape, type TypeDecl, type TypeId, type Use } from "../../graph/types.js";
import type { EmitContext } from "../pack.js";
import { fieldTypeOf, unionMembers, type EmittedType, type TypeVariant } from "../types.js";
import { CORE, propertyKey, shortDoc, TS_KIT_WRITER, tsPath } from "./layout.js";

const writer = TS_KIT_WRITER;

/** The Sym of an emitted type, or undefined when the decl has no emitted type in this variant (it is written inline). */
export function typeSym(ctx: EmitContext, id: TypeId, variant: TypeVariant): Sym | undefined {
  const planned = ctx.types.types.get(`${id}|${variant}`) ?? ctx.types.types.get(`${id}|${variant === "input" ? "output" : "input"}`);
  if (!planned) return undefined;
  const ref = ctx.types.ref(planned.id, planned.variant);
  return sym(ref.module, ref.name, "type");
}

function scalarType(scalar: Scalar, variant: TypeVariant): Part {
  switch (scalar.kind) {
    case "string": return "string";
    case "integer": return scalar.format === "int64" && variant === "output" ? "number | string" : "number";
    case "number": return "number";
    case "boolean": return "boolean";
    case "literal": return typeof scalar.value === "string" ? writer.string(scalar.value) : String(scalar.value);
    case "binary": return variant === "input" ? CORE.Uploadable : "string";
    case "null": return "null";
    case "unknown": return "unknown";
  }
}

/** Parenthesized when it holds a top-level union, so it can sit inside another type expression. */
function grouped(part: Part, isUnion: boolean): Part {
  return isUnion ? code`(${part})` : part;
}

interface Rendered { readonly part: Part; readonly union: boolean }

/** The TypeScript type of a use. `seen` guards inline recursion; a named type breaks every cycle. */
export function tsTypeOf(ctx: EmitContext, use: Use, variant: TypeVariant, seen: ReadonlySet<TypeId> = new Set()): Part {
  return renderUse(ctx, use, variant, seen).part;
}

function renderUse(ctx: EmitContext, use: Use, variant: TypeVariant, seen: ReadonlySet<TypeId>): Rendered {
  let base: Rendered;
  if (isTypeRef(use)) {
    const named = typeSym(ctx, use.id, variant);
    if (named) base = { part: named, union: false };
    else if (seen.has(use.id)) base = { part: "unknown", union: false };
    else {
      const decl = ctx.graph.types.get(use.id);
      base = decl ? renderShape(ctx, decl, variant, new Set([...seen, use.id]), true) : { part: "unknown", union: false };
    }
  } else {
    const part = scalarType(use.scalar, variant);
    base = { part, union: use.scalar.kind === "integer" && use.scalar.format === "int64" && variant === "output" };
  }
  if (!use.nullable) return base;
  return { part: code`${base.part} | null`, union: true };
}

function fieldKept(field: Field, variant: TypeVariant): boolean {
  return variant === "input" ? field.access !== "readOnly" : field.access !== "writeOnly";
}

function fieldText(field: Field): string | undefined {
  return field.doc?.description ?? field.doc?.summary;
}

function objectMembers(ctx: EmitContext, declId: TypeId, shape: Extract<Shape, { kind: "object" }>, variant: TypeVariant, seen: ReadonlySet<TypeId>, docs: boolean): Part[] {
  const out: Part[] = [];
  for (const field of shape.fields) {
    if (!fieldKept(field, variant)) continue;
    const type = tsTypeOf(ctx, fieldTypeOf(ctx.graph, ctx.types.tags, declId, field), variant, seen);
    const line = code`${propertyKey(field.wire)}${field.required ? "" : "?"}: ${type};`;
    out.push(docs ? lines([shortDoc(fieldText(field), field.deprecated ? field.deprecated.message ?? true : undefined), line]) : line);
  }
  // A free-form object (open, no declared field) is read by key: an empty interface would refuse every property access.
  if (typeof shape.extra === "object" || (shape.extra === "open" && out.length === 0)) out.push("[key: string]: unknown;");
  return out;
}

function renderShape(ctx: EmitContext, decl: TypeDecl, variant: TypeVariant, seen: ReadonlySet<TypeId>, inline: boolean): Rendered {
  const shape = decl.shape;
  const nullable = (rendered: Rendered): Rendered => (decl.nullable ? { part: code`${rendered.part} | null`, union: true } : rendered);
  switch (shape.kind) {
    case "object": {
      const members = objectMembers(ctx, decl.id, shape, variant, seen, !inline);
      if (!members.length) return nullable({ part: "Record<string, unknown>", union: false });
      return nullable({ part: code`{ ${join(members, " ")} }`, union: false });
    }
    // An index signature, not Record<>: Record is a mapped alias, so a recursive map (a JSON value) would circularly reference itself.
    case "map": return nullable({ part: code`{ [key: string]: ${tsTypeOf(ctx, shape.values, variant, seen)} }`, union: false });
    case "array": return nullable({ part: code`Array<${tsTypeOf(ctx, shape.items, variant, seen)}>`, union: false });
    case "tuple": {
      const items: Part[] = shape.prefix.map((item) => tsTypeOf(ctx, item, variant, seen));
      if (shape.rest) items.push(code`...Array<${tsTypeOf(ctx, shape.rest, variant, seen)}>`);
      return nullable({ part: code`[${join(items, ", ")}]`, union: false });
    }
    case "enum": {
      const values: Part[] = shape.values.map((value) => (typeof value === "string" ? writer.string(value) : String(value)));
      if (variant === "output") values.push(shape.base === "string" ? "(string & {})" : "(number & {})");
      return nullable({ part: join(values, " | "), union: values.length > 1 });
    }
    case "union": {
      // An unconstrained member (`{}` in an anyOf) renders as unknown, which would swallow the declared members
      // (`string | unknown` is unknown); it is left out while any other member is declared, as the earlier kits did.
      const rendered = unionMembers(ctx.graph, decl.id).map((item) => renderUse(ctx, item, variant, seen));
      const declared = rendered.filter((item) => item.part !== "unknown");
      const variants = declared.length ? declared : rendered;
      if (!variants.length) return nullable({ part: "unknown", union: false });
      return nullable({ part: join(variants.map((item) => grouped(item.part, item.union)), " | "), union: variants.length > 1 || variants[0]!.union });
    }
    case "scalar": {
      const part = scalarType(shape.scalar, variant);
      return nullable({ part, union: shape.scalar.kind === "integer" && shape.scalar.format === "int64" && variant === "output" });
    }
    case "alias": return nullable(renderUse(ctx, shape.target, variant, seen));
  }
}

/** One declaration: an interface for a non-nullable object, else a type alias. */
function declaration(ctx: EmitContext, emitted: EmittedType, decl: TypeDecl): Part {
  const doc = shortDoc(decl.doc?.description ?? decl.doc?.summary, decl.deprecated ? decl.deprecated.message ?? true : undefined);
  const seen = new Set<TypeId>([emitted.id]);
  if (decl.shape.kind === "object" && !decl.nullable) {
    const members = objectMembers(ctx, decl.id, decl.shape, emitted.variant, seen, true);
    const body = members.length ? code` {\n${indent(lines(members))}\n}` : " {}";
    return lines([doc, code`export interface ${emitted.name}${body}`]);
  }
  const rendered = renderShape(ctx, decl, emitted.variant, seen, true);
  return lines([doc, code`export type ${emitted.name} = ${rendered.part};`]);
}

/** The model files: one per TypePlan module. */
export function emitModels(ctx: EmitContext): SourceFile[] {
  const files: SourceFile[] = [];
  for (const [module, types] of ctx.types.modules) {
    const file = new SourceFile({ path: tsPath(module), module, writer });
    const declared = new Set<string>();
    for (const emitted of types) {
      // A type with one shape used both ways has one entry under two keys; it is declared once.
      const key = `${emitted.id}|${emitted.name}`;
      if (declared.has(key)) continue;
      declared.add(key);
      const decl = ctx.graph.types.get(emitted.id);
      const target = emitted.declared ? ctx.types.ref(emitted.aliasOf!, emitted.variant) : undefined;
      const part: Part = target ? code`export type ${emitted.name} = ${sym(target.module, target.name, "type")};`
        : decl ? declaration(ctx, emitted, decl) : code`export type ${emitted.name} = unknown;`;
      file.declare(sym(module, emitted.name, "type"), lines([part, "", ""]));
    }
    files.push(file);
  }
  return files;
}
