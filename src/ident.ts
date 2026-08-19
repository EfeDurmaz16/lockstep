const PY_RESERVED = new Set([
  "and", "as", "assert", "async", "await", "break", "class", "continue", "def",
  "del", "elif", "else", "except", "False", "finally", "for", "from", "global",
  "if", "import", "in", "is", "lambda", "None", "nonlocal", "not", "or", "pass",
  "raise", "return", "True", "try", "while", "with", "yield",
]);

const JS_RESERVED = new Set([
  "break", "case", "catch", "class", "const", "continue", "debugger", "default",
  "delete", "do", "else", "enum", "export", "extends", "false", "finally", "for",
  "function", "if", "import", "in", "instanceof", "new", "null", "return",
  "super", "switch", "this", "throw", "true", "try", "typeof", "var", "void",
  "while", "with", "yield",
]);

export function jsIdent(raw: string): string {
  let value = raw.replace(/[^A-Za-z0-9_]/g, "_");
  value = value.replace(/_+/g, "_").replace(/^_|_$/g, "");
  if (!value) value = "op";
  if (!/^[A-Za-z_]/.test(value)) value = `op_${value}`;
  if (JS_RESERVED.has(value)) value = `${value}_`;
  return value;
}

export function pyIdent(raw: string): string {
  let value = raw.replace(/[^A-Za-z0-9_]/g, "_");
  value = value.replace(/_+/g, "_").replace(/^_|_$/g, "");
  if (!value) value = "op";
  if (!/^[A-Za-z_]/.test(value)) value = `op_${value}`;
  if (PY_RESERVED.has(value)) value = `${value}_`;
  return value;
}

export function goIdent(raw: string): string {
  const parts = raw.replace(/[^A-Za-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
  const pascal = parts
    .map((part) => part[0]?.toUpperCase() + part.slice(1))
    .join("");
  const value = pascal || "Op";
  return /^[0-9]/.test(value) ? `Op${value}` : value;
}

export function needsSanitizing(raw: string): boolean {
  return jsIdent(raw) !== raw || pyIdent(raw) !== raw;
}
