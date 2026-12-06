// One raw-HTTP client idiom as a template: patterns over the snippet text, not a parser (design PR 9
// section 3.6). The type is written by stage T0; stage D2 added optional fields (scope, nameMap and
// unescape on a pair pattern) and more unescape modes, each needed by a client idiom the 40-request
// calibration set exercises.
import type { LanguageId } from "../../../lang.js";

/**
 * How captured text is turned back into the text the client sends.
 * - "c": a double-quoted C, Go, Java, C# or Python string body (\\ \" \' \n \t \r \/ \uXXXX \xXX).
 * - "php": a double-quoted PHP string (adds \$). "php-single": a single-quoted PHP string (\\ and \' only).
 * - "ruby": a double-quoted Ruby string (adds \# and \$). "csharp-verbatim": @"..." ("" is one quote).
 * - "shell-single": the inside of a single-quoted shell word ('\'' is one quote). "shell-word": one shell word, quotes removed.
 * - "python-literal", "js-literal": a literal expression (dict, list, string, number) read as JSON.
 * - "swift-literal": a Swift array or dictionary literal ([1, 2], ["key": value], [:]) read as JSON.
 * - "none": as written.
 */
export type HttpUnescape =
  | "c"
  | "php"
  | "php-single"
  | "ruby"
  | "csharp-verbatim"
  | "shell-single"
  | "shell-word"
  | "python-literal"
  | "js-literal"
  | "swift-literal"
  | "none";

/** A repeated name and value pattern. With scope, the pattern runs only inside group 1 of the scope pattern's first match. */
export interface HttpPairPattern {
  re: string;
  /** When this group did not take part in a match, the first two groups that did are the name and the value. */
  nameGroup: number;
  valueGroup: number;
  scope?: string;
  /** Applied to the value. Default "c". */
  unescape?: HttpUnescape;
  /** A client spelling of a name ("ContentType") to the wire name ("Content-Type"). */
  nameMap?: Readonly<Record<string, string>>;
}

export interface HttpReaderTemplate {
  /** "go-net-http", "php-guzzle" */
  id: string;
  language: LanguageId | "other";
  /** RegExp sources that must all match for the template to apply. */
  require: string[];
  /** Without group, the first group that matched (a pattern with alternatives). The method is upper-cased after map. */
  method: { re: string; group?: number; map?: Readonly<Record<string, string>>; default?: string };
  /** Without group, every group that matched, joined in order (a host and a path written apart). "https://" is added when no scheme is written. */
  url: { re: string; group?: number };
  /** Matched repeatedly. */
  headers?: HttpPairPattern;
  /** Without group, the first group that matched. A Content-Type header, when present, decides the encoding over this default. */
  /** groupUnescape: the unescape step by the group that matched, when one pattern holds two string kinds (C# @"..." and "..."). */
  body?: { re: string; group?: number; encoding: "json" | "form" | "text"; unescape: HttpUnescape; groupUnescape?: Readonly<Record<number, HttpUnescape>> };
  query?: HttpPairPattern;
  /** Parts of a multipart body written as name and contents pairs (Guzzle's 'multipart' option), read when `body` finds none. */
  multipart?: HttpPairPattern;
}
