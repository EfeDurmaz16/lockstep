/**
 * One example value set per operation (design-pr3 3.10, cut C11). README, the
 * quickstart files and CLI.md read the golden path's values from here, so a
 * value a reader copies is the value every surface documents.
 *
 * Evidence, strongest first: an example the spec writes on the parameter, the
 * media type, the field or the type; then a declared default; then a value
 * synthesized from the type (an enum member, a literal, the format, a pattern
 * through src/graph/values.ts fromPattern, the field name, the bounds).
 * `source` names the weakest evidence any value of the set rests on.
 *
 * Required inputs only, plus the body when the operation has one. Headers a
 * client sends on its own (the credential, the idempotency key) get no value. A
 * secret-named input or field never shows the spec's value: it gets `your-<name>`.
 *
 * Pure and deterministic: no clock, no randomness, no file or environment read.
 */
import type { GraphIndex, OperationNode, ParamDecl, Scalar, Shape, TypeDecl, TypeId, Use } from "../graph/types.js";
import { isTypeRef } from "../graph/types.js";
import { sentMedia } from "../graph/resolve.js";
import { deepFreeze } from "../graph/schema.js";
import { fromPattern } from "../graph/values.js";
import { EXAMPLE_DATE, EXAMPLE_TIMESTAMP, EXAMPLE_UUID } from "../example-synth.js";
import { IDEMPOTENCY_HEADER } from "../ir.js";
import type { JsonValue } from "../source/json.js";
import type { ExampleValues } from "./model.js";
import { words } from "./names/words.js";

type Evidence = ExampleValues["source"];
const RANK: Record<Evidence, number> = { "spec-example": 0, "spec-default": 1, synth: 2 };
/** Past this depth an object stops naming optional members and a cycle gives an empty value. */
const MAX_DEPTH = 8;

class Tracker {
  weakest: Evidence = "spec-example";
  note(evidence: Evidence): void {
    if (RANK[evidence] > RANK[this.weakest]) this.weakest = evidence;
  }
}

