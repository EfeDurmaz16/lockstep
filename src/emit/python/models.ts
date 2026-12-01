/**
 * Python type modules (design-pr6 5.7): one module per type-plan module,
 * outputs as lenient pydantic models (the runtime's BaseModel, extra="allow"),
 * inputs as TypedDicts with NotRequired, enums as Literal unions (open for
 * outputs), everything else as a module-level alias. `types/__init__.py` is a
 * lazy table: it imports nothing at run time until a name is read, so
 * importing the package does not build every model class (G6-10).
 *
 * Inside a module declarations come dependencies first, so alias right-hand
 * sides (run at import) and pydantic's field annotations resolve; a reference
 * back into a cycle is quoted.
 */
import { code, indent, lines, SourceFile, type Code, type Part } from "../../codegen/file.js";
import { CodegenCollision, Scope } from "../../codegen/scope.js";
import { sym, type Sym } from "../../codegen/sym.js";
import { pyString, pyWriter } from "../../codegen/writers/py.js";
import { PY_TYPE_RESERVED, PYDANTIC_MODEL_RESERVED } from "../../client/targets/registry.js";
import { isTypeRef, type Field, type TypeDecl, type TypeId, type Use } from "../../graph/types.js";
import { InvalidModelName, type EmitContext } from "../pack.js";
import { fieldTypeOf, type EmittedType } from "../types.js";
import { localImports, T, type PyLayout } from "./layout.js";
import { pyIdentifier, pyTyping, walkShape, type AnnOptions, type Side, type Typing } from "./typing.js";

/** Names a model field may not take: the typing names a module uses, the runtime BaseModel's own members, pydantic's. */
const FIELD_RESERVED: ReadonlySet<string> = new Set([
  ...PY_TYPE_RESERVED, ...PYDANTIC_MODEL_RESERVED, "to_dict", "to_json", "model_config", "Dict", "List", "IO", "Tuple", "Field", "BaseModel",
]);

/** A key a TypedDict class body can hold as written. */
export function plainKey(wire: string): boolean {
  return pyIdentifier(wire) && !FIELD_RESERVED.has(wire);
}

/**
 * The attribute of a model field: the wire name when Python and pydantic can hold it, else a mechanical
 * spelling carried with `alias=` (the wire name is what the decoder and to_dict use). Collisions throw.
 */
