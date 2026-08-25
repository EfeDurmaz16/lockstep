/**
 * Flatten a request body into ordered wire pairs for x-www-form-urlencoded and
 * multipart/form-data. One source of truth: the oracle harness imports this, and
 * the generated TypeScript runtime inlines the byte-identical FORM_MARSHAL_TS
 * below. Keeping both off the same shape is what stops the oracle and the client
 * from drifting into two different "correct" encodings.
 *
 * Serialization is the OpenAPI form-body default: style=form, explode=true.
 *   - scalar      -> `key=value`
 *   - array       -> repeated key (`k=a&k=b`)
 *   - nested object -> deep-bracket keys (`parent[child]=v`, recursively)
 *
 * ponytail: per-field `encoding.style`/`encoding.explode` overrides (e.g.
 * explode=false comma-join) are not threaded from the spec into the runtime;
 * the form-body default covers Stripe/Slack/Twilio. Thread encoding metadata
 * into the IR if a spec declares a non-default field serialization.
 */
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

/**
 * The TypeScript source of the same marshaler, emitted verbatim into a generated
 * sdk.ts. Annotated so the strict-tsc gate passes (a stripped `.toString()` of the
 * function above would trip noImplicitAny). Logic mirrors formBodyPairs exactly;
 * the cross-language wire tests fail if they diverge.
 */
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
