/**
 * Structural comparison of surface types (design-pr8 2.4). Language neutral: whether a widened or changed
 * type breaks a caller is the rule table's call (rules/*.ts), not this file's.
 *
 *   optional(T) and nullable(T) widen T; the reverse narrows.
 *   A union or literal set that gains members widens; one that loses members narrows; both is "changed".
 *   An open literal set or union widens a closed one with the same members.
 *   A literal set widens the primitive of its values ("a" | "b" to string); any and unknown widen everything.
 *   pointer(T) against T is "changed" (Go: both directions break a literal or an assignment).
 *   named compares by ref; opaque compares by text and equals only the same text.
 */
import type { SurfaceSymbol, TypeRef } from "../model.js";

export type TypeRelation = "same" | "widened" | "narrowed" | "changed";
export type TypeResolver = (ref: string, side: "before" | "after") => SurfaceSymbol | undefined;

/** One canonical text per type, used as a set key for union members and as the text a sentence prints. */
export function typeText(type: TypeRef): string {
  switch (type.t) {
    case "prim":
      return type.name;
    case "named":
      return type.ref;
    case "array":
      return `${wrapped(type.of)}[]`;
    case "map":
      return `map<string, ${typeText(type.of)}>`;
    case "tuple":
      return `[${type.of.map(typeText).join(", ")}]`;
    case "union":
      return `${[...type.of].map(typeText).sort().join(" | ")}${type.open ? " | ..." : ""}`;
    case "literal":
      return `${[...type.values].map((value) => JSON.stringify(value)).sort().join(" | ")}${type.open ? " | ..." : ""}`;
    case "optional":
      return `${wrapped(type.of)}?`;
    case "nullable":
      return `${wrapped(type.of)} | null`;
    case "pointer":
      return `*${wrapped(type.of)}`;
    case "opaque":
      return type.text;
  }
}

/**
 * The text a sentence prints: typeText, with a named ref shown by its last word ("c:Bank" is "Bank",
 * "i:c:NewWidget/p.color" is "color") instead of the graph's id.
 */
export function typeLabel(type: TypeRef): string {
  return typeText(mapNamed(type));
}

function shortRef(ref: string): string {
  const last = ref.split("/").pop() ?? ref;
  return last.replace(/^(?:[a-z]:)+/, "").replace(/^p\./, "");
}

function mapNamed(type: TypeRef): TypeRef {
  switch (type.t) {
    case "named":
      return { t: "named", ref: shortRef(type.ref) };
    case "array":
    case "map":
    case "optional":
    case "nullable":
    case "pointer":
      return { ...type, of: mapNamed(type.of) };
    case "tuple":
      return { t: "tuple", of: type.of.map(mapNamed) };
    case "union":
      return { t: "union", of: type.of.map(mapNamed), open: type.open };
    default:
      return type;
  }
}

function wrapped(type: TypeRef): string {
  const text = typeText(type);
  return type.t === "union" || type.t === "literal" || type.t === "nullable" ? `(${text})` : text;
}

/** Combines the relations of two parts of one type. */
export function combine(left: TypeRelation, right: TypeRelation): TypeRelation {
  if (left === right) return left;
  if (left === "same") return right;
  if (right === "same") return left;
  return "changed";
}

function invert(relation: TypeRelation): TypeRelation {
  return relation === "widened" ? "narrowed" : relation === "narrowed" ? "widened" : relation;
}

/** How a set relates: after a superset of before widens, a subset narrows. */
function setRelation(before: ReadonlySet<string>, after: ReadonlySet<string>): TypeRelation {
  const lost = [...before].some((key) => !after.has(key));
  const gained = [...after].some((key) => !before.has(key));
  if (lost && gained) return "changed";
  if (lost) return "narrowed";
  if (gained) return "widened";
  return "same";
}

function openRelation(before: boolean, after: boolean): TypeRelation {
  return before === after ? "same" : after ? "widened" : "narrowed";
}

