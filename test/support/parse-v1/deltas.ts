// The intended deltas between the frozen v1 parser and the graph's legacy view (design-pr3 4.9).
// Not a copy of src: this file is the allowlist of the differential test. Every difference the
// harness finds must match exactly one code here, and the count per code per spec is committed
// in test/fixtures/graph-deltas/<spec>.json. A count that moves fails the test until that file
// changes in the same commit, with the reason.
import type { Schema } from "../../../src/ir.js";
import type { OperationNode } from "../../../src/graph/types.js";
import { legacyOperationKey } from "../../../src/graph/legacy.js";
import { isRecord } from "../../../src/source/json.js";
import { pointerChild } from "../../../src/source/pointers.js";
import { deepDiff, type CompareContext, type DiffEntry } from "../graph-diff.js";

export type DeltaCode =
  | "response-ref-now-typed"
  | "allof-merged-object"
  | "sibling-ref-now-ref"
  | "error-body-shared"
  | "operation-recovered"
  | "cycle-cut-moved"
  | "array-ref-followed"
  | "discriminator-tag-shared"
  | "string-enum-format"
  | "object-discriminator-dropped"
  | "required-without-field"
  | "number-format-dropped"
  | "deep-ref-renamed"
  | "stream-event-from-item-schema"
  | "pagination-from-owner-hint"
  | "pagination-link-header-dropped-in-v1-shape"
  | "diagnostic-now-carried"
  | "diagnostic-added"
  | "diagnostic-moved"
  | "diagnostic-recoded"
  | "diagnostic-unused-component"
  | "diagnostic-refused-operation"
  | "diagnostic-reworded";

export interface IntendedDelta {
  readonly code: DeltaCode;
  /** Why the graph differs from v1 here, and why that is the intended reading. */
  readonly why: string;
  readonly matches: (entry: DiffEntry, context: CompareContext) => boolean;
}

/* ------------------------------------------------------------------------
 * Helpers over the two compared sides
 * --------------------------------------------------------------------- */

type Side = "a" | "b";

function named(context: CompareContext, side: Side): Record<string, Schema> {
  return context.sides[side].named;
}

/** A node with refs to named objects followed once through that side's named table. */
function resolved(schema: unknown, context: CompareContext, side: Side): Schema | undefined {
  if (!isRecord(schema)) return undefined;
  const node = schema as Schema;
  if (node.kind === "ref") return named(context, side)[node.name];
  return node;
}

/** Property names of the objects a union stands for, nested unions without a discriminator flattened. */
function memberKeys(schema: unknown, context: CompareContext, side: Side, depth = 0): Set<string> | undefined {
  if (depth > 32) return undefined;
  const node = resolved(schema, context, side);
  if (!node) return undefined;
  if (node.kind === "object") return new Set(Object.keys(node.properties));
  if (node.kind === "any") return new Set();
  if (node.kind === "union" && !node.discriminator) {
    const out = new Set<string>();
    for (const variant of node.variants) {
      const keys = memberKeys(variant, context, side, depth + 1);
      if (!keys) return undefined;
      for (const key of keys) out.add(key);
    }
    return out;
  }
  if (node.kind === "ref") return new Set();
  return undefined;
}

/** The graph operation a diff path is under, through the legacy view's key. */
function graphOperation(entry: DiffEntry, context: CompareContext): OperationNode | undefined {
  if (entry.path[0] !== "operations" || typeof entry.path[1] !== "string") return undefined;
  const op = context.legacyOps.get(entry.path[1]);
  const key = op ? legacyOperationKey(op) : undefined;
  return key ? context.graph.operations.get(key) : undefined;
}

/** The operation a diff path is under, on the graph side: its source node, through the legacy view's key. */
function sourceOperation(entry: DiffEntry, context: CompareContext): Record<string, unknown> | undefined {
  if (entry.path[0] !== "operations" || typeof entry.path[1] !== "string") return undefined;
  const op = context.legacyOps.get(entry.path[1]);
  const key = op ? legacyOperationKey(op) : undefined;
  const node = key ? context.graph.operations.get(key) : undefined;
  const raw = node ? context.doc.get(node.pointer) : undefined;
  return isRecord(raw) ? raw : undefined;
}

function isRefResponse(value: unknown): boolean {
  return isRecord(value) && typeof value.$ref === "string";
}

