/**
 * The command tree of the kit CLI (design-pr7 4.6, 5.5): groups and leaves from the CLI paths of the table, the walk
 * from argv to a leaf, the old spellings (hidden aliases that still dispatch) and suggestions for a word that names
 * nothing.
 *
 * The tree comes from the table's index (agent/table/index.json lists every operation's CLI path), so help and
 * completion never load an operation file. Aliases are read only when a word does not resolve: from the kit's
 * cli-surface.json when it is there, else from the operation rows.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { KIT_TABLE_FORMAT, TABLE_INDEX_FILE, type KitTable, type OpKey, type TableIndexFile, type TableSource } from "../core/row.js";
import { editDistance } from "../core/suggest.js";

export interface LeafNode { kind: "leaf"; name: string; path: string[]; op: OpKey; hidden?: true }
export interface GroupNode { kind: "group"; name: string; path: string[]; children: CliNode[]; count: number; hidden?: true }
export type CliNode = GroupNode | LeafNode;

export interface CommandEntry { path: readonly string[]; op: OpKey }
/** Where the tree and the old spellings come from. */
export interface CommandSource {
  /** Every operation's CLI path, in table order. */
  leaves(): readonly CommandEntry[];
  /** Every old spelling, each with the operation it names. Read only when a word does not resolve. */
  aliases(): Promise<readonly CommandEntry[]>;
  /** The tested example command lines of an operation (bin first). Read only for help. */
  examples(op: OpKey): Promise<readonly string[]>;
}

const key = (path: readonly string[]): string => path.join("\u0000");

/** The commands of a table in memory (tests, and a kit that embeds its table). */
export function commandsFromTable(table: Pick<KitTable, "operations">): CommandSource {
  return {
    leaves: () => table.operations.filter((row) => row.cli.path.length).map((row) => ({ path: row.cli.path, op: row.key })),
    aliases: () => Promise.resolve(table.operations.flatMap((row) => (row.cli.aliases ?? []).map((path) => ({ path, op: row.key })))),
    examples: () => Promise.resolve([]),
  };
}

interface SurfaceCommands { commands?: Array<{ key: string; aliases?: string[][]; examples?: string[] }> }

/** The commands of a kit: the table index for the tree, cli-surface.json (else the rows) for the old spellings. */
export function commandsFromKit(tableDir: string, surfaceFile: string | undefined, table: Pick<TableSource, "all">): CommandSource {
  let leaves: CommandEntry[] | undefined;
  let surface: SurfaceCommands | null | undefined;
  const surfaceOf = (): SurfaceCommands | null => {
    if (surface === undefined) surface = surfaceFile && existsSync(surfaceFile) ? (JSON.parse(readFileSync(surfaceFile, "utf8")) as SurfaceCommands) : null;
    return surface;
  };
  return {
    leaves: () => {
      if (leaves) return leaves;
      const index = JSON.parse(readFileSync(join(tableDir, TABLE_INDEX_FILE), "utf8")) as TableIndexFile;
      if (index.format !== KIT_TABLE_FORMAT) throw new Error(`${TABLE_INDEX_FILE}: not a ${KIT_TABLE_FORMAT} file`);
      const byKey = new Map<OpKey, readonly string[]>();
      for (const file of index.files) file.operations.forEach((op, at) => byKey.set(op, file.cliPaths[at] ?? []));
      leaves = index.order.flatMap((op) => {
        const path = byKey.get(op);
        return path?.length ? [{ path, op }] : [];
      });
      return leaves;
    },
    aliases: async () => {
      const found = surfaceOf();
      if (found) return (found.commands ?? []).flatMap((command) => (command.aliases ?? []).map((path) => ({ path, op: command.key })));
      const out: CommandEntry[] = [];
      for await (const row of table.all()) for (const path of row.cli.aliases ?? []) out.push({ path, op: row.key });
      return out;
    },
    examples: async (op) => surfaceOf()?.commands?.find((command) => command.key === op)?.examples ?? [],
  };
}

