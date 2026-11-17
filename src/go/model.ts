/**
 * Schemas to Go types. The rule this file holds: a response decoded into the
 * generated types and encoded again is the same JSON the server sent. That is
 * what lets `lockstep check` compare a typed Go SDK against HTTP, and it is
 * what a Go caller needs to read, edit and send a record back.
 *
 *   required, not nullable  T            always encoded
 *   required, nullable      *T           nil encodes null
 *   optional, not nullable  *T           omitempty: nil is left out
 *   optional, nullable      Nullable[T]  omitzero: absent, null or a value
 *   slices, maps, raw JSON  T            omitzero when optional: nil is absent, [] stays []
 *
 * Every struct keeps the members it does not declare in ExtraFields and
 * writes them back, so a field the API added later survives a round trip.
 * A declared member whose name a struct tag cannot carry ("a,b", a quote, a
 * backslash, a backtick) rides there too, never in a raw tag.
 */

import type { ApiIR, Schema } from "../ir.js";
import { schemaNullable } from "../ir.js";
import { GoNames, goDoc, goExported, goLocal, goString, goTag, goTagName, sanitizeDoc } from "./names.js";

export type GoKind = "struct" | "enum" | "union" | "scalar" | "slice" | "map" | "raw";
export type GoScalar = "string" | "int64" | "float64" | "bool";

export interface GoType {
  expr: string;
  kind: GoKind;
  scalar?: GoScalar;
  elem?: GoType;
}

interface FieldEdge {
  parent: string;
  child: string;
  field: string;
}

interface StructDecl {
  kind: "struct";
  name: string;
  doc: string[];
  known?: string;
  /** Every member the schema declares, read from the schema and not from the
   *  fields below, so the check harness can tell a member the struct forgot
   *  from one the API added later. */
  declared: string[];
  fields: {
    name: string;
    wire: string;
    type: GoType;
    required: boolean;
    nullable: boolean;
    doc: string[];
  }[];
}

interface EnumDecl {
  kind: "enum";
  name: string;
  doc: string[];
  values: string[];
  constants: { name: string; value: string }[];
  valuesFunc: string;
}

interface UnionDecl {
  kind: "union";
  name: string;
  doc: string[];
  variants: { accessor: string; from: string; type: GoType }[];
  known?: string;
  discriminator?: string;
}

interface AliasDecl {
  kind: "alias";
  name: string;
  doc: string[];
  target: string;
}

type Decl = StructDecl | EnumDecl | UnionDecl | AliasDecl;

const RAW: GoType = { expr: "json.RawMessage", kind: "raw" };
const STRUCT_RESERVED = new Set(["ExtraFields", "MarshalJSON", "UnmarshalJSON", "IsZero", "RawJSON"]);

export class GoModels {
  private readonly decls: Decl[] = [];
  private readonly named = new Map<string, GoType>();
  private readonly inline = new Map<Schema, GoType>();
  private readonly enums = new Map<string, GoType>();
  private readonly pointerFields = new Set<string>();
  private readonly building = new Set<string>();

  private readonly allocated = new Map<string, string>();
  private readonly declared = new Set<string>();

  constructor(
    private readonly api: ApiIR,
    private readonly names: GoNames,
  ) {
    const order = Object.keys(api.schemas);
    for (const name of order) this.allocated.set(name, this.names.take(goExported(name, "Schema"), "Model"));
    // Structs, enums and unions get their Go type before any body is built, so a
    // ref to a schema declared later in the document resolves.
    for (const name of order) {
      const schema = api.schemas[name]!;
      const goName = this.allocated.get(name)!;
      if (schema.kind === "object" && Object.keys(schema.properties).length) this.named.set(name, { expr: goName, kind: "struct" });
      else if (schema.kind === "string" && schema.enum?.length) this.named.set(name, { expr: goName, kind: "enum", scalar: "string" });
      else if (schema.kind === "union" && liveVariants(schema).length > 1) this.named.set(name, { expr: goName, kind: "union" });
    }
    for (const name of order) this.declareNamed(name);
    this.breakValueCycles();
  }

