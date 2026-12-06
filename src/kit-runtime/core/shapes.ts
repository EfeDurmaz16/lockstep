/**
 * The kit validator (design-pr7 4.4): a value checked against the shape table, and text from argv or an environment
 * variable turned into a typed value. It reads the ShapeRow set only; it is not a general JSON Schema validator.
 * core/json-schema.ts renders the same rules as JSON Schema 2020-12, and test/kit-runtime-validate.test.ts holds the
 * two together against ajv on seeded values, so every rule below has its JSON Schema twin there.
 *
 * Rules that are decided here once:
 * - a union (oneOf, anyOf or a type array) holds when at least one variant holds. A discriminated union reads the tag
 *   and checks the mapped type only; an unknown tag fails.
 * - an object's own discriminator (a base whose subtypes extend it) sends a value whose tag names a subtype to that
 *   subtype; any other value is checked against the base.
 * - direction "request" skips readOnly fields, "response" skips writeOnly ones: present or absent, any value.
 * - in a response, an integer or number may also arrive as a string of 16 or more digits: the kit's JSON reader keeps
 *   an integer past 2^53 as its decimal text (runtime/ts/src/api-promise.ts parseJson).
 * - formats are annotations. A pattern that is not a valid JavaScript regular expression with the u flag is ignored,
 *   as is a constraint that JSON Schema would refuse (a negative length, a multipleOf that is not positive).
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import type { OperationRow, PathRow, ScalarRow, ShapeRow, TypeKey, TypeRow, UseRow } from "./row.js";

export interface Violation { instancePath: string; schemaPath: string; message: string; expected: string; got: string }
export interface TypeLookup { (id: TypeKey): TypeRow }
export type Direction = "request" | "response";
export interface ValidateOptions { direction: Direction; maxDepth?: number; maxViolations?: number }

export const DEFAULT_MAX_DEPTH = 64;
export const DEFAULT_MAX_VIOLATIONS = 50;
/** The decimal text the kit's JSON reader keeps for an integer past 2^53. */
export const LOSSLESS_DIGITS = "^-?[0-9]{16,}$";
const LOSSLESS = new RegExp(LOSSLESS_DIGITS);

/* ------------------------------------------------------------------------
 * Values
 * --------------------------------------------------------------------- */

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array);
}

/** JSON with sorted keys and undefined members left out: one text per value, for digests and equality. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map((item) => (item === undefined ? "null" : canonicalJson(item))).join(",")}]`;
  if (isPlainObject(value)) {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** The value at `path` (object keys and array indexes), or undefined when a step is missing. */
export function valueAt(value: unknown, path: PathRow): unknown {
  let at = value;
  for (const step of path) {
    if (Array.isArray(at) && typeof step === "number") at = at[step];
    else if (isPlainObject(at) && typeof step === "string") at = at[step];
    else return undefined;
  }
  return at;
}

/** A copy of `value` with `inner` at `path`; the value itself when a step is missing. */
export function withValueAt(value: unknown, path: PathRow, inner: unknown): unknown {
  if (!path.length) return inner;
  const [step, ...rest] = path;
  if (Array.isArray(value) && typeof step === "number") return value.map((item, index) => (index === step ? withValueAt(item, rest, inner) : item));
  if (isPlainObject(value) && typeof step === "string") return { ...value, [step]: withValueAt(value[step], rest, inner) };
  return value;
}

/** What kind of value this is, for a message. Never the value itself. */
export function kindOf(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "nothing";
  if (Array.isArray(value)) return "array";
  if (value instanceof Uint8Array) return "bytes";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

/* ------------------------------------------------------------------------
 * Constraints JSON Schema accepts: shared with core/json-schema.ts so the two never disagree on a broken spec.
 * --------------------------------------------------------------------- */

const patterns = new Map<string, RegExp | null>();

/** The compiled pattern, or null when JavaScript cannot compile it with the u flag (it is then ignored). */
export function compiledPattern(source: string): RegExp | null {
  let found = patterns.get(source);
  if (found === undefined) {
    try {
      found = new RegExp(source, "u");
    } catch {
      found = null;
    }
    patterns.set(source, found);
  }
  return found;
}

export function validLength(value: number | undefined): number | undefined {
  return value !== undefined && Number.isInteger(value) && value >= 0 ? value : undefined;
}

export function validBound(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) ? value : undefined;
}

