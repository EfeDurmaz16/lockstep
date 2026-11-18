// The one source-language id type in src. Readers, the route extractors and the reports key
// languages by LanguageId; other files alias it, never declare their own union.

/** The one exported source-language id type in src (rubric row architecture/AR-08). */
export type LanguageId = "ts" | "js" | "python" | "go" | "java" | "php" | "ruby" | "csharp";

export interface LanguageInfo {
  id: LanguageId;
  name: string;
  extensions: readonly string[];
  /**
   * Which reader produces request facts for the language. It changes per build stage: "legacy-lexical"
   * is the old extractors behind src/read/legacy, "none" abstains with unsupported-language.
   */
  frontend: "ts-compiler" | "tree-sitter" | "legacy-lexical" | "none";
}

export const LANGUAGES: readonly LanguageInfo[] = [
  { id: "ts", name: "TypeScript", extensions: [".ts", ".tsx", ".mts", ".cts"], frontend: "legacy-lexical" },
  { id: "js", name: "JavaScript", extensions: [".js", ".jsx", ".mjs", ".cjs"], frontend: "legacy-lexical" },
  { id: "python", name: "Python", extensions: [".py"], frontend: "legacy-lexical" },
  { id: "go", name: "Go", extensions: [".go"], frontend: "legacy-lexical" },
  { id: "java", name: "Java", extensions: [".java"], frontend: "legacy-lexical" },
  { id: "php", name: "PHP", extensions: [".php"], frontend: "legacy-lexical" },
  { id: "ruby", name: "Ruby", extensions: [".rb"], frontend: "legacy-lexical" },
  { id: "csharp", name: "C#", extensions: [".cs"], frontend: "none" },
];

const BY_EXTENSION = new Map<string, LanguageId>(LANGUAGES.flatMap((info) => info.extensions.map((extension) => [extension, info.id] as const)));
const BY_ID = new Map<LanguageId, LanguageInfo>(LANGUAGES.map((info) => [info.id, info]));

function extensionOf(rel: string): string {
  const name = rel.slice(rel.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot).toLowerCase();
}

/** The language of a file by its extension, or undefined when no LanguageId owns it. */
export function languageOfFile(rel: string): LanguageId | undefined {
  return BY_EXTENSION.get(extensionOf(rel));
}

/** The row of one language. Every LanguageId has exactly one row. */
export function languageInfo(id: LanguageId): LanguageInfo {
  return BY_ID.get(id)!;
}

/**
 * Source languages Lockstep has no LanguageId for, by extension. Counted so that a source written only
 * in them abstains with unsupported-language and names what it found, never "no source".
 */
const OTHER_LANGUAGES: Readonly<Record<string, string>> = {
  ".swift": "Swift",
  ".kt": "Kotlin",
  ".kts": "Kotlin",
  ".scala": "Scala",
  ".m": "Objective-C",
  ".mm": "Objective-C",
  ".rs": "Rust",
  ".dart": "Dart",
  ".ex": "Elixir",
  ".exs": "Elixir",
  ".c": "C",
  ".cc": "C++",
  ".cpp": "C++",
  ".fs": "F#",
  ".vb": "Visual Basic",
  ".clj": "Clojure",
  ".hs": "Haskell",
  ".lua": "Lua",
  ".r": "R",
  ".pl": "Perl",
  ".erl": "Erlang",
  ".groovy": "Groovy",
};

/** The display name of a source language Lockstep has no LanguageId for, or undefined. */
export function otherLanguageOfFile(rel: string): string | undefined {
  return OTHER_LANGUAGES[extensionOf(rel)];
}