function isPathScalar(value: unknown): value is string | number | boolean {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

function clampLength(value: string, min?: number, max?: number): string {
  let out = value;
  if (min !== undefined && out.length < min) out = out.padEnd(min, "x");
  if (max !== undefined && out.length > max) out = out.slice(0, Math.max(0, max));
  return out;
}

/** A string for a name with no example, default, enum or format. */
function stringForName(name: string): string {
  const list = words(name);
  const last = list.at(-1);
  if (last === "id" || last === "ids") return `${list.slice(0, -1).join("_") || "id"}_123`;
  if (list.includes("email")) return "ada@example.com";
  if (list.includes("url") || list.includes("uri") || list.includes("link")) return "https://example.com";
  return list.length ? `example ${list.join(" ")}` : "example";
}

function synthScalar(scalar: Scalar, name: string): JsonValue {
  switch (scalar.kind) {
    case "string": {
      const format = scalar.format?.toLowerCase();
      if (format === "uuid") return EXAMPLE_UUID;
      if (format === "date-time") return EXAMPLE_TIMESTAMP;
      if (format === "date") return EXAMPLE_DATE;
      if (format === "email") return "ada@example.com";
      if (format === "uri" || format === "url") return "https://example.com";
      const patterned = scalar.constraints?.pattern !== undefined ? fromPattern(scalar.constraints.pattern) : undefined;
      if (patterned !== undefined) return patterned;
      return clampLength(stringForName(name), scalar.constraints?.minLength, scalar.constraints?.maxLength);
    }
    case "integer":
    case "number": {
      const bounds = scalar.constraints;
      let value = bounds?.minimum ?? (bounds?.exclusiveMinimum !== undefined ? bounds.exclusiveMinimum + 1 : 1);
      if (bounds?.maximum !== undefined && value > bounds.maximum) value = bounds.maximum;
      if (bounds?.exclusiveMaximum !== undefined && value >= bounds.exclusiveMaximum) value = bounds.exclusiveMaximum - 1;
      // A number written with an integer format (int32, int64) takes a whole value, as v1's synthesis did.
      if (scalar.kind === "integer" || scalar.format === "int32" || scalar.format === "int64") value = Math.ceil(value);
      if (bounds?.multipleOf !== undefined && bounds.multipleOf > 0) value = Math.ceil(value / bounds.multipleOf) * bounds.multipleOf;
      return value;
    }
    case "boolean": return true;
    case "literal": return scalar.value;
    case "binary": return "example.txt";
    case "null": return null;
    case "unknown": return stringForName(name);
  }
}

const PATTERNS = new Map<string, RegExp | null>();

/** Whether `text` matches `pattern`; a pattern JavaScript cannot compile holds any text. */
function matches(pattern: string, text: string): boolean {
  if (!PATTERNS.has(pattern)) {
    let regex: RegExp | null = null;
    for (const flags of ["u", ""]) {
      try {
        regex = new RegExp(pattern, flags);
        break;
      } catch {
        regex = null;
      }
    }
    PATTERNS.set(pattern, regex);
  }
  return PATTERNS.get(pattern)?.test(text) ?? true;
}

/**
 * A spec example's scalar as its scalar type holds it: the same text in the type's JSON kind when it says the same
 * thing (`"1296269"` for an integer is 1296269, `"true"` for a boolean is true, a number for a string is its text),
 * else undefined. A string its pattern refuses is undefined too.
 */
function scalarFit(scalar: Scalar, value: JsonValue): JsonValue | undefined {
  switch (scalar.kind) {
    case "string": {
      const text = typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : undefined;
      const pattern = scalar.constraints?.pattern;
      return text !== undefined && (pattern === undefined || matches(pattern, text)) ? text : undefined;
    }
    case "integer":
      if (typeof value === "number") return Number.isInteger(value) ? value : undefined;
      return typeof value === "string" && /^-?[0-9]+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
    case "number":
      if (typeof value === "number") return value;
      return typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : undefined;
    case "boolean":
      if (typeof value === "boolean") return value;
      return value === "true" ? true : value === "false" ? false : undefined;
    case "literal": return value === scalar.value ? value : undefined;
    default: return value;
  }
}

class Synth {
  constructor(private readonly index: GraphIndex, readonly tracker: Tracker) {}

  /**
   * `value`, a spec example for `use`, with each value its own schema refuses made one it holds: a scalar of another
   * JSON kind that says the same thing takes the type's kind (scalarFit), and a scalar that cannot, a string its
   * pattern refuses or a value an enum does not list, is the synthesized one. GitHub's examples give repository ids
   * as strings and an SSH key in its title's place; the kit's CLI and MCP server check their input against the schema
   * and refuse those, and the SDKs drop what their types cannot hold, so the surfaces would send different requests.
   * Members the schema does not declare, a null, and a union's value are kept as the spec gives them.
   */
  fitted(value: JsonValue, use: Use, name: string, depth = 0): JsonValue {
    if (value === null || depth > MAX_DEPTH) return value;
    if (!isTypeRef(use)) return this.scalarFitted(use.scalar, value, name);
    const decl = this.index.graph.types.get(use.id);
    const shape: Shape | undefined = decl?.shape;
    if (!shape) return value;
    const record = typeof value === "object" && !Array.isArray(value) ? value : undefined;
    switch (shape.kind) {
      case "object": {
        if (!record) return value;
        const fields = new Map(shape.fields.map((field) => [field.wire, field] as const));
        return Object.fromEntries(Object.entries(record).map(([key, item]) => {
          const field = fields.get(key);
          return [key, field ? this.fitted(item, field.type, key, depth + 1) : item];
        }));
      }
      case "map":
        return record ? Object.fromEntries(Object.entries(record).map(([key, item]) => [key, this.fitted(item, shape.values, name, depth + 1)])) : value;
      case "array":
        return Array.isArray(value) ? value.map((item) => this.fitted(item, shape.items, name, depth + 1)) : value;
      case "enum":
        if (shape.values.some((member) => member === value) || !shape.values.length) return value;
        this.tracker.note("synth");
        return shape.values[0]!;
      case "scalar": return this.scalarFitted(shape.scalar, value, name);
      case "alias": return this.fitted(value, shape.target, name, depth + 1);
      default: return value;
    }
  }

  private scalarFitted(scalar: Scalar, value: JsonValue, name: string): JsonValue {
    const fit = scalarFit(scalar, value);
    if (fit !== undefined) return fit;
    this.tracker.note("synth");
    return synthScalar(scalar, name);
  }

  /** A spec example or default when one is written on the use, else the type's own value. */
  value(use: Use | undefined, name: string, depth: number, seen: ReadonlySet<TypeId>, request: boolean): JsonValue {
    if (!use) {
      this.tracker.note("synth");
      return stringForName(name);
    }
    if (!isTypeRef(use)) {
      if (use.examples?.length) return use.examples[0]!;
      if (use.default !== undefined) {
        this.tracker.note("spec-default");
        return use.default;
      }
      this.tracker.note("synth");
      return synthScalar(use.scalar, name);
    }
    const decl = this.index.graph.types.get(use.id);
    // A ref to a component the document never declares says nothing about its value.
    if (!decl) {
      this.tracker.note("synth");
      return {};
    }
    if (decl.examples?.length) return decl.examples[0]!;
    if (decl.default !== undefined) {
      this.tracker.note("spec-default");
      return decl.default;
    }
    if (seen.has(decl.id) || depth > MAX_DEPTH) {
      this.tracker.note("synth");
      return decl.shape.kind === "array" ? [] : {};
    }
    return this.shape(decl, name, depth, new Set([...seen, decl.id]), request);
  }

  private shape(decl: TypeDecl, name: string, depth: number, seen: ReadonlySet<TypeId>, request: boolean): JsonValue {
    const shape: Shape = decl.shape;
    switch (shape.kind) {
      case "object": {
        const out: Record<string, JsonValue> = {};
        // An object that needs one of several sets of fields (anyOf of required lists) gets the first set that is
        // not empty, so the example passes the same check the kit runs before it sends.
        const chosenSet = new Set(shape.requiredOneOf?.find((group) => group.length) ?? []);
        for (const field of shape.fields) {
          if (!field.required && !chosenSet.has(field.wire)) continue;
          if (request && field.access === "readOnly") continue;
          if (!request && field.access === "writeOnly") continue;
          if (field.examples?.length) out[field.wire] = field.examples[0]!;
          else if (field.default !== undefined) {
            this.tracker.note("spec-default");
            out[field.wire] = field.default;
          } else out[field.wire] = this.value(field.type, field.wire, depth + 1, seen, request);
        }
        if (!Object.keys(out).length) this.tracker.note("synth");
        return out;
      }
      case "map":
        this.tracker.note("synth");
        return {};
      case "array": {
        const count = Math.max(1, shape.constraints?.minItems ?? 1);
        const item = this.value(shape.items, name, depth + 1, seen, request);
        return Array.from({ length: count }, () => item);
      }
      case "tuple":
        return shape.prefix.map((use, index) => this.value(use, `${name}${index}`, depth + 1, seen, request));
      case "enum":
        this.tracker.note("synth");
        return shape.values[0] ?? null;
      case "union": {
        const mapping = shape.discriminator ? Object.entries(shape.discriminator.mapping)[0] : undefined;
        if (mapping && shape.discriminator) {
          const [tag, target] = mapping;
          const body = this.value({ id: target, nullable: false, origin: decl.pointer }, name, depth + 1, seen, request);
          if (body && typeof body === "object" && !Array.isArray(body)) return { ...body, [shape.discriminator.property]: tag };
          return body;
        }
        return this.value(shape.variants[0], name, depth + 1, seen, request);
      }
      case "scalar":
        this.tracker.note("synth");
        return synthScalar(shape.scalar, name);
      case "alias":
        return this.value(shape.target, name, depth + 1, seen, request);
    }
  }
}

/**
 * The members of the enum `use` names (through aliases), or undefined when it names none. A spec example or default
 * outside them loses to the synthesized value, the first member: the kit's own CLI and MCP server refuse a value the
 * enum does not hold, so the example they document must be one they accept.
 */
function enumMembers(use: Use, index: GraphIndex): ReadonlyArray<string | number> | undefined {
  let at: Use | undefined = use;
  for (let hops = 0; at && isTypeRef(at) && hops < MAX_DEPTH; hops += 1) {
    const shape: Shape | undefined = index.graph.types.get(at.id)?.shape;
    if (shape?.kind === "enum") return shape.values;
    at = shape?.kind === "alias" ? shape.target : undefined;
  }
  return undefined;
}

/** The parameter's example, else its default, else a synthesized value; `declared` when the spec gave it. */
function paramValue(param: ParamDecl, synth: Synth, index: GraphIndex): { value: JsonValue; declared: boolean } {
  const members = enumMembers(param.type, index);
  const fits = (value: JsonValue): boolean => !members || members.some((member) => member === value);
  const example = param.examples?.find(fits);
  if (example !== undefined) return { value: example, declared: true };
  if (param.default !== undefined && fits(param.default)) {
    synth.tracker.note("spec-default");
    return { value: param.default, declared: true };
  }
  return { value: synth.value(param.type, param.wire, 0, new Set(), true), declared: false };
}

/**
 * A name a credential goes by: password, access_token, webhook_secret, api_key, X-Api-Key, private_key. The last
 * word decides, so a name about a secret is not one (token_type and signature_method are enums, token_id names a
 * token). The words v1's synthesis held secret (src/example-synth.ts).
 */
const SECRET_WORDS = new Set(["password", "passwd", "passphrase", "secret", "token", "credential", "credentials", "otp", "pin", "signature"]);
const KEY_WORDS = new Set(["api", "access", "private", "secret", "signing"]);

function isSecretName(name: string): boolean {
  const list = words(name);
  const last = list.at(-1);
  if (last === undefined) return false;
  if (SECRET_WORDS.has(last)) return true;
  if (last === "key") return list.slice(0, -1).some((word) => KEY_WORDS.has(word));
  return last === "apikey" || last === "accesskey";
}

/**
 * `value` with every string under a secret-named key replaced by `your-<name>`, at any depth. A spec that ships
 * `api_key: "sk_live_..."` as its example would otherwise put a key-shaped value in every doc, example program and
 * help text the kit prints. `key` names the value itself (a parameter, or the field that holds it).
 */
function scrubbed(value: JsonValue, tracker: Tracker, key?: string): JsonValue {
  if (key !== undefined && typeof value === "string" && isSecretName(key)) {
    tracker.note("synth");
    return `your-${words(key).join("-")}`;
  }
  if (Array.isArray(value)) return value.map((item) => scrubbed(item, tracker, key));
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, scrubbed(item, tracker, name)]));
  return value;
}

