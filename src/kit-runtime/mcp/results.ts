/**
 * What a tool call returns (design-pr7 5.7, 5.9). The pipeline is fixed: validation and the removal of undocumented
 * fields happen in invoke(); here every string goes through untrusted(..., "model"), then `fields` narrows, then the
 * budget cuts (arrays from the end, then long strings, the JSON kept valid, the total and a way to narrow stated),
 * then the text is the same JSON as structuredContent.
 *
 * The envelope: every data tool declares an output schema that every result satisfies. `result` holds the value only
 * when it passed validation against the documented type, and is typed in the schema only when the operation's output
 * contract is verified; a drifted value goes under `unvalidated` with notes that never carry a value, so a client that
 * validates never sees a protocol error because the API drifted.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { JSON_SCHEMA_DIALECT, toJsonSchema, type JsonSchema } from "../core/json-schema.js";
import type { CommandResult, DriftNote, Failure, Warning } from "../core/result.js";
import type { OpKey, OperationRow, OutputContract, PathRow } from "../core/row.js";
import { untrusted, untrustedDeep } from "../core/sanitize.js";
import { isPlainObject, validateValue, valueAt, withValueAt, type TypeLookup } from "../core/shapes.js";
import type { RawArgs } from "../core/validate.js";
import type { EraFeatures } from "./era.js";

export type OutputSchemas = "verified" | "always" | "never";

export interface ResultEnvelope {
  result?: unknown;
  unvalidated?: unknown;
  drift?: DriftNote[];
  page?: { next: string | null; fetched: number };
  truncated?: { reason: "budget"; kept: number; total?: number; hint: string };
  warnings?: Warning[];
  idempotencyKey?: string;
}
export interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: true;
  _meta?: Record<string, unknown>;
}

export const META_DRIFT = "io.lockstep/drift";

/**
 * The envelope's schema. `result` is typed only when the contract is verified (or the operator asked for `always`);
 * the other members are typed loosely on purpose: the schema is sent once per tool, and a client validates the typed
 * part, which is the only promise.
 */
/** True when the envelope's `result` carries the documented response type. An event stream's events never do. */
function typedResult(row: OperationRow, contract: OutputContract, outputSchemas: OutputSchemas): row is OperationRow & { response: { type: NonNullable<OperationRow["response"]["type"]> } } {
  if (!row.response.type || row.response.kind === "sse") return false;
  return outputSchemas === "always" || (outputSchemas === "verified" && contract.status === "verified");
}

export function envelopeSchema(row: OperationRow, types: TypeLookup, contract: OutputContract, outputSchemas: OutputSchemas = "verified"): JsonSchema {
  let result: JsonSchema = {};
  let defs: Record<string, JsonSchema> | undefined;
  if (typedResult(row, contract, outputSchemas)) {
    const full = toJsonSchema(row.response.type, types, { direction: "response", form: "full" }).schema;
    const { $schema: _dialect, $defs, ...rest } = full;
    void _dialect;
    result = rest;
    defs = $defs as Record<string, JsonSchema> | undefined;
  }
  return {
    ...(defs && Object.keys(defs).length ? { $schema: JSON_SCHEMA_DIALECT } : {}),
    type: "object",
    properties: {
      result,
      unvalidated: {},
      drift: { type: "array", items: { type: "object" } },
      page: { type: "object" },
      truncated: { type: "object" },
      warnings: { type: "array", items: { type: "object" } },
      idempotencyKey: { type: "string" },
    },
    additionalProperties: false,
    ...(defs && Object.keys(defs).length ? { $defs: defs } : {}),
  };
}

/**
 * The schema of a result with no envelope: an empty response is `{result: null, status}`, a bytes response is its
 * size and media type. Fixed shapes, so they are typed whatever the contract.
 */