/** Operation fields read from the success response: a ref'd response changes them (pagination paths are read in the success body). */
const SUCCESS_FIELDS = new Set(["success", "successEmpty", "successDescription", "successMediaType", "successStatus", "kind", "name", "pagination"]);

/** The raw component schema `name` (Swagger 2: a definition). */
function rawComponent(context: CompareContext, name: string): Record<string, unknown> | undefined {
  const base = context.doc.dialect === "swagger2" ? ["definitions", name] : ["components", "schemas", name];
  const raw = context.doc.get(pointerChild("#", ...base));
  return isRecord(raw) ? raw : undefined;
}

/** A property of a raw schema, looked up in its properties and then in its allOf members (components followed). */
function rawProperty(context: CompareContext, schema: Record<string, unknown> | undefined, name: string, depth = 0): Record<string, unknown> | undefined {
  if (!schema || depth > 16) return undefined;
  if (typeof schema.$ref === "string") {
    const target = schema.$ref.startsWith("#") ? context.doc.get(schema.$ref) : undefined;
    return isRecord(target) ? rawProperty(context, target, name, depth + 1) : undefined;
  }
  if (isRecord(schema.properties) && isRecord(schema.properties[name])) return schema.properties[name] as Record<string, unknown>;
  for (const member of Array.isArray(schema.allOf) ? schema.allOf : []) {
    const found = isRecord(member) ? rawProperty(context, member, name, depth + 1) : undefined;
    if (found) return found;
  }
  return undefined;
}

/** A raw schema with `$ref` chains followed. */
function followed(context: CompareContext, value: unknown, depth = 0): Record<string, unknown> | undefined {
  if (!isRecord(value) || depth > 16) return undefined;
  if (typeof value.$ref === "string" && value.$ref.startsWith("#")) return followed(context, context.doc.get(value.$ref), depth + 1);
  return value;
}

/**
 * The raw schema node a /named/<Component>/... path names, walking properties (allOf members included),
 * items and union variants. The node returned is the one written at the site, before its `$ref` is followed,
 * so a nullable sibling of a `$ref` is visible.
 */
function rawAt(context: CompareContext, path: DiffEntry["path"]): Record<string, unknown> | undefined {
  let node: Record<string, unknown> | undefined;
  let start = 2;
  if (path[0] === "named" && typeof path[1] === "string") {
    node = rawComponent(context, path[1].replace(/@\d+$/, ""));
  } else if (path[0] === "operations" && path[2] === "body") {
    // The request body schema the legacy view sends: the JSON (or first) media of the operation's requestBody.
    const op = sourceOperation({ path, a: undefined, b: undefined }, context);
    const body = followed(context, op?.requestBody);
    const content = isRecord(body?.content) ? body.content : {};
    const media = content["application/json"] ?? Object.values(content)[0];
    node = isRecord(media) && isRecord(media.schema) ? media.schema : undefined;
    start = 3;
  } else {
    return undefined;
  }
  for (let index = start; index < path.length && node; index += 1) {
    const step = path[index];
    const target = followed(context, node);
    if (step === "properties" && typeof path[index + 1] === "string") {
      node = rawProperty(context, target, path[index + 1] as string);
      index += 1;
    } else if (step === "items") {
      node = isRecord(target?.items) ? target.items : undefined;
    } else if (step === "variants" && typeof path[index + 1] === "number") {
      const arms = (target?.oneOf ?? target?.anyOf ?? target?.allOf) as unknown;
      node = Array.isArray(arms) && isRecord(arms[path[index + 1] as number]) ? arms[path[index + 1] as number] as Record<string, unknown> : undefined;
      index += 1;
    } else {
      return undefined;
    }
  }
  return node;
}

/** The raw schema of a component property, for paths under /named/<Component>/properties/<name>. */
function componentProperty(entry: DiffEntry, context: CompareContext): Record<string, unknown> | undefined {
  return rawAt(context, entry.path);
}

/** v1 printed a `$ref` into an array as `{ kind: ref, name: "<index>" }`: the spec has such refs when v1's IR holds one. */
const ARRAY_REFS = new WeakMap<object, boolean>();
function hasArrayRefs(context: CompareContext): boolean {
  let known = ARRAY_REFS.get(context);
  if (known === undefined) {
    known = /"kind":"ref","name":"\d+"/.test(JSON.stringify(context.sides.a));
    ARRAY_REFS.set(context, known);
  }
  return known;
}