export function modelAttribute(wire: string): string {
  if (plainKey(wire) && !wire.startsWith("_") && !wire.startsWith("model_")) return wire;
  let out = "";
  for (let index = 0; index < wire.length; index += 1) {
    const ch = wire[index]!;
    const ok = (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9") || ch === "_";
    if (ok) out += ch;
    else if (ch === "+") out += "plus_";
    else if (ch === "-" && index === 0) out += "minus_";
    else if (ch === "@") out += "at_";
    else if (ch === "$") out += "dollar_";
    else out += "_";
  }
  let start = 0;
  while (out[start] === "_") start += 1;
  out = out.slice(start);
  if (!out || (out[0]! >= "0" && out[0]! <= "9")) out = `n${out}`;
  return `${out}_`;
}

interface Decl {
  readonly entry: EmittedType;
  readonly name: string;
  readonly side: Side;
  /** A TypedDict twin of an output model. */
  readonly twin: boolean;
  readonly decl: TypeDecl | undefined;
  /** A declared alias (EmittedType.declared): the name of the type it is emitted as, in the same module. */
  readonly alias?: string;
}

export interface PyModels {
  readonly files: SourceFile[];
  /** Every declared type name and its module, for the package tables. */
  readonly exports: ReadonlyMap<string, Sym>;
  readonly typing: Typing;
  /** Planned TypeSymbol ids with their emitted name, for bind. */
  readonly emittedTypes: readonly { id: TypeId; name: string }[];
  /** Planned names that are not Python identifiers: not declared, their uses written out. */
}

export function emitModels(ctx: EmitContext, layout: PyLayout, typing: Typing = pyTyping(ctx, layout)): PyModels {
  const files: SourceFile[] = [];
  const exports = new Map<string, Sym>();
  const packageScope = new Scope(`${layout.pkg}/types`, { reserved: PY_TYPE_RESERVED });
  const emittedTypes = new Map<TypeId, string>();

  // First pass: what each module declares.
  interface Planned { readonly planned: string; readonly module: string; readonly decls: Decl[]; readonly byName: Map<string, Decl> }
  const modules: Planned[] = [];
  for (const [planned, entries] of ctx.types.modules) {
    const module = layout.moduleOf(planned);
    const decls: Decl[] = [];
    for (const entry of entries) {
      if (!pyIdentifier(entry.name)) throw new InvalidModelName("python", entry.name, `type ${entry.id}`);
      if (entry.declared) {
        // A member of a sameAs group with a name of its own: an alias of the type it is emitted as (same module).
        const of = ctx.types.types.get(`${entry.aliasOf!}|${entry.variant}`);
        if (of) {
          decls.push({ entry, name: entry.name, side: entry.variant === "input" ? "input" : "output", twin: false, decl: undefined, alias: of.name });
          emittedTypes.set(entry.id, entry.name);
        }
        continue;
      }
      const decl = withTags(ctx, ctx.graph.types.get(entry.id));
      decls.push({ entry, name: entry.name, side: entry.variant === "input" ? "input" : "output", twin: false, decl });
      emittedTypes.set(entry.id, entry.name);
      const twin = typing.twins.get(entry.id);
      if (twin && entry.variant === "output") decls.push({ entry, name: twin, side: "input", twin: true, decl });
    }
    if (!decls.length) continue;
    const scope = new Scope(module, { reserved: PY_TYPE_RESERVED });
    const byName = new Map<string, Decl>();
    for (const decl of decls) {
      scope.declare(decl.name, module, "both", decl.entry.id);
      exports.set(decl.name, packageScope.declare(decl.name, module, "both", decl.entry.id));
      byName.set(decl.name, decl);
    }
    modules.push({ planned, module, decls, byName });
  }

  // The names a decl reaches without passing another named decl (as its module sees them).
  const reached = (item: Decl, module: string): Sym[] => {
    const out: Sym[] = [];
    const seen = new Set<TypeId>();
    const visit = (use: Use): void => {
      if (!isTypeRef(use) || seen.has(use.id)) return;
      seen.add(use.id);
      const found = typing.named(use, item.side, module);
      if (found) {
        out.push(found.symbol);
        return;
      }
      const decl = ctx.graph.types.get(use.id);
      if (decl) walkShape(decl, visit);
    };
    if (item.alias) {
      const target = exports.get(item.alias);
      if (target) out.push(target);
    }
    if (item.decl) walkShape(item.decl, visit);
    return out;
  };

  // Modules that import each other in a cycle: inside a cycle the imports are for type checkers only, so no
  // module runs another that is half loaded. Such a field's annotation stays unresolved at run time and the
  // lenient decoder keeps its value as the plain JSON it came as.
  const edges = new Map<string, Set<string>>();
  for (const { module, decls } of modules) {
    const out = new Set<string>();
    for (const item of decls) for (const symbol of reached(item, module)) if (symbol.module !== module) out.add(symbol.module);
    edges.set(module, out);
  }
  const component = stronglyConnected([...edges.keys()], (module) => [...(edges.get(module) ?? [])]);

  for (const { planned, module, decls, byName } of modules) {
    const file = new SourceFile({ path: layout.fileOf(planned), module, writer: pyWriter });
    // Dependencies first, so alias right-hand sides and pydantic's field annotations resolve at import.
    const order: Decl[] = [];
    const state = new Set<string>();
    const place = (item: Decl): void => {
      if (state.has(item.name)) return;
      state.add(item.name);
      for (const symbol of reached(item, module)) {
        const next = symbol.module === module ? byName.get(symbol.name) : undefined;
        if (next && next.name !== item.name) place(next);
      }
      order.push(item);
    };
    for (const item of decls) place(item);

    const defined = new Set<string>();
    const typeOnly = new Map<string, Sym>();
    const options: AnnOptions = {
      from: module,
      typeOnly: (symbol) => symbol.module !== module && component.get(symbol.module) === component.get(module),
      onTypeOnly: (symbol) => typeOnly.set(symbol.id, symbol),
    };
    const parts = order.map((item, index) => {
      const part = code`${index ? "\n\n\n" : ""}${declaration(layout, typing, item, options, (symbol) => symbol.module === module && !defined.has(symbol.name))}`;
      defined.add(item.name);
      return [exports.get(item.name)!, part] as const;
    });
    if (typeOnly.size) file.add(code`if ${T.TYPE_CHECKING}:\n${indent(lines(localImports(pyWriter, module, [...typeOnly.values()])))}\n\n\n`);
    for (const [symbol, part] of parts) file.declare(symbol, part);
    // The names a star import takes (types/__init__.py imports each module that way for type checkers).
    file.add(code`\n\n\n__all__ = [\n${indent(lines(packedNames(order.map((item) => item.name))))}\n]`);
    // The cycle's names again, bound at run time once every class above exists, so typing.get_type_hints
    // (and any tool that reads annotations from the module) resolves them; the import above serves type checkers.
    if (typeOnly.size) file.add(code`\n\n# Bound after the definitions above: the modules of one cycle import each other here, once both are defined.\n${lines(localImports(pyWriter, module, [...typeOnly.values()]))}\n`);
    files.push(file);
  }

  files.push(...typesTable(layout, exports));
  return { files, exports, typing, emittedTypes: [...emittedTypes].map(([id, name]) => ({ id, name })) };
}

/** The decl with each variant tag field narrowed to its literal tag (src/emit/types.ts fieldTypeOf). */
function withTags(ctx: EmitContext, decl: TypeDecl | undefined): TypeDecl | undefined {
  if (!decl || decl.shape.kind !== "object" || !ctx.types.tags.has(decl.id)) return decl;
  const fields = decl.shape.fields.map((field) => ({ ...field, type: fieldTypeOf(ctx.graph, ctx.types.tags, decl.id, field) }));
  return { ...decl, shape: { ...decl.shape, fields } };
}

function declaration(layout: PyLayout, typing: Typing, item: Decl, options: AnnOptions, quote: (symbol: Sym) => boolean): Code {
  // An alias whose target is not defined yet (a cycle through it) is a forward reference, as other aliases are.
  if (item.alias) return code`${item.name}: ${T.TypeAlias} = ${quote(sym(layout.moduleOf(item.entry.module), item.alias, "both")) ? pyString(item.alias) : item.alias}`;
  const shape = item.decl?.shape;
  const docText = item.decl?.doc?.summary ?? item.decl?.doc?.description;
  const doc = docText ? pyWriter.doc({ summary: docText }) : undefined;
  if (shape?.kind === "object") return item.side === "output" ? modelClass(layout, typing, item, shape.fields, doc, options) : typedDict(typing, item, shape.fields, doc, options, runtimeOptions(options, quote));
  if (!item.decl) return code`${item.name} = object`;
  // A named non-object decl is a module-level alias of its own shape.
  // `: TypeAlias` makes a quoted right-hand side (a forward reference) an alias for type checkers too.
  return code`${item.name}: ${T.TypeAlias} = ${typing.structural(item.decl, item.side, runtimeOptions(options, quote))}`;
}

function modelClass(layout: PyLayout, typing: Typing, item: Decl, fields: readonly Field[], doc: Code | undefined, options: AnnOptions): Code {
  const scope = new Scope(item.name, { reserved: FIELD_RESERVED });
  const rows: Part[] = [];
  const absentOnly: string[] = [];
  for (const field of fields) {
    const name = modelAttribute(field.wire);
    try {
      scope.declare(name, item.entry.module, "value", field.wire);
    } catch (error) {
      if (error instanceof CodegenCollision) throw new CodegenCollision(`model ${item.name}`, name, error.first, field.wire);
      throw error;
    }
    const type = typing.ann(field.type, "output", options);
    const aliased = name !== field.wire;
    const value: Part = field.required
      ? aliased ? code` = ${T.Field}(alias=${pyString(field.wire)})` : undefined
      : aliased ? code` = ${T.Field}(default=None, alias=${pyString(field.wire)})` : " = None";
    const nullable = typing.nullable(field.type);
    if (!field.required && !nullable) absentOnly.push(name);
    rows.push(code`${name}: ${field.required || nullable ? type : code`${T.Optional}[${type}]`}${value}`);
  }
  // An optional field the spec does not make nullable may be absent, never null: Optional[...] holds the absence, and
  // the validating path (strict_responses) refuses an explicit null. The lenient construct runs no validator.
  if (absentOnly.length) {
    rows.push("", code`@${T.field_validator}(${absentOnly.map(pyString).join(", ")}, mode="before")
@classmethod
def _reject_null(cls, value: object) -> object:
${indent(code`if value is None:
${indent(`raise ValueError("the field may be absent but is not nullable")`)}
return value`)}`);
  }
  const body = lines([doc, doc && rows.length ? "" : undefined, ...rows, !doc && !rows.length ? "pass" : undefined]);
  return code`class ${item.name}(${layout.rt("BaseModel", "type")}):\n${indent(body)}`;
}

/** Options for an annotation evaluated at import (an alias right-hand side, a functional TypedDict): later and type-only names are quoted. */
function runtimeOptions(options: AnnOptions, quote: (symbol: Sym) => boolean): AnnOptions {
  return { ...options, quote: (symbol) => quote(symbol) || Boolean(options.typeOnly?.(symbol)) };
}

function typedDict(typing: Typing, item: Decl, fields: readonly Field[], doc: Code | undefined, options: AnnOptions, runtime: AnnOptions): Code {
  const entry = (field: Field, with_: AnnOptions): Part => {
    const type = typing.ann(field.type, "input", with_);
    return field.required ? type : code`${T.NotRequired}[${type}]`;
  };
  if (fields.every((field) => plainKey(field.wire))) {
    const rows = fields.map((field) => code`${field.wire}: ${entry(field, options)}`);
    const body = lines([doc, doc && rows.length ? "" : undefined, ...rows, !doc && !rows.length ? "pass" : undefined]);
    return code`class ${item.name}(${T.TypedDict}):\n${indent(body)}`;
  }
  // A wire key Python cannot write in a class body: the functional form keeps it exact.
  const rows = fields.map((field) => code`${pyString(field.wire)}: ${entry(field, runtime)},`);
  return code`${item.name} = ${T.TypedDict}(\n${indent(lines([pyString(item.name) + ",", code`{\n${indent(lines(rows))}\n},`]))}\n)`;
}

/** Quoted names packed several to a line (a table of thousands of names stays a few hundred lines). */
export function packedNames(names: readonly string[], width = 96): string[] {
  const out: string[] = [];
  let line = "";
  for (const name of names) {
    const item = `${pyString(name)},`;
    if (line && line.length + 1 + item.length > width) {
      out.push(line);
      line = "";
    }
    line = line ? `${line} ${item}` : item;
  }
  if (line) out.push(line);
  return out;
}

/** The root package's exports: real imports, all in `__all__`. */
export function rootExports(module: string, eager: readonly Sym[], preamble: readonly Part[] = []): Code {
  return lines([
    ...localImports(pyWriter, module, eager),
    ...preamble,
    "",
    code`__all__ = [\n${indent(lines(packedNames(eager.map((symbol) => symbol.name))))}\n]`,
  ]);
}

/** Names in one inline table; above it the table is sharded by first letter into `_names_<key>.py`. */
const INLINE_TABLE = 1500;

function shardKey(name: string): string {
  const ch = name[0]?.toLowerCase() ?? "";
  return ch >= "a" && ch <= "z" ? ch : "other";
}

/**
 * types/__init__.py, a lazy table (PEP 562): type checkers see every module through a TYPE_CHECKING star import;
 * at run time `__getattr__` imports only the module that declares the name read. The name-to-module table sits in
 * the file, or for a large kit in one `_names_<letter>.py` shard per first letter, so no file passes the limit.
 */
function typesTable(layout: PyLayout, exports: ReadonlyMap<string, Sym>): SourceFile[] {
  const dir = `${layout.pkg}/types`;
  const module = `${dir}/__init__`;
  const file = new SourceFile({ path: `src/${module}.py`, module, writer: pyWriter });
  const names = [...exports.keys()].sort();
  const modules = [...new Set(names.map((name) => relativeName(dir, exports.get(name)!.module)))].sort();
  const entries = (rows: readonly string[]): string[] => packedPairs(rows.map((name) => [name, relativeName(dir, exports.get(name)!.module)] as const));
  const out: SourceFile[] = [file];
  const typed = lines(["if TYPE_CHECKING:", indent(lines(modules.length ? modules.map((from) => `from ${from} import *  # noqa: F401,F403`) : ["pass"])), ""]);
  const tail = lines([
    "",
    "",
    "def __getattr__(name: str) -> object:",
    indent(lines([
      `if name == "__all__":`,
      indent("return _names()"),
      "where = _where(name)",
      "if where is None:",
      indent(`raise AttributeError(f"module {__name__!r} has no attribute {name!r}")`),
      "value = getattr(import_module(where, __package__), name)",
      "globals()[name] = value",
      "return value",
    ])),
  ]);
  if (names.length <= INLINE_TABLE) {
    file.add(lines([
      "from importlib import import_module",
      "from typing import TYPE_CHECKING, Dict, List, Optional",
      "",
      typed,
      code`_LAZY: Dict[str, str] = {${names.length ? code`\n${indent(lines(entries(names)))}\n` : ""}}`,
      "",
      "",
      "def _where(name: str) -> Optional[str]:",
      indent("return _LAZY.get(name)"),
      "",
      "",
      "def _names() -> List[str]:",
      indent("return list(_LAZY)"),
      tail,
    ]));
    return out;
  }
  const shards = new Map<string, string[]>();
  for (const name of names) {
    const key = shardKey(name);
    const rows = shards.get(key) ?? [];
    rows.push(name);
    shards.set(key, rows);
  }
  for (const [key, rows] of [...shards].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))) {
    const shardModule = `${dir}/_names_${key}`;
    const shard = new SourceFile({ path: `src/${shardModule}.py`, module: shardModule, writer: pyWriter });
    shard.add(lines([
      `"""Which module of the types package declares each name that starts with ${key === "other" ? "neither a letter" : JSON.stringify(key)}."""`,
      "",
      "from typing import Dict",
      "",
      code`NAMES: Dict[str, str] = {\n${indent(lines(entries(rows)))}\n}`,
    ]));
    out.push(shard);
  }
  file.add(lines([
    "from importlib import import_module",
    "from typing import TYPE_CHECKING, Dict, List, Optional, cast",
    "",
    typed,
    code`_SHARDS = (${[...shards.keys()].sort().map((key) => pyString(key)).join(", ")},)`,
    "",
    "",
    "def _where(name: str) -> Optional[str]:",
    indent(lines([
      `key = name[:1].lower() if name[:1].isalpha() and name[:1].isascii() else "other"`,
      "if key not in _SHARDS:",
      indent("return None"),
      "return _table(key).get(name)",
    ])),
    "",
    "",
    "def _table(key: str) -> Dict[str, str]:",
    indent(`return cast(Dict[str, str], getattr(import_module(f"._names_{key}", __package__), "NAMES"))`),
    "",
    "",
    "def _names() -> List[str]:",
    indent("return [name for key in _SHARDS for name in _table(key)]"),
    tail,
  ]));
  return out;
}

