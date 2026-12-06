/**
 * The Go models (design-pr6 5.7, Go column; D10): moved and grown from the
 * legacy src/go/model.ts onto the graph and the type plan. The plan decides
 * which decls get a name and which module declares them; this file decides
 * only how each shape is spelled in Go.
 *
 *   object        a struct with json tags and ExtraFields (the runtime decoder fills it; unknown members survive)
 *   enum          a named string (or int64, float64) type, typed constants prefixed by the type name, and Values()
 *   union         a struct holding the raw JSON, As<Variant>() accessors and <Union>From<Variant>() constructors
 *   other shapes  a component keeps its name as an alias (`type Tags = []string`); an inline one is spelled inline
 *
 * Field types (a decoded value encoded again is the JSON the server sent):
 *
 *   required, not nullable  T            always encoded
 *   required, nullable      *T           nil encodes null
 *   optional, not nullable  *T           omitempty: nil is left out
 *   optional, nullable      Opt[T]       omitzero: absent, null or a value
 *   slices, maps, unions    T            omitzero when optional: nil is absent, [] stays []
 *
 * A struct-valued field of a decl on a reference cycle is a pointer, so no struct contains itself by value.
 * A member name a struct tag cannot carry rides in ExtraFields. One models_<group>.go per plan module,
 * split again when a file would pass MAX_FILE_LINES.
 *
 * Pure.
 */
import { lines, code, join, type Code, type Part } from "../../codegen/file.js";
import { SourceFile } from "../../codegen/file.js";
import type { DocBlock } from "../../codegen/doc.js";
import { goConstBlock, goStruct, type GoStructField } from "../../codegen/writers/go.js";
import type { Sym } from "../../codegen/sym.js";
import { PROFILES } from "../../client/targets/registry.js";
import { words } from "../../client/names/words.js";
import { isTypeRef, type Scalar, type TypeDecl, type TypeId, type Use } from "../../graph/types.js";
import { unionMembers, type EmittedType, type TypeVariant } from "../types.js";
import { InvalidModelName } from "../pack.js";
import { GO_ROOT, goFileStem, rootModule, rt, STD, type GoKit } from "./kit.js";
import { plainProse } from "./prose.js";

export type GoScalar = "string" | "int64" | "float64" | "bool";
export type GoKind = "struct" | "enum" | "union" | "scalar" | "slice" | "map" | "any" | "file";

export interface GoType {
  /** The type expression as a part (Syms register imports). */
  readonly expr: Part;
  /** The same expression as text in the root package (the binding's `body.type`, docs). */
  readonly text: string;
  readonly kind: GoKind;
  readonly scalar?: GoScalar;
  readonly elem?: GoType;
  /** A declared struct: its fields, for examples and tests. */
  readonly struct?: GoStructInfo;
  /** An enum: the values the API description lists. */
  readonly values?: readonly (string | number)[];
  /** A declared union: the name its variants are recorded under (GoModels.unionVariants), its own or its alias target's. */
  readonly union?: string;
}

/** One variant of a declared union: its Go type and the constructor that wraps a value of it (`<Union>From<Variant>`). */
export interface GoUnionVariant {
  readonly type: GoType;
  readonly from: string;
}

export interface GoStructMember {
  readonly wire: string;
  readonly name: string;
  readonly type: GoType;
  readonly required: boolean;
  readonly nullable: boolean;
}
export interface GoStructInfo { readonly name: string; readonly members: GoStructMember[] }

/** No emitted file passes this many lines (gate G6-09.largest-file is 50,000; this leaves room for the estimate). */
export const MAX_FILE_LINES = 30_000;
const EXTRA_FIELDS = "ExtraFields";
const PROFILE = PROFILES.go;

