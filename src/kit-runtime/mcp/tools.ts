/**
 * One MCP tool per operation (design-pr7 4.7): its arguments, its two schemas, its annotations and its definition.
 *
 * Arguments follow the wirekit convention the table's InputRow.arg already holds: every path, query, header and cookie
 * input by its own argument name (the wire name unless the model renamed it), and the request body as one `body`
 * argument. Two shaping arguments join when no input already takes the name: `fields` (keep only these fields of the
 * result) and, on a gated tool, `approval_id` (an approval a human gave on the loopback page, design-pr7 5.8 path B).
 * Neither reaches the API, and neither can grant consent by itself.
 *
 * Schemas: `runtime` is the full form of core/json-schema.ts, the same rules validateInput enforces; `advertised` is
 * the relaxation a client is shown, cut to a character budget, every cut counted. The server never trusts the
 * advertised form: every call is validated by invoke() against the table, so a bound a cut hid is still enforced.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import type { FieldError } from "../core/result.js";
import type { InputRow, OperationRow, OutputContract, SafetyClass, TypeRow, UseRow } from "../core/row.js";
import { JSON_SCHEMA_DIALECT, toJsonSchema, type JsonSchema, type SchemaCut } from "../core/json-schema.js";
import { isPlainObject, type TypeLookup } from "../core/shapes.js";
import type { RawArgs } from "../core/validate.js";
import { isGated } from "../core/safety.js";
import type { EraFeatures } from "./era.js";
import { envelopeSchema, plainResultSchema, type OutputSchemas } from "./results.js";

/** Moved from src/mcp-budget.ts:6, the one estimate every budget in this front uses. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export const FIELDS_ARG = "fields";
export const APPROVAL_ARG = "approval_id";
const ARGS_TYPE = "\u0000mcp-arguments";

export interface ToolArg {
  name: string;
  /** The input it fills; absent for the whole body. */
  input?: InputRow;
  body?: true;
  required: boolean;
}
export interface ArgLayout {
  args: ToolArg[];
  /** The shaping arguments this tool takes, by name. */
  fields?: string;
  approval?: string;
  /** Inputs no argument can reach because an earlier one took the name. */
  shadowed: InputRow[];
}

/** The arguments of one tool, in input order with the body last. */
export function argLayout(row: OperationRow): ArgLayout {
  const args: ToolArg[] = [];
  const taken = new Set<string>();
  const shadowed: InputRow[] = [];
  for (const input of row.inputs) {
    if (input.in === "body" && input.arg === "body") continue;
    if (taken.has(input.arg)) {
      shadowed.push(input);
      continue;
    }
    taken.add(input.arg);
    args.push({ name: input.arg, input, required: input.required });
  }
  if (row.body) {
    if (taken.has("body")) shadowed.push(...row.inputs.filter((input) => input.in === "body" && input.arg === "body"));
    else {
      taken.add("body");
      args.push({ name: "body", body: true, required: row.body.required });
    }
  }
  const layout: ArgLayout = { args, shadowed };
  if (row.response.kind === "json" || row.response.kind === "jsonOrSse") {
    if (!taken.has(FIELDS_ARG)) layout.fields = FIELDS_ARG;
  }
  if (isGated(row) && !taken.has(APPROVAL_ARG)) layout.approval = APPROVAL_ARG;
  return layout;
}

/** A tool's arguments as core RawArgs, with the shaping arguments apart. Unknown names and wrong shaping values are errors. */
export function rawArgsOf(row: OperationRow, layout: ArgLayout, args: unknown): { ok: true; raw: RawArgs; fields?: string[]; approvalId?: string } | { ok: false; fields: FieldError[] } {
  if (args !== undefined && args !== null && !isPlainObject(args)) {
    return { ok: false, fields: [{ path: "arguments", message: "the arguments should be a JSON object", code: "type" }] };
  }
  const given = (args ?? {}) as Record<string, unknown>;
  const byName = new Map(layout.args.map((arg) => [arg.name, arg] as const));
  const errors: FieldError[] = [];
  const raw: RawArgs = { values: {} };
  let fields: string[] | undefined;
  let approvalId: string | undefined;
  for (const [name, value] of Object.entries(given)) {
    if (value === undefined) continue;
    if (layout.fields !== undefined && name === layout.fields) {
      if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item === "")) errors.push({ path: name, message: `${name} should be a list of field names`, code: "type" });
      else fields = value as string[];
      continue;
    }
    if (layout.approval !== undefined && name === layout.approval) {
      if (typeof value !== "string" || value === "") errors.push({ path: name, message: `${name} should be the approval id the approval page gave`, code: "type" });
      else approvalId = value;
      continue;
    }
    const arg = byName.get(name);
    if (!arg) {
      errors.push({ path: name, message: `${name} is not an argument of ${row.mcp.tool}`, code: "unknown_field" });
      continue;
    }
    if (arg.body) raw.body = value;
    else raw.values[arg.input!.id] = value;
  }
  if (errors.length) return { ok: false, fields: errors };
  return { ok: true, raw, ...(fields ? { fields } : {}), ...(approvalId !== undefined ? { approvalId } : {}) };
}