/** `"key": "value",` pairs packed several to a line. */
function packedPairs(pairs: readonly (readonly [string, string])[], width = 96): string[] {
  const out: string[] = [];
  let line = "";
  for (const [key, value] of pairs) {
    const item = `${pyString(key)}: ${pyString(value)},`;
    if (line && line.length + 1 + item.length > width) {
      out.push(line);
      line = "";
    }
    line = line ? `${line} ${item}` : item;
  }
  if (line) out.push(line);
  return out;
}

/** ".customers" for harbor/types/customers read from harbor/types. Both are module paths under one package. */
export function relativeName(dir: string, target: string): string {
  const clean = target.endsWith("/__init__") ? target.slice(0, -"/__init__".length) : target;
  const rest = clean.startsWith(`${dir}/`) ? clean.slice(dir.length + 1) : clean;
  let dotted = ".";
  for (const ch of rest) dotted += ch === "/" ? "." : ch;
  return dotted;
}

/** Tarjan: each node's component id. Nodes in one cycle share an id; every other node has its own. */
export function stronglyConnected(nodes: readonly string[], next: (node: string) => readonly string[]): Map<string, number> {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out = new Map<string, number>();
  let counter = 0;
  let components = 0;
  const visit = (node: string): void => {
    index.set(node, counter);
    low.set(node, counter);
    counter += 1;
    stack.push(node);
    onStack.add(node);
    for (const target of next(node)) {
      if (!index.has(target)) {
        visit(target);
        low.set(node, Math.min(low.get(node)!, low.get(target)!));
      } else if (onStack.has(target)) low.set(node, Math.min(low.get(node)!, index.get(target)!));
    }
    if (low.get(node) === index.get(node)) {
      for (;;) {
        const member = stack.pop()!;
        onStack.delete(member);
        out.set(member, components);
        if (member === node) break;
      }
      components += 1;
    }
  };
  for (const node of nodes) if (!index.has(node)) visit(node);
  return out;
}