type Declared = "struct" | "enum" | "union" | "alias" | "sameAs";
interface Entry {
  readonly emitted: EmittedType;
  readonly decl: TypeDecl;
  readonly as: Declared;
  readonly file: string;
  readonly sym: Sym;
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The model's type name, which must be a Go identifier: the pack refuses any other, as every pack does (decision 0.3). */
export function goIdentifier(name: string, what: string): string {
  if (!IDENTIFIER.test(name)) throw new InvalidModelName("go", name, what);
  return name;
}

/** encoding/json reads a tag name made of these characters; any other member rides in ExtraFields. */
export function goTagName(name: string): boolean {
  return /^[\p{L}\p{Nd}!#$%&()*+\-./:;<=>?@[\]^_{|}~ ]+$/u.test(name);
}

function scalarOf(scalar: Scalar): GoScalar | "any" | "file" {
  switch (scalar.kind) {
    case "string": return "string";
    case "integer": return "int64";
    case "number": return "float64";
    case "boolean": return "bool";
    case "literal": return typeof scalar.value === "string" ? "string" : typeof scalar.value === "boolean" ? "bool" : Number.isInteger(scalar.value) ? "int64" : "float64";
    case "binary": return "file";
    case "null": case "unknown": return "any";
  }
}

const ANY: GoType = Object.freeze({ expr: "any", text: "any", kind: "any" });

function scalarType(kind: GoScalar): GoType {
  return { expr: kind, text: kind, kind: "scalar", scalar: kind };
}

function docOf(decl: TypeDecl): string | undefined {
  return plainProse(decl.doc?.description || decl.doc?.summary || decl.doc?.title) || undefined;
}

function liveVariants(variants: readonly Use[], kit: GoKit): Use[] {
  return variants.filter((variant) => {
    const resolved = kit.ctx.index.resolve(variant);
    return resolved.scalar?.kind !== "null";
  });
}

/** Rough rendered lines of one declaration, for the file split. */
function estimate(decl: TypeDecl): number {
  const shape = decl.shape;
  if (shape.kind === "object") return 8 + shape.fields.length * 3;
  if (shape.kind === "enum") return 10 + shape.values.length;
  if (shape.kind === "union") return 24 + shape.variants.length * 14;
  return 3;
}

export class GoModels {
  private readonly entries = new Map<string, Entry>();
  private readonly byKey = new Map<string, Entry>();
  private readonly files = new Map<string, Entry[]>();
  private readonly structs = new Map<string, GoStructInfo>();
  private readonly aliasKinds = new Map<string, GoType>();
  private readonly resolving = new Set<string>();
  private readonly unions = new Map<string, readonly GoUnionVariant[]>();
  /** The `Opt` and `File` spellings: the root re-export when it exists, else the runtime's own. */
  opt: Sym = rt("Opt", "type");
  file: Sym = rt("File", "type");

  constructor(private readonly kit: GoKit) {
    const plan = kit.ctx.types;
    for (const [module, rows] of plan.modules) {
      const group = module.slice(`${GO_ROOT}/models/`.length).split("/").map((segment) => words(segment).join("_")).filter(Boolean).join("_") || "shared";
      let part = 1;
      let size = 0;
      for (const emitted of rows) {
        const decl = kit.ctx.graph.types.get(emitted.id);
        if (!decl) continue;
        // A sameAs member with a name of its own is a Go alias of the type it is emitted as, when that one is declared.
        if (emitted.declared && !this.entries.has(`${emitted.aliasOf!}|${emitted.variant}`)) continue;
        const as = emitted.declared ? "sameAs" : this.declaredAs(decl);
        if (!as) continue;
        const cost = estimate(decl);
        if (size && size + cost > MAX_FILE_LINES) {
          part += 1;
          size = 0;
        }
        size += cost;
        const file = goFileStem(part === 1 ? `models_${group}` : `models_${group}_${part}`);
        const symbol = kit.scope.declare(goIdentifier(emitted.name, `type ${emitted.id}`), rootModule(file), "type", `type ${emitted.id} (${emitted.variant})`);
        const entry: Entry = { emitted, decl, as, file, sym: symbol };
        this.entries.set(`${emitted.id}|${emitted.variant}`, entry);
        const list = this.files.get(file) ?? [];
        list.push(entry);
        this.files.set(file, list);
      }
    }
    for (const [key, emitted] of plan.types) {
      // A declared alias is referenced by its own name; any other alias by the type it is emitted as.
      const own = (emitted.declared ? this.entries.get(`${emitted.id}|${emitted.variant}`) : undefined)
        ?? this.entries.get(`${emitted.aliasOf ?? emitted.id}|${emitted.variant}`) ?? this.entries.get(`${emitted.id}|${emitted.variant}`);
      if (own) this.byKey.set(key, own);
    }
  }

  /** Which shapes are declared: objects with members, enums and unions; any other shape only as a component. */
  private declaredAs(decl: TypeDecl): Declared | undefined {
    const shape = decl.shape;
    if (shape.kind === "object") return shape.fields.length || shape.discriminator ? "struct" : decl.origin === "component" ? "alias" : undefined;
    if (shape.kind === "enum") return "enum";
    if (shape.kind === "union") {
      const live = liveVariants(unionMembers(this.kit.ctx.graph, decl.id), this.kit);
      if (this.stringUnion(decl)) return "enum";
      if (live.length > 1) return "union";
      return decl.origin === "component" ? "alias" : undefined;
    }
    return decl.origin === "component" ? "alias" : undefined;
  }

  /**
   * The values of a union whose every variant is a string or a string enum (`anyOf: [string, enum]`): such a
   * union collapses to one open enum (design-pr6 5.7). Undefined for any other union.
   */
  private stringUnion(decl: TypeDecl): readonly string[] | undefined {
    if (decl.shape.kind !== "union") return undefined;
    const values: string[] = [];
    for (const variant of liveVariants(unionMembers(this.kit.ctx.graph, decl.id), this.kit)) {
      const resolved = this.kit.ctx.index.resolve(variant);
      if (resolved.scalar?.kind === "string") continue;
      if (resolved.scalar?.kind === "literal" && typeof resolved.scalar.value === "string") {
        values.push(resolved.scalar.value);
        continue;
      }
      const shape = resolved.decl?.shape;
      if (shape?.kind === "enum" && shape.base === "string") {
        values.push(...shape.values.map(String));
        continue;
      }
      return undefined;
    }
    return [...new Set(values)];
  }

  /** The enum shape of an entry: its own, or the values of a collapsed string union. */
  private enumOf(entry: Entry): { base: "string" | "integer" | "number"; values: readonly (string | number)[] } {
    const shape = entry.decl.shape;
    if (shape.kind === "enum") return shape;
    return { base: "string", values: this.stringUnion(entry.decl) ?? [] };
  }

  private entryOf(id: TypeId, variant: TypeVariant): Entry | undefined {
    const other: TypeVariant = variant === "input" ? "output" : "input";
    return this.byKey.get(`${id}|${variant}`) ?? this.byKey.get(`${id}|${other}`);
  }

  /** The Go type of a use in a request (input) or a response (output). Nullability is the caller's (see nullable). */
  typeOf(use: Use, variant: TypeVariant): GoType {
    if (!isTypeRef(use)) {
      const scalar = scalarOf(use.scalar);
      if (scalar === "any") return ANY;
      if (scalar === "file") return this.fileType();
      return scalarType(scalar);
    }
    return this.declType(use.id, variant);
  }

  /** True when the use admits null (through aliases and nullable components too). */
  nullable(use: Use): boolean {
    return this.kit.ctx.index.resolve(use).nullable;
  }

  fileType(): GoType {
    return { expr: this.file, text: this.file.module.startsWith(GO_ROOT + "/internal") ? "runtime.File" : this.file.name, kind: "file" };
  }

  private declType(id: TypeId, variant: TypeVariant): GoType {
    const entry = this.entryOf(id, variant);
    const decl = this.kit.ctx.graph.types.get(id);
    if (!decl) return ANY;
    if (entry) return this.named(entry, variant);
    return this.inline(decl, variant);
  }

  private named(entry: Entry, variant: TypeVariant): GoType {
    const name = entry.sym.name;
    if (entry.as === "sameAs") {
      const target = this.entries.get(`${entry.emitted.aliasOf!}|${entry.emitted.variant}`)!;
      return { ...this.named(target, variant), expr: entry.sym, text: name };
    }
    if (entry.as === "struct") return { expr: entry.sym, text: name, kind: "struct", struct: this.structInfo(entry, variant) };
    if (entry.as === "union") return { expr: entry.sym, text: name, kind: "union", union: name };
    if (entry.as === "enum") {
      const shape = this.enumOf(entry);
      return { expr: entry.sym, text: name, kind: "enum", scalar: shape.base === "string" ? "string" : shape.base === "integer" ? "int64" : "float64", values: shape.values };
    }
    // An alias keeps the name and behaves like its target in field rules.
    const target = this.aliasTarget(entry, variant);
    return { ...target, expr: entry.sym, text: name };
  }

  private aliasTarget(entry: Entry, variant: TypeVariant): GoType {
    const key = entry.sym.id;
    const known = this.aliasKinds.get(key);
    if (known) return known;
    // A cycle made only of aliases has no Go spelling: it ends in any.
    if (this.resolving.has(key)) return ANY;
    this.resolving.add(key);
    const target = this.inline(entry.decl, variant);
    this.resolving.delete(key);
    this.aliasKinds.set(key, target);
    return target;
  }

  private inline(decl: TypeDecl, variant: TypeVariant): GoType {
    const shape = decl.shape;
    switch (shape.kind) {
      case "object": {
        const values = typeof shape.extra === "object" ? this.typeOf(shape.extra.values, variant) : ANY;
        return this.mapOf(values);
      }
      case "map": return this.mapOf(this.typeOf(shape.values, variant));
      case "array": return this.sliceOf(this.typeOf(shape.items, variant));
      case "tuple": return this.sliceOf(ANY);
      case "enum": return { ...scalarType(shape.base === "string" ? "string" : shape.base === "integer" ? "int64" : "float64"), values: shape.values };
      case "union": {
        const live = liveVariants(unionMembers(this.kit.ctx.graph, decl.id), this.kit);
        const strings = this.stringUnion(decl);
        if (strings) return { ...scalarType("string"), values: strings };
        return live.length === 1 ? this.typeOf(live[0]!, variant) : ANY;
      }
      case "scalar": return this.typeOf({ scalar: shape.scalar, nullable: false, origin: decl.pointer }, variant);
      case "alias": return this.typeOf(shape.target, variant);
    }
  }

  sliceOf(elem: GoType): GoType {
    return { expr: code`[]${elem.expr}`, text: `[]${elem.text}`, kind: "slice", elem };
  }

  mapOf(values: GoType): GoType {
    return { expr: code`map[string]${values.expr}`, text: `map[string]${values.text}`, kind: "map", elem: values };
  }

  /** A field's spelled type and its omit option, from the table at the top of this file. */
  fieldType(type: GoType, required: boolean, nullable: boolean, cyclePointer = false): { expr: Part; text: string; omit: "" | "omitempty" | "omitzero"; wrap: "none" | "pointer" | "opt" } {
    if (type.kind === "slice" || type.kind === "map") {
      if (required) return { expr: type.expr, text: type.text, omit: "", wrap: "none" };
      if (nullable) return { expr: code`${this.opt}[${type.expr}]`, text: `Opt[${type.text}]`, omit: "omitzero", wrap: "opt" };
      return { expr: type.expr, text: type.text, omit: "omitzero", wrap: "none" };
    }
    if (type.kind === "any" || type.kind === "union") return { expr: type.expr, text: type.text, omit: required ? "" : type.kind === "any" ? "omitempty" : "omitzero", wrap: "none" };
    if (required && !nullable) {
      return cyclePointer ? { expr: code`*${type.expr}`, text: `*${type.text}`, omit: "", wrap: "pointer" } : { expr: type.expr, text: type.text, omit: "", wrap: "none" };
    }
    if (required) return { expr: code`*${type.expr}`, text: `*${type.text}`, omit: "", wrap: "pointer" };
    if (!nullable) return { expr: code`*${type.expr}`, text: `*${type.text}`, omit: "omitempty", wrap: "pointer" };
    return { expr: code`${this.opt}[${type.expr}]`, text: `Opt[${type.text}]`, omit: "omitzero", wrap: "opt" };
  }

  /** The members of a struct entry as spelled in `variant` (readOnly members leave the input variant, writeOnly the output). */
  private structInfo(entry: Entry, variant: TypeVariant): GoStructInfo {
    const key = entry.sym.id;
    const known = this.structs.get(key);
    if (known) return known;
    const info: GoStructInfo = { name: entry.sym.name, members: [] };
    this.structs.set(key, info);
    const shape = entry.decl.shape as Extract<TypeDecl["shape"], { kind: "object" }>;
    const own = entry.emitted.variant;
    const split = this.kit.ctx.types.types.get(`${entry.emitted.id}|input`) !== this.kit.ctx.types.types.get(`${entry.emitted.id}|output`);
    const used = new Set<string>([EXTRA_FIELDS, "MarshalJSON"]);
    for (const field of shape.fields) {
      if (!goTagName(field.wire)) continue;
      if (split && own === "input" && field.access === "readOnly") continue;
      if (split && own === "output" && field.access === "writeOnly") continue;
      const base = PROFILE.spell(words(field.wire), "field") || "Field";
      let name = base;
      for (let n = 2; used.has(name); n += 1) name = `${base}${n}`;
      used.add(name);
      info.members.push({ wire: field.wire, name, type: this.typeOf(field.type, own), required: field.required, nullable: this.nullable(field.type) });
    }
    void variant;
    return info;
  }

  /** Each declared struct's name and the wire members its schema declares that a struct tag can carry. */
  declaredMembers(): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const entry of this.entries.values()) {
      if (entry.as !== "struct" || entry.decl.shape.kind !== "object") continue;
      out[entry.sym.name] = entry.decl.shape.fields.filter((field) => goTagName(field.wire)).map((field) => field.wire);
    }
    return out;
  }