  /** The Go type for a schema met at `context` (a Go name prefix for inline types). */
  typeOf(schema: Schema, context: string): GoType {
    if (schema.kind === "ref") {
      if (!this.api.schemas[schema.name]) return RAW;
      if (!this.declared.has(schema.name)) this.declareNamed(schema.name);
      return this.named.get(schema.name) ?? RAW;
    }
    if (schema.kind === "any") return RAW;
    if (schema.kind === "string") {
      if (schema.enum?.length) return this.enumType(schema.enum, context);
      return { expr: "string", kind: "scalar", scalar: "string" };
    }
    if (schema.kind === "integer") return { expr: "int64", kind: "scalar", scalar: "int64" };
    if (schema.kind === "number") return { expr: "float64", kind: "scalar", scalar: "float64" };
    if (schema.kind === "boolean") return { expr: "bool", kind: "scalar", scalar: "bool" };
    if (schema.kind === "array") {
      const elem = this.typeOf(schema.items, `${context}Item`);
      return { expr: `[]${elem.expr}`, kind: "slice", elem };
    }
    if (schema.kind === "object") {
      // The parser inlines a $ref and stamps the component name on the copy.
      if (schema.name && this.api.schemas[schema.name] && this.api.schemas[schema.name] !== schema) {
        return this.typeOf({ kind: "ref", name: schema.name }, context);
      }
      if (!Object.keys(schema.properties).length) return { expr: "map[string]any", kind: "map" };
      const known = this.inline.get(schema);
      if (known) return known;
      const name = this.names.take(context, "Object");
      const type: GoType = { expr: name, kind: "struct" };
      this.inline.set(schema, type);
      this.declareStruct(name, schema, [`// ${name} is an object the API description declares inline.`]);
      return type;
    }
    const variants = liveVariants(schema);
    if (variants.length === 1) return this.typeOf(variants[0]!, context);
    const known = this.inline.get(schema);
    if (known) return known;
    const name = this.names.take(context, "Union");
    const type: GoType = { expr: name, kind: "union" };
    this.inline.set(schema, type);
    this.declareUnion(name, schema, [`// ${name} holds one of several shapes the API description allows.`]);
    return type;
  }

  /** Field type expression and the omit option, from the table at the top of this file. */
  fieldType(type: GoType, required: boolean, nullable: boolean, pointerForCycle = false): { expr: string; omit: "" | "omitempty" | "omitzero" } {
    if (type.kind === "slice" || type.kind === "map") {
      if (required) return { expr: type.expr, omit: "" };
      return nullable ? { expr: `Nullable[${type.expr}]`, omit: "omitzero" } : { expr: type.expr, omit: "omitzero" };
    }
    if (type.kind === "raw" || type.kind === "union") return { expr: type.expr, omit: required ? "" : "omitzero" };
    if (required && !nullable) return pointerForCycle ? { expr: `*${type.expr}`, omit: "" } : { expr: type.expr, omit: "" };
    if (required) return { expr: `*${type.expr}`, omit: "" };
    if (!nullable) return { expr: `*${type.expr}`, omit: "omitempty" };
    return { expr: `Nullable[${type.expr}]`, omit: "omitzero" };
  }

  /** True when the schema admits JSON null, through a ref too. */
  nullable(schema: Schema): boolean {
    if (schemaNullable(schema)) return true;
    if (schema.kind === "ref") {
      const target = this.api.schemas[schema.name];
      return target ? schemaNullable(target) : false;
    }
    return false;
  }

  /** The resolved schema behind refs, for callers that need the shape. */
  resolve(schema: Schema): Schema {
    let current = schema;
    const seen = new Set<string>();
    while (current.kind === "ref" && !seen.has(current.name)) {
      seen.add(current.name);
      const next = this.api.schemas[current.name];
      if (!next) return { kind: "any" };
      current = next;
    }
    return current;
  }

