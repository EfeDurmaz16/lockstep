// One raw-HTTP client idiom as a template: patterns over the snippet text, not a parser (design PR 9
// section 3.6). The type is written by stage T0; stage D2 (d2-readers-agentdocs) writes runHttpReader
// and the templates.
import type { LanguageId } from "../../../lang.js";

export interface HttpReaderTemplate {
  /** "go-net-http", "php-guzzle" */
  id: string;
  language: LanguageId | "other";
  /** RegExp sources that must all match for the template to apply. */
  require: string[];
  method: { re: string; group?: number; map?: Readonly<Record<string, string>>; default?: string };
  url: { re: string; group?: number };
  /** Matched repeatedly. */
  headers?: { re: string; nameGroup: number; valueGroup: number };
  body?: { re: string; group?: number; encoding: "json" | "form" | "text"; unescape: "c" | "php" | "ruby" | "csharp-verbatim" | "none" };
  query?: { re: string; nameGroup: number; valueGroup: number };
}