  /** The variants of every declared union by its name, once the models are emitted: what the examples spell a union value with. */
  unionVariants(): ReadonlyMap<string, readonly GoUnionVariant[]> {
    return this.unions;
  }

  /** The declared struct a type names, if any. */
  structOf(type: GoType): GoStructInfo | undefined {
    return type.struct;
  }

  /** One models_<group>.go per plan module (split when long). */
  emitModels(): SourceFile[] {
    const out: SourceFile[] = [];
    for (const [file, entries] of this.files) {
      const source = new SourceFile({ path: `${GO_ROOT}/${file}.go`, module: rootModule(file), writer: this.kit.writer, pkg: this.kit.pkg });
      entries.forEach((entry, position) => {
        source.declare(entry.sym, [position ? "\n\n" : "", this.declaration(entry)]);
      });
      out.push(source);
    }
    return out;
  }

  private typeDoc(entry: Entry, what: string): DocBlock {
    const decl = entry.decl;
    const authored = decl.hint.authored;
    const summary = `${entry.sym.name} is ${what}${authored ? ` (the ${authored} schema of the API description)` : ""}.`;
    const description = docOf(decl);
    return {
      summary,
      ...(description ? { description } : {}),
      ...(decl.deprecated ? { deprecated: plainProse(decl.deprecated.message) || true } : {}),
    };
  }