export function plainResultSchema(row: Pick<OperationRow, "response">): JsonSchema {
  const common = { warnings: { type: "array", items: { type: "object" } }, idempotencyKey: { type: "string" } };
  if (row.response.kind === "bytes") {
    return { type: "object", properties: { bytes: { type: ["integer", "null"] }, media: { type: "string" }, ...common }, required: ["bytes"], additionalProperties: false };
  }
  return { type: "object", properties: { result: { type: "null" }, status: { type: ["integer", "null"] }, ...common }, required: ["result", "status"], additionalProperties: false };
}

/* ------------------------------------------------------------------------
 * fields
 * --------------------------------------------------------------------- */

function pick(value: unknown, paths: readonly string[][]): unknown {
  if (Array.isArray(value)) return value.map((item) => pick(item, paths));
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  const heads = new Map<string, string[][]>();
  for (const path of paths) {
    const [head, ...rest] = path;
    if (head === undefined) continue;
    const list = heads.get(head) ?? [];
    list.push(rest);
    heads.set(head, list);
  }
  for (const [head, rests] of heads) {
    if (!Object.hasOwn(value, head)) continue;
    out[head] = rests.some((rest) => rest.length === 0) ? value[head] : pick(value[head], rests);
  }
  return out;
}

/** What a `fields` argument kept, and the fields that no item (or the value) has. */
export interface Projection { value: unknown; unknown: string[] }

/**
 * Keep only `fields` (dotted paths): of each item when the response is a list with a known items path, of the one
 * object a single-key wrapper holds ({server: {...}}) when no field names the wrapper, else of the value. A field
 * nothing has is reported, never answered with an empty value: when no field matches, the value stays whole.
 */
export function applyFields(value: unknown, fields: readonly string[], itemsPath?: PathRow): Projection {
  const paths = fields.map((field) => field.split(".").filter((part) => part !== ""));
  let at: PathRow = [];
  let target = value;
  const items = itemsPath?.length ? valueAt(value, itemsPath) : undefined;
  if (Array.isArray(items)) {
    at = itemsPath!;
    target = items;
  } else if (isPlainObject(value)) {
    const keys = Object.keys(value);
    const inner = keys.length === 1 ? value[keys[0]!] : undefined;
    if (isPlainObject(inner) && !paths.some((path) => path[0] === keys[0])) {
      at = [keys[0]!];
      target = inner;
    }
  }
  const rows = Array.isArray(target) ? target : [target];
  if (!rows.length) return { value, unknown: [] };
  const has = (row: unknown, path: readonly string[]): boolean => {
    let inner = row;
    for (const part of path) inner = isPlainObject(inner) ? inner[part] : undefined;
    return inner !== undefined;
  };
  const known = paths.filter((path) => rows.some((row) => has(row, path)));
  const unknown = fields.filter((_, index) => !known.includes(paths[index]!));
  if (!known.length) return { value, unknown };
  const picked = pick(target, known);
  return { value: at.length ? withValueAt(value, at, picked) : picked, unknown };
}

/* ------------------------------------------------------------------------
 * The budget
 * --------------------------------------------------------------------- */

interface Cut { kept: number; total: number; kind: "array" | "string" }

/** The largest array or string in `value`, by serialized size, with the path to it. */
function largest(value: unknown, path: Array<string | number> = [], best: { path: Array<string | number>; size: number; kind: "array" | "string" } | undefined = undefined): { path: Array<string | number>; size: number; kind: "array" | "string" } | undefined {
  let found = best;
  if (Array.isArray(value)) {
    const size = JSON.stringify(value).length;
    if (value.length > 0 && (!found || size > found.size)) found = { path, size, kind: "array" };
    value.forEach((item, index) => {
      found = largest(item, [...path, index], found);
    });
  } else if (isPlainObject(value)) {
    for (const [key, inner] of Object.entries(value)) found = largest(inner, [...path, key], found);
  } else if (typeof value === "string" && value.length > 200) {
    const size = value.length;
    if (!found || size > found.size) found = { path, size, kind: "string" };
  }
  return found;
}

