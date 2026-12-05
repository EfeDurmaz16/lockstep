/**
 * The kit table as files (design-pr7 5.1): agent/table/index.json holds identity, context, groups, the golden
 * path and, per root group, its file name with its operation keys, CLI paths and tool names; one
 * agent/table/<root>.json per root group holds its operations and the types only they reach; the types more than
 * one root group reaches go to agent/table/shared.json. A CLI call loads the index and one group file.
 *
 * Stable order: operations keep the table's (graph) order, types the graph's. Compact JSON, one value per file.
 * Pure: no file read, no environment.
 */
import {
  KIT_TABLE_FORMAT,
  TABLE_INDEX_FILE,
  type KitTable,
  type OpKey,
  type OperationRow,
  type TableGroupFile,
  type TableIndexFile,
  type TableSharedFile,
  type TypeKey,
} from "../kit-runtime/core/row.js";
import { reachableTypes, rowRefs } from "./build.js";

/** Where the table lives in a kit. */
export const TABLE_DIR = "agent/table";
export const TABLE_SHARED_FILE = "shared.json";
/** The file of the operations that sit on the root group itself. */
const ROOT_FILE_STEM = "_root";
const RESERVED_STEMS = new Set(["index", "shared", ROOT_FILE_STEM]);

export interface TableFiles {
  /** index.json. */
  root: string;
  /** File name to JSON: one per root group, and shared.json when some type is shared. */
  groups: Record<string, string>;
}

function json(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

/** A file stem for a root group: lower case letters, digits and dashes, never a reserved name or one taken (case folded). */
function stemFor(segment: string, taken: Set<string>): string {
  const base = segment.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "group";
  let stem = RESERVED_STEMS.has(base) ? `${base}-group` : base;
  for (let n = 2; taken.has(stem); n += 1) stem = `${base}-${n}`;
  taken.add(stem);
  return stem;
}

/** Root group file stem per operation key: the first segment of the group path the operation sits under. */
function fileOfOperations(table: KitTable): { order: string[]; byKey: Map<OpKey, string> } {
  const byKey = new Map<OpKey, string>();
  const order: string[] = [];
  const taken = new Set<string>();
  const stemOfRoot = new Map<string, string>();
  const stemOf = (rootSegment: string | undefined): string => {
    if (rootSegment === undefined) {
      if (!order.includes(ROOT_FILE_STEM)) order.push(ROOT_FILE_STEM);
      return ROOT_FILE_STEM;
    }
    let stem = stemOfRoot.get(rootSegment);
    if (!stem) {
      stem = stemFor(rootSegment, taken);
      stemOfRoot.set(rootSegment, stem);
      order.push(stem);
    }
    return stem;
  };
  for (const group of table.groups) {
    const stem = stemOf(group.path[0]);
    for (const key of group.operations) if (!byKey.has(key)) byKey.set(key, stem);
  }
  // An operation no group lists sits on the root.
  for (const row of table.operations) if (!byKey.has(row.key)) byKey.set(row.key, stemOf(undefined));
  return { order, byKey };
}

/** The table split into its files. */
export function tableFiles(table: KitTable): TableFiles {
  const { order, byKey } = fileOfOperations(table);
  const rowsOf = new Map<string, OperationRow[]>(order.map((stem) => [stem, []]));
  for (const row of table.operations) rowsOf.get(byKey.get(row.key)!)!.push(row);

  // Which files reach each type.
  const reachedBy = new Map<TypeKey, Set<string>>();
  for (const [stem, rows] of rowsOf) {
    for (const id of reachableTypes(table, rows.flatMap(rowRefs))) {
      const files = reachedBy.get(id) ?? new Set<string>();
      files.add(stem);
      reachedBy.set(id, files);
    }
  }
  const sharedTypes = table.types.filter((row) => (reachedBy.get(row.id)?.size ?? 0) > 1);

  const groups: Record<string, string> = {};
  const entries: TableIndexFile["files"] = [];
  for (const [stem, rows] of rowsOf) {
    if (!rows.length) continue;
    const file = `${stem}.json`;
    const own = table.types.filter((row) => {
      const files = reachedBy.get(row.id);
      return files?.size === 1 && files.has(stem);
    });
    const group: TableGroupFile = { format: KIT_TABLE_FORMAT, operations: rows, types: own };
    groups[file] = json(group);
    entries.push({ file, operations: rows.map((row) => row.key), cliPaths: rows.map((row) => row.cli.path), tools: rows.map((row) => row.mcp.tool) });
  }
  if (sharedTypes.length) {
    const shared: TableSharedFile = { format: KIT_TABLE_FORMAT, types: sharedTypes };
    groups[TABLE_SHARED_FILE] = json(shared);
  }
  const index: TableIndexFile = {
    format: KIT_TABLE_FORMAT,
    graph: table.graph,
    identity: table.identity,
    context: table.context,
    groups: table.groups,
    goldenPath: table.goldenPath,
    order: table.operations.map((row) => row.key),
    files: entries,
    ...(sharedTypes.length ? { shared: TABLE_SHARED_FILE } : {}),
  };
  return { root: json(index), groups };
}

/** The table's kit files, keyed by kit path. */
export function tableKitFiles(table: KitTable, dir: string = TABLE_DIR): Record<string, string> {
  const files = tableFiles(table);
  return {
    [`${dir}/${TABLE_INDEX_FILE}`]: files.root,
    ...Object.fromEntries(Object.entries(files.groups).map(([name, text]) => [`${dir}/${name}`, text])),
  };
}