function declaresNullable(raw: Record<string, unknown> | undefined): boolean {
  return Boolean(raw && (raw.nullable === true || raw["x-nullable"] === true));
}

/** Every entry of the difference between two nodes matches some delta (other than the one asking). */
function explainedBy(a: unknown, b: unknown, at: DiffEntry["path"], context: CompareContext, depth: number): boolean {
  if (depth > 3) return false;
  const inner = deepDiff(a, b, at);
  return inner.every((entry) => classifyAt(entry, context, depth + 1) !== undefined);
}

/* ------------------------------------------------------------------------
 * Degraded rows
 * --------------------------------------------------------------------- */

/**
 * Constructs v1 wrote a degraded row for that the graph now holds as a fact, so lowering writes no row.
 * The legacy emitters still do not carry most of them: the capability ledger (planClient) is where a
 * target says it drops one. Each names the graph field that holds the construct.
 */
export const CARRIED_BY_GRAPH: Readonly<Record<string, string>> = {
  "schema.prefixItems": "Shape tuple",
  "schema.integerFormat": "Scalar integer format",
  "schema.readWriteOnly": "Field.access",
  "schema.constValue": "Scalar literal and enum values",
  "schema.numericEnum": "Shape enum with an integer or number base",
  "schema.additionalPropertiesType": "Shape object extra values",
  "schema.constraintUnion": "Shape object requiredOneOf",
  "schema.constraints": "StringConstraints, NumberConstraints and ArrayConstraints on the scalar or array",
  "schema.patternProperties": "Shape map keys.pattern",
  "parameter.arrayFormat": "ParamDecl.style",
  "parameter.style": "ParamDecl.style",
  "servers.alternates": "api.servers",
  "servers.variables": "ServerDecl.variables",
  "requestBody.alternateContent": "body.media (every declared media type)",
  "response.alternateSuccess": "OperationNode.responses (every declared response)",
  "response.headers": "ResponseDecl.headers",
  "media.itemSchema": "MediaBody.type read from itemSchema",
  "response.streamSchema": "StreamSpec.event",
  "response.file": "the binary scalar",
  "response.unreadableContent": "MediaBody.kind of every produced media type",
  "requestBody.unsendableContent": "MediaBody.kind of every consumed media type",
};

/** Rows the graph writes that v1 did not, each with why. */
export const ADDED_BY_GRAPH: Readonly<Record<string, string>> = {
  "lockstep.keywordNotConsumed": "the registry says the graph carries the keyword and the lowerer left it; the g2 report lists every hit",
  "schema.allOfConflict": "the graph merges allOf members into one object and names a property declared twice; v1 read such an allOf as a union",
  "schema.unionSiblings": "the graph reads every schema node, so properties beside oneOf/anyOf are named where they are written, not only on the component roots v1 scanned",
  "schema.conditional": "if, then and else are each a keyword of the registry and each gets its row",
  "keyword.unknown": "the registry also reads info and other document parts v1's scan skipped",
  "media.encoding": "the graph keeps every media type of a GET body it does not send, so their encoding is read too",
  "schema.refSiblings": "Swagger 2 item schemas are read through the registry like any schema",
  "schema.integerFormat": "an integer format the graph cannot type (unixtime and the like) keeps its row",
  "schema.readWriteOnly": "readOnly or writeOnly where the graph has no field to hold it (a component root, an array item) keeps its row",
  "schema.constraints": "a constraint the graph does not hold (maxProperties and the like) is named where it is written",
  "parameter.unnamed": "an unnamed parameter is named at each operation that uses it",
  "schema.dynamicRef": "the graph names the keyword at its own pointer",
};

/**
 * The code of each degraded entry of one comparison, decided together because rows are paired: per
 * construct, a row only v1 writes and a row only the graph writes are one moved row (a different
 * pointer for the same thing: a component parameter or the operation that uses it, the first occurrence
 * of an aggregated row). What is left over is carried (v1 only) or added (graph only), by the tables
 * above. A row both write with other text, path, method or count is reworded; one whose severity moved
 * is not explained.
 */
const DEGRADED_CODES = new WeakMap<CompareContext, Map<DiffEntry, DeltaCode | undefined>>();

