import type { SourceDocument } from "../../source/document.js";
import { isRecord } from "../../source/json.js";
import type { JsonPointer } from "../../source/pointers.js";

/**
 * A local `$ref` followed until it stops: a security scheme, path item,
 * callback or request body may itself be a reference. Returns the value and
 * the pointer where it actually is, so cursors and facts point at the
 * declaration. A remote or unresolvable ref, or a cycle, stops at the last
 * value reached.
 */
export function followLocalRef(doc: SourceDocument, raw: unknown, at: JsonPointer): { value: unknown; pointer: JsonPointer } {
  let value = raw;
  let pointer = at;
  const seen = new Set<string>();
  while (isRecord(value) && typeof value.$ref === "string" && value.$ref.startsWith("#") && !seen.has(value.$ref)) {
    seen.add(value.$ref);
    const next = doc.get(value.$ref);
    if (next === undefined) break;
    pointer = value.$ref as JsonPointer;
    value = next;
  }
  return { value, pointer };
}
