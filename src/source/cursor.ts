import type { SourceDocument } from "./document.js";
import { isRecord } from "./json.js";
import type { KeywordContext } from "./keywords.js";
import { pointerChild, type JsonPointer } from "./pointers.js";

/**
 * How the lowerer proves it consumed a keyword. It reads a node only through a
 * cursor; `take` marks a keyword consumed; when it is done with the node it
 * calls `rest()` once and hands every keyword still there to the keyword
 * registry, which turns it into a diagnostic or skips it (design-pr3 4.3). So a
 * keyword is consumed or diagnosed by construction.
 *
 * A cursor never follows `$ref`: refs are refs. A pointer at something that is
 * not an object gives a cursor with no keywords.
 */
export interface NodeCursor {
  readonly pointer: JsonPointer;
  readonly context: KeywordContext;
  /** Returns the value and marks the keyword consumed. */
  take<T = unknown>(keyword: string): T | undefined;
  has(keyword: string): boolean;
  /** Keywords present and not taken. Called once by the lowerer when it is done with the node. */
  rest(): string[];
  /**
   * A cursor on `node[keyword]`, or on `node[keyword][index]` when `index` is
   * given (an array position or a map key). Marks `keyword` consumed. Undefined
   * when that value is not an object.
   */
  child(keyword: string, context: KeywordContext, index?: string | number): NodeCursor | undefined;
}

export function cursorAt(doc: SourceDocument, pointer: JsonPointer, context: KeywordContext): NodeCursor {
  return cursorOn(doc.get(pointer), pointer, context);
}

function cursorOn(node: unknown, pointer: JsonPointer, context: KeywordContext): NodeCursor {
  const record = isRecord(node) ? node : undefined;
  const taken = new Set<string>();
  const hasKeyword = (keyword: string): boolean => record !== undefined && Object.hasOwn(record, keyword) && record[keyword] !== undefined;
  return {
    pointer,
    context,
    take<T = unknown>(keyword: string): T | undefined {
      taken.add(keyword);
      return hasKeyword(keyword) ? (record![keyword] as T) : undefined;
    },
    has: hasKeyword,
    rest(): string[] {
      return record ? Object.keys(record).filter((keyword) => record[keyword] !== undefined && !taken.has(keyword)) : [];
    },
    child(keyword: string, childContext: KeywordContext, index?: string | number): NodeCursor | undefined {
      taken.add(keyword);
      if (!hasKeyword(keyword)) return undefined;
      let value = record![keyword];
      if (index !== undefined) {
        if (Array.isArray(value)) value = typeof index === "number" || /^(?:0|[1-9]\d*)$/.test(index) ? value[Number(index)] : undefined;
        else value = isRecord(value) && Object.hasOwn(value, String(index)) ? value[String(index)] : undefined;
      }
      if (!isRecord(value)) return undefined;
      const at = index === undefined ? pointerChild(pointer, keyword) : pointerChild(pointer, keyword, index);
      return cursorOn(value, at, childContext);
    },
  };
}