export function validMultiple(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** ajv's multipleOf rule with no precision option, kept identical so the two agree on floats. */
function notMultiple(value: number, of: number): boolean {
  const ratio = value / of;
  return ratio !== Number.parseInt(ratio as unknown as string, 10);
}

/** The number of Unicode code points, as JSON Schema counts a string's length. */
export function codePoints(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) i += 1;
    }
    count += 1;
  }
  return count;
}

/* ------------------------------------------------------------------------
 * Resolution
 * --------------------------------------------------------------------- */

export interface Resolved {
  shape: ShapeRow;
  nullable: boolean;
  /** The decl the shape came from, when it is one. */
  type?: TypeRow;
}

/** A use with aliases followed to the shape they name. Throws on an alias cycle. */
export function resolveUse(use: UseRow, types: TypeLookup): Resolved {
  let nullable = Boolean(use.nullable);
  if ("scalar" in use) return { shape: { k: "scalar", scalar: use.scalar }, nullable };
  let type = types(use.ref);
  const seen = new Set<TypeKey>([type.id]);
  nullable ||= Boolean(type.nullable);
  while (type.shape.k === "alias") {
    const target = type.shape.target;
    nullable ||= Boolean(target.nullable);
    if ("scalar" in target) return { shape: { k: "scalar", scalar: target.scalar }, nullable, type };
    const next = types(target.ref);
    if (seen.has(next.id)) throw new Error(`kit table: alias cycle at ${next.id}`);
    seen.add(next.id);
    nullable ||= Boolean(next.nullable);
    type = next;
  }
  return { shape: type.shape, nullable, type };
}

/** The type a use names, appended to `out`. The one copy: the generator (src/kit-table) uses it too. */
export function refsOfUse(use: UseRow | undefined, out: TypeKey[] = []): TypeKey[] {
  if (use && "ref" in use) out.push(use.ref);
  return out;
}

/** Every type a shape names directly, appended to `out`. */
export function refsOfShape(shape: ShapeRow, out: TypeKey[] = []): TypeKey[] {
  switch (shape.k) {
    case "object":
      for (const field of shape.fields) refsOfUse(field.type, out);
      if (typeof shape.extra === "object") refsOfUse(shape.extra.values, out);
      if (shape.discriminator) out.push(...Object.values(shape.discriminator.mapping));
      return out;
    case "map":
      return refsOfUse(shape.values, out);
    case "array":
      return refsOfUse(shape.items, out);
    case "tuple":
      for (const use of shape.prefix) refsOfUse(use, out);
      return refsOfUse(shape.rest, out);
    case "union":
      for (const use of shape.variants) refsOfUse(use, out);
      if (shape.discriminator) out.push(...Object.values(shape.discriminator.mapping));
      return out;
    case "alias":
      return refsOfUse(shape.target, out);
    case "enum":
    case "scalar":
      return out;
  }
}

/** Every type a row names directly: its inputs', its body's and its response's. */
export function rowRefs(row: OperationRow): TypeKey[] {
  const out: TypeKey[] = [];
  for (const input of row.inputs) refsOfUse(input.type, out);
  refsOfUse(row.body?.type, out);
  refsOfUse(row.response.type, out);
  refsOfUse(row.response.event, out);
  refsOfUse(row.response.item, out);
  return out;
}

/** A lookup over the given rows; it throws on an id it does not hold. */
export function typeLookup(rows: Iterable<TypeRow>): TypeLookup {
  const byId = new Map<TypeKey, TypeRow>();
  for (const row of rows) byId.set(row.id, row);
  return (id) => {
    const found = byId.get(id);
    if (!found) throw new Error(`kit table: no type ${id}`);
    return found;
  };
}