function degradedCodes(context: CompareContext): Map<DiffEntry, DeltaCode | undefined> {
  const known = DEGRADED_CODES.get(context);
  if (known) return known;
  const out = new Map<DiffEntry, DeltaCode | undefined>();
  const byConstruct = new Map<string, { v1: DiffEntry[]; graph: DiffEntry[] }>();
  // One row each side at one pointer under two constructs: the graph names the same keyword by its registry code.
  const onePointer = new Map<string, { v1?: DiffEntry; graph?: DiffEntry }>();
  for (const entry of context.degraded) {
    const row = (entry.a ?? entry.b) as DegradedRowLike;
    const slot = onePointer.get(row.pointer) ?? {};
    if (entry.a && !entry.b) slot.v1 = slot.v1 ? undefined : entry;
    if (entry.b && !entry.a) slot.graph = slot.graph ? undefined : entry;
    onePointer.set(row.pointer, slot);
  }
  const recoded = new Set<DiffEntry>();
  for (const { v1, graph } of onePointer.values()) {
    if (v1 && graph && String(v1.path[1]) !== String(graph.path[1])) {
      recoded.add(v1);
      recoded.add(graph);
    }
  }
  const usedParams = graphParamPointers(context);
  const refused = context.graph.diagnostics.filter((row) => row.severity === "operation").map((row) => row.pointer as string);
  for (const entry of context.degraded) {
    const a = entry.a as DegradedRowLike | undefined;
    const b = entry.b as DegradedRowLike | undefined;
    if (a && b) {
      out.set(entry, a.severity === b.severity ? "diagnostic-reworded" : undefined);
      continue;
    }
    if (recoded.has(entry)) {
      out.set(entry, "diagnostic-recoded");
      continue;
    }
    if (a && unusedComponentParam(a.pointer, usedParams)) {
      out.set(entry, "diagnostic-unused-component");
      continue;
    }
    if (a && refused.some((at) => a.pointer.startsWith(`${at}/`))) {
      out.set(entry, "diagnostic-refused-operation");
      continue;
    }
    const construct = String(entry.path[1]);
    const lists = byConstruct.get(construct) ?? { v1: [], graph: [] };
    (a ? lists.v1 : lists.graph).push(entry);
    byConstruct.set(construct, lists);
  }
  for (const [construct, { v1, graph }] of byConstruct) {
    const pairs = Math.min(v1.length, graph.length);
    v1.forEach((entry, index) => out.set(entry, index < pairs ? "diagnostic-moved" : construct in CARRIED_BY_GRAPH ? "diagnostic-now-carried" : undefined));
    graph.forEach((entry, index) => out.set(entry, index < pairs ? "diagnostic-moved" : construct in ADDED_BY_GRAPH ? "diagnostic-added" : undefined));
  }
  DEGRADED_CODES.set(context, out);
  return out;
}

interface DegradedRowLike { readonly severity: string; readonly pointer: string }

/** "#/components/parameters/X" for every component parameter some kept operation lowered. */
function graphParamPointers(context: CompareContext): Set<string> {
  const out = new Set<string>();
  for (const node of context.graph.operations.values()) for (const param of node.params) out.add(param.pointer);
  return out;
}

