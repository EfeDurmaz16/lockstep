/**
 * The packed form of the kit table's files (format 2; the reader is Unpacker in src/kit-runtime/core/row.ts). A
 * value is written as a token: strings by reference into a sorted, front-coded list per file, objects by the
 * position of their key list in one list all files share (index.json `keys`), and every object or array a file
 * uses more than once written once, in the file's `values`, and referred to after that. Decoding gives back
 * exactly what JSON.parse(JSON.stringify(value)) gives.
 *
 * Deterministic: the same values in the same order give the same text. Pure: no file read, no environment.
 */
import {
  PACK_ARRAY,
  PACK_DIGITS,
  PACK_FALSE,
  PACK_NULL,
  PACK_OBJECT,
  PACK_PREFIX_BASE,
  PACK_PREFIX_MAX,
  PACK_REF,
  PACK_TRUE,
  type TablePackedFile,
} from "../kit-runtime/core/row.js";

/** A number as token digits: high digits first, five bits each, every digit but the last offset by 32. */
export function packNumber(n: number): string {
  if (!Number.isInteger(n) || n < 0) throw new Error(`pack: ${n} is not a position`);
  let out = PACK_DIGITS[n % 32]!;
  for (let rest = Math.floor(n / 32); rest > 0; rest = Math.floor(rest / 32)) out = PACK_DIGITS[32 + (rest % 32)]! + out;
  return out;
}