/* ------------------------------------------------------------------------
 * Descriptions
 * --------------------------------------------------------------------- */

function scalarText(scalar: ScalarRow): string {
  switch (scalar.k) {
    case "string": {
      const parts = ["string"];
      if (scalar.format) parts.push(`(${scalar.format})`);
      return parts.join(" ");
    }
    case "integer":
    case "number":
      return scalar.k;
    case "boolean":
      return "true or false";
    case "literal":
      return JSON.stringify(scalar.value);
    case "binary":
      return "file contents";
    case "null":
      return "null";
    case "unknown":
      return "any value";
  }
}

/** A short phrase for what a use accepts: "string", "one of: open, closed", "object Customer". */
export function describeUse(use: UseRow, types: TypeLookup, depth = 0): string {
  let resolved: Resolved;
  try {
    resolved = resolveUse(use, types);
  } catch {
    return "a value";
  }
  const base = describeShape(resolved.shape, resolved.type, types, depth);
  return resolved.nullable ? `${base} or null` : base;
}

function describeShape(shape: ShapeRow, type: TypeRow | undefined, types: TypeLookup, depth: number): string {
  switch (shape.k) {
    case "object":
      return type ? `object ${type.name}` : "object";
    case "map":
      return "object";
    case "array":
      return depth > 1 ? "array" : `array of ${describeUse(shape.items, types, depth + 1)}`;
    case "tuple":
      return "array";
    case "enum":
      return shape.open ? shape.base : `one of: ${shape.values.slice(0, 8).map((value) => String(value)).join(", ")}${shape.values.length > 8 ? ", ..." : ""}`;
    case "union":
      return depth > 1 ? "one of several types" : shape.variants.map((variant) => describeUse(variant, types, depth + 1)).join(" or ");
    case "scalar":
      return scalarText(shape.scalar);
    case "alias":
      return describeUse(shape.target, types, depth);
  }
}

/* ------------------------------------------------------------------------
 * Validation
 * --------------------------------------------------------------------- */

function pointer(path: string, key: string | number): string {
  return `${path}/${String(key).replace(/~/g, "~0").replace(/\//g, "~1")}`;
}

class Validator {
  readonly out: Violation[] = [];
  constructor(
    private readonly types: TypeLookup,
    private readonly direction: Direction,
    private readonly maxDepth: number,
    private readonly maxViolations: number,
  ) {}

  full(): boolean {
    return this.out.length >= this.maxViolations;
  }

  private fail(instancePath: string, schemaPath: string, expected: string, got: string, message?: string): false {
    if (!this.full()) this.out.push({ instancePath, schemaPath, expected, got, message: message ?? `${instancePath || "the value"} should be ${expected}, got ${got}` });
    return false;
  }

  /** True when the value holds. Records violations into `out`. */
  use(value: unknown, use: UseRow, at: string, schema: string, depth: number): boolean {
    if (depth > this.maxDepth) return true;
    let resolved: Resolved;
    try {
      resolved = resolveUse(use, this.types);
    } catch {
      return this.fail(at, schema, "a resolvable type", kindOf(value));
    }
    if (value === null && resolved.nullable) return true;
    const where = resolved.type ? resolved.type.id : schema;
    return this.shape(value, resolved.shape, resolved.type, at, where, depth);
  }

  /** Whether the value holds, without recording anything. */
  holds(value: unknown, use: UseRow, depth: number): boolean {
    const probe = new Validator(this.types, this.direction, this.maxDepth, 1);
    return probe.use(value, use, "", "", depth);
  }