  /** Go struct name to the JSON members its schema declares, for the check
   *  harness: one of them found in ExtraFields is a member the struct lost. */
  declaredMembers(): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const decl of this.decls) if (decl.kind === "struct") out[decl.name] = [...decl.declared];
    return out;
  }

  /** Every declared struct with its fields, for examples and the harness. */
  structFields(name: string): StructDecl["fields"] | undefined {
    const decl = this.decls.find((item) => item.kind === "struct" && item.name === name);
    return decl?.kind === "struct" ? decl.fields : undefined;
  }

  private declareNamed(schemaName: string): void {
    if (this.declared.has(schemaName)) return;
    this.declared.add(schemaName);
    const schema = this.api.schemas[schemaName]!;
    const goName = this.allocated.get(schemaName)!;
    const doc = [`// ${goName} is the ${schemaName} schema of the API description.`];
    const preset = this.named.get(schemaName);
    if (preset?.kind === "struct" && schema.kind === "object") {
      this.inline.set(schema, preset);
      this.declareStruct(goName, schema, doc);
      return;
    }
    if (preset?.kind === "enum" && schema.kind === "string" && schema.enum) {
      const key = enumKey(schema.enum);
      if (!this.enums.has(key)) this.enums.set(key, preset);
      this.pushEnum(goName, doc, schema.enum);
      return;
    }
    if (preset?.kind === "union" && schema.kind === "union") {
      this.inline.set(schema, preset);
      this.declareUnion(goName, schema, doc);
      return;
    }
    // A primitive, array, free-form object or ref: an alias keeps the spec name
    // visible without inventing a conversion the caller has to write. A ref
    // cycle made only of aliases has no Go spelling, so it ends in raw JSON.
    this.named.set(schemaName, { ...RAW, expr: goName });
    this.building.add(schemaName);
    const target = this.typeOf(schema, goName);
    this.building.delete(schemaName);
    const resolved = target.expr === goName ? RAW : target;
    this.named.set(schemaName, { ...resolved, expr: goName });
    this.decls.push({ kind: "alias", name: goName, doc, target: resolved.expr });
  }

  private pushEnum(name: string, doc: string[], values: string[]): void {
    const used = new Set<string>();
    const constants = values.map((value) => {
      let constant = `${name}${goExported(value, "Empty")}`;
      if (used.has(constant)) {
        let n = 2;
        while (used.has(`${constant}${n}`)) n += 1;
        constant = `${constant}${n}`;
      }
      used.add(constant);
      return { name: this.names.take(constant, "Value"), value };
    });
    this.decls.push({ kind: "enum", name, doc, values: [...values], constants, valuesFunc: this.names.take(`${name}Values`) });
  }

  private enumType(values: string[], context: string): GoType {
    const key = enumKey(values);
    const known = this.enums.get(key);
    if (known) return known;
    const name = this.names.take(context, "Enum");
    const type: GoType = { expr: name, kind: "enum", scalar: "string" };
    this.enums.set(key, type);
    this.pushEnum(name, [`// ${name} is one of the values the API description lists.`], values);
    return type;
  }

  private declareStruct(name: string, schema: Extract<Schema, { kind: "object" }>, doc: string[]): void {
    const untyped = Object.keys(schema.properties).filter((wire) => !goTagName(wire));
    if (untyped.length) {
      doc = [...doc, "//", `// ${untyped.map(goString).join(", ")} ${untyped.length === 1 ? "is a member name" : "are member names"} a Go struct tag cannot carry. ${untyped.length === 1 ? "It rides" : "They ride"} in ExtraFields.`];
    }
    const decl: StructDecl = { kind: "struct", name, doc, declared: Object.keys(schema.properties).filter(goTagName), fields: [], known: this.names.take(`${goLocal(name)}Fields`) };
    this.decls.push(decl);
    const used = new Set(STRUCT_RESERVED);
    for (const [wire, propSchema] of Object.entries(schema.properties)) {
      if (!goTagName(wire)) continue;
      let field = goExported(wire, "Field");
      if (used.has(field)) {
        let n = 2;
        while (used.has(`${field}${n}`)) n += 1;
        field = `${field}${n}`;
      }
      used.add(field);
      const type = this.typeOf(propSchema, `${name}${goExported(wire, "Field")}`);
      const description = schema.descriptions?.[wire];
      decl.fields.push({
        name: field,
        wire,
        type,
        required: schema.required.includes(wire),
        nullable: this.nullable(propSchema),
        doc: description ? goDoc(field, description, "is documented by the API description.", "\t") : [],
      });
    }
  }

  private declareUnion(name: string, schema: Extract<Schema, { kind: "union" }>, doc: string[]): void {
    const decl: UnionDecl = { kind: "union", name, doc, variants: [], ...(schema.discriminator ? { discriminator: schema.discriminator.property } : {}) };
    this.decls.push(decl);
    const used = new Set<string>();
    schema.variants.forEach((variant, index) => {
      if (!liveVariants({ ...schema, variants: [variant] }).length) return;
      const type = this.typeOf(variant, `${name}Variant${index + 1}`);
      let accessor = `As${accessorName(type)}`;
      if (used.has(accessor)) accessor = `${accessor}${index + 1}`;
      used.add(accessor);
      decl.variants.push({ accessor, type, from: this.names.take(`${name}From${accessor.slice(2)}`) });
    });
  }

  /** A required struct field of a struct that contains it again by value cannot
   *  compile. Those fields become pointers; everything else stays a value. */
  private breakValueCycles(): void {
    const edges: FieldEdge[] = [];
    for (const decl of this.decls) {
      if (decl.kind !== "struct") continue;
      for (const field of decl.fields) {
        if (field.type.kind === "struct" && field.required && !field.nullable) {
          edges.push({ parent: decl.name, child: field.type.expr, field: field.name });
        }
      }
    }
    const active = new Set(edges);
    const reaches = (from: string, to: string): boolean => {
      const stack = [from];
      const seen = new Set<string>();
      while (stack.length) {
        const node = stack.pop()!;
        if (node === to) return true;
        if (seen.has(node)) continue;
        seen.add(node);
        for (const edge of active) if (edge.parent === node) stack.push(edge.child);
      }
      return false;
    };
    for (const edge of edges) {
      if (reaches(edge.child, edge.parent)) {
        active.delete(edge);
        this.pointerFields.add(`${edge.parent}.${edge.field}`);
      }
    }
  }

  /** models.go */
  render(pkg: string, header: string): string {
    const blocks = this.decls.map((decl) => this.renderDecl(decl));
    const needsJson = this.decls.some((decl) => decl.kind === "struct" || decl.kind === "union")
      || this.decls.some((decl) => decl.kind === "alias" && decl.target.includes("json."))
      || this.decls.some((decl) => decl.kind === "struct" && decl.fields.some((field) => field.type.expr.includes("json.")));
    const imports = needsJson ? `import "encoding/json"\n\n` : "";
    const body = blocks.length ? `\n\n${imports}${blocks.join("\n\n")}` : "";
    return `${header}\n\npackage ${pkg}${body}\n`;
  }

  private renderDecl(decl: Decl): string {
    if (decl.kind === "alias") return [...decl.doc, `type ${decl.name} = ${decl.target}`].join("\n");
    if (decl.kind === "enum") return renderEnum(decl);
    if (decl.kind === "union") return renderUnion(decl);
    const lines = [...decl.doc, `type ${decl.name} struct {`];
    for (const field of decl.fields) {
      const cycle = this.pointerFields.has(`${decl.name}.${field.name}`);
      const { expr, omit } = this.fieldType(field.type, field.required, field.nullable, cycle);
      lines.push(...field.doc);
      // A bare "-" tells encoding/json to skip the field; "-," names it "-".
      const tagName = omit ? `${field.wire},${omit}` : field.wire === "-" ? "-," : field.wire;
      lines.push(`\t${field.name} ${expr} ${goTag(`json:${goString(tagName)}`)}`);
    }
    lines.push(
      "",
      "\t// ExtraFields holds members the API description does not declare. They",
      "\t// are kept on decode and written back on encode.",
      `\tExtraFields map[string]json.RawMessage ${goTag('json:"-"')}`,
      "}",
    );
    const known = decl.known!;
    const set = decl.fields.map((field) => `${goString(field.wire)}: {}`).join(", ");
    lines.push(
      "",
      `var ${known} = map[string]struct{}{${set}}`,
      "",
      "// UnmarshalJSON implements json.Unmarshaler and keeps undeclared members.",
      `func (v *${decl.name}) UnmarshalJSON(data []byte) error {`,
      `\ttype plain ${decl.name}`,
      "\tvar p plain",
      `\textra, err := unmarshalObject(data, &p, ${known})`,
      "\tif err != nil {",
      "\t\treturn err",
      "\t}",
      `\t*v = ${decl.name}(p)`,
      "\tv.ExtraFields = extra",
      "\treturn nil",
      "}",
      "",
      "// MarshalJSON implements json.Marshaler and writes ExtraFields back.",
      `func (v ${decl.name}) MarshalJSON() ([]byte, error) {`,
      `\ttype plain ${decl.name}`,
      "\treturn marshalObject(plain(v), v.ExtraFields)",
      "}",
    );
    return lines.join("\n");
  }
}

