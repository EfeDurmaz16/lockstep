// Small text helpers the whole reader shares: snippet cuts, plurals, file stems, cached regular
// expressions and the offset-to-line index. Pure functions over strings: nothing here knows a
// language, a model type or a syntax tree, so any file under src/read may import it.

/** An unread site's snippet is at most this many characters (UnreadSite.snippet in model.ts). */
export const SNIPPET_MAX = 160;

/** The text cut to `max` characters, ending in "..." when it was cut. */
export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

/** "1 file", "3 files". */
export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** A file's name with no folder and no extension: "lib/user.ts" is "user". */
export function fileStem(rel: string): string {
  return (rel.split("/").pop() ?? rel).replace(/\.[^.]+$/, "");
}

const REGEX_CACHE = new Map<string, RegExp>();

/** One compiled RegExp per source and flags. lastIndex is reset on every call, so a global pattern can be reused. */
export function cachedRegex(source: string, flags = ""): RegExp {
  const key = `${flags}/${source}`;
  let re = REGEX_CACHE.get(key);
  if (!re) {
    re = new RegExp(source, flags);
    REGEX_CACHE.set(key, re);
  }
  re.lastIndex = 0;
  return re;
}

/** The largest index whose value is at most `at` in an ascending list, or -1 when none is. */
export function floorIndex(values: readonly number[], at: number): number {
  let low = -1;
  let high = values.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (values[mid]! <= at) low = mid;
    else high = mid - 1;
  }
  return low;
}

/** The line starts of one text, so an offset finds its line by binary search. */
export class LineIndex {
  /** Offset of the first character of each line; starts[0] is 0. */
  readonly starts: number[] = [0];

  constructor(text: string) {
    for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) this.starts.push(at + 1);
  }

  /** 0-based line of an offset. */
  lineOf(offset: number): number {
    return Math.max(0, floorIndex(this.starts, offset));
  }

  /** 1-based line number of an offset. */
  lineAt(offset: number): number {
    return this.lineOf(offset) + 1;
  }

  /** Offset of the first character of a 0-based line; a line past the end gives the last line's start. */
  startOf(line: number): number {
    return this.starts[Math.min(line, this.starts.length - 1)]!;
  }
}
