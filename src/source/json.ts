/**
 * The one copy of the small JSON helpers every reader of a spec document needs.
 * A spec is parsed into plain values; these name the shapes and narrow them.
 */

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** An object node of a parsed document. Values are not narrowed: a document is input, not a promise. */
export type JsonObject = Record<string, unknown>;

/** A plain object: not null, not an array. */
export function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The value when it is a string, else `fallback`. */
export function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}
