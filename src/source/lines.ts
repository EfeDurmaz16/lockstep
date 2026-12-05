import { isMap, isScalar, isSeq, lineCounter, parseDocument, type Node } from "./yaml.js";

/**
 * A spec text read with its line numbers, for readers that point at the line a
 * value was written on (a pull request annotation). YAML and JSON both parse
 * here, since JSON is YAML. The root is the plain document, as written: no
 * overlay, no bundling.
 */
export interface SpecLines {
  readonly root: unknown;
  /** The text parsed with no error, so `root` is what parseSpecText reads (a caller may hand it to the loader as `parsed`). */
  readonly clean: boolean;
  /** 1-based line of the deepest node on `pointer` (unescaped tokens) that exists, and how many tokens resolved. */
  locate(pointer: readonly string[]): { line: number; depth: number } | undefined;
}

export function specLines(text: string): SpecLines {
  const counter = lineCounter();
  const doc = parseDocument(text, { lineCounter: counter, keepSourceTokens: false });
  const top = doc.contents as Node | null;
  const lineAt = (offset: number): number => counter.linePos(offset).line;

  const locate = (pointer: readonly string[]): { line: number; depth: number } | undefined => {
    let node: Node | null | undefined = top;
    let best: { line: number; depth: number } | undefined;
    for (let depth = 0; depth < pointer.length; depth += 1) {
      const segment = pointer[depth] ?? "";
      if (isMap(node)) {
        const pair = node.items.find((item) => isScalar(item.key) && String(item.key.value) === segment);
        if (!pair) return best;
        const key = pair.key as Node;
        if (key.range) best = { line: lineAt(key.range[0]), depth: depth + 1 };
        node = pair.value as Node | null;
        continue;
      }
      if (isSeq(node)) {
        const index = Number(segment);
        const item: Node | undefined = Number.isInteger(index) ? (node.items[index] as Node | undefined) : undefined;
        if (!item) return best;
        if (item.range) best = { line: lineAt(item.range[0]), depth: depth + 1 };
        node = item;
        continue;
      }
      return best;
    }
    return best;
  };

  return { root: doc.toJS() as unknown, clean: doc.errors.length === 0, locate };
}
