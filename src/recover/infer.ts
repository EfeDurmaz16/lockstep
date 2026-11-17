// Schema inference from observed JSON values.
//
// A Shape accumulates every value seen at one position (a response body, a
// property, an array item) across all samples, and remembers counts, so the
// rules that turn it into a schema can be strict about evidence:
//
//   required   present in every object sample (request bodies need two samples)
//   nullable   null was seen next to another type; null alone types nothing
//   enum       2 to 12 identifier-like values, each value seen on average twice,
//              and at least 6 values seen in all
//   format     every non-redacted string matches (date-time, date, uuid, email, uri)
//   map        the keys themselves look like ids, so they are data, not fields
//
// Nothing is closed or required on thin evidence without saying so: every
// property carries x-lockstep-source with its sample count and confidence.
import { REDACTED } from "./redact.js";
import type { Confidence, Provenance } from "./types.js";

export type Kind = "string" | "integer" | "number" | "boolean" | "array" | "object";

export interface Shape {
  /** Values observed here, nulls included. */
  count: number;
  nulls: number;
  kinds: Map<Kind, number>;
  sources: Set<string>;
  strings?: { values: Map<string, number>; overflow: boolean; formats: Map<string, number>; redacted: number; total: number };
  object?: { count: number; props: Map<string, Shape>; presence: Map<string, number> };
  array?: { count: number; empty: number; items?: Shape };
}

export const ENUM_MIN_SAMPLES = 6;
export const ENUM_MAX_VALUES = 12;
const MAX_TRACKED_VALUES = 64;
const ENUM_VALUE = /^[A-Za-z][A-Za-z0-9_.-]{0,39}$/;

const FORMATS: Array<[string, RegExp]> = [
  ["date-time", /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/],
  ["date", /^\d{4}-\d{2}-\d{2}$/],
  ["uuid", /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i],
  ["email", /^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$/],
  ["uri", /^https?:\/\/[^\s]+$/],
];

/** A key that is an identifier value (a map keyed by id), not a field name. */
const ID_KEY = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{24,})$/i;

export function emptyShape(): Shape {
  return { count: 0, nulls: 0, kinds: new Map(), sources: new Set() };
}

function bump<K>(map: Map<K, number>, key: K, by = 1): void {
  map.set(key, (map.get(key) ?? 0) + by);
}

/** Add one observed value to a shape (creating it when absent) and return the shape. */
export function observe(shape: Shape | undefined, value: unknown, source: string): Shape {
  const out = shape ?? emptyShape();
  out.count += 1;
  out.sources.add(source);
  if (value === null || value === undefined) {
    out.nulls += 1;
    return out;
  }
  if (Array.isArray(value)) {
    bump(out.kinds, "array");
    out.array ??= { count: 0, empty: 0 };
    out.array.count += 1;
    if (value.length === 0) out.array.empty += 1;
    for (const item of value) out.array.items = observe(out.array.items, item, source);
    return out;
  }
  switch (typeof value) {
    case "object": {
      bump(out.kinds, "object");
      out.object ??= { count: 0, props: new Map(), presence: new Map() };
      out.object.count += 1;
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        bump(out.object.presence, key);
        out.object.props.set(key, observe(out.object.props.get(key), item, source));
      }
      return out;
    }
    case "number":
      bump(out.kinds, Number.isInteger(value) ? "integer" : "number");
      return out;
    case "boolean":
      bump(out.kinds, "boolean");
      return out;
    case "string": {
      bump(out.kinds, "string");
      out.strings ??= { values: new Map(), overflow: false, formats: new Map(), redacted: 0, total: 0 };
      out.strings.total += 1;
      if (value === REDACTED || value.includes(REDACTED)) {
        out.strings.redacted += 1;
        return out;
      }
      if (out.strings.values.has(value) || out.strings.values.size < MAX_TRACKED_VALUES) bump(out.strings.values, value);
      else out.strings.overflow = true;
      for (const [name, pattern] of FORMATS) {
        if (pattern.test(value)) {
          bump(out.strings.formats, name);
          break;
        }
      }
      return out;
    }
    default:
      return out;
  }
}

