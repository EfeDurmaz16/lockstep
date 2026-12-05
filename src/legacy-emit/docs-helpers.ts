/**
 * Type renderers the docs code and the webhook emitters share with the legacy
 * SDK emitters, moved unchanged out of src/legacy-emit/ts.ts and py-types.ts
 * (design-pr6 6.4 row F.2), so the legacy SDK files can be deleted by their
 * lanes without breaking a reader outside the SDK path. Lanes append here; no
 * logic change is made in this file.
 */
import type { Schema } from "../ir.js";
import { pyIdent } from "../ident.js";
import { pyOptional, pyUnion } from "../python-floor.js";
import { tsPropertyKey } from "../typenode.js";
import { UNRESOLVED_REF_TYPE } from "../schema.js";
import { pascalTypeName, namedType, withTsNull, type TypeRegistry, type Hoist, newTypeRegistry, nestHoist, takeTypeName, type InputTypeContext, schemaContainsBinary, docText, wrapDocLines } from "./shared.js";

export function tsType(schema: Schema, aliases: Map<string, string>, expand = false, hoist?: Hoist, input?: InputTypeContext): string {
  if (!expand && !(input && schemaContainsBinary(schema, input.schemas))) {
    const named = namedType(schema, aliases);
    if (named) return withTsNull(schema, named);
  }
  const ctx: Hoist = hoist ?? { name: "", reg: newTypeRegistry() };
  let inner = "unknown";
  switch (schema.kind) {
    case "string":
      inner = input && schema.format === "binary"
        ? input.binaryType
        : schema.enum?.map((v) => JSON.stringify(v)).join(" | ") || "string";
      break;
    case "number":
    case "integer":
      inner = "number";
      break;
    case "boolean":
      inner = "boolean";
      break;
    case "array":
      inner = `Array<${tsType(schema.items, aliases, false, nestHoist(ctx, "Item"), input)}>`;
      break;
    case "object": {
      const entries = Object.entries(schema.properties);
      if (!entries.length) {
        inner = "Record<string, unknown>";
        break;
      }
      const open = ctx.reg.open.get(schema);
      // A schema already open on this path is a cycle. It closes on its own name when it has
      // one, which is what replaced the depth cap.
      if (open) return withTsNull(schema, open);
      // Named at module level when the caller asked for a name, so the body is written once.
      const ident = expand || !ctx.name ? undefined : takeTypeName(ctx.reg, ctx.name);
      ctx.reg.open.set(schema, ident ?? "unknown");
      const fields = entries.map(([key, value]) => {
        const optional = schema.required.includes(key) ? "" : "?";
        const child = ident ? { name: `${ident}${pascalTypeName(key)}`, reg: ctx.reg } : nestHoist(ctx, pascalTypeName(key));
        const field = `  ${tsPropertyKey(key)}${optional}: ${tsType(value, aliases, false, child, input)};`;
        return `${tsFieldDoc(schema.descriptions?.[key])}${field}`;
      });
      ctx.reg.open.delete(schema);
      inner = `{\n${fields.join("\n")}\n}`;
      if (ident) {
        ctx.reg.types.set(ident, inner);
        inner = ident;
      }
      break;
    }
    case "union":
      // Variants stay inline: a union member has no property name to be named after.
      inner = schema.variants.map((variant) => tsType(variant, aliases, false, { name: "", reg: ctx.reg }, input)).join(" | ") || "unknown";
      break;
    case "ref": {
      const target = input?.schemas[schema.name];
      if (input && target && !input.refs?.has(schema.name) && schemaContainsBinary(target, input.schemas)) {
        const refs = new Set(input.refs);
        refs.add(schema.name);
        inner = tsType(target, aliases, true, ctx, { ...input, refs });
      } else {
        inner = aliases.get(schema.name) ?? UNRESOLVED_REF_TYPE.ts;
      }
      break;
    }
    case "any":
      inner = "unknown";
      break;
  }
  return withTsNull(schema, inner);
}

/** One line when it fits, a wrapped block when it does not. Empty when the spec said nothing. */
function tsFieldDoc(raw: string | undefined): string {
  const text = raw ? docText(raw) : "";
  if (!text) return "";
  const lines = wrapDocLines(text, "  ");
  if (lines.length === 1) return `  /** ${text} */\n`;
  return `  /**\n${lines.join("\n")}\n   */\n`;
}

function quoteIdent(ident: string, quote: boolean): string {
  return quote ? JSON.stringify(ident) : ident;
}