/**
 * The value cut until `measure(value)` is at most `maxChars`: the largest array loses items from its end, then the
 * largest string is cut with the count of characters left. Returns the cuts made, the first one first.
 */
export function fitToBudget(value: unknown, maxChars: number, measure: (candidate: unknown) => number): { value: unknown; cuts: Cut[] } {
  const cuts: Cut[] = [];
  let current = value;
  for (let round = 0; round < 200 && measure(current) > maxChars; round += 1) {
    const target = largest(current);
    if (!target) break;
    const inner = valueAt(current, target.path);
    const excess = measure(current) - maxChars;
    if (target.kind === "array" && Array.isArray(inner)) {
      // Drop enough items from the end to cover the excess, judged by the average item size, at least one.
      const average = Math.max(1, target.size / inner.length);
      const drop = Math.min(inner.length, Math.max(1, Math.ceil(excess / average)));
      const keep = inner.length - drop;
      cuts.push({ kept: keep, total: inner.length, kind: "array" });
      current = withValueAt(current, target.path, inner.slice(0, keep));
    } else if (typeof inner === "string") {
      const keep = Math.max(0, inner.length - excess - 60);
      cuts.push({ kept: keep, total: inner.length, kind: "string" });
      current = withValueAt(current, target.path, `${inner.slice(0, keep)}... (${inner.length - keep} more characters)`);
    } else break;
  }
  return { value: current, cuts };
}

/* ------------------------------------------------------------------------
 * Results
 * --------------------------------------------------------------------- */

export interface ShapeOptions {
  maxResultTokens: number;
  fields?: string[];
  contract: OutputContract;
  outputSchemas?: OutputSchemas;
  types: TypeLookup;
  /** A sentence naming the row's narrowing arguments, for the truncation hint. */
  narrow?: string;
}

function textResult(text: string, extra: Partial<ToolResult> = {}): ToolResult {
  return { content: [{ type: "text", text }], ...extra };
}

/** The value of a bytes response, summarized: its size and media type, never the bytes. */
function bytesSummary(value: unknown, row: OperationRow): Record<string, unknown> {
  let size: number | undefined;
  if (value instanceof Uint8Array) size = value.byteLength;
  else if (value instanceof ArrayBuffer) size = value.byteLength;
  else if (typeof value === "string") size = value.length;
  else if (value && typeof value === "object" && typeof (value as { size?: unknown }).size === "number") size = (value as { size: number }).size;
  return { bytes: size ?? null, ...(row.response.media ? { media: row.response.media } : {}) };
}

