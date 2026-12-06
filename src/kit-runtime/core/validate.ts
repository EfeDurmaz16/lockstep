/**
 * The call's input checked against its row, the response checked against its documented type, and undocumented
 * fields removed (design-pr7 4.4). Validation is the first step of invoke(): a value that fails here is never sent.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import type { DriftNote, FieldError } from "./result.js";
import type { FieldId, InputRow, OperationRow, TableSource, TypeRow, UseRow } from "./row.js";
import type { SdkCallInput } from "./sdk-bridge.js";
import { isPlainObject, kindOf, refsOfShape, resolveUse, rowRefs, typeLookup, validateValue, valueAt, withValueAt, type TypeLookup, type Violation } from "./shapes.js";

export interface RawArgs { values: Record<FieldId, unknown>; body?: unknown }
export type Surface = "cli" | "mcp";

/** The name a caller knows an input by on a surface: a flag or positional on the CLI, an argument in MCP. */
export function inputLabel(input: InputRow, surface: Surface | undefined): string {
  if (surface === "cli") {
    if (input.flag) return input.flag;
    if (input.position !== undefined) return `<${input.wire}>`;
    return input.in === "body" ? "--data" : `--${input.wire}`;
  }
  // A body field whose MCP argument is the whole body is named by its place in it.
  if (surface === "mcp") return input.in === "body" && input.arg === "body" && input.bodyPath?.length ? `body/${input.bodyPath.join("/")}` : input.arg;
  return input.id;
}

function codeOf(violation: Violation): string {
  const last = violation.schemaPath.split("/").pop() ?? "";
  if (last === "required") return "required";
  if (last === "type" || last === "anyOf" || last === "const") return "type";
  if (last === "enum") return "enum";
  if (last === "pattern") return "pattern";
  if (last === "additionalProperties") return "unknown_field";
  if (["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength", "minItems", "maxItems"].includes(last)) return "range";
  return "invalid";
}