function liveVariants(schema: Extract<Schema, { kind: "union" }>): Schema[] {
  return schema.variants.filter((variant) => !(variant.kind === "object" && !Object.keys(variant.properties).length && variant.nullable));
}

function enumKey(values: string[]): string {
  return JSON.stringify([...values].sort());
}

function accessorName(type: GoType): string {
  if (type.kind === "struct" || type.kind === "enum" || type.kind === "union") return type.expr;
  if (type.kind === "scalar") return { string: "String", int64: "Int64", float64: "Float64", bool: "Bool" }[type.scalar!];
  if (type.kind === "slice") return "List";
  if (type.kind === "map") return "Map";
  return type.expr === "json.RawMessage" ? "Raw" : goExported(type.expr);
}

function renderEnum(decl: EnumDecl): string {
  const width = Math.max(...decl.constants.map((item) => item.name.length));
  return [
    ...decl.doc,
    "//",
    `// A value this SDK does not know still decodes; compare against the constants.`,
    `type ${decl.name} string`,
    "",
    `// Values of ${decl.name}.`,
    "const (",
    ...decl.constants.map((item) => `\t${item.name.padEnd(width)} ${decl.name} = ${goString(item.value)}`),
    ")",
    "",
    `// ${decl.valuesFunc} returns every ${decl.name} the API description lists.`,
    `func ${decl.valuesFunc}() []${decl.name} {`,
    `\treturn []${decl.name}{${decl.constants.map((item) => item.name).join(", ")}}`,
    "}",
  ].join("\n");
}