/** A successful or failed CommandResult as a tool result. Failures go through failureResult. */
export function shapeResult(result: CommandResult, row: OperationRow, era: EraFeatures, options: ShapeOptions): ToolResult {
  if (!result.ok) return failureResult(result.failure, result.meta.warnings);
  const meta = result.meta;
  let fieldWarning: Warning | undefined;
  let projected: unknown = result.data;
  if (options.fields?.length && row.response.kind !== "empty" && row.response.kind !== "bytes") {
    const kept = applyFields(result.data, options.fields, row.response.itemsPath);
    projected = kept.value;
    if (kept.unknown.length) fieldWarning = { kind: "unknown-fields", message: `no ${row.response.itemsPath?.length ? "item" : "value"} has ${kept.unknown.map((field) => JSON.stringify(field)).join(", ")}; ${kept.unknown.length === options.fields.length ? "the whole result is returned" : "the other fields were kept"}` };
  }
  const allWarnings = fieldWarning ? [...meta.warnings, fieldWarning] : meta.warnings;
  const warnings = allWarnings.length ? allWarnings : undefined;
  if (row.response.kind === "empty" || row.response.kind === "bytes") {
    // An empty success still has a `result` (null), as every other success does, so a model reads one shape.
    const value = row.response.kind === "bytes" ? bytesSummary(result.data, row) : { result: null, status: meta.status ?? null };
    const body: Record<string, unknown> = { ...value, ...(warnings ? { warnings } : {}), ...(meta.idempotencyKey !== undefined ? { idempotencyKey: meta.idempotencyKey } : {}) };
    return textResult(JSON.stringify(body), era.structuredContent ? { structuredContent: body } : {});
  }
  const drift = meta.drift?.length ? meta.drift : undefined;
  const value = untrustedDeep(projected, "model");
  const base: ResultEnvelope = {
    ...(meta.page ? { page: { next: meta.page.next, fetched: meta.page.fetched } } : {}),
    ...(warnings ? { warnings } : {}),
    ...(meta.idempotencyKey !== undefined ? { idempotencyKey: meta.idempotencyKey } : {}),
  };
  const envelopeOf = (candidate: unknown): ResultEnvelope => (drift ? { unvalidated: candidate, drift, ...base } : { result: candidate, ...base });
  const maxChars = Math.max(200, options.maxResultTokens * 4);
  const fitted = fitToBudget(value, maxChars, (candidate) => JSON.stringify(envelopeOf(candidate)).length + 400);
  let envelope = envelopeOf(fitted.value);
  if (fitted.cuts.length) {
    const first = fitted.cuts[0]!;
    const hint = first.kind === "array"
      ? `kept ${first.kept} of ${first.total} items to stay within ${options.maxResultTokens} tokens; ask for fewer (a page size or filter argument${options.narrow ? `: ${options.narrow}` : ""}), pass fields to keep fewer fields, or start the server with a larger --max-result-tokens`
      : `a text value was cut to ${first.kept} of ${first.total} characters to stay within ${options.maxResultTokens} tokens; pass fields to keep fewer fields${options.narrow ? ` or narrow with ${options.narrow}` : ""}, or start the server with a larger --max-result-tokens`;
    envelope = { ...envelope, truncated: { reason: "budget" as const, kept: first.kept, total: first.total, hint } };
  }
  // The value as sent (sanitized, narrowed by fields, cut to the budget) is typed only if it still satisfies the
  // documented type; else it is reported as unvalidated, so a client that validates against the declared
  // outputSchema never fails. Checked on the sent value, which is within the budget.
  if (!drift && typedResult(row, options.contract, options.outputSchemas ?? "verified")) {
    if (validateValue(fitted.value, row.response.type, options.types, { direction: "response", maxViolations: 1 }).length) {
      const { result: _typed, ...rest } = envelope;
      void _typed;
      envelope = { unvalidated: fitted.value, ...rest };
    }
  }
  const text = JSON.stringify(envelope);
  const structured = envelope as Record<string, unknown>;
  return {
    content: [{ type: "text", text }],
    ...(era.structuredContent ? { structuredContent: structured } : {}),
    ...(drift ? { _meta: { [META_DRIFT]: drift } } : {}),
  };
}

/** A rendered next step: a tool call, or a sentence. */
export interface RenderedStep { tool?: string; arguments?: Record<string, unknown>; text?: string }

/** The longest value a not-found sentence repeats back. */
const LOOKED_UP_CHARS = 120;

/**
 * The sentence that closes the next steps of an API failure, so the model always reads what to do (the row's links
 * give tool steps for a few reasons only). A not-found names the path values it looked up; a failed write says it
 * may have been applied. Undefined for a reason whose message already says what to do.
 */