  private declaration(entry: Entry): Code {
    switch (entry.as) {
      case "struct": return this.structDecl(entry);
      case "enum": return this.enumDecl(entry);
      case "union": return this.unionDecl(entry);
      case "sameAs": {
        const target = this.entries.get(`${entry.emitted.aliasOf!}|${entry.emitted.variant}`)!;
        return lines([this.kit.writer.doc({ summary: `${entry.sym.name} is the same type as ${target.sym.name}: the API description declares the same shape at both places.` }), code`type ${entry.sym.name} = ${target.sym}`]);
      }
      case "alias": {
        const target = this.aliasTarget(entry, entry.emitted.variant);
        return lines([this.kit.writer.doc(this.typeDoc(entry, "a named spelling of " + target.text)), code`type ${entry.sym.name} = ${target.expr}`]);
      }
    }
  }

  private structDecl(entry: Entry): Code {
    const info = this.structInfo(entry, entry.emitted.variant);
    const shape = entry.decl.shape as Extract<TypeDecl["shape"], { kind: "object" }>;
    const docs = new Map(shape.fields.map((field) => [field.wire, field] as const));
    const fields: GoStructField[] = info.members.map((member) => {
      const field = docs.get(member.wire)!;
      const cycle = member.type.kind === "struct" && isTypeRef(field.type) && this.kit.ctx.index.recursive(field.type.id);
      const spelled = this.fieldType(member.type, member.required, member.nullable, cycle);
      // A bare "-" tells encoding/json to skip the field; "-," names it "-".
      const tagName = spelled.omit ? `${member.wire},${spelled.omit}` : member.wire === "-" ? "-," : member.wire;
      const text = plainProse(field.doc?.description || field.doc?.summary) || undefined;
      const doc: DocBlock = {
        ...(text ? { summary: text } : {}),
        ...(field.deprecated ? { deprecated: plainProse(field.deprecated.message) || true } : {}),
      };
      return { name: member.name, type: spelled.expr, tag: `json:"${tagName}"`, ...(text || field.deprecated ? { doc } : {}) };
    });
    fields.push({ name: EXTRA_FIELDS, type: code`map[string]${STD.rawMessage}`, tag: `json:"-"`, doc: { summary: "ExtraFields holds the members the API description does not declare, as the server sent them." } });
    const skipped = shape.fields.filter((field) => !goTagName(field.wire)).map((field) => field.wire);
    const doc = this.typeDoc(entry, entry.decl.origin === "component" ? "an object" : "an object the API description declares inline");
    const note = skipped.length ? `${skipped.map((wire) => JSON.stringify(wire)).join(", ")} ${skipped.length === 1 ? "is a member name" : "are member names"} a Go struct tag cannot carry: ${skipped.length === 1 ? "it rides" : "they ride"} in ExtraFields.` : undefined;
    const full: DocBlock = { ...doc, ...(note ? { description: [doc.description, note].filter(Boolean).join("\n\n") } : {}) };
    // The runtime decoder fills ExtraFields; the encoder writes them back, so an undeclared member survives a round trip.
    const marshal = code`// MarshalJSON implements json.Marshaler and writes ExtraFields back.\nfunc (v ${entry.sym.name}) MarshalJSON() ([]byte, error) {\n\ttype plain ${entry.sym.name}\n\treturn ${rt("MarshalObject")}(plain(v), v.${EXTRA_FIELDS})\n}`;
    return lines([this.kit.writer.doc(full), goStruct(entry.sym.name, fields), "", marshal]);
  }

