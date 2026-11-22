import type { Omission } from "../ir.js";
import type { OperationKey } from "../match/key.js";
import type { JsonPointer } from "../source/pointers.js";

/**
 * What lowering says about a spec: "the spec declares X and the kit does not
 * carry it" (today's `Omission`). Shown by `inspect` and the README, and the row
 * the capability ledger is built from. Not a kernel `Finding`: no blame, no
 * evidence class, no fingerprint (design-pr3 2.4).
 *
 * The code table is shared with the legacy view's loss pass (the v1 omission
 * scan, moved to `src/graph/legacy-loss.ts`), and so are sorting, aggregation
 * and the `inspect` block: legacy `Omission` rows map onto these functions
 * (`omissionSeverity`, `sortOmissions`, `formatOmissionRows`).
 */

export type DiagnosticSeverity = "operation" | "degraded" | "info";    // today's OmissionSeverity, same meaning

export interface Diagnostic {
  /** Stable machine name: "schema.prefixItems", "auth.unknownScheme", "response.unresolvedRef". Today's Omission.construct. */
  readonly code: string;
  readonly severity: DiagnosticSeverity;
  readonly message: string;
  readonly pointer: JsonPointer;
  readonly operation?: OperationKey;
  /** The path and method as the legacy Omission row printed them. */
  readonly path?: string;
  readonly method?: string;
  /** Set on an aggregated row; `pointer` names the first occurrence. */
  readonly count?: number;
}

export interface DiagnosticCodeSpec {
  readonly severity: DiagnosticSeverity;
  /** What the compiler does instead. One sentence, no trailing period. */
  readonly text: string;
  /** One row for the whole document with a count, instead of one row per occurrence. */
  readonly aggregate?: boolean;
}

/**
 * Every construct the compiler knows it does not model, moved here from
 * `src/omissions.ts` (`UNMODELED`). Literal keys, so a code is checked where it
 * is written.
 */