export interface ToolSchemas { advertised: JsonSchema; runtime: JsonSchema; cuts: SchemaCut[] }

/** The arguments of a tool as one closed object type the schema writer can print. */
function argumentsType(row: OperationRow, layout: ArgLayout): TypeRow {
  return {
    id: ARGS_TYPE,
    name: "arguments",
    shape: {
      k: "object",
      extra: "closed",
      fields: layout.args.map((arg) => {
        const type: UseRow = arg.body ? row.body!.type : arg.input!.type;
        const doc = arg.body ? undefined : arg.input!.doc;
        return {
          wire: arg.name,
          type,
          ...(arg.required ? { required: true as const } : {}),
          ...(doc ? { doc } : {}),
          ...(arg.input?.deprecated ? { deprecated: true as const } : {}),
          ...(arg.input?.default !== undefined ? { default: arg.input.default } : {}),
        };
      }),
    },
  };
}

function decodePointer(text: string): string {
  return text.replace(/~1/g, "/").replace(/~0/g, "~");
}

/** The document of toJsonSchema with its root def (the arguments type) inlined, so the root is `type: object`. */
function inlineRoot(document: JsonSchema, keepDialect: boolean): JsonSchema {
  const ref = typeof document.$ref === "string" ? document.$ref : undefined;
  const defs = { ...((document.$defs as Record<string, JsonSchema> | undefined) ?? {}) };
  const name = ref?.startsWith("#/$defs/") ? decodePointer(ref.slice("#/$defs/".length)) : undefined;
  const body = name !== undefined ? defs[name] : undefined;
  if (!name || !body) return document;
  delete defs[name];
  const { title: _title, ...rest } = body;
  void _title;
  return {
    ...(keepDialect ? { $schema: JSON_SCHEMA_DIALECT } : {}),
    ...rest,
    ...(Object.keys(defs).length ? { $defs: defs } : {}),
  };
}

/**
 * The advertised `body` argument written out in place when it is a reference to a def used nowhere else: a client or a
 * model that does not follow `$ref` still sees the body's fields. A def that is shared or recursive stays a reference.
 */
function inlineBody(schema: JsonSchema): JsonSchema {
  const properties = schema.properties as Record<string, JsonSchema> | undefined;
  const body = properties?.body;
  const defs = schema.$defs as Record<string, JsonSchema> | undefined;
  if (!properties || !body || !defs) return schema;
  const ref = typeof body.$ref === "string" ? body.$ref : undefined;
  const name = ref?.startsWith("#/$defs/") ? decodePointer(ref.slice("#/$defs/".length)) : undefined;
  const target = name !== undefined ? defs[name] : undefined;
  if (!ref || name === undefined || !target) return schema;
  const uses = JSON.stringify(schema).split(JSON.stringify(ref)).length - 1;
  if (uses !== 1) return schema;
  const { [name]: _moved, ...rest } = defs;
  void _moved;
  const { title: _title, ...shape } = target;
  void _title;
  const { $ref: _ref, ...annotations } = body;
  void _ref;
  const out: JsonSchema = { ...schema, properties: { ...properties, body: { ...shape, ...annotations } } };
  if (Object.keys(rest).length) out.$defs = rest;
  else delete out.$defs;
  return out;
}