  private enumDecl(entry: Entry): Code {
    const shape = this.enumOf(entry);
    const base = shape.base === "string" ? "string" : shape.base === "integer" ? "int64" : "float64";
    const name = entry.sym.name;
    const module = rootModule(entry.file);
    const doc = this.typeDoc(entry, "one of the values the API description lists");
    const opened: DocBlock = { ...doc, description: [doc.description, "A value this SDK does not list still decodes; compare it with the constants."].filter(Boolean).join("\n\n") };
    const constants = shape.values.map((value) => {
      const constant = this.kit.scope.derive(`${name}${PROFILE.spell(words(String(value)), "type") || "Empty"}`, module, "value", `${name} value ${String(value)}`);
      return { name: constant.name, value: typeof value === "string" ? this.kit.writer.string(value) : String(value) };
    });
    const values = this.kit.scope.derive(`${name}Values`, module, "value", `${name} values`);
    const parts: Part[] = [this.kit.writer.doc(opened), "\n", `type ${name} ${base}`];
    if (constants.length) parts.push("\n\n", `// Values of ${name}.`, "\n", goConstBlock(name, constants));
    parts.push(
      "\n\n",
      `// ${values.name} returns every ${name} the API description lists.`,
      "\n",
      `func ${values.name}() []${name} {\n\treturn []${name}{${constants.map((constant) => constant.name).join(", ")}}\n}`,
    );
    return code`${parts}`;
  }

