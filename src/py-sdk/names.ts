/**
 * Names a generated Python package binds that Python itself constrains.
 *
 * A module path segment is spelled in an `import` statement, so it must be an
 * identifier and must not be a keyword: `from .resources.import import X` is a
 * SyntaxError at `import <pkg>`, while the same code in one file imports fine.
 */

/** Hard keywords (Python 3.13 `keyword.kwlist`). Never valid as a module segment. */
export const PY_HARD_KEYWORDS: ReadonlySet<string> = new Set([
  "False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else",
  "except", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise",
  "return", "try", "while", "with", "yield",
]);

/**
 * Soft keywords (`keyword.softkwlist`). Legal module names today, but a module
 * called `match` or `type` reads badly next to the statement and a future
 * Python may harden them, so the generator escapes them too.
 */
export const PY_SOFT_KEYWORDS: ReadonlySet<string> = new Set(["_", "case", "match", "type"]);

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** True when `segment` can appear between dots in an import statement. */
export function isImportableSegment(segment: string): boolean {
  return IDENTIFIER.test(segment) && !PY_HARD_KEYWORDS.has(segment);
}

/**
 * The file name (without `.py`) for a resource module, from an already
 * snake-cased name. A keyword gets a trailing underscore, the same rule the
 * client attribute (`client.import_`) follows, so the file and the attribute
 * agree: `resources/import_.py` holds `client.import_`.
 */
export function pyModuleName(snake: string): string {
  let value = snake.replace(/[^A-Za-z0-9_]/g, "_").replace(/^_+/, "");
  if (!value) value = "resource";
  if (/^[0-9]/.test(value)) value = `r_${value}`;
  if (PY_HARD_KEYWORDS.has(value) || PY_SOFT_KEYWORDS.has(value)) value = `${value}_`;
  return value;
}

/** Throws when a package module path has a segment Python cannot import. */
export function assertImportableModule(module: string): void {
  for (const segment of module.split("/")) {
    if (!isImportableSegment(segment)) {
      throw new Error(`python module ${module} cannot be imported: ${JSON.stringify(segment)} is ${PY_HARD_KEYWORDS.has(segment) ? "a keyword" : "not an identifier"}`);
    }
  }
}
