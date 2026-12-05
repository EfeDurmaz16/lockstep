/**
 * The snippet tags of an example program (design-pr7 4.9) and the seam to the language packs (S6-5). Every
 * example is a tagged region of a real program: the docs include the lines between `snippet-start:[<id>]` and
 * `snippet-end:[<id>]`, dedented, and the parity run executes the program. This file owns the tag syntax and the
 * rule that cuts a region out; a language pack owns every character inside and around it.
 */
import type { ExampleEntry, ExampleId } from "./types.js";

/** The text of the start tag, inside whatever comment syntax the language uses. */
export function tagStart(id: string): string {
  return `snippet-start:[${id}]`;
}

/** The text of the end tag. */
export function tagEnd(id: string): string {
  return `snippet-end:[${id}]`;
}

const INDENT = /^[ \t]*/;

/** The lines with the smallest indent of the non-blank ones removed. Blank lines stay as they are, shortened. */
export function dedent(lines: readonly string[]): string {
  const indents = lines.filter((line) => line.trim()).map((line) => INDENT.exec(line)![0].length);
  const cut = indents.length ? Math.min(...indents) : 0;
  return lines.map((line) => line.slice(Math.min(cut, INDENT.exec(line)![0].length))).join("\n");
}

/** The lines between the tags of `tag`, dedented; undefined when the file has no such region. */
export function extractSnippet(fileText: string, tag: string): string | undefined {
  const lines = fileText.split("\n");
  const start = lines.findIndex((line) => line.includes(tagStart(tag)));
  if (start < 0) return undefined;
  const end = lines.findIndex((line, index) => index > start && line.includes(tagEnd(tag)));
  if (end < 0) return undefined;
  return dedent(lines.slice(start + 1, end));
}

const START = /snippet-start:\[([^\]]+)\]/;

/**
 * Every tagged region of a file in one pass, by tag: the same text extractSnippet returns for each. A program
 * holds every example of one docs page, so reading it once per page keeps a large API linear.
 */
export function indexSnippets(fileText: string): Map<string, string> {
  const lines = fileText.split("\n");
  const out = new Map<string, string>();
  const open = new Map<string, number>();
  lines.forEach((line, index) => {
    const start = START.exec(line);
    if (start) {
      if (!open.has(start[1]!) && !out.has(start[1]!)) open.set(start[1]!, index);
      return;
    }
    for (const [tag, at] of open) {
      if (!line.includes(tagEnd(tag))) continue;
      out.set(tag, dedent(lines.slice(at + 1, index)));
      open.delete(tag);
      break;
    }
  });
  return out;
}

/* ------------------------------------------------------------------------
 * The seam to the language packs (S6-5). A pack prints one call of one operation (LanguagePack.example); its
 * snippet.ts wraps that call into a region of a program and the region's program into a file.
 * --------------------------------------------------------------------- */

export type PackLang = "ts" | "python" | "python-async" | "go";

/** One file of a pack's examples, kit-relative. */
export interface PackFile {
  readonly path: string;
  readonly text: string;
}

/**
 * One language's example programs. The catalog says which entries a language has and where its file is
 * (src/examples/catalog.ts); the pack prints the file. An entry the pack cannot print is a bug in the model or the
 * pack, and stops the generation.
 */
export interface ExamplePack {
  readonly lang: PackLang;
  /** The program of one docs page: every entry a region tagged with its id, in the given order. */
  program(page: string, entries: readonly ExampleEntry[]): string;
  /** Files beside the programs: the wirekit adapter that runs an example by id, a module file. */
  support(pages: ReadonlyArray<{ page: string; ids: readonly ExampleId[] }>): readonly PackFile[];
}

export type ExamplePacks = Readonly<Record<PackLang, ExamplePack>>;
