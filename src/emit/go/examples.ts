/**
 * Example calls in Go source (LanguagePack.example and api.md): the model's
 * example values (src/emit/examples.ts) spelled as typed Go literals against
 * the kit's own types. Docs only: an example value that does not fit its Go
 * type (an object where a number belongs) is left out of the literal rather
 * than spelled wrong. Pure.
 */
import { goString } from "../../codegen/writers/go.js";
import { exampleCall } from "../examples.js";
import type { JsonValue } from "../../source/json.js";
import type { GoType } from "./models.js";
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

/** A typed literal of `value`, or undefined when the value does not fit. */
export function goValue(type: GoType, value: JsonValue, pkg: string): string | undefined {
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
      const items = value.map((item) => goValue(type.elem!, item, pkg));
      return items.every((item) => item !== undefined) ? `${qualified(type, pkg)}{${items.join(", ")}}` : undefined;
    }
    case "map": {
      if (typeof value !== "object" || value === null || Array.isArray(value) || !type.elem) return undefined;
      const rows = Object.entries(value).map(([key, item]) => [key, goValue(type.elem!, item, pkg)] as const);
      return rows.every(([, item]) => item !== undefined) ? `${qualified(type, pkg)}{${rows.map(([key, item]) => `${goString(key)}: ${item!}`).join(", ")}}` : undefined;
    }
    case "struct": {
      if (typeof value !== "object" || value === null || Array.isArray(value) || !type.struct) return undefined;
      const fields: string[] = [];
      for (const member of type.struct.members) {
        const item = value[member.wire];
        if (item === undefined) continue;
        const spelled = wrapped(member.type, item, member.required, member.nullable, pkg);
        if (spelled !== undefined) fields.push(`${member.name}: ${spelled}`);
      }
      return `${pkg}.${type.struct.name}{${fields.join(", ")}}`;
    }
    case "any":
      return plainLiteral(value);
    // A multipart file field's text: a file of that text, named after the field by the runtime.
    case "file":
      return typeof value === "string" ? `${pkg}.File{Reader: strings.NewReader(${goString(value)})}` : undefined;
    case "union":
      return undefined;
  }
}

/** A field value with the pointer or Opt wrapper its Go field type has (models.ts fieldType). */
export function wrapped(type: GoType, value: JsonValue, required: boolean, nullable: boolean, pkg: string): string | undefined {
  const collection = type.kind === "slice" || type.kind === "map";
  const plain = type.kind === "any" || type.kind === "union" || (collection && (required || !nullable));
  if (value === null) return nullable && !required && !plain ? `${pkg}.Null[${qualified(type, pkg)}]()` : plain || required ? "nil" : undefined;
  const inner = goValue(type, value, pkg);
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

/** The call of a method's example without what it declares: `client.Orders.Get(ctx, "ord_1")`. */
export function exampleCallSource(method: GoMethod, pkg: string): string {
  const example = exampleCall(method.contract);
  const args = ["ctx"];
  method.pathArgs.forEach((arg, position) => {
    const value = example.path[position];
    args.push(value === undefined ? goString(arg.local) : goValue(arg.type, value, pkg) ?? goString(String(value)));
  });
  if (method.body?.encoding === "bytes") {
    // A raw bytes body is an io.Reader: the example reads its bytes from a string.
    args.push(`strings.NewReader(${goString(typeof example.body === "string" ? example.body : "example.bin")})`);
  } else if (method.body) {
    const value = example.body !== undefined ? goValue(method.body.type, example.body, pkg) : undefined;
    const literal = value ?? zeroValue(method.body.type, pkg);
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
      const spelled = wrapped(field.type, value, field.required, false, pkg);
      if (spelled !== undefined) fields.push(`${field.name}: ${spelled}`);
    }
    args.push(`${method.params.byValue ? "" : "&"}${pkg}.${method.params.sym.name}{${fields.join(", ")}}`);
  }
  return `client.${method.service}.${method.name}(${args.join(", ")})`;
}

/** `order, err := client.Orders.Get(ctx, "ord_1")`. */
export function exampleSource(method: GoMethod, pkg: string): string {
  const call = exampleCallSource(method, pkg);
  if (method.result.kind === "none") return `err := ${call}`;
  const name = method.result.kind === "stream" ? "stream" : method.result.kind === "bytes" ? "body" : "result";
  return `${name}, err := ${call}`;
}
