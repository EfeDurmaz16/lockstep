// The raw-HTTP readers (design PR 9 section 3.6). Placeholder written by stage T0 so the parallel stages
// compile against these names; stage D2 (d2-readers-agentdocs) fills the table and the reader.
import type { LanguageId } from "../../../lang.js";
import type { NotLowered, WireCall } from "../../types.js";
import type { HttpReaderTemplate } from "./types.js";

/** Filled by stage D2. */
export const HTTP_READERS: readonly HttpReaderTemplate[] = [];

/** Until stage D2 lands no template matches, which is the answer a snippet with no known client gets. */
export function readHttpSnippet(code: string, language: LanguageId | undefined): WireCall | NotLowered {
  return { kind: "none", reason: "no-reader-matched", detail: `not built: stage d2-readers-agentdocs (${language ?? "unknown"} snippet of ${code.length} characters)` };
}
