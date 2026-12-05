/** Small helpers the three writers share. */
import { posix } from "node:path";

/** Code point order: the same on every machine and locale. */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function dirOf(module: string): string {
  const dir = posix.dirname(module);
  return dir === "." ? "" : dir;
}

/** The literal width budget: a list or object renders on one line when it fits. */
export const INLINE_WIDTH = 80;

/** Rune count, the width gofmt's tabwriter and editors use for a cell. */
export function runeWidth(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

/** JSON numbers only: NaN and the infinities have no literal in any of the three languages. */
export function numberText(value: number): string {
  if (!Number.isFinite(value)) throw new Error(`codegen: ${value} has no literal`);
  return Object.is(value, -0) ? "0" : String(value);
}

/** An object's entries in insertion order, without undefined values (canonicalJson leaves them out too). */
export function definedEntries(value: { readonly [key: string]: unknown }): [string, import("../../source/json.js").JsonValue][] {
  return Object.entries(value).filter((entry): entry is [string, import("../../source/json.js").JsonValue] => entry[1] !== undefined);
}

/** The segments of a kit-relative module path ("a/b/c" gives a, b, c). A module path is model data, not emitted text. */
export function pathSegments(path: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let slash = path.indexOf("/"); slash >= 0; slash = path.indexOf("/", start)) {
    out.push(path.slice(start, slash));
    start = slash + 1;
  }
  out.push(path.slice(start));
  return out;
}
