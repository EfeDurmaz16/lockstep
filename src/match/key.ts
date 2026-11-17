/**
 * The one name for an operation across every surface: "GET /v1/orders/{id}".
 * Method upper case, one space, then the path template exactly as the spec
 * writes it. Bench, wirekit bindings and findings key operations by it.
 */

/** "GET /v1/orders/{id}". Method upper case, one space, the path template as the spec writes it. */
export type OperationKey = `${string} ${string}`;

const METHOD = /^[A-Z]+$/;

/** Builds the key. Throws on a method that is not a token of letters or a path that is empty or holds whitespace. */
export function operationKey(method: string, path: string): OperationKey {
  const upper = method.trim().toUpperCase();
  const template = path.trim();
  if (!METHOD.test(upper)) throw new Error(`operation key: method must be letters only, got ${JSON.stringify(method)}`);
  if (!template || /\s/.test(template)) throw new Error(`operation key: path must be non-empty with no whitespace, got ${JSON.stringify(path)}`);
  return `${upper} ${template}`;
}

/** The inverse of operationKey. Undefined for anything operationKey would not have produced. */
export function parseOperationKey(key: string): { method: string; path: string } | undefined {
  const space = key.indexOf(" ");
  if (space <= 0) return undefined;
  const method = key.slice(0, space);
  const path = key.slice(space + 1);
  if (!METHOD.test(method)) return undefined;
  if (!path || /\s/.test(path)) return undefined;
  return { method, path };
}