/** Sorted strings, front coded: each keeps what it shares with the one before (at most PACK_PREFIX_MAX characters). */
export function packStrings(sorted: readonly string[]): string[] {
  let previous = "";
  return sorted.map((text) => {
    const most = Math.min(previous.length, text.length, PACK_PREFIX_MAX);
    let kept = 0;
    while (kept < most && previous.charCodeAt(kept) === text.charCodeAt(kept)) kept += 1;
    previous = text;
    return String.fromCharCode(PACK_PREFIX_BASE + kept) + text.slice(kept);
  });
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Node kinds. A literal (null, false, true) is not a node: its reference is -1 - its code. */
const STRING = 0;
const NUMBER = 1;
const OBJECT = 2;
const ARRAY = 3;

/** The distinct values of one file: each object, array, string and number once. */
class FileNodes {
  readonly kind: number[] = [];
  /** The string or number; for an object or array, its children's references. */
  readonly data: Array<string | number | number[]> = [];
  /** An object's key list (a position in KeyLists), else -1. */
  readonly keyList: number[] = [];
  /** How many parents refer to the node (the roots are not counted). */
  readonly uses: number[] = [];
  readonly roots: number[][] = [];
  private readonly ids = new Map<string, number>();
  private readonly lists: KeyLists;

  constructor(lists: KeyLists) {
    this.lists = lists;
  }

  add(value: unknown): number {
    if (value === null || value === undefined || typeof value === "function" || typeof value === "symbol") return -1 - PACK_NULL;
    if (value === false) return -1 - PACK_FALSE;
    if (value === true) return -1 - PACK_TRUE;
    if (typeof value === "string") return this.node(`s${value}`, STRING, value, -1, []);
    if (typeof value === "number") return Number.isFinite(value) ? this.node(`n${JSON.stringify(value)}`, NUMBER, value, -1, []) : -1 - PACK_NULL;
    if (Array.isArray(value)) {
      // Array.from reads a hole as undefined, which JSON writes as null.
      const kids = Array.from(value as unknown[], (item) => this.add(item));
      return this.node(`a${kids.join(",")}`, ARRAY, kids, -1, kids);
    }
    if (typeof value === "object") {
      const record = value as Record<string, unknown>;
      // JSON.stringify leaves out a key whose value it cannot write.
      const keys = Object.keys(record).filter((key) => {
        const item = record[key];
        return item !== undefined && typeof item !== "function" && typeof item !== "symbol";
      });
      const list = this.lists.id(keys);
      const kids = keys.map((key) => this.add(record[key]));
      return this.node(`o${list}:${kids.join(",")}`, OBJECT, kids, list, kids);
    }
    throw new Error(`pack: cannot write a ${typeof value}`);
  }

  private node(key: string, kind: number, data: string | number | number[], keyList: number, kids: readonly number[]): number {
    let id = this.ids.get(key);
    if (id === undefined) {
      id = this.kind.length;
      this.ids.set(key, id);
      this.kind.push(kind);
      this.data.push(data);
      this.keyList.push(keyList);
      this.uses.push(0);
      for (const kid of kids) if (kid >= 0) this.uses[kid]! += 1;
      if (kind === OBJECT) this.lists.count(keyList);
    }
    return id;
  }
}

/** The key lists of every file's objects, most used first. */
class KeyLists {
  private readonly ids = new Map<string, number>();
  private readonly lists: string[][] = [];
  private readonly counts: number[] = [];
  private order: number[] | undefined;

  id(keys: string[]): number {
    const text = keys.join("\u0000");
    let id = this.ids.get(text);
    if (id === undefined) {
      id = this.lists.length;
      this.ids.set(text, id);
      this.lists.push(keys);
      this.counts.push(0);
    }
    return id;
  }

  count(id: number): void {
    this.counts[id]! += 1;
  }

  /** Fixes the order: the lists most objects use first, ties by their text. */
  finish(): string[][] {
    const text = (id: number): string => this.lists[id]!.join("\u0000");
    const sorted = this.lists.map((_, id) => id).sort((a, b) => this.counts[b]! - this.counts[a]! || compareText(text(a), text(b)));
    this.order = [];
    sorted.forEach((id, position) => (this.order![id] = position));
    return sorted.map((id) => this.lists[id]!);
  }

  position(id: number): number {
    if (!this.order) throw new Error("pack: key lists used before they were finished");
    return this.order[id]!;
  }
}

export interface PackedFileParts extends TablePackedFile {
  /** One token per root value, per root list, in the order given. */
  roots: string[][];
}

/**
 * Packs files that share one list of key lists. `files[f]` is the file's root lists (for a group file: its rows,
 * then its types); each root becomes one token, written in full even where the same value is used elsewhere.
 */
export function packFiles(files: ReadonlyArray<ReadonlyArray<readonly unknown[]>>): { keys: string[][]; files: PackedFileParts[] } {
  const lists = new KeyLists();
  const nodesOf = files.map((rootLists) => {
    const nodes = new FileNodes(lists);
    for (const roots of rootLists) nodes.roots.push(roots.map((root) => nodes.add(root)));
    return nodes;
  });
  const keys = lists.finish();
  return { keys, files: nodesOf.map((nodes) => packFile(nodes, lists)) };
}

function packFile(nodes: FileNodes, lists: KeyLists): PackedFileParts {
  const { kind, data, keyList, uses } = nodes;
  const stringIds: number[] = [];
  const valueIds: number[] = [];
  for (let id = 0; id < kind.length; id += 1) {
    if (kind[id] === STRING) stringIds.push(id);
    else if (kind[id] === NUMBER || (uses[id]! > 1 && (data[id] as number[]).length > 0)) valueIds.push(id);
  }
  stringIds.sort((a, b) => compareText(data[a] as string, data[b] as string));
  // The most used values get the shortest references; ties keep the order the values first appeared in.
  valueIds.sort((a, b) => uses[b]! - uses[a]! || a - b);
  const refOf = new Map<number, string>();
  stringIds.forEach((id, position) => refOf.set(id, packNumber(PACK_REF + position)));
  valueIds.forEach((id, position) => refOf.set(id, packNumber(PACK_REF + stringIds.length + position)));

  /** `whole`: an object or array written out even when it is one of the values (a root is always whole). */
  const token = (id: number, whole: boolean): string => {
    if (id < 0) return PACK_DIGITS[-1 - id]!;
    if (!whole || kind[id] === STRING || kind[id] === NUMBER) {
      const ref = refOf.get(id);
      if (ref !== undefined) return ref;
    }
    const kids = data[id] as number[];
    let out = kind[id] === OBJECT ? PACK_DIGITS[PACK_OBJECT]! + packNumber(lists.position(keyList[id]!)) : PACK_DIGITS[PACK_ARRAY]! + packNumber(kids.length);
    for (const kid of kids) out += token(kid, false);
    return out;
  };
  return {
    strings: packStrings(stringIds.map((id) => data[id] as string)),
    values: valueIds.map((id) => (kind[id] === NUMBER ? (data[id] as number) : token(id, true))),
    roots: nodes.roots.map((roots) => roots.map((id) => token(id, true))),
  };
}