/** Merge two shapes observed at positions that mean the same thing (one entity seen in two operations). */
export function mergeShapes(a: Shape | undefined, b: Shape | undefined): Shape | undefined {
  if (!a) return b;
  if (!b) return a;
  const out: Shape = { count: a.count + b.count, nulls: a.nulls + b.nulls, kinds: new Map(a.kinds), sources: new Set([...a.sources, ...b.sources]) };
  for (const [kind, count] of b.kinds) bump(out.kinds, kind, count);
  if (a.strings || b.strings) {
    const left = a.strings ?? { values: new Map(), overflow: false, formats: new Map(), redacted: 0, total: 0 };
    const right = b.strings ?? { values: new Map(), overflow: false, formats: new Map(), redacted: 0, total: 0 };
    const values = new Map(left.values);
    let overflow = left.overflow || right.overflow;
    for (const [value, count] of right.values) {
      if (values.has(value) || values.size < MAX_TRACKED_VALUES) bump(values, value, count);
      else overflow = true;
    }
    const formats = new Map(left.formats);
    for (const [name, count] of right.formats) bump(formats, name, count);
    out.strings = { values, overflow, formats, redacted: left.redacted + right.redacted, total: left.total + right.total };
  }
  if (a.object || b.object) {
    const left = a.object ?? { count: 0, props: new Map(), presence: new Map() };
    const right = b.object ?? { count: 0, props: new Map(), presence: new Map() };
    const props = new Map<string, Shape>();
    for (const key of new Set([...left.props.keys(), ...right.props.keys()])) props.set(key, mergeShapes(left.props.get(key), right.props.get(key))!);
    const presence = new Map(left.presence);
    for (const [key, count] of right.presence) bump(presence, key, count);
    out.object = { count: left.count + right.count, props, presence };
  }
  if (a.array || b.array) {
    const left = a.array ?? { count: 0, empty: 0 };
    const right = b.array ?? { count: 0, empty: 0 };
    const items = mergeShapes(left.items, right.items);
    out.array = { count: left.count + right.count, empty: left.empty + right.empty, ...(items ? { items } : {}) };
  }
  return out;
}

export function confidenceFor(samples: number): Confidence {
  return samples >= 5 ? "high" : samples >= 2 ? "medium" : "low";
}

export interface SchemaContext {
  /** Request bodies need more than one sample before a field is required. */
  role: "request" | "response";
  /** Entity signatures (sorted property names) that are named components, emitted as $ref. */
  refs?: Map<string, string>;
  /** Called for every field seen with more than one type, and every closed enum. */
  onConflict?: (pointer: string, kinds: Kind[]) => void;
  onEnum?: (pointer: string, values: Record<string, number>) => void;
}

function sortedSources(shape: Shape): string[] {
  return [...shape.sources];
}

export function provenanceOf(shape: Shape, note?: string, extra: Partial<Provenance> = {}): Provenance {
  return { sources: sortedSources(shape), samples: shape.count, confidence: confidenceFor(shape.count), ...(note ? { note } : {}), ...extra };
}

/** Fields that name or identify things are never enums, however often a value repeats. */
const NOT_ENUM_FIELD = /(^|[._-])(id|ids|uuid|key|token|names?|title|email|url|uri|href|slug|sku|path|description|labels?|tags?|keywords?|categories|category|topics?|cursor|hash|sha)$|[a-z]Id$/i;
const ID_VALUE = /^[A-Za-z]{1,12}_[A-Za-z0-9]*\d[A-Za-z0-9]*$|\d{3,}/;

function enumValues(shape: Shape, pointer: string): Record<string, number> | undefined {
  const field = pointer.split(/[.[\]{}]/).filter(Boolean).at(-1) ?? "";
  if (NOT_ENUM_FIELD.test(field)) return undefined;
  const strings = shape.strings;
  if (!strings || strings.overflow) return undefined;
  if (shape.kinds.size !== 1) return undefined;
  const values = [...strings.values.entries()];
  const seen = values.reduce((sum, [, count]) => sum + count, 0);
  if (values.length < 2 || values.length > ENUM_MAX_VALUES) return undefined;
  if (seen < Math.max(ENUM_MIN_SAMPLES, 2 * values.length)) return undefined;
  if (!values.every(([value]) => ENUM_VALUE.test(value) && !ID_VALUE.test(value))) return undefined;
  if (strings.formats.size) return undefined;
  return Object.fromEntries(values.sort((a, b) => a[0].localeCompare(b[0])));
}

function formatOf(shape: Shape): string | undefined {
  const strings = shape.strings;
  if (!strings) return undefined;
  const plain = strings.total - strings.redacted;
  if (plain <= 0) return undefined;
  for (const [name, count] of strings.formats) if (count === plain) return name;
  return undefined;
}

function scalarSchema(kind: Kind, shape: Shape, pointer: string, context: SchemaContext): Record<string, unknown> {
  switch (kind) {
    case "string": {
      const out: Record<string, unknown> = { type: "string" };
      const format = formatOf(shape);
      if (format) out.format = format;
      const values = enumValues(shape, pointer);
      if (values) {
        out.enum = Object.keys(values);
        context.onEnum?.(pointer, values);
      }
      return out;
    }
    case "integer":
    case "number":
    case "boolean":
      return { type: kind };
    case "array": {
      const items = shape.array?.items;
      return { type: "array", items: items ? schemaFor(items, context, `${pointer}[]`) : {} };
    }
    case "object":
      return objectSchema(shape, pointer, context);
  }
}

