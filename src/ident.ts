const PY_RESERVED = new Set([
  "and", "as", "assert", "async", "await", "break", "class", "continue", "def",
  "del", "elif", "else", "except", "False", "finally", "for", "from", "global",
  "if", "import", "in", "is", "lambda", "None", "nonlocal", "not", "or", "pass",
  "raise", "return", "True", "try", "while", "with", "yield",
  "match", "case",
]);

const JS_RESERVED = new Set([
  "break", "case", "catch", "class", "const", "continue", "debugger", "default",
  "delete", "do", "else", "enum", "export", "extends", "false", "finally", "for",
  "function", "if", "import", "in", "instanceof", "new", "null", "return",
  "super", "switch", "this", "throw", "true", "try", "typeof", "var", "void",
  "while", "with", "yield", "implements", "interface", "let", "package",
  "private", "protected", "public", "static", "await",
]);

export const TS_TYPE_RESERVED = new Set([
  "string", "number", "boolean", "any", "unknown", "never", "void", "object",
  "undefined", "null", "bigint", "symbol", "Promise", "Array", "Record", "Map",
  "Set", "Date", "Error", "Object", "Function", "String", "Number", "Boolean",
  "Symbol", "BigInt", "Partial", "Required", "Pick", "Omit", "Readonly",
  "ReadonlyArray", "Parameters", "ReturnType", "Awaited", "Iterable",
  "AsyncGenerator", "type", "interface", "enum", "namespace", "module",
  "declare", "abstract", "constructor",
  // Generated transport code refers to these ambient Web API types. A vendor
  // schema with the same name would change our annotations while `new URL`,
  // `instanceof Blob`, and friends still construct the ambient runtime value.
  "URL", "URLSearchParams", "FormData", "Blob", "ArrayBuffer", "ArrayBufferView",
  "Request", "RequestInit", "Response", "Headers", "AbortSignal", "AbortController",
  "RequestInfo", "ReadableStream", "ReadableStreamDefaultReader", "Uint8Array",
  "TextDecoder", "TextEncoder", "DOMException", "PromiseLike",
  "AsyncIterable", "AsyncIterableIterator", "IteratorResult", "Exclude",
  // redactBody annotates its `seen` parameter so the module declarations never say any.
  "WeakSet",
]);

export const PY_TYPE_RESERVED = new Set([
  "Any", "Literal", "TypedDict", "NotRequired", "Optional", "Union", "list",
  "dict", "str", "int", "float", "bool", "object", "type", "None", "True",
  "False",
]);

export function jsIdent(raw: string): string {
  let value = raw.replace(/[^A-Za-z0-9_]/g, "_");
  value = value.replace(/_+/g, "_").replace(/^_|_$/g, "");
  if (!value) value = "op";
  if (!/^[A-Za-z_]/.test(value)) value = `op_${value}`;
  if (JS_RESERVED.has(value) || value === "constructor") value = `${value}_`;
  return value;
}

export function pyIdent(raw: string): string {
  let value = raw.replace(/[^A-Za-z0-9_]/g, "_");
  value = value.replace(/_+/g, "_").replace(/^_|_$/g, "");
  if (!value) value = "op";
  if (!/^[A-Za-z_]/.test(value)) value = `op_${value}`;
  if (PY_RESERVED.has(value) || value === "__init__" || value === "__new__") value = `${value}_`;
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