  private shape(value: unknown, shape: ShapeRow, type: TypeRow | undefined, at: string, schema: string, depth: number): boolean {
    switch (shape.k) {
      case "object":
        return this.object(value, shape, type, at, schema, depth);
      case "map": {
        if (!isPlainObject(value)) return this.fail(at, `${schema}/type`, "object", kindOf(value));
        let ok = true;
        const keyPattern = shape.keyPattern !== undefined ? compiledPattern(shape.keyPattern) : null;
        for (const [key, inner] of Object.entries(value)) {
          if (this.full()) return false;
          if (keyPattern && !keyPattern.test(key)) ok = this.fail(pointer(at, key), `${schema}/propertyNames/pattern`, "a key matching the pattern", "another key");
          if (shape.keyEnum && !shape.keyEnum.includes(key)) ok = this.fail(pointer(at, key), `${schema}/propertyNames/enum`, `a key among: ${shape.keyEnum.slice(0, 8).join(", ")}`, "another key");
          if (inner !== undefined) ok = this.use(inner, shape.values, pointer(at, key), `${schema}/additionalProperties`, depth + 1) && ok;
        }
        return ok;
      }
      case "array": {
        if (!Array.isArray(value)) return this.fail(at, `${schema}/type`, "array", kindOf(value));
        let ok = true;
        const min = validLength(shape.minItems);
        const max = validLength(shape.maxItems);
        if (min !== undefined && value.length < min) ok = this.fail(at, `${schema}/minItems`, `at least ${min} items`, `${value.length}`);
        if (max !== undefined && value.length > max) ok = this.fail(at, `${schema}/maxItems`, `at most ${max} items`, `${value.length}`);
        if (shape.uniqueItems) {
          const seen = new Set<string>();
          for (const item of value) {
            const text = canonicalJson(item);
            if (seen.has(text)) {
              ok = this.fail(at, `${schema}/uniqueItems`, "items that are all different", "a repeated item");
              break;
            }
            seen.add(text);
          }
        }
        value.forEach((item, index) => {
          if (!this.full()) ok = this.use(item, shape.items, pointer(at, index), `${schema}/items`, depth + 1) && ok;
        });
        return ok;
      }
      case "tuple": {
        if (!Array.isArray(value)) return this.fail(at, `${schema}/type`, "array", kindOf(value));
        let ok = true;
        value.forEach((item, index) => {
          if (this.full()) return;
          const use = index < shape.prefix.length ? shape.prefix[index] : shape.rest;
          if (use) ok = this.use(item, use, pointer(at, index), index < shape.prefix.length ? `${schema}/prefixItems/${index}` : `${schema}/items`, depth + 1) && ok;
        });
        return ok;
      }
      case "enum": {
        if (!baseHolds(value, shape.base)) return this.fail(at, `${schema}/type`, shape.base, kindOf(value));
        if (shape.open || shape.values.includes(value as string | number)) return true;
        return this.fail(at, `${schema}/enum`, `one of: ${shape.values.slice(0, 8).map(String).join(", ")}${shape.values.length > 8 ? ", ..." : ""}`, `another ${kindOf(value)}`);
      }
      case "union":
        return this.union(value, shape, at, schema, depth);
      case "scalar":
        return this.scalar(value, shape.scalar, at, schema);
      case "alias":
        return this.use(value, shape.target, at, schema, depth);
    }
  }

  private union(value: unknown, shape: Extract<ShapeRow, { k: "union" }>, at: string, schema: string, depth: number): boolean {
    const tag = shape.discriminator;
    if (tag) {
      if (!isPlainObject(value)) return this.fail(at, `${schema}/type`, "object", kindOf(value));
      const name = value[tag.property];
      if (name === undefined) return this.fail(pointer(at, tag.property), `${schema}/required`, `the tag ${tag.property}`, "nothing", `${at || "the value"} needs its ${tag.property} tag`);
      const target = typeof name === "string" && Object.hasOwn(tag.mapping, name) ? tag.mapping[name] : undefined;
      if (target === undefined) {
        return this.fail(pointer(at, tag.property), `${schema}/properties/${tag.property}/enum`, `one of: ${Object.keys(tag.mapping).slice(0, 8).join(", ")}`, `another ${kindOf(name)}`);
      }
      return this.use(value, { ref: target }, at, `${schema}/discriminator/${name}`, depth + 1);
    }
    for (const variant of shape.variants) if (this.holds(value, variant, depth + 1)) return true;
    // No variant holds: when exactly one variant has the value's JSON type, its own violations say more.
    const sameKind = shape.variants.filter((variant) => this.kindMatches(value, variant));
    if (sameKind.length === 1) return this.use(value, sameKind[0]!, at, `${schema}/anyOf`, depth + 1);
    return this.fail(at, `${schema}/anyOf`, shape.variants.map((variant) => describeUse(variant, this.types, 1)).join(" or "), kindOf(value));
  }

