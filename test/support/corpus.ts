// The opt-in corpus list (LOCKSTEP_CORPUS_SPECS: a JSON file mapping spec ids to spec paths, for example the
// 15-spec smoke, the pinned 53 or the large specs), read one way by every corpus-gated test. Each reader prints
// how many specs it got, so a run whose list is missing or empty is visible instead of reading as coverage.
import { existsSync, readFileSync } from "node:fs";

/** The listed specs whose file is on disk, id to path; {} when the variable is unset or names no file. */
export function corpusSpecs(reader: string): Record<string, string> {
  const list = process.env.LOCKSTEP_CORPUS_SPECS;
  if (!list) return {};
  if (!existsSync(list)) {
    process.stdout.write(`${reader}: LOCKSTEP_CORPUS_SPECS names ${list}, which does not exist; 0 corpus specs\n`);
    return {};
  }
  const listed = JSON.parse(readFileSync(list, "utf8")) as Record<string, string>;
  const found = Object.fromEntries(Object.entries(listed).filter(([, path]) => existsSync(path)));
  const missing = Object.keys(listed).length - Object.keys(found).length;
  process.stdout.write(`${reader}: ${Object.keys(found).length} corpus specs from ${list}${missing ? ` (${missing} listed and not on disk)` : ""}\n`);
  return found;
}