function literalKey(value: string | number | boolean): string {
  return JSON.stringify(value);
}

/** The primitive every value of a literal set belongs to, when there is one. */
function literalPrim(values: readonly (string | number | boolean)[]): "string" | "number" | "integer" | "boolean" | undefined {
  if (values.length === 0) return undefined;
  if (values.every((value) => typeof value === "string")) return "string";
  if (values.every((value) => typeof value === "boolean")) return "boolean";
  if (values.every((value) => typeof value === "number")) return values.every((value) => Number.isInteger(value)) ? "integer" : "number";
  return undefined;
}

const TOP = new Set(["any", "unknown"]);

export function relate(before: TypeRef, after: TypeRef, resolve: TypeResolver): TypeRelation {
  if (typeText(before) === typeText(after) && before.t === after.t) {
    if (before.t !== "named") return "same";
  }
  // Top types.
  const beforeTop = before.t === "prim" && TOP.has(before.name);
  const afterTop = after.t === "prim" && TOP.has(after.name);
  if (beforeTop && afterTop) return "same";
  if (afterTop) return "widened";
  if (beforeTop) return "narrowed";

  // Wrappers that admit more values: optional and nullable.
  for (const wrapper of ["optional", "nullable"] as const) {
    if (before.t === wrapper && after.t === wrapper) return relate(before.of, after.of, resolve);
    if (after.t === wrapper && before.t !== wrapper) {
      const inner = relate(before, after.of, resolve);
      return inner === "same" || inner === "widened" ? "widened" : "changed";
    }
    if (before.t === wrapper && after.t !== wrapper) {
      const inner = relate(before.of, after, resolve);
      return inner === "same" || inner === "narrowed" ? "narrowed" : "changed";
    }
  }

  if (before.t === "pointer" || after.t === "pointer") {
    if (before.t === "pointer" && after.t === "pointer") return relate(before.of, after.of, resolve);
    return "changed";
  }

  if (before.t === "literal" && after.t === "literal") {
    return combine(
      setRelation(new Set(before.values.map(literalKey)), new Set(after.values.map(literalKey))),
      openRelation(before.open, after.open),
    );
  }
  if (before.t === "literal" && after.t === "prim") {
    const prim = literalPrim(before.values);
    return prim === after.name || (prim === "integer" && after.name === "number") ? "widened" : "changed";
  }
  if (before.t === "prim" && after.t === "literal") return invert(relate(after, before, resolve));

  if (before.t === "union" && after.t === "union") {
    return combine(
      setRelation(new Set(before.of.map(typeText)), new Set(after.of.map(typeText))),
      openRelation(before.open, after.open),
    );
  }
  if (after.t === "union") return after.of.some((member) => relate(before, member, resolve) === "same") ? "widened" : "changed";
  if (before.t === "union") return before.of.some((member) => relate(member, after, resolve) === "same") ? "narrowed" : "changed";

  if (before.t === "prim" && after.t === "prim") return before.name === after.name ? "same" : "changed";
  if ((before.t === "array" && after.t === "array") || (before.t === "map" && after.t === "map")) return relate(before.of, after.of, resolve);
  if (before.t === "tuple" && after.t === "tuple") {
    if (before.of.length !== after.of.length) return "changed";
    return before.of.reduce<TypeRelation>((acc, item, i) => combine(acc, relate(item, after.of[i]!, resolve)), "same");
  }
  if (before.t === "named" && after.t === "named") {
    if (before.ref === after.ref) return "same";
    // Two refs are one type when both sides resolve to the same symbol, or one is declared an alias of the other.
    const left = resolve(before.ref, "before");
    const right = resolve(after.ref, "after");
    if (left && right && (left.aliasOf === right.id || right.aliasOf === left.id)) return "same";
    return "changed";
  }
  if (before.t === "opaque" && after.t === "opaque") return before.text === after.text ? "same" : "changed";
  return "changed";
}
