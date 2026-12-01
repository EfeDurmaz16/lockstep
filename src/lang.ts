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
  /**
   * The old extractors still read a language that has a syntax frontend, next to it, until the frontend
   * reads at least as much on the labeled sets and the old reader is deleted (design 5.4, 5.5). The facts of
   * both are merged by assemble. Always true for "legacy-lexical".
   *
   * TypeScript and JavaScript are off: the frontend reads every request the old extractor read on the
   * pinned TypeScript and JavaScript clones, and src/routes/extract-js.ts is gone (DECISIONS.md, 2026-11-22). Python
   * and Go stay on: with the old extractors off the frontend still misses requests they read
   * (resend-python, jotform-api-python and stripe-go read nothing), so both producers run and merge.
   * Java, PHP and Ruby: see DECISIONS.md, 2026-11-25. C# never had an old extractor.
   */
  legacy: boolean;
}

export const LANGUAGES: readonly LanguageInfo[] = [
  { id: "ts", name: "TypeScript", extensions: [".ts", ".tsx", ".mts", ".cts"], frontend: "ts-compiler", legacy: false },
  { id: "js", name: "JavaScript", extensions: [".js", ".jsx", ".mjs", ".cjs"], frontend: "ts-compiler", legacy: false },
  { id: "python", name: "Python", extensions: [".py"], frontend: "tree-sitter", legacy: true },
  { id: "go", name: "Go", extensions: [".go"], frontend: "tree-sitter", legacy: true },
  { id: "java", name: "Java", extensions: [".java"], frontend: "tree-sitter", legacy: true },
  { id: "php", name: "PHP", extensions: [".php"], frontend: "tree-sitter", legacy: true },
  { id: "ruby", name: "Ruby", extensions: [".rb"], frontend: "tree-sitter", legacy: true },
  { id: "csharp", name: "C#", extensions: [".cs"], frontend: "tree-sitter", legacy: false },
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
