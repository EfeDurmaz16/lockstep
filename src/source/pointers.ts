import { isRecord } from "./json.js";

/**
 * The one RFC 6901 implementation. Pointers are written in the URI fragment form
 * `$ref` uses, with a leading "#": `#/paths/~1v1~1orders/get`.
 *
 * Two choices are deliberate:
 *
 * - An array is entered only by a decimal index with no leading zero ("0", "12");
 *   "-" and anything else read as absent, as RFC 6901 says for a read.
 * - The fragment is not percent-decoded. RFC 6901 section 6 says a fragment
 *   pointer should be, but no reader in this repository ever did, and decoding
 *   would make a `$ref` that read as unresolved before resolve now. That is a
 *   model change, made on purpose in its own commit if it is ever made.
 */

/** RFC 6901 with a leading "#": "#/paths/~1v1~1orders/get". */
export type JsonPointer = `#${string}`;

/** One reference token, escaped: "~" as "~0", "/" as "~1". */
export function escapePointerPart(part: string): string {
  return part.replace(/~/g, "~0").replace(/\//g, "~1");
}

/** One reference token, unescaped. "~1" first, so "~01" reads as "~1". */
export function decodePointerPart(part: string): string {
  return part.replace(/~1/g, "/").replace(/~0/g, "~");
}

/** `pointerOf("paths", "/v1/orders", "get")` is "#/paths/~1v1~1orders/get". No parts is "#", the whole document. */
export function pointerOf(...parts: Array<string | number>): JsonPointer {
  return parts.length ? `#/${parts.map((part) => escapePointerPart(String(part))).join("/")}` : "#";
}

/** `pointer` extended by `parts`. */
export function pointerChild(pointer: string, ...parts: Array<string | number>): JsonPointer {
  const head = pointer.startsWith("#") ? pointer : `#${pointer}`;
  if (!parts.length) return head as JsonPointer;
  const tail = parts.map((part) => escapePointerPart(String(part))).join("/");
  return head === "#" ? `#/${tail}` : `${head}/${tail}` as JsonPointer;
}

/**
 * The unescaped reference tokens. "#" and "" are the whole document (no tokens);
 * "#/" is the one token "" (the key that is the empty string). A pointer is read
 * with or without the leading "#". `undefined` for text that is not a pointer.
 */
export function pointerTokens(pointer: string): string[] | undefined {
  const body = pointer.startsWith("#") ? pointer.slice(1) : pointer;
  if (!body) return [];
  if (!body.startsWith("/")) return undefined;
  return body.slice(1).split("/").map(decodePointerPart);
}

/** The unescaped reference tokens; text that is not a pointer has none. */
export function pointerParts(pointer: string): string[] {
  return pointerTokens(pointer) ?? [];
}

const ARRAY_INDEX = /^(?:0|[1-9]\d*)$/;

export interface PointerReadOptions {
  /**
   * Default true. False reads an array step as absent. Only the v1 parser
   * (`src/parse.ts`) sets it: it never followed a `$ref` into an array, and
   * following them changes its IR (PagerDuty writes `#/components/schemas/Tag/allOf/0`
   * 33 times). The graph reads them, as RFC 6901 says.
   */
  intoArrays?: boolean;
}

/** The value at `pointer` inside `root`, or `undefined` when any step is absent. */
export function pointerGet(root: unknown, pointer: string, options: PointerReadOptions = {}): unknown {
  const tokens = pointerTokens(pointer);
  if (!tokens) return undefined;
  const intoArrays = options.intoArrays ?? true;
  let cur = root;
  for (const token of tokens) {
    if (Array.isArray(cur)) {
      if (!intoArrays) return undefined;
      if (!ARRAY_INDEX.test(token)) return undefined;
      cur = cur[Number(token)];
    } else if (isRecord(cur) && Object.hasOwn(cur, token)) {
      cur = cur[token];
    } else {
      return undefined;
    }
    if (cur === undefined) return undefined;
  }
  return cur;
}

/** The pointer one level up. The parent of "#" is "#". */
export function pointerParent(pointer: JsonPointer): JsonPointer {
  const cut = pointer.lastIndexOf("/");
  return cut <= 0 ? "#" : pointer.slice(0, cut) as JsonPointer;
}