  private kindMatches(value: unknown, use: UseRow): boolean {
    let resolved: Resolved;
    try {
      resolved = resolveUse(use, this.types);
    } catch {
      return false;
    }
    if (value === null) return resolved.nullable || (resolved.shape.k === "scalar" && resolved.shape.scalar.k === "null");
    const shape = resolved.shape;
    switch (shape.k) {
      case "object":
      case "map":
        return isPlainObject(value);
      case "array":
      case "tuple":
        return Array.isArray(value);
      case "enum":
        return baseHolds(value, shape.base);
      case "scalar":
        return this.scalarKind(value, shape.scalar);
      default:
        return false;
    }
  }

  private scalarKind(value: unknown, scalar: ScalarRow): boolean {
    switch (scalar.k) {
      case "string":
        return typeof value === "string";
      case "integer":
      case "number":
        return typeof value === "number" || (this.direction === "response" && typeof value === "string");
      case "boolean":
        return typeof value === "boolean";
      case "literal":
        return typeof value === typeof scalar.value;
      case "binary":
        return typeof value === "string" || value instanceof Uint8Array;
      case "null":
        return value === null;
      case "unknown":
        return true;
    }
  }

  private object(value: unknown, shape: Extract<ShapeRow, { k: "object" }>, type: TypeRow | undefined, at: string, schema: string, depth: number): boolean {
    if (!isPlainObject(value)) return this.fail(at, `${schema}/type`, "object", kindOf(value));
    const tag = shape.discriminator;
    if (tag) {
      const name = value[tag.property];
      const target = typeof name === "string" && Object.hasOwn(tag.mapping, name) ? tag.mapping[name] : undefined;
      if (target !== undefined && target !== type?.id) return this.use(value, { ref: target }, at, `${schema}/discriminator/${name}`, depth + 1);
    }
    let ok = true;
    const declared = new Set<string>();
    for (const field of shape.fields) {
      declared.add(field.wire);
      if (this.full()) return false;
      const skipped = (this.direction === "request" && field.access === "readOnly") || (this.direction === "response" && field.access === "writeOnly");
      if (skipped) continue;
      const inner = Object.hasOwn(value, field.wire) ? value[field.wire] : undefined;
      if (inner === undefined) {
        if (field.required) ok = this.fail(pointer(at, field.wire), `${schema}/required`, describeUse(field.type, this.types), "nothing", `${pointer(at, field.wire)} is required`);
        continue;
      }
      ok = this.use(inner, field.type, pointer(at, field.wire), `${schema}/properties/${field.wire}`, depth + 1) && ok;
    }
    for (const name of shape.requiredUndeclared ?? []) {
      if (!Object.hasOwn(value, name) || value[name] === undefined) ok = this.fail(pointer(at, name), `${schema}/required`, "a value", "nothing", `${pointer(at, name)} is required`);
    }
    if (shape.requiredOneOf?.length) {
      const present = (name: string): boolean => Object.hasOwn(value, name) && value[name] !== undefined;
      if (!shape.requiredOneOf.some((group) => group.every(present))) {
        ok = this.fail(at, `${schema}/anyOf`, `one of these sets of fields: ${shape.requiredOneOf.map((group) => group.join(" and ")).join("; ")}`, "none of them");
      }
    }
    const extra = shape.extra;
    if (extra !== "open") {
      for (const [key, inner] of Object.entries(value)) {
        if (declared.has(key) || inner === undefined) continue;
        if (this.full()) return false;
        if (extra === "closed") ok = this.fail(pointer(at, key), `${schema}/additionalProperties`, "no field of that name", "a field the type does not declare", `${pointer(at, key)} is not a field of ${type?.name ?? "this object"}`);
        else ok = this.use(inner, extra.values, pointer(at, key), `${schema}/additionalProperties`, depth + 1) && ok;
      }
    }
    return ok;
  }

