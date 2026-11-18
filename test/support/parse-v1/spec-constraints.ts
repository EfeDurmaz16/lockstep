// Frozen copy of src/spec-constraints.ts at 6f9db3e6. Test only; deleted by PR 10 with toLegacyIr.
/**
 * The constraints a spec declares that the IR does not carry: `pattern`,
 * `minimum` and `maximum` (with their exclusive forms), `multipleOf`, string and
 * array lengths, `minProperties`, `const`, and enums on inline schemas. Read from
 * the spec text beside the IR, as example-hints.ts reads examples, so the IR, its
 * hash and every lockfile stay as they are.
 *
 * Two uses. `constraintViolations` says whether a documented request would pass
 * the API's own validation, and `conformValue` repairs a synthesized value that
 * would not: a number moves inside its bounds, a string is rewritten until its
 * pattern matches, a short array grows. A value the repair cannot fix keeps its
 * violation, and the caller reports it instead of hiding it.
 */
import { HTTP_METHODS } from "../../../src/ir.js";

type Json = Record<string, unknown>;

/** Raw request schemas for one route, `$ref`s left in place. */
export interface RouteConstraints {
  /** The request body schema, any JSON, form or multipart media type. */
  readonly body?: unknown;
  /** Parameter schemas by `in:name`, path-level and operation-level merged. */
  readonly params: ReadonlyMap<string, unknown>;
}

export interface SpecConstraints {
  readonly doc: Json;
  /** By route, `POST /v1/orders`. */
  readonly routes: ReadonlyMap<string, RouteConstraints>;
}

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deref(doc: Json, value: unknown, depth = 0): Json | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.$ref !== "string" || depth > 16) return value;
  const ref = value.$ref;
  if (!ref.startsWith("#/")) return undefined;
  let node: unknown = doc;
  for (const part of ref.slice(2).split("/")) {
    if (!isRecord(node)) return undefined;
    node = node[part.replace(/~1/g, "/").replace(/~0/g, "~")];
  }
  return deref(doc, node, depth + 1);
}

function bodyMedia(doc: Json, op: Json): unknown {
  const requestBody = deref(doc, op.requestBody);
  if (isRecord(requestBody) && isRecord(requestBody.content)) {
    for (const [type, media] of Object.entries(requestBody.content)) {
      const base = (type.split(";")[0] ?? "").trim().toLowerCase();
      if ((base === "application/json" || base.endsWith("+json") || base === "application/x-www-form-urlencoded" || base === "multipart/form-data") && isRecord(media)) {
        return media.schema;
      }
    }
  }
  // Swagger 2 carries the body as an `in: body` parameter.
  for (const raw of Array.isArray(op.parameters) ? op.parameters : []) {
    const param = deref(doc, raw);
    if (param?.in === "body") return param.schema;
  }
  return undefined;
}

function paramSchemas(doc: Json, item: Json, op: Json): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const list of [item.parameters, op.parameters]) {
    for (const raw of Array.isArray(list) ? list : []) {
      const param = deref(doc, raw);
      if (!param || typeof param.name !== "string" || typeof param.in !== "string" || param.in === "body") continue;
      // OpenAPI 3 nests the schema; Swagger 2 puts the keywords on the parameter.
      out.set(`${param.in}:${param.name}`, isRecord(param.schema) ? param.schema : param);
    }
  }
  return out;
}

export function specConstraintsFromDoc(doc: unknown): SpecConstraints | undefined {
  if (!isRecord(doc) || !isRecord(doc.paths)) return undefined;
  const routes = new Map<string, RouteConstraints>();
  for (const [path, rawItem] of Object.entries(doc.paths)) {
    const item = deref(doc, rawItem);
    if (!item) continue;
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (!isRecord(op)) continue;
      const body = bodyMedia(doc, op);
      routes.set(`${method.toUpperCase()} ${path}`, { ...(body !== undefined ? { body } : {}), params: paramSchemas(doc, item, op) });
    }
  }
  return { doc, routes };
}

function typesOf(node: Json): string[] | undefined {
  if (typeof node.type === "string") return node.nullable === true ? [node.type, "null"] : [node.type];
  if (Array.isArray(node.type)) return node.type.filter((item): item is string => typeof item === "string");
  return undefined;
}

function jsonType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function typeMatches(types: string[] | undefined, value: unknown): boolean {
  if (!types?.length) return true;
  const actual = jsonType(value);
  if (actual === "integer" && types.includes("number")) return true;
  // A file upload or a JSON-encoded form field is not ours to type-check here.
  if (actual === "object" && !Array.isArray(value) && types.includes("string")) return value instanceof Object && !(Object.getPrototypeOf(value) === Object.prototype);
  return types.includes(actual);
}