export const DIAGNOSTIC_CODE_TABLE = {
  "schema.prefixItems": {
    severity: "degraded",
    text: "tuple positions are not modeled; read as an array of the union of the positional types",
  },
  "schema.patternProperties": {
    severity: "degraded",
    text: "property name patterns are not modeled; read as an open object",
  },
  "schema.additionalPropertiesType": {
    severity: "degraded",
    text: "the value type of extra keys is not modeled; read as an open object",
    aggregate: true,
  },
  "schema.numericEnum": {
    severity: "degraded",
    text: "enum members of a number or integer are not modeled; read as the bare numeric type",
    aggregate: true,
  },
  "schema.not": { severity: "degraded", text: "not is not modeled; the excluded shape is accepted" },
  "schema.conditional": {
    severity: "degraded",
    text: "if/then/else is not modeled; only the unconditional keywords are read",
  },
  "schema.dependent": {
    severity: "degraded",
    text: "dependentSchemas and dependentRequired are not modeled; the dependency is not enforced",
  },
  "schema.propertyNames": { severity: "degraded", text: "propertyNames is not modeled; any key is accepted" },
  "schema.contains": { severity: "degraded", text: "contains is not modeled; any item is accepted" },
  "schema.unevaluated": {
    severity: "degraded",
    text: "unevaluatedProperties and unevaluatedItems are not modeled; read as open",
  },
  "schema.dynamicRef": { severity: "degraded", text: "$dynamicRef is not resolved; read as unknown" },
  "schema.refSiblings": {
    severity: "degraded",
    text: "shape keywords beside $ref are ignored; only the referenced schema, nullable and description are read",
  },
  "schema.constraints": {
    severity: "info",
    text: "value constraints are not enforced by generated types",
    aggregate: true,
  },
  "schema.integerFormat": {
    severity: "info",
    text: "integer format is not carried; int64 values are typed as the language's plain integer or number",
    aggregate: true,
  },
  "schema.readWriteOnly": {
    severity: "info",
    text: "readOnly and writeOnly are not modeled; the field appears in both request and response types",
    aggregate: true,
  },
  "schema.xml": { severity: "info", text: "xml serialization hints are not read; bodies are JSON, form or multipart", aggregate: true },
  "ref.remote": { severity: "degraded", text: "remote $ref was not fetched; the target is read as unknown" },
  "ref.file": {
    severity: "degraded",
    text: "file $ref could not be read (missing, or outside the spec folder); the target is read as unknown",
  },
  "ref.unresolved": { severity: "degraded", text: "$ref points at nothing in the document; the target is read as unknown" },
  "parameter.in": { severity: "degraded", text: "parameter location is not modeled; the parameter is not sent" },
  "parameter.unnamed": { severity: "degraded", text: "parameter has no name; it is not sent" },
  "parameter.content": {
    severity: "degraded",
    text: "parameter content serialization is not modeled; the value is typed from its schema and sent as a plain string",
  },
  "parameter.style": {
    severity: "degraded",
    text: "parameter style is not written by generated transports; arrays go one key per item and objects are not expanded",
  },
  "parameter.arrayFormat": {
    severity: "degraded",
    text: "array format is recorded on the parameter but generated transports send one key per item",
  },
  "operation.servers": {
    severity: "degraded",
    text: "server override is not applied; the operation is sent to the API base URL",
  },
  "operation.callbacks": { severity: "info", text: "callbacks are not modeled; no receiver is generated", aggregate: true },
  "servers.variables": {
    severity: "degraded",
    text: "server URL variables are set to their declared defaults and other values are not offered; a variable with no default stays in the URL as written",
  },
  "servers.alternates": { severity: "info", text: "only the first server is used as the base URL", aggregate: true },
  "requestBody.alternateContent": {
    severity: "info",
    text: "only one request content type is sent; the others are not offered",
    aggregate: true,
  },
  "response.alternateSuccess": {
    severity: "info",
    text: "only one success response is typed; other 2xx bodies are not",
    aggregate: true,
  },
  "response.headers": { severity: "info", text: "response headers are not typed", aggregate: true },
  "response.links": { severity: "info", text: "response links are not modeled", aggregate: true },
  "media.itemSchema": {
    severity: "degraded",
    text: "itemSchema is read for text/event-stream only; items of this sequential media type are not typed",
  },
  "media.encoding": {
    severity: "info",
    text: "per-part encoding (content type, headers, style) is not applied to form and multipart bodies",
    aggregate: true,
  },
  "schema.unionSiblings": {
    severity: "degraded",
    text: "properties beside oneOf/anyOf are not merged into each arm; where the schema is used directly, only the arms are read",
  },
  "schema.constraintUnion": {
    severity: "degraded",
    text: "oneOf/anyOf arms that only add constraints are not enforced; read as the object they constrain",
  },
  "schema.mixedEnum": {
    severity: "degraded",
    text: "enum members of a type other than the one the field is read as are dropped",
  },
  "schema.constValue": {
    severity: "degraded",
    text: "a const or enum whose values are not strings is read as its bare type; the values are not pinned",
    aggregate: true,
  },
  "schema.contentSchema": {
    severity: "info",
    text: "contentSchema is not read; the encoded content is typed as a plain string",
    aggregate: true,
  },
  "schema.discriminatorName": {
    severity: "degraded",
    text: "a Swagger 2 discriminator (a bare property name) is not read; subtypes are not narrowed by it",
  },
  "parameter.allowReserved": {
    severity: "degraded",
    text: "allowReserved is not applied; reserved characters in the value are percent-encoded",
  },
  "parameter.allowEmptyValue": {
    severity: "info",
    text: "allowEmptyValue is not applied; an empty value is not sent as a bare key",
    aggregate: true,
  },
  "parameter.transportHeader": {
    severity: "degraded",
    text: "the transport owns this header; the declared parameter is not offered and its value is not sent",
  },
  "requestBody.unsendableContent": {
    severity: "degraded",
    text: "the body parameter is sent as JSON, but the operation consumes no JSON type",
  },
  "response.unreadableContent": {
    severity: "degraded",
    text: "the success response is read as JSON, but the operation produces no JSON type",
  },
  "response.streamSchema": {
    severity: "degraded",
    text: "the event-stream schema beside a JSON response is not read; stream events are typed as the JSON response",
  },
  "response.file": {
    severity: "degraded",
    text: "a Swagger 2 file response is read as an untyped JSON value; the bytes are not returned as a file",
  },
  "keyword.unknown": {
    severity: "info",
    text: "keyword is not read by the compiler and not otherwise named; it has no effect on the kit",
    aggregate: true,
  },
} as const satisfies Record<string, DiagnosticCodeSpec>;

export type DiagnosticCode = keyof typeof DIAGNOSTIC_CODE_TABLE;

