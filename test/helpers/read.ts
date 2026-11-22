// Read a few source files written into a fresh temp folder with the one reader (readSdk), the old
// extractors off for every language that has a syntax frontend. Tests of a reading rule use this
// instead of building their own pipeline.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

/** The request facts of the files that count (no field guessed from a name). */
export async function readSnippet(language: LanguageId | readonly LanguageId[], files: SnippetFiles, options: ReadOptions = {}): Promise<RequestFact[]> {
  return judgedRequests(await readSnippetModel(language, files, options));
}