/** The tree of the CLI paths. A group's children are in name order; `count` is the leaves at or below it. */
export function treeOf(leaves: readonly CommandEntry[]): GroupNode {
  const root: GroupNode = { kind: "group", name: "", path: [], children: [], count: 0 };
  const groups = new Map<string, GroupNode>([["", root]]);
  for (const entry of leaves) {
    let parent = root;
    for (let depth = 1; depth < entry.path.length; depth += 1) {
      const path = entry.path.slice(0, depth);
      let group = groups.get(key(path));
      if (!group) {
        group = { kind: "group", name: path.at(-1)!, path: [...path], children: [], count: 0 };
        groups.set(key(path), group);
        parent.children.push(group);
      }
      parent = group;
    }
    // A leaf whose name a group already took (or the second leaf of a path) cannot be reached by the tree; its row
    // is still reachable by its key and by any alias.
    if (parent.children.some((child) => child.name === entry.path.at(-1))) continue;
    parent.children.push({ kind: "leaf", name: entry.path.at(-1)!, path: [...entry.path], op: entry.op });
  }
  const finish = (group: GroupNode): number => {
    group.children.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    group.count = group.children.reduce((sum, child) => sum + (child.kind === "leaf" ? 1 : finish(child)), 0);
    return group.count;
  };
  finish(root);
  return root;
}

/** The node at a path, if any. */
export function nodeAt(root: GroupNode, path: readonly string[]): CliNode | undefined {
  let node: CliNode = root;
  for (const word of path) {
    if (node.kind !== "group") return undefined;
    const next: CliNode | undefined = node.children.find((child) => child.name === word);
    if (!next) return undefined;
    node = next;
  }
  return node;
}

/** Up to `max` of `names` close to `word`: a shared prefix or a small edit distance, nearest first. */
export function closest(word: string, names: readonly string[], max = 3): string[] {
  const scored = names
    .map((name) => ({ name, score: name.startsWith(word) || word.startsWith(name) ? 0 : editDistance(word, name) }))
    .filter((entry) => entry.score <= Math.max(2, Math.floor(word.length / 3)));
  scored.sort((a, b) => a.score - b.score || (a.name < b.name ? -1 : 1));
  return scored.slice(0, max).map((entry) => entry.name);
}

export type Resolved =
  | { kind: "leaf"; op: OpKey; path: string[]; rest: string[]; viaAlias?: string[] }
  | { kind: "group"; node: GroupNode; rest: string[] }
  | { kind: "unknown"; at: string[]; word: string; suggestions: string[][]; rest: string[] };

/**
 * argv to a leaf. Command words are the tokens that do not start with "-" (a global flag that takes a value takes
 * the token after it too, `takesValue`). The tree wins: an old spelling is tried only where the next word names no
 * child, so an old name that is now a group still runs when the word after it is an argument.
 */
export async function resolveCommand(
  root: GroupNode,
  argv: readonly string[],
  source: Pick<CommandSource, "aliases">,
  flags: { takesValue(flag: string): boolean; isGlobal(flag: string): boolean },
): Promise<Resolved> {
  // Positions of the command words, in argv order, up to "--".
  const words: number[] = [];
  for (let at = 0; at < argv.length; at += 1) {
    const token = argv[at]!;
    if (token === "--") break;
    if (token.startsWith("-") && token !== "-") {
      if (!token.includes("=") && flags.takesValue(token)) at += 1;
      continue;
    }
    words.push(at);
  }
  const without = (used: readonly number[]): string[] => argv.filter((_token, at) => !used.includes(at));
  let node: GroupNode = root;
  let used = 0;
  while (used < words.length) {
    const child: CliNode | undefined = node.children.find((candidate) => candidate.name === argv[words[used]!]);
    if (!child) break;
    used += 1;
    if (child.kind === "leaf") return { kind: "leaf", op: child.op, path: child.path, rest: without(words.slice(0, used)) };
    node = child;
  }
  const hasMore = used < words.length;
  // A flag of no global kind means the words so far are meant as a command, so an old spelling may be meant.
  const otherFlags = argv.some((token) => token.startsWith("-") && token !== "-" && token !== "--" && !flags.isGlobal(token.split("=")[0]!));
  if (words.length && (hasMore || otherFlags)) {
    const aliases = new Map((await source.aliases()).map((entry) => [key(entry.path), entry] as const));
    for (let length = words.length; length >= 1; length -= 1) {
      const spelled = words.slice(0, length).map((at) => argv[at]!);
      const alias = aliases.get(key(spelled));
      if (alias) {
        return { kind: "leaf", op: alias.op, path: [], rest: without(words.slice(0, length)), viaAlias: spelled };
      }
    }
  }
  if (!hasMore) return { kind: "group", node, rest: without(words.slice(0, used)) };
  const word = argv[words[used]!]!;
  const near = closest(word, node.children.filter((child) => !child.hidden).map((child) => child.name));
  return { kind: "unknown", at: node.path, word, suggestions: near.map((name) => [...node.path, name]), rest: without(words.slice(0, used + 1)) };
}