function fieldError(label: string, rest: string, violation: Violation, surface: Surface | undefined): FieldError {
  const sub = rest ? (surface === "cli" ? rest.slice(1).split("/").map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~")).join(".") : rest) : "";
  const path = !sub ? label : surface === "cli" ? (label.startsWith("--") && label !== "--data" ? `${label}.${sub}` : `${label} ${sub}`) : `${label}${rest}`;
  const message = violation.expected === "nothing" ? `${path} is required` : violation.got === "nothing" ? violation.message : `${path} should be ${violation.expected}, got ${violation.got}`;
  return { path, message, code: codeOf(violation) };
}

/** A header value as one line of text (style simple). */
function headerText(value: unknown): string {
  if (Array.isArray(value)) return value.map(String).join(",");
  if (isPlainObject(value)) return Object.entries(value).map(([key, item]) => `${key},${String(item)}`).join(",");
  return String(value);
}

/** True when the body type has a required field, so an absent body is checked as {}. */
function bodyHasRequired(use: UseRow, types: TypeLookup): boolean {
  try {
    const { shape } = resolveUse(use, types);
    return shape.k === "object" && (shape.fields.some((field) => field.required && field.access !== "readOnly") || Boolean(shape.requiredUndeclared?.length));
  } catch {
    return false;
  }
}

/**
 * The raw arguments of one call checked against the row: every required input present, every value of its type, the
 * body built from its field inputs (over `raw.body`, which a field input overrides). An input the row does not have is
 * an error, never dropped. Errors name the input as the surface spells it.
 */
export function validateInput(row: OperationRow, raw: RawArgs, types: TypeLookup, surface?: Surface): { ok: true; input: SdkCallInput } | { ok: false; fields: FieldError[] } {
  const fields: FieldError[] = [];
  const known = new Map(row.inputs.map((input) => [input.id, input] as const));
  for (const id of Object.keys(raw.values)) {
    if (!known.has(id) && raw.values[id] !== undefined) fields.push({ path: id, message: `${id} is not an input of ${row.key}`, code: "unknown_field" });
  }
  const input: SdkCallInput = { path: {}, query: {}, headers: {}, cookies: {} };
  const bodyInputs: InputRow[] = [];
  for (const spec of row.inputs) {
    if (spec.in === "body") {
      bodyInputs.push(spec);
      continue;
    }
    const value = raw.values[spec.id];
    const label = inputLabel(spec, surface);
    if (value === undefined) {
      if (spec.required) fields.push({ path: label, message: `${label} is required`, code: "required" });
      continue;
    }
    for (const violation of validateValue(value, spec.type, types, { direction: "request" })) fields.push(fieldError(label, violation.instancePath, violation, surface));
    if (spec.in === "path") {
      const text = Array.isArray(value) ? value.map(String).join(",") : String(value);
      if (text === "" || text === "." || text === ".." || /^%2e%2e?$/i.test(text) || /^\.%2e$|^%2e\.$/i.test(text)) {
        fields.push({ path: label, message: `${label} cannot be "${text.slice(0, 20)}": it would change the route`, code: "invalid" });
      }
      input.path[spec.wire] = value;
    } else if (spec.in === "query") input.query[spec.wire] = value;
    else if (spec.in === "header") input.headers[spec.wire] = headerText(value);
    else input.cookies[spec.wire] = value;
  }

  if (row.body) {
    const whole = bodyInputs.find((spec) => spec.bodyPath?.length === 0);
    let body: unknown;
    if (row.body.mode === "value" || whole) {
      body = whole && raw.values[whole.id] !== undefined ? raw.values[whole.id] : raw.body;
    } else {
      // A null body is sent as null when the spec's body type allows it (`nullable: true`, as GitHub's re-run takes).
      if (raw.body === null && !validateValue(null, row.body.type, types, { direction: "request", maxViolations: 1 }).length) body = null;
      else if (raw.body !== undefined && !isPlainObject(raw.body)) {
        fields.push({ path: surface === "cli" ? "--data" : surface === "mcp" ? "body" : "body", message: `the body should be a JSON object, got ${kindOf(raw.body)}`, code: "type" });
      }
      const given = bodyInputs.filter((spec) => raw.values[spec.id] !== undefined);
      if (isPlainObject(raw.body) || given.length) {
        const built: Record<string, unknown> = isPlainObject(raw.body) ? { ...raw.body } : {};
        for (const spec of given) {
          const key = spec.bodyPath?.[0] ?? spec.wire;
          built[key] = raw.values[spec.id];
        }
        body = built;
      }
    }
    const label = (pointer: string): { label: string; rest: string } => {
      const top = pointer.split("/")[1]?.replace(/~1/g, "/").replace(/~0/g, "~");
      const spec = top !== undefined ? bodyInputs.find((candidate) => (candidate.bodyPath?.[0] ?? candidate.wire) === top) : undefined;
      if (spec && spec.bodyPath?.length) return { label: inputLabel(spec, surface), rest: pointer.slice(1 + pointer.split("/")[1]!.length) };
      return { label: surface === "cli" ? "--data" : surface === "mcp" ? (whole?.arg ?? "body") : "body", rest: pointer };
    };
    if (body === undefined) {
      if (row.body.required || bodyHasRequired(row.body.type, types)) {
        const checked = row.body.mode === "value" ? undefined : {};
        if (checked === undefined) fields.push({ path: label("").label, message: "the request body is required", code: "required" });
        else {
          const violations = validateValue(checked, row.body.type, types, { direction: "request" });
          for (const violation of violations) {
            const where = label(violation.instancePath);
            fields.push(fieldError(where.label, where.rest, violation, surface));
          }
          // A required body with no field given and none required is sent as {}, as every SDK sends it.
          if (!violations.length && row.body.required) input.body = checked;
        }
      }
    } else {
      for (const violation of validateValue(body, row.body.type, types, { direction: "request" })) {
        const where = label(violation.instancePath);
        fields.push(fieldError(where.label, where.rest, violation, surface));
      }
      input.body = body;
    }
  } else if (raw.body !== undefined) {
    fields.push({ path: surface === "cli" ? "--data" : "body", message: `${row.key} takes no request body`, code: "unknown_field" });
  }
  return fields.length ? { ok: false, fields } : { ok: true, input };
}

/** The ways a response breaks its documented type, as notes that never carry a value. */
export function validateOutput(row: OperationRow, value: unknown, types: TypeLookup): DriftNote[] {
  const use = row.response.type;
  if (!use || (row.response.kind !== "json" && row.response.kind !== "jsonOrSse")) return [];
  return driftOf(validateValue(value, use, types, { direction: "response" }));
}

/**
 * The ways one page of a collected list breaks its documented envelope, as notes on that page: the value at the items
 * path is there but not an array, or the envelope around the items breaks the response type (a required items field
 * missing included). The items are emptied first, so each row is checked once, as an item. A list with no items path
 * answers with the array itself. Without this check a malformed 200 reads as an empty list.
 */
export function envelopeDrift(row: OperationRow, body: unknown, types: TypeLookup): DriftNote[] {
  const path = row.response.itemsPath ?? [];
  const items = valueAt(body, path);
  if (items !== undefined && !Array.isArray(items)) {
    const pointer = path.map((step) => `/${String(step).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");
    return [{ where: "page", instancePath: pointer, schemaPath: "#", expected: "array", got: kindOf(items) }];
  }
  const use = row.response.type;
  if (!use || !path.length) return [];
  const shell = Array.isArray(items) ? withValueAt(body, path, []) : body;
  return driftOf(validateValue(shell, use, types, { direction: "response", maxViolations: 10 })).map((note) => ({ ...note, where: "page" }));
}

/** Violations as drift notes. */
export function driftOf(violations: readonly Violation[], prefix = ""): DriftNote[] {
  return violations.map((violation) => ({ where: "response", instancePath: `${prefix}${violation.instancePath}`, schemaPath: violation.schemaPath, expected: violation.expected, got: violation.got }));
}

/**
 * Removes object fields the type does not declare (closed and open objects alike), for surfaces that must not pass them
 * on. An open object that declares no field at all (`type: object` alone: a webhook payload, a headers bag) is the
 * spec's free-form value, every key of which it allows, so it is kept whole: stripping it would return `{}`.
 */
export function stripUndocumented(value: unknown, use: UseRow, types: TypeLookup): unknown {
  const strip = (item: unknown, at: UseRow, depth: number): unknown => {
    if (item === null || item === undefined || depth > 64) return item;
    let resolved;
    try {
      resolved = resolveUse(at, types);
    } catch {
      return item;
    }
    const shape = resolved.shape;
    switch (shape.k) {
      case "object": {
        if (!isPlainObject(item)) return item;
        const tag = shape.discriminator;
        if (tag) {
          const name = item[tag.property];
          const target = typeof name === "string" && Object.hasOwn(tag.mapping, name) ? tag.mapping[name] : undefined;
          if (target !== undefined && target !== resolved.type?.id) return strip(item, { ref: target }, depth + 1);
        }
        if (shape.extra === "open" && shape.fields.length === 0) return item;
        const out: Record<string, unknown> = {};
        const declared = new Set<string>();
        for (const field of shape.fields) {
          declared.add(field.wire);
          if (Object.hasOwn(item, field.wire)) out[field.wire] = strip(item[field.wire], field.type, depth + 1);
        }
        const extra = shape.extra;
        if (extra !== "open" && extra !== "closed") {
          for (const [key, inner] of Object.entries(item)) if (!declared.has(key)) out[key] = strip(inner, extra.values, depth + 1);
        }
        return out;
      }
      case "map":
        return isPlainObject(item) ? Object.fromEntries(Object.entries(item).map(([key, inner]) => [key, strip(inner, shape.values, depth + 1)])) : item;
      case "array":
        return Array.isArray(item) ? item.map((inner) => strip(inner, shape.items, depth + 1)) : item;
      case "tuple":
        return Array.isArray(item) ? item.map((inner, index) => {
          const use = index < shape.prefix.length ? shape.prefix[index] : shape.rest;
          return use ? strip(inner, use, depth + 1) : inner;
        }) : item;
      case "union": {
        const tag = shape.discriminator;
        if (tag && isPlainObject(item)) {
          const name = item[tag.property];
          const target = typeof name === "string" && Object.hasOwn(tag.mapping, name) ? tag.mapping[name] : undefined;
          return target !== undefined ? strip(item, { ref: target }, depth + 1) : item;
        }
        const fitting = shape.variants.filter((candidate) => validateValue(item, candidate, types, { direction: "response", maxViolations: 1 }).length === 0);
        if (!fitting.length) return item;
        if (fitting.length === 1 || !isPlainObject(item)) return strip(item, fitting[0]!, depth + 1);
        // With no tag the member the API meant is not known: a field any member that holds declares is kept, as
        // that member strips it (the first one that declares it).
        const kept = fitting.map((variant) => strip(item, variant, depth + 1)).filter(isPlainObject);
        const out: Record<string, unknown> = {};
        for (const key of Object.keys(item)) {
          const from = kept.find((candidate) => Object.hasOwn(candidate, key));
          if (from) out[key] = from[key];
        }
        return out;
      }
      case "alias":
        return strip(item, shape.target, depth + 1);
      default:
        return item;
    }
  };
  return strip(value, use, 0);
}

/**
 * A synchronous lookup over every type one row reaches, loaded from the table first (a file-backed table loads type
 * rows lazily, the validators read them synchronously).
 */
export async function typesOf(table: Pick<TableSource, "type">, row: OperationRow): Promise<TypeLookup> {
  const found = new Map<string, TypeRow>();
  const stack = rowRefs(row);
  while (stack.length) {
    const id = stack.pop()!;
    if (found.has(id)) continue;
    const type = await table.type(id);
    found.set(id, type);
    refsOfShape(type.shape, stack);
  }
  return typeLookup(found.values());
}
