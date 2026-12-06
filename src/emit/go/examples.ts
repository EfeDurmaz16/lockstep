/**
 * Example calls in Go source (LanguagePack.example, the example programs): the
 * model's example values (src/emit/examples.ts) spelled as typed Go literals
 * against the kit's own types. A union value is built first by its
 * constructor into a variable (GoSpelling), with the variant that takes the
 * whole value. An example value that does not fit its Go type (an object
 * where a number belongs) is left out of the literal rather than spelled
 * wrong. Pure.
 */
import { goString } from "../../codegen/writers/go.js";
import { exampleCall as exampleCallOf } from "../examples.js";
import type { JsonValue } from "../../source/json.js";
import type { GoType, GoUnionVariant } from "./models.js";
import type { GoMethod } from "./resources.js";

function plainLiteral(value: JsonValue): string {
  if (value === null) return "nil";
  if (typeof value === "string") return goString(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `[]any{${value.map(plainLiteral).join(", ")}}`;
  return `map[string]any{${Object.entries(value).map(([key, item]) => `${goString(key)}: ${plainLiteral(item)}`).join(", ")}}`;
}

/** The type as code outside the package (`harbor.Order`, `[]harbor.Order`). */
function qualified(type: GoType, pkg: string): string {
  switch (type.kind) {
    case "struct": case "enum": case "union": return `${pkg}.${type.text}`;
    case "file": return `${pkg}.File`;
    case "slice": return `[]${type.elem ? qualified(type.elem, pkg) : "any"}`;
    case "map": return `map[string]${type.elem ? qualified(type.elem, pkg) : "any"}`;
    case "scalar": return type.scalar ?? "any";
    case "any": return "any";
  }
}

/** A JSON text as a Go string literal: raw (backquoted) when it can be, so the JSON reads as itself. */
function rawJson(value: JsonValue): string {
  const text = JSON.stringify(value);
  return text.includes("`") ? goString(text) : `\`${text}\``;
}

/** The variants of each declared union by its Go name (GoModels.unionVariants). */
export type GoUnions = ReadonlyMap<string, readonly GoUnionVariant[]>;

/** Names a prelude variable may not take: the example function's own names and Go's keywords. */
const TAKEN = new Set(["ctx", "client", "err", "result", "stream", "body", "item", "json", "strings", "any", "nil", "true", "false", "break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough", "for", "func", "go", "goto", "if", "import", "interface", "map", "package", "range", "return", "select", "struct", "switch", "type", "var"]);

/**
 * What one example call needs beside the call: a union value has no literal (its JSON is kept behind a constructor
 * that can fail), so each one is built first, `name, err := <pkg>.<Union>From<Variant>(<value>)`, and the call
 * names the variable. `strict` refuses a struct that would leave out a member the value gives (a union's variants
 * are tried strictly first, so the one chosen carries the whole value).
 */
export class GoSpelling {
  prelude: string[] = [];
  private names: Set<string>;

  constructor(readonly pkg: string, readonly unions: GoUnions = new Map(), readonly strict = false, names: ReadonlySet<string> = new Set([...TAKEN, pkg])) {
    this.names = new Set(names);
  }

  /** A copy to try a spelling on; `adopt` keeps what it built. */
  fork(strict = this.strict): GoSpelling {
    const copy = new GoSpelling(this.pkg, this.unions, strict, this.names);
    copy.prelude = [...this.prelude];
    return copy;
  }

  adopt(trial: GoSpelling): void {
    this.prelude = trial.prelude;
    this.names = new Set(trial.names);
  }

  /** Builds a union value from one variant's literal into a variable of its own and returns the variable. */
  bind(union: string, constructor: string, literal: string): string {
    const base = `${union[0]!.toLowerCase()}${union.slice(1)}`;
    let name = base;
    for (let n = 2; this.names.has(name); n += 1) name = `${base}${n}`;
    this.names.add(name);
    this.prelude.push(`${name}, err := ${this.pkg}.${constructor}(${literal})`, "if err != nil {", "\treturn nil, err", "}");
    return name;
  }

  /** The lines before the call, each without indentation (a nested line keeps its tab). */
  lines(): readonly string[] {
    return this.prelude;
  }
}

function isRecord(value: JsonValue): value is { [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * How well a variant's type takes a value: below 0 it cannot, else the higher the better. A struct takes an object
 * whose every member it declares, with each enum member one it lists; more shared members fit better. An integer
 * prefers int64 to float64; a value any variant takes fits last.
 */
function fit(type: GoType, value: JsonValue): number {
  switch (type.kind) {
    case "scalar":
      if (type.scalar === "string") return typeof value === "string" ? 2 : -1;
      if (type.scalar === "bool") return typeof value === "boolean" ? 2 : -1;
      if (type.scalar === "int64") return typeof value === "number" && Number.isInteger(value) ? 3 : -1;
      return typeof value === "number" ? 2 : -1;
    case "enum":
      return (typeof value === "string" || typeof value === "number") && (!type.values?.length || type.values.includes(value)) ? 3 : -1;
    case "slice": return Array.isArray(value) ? 2 : -1;
    case "map": return isRecord(value) ? 1 : -1;
    case "struct": {
      if (!isRecord(value) || !type.struct) return -1;
      const members = new Map(type.struct.members.map((member) => [member.wire, member] as const));
      // A member the struct does not declare rides in its ExtraFields: it fits, and does not count as shared.
      let shared = 0;
      for (const [key, item] of Object.entries(value)) {
        const member = members.get(key);
        if (!member) continue;
        if (member.type.kind === "enum" && member.type.values?.length && (typeof item === "string" || typeof item === "number") && !member.type.values.includes(item)) return -1;
        shared += 1;
      }
      if (type.struct.members.some((member) => member.required && !(member.wire in value))) return -1;
      return 2 + shared;
    }
    case "union": return 1;
    case "file": return typeof value === "string" ? 1 : -1;
    case "any": return 0;
  }
}

/** A typed literal of `value`, or undefined when the value does not fit. */
export function goValue(type: GoType, value: JsonValue, spelling: GoSpelling): string | undefined {
  const pkg = spelling.pkg;
  switch (type.kind) {
    case "scalar":
      if (type.scalar === "string") return typeof value === "string" ? goString(value) : undefined;
      if (type.scalar === "bool") return typeof value === "boolean" ? String(value) : undefined;
      if (type.scalar === "int64") return typeof value === "number" && Number.isInteger(value) ? String(value) : undefined;
      return typeof value === "number" ? String(value) : undefined;
    case "enum":
      return typeof value === "string" ? goString(value) : typeof value === "number" ? String(value) : undefined;
    case "slice": {
      if (!Array.isArray(value) || !type.elem) return undefined;
      const items = value.map((item) => goValue(type.elem!, item, spelling));
      return items.every((item) => item !== undefined) ? `${qualified(type, pkg)}{${items.join(", ")}}` : undefined;
    }
    case "map": {
      if (typeof value !== "object" || value === null || Array.isArray(value) || !type.elem) return undefined;
      const rows = Object.entries(value).map(([key, item]) => [key, goValue(type.elem!, item, spelling)] as const);
      return rows.every(([, item]) => item !== undefined) ? `${qualified(type, pkg)}{${rows.map(([key, item]) => `${goString(key)}: ${item!}`).join(", ")}}` : undefined;
    }
    case "struct": {
      if (typeof value !== "object" || value === null || Array.isArray(value) || !type.struct) return undefined;
      const members = new Set(type.struct.members.map((member) => member.wire));
      if (spelling.strict && Object.keys(value).some((key) => !members.has(key))) return undefined;
      const fields: string[] = [];
      for (const member of type.struct.members) {
        const item = value[member.wire];
        if (item === undefined) continue;
        const spelled = wrapped(member.type, item, member.required, member.nullable, spelling);
        if (spelled !== undefined) fields.push(`${member.name}: ${spelled}`);
        else if (spelling.strict) return undefined;
      }
      // The members the struct does not declare ride in ExtraFields, as their JSON: the struct's MarshalJSON writes them.
      const extra = Object.entries(value).filter(([key, item]) => !members.has(key) && item !== undefined);
      if (extra.length) fields.push(`ExtraFields: map[string]json.RawMessage{${extra.map(([key, item]) => `${goString(key)}: json.RawMessage(${rawJson(item)})`).join(", ")}}`);
      return `${pkg}.${type.struct.name}{${fields.join(", ")}}`;
    }
    case "any":
      return plainLiteral(value);
    // A multipart file field's text: a file of that text, named after the field by the runtime.
    case "file":
      return typeof value === "string" ? `${pkg}.File{Reader: strings.NewReader(${goString(value)})}` : undefined;
    case "union":
      return unionValue(type, value, spelling);
  }
}

/**
 * A union value: the variant that fits the value best (a strict pass first, so a struct variant carries every member
 * the value gives), built by its constructor into a variable of the prelude. Undefined when no variant spells it.
 */
function unionValue(type: GoType, value: JsonValue, spelling: GoSpelling): string | undefined {
  const variants = type.union === undefined ? undefined : spelling.unions.get(type.union);
  if (!variants?.length || value === null) return undefined;
  const ordered = variants.map((variant, index) => ({ variant, index, score: fit(variant.type, value) })).filter((entry) => entry.score >= 0).sort((a, b) => b.score - a.score || a.index - b.index);
  for (const strict of [true, false]) {
    for (const { variant } of ordered) {
      const trial = spelling.fork(strict);
      const literal = goValue(variant.type, value, trial);
      if (literal === undefined) continue;
      spelling.adopt(trial);
      return spelling.bind(type.text, variant.from, literal);
    }
  }
  return undefined;
}

/** A field value with the pointer or Opt wrapper its Go field type has (models.ts fieldType). */
export function wrapped(type: GoType, value: JsonValue, required: boolean, nullable: boolean, spelling: GoSpelling): string | undefined {
  const pkg = spelling.pkg;
  const collection = type.kind === "slice" || type.kind === "map";
  const plain = type.kind === "any" || type.kind === "union" || (collection && (required || !nullable));
  // A union is a struct holding JSON: it has no nil, and no constructor of a null value.
  if (value === null && type.kind === "union") return undefined;
  if (value === null) return nullable && !required && !plain ? `${pkg}.Null[${qualified(type, pkg)}]()` : plain || required ? "nil" : undefined;
  const inner = goValue(type, value, spelling);
  if (inner === undefined) return undefined;
  if (plain || (required && !nullable)) return inner;
  if (collection) return `${pkg}.Some(${inner})`;
  if (type.kind === "struct") return !required && nullable ? `${pkg}.Some(${inner})` : `&${inner}`;
  const typed = type.kind === "enum" || (type.scalar && type.scalar !== "string" && type.scalar !== "bool") ? `${qualified(type, pkg)}(${inner})` : inner;
  return !required && nullable ? `${pkg}.Some(${typed})` : `${pkg}.Ptr(${typed})`;
}

/** The zero value of a type as a literal. */
function zeroValue(type: GoType, pkg: string): string {
  switch (type.kind) {
    case "struct": case "union": return `${pkg}.${type.text}{}`;
    case "file": return `${pkg}.File{}`;
    case "enum": case "scalar": return type.scalar === "string" ? (type.kind === "enum" ? `${pkg}.${type.text}("")` : `""`) : type.scalar === "bool" ? "false" : "0";
    default: return "nil";
  }
}

/** The call of a method's example without what it declares (`client.Orders.Get(ctx, "ord_1")`), and the lines that build its union values first. */
export function exampleCall(method: GoMethod, pkg: string, unions: GoUnions = new Map()): { prelude: readonly string[]; call: string } {
  const example = exampleCallOf(method.contract);
  const spelling = new GoSpelling(pkg, unions);
  const args = ["ctx"];
  method.pathArgs.forEach((arg, position) => {
    const value = example.path[position];
    args.push(value === undefined ? goString(arg.local) : goValue(arg.type, value, spelling) ?? goString(String(value)));
  });
  if (method.body?.encoding === "bytes") {
    // A raw bytes body is an io.Reader: the example reads its bytes from a string.
    args.push(`strings.NewReader(${goString(typeof example.body === "string" ? example.body : "example.bin")})`);
  } else if (method.body) {
    const value = example.body !== undefined ? goValue(method.body.type, example.body, spelling) : undefined;
    const literal = value ?? zeroValue(method.body.type, pkg);
    // A union body is a variable the prelude built: its address, not a composite literal's.
    const composite = method.body.type.kind === "struct" || method.body.type.kind === "union" || method.body.type.kind === "file";
    // An optional body (a pointer) the example leaves out is nil: the call sends no body, as the other surfaces do.
    if (example.body === undefined && method.body.text.startsWith("*")) args.push("nil");
    else args.push(!method.body.text.startsWith("*") ? literal : composite ? `&${literal}` : `${pkg}.Ptr(${literal})`);
  }
  if (method.params) {
    const fields: string[] = [];
    for (const field of method.params.fields) {
      const value = example.params[`${field.location}:${field.wire}`];
      if (value === undefined) continue;
      const spelled = wrapped(field.type, value, field.required, false, spelling);
      if (spelled !== undefined) fields.push(`${field.name}: ${spelled}`);
    }
    args.push(`${method.params.byValue ? "" : "&"}${pkg}.${method.params.sym.name}{${fields.join(", ")}}`);
  }
  return { prelude: spelling.lines(), call: `client.${method.service}.${method.name}(${args.join(", ")})` };
}

/** `order, err := client.Orders.Get(ctx, "ord_1")`, after the lines that build its union values. */
export function exampleSource(method: GoMethod, pkg: string, unions: GoUnions = new Map()): string {
  const { prelude, call } = exampleCall(method, pkg, unions);
  // err is declared by the prelude when it has lines: a call that declares nothing else assigns it.
  if (method.result.kind === "none") return [...prelude, `err ${prelude.length ? "=" : ":="} ${call}`].join("\n");
  const name = method.result.kind === "stream" ? "stream" : method.result.kind === "bytes" ? "body" : "result";
  return [...prelude, `${name}, err := ${call}`].join("\n");
}
