import { isRecord } from "./json.js";

/**
 * The one RFC 6901 implementation. Pointers are written in the URI fragment form
 * `$ref` uses, with a leading "#": `#/paths/~1v1~1orders/get`.
 *
 * Two choices are deliberate:
 *
 * - An array is entered only by a decimal index with no leading zero ("0", "12");
 *   "-" and anything else read as absent, as RFC 6901 says for a read.
 * - These functions do not percent-decode. A `$ref` written with percent escapes
 *   (RFC 6901 section 6) is decoded once, by the loader (load.ts
 *   decodeFragmentRefs), when the decoded pointer resolves and the written one
 *   does not; pointers this repository builds are never percent-encoded.
 */

/** RFC 6901 with a leading "#": "#/paths/~1v1~1orders/get". */
export type JsonPointer = `#${string}`;

/** One reference token, escaped: "~" as "~0", "/" as "~1". */
export function escapePointerPart(part: string): string {
  return NEEDS_ESCAPE.test(part) ? part.replace(/~/g, "~0").replace(/\//g, "~1") : part;
}

const NEEDS_ESCAPE = /[~/]/;

/** One reference token, unescaped. "~1" first, so "~01" reads as "~1". */
export function decodePointerPart(part: string): string {
  return part.includes("~") ? part.replace(/~1/g, "/").replace(/~0/g, "~") : part;
}

/** `pointerOf("paths", "/v1/orders", "get")` is "#/paths/~1v1~1orders/get". No parts is "#", the whole document. */
export function pointerOf(...parts: Array<string | number>): JsonPointer {
  return parts.length ? `#/${parts.map((part) => escapePointerPart(String(part))).join("/")}` : "#";
}

/** `pointer` extended by `parts`. */
export function pointerChild(pointer: string, ...parts: Array<string | number>): JsonPointer {
  let out = pointer.startsWith("#") ? pointer : `#${pointer}`;
  for (const part of parts) out = `${out}/${escapePointerPart(String(part))}`;
  return out as JsonPointer;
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

/**
 * The value at `pointer` inside `root`, or `undefined` when any step is absent.
 * Walks the text token by token without building a token list: every `$ref` of
 * every spec is read through here.
 */
export function pointerGet(root: unknown, pointer: string, options?: PointerReadOptions): unknown {
  const body = pointer.startsWith("#") ? pointer.slice(1) : pointer;
  if (!body) return root;
  if (!body.startsWith("/")) return undefined;
  const intoArrays = options?.intoArrays ?? true;
  let cur = root;
  let start = 1;
  for (;;) {
    const end = body.indexOf("/", start);
    const token = decodePointerPart(end === -1 ? body.slice(start) : body.slice(start, end));
    if (Array.isArray(cur)) {
      if (!intoArrays || !ARRAY_INDEX.test(token)) return undefined;
      cur = cur[Number(token)];
    } else if (isRecord(cur) && Object.hasOwn(cur, token)) {
      cur = cur[token];
    } else {
      return undefined;
    }
    if (cur === undefined || end === -1) return cur;
    start = end + 1;
  }
}

/** How many containers a pointerReader remembers before it starts over. */
const READER_LIMIT = 4096;

/**
 * `pointerGet` over one document for a caller that reads many pointers under the same containers, as the
 * lowerer does (every field of a schema, then keys under each field). It remembers the container each read
 * ended in, by the pointer text in front of the last token, so a sibling costs one step instead of a walk from
 * the root. Same answers as `pointerGet(root, pointer)` for a document whose containers are not replaced
 * between reads; a key set or deleted inside a container is seen, because only containers are remembered.
 */
export function pointerReader(root: unknown): (pointer: string) => unknown {
  const containers = new Map<string, unknown>();
  const read = (body: string): unknown => {
    if (!body) return root;
    if (!body.startsWith("/")) return undefined;
    const cut = body.lastIndexOf("/");
    const parent = body.slice(0, cut);
    let container = containers.get(parent);
    if (container === undefined) {
      container = read(parent);
      if (container === undefined) return undefined;
      if (containers.size >= READER_LIMIT) containers.clear();
      containers.set(parent, container);
    }
    const token = decodePointerPart(body.slice(cut + 1));
    if (Array.isArray(container)) return ARRAY_INDEX.test(token) ? container[Number(token)] : undefined;
    return isRecord(container) && Object.hasOwn(container, token) ? container[token] : undefined;
  };
  return (pointer) => read(pointer.startsWith("#") ? pointer.slice(1) : pointer);
}

/** The pointer one level up. The parent of "#" is "#". */
export function pointerParent(pointer: JsonPointer): JsonPointer {
  const cut = pointer.lastIndexOf("/");
  return cut <= 0 ? "#" : pointer.slice(0, cut) as JsonPointer;
}