/**
 * Codes the graph's semantics write with a message of their own, because the
 * message names the instance (the scheme, the field, the keyword). Listed so
 * every code the compiler writes has its severity in one place. The v1
 * omission scan never writes them, so they stay out of `UNMODELED`.
 */
export const SEMANTIC_CODE_TABLE = {
  "auth.unusable": {
    severity: "degraded",
    text: "a security alternative no generated client can send is dropped, or the operation falls back to the closest credential",
  },
  "auth.scopes": { severity: "degraded", text: "a scope list that is not an array of strings is repaired" },
  "schema.allOfConflict": {
    severity: "degraded",
    text: "allOf members disagree; a property keeps the last member's type, and members that are not all objects are read as a union",
  },
  "lockstep.keywordNotConsumed": {
    severity: "degraded",
    text: "a keyword the graph carries was not read here; it has no effect on the kit",
  },
  "hint.stainless": { severity: "info", text: "an x-stainless key is not read; Stainless keeps SDK names and settings in its own config" },
  "hint.unusable": { severity: "info", text: "an owner hint the compiler cannot read is ignored" },
  // design-pr3 4.3: an operation the kit cannot type says why (the undiagnosed-loss rule).
  "media.untyped": {
    severity: "info",
    text: "a JSON media type declares no schema, or an empty one; the kit types the value as unknown",
  },
} as const satisfies Record<string, DiagnosticCodeSpec>;

export type SemanticCode = keyof typeof SEMANTIC_CODE_TABLE;

/** Every code the compiler writes, read by any code: the v1 table and the semantic codes. */
export const DIAGNOSTIC_CODES: Readonly<Record<string, DiagnosticCodeSpec>> = { ...DIAGNOSTIC_CODE_TABLE, ...SEMANTIC_CODE_TABLE };

/** A semantic row: severity from the table, message from the writer. */
export function semanticRow(
  code: SemanticCode,
  message: string,
  pointer: JsonPointer,
  where: { readonly operation?: OperationKey; readonly path?: string; readonly method?: string } = {},
): Diagnostic {
  return {
    code,
    severity: SEMANTIC_CODE_TABLE[code].severity,
    message,
    pointer,
    ...(where.operation ? { operation: where.operation } : {}),
    ...(where.path !== undefined ? { path: where.path } : {}),
    ...(where.method ? { method: where.method } : {}),
  };
}

const SEVERITY_RANK: Record<DiagnosticSeverity, number> = { operation: 0, degraded: 1, info: 2 };

/** Stable order: severity, then code, then the order the rows were written. The one sort, for diagnostics and omission rows alike. */
export function sortBySeverity<T>(rows: readonly T[], severity: (row: T) => DiagnosticSeverity, code: (row: T) => string): T[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) =>
      SEVERITY_RANK[severity(a.row)] - SEVERITY_RANK[severity(b.row)]
      || code(a.row).localeCompare(code(b.row))
      || a.index - b.index)
    .map((entry) => entry.row);
}

/** Sorted so two lowerings of the same document write the same list. */
export function sortDiagnostics(rows: readonly Diagnostic[]): Diagnostic[] {
  return sortBySeverity(rows, (row) => row.severity, (row) => row.code);
}

/** One place a construct was seen, before rows are aggregated. */
export interface DiagnosticOccurrence {
  readonly code: string;
  readonly pointer: JsonPointer;
  /** Overrides the table's severity for this occurrence (an optional transport header is info, a required one is degraded). */
  readonly severity?: DiagnosticSeverity;
  readonly path?: string;
  readonly method?: string;
  readonly operation?: OperationKey;
  /** The part of the message after the code's text, without the parentheses. */
  readonly detail?: string;
  /** The whole message, when it is not the code's text plus `detail`. */
  readonly message?: string;
  readonly count?: number;
}

/**
 * Rows from occurrences. A code the table marks `aggregate` becomes one row with
 * a count, the first pointer and up to 16 sorted details (with `aggregate`
 * true); every other occurrence is one row, the first of each code and pointer
 * (and message, when the occurrence brings its own) kept. Rows come out in occurrence order, aggregated rows last.
 */
