/**
 * A kit as a set of files, read the same way whether it sits in memory (generateKit's output, a tree
 * read from a repository) or on disk. The kit record (kit/manifest.ts), the drift gate (kit/verify.ts)
 * and the surface extractors (change/surface/extract) read a kit through this and nothing else.
 *
 * Paths are relative, "/"-separated, with no leading "./". list() returns them sorted.
 *
 * Design-pr8 2.4 puts these types in change/surface/extract; they live here because kit/manifest.ts
 * and kit/verify.ts sit below change in the import direction and need them too.
 */
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { LAYOUT } from "../surfaces/layout.js";

export interface KitTree {
  /** The file's text, or undefined when the tree has no such file. */
  read(path: string): string | undefined;
  /** Every file path, sorted; with `prefix`, only those that start with it. */
  list(prefix?: string): string[];
  /** Present when the tree is on disk. */
  dir?: string;
}

function sorted(paths: Iterable<string>): string[] {
  return [...paths].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

function normal(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

/** A tree over files already in memory, keyed by relative path. */
export function treeOfFiles(files: Readonly<Record<string, string>>): KitTree {
  const byPath = new Map<string, string>();
  for (const [path, text] of Object.entries(files)) byPath.set(normal(path), text);
  const paths = sorted(byPath.keys());
  return {
    read: (path) => byPath.get(normal(path)),
    list: (prefix) => (prefix === undefined ? [...paths] : paths.filter((path) => path.startsWith(normal(prefix)))),
  };
}

/**
 * A tree over a directory. Regular files only: a symbolic link is not followed and not listed, so a
 * kit cannot point the reader outside itself. `.git` and `node_modules` are not part of a kit, except
 * the one node_modules the kit ships: the MCP server package vendored at LAYOUT.mcp.vendor
 * (src/surfaces/mcp/vendor.ts). An install's node_modules anywhere else stays out.
 * The listing is taken once, when the tree is made; read() reads the file when asked.
 */
export function treeOfDir(dir: string): KitTree {
  const paths: string[] = [];
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const full = join(at, entry.name);
      const path = relative(dir, full).split(sep).join("/");
      if (entry.name === ".git") continue;
      if (entry.name === "node_modules" && path !== LAYOUT.mcp.vendor) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) paths.push(path);
    }
  };
  walk(dir);
  const listed = sorted(paths);
  const known = new Set(listed);
  return {
    dir,
    read: (path) => {
      const key = normal(path);
      if (!known.has(key)) return undefined;
      const full = join(dir, key);
      // Gone, or swapped for a link, since the listing: the tree no longer holds it.
      try {
        if (!lstatSync(full).isFile()) return undefined;
        return readFileSync(full, "utf8");
      } catch {
        return undefined;
      }
    },
    list: (prefix) => (prefix === undefined ? [...listed] : listed.filter((path) => path.startsWith(normal(prefix)))),
  };
}