  private unionDecl(entry: Entry): Code {
    const shape = entry.decl.shape as Extract<TypeDecl["shape"], { kind: "union" }>;
    const name = entry.sym.name;
    const module = rootModule(entry.file);
    const variant = entry.emitted.variant;
    const accessors = new Set<string>();
    const variants = liveVariants(unionMembers(this.kit.ctx.graph, entry.decl.id), this.kit).map((use) => {
      const type = this.typeOf(use, variant);
      const base = `As${accessorName(type)}`;
      let accessor = base;
      for (let n = 2; accessors.has(accessor); n += 1) accessor = `${base}${n}`;
      accessors.add(accessor);
      const from = this.kit.scope.derive(`${name}From${accessor.slice(2)}`, module, "value", `${name} constructor ${accessor}`);
      return { type, accessor, from: from.name };
    });
    this.unions.set(name, variants.map((item) => ({ type: item.type, from: item.from })));
    const raw = rt("RawUnion", "type");
    const decode = rt("DecodeJSON", "value");
    const doc = this.typeDoc(entry, "one of several shapes");
    const full: DocBlock = {
      ...doc,
      description: [doc.description, `It holds one of: ${variants.map((item) => item.type.text).join(", ")}. Read it with ${variants.map((item) => item.accessor).join(", ")}; the JSON is kept as sent, so a shape this SDK does not know is not an error.`].filter(Boolean).join("\n\n"),
    };
    const parts: Part[] = [
      this.kit.writer.doc(full), "\n",
      code`type ${name} struct {\n\traw ${raw}\n}`, "\n\n",
      `// MarshalJSON implements json.Marshaler.\nfunc (v ${name}) MarshalJSON() ([]byte, error) {\n\treturn v.raw.Marshal()\n}`, "\n\n",
      `// UnmarshalJSON implements json.Unmarshaler.\nfunc (v *${name}) UnmarshalJSON(data []byte) error {\n\treturn v.raw.Unmarshal(data)\n}`, "\n\n",
      `// IsZero reports an absent value. The omitzero tag reads it.\nfunc (v ${name}) IsZero() bool {\n\treturn v.raw.Raw() == nil\n}`, "\n\n",
      code`// RawJSON returns the value as the server sent it.\nfunc (v ${name}) RawJSON() ${STD.rawMessage} {\n\treturn v.raw.Raw()\n}`,
    ];
    const property = shape.discriminator?.property;
    if (property) {
      parts.push("\n\n", `// Discriminator returns the ${JSON.stringify(property)} member that names the variant.\nfunc (v ${name}) Discriminator() string {\n\treturn v.raw.Discriminator(${this.kit.writer.string(property)})\n}`);
    }
    for (const item of variants) {
      parts.push(
        "\n\n",
        code`// ${item.accessor} decodes the value as ${item.type.text}.\nfunc (v ${name}) ${item.accessor}() (${item.type.expr}, error) {\n\tvar out ${item.type.expr}\n\terr := ${decode}(v.raw.Raw(), &out)\n\treturn out, err\n}`,
        "\n\n",
        code`// ${item.from} wraps a ${item.type.text} as a ${name}.\nfunc ${item.from}(value ${item.type.expr}) (${name}, error) {\n\tvar out ${name}\n\tdata, err := ${STD.marshal}(value)\n\tif err == nil {\n\t\terr = out.raw.Unmarshal(data)\n\t}\n\treturn out, err\n}`,
      );
    }
    return code`${parts}`;
  }

  /** The declared names, in declaration order, for bind's type account. */
  declared(): readonly { id: TypeId; name: string }[] {
    return [...this.entries.values()].map((entry) => ({ id: entry.emitted.id, name: entry.sym.name }));
  }

  /** Model lines are counted by the caller from the rendered files; this lists the files. */
  fileNames(): readonly string[] {
    return [...this.files.keys()].map((file) => `${GO_ROOT}/${file}.go`);
  }
}

function accessorName(type: GoType): string {
  switch (type.kind) {
    case "struct": case "enum": case "union": return type.text;
    case "scalar": return { string: "String", int64: "Int64", float64: "Float64", bool: "Bool" }[type.scalar!];
    case "slice": return "List";
    case "map": return "Map";
    case "file": return "File";
    case "any": return "Value";
  }
}

/** A comma list of parts, for callers that build Go argument lists. */
export function commaList(items: readonly Part[]): Code {
  return join(items, ", ");
}