function pyNamedType(
  schema: Schema,
  aliases: Map<string, string>,
  pep604: boolean,
  quoteRefs = false,
  defining?: string,
): string | undefined {
  if (schema.kind === "ref") {
    const ident = aliases.get(schema.name);
    if (!ident) return undefined;
    return quoteIdent(ident, quoteRefs || ident === defining);
  }
  if (schema.kind === "object" && schema.name && aliases.has(schema.name)) {
    const ident = aliases.get(schema.name);
    if (!ident) return undefined;
    const named = quoteIdent(ident, quoteRefs || ident === defining);
    return schema.nullable ? pyOptional(named, pep604) : named;
  }
  return undefined;
}

function withPyNone(schema: Schema, inner: string, pep604: boolean): string {
  if (schema.kind === "any" || !schema.nullable) return inner;
  if (inner.includes("| None") || inner.startsWith("Optional[")) return inner;
  return pyOptional(inner, pep604);
}

export function pyType(
  schema: Schema,
  aliases: Map<string, string> = new Map(),
  expand = false,
  pep604 = false,
  quoteRefs = false,
  defining?: string,
  hoist?: Hoist,
  input?: InputTypeContext,
): string {
  if (!expand && !(input && schemaContainsBinary(schema, input.schemas))) {
    const named = pyNamedType(schema, aliases, pep604, quoteRefs, defining);
    if (named) return withPyNone(schema, named, pep604);
  }
  let inner = "object";
  switch (schema.kind) {
    case "string":
      inner = input && schema.format === "binary"
        ? input.binaryType
        : schema.enum?.length
        ? `Literal[${schema.enum.map((value) => JSON.stringify(value)).join(", ")}]`
        : "str";
      break;
    case "number":
      inner = "float";
      break;
    case "integer":
      inner = "int";
      break;
    case "boolean":
      inner = "bool";
      break;
    case "array":
      inner = `list[${pyType(schema.items, aliases, false, pep604, quoteRefs, defining, hoist && nestHoist(hoist, "Item"), input)}]`;
      break;
    case "object": {
      const entries = Object.entries(schema.properties);
      const open = hoist?.reg.open.get(schema);
      if (open) {
        inner = quoteIdent(open, quoteRefs);
        break;
      }
      // Same rule as TypeScript: an inline shape with properties earns a name at module level.
      if (!hoist?.name || !entries.length) {
        inner = "dict[str, object]";
        break;
      }
      const ident = takeTypeName(hoist.reg, hoist.name);
      hoist.reg.open.set(schema, ident);
      hoist.reg.types.set(ident, pyTypedDict(ident, schema, aliases, pep604, hoist.reg, input));
      hoist.reg.open.delete(schema);
      inner = quoteIdent(ident, quoteRefs);
      break;
    }
    case "union":
      // Variants stay inline: a union member has no property name to be named after.
      inner = pyUnion(schema.variants.map((variant) => pyType(variant, aliases, false, pep604, quoteRefs, defining, undefined, input)), pep604);
      break;
    case "ref": {
      const target = input?.schemas[schema.name];
      if (input && target && !input.refs?.has(schema.name) && schemaContainsBinary(target, input.schemas)) {
        const refs = new Set(input.refs);
        refs.add(schema.name);
        inner = pyType(target, aliases, true, pep604, quoteRefs, defining, hoist, { ...input, refs });
      } else {
        const ident = aliases.get(schema.name);
        inner = ident === undefined
          ? UNRESOLVED_REF_TYPE.py
          : quoteIdent(ident, quoteRefs || ident === defining);
      }
      break;
    }
    case "any":
      inner = "object";
      break;
  }
  return withPyNone(schema, inner, pep604);
}

/**
 * Renders one TypedDict. The functional form is evaluated at import time, so it quotes
 * every reference; the class form is under `from __future__ import annotations` and does
 * not need to. Either way a declaration may sit anywhere in the file.
 */
export function pyTypedDict(
  ident: string,
  schema: Extract<Schema, { kind: "object" }>,
  aliases: Map<string, string>,
  pep604: boolean,
  reg: TypeRegistry,
  input?: InputTypeContext,
): string {
  const entries = Object.entries(schema.properties);
  const classOk = entries.every(([key]) => pyIdent(key) === key);
  const fields = entries.map(([key, value]) => {
    const ty = pyType(value, aliases, false, pep604, !classOk, undefined, { name: `${ident}${pascalTypeName(key)}`, reg }, input);
    const annotated = schema.required.includes(key) ? ty : `NotRequired[${ty}]`;
    return classOk ? `    ${key}: ${annotated}` : `    ${JSON.stringify(key)}: ${annotated},`;
  });
  return classOk
    ? `class ${ident}(TypedDict):\n    \"\"\"Generated schema type.\"\"\"\n${fields.join("\n")}`
    : `${ident} = TypedDict(${JSON.stringify(ident)}, {\n${fields.join("\n")}\n})`;
}
