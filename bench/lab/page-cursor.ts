// The cursor a list page names for the next page, read off a JSON body. The compare-b lab reads it
// to walk a vendor's list; the check engine never walks by guessing (the SDK under test walks).
import { CURSOR_ENVELOPES, CURSOR_KEYS, NESTED_CURSOR_KEYS } from "../../src/schema.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readPath(value: unknown, path: string): unknown {
  let current: unknown = value;
  for (const part of path.replace(/^\$\./, "").split(".").filter(Boolean)) {
    if (!isRecord(current)) return undefined;
    current = current[part];
  }
  return current;
}

function asCursor(value: unknown): string | undefined {
  if (typeof value === "string" && value) return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

export function cursorFromPage(body: unknown, cursorPath?: string): string | undefined {
  if (cursorPath) {
    return asCursor(readPath(body, cursorPath));
  }
  if (!isRecord(body)) return undefined;
  // The spec may not declare its cursor. CURSOR_KEYS is the one list of names we guess
  // from, shared with the parser, so a wire read and a spec read never disagree.
  for (const key of CURSOR_KEYS) {
    const value = asCursor(body[key]);
    if (value) return value;
  }
  // CURSOR_ENVELOPES is the one list of holders. A `meta.pagination.nextCursor` body is a
  // full list the walk would otherwise end after page one.
  for (const envelope of CURSOR_ENVELOPES) {
    const holder = envelope ? body[envelope] : body;
    if (!isRecord(holder) || !isRecord(holder.pagination)) continue;
    for (const key of NESTED_CURSOR_KEYS) {
      const value = asCursor(holder.pagination[key]);
      if (value) return value;
    }
  }
  return undefined;
}
