// Mutations: the edits a red fixture makes to a copied subject. A mutation that changes nothing
// throws, so a red fixture can never pass because its lie silently stopped applying (DM-13).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { listFiles } from "./paths.js";

export interface Applied {
  changed: string[];
  diffBytes: number;
}
export interface Mutation {
  id: string;
  describe: string;
  apply(root: string): Promise<Applied>;
}
export class MutationNotApplied extends Error {
  constructor(
    readonly mutation: string,
    message: string,
  ) {
    super(message);
  }
}

export async function applyMutation(root: string, mutation: Mutation): Promise<Applied> {
  const applied = await mutation.apply(root);
  if (applied.diffBytes === 0 || applied.changed.length === 0) {
    throw new MutationNotApplied(mutation.id, `mutation did not apply: ${mutation.id} (${mutation.describe})`);
  }
  return applied;
}

function diffBytes(before: string, after: string): number {
  if (before === after) return 0;
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore -= 1;
    endAfter -= 1;
  }
  return Math.max(endBefore - start, endAfter - start, 1);
}

function replaceText(text: string, find: string | RegExp, replace: string): string {
  return typeof find === "string" ? text.split(find).join(replace) : text.replace(find, replace);
}

function slug(text: string): string {
  return text.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase().slice(0, 48);
}

/** Replace in one file (relative to the subject root). A string replaces every occurrence; a RegExp follows its flags. */
export function replaceInFile(file: string, find: string | RegExp, replace: string, describe: string): Mutation {
  return {
    id: `replace:${file}:${slug(describe)}`,
    describe,
    async apply(root) {
      const path = join(root, file);
      const before = readFileSync(path, "utf8");
      const after = replaceText(before, find, replace);
      if (after === before) return { changed: [], diffBytes: 0 };
      writeFileSync(path, after);
      return { changed: [file], diffBytes: diffBytes(before, after) };
    },
  };
}

/** Glob match on "/"-separated relative paths: `*` stays inside a segment, `**` crosses segments. */
export function globMatch(pattern: string, path: string): boolean {
  let source = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === "*" && pattern[index + 1] === "*") {
      source += pattern[index + 2] === "/" ? "(?:.*/)?" : ".*";
      index += pattern[index + 2] === "/" ? 2 : 1;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`${source}$`).test(path);
}

/** Replace in every file matching one of the globs. Applies when at least one file changed. */
export function replaceInFiles(globs: string[], find: string | RegExp, replace: string, describe: string): Mutation {
  return {
    id: `replace:${globs.join(",")}:${slug(describe)}`,
    describe,
    async apply(root) {
      const changed: string[] = [];
      let bytes = 0;
      for (const file of listFiles(root)) {
        if (!globs.some((glob) => globMatch(glob, file))) continue;
        const path = join(root, file);
        const before = readFileSync(path, "utf8");
        const after = replaceText(before, find, replace);
        if (after === before) continue;
        writeFileSync(path, after);
        changed.push(file);
        bytes += diffBytes(before, after);
      }
      return { changed, diffBytes: bytes };
    },
  };
}

/** Write a file (create or overwrite). Applies when the content differs from what was there. */
export function writeFile(file: string, content: string, describe: string): Mutation {
  return {
    id: `write:${file}:${slug(describe)}`,
    describe,
    async apply(root) {
      const path = join(root, file);
      let before = "";
      try {
        before = readFileSync(path, "utf8");
      } catch {
        /* new file */
      }
      if (before === content) return { changed: [], diffBytes: 0 };
      // A new file may sit in a new folder (a test package below the module root).
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
      return { changed: [file], diffBytes: diffBytes(before, content) };
    },
  };
}

/** Edit a JSON file through a function. Applies when the re-serialized JSON differs. */
export function editJson(file: string, edit: (value: unknown) => unknown, describe: string): Mutation {
  return {
    id: `json:${file}:${slug(describe)}`,
    describe,
    async apply(root) {
      const path = join(root, file);
      const before = readFileSync(path, "utf8");
      const value = JSON.parse(before) as unknown;
      const after = `${JSON.stringify(edit(value) ?? value, null, 2)}\n`;
      if (JSON.stringify(JSON.parse(after)) === JSON.stringify(JSON.parse(before))) return { changed: [], diffBytes: 0 };
      writeFileSync(path, after);
      return { changed: [file], diffBytes: diffBytes(before, after) };
    },
  };
}