const PATTERN_CACHE = new Map<string, RegExp | null>();

function compiled(pattern: string): RegExp | null {
  if (!PATTERN_CACHE.has(pattern)) {
    let regex: RegExp | null = null;
    try {
      regex = new RegExp(pattern, "u");
    } catch {
      try {
        regex = new RegExp(pattern);
      } catch {
        regex = null;
      }
    }
    PATTERN_CACHE.set(pattern, regex);
  }
  return PATTERN_CACHE.get(pattern) ?? null;
}

function length(text: string): number {
  return [...text].length;
}

function equal(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Violations of this node's own keywords, not its children's. */
function ownViolations(node: Json, value: unknown, path: string): string[] {
  const out: string[] = [];
  if (value === undefined) return out;
  if (!typeMatches(typesOf(node), value)) out.push(`${path}: ${jsonType(value)} is not ${typesOf(node)?.join(" or ")}`);
  if (Array.isArray(node.enum) && node.enum.length && !node.enum.some((item) => equal(item, value)) && !(value === null && node.nullable === true)) {
    out.push(`${path}: ${JSON.stringify(value)} is not one of ${node.enum.map((item) => JSON.stringify(item)).join(", ")}`);
  }
  if (node.const !== undefined && !equal(node.const, value)) out.push(`${path}: ${JSON.stringify(value)} is not ${JSON.stringify(node.const)}`);
  if (typeof value === "string") {
    if (typeof node.pattern === "string") {
      const regex = compiled(node.pattern);
      if (regex && !regex.test(value)) out.push(`${path}: ${JSON.stringify(value)} does not match ${node.pattern}`);
    }
    if (typeof node.minLength === "number" && length(value) < node.minLength) out.push(`${path}: shorter than ${node.minLength}`);
    if (typeof node.maxLength === "number" && length(value) > node.maxLength) out.push(`${path}: longer than ${node.maxLength}`);
  }
  if (typeof value === "number") {
    const [low, high] = bounds(node);
    if (low && (low.exclusive ? value <= low.value : value < low.value)) out.push(`${path}: ${value} is below ${low.exclusive ? "or at " : ""}${low.value}`);
    if (high && (high.exclusive ? value >= high.value : value > high.value)) out.push(`${path}: ${value} is above ${high.exclusive ? "or at " : ""}${high.value}`);
    if (typeof node.multipleOf === "number" && node.multipleOf > 0 && Math.abs(value / node.multipleOf - Math.round(value / node.multipleOf)) > 1e-9) {
      out.push(`${path}: ${value} is not a multiple of ${node.multipleOf}`);
    }
  }
  if (Array.isArray(value)) {
    if (typeof node.minItems === "number" && value.length < node.minItems) out.push(`${path}: fewer than ${node.minItems} items`);
    if (typeof node.maxItems === "number" && value.length > node.maxItems) out.push(`${path}: more than ${node.maxItems} items`);
  }
  if (isRecord(value)) {
    const count = Object.keys(value).length;
    if (typeof node.minProperties === "number" && count < node.minProperties) out.push(`${path}: fewer than ${node.minProperties} properties`);
    if (typeof node.maxProperties === "number" && count > node.maxProperties) out.push(`${path}: more than ${node.maxProperties} properties`);
  }
  return out;
}

interface Bound {
  readonly value: number;
  readonly exclusive: boolean;
}

/** OpenAPI 3.0 spells exclusivity as a boolean beside the bound; 3.1 makes it the bound. */
function bounds(node: Json): [Bound | undefined, Bound | undefined] {
  const low = typeof node.exclusiveMinimum === "number"
    ? { value: node.exclusiveMinimum, exclusive: true }
    : typeof node.minimum === "number" ? { value: node.minimum, exclusive: node.exclusiveMinimum === true } : undefined;
  const high = typeof node.exclusiveMaximum === "number"
    ? { value: node.exclusiveMaximum, exclusive: true }
    : typeof node.maximum === "number" ? { value: node.maximum, exclusive: node.exclusiveMaximum === true } : undefined;
  return [low, high];
}

function branches(node: Json): unknown[] | undefined {
  if (Array.isArray(node.oneOf) && node.oneOf.length) return node.oneOf;
  if (Array.isArray(node.anyOf) && node.anyOf.length) return node.anyOf;
  return undefined;
}

/** Every violation of the raw spec schema by `value`. Empty when the API would accept it. */
export function constraintViolations(spec: SpecConstraints, schema: unknown, value: unknown, path = "$", depth = 0): string[] {
  if (depth > 32 || value === undefined) return [];
  const node = deref(spec.doc, schema);
  if (!node) return [];
  const out = ownViolations(node, value, path);
  for (const part of Array.isArray(node.allOf) ? node.allOf : []) out.push(...constraintViolations(spec, part, value, path, depth + 1));
  const options = branches(node);
  if (options) {
    const results = options.map((branch) => constraintViolations(spec, branch, value, path, depth + 1));
    if (!results.some((errors) => errors.length === 0)) out.push(...(results.sort((left, right) => left.length - right.length)[0] ?? []));
  }
  if (Array.isArray(value) && node.items !== undefined) {
    value.forEach((item, index) => out.push(...constraintViolations(spec, node.items, item, `${path}[${index}]`, depth + 1)));
  }
  if (isRecord(value) && Object.getPrototypeOf(value) === Object.prototype) {
    const properties = isRecord(node.properties) ? node.properties : {};
    // A required readOnly field is required in responses only; a request leaves it out.
    for (const key of Array.isArray(node.required) ? node.required : []) {
      if (typeof key === "string" && !(key in value) && deref(spec.doc, properties[key])?.readOnly !== true) out.push(`${path}.${key}: required field missing`);
    }
    for (const [key, item] of Object.entries(value)) {
      const property = properties[key] ?? (isRecord(node.additionalProperties) ? node.additionalProperties : undefined);
      if (property !== undefined) out.push(...constraintViolations(spec, property, item, `${path}.${key}`, depth + 1));
    }
  }
  return out;
}

/** Words a string can be rewritten into while it keeps its meaning. */
function stringCandidates(value: string, node: Json): string[] {
  const words = value.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const out = [
    ...(typeof node.example === "string" ? [node.example] : []),
    ...(Array.isArray(node.examples) ? node.examples.filter((item): item is string => typeof item === "string") : []),
    ...(typeof node.default === "string" ? [node.default] : []),
    words.join("-"),
    words.join("_"),
    words.join(""),
    words.join("."),
    value.toLowerCase(),
    value.toUpperCase(),
    words.join("_").toUpperCase(),
    words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(""),
    "example",
    "19.99",
    "100",
    "1",
  ];
  const generated = fromPattern(typeof node.pattern === "string" ? node.pattern : undefined);
  if (generated !== undefined) out.push(generated);
  return out;
}

/**
 * The shortest readable string a simple pattern accepts: literals, escapes,
 * character classes, groups with alternation, and the usual quantifiers. Undefined
 * for anything richer; the caller then keeps the violation.
 */
export function fromPattern(pattern: string | undefined): string | undefined {
  if (!pattern) return undefined;
  let index = 0;
  const source = pattern;
  const pickFromClass = (body: string): string | undefined => {
    if (body.startsWith("^")) return undefined;
    const chars: string[] = [];
    for (let i = 0; i < body.length; i += 1) {
      let char = body[i]!;
      if (char === "\\") {
        const next = body[i + 1] ?? "";
        i += 1;
        if (next === "d") chars.push("1");
        else if (next === "w") chars.push("a");
        else if (next === "s") chars.push(" ");
        else chars.push(next);
        continue;
      }
      if (body[i + 1] === "-" && i + 2 < body.length) {
        const end = body[i + 2]!;
        const preferred = ["a", "e", "x", "1", "0", "A", "E"].find((item) => item >= char && item <= end);
        chars.push(preferred ?? char);
        i += 2;
        continue;
      }
      chars.push(char);
    }
    return chars.find((item) => /[a-z]/.test(item)) ?? chars.find((item) => /[0-9]/.test(item)) ?? chars[0];
  };
  const atom = (): { text: string; ok: boolean } => {
    const char = source[index]!;
    if (char === "(") {
      index += 1;
      if (source.startsWith("?:", index)) index += 2;
      const alternatives: string[] = [];
      let current = "";
      while (index < source.length && source[index] !== ")") {
        if (source[index] === "|") {
          alternatives.push(current);
          current = "";
          index += 1;
          continue;
        }
        const part = piece();
        if (!part.ok) return { text: "", ok: false };
        current += part.text;
      }
      alternatives.push(current);
      index += 1;
      return { text: alternatives[0] ?? "", ok: true };
    }
    if (char === "[") {
      const end = source.indexOf("]", index + 2);
      if (end < 0) return { text: "", ok: false };
      const picked = pickFromClass(source.slice(index + 1, end));
      index = end + 1;
      return picked === undefined ? { text: "", ok: false } : { text: picked, ok: true };
    }
    if (char === "\\") {
      const next = source[index + 1] ?? "";
      index += 2;
      if (next === "d") return { text: "1", ok: true };
      if (next === "w") return { text: "a", ok: true };
      if (next === "s") return { text: " ", ok: true };
      if (/[A-Za-z]/.test(next)) return { text: "", ok: false };
      return { text: next, ok: true };
    }
    if (char === ".") {
      index += 1;
      return { text: "a", ok: true };
    }
    if ("*+?{|)".includes(char)) return { text: "", ok: false };
    index += 1;
    return { text: char, ok: true };
  };
  const piece = (): { text: string; ok: boolean } => {
    const base = atom();
    if (!base.ok) return base;
    const quantifier = source[index];
    if (quantifier === "*" || quantifier === "?") {
      index += 1;
      if (source[index] === "?") index += 1;
      return { text: "", ok: true };
    }
    if (quantifier === "+") {
      index += 1;
      if (source[index] === "?") index += 1;
      return base;
    }
    if (quantifier === "{") {
      const end = source.indexOf("}", index);
      const counts = source.slice(index + 1, end).split(",");
      const min = Number(counts[0]);
      if (end < 0 || !Number.isInteger(min)) return { text: "", ok: false };
      index = end + 1;
      return { text: base.text.repeat(min), ok: true };
    }
    return base;
  };
  let out = "";
  if (source[index] === "^") index += 1;
  while (index < source.length) {
    if (source[index] === "$" && index === source.length - 1) break;
    if (source[index] === "|") return undefined;
    const part = piece();
    if (!part.ok) return undefined;
    out += part.text;
  }
  const regex = compiled(pattern);
  return regex && regex.test(out) ? out : undefined;
}

function conformString(node: Json, value: string): string {
  if (!ownViolations(node, value, "$").length) return value;
  for (const candidate of stringCandidates(value, node)) {
    let text = candidate;
    if (typeof node.maxLength === "number" && length(text) > node.maxLength) text = [...text].slice(0, node.maxLength).join("");
    if (typeof node.minLength === "number" && length(text) < node.minLength) text = text.padEnd(node.minLength, text.at(-1) ?? "a");
    if (!ownViolations(node, text, "$").length) return text;
  }
  return value;
}

function conformNumber(node: Json, value: number): number {
  const integer = typesOf(node)?.includes("integer") ?? Number.isInteger(value);
  const [low, high] = bounds(node);
  let out = value;
  const step = integer ? 1 : typeof node.multipleOf === "number" ? node.multipleOf : 0.5;
  if (low && (low.exclusive ? out <= low.value : out < low.value)) out = low.exclusive ? low.value + step : low.value;
  if (high && (high.exclusive ? out >= high.value : out > high.value)) out = high.exclusive ? high.value - step : high.value;
  if (typeof node.multipleOf === "number" && node.multipleOf > 0) out = Math.ceil(out / node.multipleOf) * node.multipleOf;
  if (integer) out = Math.round(out);
  return out;
}

function conformEnum(node: Json, value: unknown): unknown {
  if (node.const !== undefined) return node.const;
  if (!Array.isArray(node.enum) || !node.enum.length || node.enum.some((item) => equal(item, value))) return value;
  return node.enum.find((item) => item !== null && jsonType(item) === jsonType(value)) ?? node.enum.find((item) => item !== null) ?? value;
}

function firstExampleOf(node: Json): unknown {
  if (node.example !== undefined) return node.example;
  if (Array.isArray(node.examples) && node.examples.length) return node.examples[0];
  return undefined;
}

/** Names a synthesized scalar, so a raw-schema field reads like the rest of the example. */
export type ScalarNamer = (field: string, kind: "string" | "integer" | "number" | "boolean", format?: string) => unknown;

/**
 * A minimal value for a raw schema the IR does not model (Vercel's `anyOf` of
 * required-only parts parses to `any`): the spec's example or default when it
 * passes, else the enum, else a typed value with only the required fields.
 */
function rawSynth(spec: SpecConstraints, schema: unknown, field: string, namer: ScalarNamer, depth: number): unknown {
  if (depth > 8) return undefined;
  const node = deref(spec.doc, schema);
  if (!node) return undefined;
  for (const candidate of [firstExampleOf(node), node.default]) {
    if (candidate !== undefined && candidate !== null && constraintViolations(spec, node, candidate).length === 0) return candidate;
  }
  if (node.const !== undefined) return node.const;
  if (Array.isArray(node.enum) && node.enum.some((item) => item !== null)) return node.enum.find((item) => item !== null);
  const options = branches(node);
  if (options) {
    for (const branch of options) {
      const value = rawSynth(spec, branch, field, namer, depth + 1);
      if (value !== undefined && constraintViolations(spec, branch, value).length === 0) return value;
    }
  }
  const types = typesOf(node)?.filter((item) => item !== "null") ?? [];
  const kind = types[0] ?? (isRecord(node.properties) || Array.isArray(node.allOf) ? "object" : node.items !== undefined ? "array" : undefined);
  if (kind === "string" || kind === "integer" || kind === "number" || kind === "boolean") {
    const value = namer(field, kind, typeof node.format === "string" ? node.format : undefined);
    return typeof value === "string" ? conformString(node, value) : typeof value === "number" ? conformNumber(node, value) : value;
  }
  if (kind === "array") {
    const item = rawSynth(spec, node.items, field.replace(/s$/, ""), namer, depth + 1);
    return conformValue(spec, node, item === undefined ? [] : [item], namer, depth + 1);
  }
  if (kind === "object") return conformValue(spec, node, {}, namer, depth + 1);
  return undefined;
}

/**
 * `value` repaired toward the raw schema: the smallest change per node that clears
 * its violations. A number moves inside its bounds, a string is rewritten until its
 * pattern and length pass, an enum takes its first member, a short array or map
 * grows, and a required field the IR did not model is filled. The caller keeps the
 * result only when the IR still accepts it.
 */
export function conformValue(spec: SpecConstraints, schema: unknown, value: unknown, namer: ScalarNamer, depth = 0, inherited?: Json): unknown {
  if (depth > 32 || value === undefined || value === null) return value;
  const node = deref(spec.doc, schema);
  if (!node) return value;
  let out = conformEnum(node, value);
  if (typeof out === "string") out = conformString(node, out);
  else if (typeof out === "number") out = conformNumber(node, out);
  const properties: Json = { ...(inherited ?? {}), ...(isRecord(node.properties) ? node.properties : {}) };
  for (const part of Array.isArray(node.allOf) ? node.allOf : []) out = conformValue(spec, part, out, namer, depth + 1, properties);
  const options = branches(node);
  if (options && !options.some((branch) => constraintViolations(spec, branch, out).length === 0)) {
    const ranked = options
      .map((branch) => ({ branch, errors: constraintViolations(spec, branch, out).length, typed: typeMatches(typesOf(deref(spec.doc, branch) ?? {}), out) }))
      .filter((row) => row.typed)
      .sort((left, right) => left.errors - right.errors);
    for (const { branch } of ranked) {
      // A required-only part (`anyOf: [{ required: [target] }]`) names fields declared on this node.
      const repaired = conformValue(spec, branch, out, namer, depth + 1, properties);
      if (constraintViolations(spec, branch, repaired).length === 0) {
        out = repaired;
        break;
      }
    }
  }
  if (Array.isArray(out)) {
    let items = node.items !== undefined ? out.map((item) => conformValue(spec, node.items, item, namer, depth + 1)) : [...out];
    if (typeof node.minItems === "number" && items.length < node.minItems) {
      const filler = items.length ? items.at(-1) : rawSynth(spec, node.items, "item", namer, depth + 1);
      if (filler !== undefined) items = [...items, ...Array.from({ length: node.minItems - items.length }, () => filler)];
    }
    if (typeof node.maxItems === "number" && items.length > node.maxItems) items = items.slice(0, Math.max(node.maxItems, 0));
    out = items;
  } else if (isRecord(out) && Object.getPrototypeOf(out) === Object.prototype) {
    const additional = isRecord(node.additionalProperties) ? node.additionalProperties : undefined;
    const record: Json = {};
    for (const [key, item] of Object.entries(out)) {
      const property = properties[key] ?? additional;
      record[key] = property !== undefined ? conformValue(spec, property, item, namer, depth + 1) : item;
    }
    for (const key of Array.isArray(node.required) ? node.required : []) {
      if (typeof key !== "string" || key in record || deref(spec.doc, properties[key])?.readOnly === true) continue;
      const filled = rawSynth(spec, properties[key], key, namer, depth + 1);
      if (filled !== undefined) record[key] = filled;
    }
    if (typeof node.minProperties === "number" && Object.keys(record).length < node.minProperties && node.additionalProperties !== false) {
      // A map keyed by the caller's own ids: one entry is enough to show the shape.
      for (let index = Object.keys(record).length; index < node.minProperties; index += 1) {
        const filled = additional ? rawSynth(spec, additional, "value", namer, depth + 1) : "example";
        if (filled === undefined) break;
        record[index === 0 ? "example" : `example_${index + 1}`] = filled;
      }
    }
    out = record;
  }
  return out;
}
