// Small readers shared by the legacy adapters. Each adapter takes the JSON a command prints
// today, as `unknown`, and refuses a shape it does not recognize instead of guessing.

export type Json = Record<string, unknown>;

export function asObject(value: unknown, what: string): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${what} must be a JSON object`);
  return value as Json;
}

export function asArray(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${what} must be an array`);
  return value;
}

export function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Upper-case code segment from a kind: "missing-in-sdk" to "MISSING-IN-SDK", "request.path" to "REQUEST-PATH". */
export function codePart(text: string): string {
  const part = text.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return part || "UNKNOWN";
}

/** "GET /orders/{id}" when the text already is a method and a path template. */
export function asOperationKey(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const match = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE|QUERY) (\/\S*)$/i.exec(text.trim());
  return match ? `${match[1]!.toUpperCase()} ${match[2]}` : undefined;
}

/** One sentence: the first line, without a trailing period added twice. */
export function sentence(...parts: Array<string | undefined>): string {
  const text = parts
    .filter((part): part is string => Boolean(part && part.trim()))
    .map((part) => part.trim().split("\n")[0]!.replace(/[.\s]+$/, ""))
    .join(": ");
  return text ? `${text}.` : "";
}