/** Header names a client sends on its own: the declared credential headers and the idempotency key. */
function clientOwnedHeaders(index: GraphIndex): Set<string> {
  const out = new Set(["authorization", IDEMPOTENCY_HEADER]);
  for (const scheme of index.graph.auth.schemes.values()) {
    if ((scheme.kind === "apiKey" && scheme.in === "header") || scheme.kind === "inferredHeaderKey") out.add(scheme.name.toLowerCase());
  }
  return out;
}

function isEmptyObject(value: JsonValue | undefined): boolean {
  return value !== null && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0;
}

export function exampleValues(node: OperationNode, index: GraphIndex): ExampleValues {
  const tracker = new Tracker();
  const synth = new Synth(index, tracker);
  const owned = clientOwnedHeaders(index);
  const path: Record<string, string | number | boolean> = {};
  const query: Record<string, JsonValue> = {};
  const headers: Record<string, string> = {};
  // A value the spec did not give, or a secret the scrub replaced, is the kit's own: the golden path does not lead
  // with a required header the API would check against a value it never documented (src/client/golden-path.ts).
  const synthesized: string[] = [];
  const valueOf = (param: ParamDecl): JsonValue => {
    const given = paramValue(param, synth, index);
    const value = scrubbed(given.value, tracker, param.wire);
    if (!given.declared || JSON.stringify(value) !== JSON.stringify(given.value)) synthesized.push(`${param.in}:${param.wire}`);
    return value;
  };
  for (const param of node.params) {
    if (param.in === "path") {
      const value = valueOf(param);
      path[param.wire] = isPathScalar(value) ? value : JSON.stringify(value);
    } else if (param.in === "query" && param.required) {
      query[param.wire] = valueOf(param);
    } else if (param.in === "header" && param.required && !owned.has(param.wire.toLowerCase())) {
      const value = valueOf(param);
      headers[param.wire] = isPathScalar(value) ? String(value) : JSON.stringify(value);
    }
  }
  let body: JsonValue | undefined;
  const chosen = sentMedia(node.body);
  if (chosen) {
    if (chosen.examples?.length) body = chosen.type ? synth.fitted(chosen.examples[0]!, chosen.type, "body") : chosen.examples[0]!;
    else body = synth.value(chosen.type, "body", 0, new Set(), true);
    body = scrubbed(body, tracker);
    // An optional body the example puts nothing in is left out: no surface sends an empty object the call does not need,
    // and an optional body whose spec example is null (GitHub's re-run calls) is the call without one, which is what
    // the SDKs send for it; the CLI and MCP refuse a null body where the schema is an object.
    if (!node.body!.required && ((!chosen.examples?.length && isEmptyObject(body)) || body === null)) body = undefined;
  }
  let response: JsonValue | undefined;
  if (node.success && !node.success.empty) {
    const decl = index.response(node.success.response);
    const media = decl.content.find((entry) => entry.mediaType === node.success?.mediaType) ?? decl.content.find((entry) => entry.kind === "json") ?? decl.content[0];
    if (media?.examples?.length) response = scrubbed(media.examples[0]!, tracker);
  }
  return deepFreeze({
    source: tracker.weakest,
    path,
    query,
    headers,
    ...(synthesized.length ? { synthesized } : {}),
    ...(body !== undefined ? { body } : {}),
    ...(response !== undefined ? { response } : {}),
  });
}