  private scalar(value: unknown, scalar: ScalarRow, at: string, schema: string): boolean {
    switch (scalar.k) {
      case "string": {
        if (typeof value !== "string") return this.fail(at, `${schema}/type`, scalarText(scalar), kindOf(value));
        let ok = true;
        const min = validLength(scalar.minLength);
        const max = validLength(scalar.maxLength);
        if (min !== undefined || max !== undefined) {
          const length = codePoints(value);
          if (min !== undefined && length < min) ok = this.fail(at, `${schema}/minLength`, `at least ${min} characters`, `${length}`);
          if (max !== undefined && length > max) ok = this.fail(at, `${schema}/maxLength`, `at most ${max} characters`, `${length}`);
        }
        if (scalar.pattern !== undefined) {
          const pattern = compiledPattern(scalar.pattern);
          if (pattern && !pattern.test(value)) ok = this.fail(at, `${schema}/pattern`, "a string matching the pattern", "a string that does not match");
        }
        return ok;
      }
      case "integer":
      case "number": {
        if (this.direction === "response" && typeof value === "string" && LOSSLESS.test(value)) return true;
        if (typeof value !== "number" || !Number.isFinite(value) || (scalar.k === "integer" && !Number.isInteger(value))) return this.fail(at, `${schema}/type`, scalar.k, kindOf(value));
        let ok = true;
        const min = validBound(scalar.min);
        const max = validBound(scalar.max);
        const xmin = validBound(scalar.xmin);
        const xmax = validBound(scalar.xmax);
        const multiple = validMultiple(scalar.multipleOf);
        if (min !== undefined && value < min) ok = this.fail(at, `${schema}/minimum`, `at least ${min}`, "a smaller number");
        if (max !== undefined && value > max) ok = this.fail(at, `${schema}/maximum`, `at most ${max}`, "a larger number");
        if (xmin !== undefined && value <= xmin) ok = this.fail(at, `${schema}/exclusiveMinimum`, `more than ${xmin}`, "a smaller number");
        if (xmax !== undefined && value >= xmax) ok = this.fail(at, `${schema}/exclusiveMaximum`, `less than ${xmax}`, "a larger number");
        if (multiple !== undefined && notMultiple(value, multiple)) ok = this.fail(at, `${schema}/multipleOf`, `a multiple of ${multiple}`, "another number");
        return ok;
      }
      case "boolean":
        return typeof value === "boolean" || this.fail(at, `${schema}/type`, "true or false", kindOf(value));
      case "literal":
        return value === scalar.value || this.fail(at, `${schema}/const`, JSON.stringify(scalar.value), kindOf(value));
      case "binary":
        return typeof value === "string" || value instanceof Uint8Array || value instanceof ArrayBuffer || isBlobLike(value) || this.fail(at, `${schema}/type`, "file contents", kindOf(value));
      case "null":
        return value === null || this.fail(at, `${schema}/type`, "null", kindOf(value));
      case "unknown":
        return true;
    }
  }
}

function isBlobLike(value: unknown): boolean {
  return value !== null && typeof value === "object" && typeof (value as { arrayBuffer?: unknown }).arrayBuffer === "function";
}

function baseHolds(value: unknown, base: "string" | "integer" | "number"): boolean {
  if (base === "string") return typeof value === "string";
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  return base === "number" || Number.isInteger(value);
}

/** Every way the value breaks the use, at most `maxViolations`. Empty when it holds. */
export function validateValue(value: unknown, use: UseRow, types: TypeLookup, options: ValidateOptions): Violation[] {
  const validator = new Validator(types, options.direction, options.maxDepth ?? DEFAULT_MAX_DEPTH, options.maxViolations ?? DEFAULT_MAX_VIOLATIONS);
  validator.use(value, use, "", "#", 0);
  return validator.out;
}