function isMap(shape: Shape): boolean {
  const props = shape.object ? [...shape.object.props.keys()] : [];
  return props.length >= 2 && props.filter((key) => ID_KEY.test(key)).length / props.length >= 0.8;
}

function objectSchema(shape: Shape, pointer: string, context: SchemaContext): Record<string, unknown> {
  const object = shape.object!;
  if (isMap(shape)) {
    let values: Shape | undefined;
    for (const value of object.props.values()) values = mergeShapes(values, value);
    return { type: "object", additionalProperties: values ? schemaFor(values, context, `${pointer}{}`) : true, "x-lockstep-source": provenanceOf(shape, "keys look like ids, so this is read as a map") };
  }
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const key of [...object.props.keys()]) {
    const child = object.props.get(key)!;
    const present = object.presence.get(key) ?? 0;
    const schema = schemaFor(child, context, `${pointer}.${key}`);
    const always = present === object.count && (context.role === "response" || object.count >= 2);
    if (always) required.push(key);
    const optionalNote = present < object.count ? `present in ${present} of ${object.count} samples` : undefined;
    const provenance = (schema["x-lockstep-source"] as Provenance | undefined) ?? provenanceOf(child);
    // A field no sample carried was named by an SDK or docs page; say that, not "present in 0 of 1".
    if (present === 0) Object.assign(provenance, { confidence: "low", note: `named by source code or docs; never observed${schema.type ? "" : ", so the type is unknown"}` });
    else if (optionalNote && !provenance.note) provenance.note = optionalNote;
    properties[key] = schema.$ref ? { ...schema } : { ...schema, "x-lockstep-source": provenance };
  }
  return {
    type: "object",
    properties,
    ...(required.length ? { required } : {}),
  };
}

/**
 * Turn a shape into an OpenAPI 3.1 schema with provenance on it. An object whose
 * signature names a component becomes a $ref, unless it is the component being defined.
 */
export function schemaFor(shape: Shape, context: SchemaContext, pointer = "$", defining = false): Record<string, unknown> {
  const key = context.refs?.size ? signature(shape) : undefined;
  const ref = key ? context.refs!.get(key) : undefined;
  if (ref && !defining) return { $ref: `#/components/schemas/${ref}` };
  const kinds = [...shape.kinds.keys()];
  const nullable = shape.nulls > 0;
  if (kinds.length === 0) {
    return { "x-lockstep-source": provenanceOf(shape, nullable ? "only null was observed, so the type is unknown" : "no value was observed, so the type is unknown", { confidence: "low" }) };
  }
  // integer and number seen together are one number.
  const merged = kinds.includes("integer") && kinds.includes("number") ? kinds.filter((kind) => kind !== "integer") : kinds;
  if (merged.length === 1) {
    const schema = scalarSchema(merged[0]!, shape, pointer, context);
    if (nullable) {
      if (typeof schema.type === "string") schema.type = [schema.type, "null"];
      if (Array.isArray(schema.enum)) schema.enum = [...(schema.enum as unknown[]), null];
    }
    return { ...schema, "x-lockstep-source": (schema["x-lockstep-source"] as Provenance | undefined) ?? provenanceOf(shape) };
  }
  context.onConflict?.(pointer, merged);
  const variants = merged.map((kind) => scalarSchema(kind, shape, pointer, context));
  if (nullable) variants.push({ type: "null" });
  const counts = merged.map((kind) => `${kind} ${shape.kinds.get(kind)}`).join(", ");
  return { anyOf: variants, "x-lockstep-source": provenanceOf(shape, `seen as ${counts}`, { confidence: "low" }) };
}

/** Sorted property names: the identity two observed objects must share to be one entity. */
export function signature(shape: Shape): string | undefined {
  if (!shape.object || shape.kinds.size !== 1 || isMap(shape)) return undefined;
  const keys = [...shape.object.props.keys()].sort();
  return keys.length ? keys.join(",") : undefined;
}

/** Observe a scalar wire value (query, form field, path segment) as its most likely JSON type. */
export function observeWireValue(shape: Shape | undefined, raw: string, source: string, name: string): Shape {
  // Cursors and ids are opaque strings even when they happen to be digits.
  if (/(cursor|token|after|before|id|key|sha|hash|code|ref)$/i.test(name) || raw === "") return observe(shape, raw, source);
  if (/^-?\d{1,15}$/.test(raw)) return observe(shape, Number(raw), source);
  if (/^-?\d+\.\d+$/.test(raw)) return observe(shape, Number(raw), source);
  if (raw === "true" || raw === "false") return observe(shape, raw === "true", source);
  return observe(shape, raw, source);
}