export function aggregateOccurrences(items: Iterable<DiagnosticOccurrence>, aggregate = true): Diagnostic[] {
  const rows: Diagnostic[] = [];
  const groups = new Map<string, { first: DiagnosticOccurrence; count: number; details: Set<string> }>();
  const seen = new Set<string>();
  for (const item of items) {
    const spec = DIAGNOSTIC_CODES[item.code];
    if (aggregate && spec?.aggregate) {
      const entry = groups.get(item.code) ?? { first: item, count: 0, details: new Set<string>() };
      entry.count += item.count ?? 1;
      if (item.detail) entry.details.add(item.detail);
      groups.set(item.code, entry);
      continue;
    }
    // Once per code and pointer; a row that brings its own message is one row per message (two literal-query problems at one path).
    const key = `${item.code} ${item.pointer}${item.message !== undefined ? ` ${item.message}` : ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({
      code: item.code,
      severity: item.severity ?? spec?.severity ?? "info",
      message: item.message ?? (spec ? withDetail(spec.text, item.detail) : item.detail ?? item.code),
      pointer: item.pointer,
      path: item.path ?? item.pointer,
      ...(item.method ? { method: item.method } : {}),
      ...(item.operation ? { operation: item.operation } : {}),
      ...(item.count !== undefined ? { count: item.count } : {}),
    });
  }
  for (const [code, entry] of groups) {
    const spec = DIAGNOSTIC_CODES[code]!;
    const details = [...entry.details].sort();
    rows.push({
      code,
      severity: spec.severity,
      message: details.length && details.length <= 16 ? `${spec.text} (${details.join(", ")})` : spec.text,
      pointer: entry.first.pointer,
      path: entry.first.path ?? entry.first.pointer,
      count: entry.count,
    });
  }
  return rows;
}

function withDetail(text: string, detail: string | undefined): string {
  return detail ? `${text} (${detail})` : text;
}

/** The detail a message carries after its code's text, or undefined when it is the text alone or another sentence. */
function detailOf(row: Pick<Diagnostic, "code" | "message">): string | undefined {
  const base = DIAGNOSTIC_CODES[row.code]?.text;
  return base && row.message.startsWith(`${base} (`) && row.message.endsWith(")") ? row.message.slice(base.length + 2, -1) : undefined;
}

/** Folds every code the table marks `aggregate` into one row with a count; other rows are kept once per code and pointer. */
export function aggregateDiagnostics(rows: readonly Diagnostic[]): Diagnostic[] {
  return aggregateOccurrences(rows.map((row) => {
    const detail = detailOf(row);
    return { ...row, ...(detail ? { detail } : {}) };
  }));
}

/** How many pointers `inspect` prints under each code before it says "and N more". */
const INSPECT_SAMPLE = 3;

/**
 * The `inspect` section for kept-but-reduced constructs: one block per code, a
 * count, the reason, and the first few pointers.
 */
export function formatDegraded(rows: readonly Diagnostic[]): string[] {
  if (!rows.length) return [];
  const groups = new Map<string, Diagnostic[]>();
  for (const row of rows) groups.set(row.code, [...(groups.get(row.code) ?? []), row]);
  const total = rows.reduce((sum, row) => sum + (row.count ?? 1), 0);
  const degraded = rows.filter((row) => row.severity === "degraded").reduce((sum, row) => sum + (row.count ?? 1), 0);
  const lines = [
    "",
    `${total} construct${total === 1 ? "" : "s"} kept with reduced fidelity (${degraded} degraded, ${total - degraded} info) in ${groups.size} kind${groups.size === 1 ? "" : "s"}`,
  ];
  for (const [code, group] of groups) {
    const count = group.reduce((sum, row) => sum + (row.count ?? 1), 0);
    const first = group[0]!;
    const base = DIAGNOSTIC_CODES[code]?.text;
    // A per-occurrence row is "<base text> (<detail>)". Print the base once and the detail per pointer.
    const detailOfRow = (row: Diagnostic): string =>
      base && row.message.startsWith(`${base} (`) ? row.message.slice(base.length + 1) : "";
    const shared = base && group.every((row) => row.message === base || detailOfRow(row)) ? base : first.message;
    lines.push(`- [${first.severity}] ${code} x${count}: ${shared}`);
    for (const row of group.slice(0, INSPECT_SAMPLE)) {
      const where = row.method ? `${row.method.toUpperCase()} ${row.path}` : "";
      const detail = shared === base ? detailOfRow(row) : row.message === shared ? "" : `(${row.message})`;
      lines.push(`    ${row.pointer}${where ? `  [${where}]` : ""}${detail ? ` ${detail}` : ""}`);
    }
    if (group.length > INSPECT_SAMPLE) lines.push(`    and ${group.length - INSPECT_SAMPLE} more`);
  }
  return lines;
}

/* ------------------------------------------------------------------------
 * Legacy omission rows (ApiIR.omitted and ApiIR.degraded), moved from
 * src/omissions.ts with the v1 scan's allow list
 * --------------------------------------------------------------------- */

/** A legacy row's severity; a row written before severities existed reads as `operation`. */
export function omissionSeverity(row: Omission): DiagnosticSeverity {
  return row.severity ?? "operation";
}

/** Sorted so two parses of the same document write the same list. */
export function sortOmissions(rows: Omission[]): Omission[] {
  return sortBySeverity(rows, omissionSeverity, (row) => row.construct ?? "");
}

/** A legacy row read as a diagnostic, for the functions both share. */
function diagnosticOfOmission(row: Omission): Diagnostic {
  return {
    code: row.construct ?? "other",
    severity: omissionSeverity(row),
    message: row.reason,
    pointer: (row.pointer ?? row.path) as JsonPointer,
    path: row.path,
    ...(row.method ? { method: row.method } : {}),
    ...(row.count !== undefined ? { count: row.count } : {}),
  };
}

/**
 * The `inspect` section for an IR's kept-but-reduced constructs: one block per
 * construct, a count, the reason, and the first few pointers. The full list is
 * `degraded` in the IR (`lockstep analyze --out ir.json`).
 */
export function formatOmissionRows(rows: readonly Omission[] | undefined): string[] {
  return rows?.length ? formatDegraded(rows.map(diagnosticOfOmission)) : [];
}

/** The value constraints the v1 scan names `schema.constraints` (src/graph/legacy-loss.ts). */
export const CONSTRAINT_KEYWORDS: readonly string[] = [
  "pattern", "minLength", "maxLength", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum",
  "multipleOf", "minItems", "maxItems", "uniqueItems", "minProperties", "maxProperties", "minContains", "maxContains",
];

/**
 * Annotations: keys that describe the API to a reader and change no type and
 * no request. The v1 scan never reports them. `test/keyword-ablation.test.ts`
 * keeps its own reviewed copy of this list, so widening this one does not
 * widen the oracle.
 */
export const ANNOTATION_KEYS = [
  "description", "summary", "title", "example", "examples", "default", "deprecated", "externalDocs",
  "$comment", "$schema", "$id", "$anchor", "$dynamicAnchor", "$vocabulary",
];

/**
 * The v1 scan's allow list. For each kind of object the scan walks, the keys
 * v1 read or the scan names with a construct of its own. Any other key that is
 * not an `x-` extension or an annotation is a `keyword.unknown` row, so a
 * keyword nobody taught the compiler is named instead of ignored.
 * `test/keyword-ablation.test.ts` deletes each occurrence in the real fixtures
 * and fails when the IR does not change and no row names it.
 */
export const KNOWN_KEYS = {
  schema: [
    "$ref", "type", "properties", "required", "items", "allOf", "oneOf", "anyOf", "enum", "const", "nullable",
    "additionalProperties", "discriminator", "format", "contentMediaType", "contentEncoding", "prefixItems",
    "patternProperties", "$defs",
    // Named by a construct of their own.
    "not", "if", "then", "else", "dependentSchemas", "dependentRequired", "propertyNames", "contains",
    "unevaluatedProperties", "unevaluatedItems", "$dynamicRef", "readOnly", "writeOnly", "xml", "contentSchema",
    ...CONSTRAINT_KEYWORDS,
  ],
  parameter: ["$ref", "name", "in", "required", "schema", "content", "style", "explode", "allowReserved", "allowEmptyValue"],
  /** A Swagger 2 non-body parameter is its own schema; these are the keys beyond the schema's. */
  swagger2Parameter: ["$ref", "name", "in", "required", "schema", "collectionFormat", "allowEmptyValue"],
  media: ["schema", "itemSchema", "encoding", "itemEncoding", "prefixEncoding"],
  requestBody: ["$ref", "content", "required"],
  response: ["$ref", "content", "headers", "links"],
  swagger2Response: ["$ref", "schema", "headers"],
  operation: ["operationId", "tags", "parameters", "requestBody", "responses", "callbacks", "security", "servers"],
  swagger2Operation: ["operationId", "tags", "parameters", "responses", "security", "consumes", "produces", "schemes"],
  pathItem: [
    "$ref", "servers", "parameters", "additionalOperations", "get", "put", "post", "delete", "options", "head", "patch", "trace", "query",
  ],
} as const;