/* ------------------------------------------------------------------------
 * Text to a typed value
 * --------------------------------------------------------------------- */

export type Coerced = { ok: true; value: unknown } | { ok: false; expected: string };

const INTEGER_TEXT = /^[+-]?\d+$/;
const NUMBER_TEXT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

function parseJsonText(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function coerceScalar(text: string, scalar: ScalarRow): Coerced {
  switch (scalar.k) {
    case "string":
    case "binary":
      return { ok: true, value: text };
    case "integer": {
      const trimmed = text.trim();
      if (!INTEGER_TEXT.test(trimmed)) return { ok: false, expected: "an integer" };
      const value = Number(trimmed);
      return Number.isSafeInteger(value) ? { ok: true, value } : { ok: false, expected: "an integer between -9007199254740991 and 9007199254740991" };
    }
    case "number": {
      const trimmed = text.trim();
      const value = Number(trimmed);
      return NUMBER_TEXT.test(trimmed) && Number.isFinite(value) ? { ok: true, value } : { ok: false, expected: "a number" };
    }
    case "boolean":
      if (text === "true") return { ok: true, value: true };
      if (text === "false") return { ok: true, value: false };
      return { ok: false, expected: "true or false" };
    case "literal":
      return text === String(scalar.value) ? { ok: true, value: scalar.value } : { ok: false, expected: JSON.stringify(scalar.value) };
    case "null":
      return text === "null" ? { ok: true, value: null } : { ok: false, expected: "null" };
    case "unknown": {
      const parsed = parseJsonText(text);
      return { ok: true, value: parsed.ok ? parsed.value : text };
    }
  }
}

/** True for a use whose text form is the text itself, so it is tried last in a union. */
function textual(use: UseRow, types: TypeLookup): boolean {
  try {
    const { shape } = resolveUse(use, types);
    return (shape.k === "scalar" && (shape.scalar.k === "string" || shape.scalar.k === "binary")) || (shape.k === "enum" && shape.base === "string");
  } catch {
    return false;
  }
}

/** Text from argv or an env value to a typed value. A union of scalars takes the first member the text parses as, string last. */
export function coerceText(text: string, use: UseRow, types: TypeLookup): Coerced {
  let resolved: Resolved;
  try {
    resolved = resolveUse(use, types);
  } catch {
    return { ok: false, expected: "a resolvable type" };
  }
  const { shape, nullable } = resolved;
  if (nullable && text === "null" && !textual(use, types)) return { ok: true, value: null };
  switch (shape.k) {
    case "scalar":
      return coerceScalar(text, shape.scalar);
    case "enum": {
      if (shape.base === "string") return { ok: true, value: text };
      const parsed = coerceScalar(text, { k: shape.base });
      return parsed.ok ? parsed : { ok: false, expected: `one of: ${shape.values.slice(0, 8).join(", ")}` };
    }
    case "union": {
      const ordered = [...shape.variants.filter((variant) => !textual(variant, types)), ...shape.variants.filter((variant) => textual(variant, types))];
      for (const variant of ordered) {
        const attempt = coerceText(text, variant, types);
        if (attempt.ok && validateValue(attempt.value, variant, types, { direction: "request", maxViolations: 1 }).length === 0) return attempt;
      }
      return { ok: false, expected: describeUse(use, types) };
    }
    case "object":
    case "map": {
      const parsed = parseJsonText(text);
      return parsed.ok && isPlainObject(parsed.value) ? parsed : { ok: false, expected: "a JSON object" };
    }
    case "array":
    case "tuple": {
      const parsed = parseJsonText(text);
      return parsed.ok && Array.isArray(parsed.value) ? parsed : { ok: false, expected: "a JSON array" };
    }
    case "alias":
      return coerceText(text, shape.target, types);
  }
}
