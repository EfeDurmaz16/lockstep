/**
 * Text to a typed value (design-pr7 4.4): text from argv or an environment variable becomes the value its use asks
 * for, checked by the kit validator in core/shapes.ts.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import type { ScalarRow, UseRow } from "./row.js";
import { describeUse, isPlainObject, resolveUse, validateValue, type Resolved, type TypeLookup } from "./shapes.js";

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
