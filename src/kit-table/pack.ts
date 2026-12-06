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
  readonly strings = new Map<string, number>();
  private readonly numbers = new Map<number, number>();
  /** Objects and arrays by a hash of their kind, key list and children: the ids with that hash. */
  private readonly composites = new Map<number, number[]>();
  private readonly lists: KeyLists;

  constructor(lists: KeyLists) {
    this.lists = lists;
  }

  add(value: unknown): number {
    if (value === null || value === undefined || typeof value === "function" || typeof value === "symbol") return -1 - PACK_NULL;
    if (value === false) return -1 - PACK_FALSE;
    if (value === true) return -1 - PACK_TRUE;
    if (typeof value === "string") {
      let id = this.strings.get(value);
      if (id === undefined) this.strings.set(value, (id = this.push(STRING, value, -1, [])));
      return id;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) return -1 - PACK_NULL;
      // A Map key compares -0 equal to 0, and JSON writes both as 0.
      let id = this.numbers.get(value);
      if (id === undefined) this.numbers.set(value, (id = this.push(NUMBER, value, -1, [])));
      return id;
    }
    if (Array.isArray(value)) {
      // Array.from reads a hole as undefined, which JSON writes as null.
      return this.composite(ARRAY, -1, Array.from(value as unknown[], (item) => this.add(item)));
    }
    if (typeof value === "object") {
      const record = value as Record<string, unknown>;
      const keys: string[] = [];
      const kids: number[] = [];
      for (const key of Object.keys(record)) {
        const item = record[key];
        // JSON.stringify leaves out a key whose value it cannot write.
        if (item === undefined || typeof item === "function" || typeof item === "symbol") continue;
        keys.push(key);
        kids.push(this.add(item));
      }
      return this.composite(OBJECT, this.lists.id(keys), kids);
    }
    throw new Error(`pack: cannot write a ${typeof value}`);
  }

  private composite(kind: number, keyList: number, kids: number[]): number {
    let hash = Math.imul(kind + 1, 0x9e3779b1) ^ keyList;
    for (const kid of kids) hash = Math.imul(hash ^ kid, 0x01000193);
    const same = this.composites.get(hash);
    if (same) {
      for (const id of same) {
        const other = this.data[id] as number[];
        if (this.kind[id] === kind && this.keyList[id] === keyList && other.length === kids.length && other.every((kid, at) => kid === kids[at])) return id;
      }
    }
    const id = this.push(kind, kids, keyList, kids);
    if (same) same.push(id);
    else this.composites.set(hash, [id]);
    return id;
  }

  private push(kind: number, data: string | number | number[], keyList: number, kids: readonly number[]): number {
    const id = this.kind.length;
    this.kind.push(kind);
    this.data.push(data);
    this.keyList.push(keyList);
    this.uses.push(0);
    for (const kid of kids) if (kid >= 0) this.uses[kid]! += 1;
    if (kind === OBJECT) this.lists.count(keyList);
    return id;
  }
}

interface KeyTrie {
  id: number;
  next: Map<string, KeyTrie>;
}

/** The key lists of every file's objects, most used first. */
class KeyLists {
  /** A trie over the keys in order: the list ending at a node is its `id`, -1 for none. */
  private readonly root: KeyTrie = { id: -1, next: new Map() };
  private readonly lists: string[][] = [];
  private readonly counts: number[] = [];
  /** Per key list id, its position as token digits, once the order is fixed. */
  private tokens: string[] | undefined;

  id(keys: string[]): number {
    let node = this.root;
    for (const key of keys) {
      let next = node.next.get(key);
      if (!next) node.next.set(key, (next = { id: -1, next: new Map() }));
      node = next;
    }
    if (node.id < 0) {
      node.id = this.lists.length;
      this.lists.push(keys);
      this.counts.push(0);
    }
    return node.id;
  }

  count(id: number): void {
    this.counts[id]! += 1;
  }

  /** Fixes the order: the lists most objects use first, ties by their text. */
  finish(): string[][] {
    const text = (id: number): string => this.lists[id]!.join("\u0000");
    const sorted = this.lists.map((_, id) => id).sort((a, b) => this.counts[b]! - this.counts[a]! || compareText(text(a), text(b)));
    const tokens: string[] = [];
    sorted.forEach((id, position) => (tokens[id] = packNumber(position)));
    this.tokens = tokens;
    return sorted.map((id) => this.lists[id]!);
  }

  /** A key list's position in the finished order, as token digits. */
  token(id: number): string {
    if (!this.tokens) throw new Error("pack: key lists used before they were finished");
    return this.tokens[id]!;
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
  // The default sort compares UTF-16 code units, as compareText does.
  const sorted = stringIds.map((id) => data[id] as string).sort();
  // The most used values get the shortest references; ties keep the order the values first appeared in.
  valueIds.sort((a, b) => uses[b]! - uses[a]! || a - b);
  /** Per node id, its reference as token digits, for the strings and the values. */
  const refOf: Array<string | undefined> = new Array<string | undefined>(kind.length).fill(undefined);
  sorted.forEach((text, position) => (refOf[nodes.strings.get(text)!] = packNumber(PACK_REF + position)));
  valueIds.forEach((id, position) => (refOf[id] = packNumber(PACK_REF + sorted.length + position)));

  /** `whole`: an object or array written out even when it is one of the values (a root is always whole). */
  const token = (id: number, whole: boolean): string => {
    if (id < 0) return PACK_DIGITS[-1 - id]!;
    if (!whole || kind[id] === STRING || kind[id] === NUMBER) {
      const ref = refOf[id];
      if (ref !== undefined) return ref;
    }
    const kids = data[id] as number[];
    let out = kind[id] === OBJECT ? PACK_DIGITS[PACK_OBJECT]! + lists.token(keyList[id]!) : PACK_DIGITS[PACK_ARRAY]! + packNumber(kids.length);
    for (const kid of kids) out += token(kid, false);
    return out;
  };
  return {
    strings: packStrings(sorted),
    values: valueIds.map((id) => (kind[id] === NUMBER ? (data[id] as number) : token(id, true))),
    roots: nodes.roots.map((roots) => roots.map((id) => token(id, true))),
  };
}