/** A row about a component parameter (or a keyword under one) that no kept operation uses: v1 scanned every component parameter. */
function unusedComponentParam(pointer: string, used: Set<string>): boolean {
  const match = /^(#\/components\/parameters\/[^/]+|#\/parameters\/[^/]+)/.exec(pointer);
  return Boolean(match && !used.has(match[1]!));
}

function degradedCode(code: DeltaCode): (entry: DiffEntry, context: CompareContext) => boolean {
  return (entry, context) => entry.path[0] === "degraded" && degradedCodes(context).get(entry) === code;
}

/* ------------------------------------------------------------------------
 * The allowlist
 * --------------------------------------------------------------------- */

export const INTENDED_DELTAS: readonly IntendedDelta[] = [
  {
    code: "response-ref-now-typed",
    why: "v1 read a response written as `$ref: #/components/responses/X` as a body-less response; the graph follows the ref, so the success and error bodies, the success description and the singleton-read kind come from the referenced response",
    matches: (entry, context) => {
      const field = entry.path[2];
      if (typeof field !== "string") return false;
      const raw = sourceOperation(entry, context);
      const responses = raw && isRecord(raw.responses) ? raw.responses : undefined;
      if (!responses) return false;
      if (field === "errorBodies") {
        const status = entry.path[3];
        if (typeof status === "string") return isRefResponse(responses[status]);
        return Object.entries(responses).some(([code, value]) => /^(default|[45])/i.test(code) && isRefResponse(value));
      }
      if (!SUCCESS_FIELDS.has(field)) return false;
      return Object.entries(responses).some(([code, value]) => (/^2\d\d$/.test(code) || code === "default") && isRefResponse(value));
    },
  },
  {
    code: "array-ref-followed",
    why: "v1 never followed a `$ref` into an array (`#/components/schemas/Tag/allOf/0`) and printed `{ kind: ref, name: \"0\" }`; the graph reads the pointer as RFC 6901 says",
    matches: (entry, context) => {
      if (/"kind":"ref","name":"\d+"/.test(JSON.stringify(entry.a) ?? "")) return true;
      // A ref v1 could not resolve because an array step came earlier in the pointer (".../allOf/1/properties/inputs/items").
      const unresolved = [...(JSON.stringify(entry.a) ?? "").matchAll(/"kind":"ref","name":("(?:[^"\\]|\\.)*")/g)]
        .map((match) => JSON.parse(match[1]!) as string)
        .some((name) => !(name in context.v1.schemas) && !(name in context.sides.a.named) && !(name in context.sides.b.named));
      if (unresolved && hasArrayRefs(context)) return true;
      if (!hasArrayRefs(context)) return false;
      // Names of copies v1 numbered differently because a cut changed their content, and refs v1 could not resolve.
      if (entry.path.at(-1) === "name" && typeof entry.a === "string" && typeof entry.b === "string"
        && (entry.a.replace(/@\d+$/, "") === entry.b.replace(/@\d+$/, "") || (!(entry.a in context.v1.schemas) && !(entry.a in context.sides.a.named)))) return true;
      if (entry.path[0] === "named" && typeof entry.path[1] === "string" && /@\d+$/.test(entry.path[1])) return true;
      const a = entry.a as Schema | undefined;
      if (a?.kind === "union" && a.variants.some((variant) => variant.kind === "ref")) return true;
      if (entry.path.at(-1) === "name" && typeof entry.a === "string" && /^\d+$/.test(entry.a)) return true;
      if (!hasArrayRefs(context) || entry.path[0] !== "named" || typeof entry.path[1] !== "string") return false;
      // Definitions and fields v1 could not reach behind such a ref: present only on the graph side, or in a v1 copy cut by one.
      if (entry.path.length === 2 && entry.a === undefined) return true;
      const v1Definition = context.sides.a.named[entry.path[1]];
      return /"kind":"ref","name":"\d+"/.test(JSON.stringify(v1Definition) ?? "");
    },
  },
  {
    code: "allof-merged-object",
    why: "v1 read an allOf whose members were not all objects (a member it had cut to a ref, an annotation-only member, a title-named part) as a union of the members; the graph merges the members into one object, or reads one shape plus annotations as that shape",
    matches: (entry, context) => {
      const a = resolved(entry.a, context, "a");
      if (entry.path[0] === "named" && entry.b === undefined && typeof entry.path[1] === "string" && entry.path.length === 2) {
        // A title-named member v1 kept as its own object; the graph merged it into its parent.
        const name = entry.path[1].replace(/@\d+$/, "");
        return !(name in context.v1.schemas);
      }
      if (entry.path[0] === "named" && entry.a === undefined && typeof entry.path[1] === "string" && entry.path.length === 2) {
        // A component v1 never kept as an object: everywhere it was used, v1 read its allOf as a union.
        const raw = rawComponent(context, entry.path[1]);
        return Boolean(raw && Array.isArray(raw.allOf));
      }
      if (a && a.kind === "object" && isRecord(entry.a) && (entry.a as Schema).kind === "ref" && isRecord(entry.b) && (entry.b as Schema).kind === "object") {
        // v1 read allOf [X, { required: [...] }] as X; the graph merges the required names into an object of X's fields.
        const b = entry.b as Extract<Schema, { kind: "object" }>;
        return Object.keys(a.properties).every((key) => key in b.properties);
      }
      if (entry.path[0] === "named" && entry.path[2] === "required" && typeof entry.b === "string" && entry.a === undefined && typeof entry.path[1] === "string") {
        // A required name written beside allOf: v1 read only the members.
        const raw = rawComponent(context, entry.path[1].replace(/@\d+$/, ""));
        return Boolean(raw && Array.isArray(raw.allOf) && Array.isArray(raw.required) && raw.required.includes(entry.b));
      }
      if (!a || a.kind !== "union" || a.discriminator) return false;
      const b = resolved(entry.b, context, "b");
      if (!b) return false;
      const keysA = memberKeys(a, context, "a");
      if (!keysA) return false;
      if (b.kind === "object") return [...keysA].every((key) => key in b.properties);
      if (b.kind === "union") return !b.discriminator;
      return keysA.size === 0;
    },
  },
  {
    code: "sibling-ref-now-ref",
    why: "v1 kept one `seen` set per top-level schema, so a second use of a component in the same tree became `{ kind: ref }` with its nullable sibling dropped and copies of the parent diverged (`Name@2`); the graph references the component at every use and keeps the use's nullable",
    matches: (entry, context) => {
      const last = entry.path.at(-1);
      if (last === "nullable" && entry.b === true && entry.a !== true) {
        // The spec says the use is nullable, or the use is a ref to a nullable component v1 had cut.
        const raw = componentProperty({ ...entry, path: entry.path.slice(0, -1) }, context);
        if (declaresNullable(raw)) return true;
        const parentA = nodeAt(context.sides.a, entry.path.slice(0, -1)) as Schema | undefined;
        const parentB = nodeAt(context.sides.b, entry.path.slice(0, -1)) as Schema | undefined;
        if (parentA?.kind === "ref" && parentB?.kind === "ref" && parentA.name === parentB.name) {
          const component = context.v1.schemas[parentA.name];
          return Boolean(component && component.kind !== "any" && component.kind !== "ref" && component.nullable);
        }
        return false;
      }
      if (last === "name" && typeof entry.a === "string" && typeof entry.b === "string" && entry.a.replace(/@\d+$/, "") === entry.b) return true;
      if (entry.path[0] === "named" && entry.path.length === 2 && entry.b === undefined && typeof entry.path[1] === "string" && /@\d+$/.test(entry.path[1])) {
        const base = entry.path[1].replace(/@\d+$/, "");
        const graphDef = named(context, "b")[base];
        return graphDef !== undefined && explainedBy(entry.a, graphDef, ["named", base], context, 0);
      }
      return false;
    },
  },
  {
    code: "cycle-cut-moved",
    why: "a recursive component that is not an object is cut where its use first reaches itself; v1 cut one level deeper (it expanded each component once per tree), the graph cuts at the decl being built",
    matches: (entry, context) => {
      const a = entry.a as Schema | undefined;
      const b = entry.b as Schema | undefined;
      if (!b || !a || b.kind !== "ref" || a.kind === "ref") return false;
      // Only a component that is not an object is cut this way; a named object is a ref on both sides.
      const component = context.v1.schemas[b.name];
      if (!component || component.kind === "object" || component.kind === "ref") return false;
      return component.kind === a.kind || JSON.stringify(a).includes(`"kind":"ref","name":${JSON.stringify(b.name)}`);
    },
  },
  {
    code: "discriminator-tag-shared",
    why: "v1 stamped discriminator tags only on the copies of a mapped object it walked (component table, request and success bodies); the graph's object is one node, so the tag property is on every use",
    matches: (entry, context) => {
      if (entry.path[0] !== "named" || typeof entry.path[1] !== "string") return false;
      const name = entry.path[1].replace(/@\d+$/, "");
      const properties = discriminatorProperties(context, name);
      if (!properties.size) return false;
      if (entry.path[2] === "required") return typeof entry.b === "string" ? properties.has(entry.b) : typeof entry.a === "string" && properties.has(entry.a);
      return entry.path[2] === "properties" && typeof entry.path[3] === "string" && properties.has(entry.path[3]);
    },
  },
  {
    code: "string-enum-format",
    why: "a string enum's format is not carried: the graph's enum shape has no format (requested as a types change), so the legacy view prints the enum without it",
    matches: (entry, context) => {
      if (entry.path.at(-1) !== "format" || typeof entry.a !== "string" || entry.b !== undefined) return false;
      const parent = nodeAt(context.sides.b, entry.path.slice(0, -1));
      return isRecord(parent) && Array.isArray(parent.enum);
    },
  },
  {
    code: "object-discriminator-dropped",
    why: "a discriminator written on an object (a polymorphic base class) has no place in the graph's object shape (requested as a types change); the lowerer leaves it untaken, so it is a lockstep.keywordNotConsumed row, and the legacy object has no discriminator",
    matches: (entry) => entry.path.at(-1) === "discriminator" && isRecord(entry.a) && entry.b === undefined,
  },
  {
    code: "required-without-field",
    why: "a required name with no property beside it, on an object that admits extra keys: v1 kept the name in `required`; the graph's object says requiredness per field and has no field for it (a gap, reported)",
    matches: (entry, context) => {
      if (entry.path.at(-2) !== "required" || typeof entry.a !== "string" || entry.b !== undefined) return false;
      const side = nodeAt(context.sides.a, entry.path.slice(0, -2));
      const node = resolved(side, context, "a");
      return Boolean(node && node.kind === "object" && !(entry.a in node.properties));
    },
  },
  {
    code: "number-format-dropped",
    why: "a number format other than float, double or decimal (int32, int64, int on `type: number`) has no place in the graph's number scalar (requested as a types change); the lowerer leaves it untaken, so it is a lockstep.keywordNotConsumed row",
    matches: (entry, context) => {
      if (entry.path.at(-1) !== "format" || typeof entry.a !== "string" || entry.b !== undefined) return false;
      const parent = nodeAt(context.sides.a, entry.path.slice(0, -1));
      return isRecord(parent) && parent.kind === "number";
    },
  },
  {
    code: "deep-ref-renamed",
    why: "v1 named an object reached through a pointer into another schema (`#/components/schemas/A/properties/b/items`) after the pointer's last segment, overriding the component or title the target carries; the graph keeps the target's own name",
    matches: (entry, context) => entry.path.at(-1) === "name" && typeof entry.a === "string" && typeof entry.b === "string"
      && !(entry.a in context.v1.schemas) && !(entry.a in context.sides.b.named)
      && (entry.b.replace(/@\d+$/, "") in context.v1.schemas || entry.b in context.sides.b.named),
  },
  {
    code: "error-body-shared",
    why: "an error response the graph lowers once and shares between statuses, where v1 read each status separately and differently",
    matches: (entry, context) => entry.path[2] === "errorBodies" && typeof entry.path[3] === "string"
      && Object.values((nodeAt(context.sides.b, entry.path.slice(0, 3)) ?? {}) as Record<string, unknown>).filter((value) => JSON.stringify(value) === JSON.stringify(entry.b)).length > 1,
  },
  {
    code: "stream-event-from-item-schema",
    why: "v1 read an event stream's event type from `schema` only; the graph reads OpenAPI 3.2 `itemSchema` first, so a stream typed only by itemSchema now has an event type",
    matches: (entry, context) => {
      if (entry.path[0] !== "operations" || entry.path[2] !== "streamEvent" || entry.path.length !== 3 || entry.a !== undefined || entry.b === undefined) return false;
      const op = sourceOperation(entry, context);
      const responses = isRecord(op?.responses) ? Object.values(op.responses) : [];
      return responses.some((response) => {
        const resolved = isRecord(response) && typeof response.$ref === "string" ? context.doc.get(response.$ref) : response;
        const content = isRecord(resolved) && isRecord(resolved.content) ? resolved.content : undefined;
        const sse = content?.["text/event-stream"];
        return isRecord(sse) && sse.itemSchema !== undefined && sse.schema === undefined;
      });
    },
  },
  {
    code: "pagination-from-owner-hint",
    why: "the owner declared the page strategy for another SDK generator (x-fern-pagination, x-speakeasy-pagination) and v1's shape can say it; the legacy view pages the operation as declared (the input, the items path, the cursor path, both page terminal paths) where v1 read the input from its name lists",
    matches: (entry, context) => entry.path[2] === "pagination" && graphOperation(entry, context)?.pagination?.source === "owner-hint",
  },
  {
    code: "pagination-link-header-dropped-in-v1-shape",
    why: "the graph pages the operation by a scheme v1's shape cannot say (a Link header, a next URL) and the operation declares no input v1 would read, so the legacy view has no pagination where v1 had one; the graph keeps the scheme",
    matches: (entry, context) => {
      if (entry.path[2] !== "pagination" || entry.path.length !== 3 || entry.a === undefined || entry.b !== undefined) return false;
      const kind = graphOperation(entry, context)?.pagination?.value.scheme.kind;
      return kind === "linkHeader" || kind === "nextUrl";
    },
  },
  {
    code: "diagnostic-now-carried",
    why: "v1 wrote a degraded row for a construct the graph now holds as a fact (CARRIED_BY_GRAPH names the field); lowering writes no row, and what a target still drops is the capability ledger's to say",
    matches: degradedCode("diagnostic-now-carried"),
  },
  {
    code: "diagnostic-added",
    why: "a degraded row the graph writes and v1 did not (ADDED_BY_GRAPH says why per construct)",
    matches: degradedCode("diagnostic-added"),
  },
  {
    code: "diagnostic-moved",
    why: "the same construct reported at another pointer: a component parameter or the operation that uses it, the first occurrence of an aggregated row",
    matches: degradedCode("diagnostic-moved"),
  },
  {
    code: "diagnostic-recoded",
    why: "one row each side at the same pointer under two constructs: the graph names the keyword by the registry's code (a Swagger 2 discriminator name on an object is lockstep.keywordNotConsumed, not schema.discriminatorName)",
    matches: degradedCode("diagnostic-recoded"),
  },
  {
    code: "diagnostic-unused-component",
    why: "v1's scan read every component parameter; the graph reads a component parameter where an operation uses it, so one no kept operation uses has no row",
    matches: degradedCode("diagnostic-unused-component"),
  },
  {
    code: "diagnostic-refused-operation",
    why: "v1's scan read the keywords of an operation it then refused; the graph stops reading an operation when it refuses it, so the omitted row is the only row about it",
    matches: degradedCode("diagnostic-refused-operation"),
  },
  {
    code: "diagnostic-reworded",
    why: "the same construct at the same pointer and severity, with other wording: the registry names the keyword in parentheses where v1 named the parameters or nothing, a row's path is its pointer where v1 printed the route, a schema row carries no method, and aggregated counts follow the graph's one row per pointer",
    matches: degradedCode("diagnostic-reworded"),
  },
  {
    code: "operation-recovered",
    why: "v1 refused the operation and the graph keeps it",
    matches: (entry, context) => {
      if (entry.path[0] === "operations" && entry.path.length === 2 && entry.a === undefined && entry.b !== undefined) {
        const [method, path] = String(entry.path[1]).split(" ");
        return (context.v1.omitted ?? []).some((row) => row.method?.toUpperCase() === method && row.path === path);
      }
      return false;
    },
  },
];

function nodeAt(root: unknown, path: DiffEntry["path"]): unknown {
  let cur: unknown = root;
  for (const part of path) {
    if (!isRecord(cur) && !Array.isArray(cur)) return undefined;
    cur = (cur as Record<string | number, unknown>)[part];
  }
  return cur;
}

/** Discriminator properties any union of the v1 IR maps `name` under. */
function discriminatorProperties(context: CompareContext, name: string): Set<string> {
  const out = new Set<string>();
  const visit = (value: unknown, depth: number): void => {
    if (depth > 64 || !isRecord(value) && !Array.isArray(value)) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    const discriminator = value.discriminator;
    if (isRecord(discriminator) && isRecord(discriminator.mapping) && typeof discriminator.property === "string") {
      if (Object.values(discriminator.mapping).includes(name)) out.add(discriminator.property);
    }
    for (const item of Object.values(value)) visit(item, depth + 1);
  };
  visit(context.sides.b.named, 0);
  visit(context.sides.b.schemas, 0);
  return out;
}

function classifyAt(entry: DiffEntry, context: CompareContext, depth: number): DeltaCode | undefined {
  for (const delta of INTENDED_DELTAS) {
    if (depth > 0 && delta.code === "sibling-ref-now-ref" && entry.path[0] === "named" && entry.path.length === 2) continue;
    if (delta.matches(entry, context)) return delta.code;
  }
  return undefined;
}

/** The intended delta an entry is, or undefined when it is not on the allowlist. */
export function classify(entry: DiffEntry, context: CompareContext): DeltaCode | undefined {
  return classifyAt(entry, context, 0);
}

/** Counts per code for one spec; unclassified entries are returned apart. */
export function deltaCounts(entries: readonly DiffEntry[], context: CompareContext): { counts: Partial<Record<DeltaCode, number>>; unexplained: DiffEntry[] } {
  const counts: Partial<Record<DeltaCode, number>> = {};
  const unexplained: DiffEntry[] = [];
  for (const entry of entries) {
    const code = classify(entry, context);
    if (code) counts[code] = (counts[code] ?? 0) + 1;
    else unexplained.push(entry);
  }
  return { counts, unexplained };
}
