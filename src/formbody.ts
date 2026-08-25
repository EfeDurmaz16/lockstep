/** Flatten a body to ordered wire pairs (form default: style=form, explode=true):
 *  scalar -> k=v, array -> repeated key, nested object -> parent[child]=v.
 *  Shared by the oracle harness and, verbatim as FORM_MARSHAL_TS, the generated client. */
export function formBodyPairs(body: unknown): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const walk = (prefix: string, value: unknown): void => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      for (const item of value) walk(prefix, item);
      return;
    }
    if (typeof value === "object") {
      for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
        walk(prefix ? `${prefix}[${key}]` : key, inner);
      }
      return;
    }
    out.push([prefix, String(value)]);
  };
  if (body !== null && typeof body === "object" && !Array.isArray(body)) {
    for (const [key, value] of Object.entries(body as Record<string, unknown>)) walk(key, value);
  }
  return out;
}

/** formBodyPairs as emitted TypeScript source, kept typed so strict tsc passes. */
export const FORM_MARSHAL_TS = `function formBodyPairs(body: unknown): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const walk = (prefix: string, value: unknown): void => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      for (const item of value) walk(prefix, item);
      return;
    }
    if (typeof value === "object") {
      for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
        walk(prefix ? \`\${prefix}[\${key}]\` : key, inner);
      }
      return;
    }
    out.push([prefix, String(value)]);
  };
  if (body !== null && typeof body === "object" && !Array.isArray(body)) {
    for (const [key, value] of Object.entries(body as Record<string, unknown>)) walk(key, value);
  }
  return out;
}`;