/** Keywords that only annotate: merged into a node they validate nothing in it. */
function withShaping(schema: JsonSchema, layout: ArgLayout): JsonSchema {
  const properties = { ...((schema.properties as Record<string, JsonSchema> | undefined) ?? {}) };
  if (layout.fields) properties[layout.fields] = { type: "array", items: { type: "string", minLength: 1 }, description: "Keep only these fields of the result (dotted paths reach inside objects)." };
  if (layout.approval) properties[layout.approval] = { type: "string", minLength: 1, description: "The approval id from the approval page, after a human approved this exact call." };
  const out: JsonSchema = { ...schema, type: "object", properties };
  return out;
}

/** The tool's argument schemas: the advertised form within `maxAdvertisedChars`, and the full form. */
export function toolSchemas(row: OperationRow, types: TypeLookup, options: { maxAdvertisedChars: number }): ToolSchemas {
  const layout = argLayout(row);
  const synthetic = argumentsType(row, layout);
  const lookup: TypeLookup = (id) => (id === ARGS_TYPE ? synthetic : types(id));
  const root: UseRow = { ref: ARGS_TYPE };
  const advertised = toJsonSchema(root, lookup, { direction: "request", form: "advertised", maxChars: options.maxAdvertisedChars });
  const runtime = toJsonSchema(root, lookup, { direction: "request", form: "full" });
  const prefix = `#/$defs/arguments`;
  const cuts = advertised.cuts.map((cut) => (cut.path.startsWith(prefix) ? { ...cut, path: `#${cut.path.slice(prefix.length)}` } : cut));
  return {
    advertised: withShaping(inlineBody(inlineRoot(advertised.schema, false)), layout),
    runtime: withShaping(inlineRoot(runtime.schema, true), layout),
    cuts,
  };
}

export interface ToolAnnotations { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }

/** Annotations from the safety class and the retry class: hints a client may show, never what the server relies on. */
export function annotationsOf(row: OperationRow): ToolAnnotations {
  const klass: SafetyClass = row.safety.class;
  return {
    readOnlyHint: klass === "read",
    destructiveHint: klass === "destructive" || klass === "money",
    idempotentHint: klass === "read" || row.retry.class === "idempotent" || row.retry.class === "safe",
    openWorldHint: true,
  };
}

export const META_OPERATION = "io.lockstep/operation";
export const META_CONTRACT = "io.lockstep/contract";
export const META_SAFETY = "io.lockstep/safety";
export const META_CUTS = "io.lockstep/cuts";

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
  annotations: ToolAnnotations;
  _meta: Record<string, unknown>;
}

/**
 * Whether a row is a tool at all. A raw text or bytes request body has no argument form here; the kit's model plans
 * no MCP name for such an operation (the ledger's rule), so the server does not list it either.
 */
export function mcpCallable(row: Pick<OperationRow, "body">): boolean {
  return !row.body || (row.body.encoding !== "bytes" && row.body.encoding !== "text");
}

/** Whether a row's results carry the envelope of design-pr7 5.9 (an empty or bytes result is a fixed plain shape). */
export function hasEnvelope(row: OperationRow): boolean {
  return row.response.kind === "json" || row.response.kind === "jsonOrSse" || row.response.kind === "text" || row.response.kind === "sse";
}

/**
 * The definition of one tool for one client era. `description` comes from describe.ts; `contract` says whether the
 * typed part of the envelope is promised (only on evidence, or when the operator asked for `always`).
 */
export function toolDefinition(row: OperationRow, types: TypeLookup, contract: OutputContract, era: EraFeatures, options: { maxAdvertisedChars: number; description: string; outputSchemas?: OutputSchemas }): ToolDefinition {
  const schemas = toolSchemas(row, types, { maxAdvertisedChars: options.maxAdvertisedChars });
  const outputSchemas = options.outputSchemas ?? "verified";
  const output = era.outputSchema && outputSchemas !== "never" ? (hasEnvelope(row) ? envelopeSchema(row, types, contract, outputSchemas) : plainResultSchema(row)) : undefined;
  return {
    name: row.mcp.tool,
    title: row.mcp.title,
    description: options.description,
    inputSchema: schemas.advertised,
    ...(output ? { outputSchema: output } : {}),
    annotations: annotationsOf(row),
    _meta: {
      [META_OPERATION]: row.key,
      [META_CONTRACT]: contract.status,
      [META_SAFETY]: row.safety.class,
      ...(schemas.cuts.length ? { [META_CUTS]: schemas.cuts.length } : {}),
    },
  };
}