export function reasonStep(row: OperationRow, failure: Failure, raw?: RawArgs, toolOf?: (key: OpKey) => string | undefined): RenderedStep | undefined {
  switch (failure.reason) {
    case "validation": {
      // The values the model gave for the fields that failed (never a header or cookie), and where valid ids come from.
      const given: string[] = [];
      const sources: string[] = [];
      for (const field of (failure.fields ?? []).slice(0, 3)) {
        const input = row.inputs.find((candidate) => candidate.arg === field.path && candidate.in !== "header" && candidate.in !== "cookie");
        const value = input ? raw?.values[input.id] : givenInBody(raw?.body, field.path);
        if (value !== undefined) given.push(`${field.path} = ${JSON.stringify(value).slice(0, LOOKED_UP_CHARS)}`);
        const feed = input?.role === "identity" && toolOf ? (row.links?.feeds ?? []).filter((candidate) => candidate.input === input.id).map((candidate) => toolOf(candidate.from)).find((tool) => tool !== undefined) : undefined;
        if (feed) sources.push(`${field.path} values come from ${feed}`);
      }
      return { text: [...(given.length ? [`You passed ${given.join(", ")}.`] : []), ...(sources.length ? [`Valid ${sources.join("; valid ")}.`] : []), "Fix the arguments the message names to match the input schema, then call again."].join(" ") };
    }
    case "not_found": {
      const looked = row.inputs
        .filter((input) => input.in === "path")
        .map((input) => [input.arg, raw?.values[input.id]] as const)
        .filter(([, value]) => value !== undefined && value !== null && value !== "")
        .map(([arg, value]) => `${arg} ${JSON.stringify(value).slice(0, LOOKED_UP_CHARS)}`);
      return { text: `Nothing was found${looked.length ? ` for ${looked.join(", ")}` : ""}. Check each value against a list call, or ask the user; do not guess an id.` };
    }
    case "forbidden":
      return { text: "The credential is not allowed to do this. Check its scopes or permissions, or ask the user for access." };
    case "conflict":
      return { text: "The resource is not in a state that allows this call. Read its current state before you call again." };
    case "rate_limited": {
      const waitMs = failure.detail?.retryAfterMs;
      return { text: typeof waitMs === "number" ? `Wait ${Math.max(1, Math.ceil(waitMs / 1000))} seconds, then call again.` : "Wait before you call again, and make fewer calls." };
    }
    case "api_error":
      if (failure.status !== undefined && failure.status >= 500) {
        return { text: row.safety.class === "read" ? "The API failed on its side. Try again later; if it keeps failing, tell the user." : "The API failed on its side, and the write may have been applied. Check before you call again; if it keeps failing, tell the user." };
      }
      return { text: "Fix the arguments the message names, then call again." };
    default:
      return undefined;
  }
}

/** The value at a dotted `body.a.b` path of the body the model gave, or undefined. */
function givenInBody(body: unknown, path: string): unknown {
  const parts = path.split(".");
  if (parts[0] !== "body" || parts.length < 2) return undefined;
  let node: unknown = body;
  for (const part of parts.slice(1)) {
    if (!isPlainObject(node) || !Object.hasOwn(node, part)) return undefined;
    node = node[part];
  }
  return node;
}

/** A failure as an isError result: the reason, the message, the field errors, the next steps, and whether anything was sent. */
export function failureResult(failure: Failure, warnings: readonly Warning[] = [], steps?: RenderedStep[], extra: Record<string, unknown> = {}): ToolResult {
  const body: Record<string, unknown> = {
    error: {
      reason: failure.reason,
      message: failure.message,
      ...(failure.status !== undefined ? { status: failure.status } : {}),
      ...(failure.code !== undefined ? { code: failure.code } : {}),
      ...(failure.requestId !== undefined ? { requestId: failure.requestId } : {}),
      ...(failure.fields?.length ? { fields: failure.fields } : {}),
      retryable: failure.retryable,
      sent: failure.sent,
      ...(failure.idempotencyKey !== undefined ? { idempotencyKey: failure.idempotencyKey } : {}),
      next: steps ?? failure.next.filter((step) => step.text).map((step) => ({ text: step.text })),
      ...extra,
    },
    ...(warnings.length ? { warnings } : {}),
  };
  return { content: [{ type: "text", text: untrusted(JSON.stringify(body), "model", { maxChars: Number.POSITIVE_INFINITY, keepNewlines: true }) }], isError: true };
}
