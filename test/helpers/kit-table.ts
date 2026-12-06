/**
 * A generated kit's table (agent/table), read and rewritten through the product's own loader and writer. Tests use
 * these instead of parsing a group file as rows or editing it as text: the file format is the writer's business
 * (src/kit-table/write.ts), the rows are the contract.
 */
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readKitTable, TABLE_INDEX_FILE, type KitTable } from "../../src/kit-runtime/core/row.js";
import { TABLE_DIR, tableFiles } from "../../src/kit-table/write.js";

/** The table of a kit on disk. */
export function kitTableOf(kitDir: string): KitTable {
  return readKitTable((file) => readFileSync(join(kitDir, TABLE_DIR, file), "utf8"));
}

/** The table of a kit held in memory, kit path to text. */
export function kitTableOfFiles(files: Readonly<Record<string, string>>): KitTable {
  return readKitTable((file) => {
    const text = files[`${TABLE_DIR}/${file}`];
    if (text === undefined) throw new Error(`the kit has no ${TABLE_DIR}/${file}`);
    return text;
  });
}

/**
 * Edits a kit's table on disk: reads it, lets `edit` change the rows, and writes every table file again. Returns a
 * function that puts the original files back.
 */
export function rewriteKitTable(kitDir: string, edit: (table: KitTable) => void): () => void {
  const dir = join(kitDir, TABLE_DIR);
  const original = new Map(readdirSync(dir).map((name) => [name, readFileSync(join(dir, name), "utf8")] as const));
  const table = kitTableOf(kitDir);
  edit(table);
  const write = (files: Iterable<readonly [string, string]>): void => {
    for (const name of readdirSync(dir)) rmSync(join(dir, name));
    for (const [name, text] of files) writeFileSync(join(dir, name), text);
  };
  const files = tableFiles(table);
  write([[TABLE_INDEX_FILE, files.root], ...Object.entries(files.groups)]);
  return () => write(original);
}
