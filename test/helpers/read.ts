// Read a few source files written into a fresh temp folder with the one reader (readSdk), the old
// extractors off for every language that has a syntax frontend. Tests of a reading rule use this
// instead of building their own pipeline.
import { cpSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { LanguageId } from "../../src/lang.js";
import { readSdk, type ReadOptions } from "../../src/read/index.js";
import { judgedRequests, type RequestFact, type SdkModel } from "../../src/read/model.js";

/** Relative path to file text. A path may name folders ("pkg/client.go"); they are created. */
export type SnippetFiles = Readonly<Record<string, string>>;

/** The model of the files, read in their own temp folder, which is removed afterwards. */
export async function readSnippetModel(language: LanguageId | readonly LanguageId[], files: SnippetFiles, options: ReadOptions = {}): Promise<SdkModel> {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-snippet-"));
  try {
    for (const [rel, text] of Object.entries(files)) {
      const file = join(dir, rel);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    const languages = typeof language === "string" ? [language] : [...language];
    return (await readSdk(dir, { languages, legacy: "off", ...options })).model;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Run `use` on a copy of a fixture folder in a fresh temp dir, with every `.ts.txt` file written as `.ts`.
 * TypeScript copied from a public SDK imports packages this repository does not have, so it is stored as
 * `.ts.txt`, which the repository typecheck skips. The copy is removed afterwards.
 */
export function withFixtureCopy<T>(dir: string, use: (copy: string) => T): T {
  const copy = mkdtempSync(join(tmpdir(), "lockstep-fixture-"));
  let async = false;
  try {
    cpSync(dir, copy, { recursive: true });
    for (const entry of readdirSync(copy, { recursive: true, encoding: "utf8" })) if (entry.endsWith(".ts.txt")) renameSync(join(copy, entry), join(copy, entry.slice(0, -4)));
    const result = use(copy);
    if (result instanceof Promise) {
      async = true;
      return result.finally(() => rmSync(copy, { recursive: true, force: true })) as T;
    }
    return result;
  } finally {
    if (!async) rmSync(copy, { recursive: true, force: true });
  }
}

/** The request facts of the files that count (no field guessed from a name). */
export async function readSnippet(language: LanguageId | readonly LanguageId[], files: SnippetFiles, options: ReadOptions = {}): Promise<RequestFact[]> {
  return judgedRequests(await readSnippetModel(language, files, options));
}