function renderUnion(decl: UnionDecl): string {
  const names = decl.variants.map((variant) => variant.type.expr).join(", ");
  const lines = [
    ...decl.doc,
    "//",
    `// It holds one of: ${names}. Read it with ${decl.variants.map((variant) => variant.accessor).join(", ")}.`,
    `// The raw JSON is kept as sent, so a shape this SDK does not know is not an error.`,
    `type ${decl.name} struct {`,
    "\tu rawUnion",
    "}",
    "",
    "// MarshalJSON implements json.Marshaler.",
    `func (v ${decl.name}) MarshalJSON() ([]byte, error) {`,
    "\treturn v.u.marshal()",
    "}",
    "",
    "// UnmarshalJSON implements json.Unmarshaler.",
    `func (v *${decl.name}) UnmarshalJSON(data []byte) error {`,
    "\treturn v.u.unmarshal(data)",
    "}",
    "",
    "// IsZero reports an absent value. The omitzero tag reads it.",
    `func (v ${decl.name}) IsZero() bool {`,
    "\treturn v.u.raw == nil",
    "}",
    "",
    "// RawJSON returns the value as the server sent it.",
    `func (v ${decl.name}) RawJSON() json.RawMessage {`,
    "\treturn v.u.raw",
    "}",
  ];
  if (decl.discriminator) {
    lines.push(
      "",
      `// Discriminator returns the ${goString(decl.discriminator)} member that names the variant.`,
      `func (v ${decl.name}) Discriminator() string {`,
      `\treturn v.u.discriminator(${goString(decl.discriminator)})`,
      "}",
    );
  }
  for (const variant of decl.variants) {
    const fromName = variant.from;
    lines.push(
      "",
      `// ${variant.accessor} decodes the value as ${variant.type.expr}.`,
      `func (v ${decl.name}) ${variant.accessor}() (${variant.type.expr}, error) {`,
      `\tvar out ${variant.type.expr}`,
      "\terr := decodeJSON(v.u.raw, &out)",
      "\treturn out, err",
      "}",
      "",
      `// ${fromName} wraps a ${variant.type.expr} as a ${decl.name}.`,
      `func ${fromName}(value ${variant.type.expr}) (${decl.name}, error) {`,
      "\traw, err := json.Marshal(value)",
      `\treturn ${decl.name}{u: rawUnion{raw: raw}}, err`,
      "}",
    );
  }
  return lines.join("\n");
}

export { sanitizeDoc };
