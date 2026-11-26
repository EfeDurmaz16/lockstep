// Frozen copy of src/omissions.ts at 6f9db3e6. Test only; deleted by PR 10 with toLegacyIr.
import type { Omission, OmissionSeverity } from "../../../src/ir.js";

/**
 * The second reader of a spec. `parse.ts` builds the IR from what it models;
 * this module walks the same document and names what the IR does not carry.
 * The two are separate on purpose: a construct the parser never looks at
 * cannot report itself, so the report must not depend on the parser reaching it.
 *
 * The contract, tested in `test/omissions.test.ts`: every construct listed in
 * `UNMODELED` yields a typed row with a JSON pointer, and a construct the
 * parser starts to model is removed from the table in the same change.
 */

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escapePointerPart(part: string): string {
  return part.replace(/~/g, "~0").replace(/\//g, "~1");
}

/** RFC 6901 pointer in URI fragment form, the way `$ref` writes it. */
export function pointerOf(...parts: Array<string | number>): string {
  return parts.length ? `#/${parts.map((part) => escapePointerPart(String(part))).join("/")}` : "#";
}

function childPointer(pointer: string, ...parts: Array<string | number>): string {
  const tail = parts.map((part) => escapePointerPart(String(part))).join("/");
  return pointer === "#" ? `#/${tail}` : `${pointer}/${tail}`;
}

function pointerGet(doc: unknown, pointer: string): unknown {
  if (pointer === "#" || pointer === "") return doc;
  let cur = doc;
  for (const raw of pointer.replace(/^#\/?/, "").split("/")) {
    const part = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(cur)) cur = cur[Number(part)];
    else if (isRecord(cur) && part in cur) cur = cur[part];
    else return undefined;
  }
  return cur;
}

interface ConstructSpec {
  severity: OmissionSeverity;
  /** What the compiler does instead. One sentence, no trailing period. */
  reason: string;
  /** One row for the whole document with a count, instead of one row per occurrence. */
  aggregate?: boolean;
}

/**
 * Every construct the compiler knows it does not model. Adding a row here is
 * the only way to make `inspect` name a new construct; removing one is part of
 * teaching the parser to read it.
 */
export const UNMODELED = {
  "schema.prefixItems": {
    severity: "degraded",
    reason: "tuple positions are not modeled; read as an array of the union of the positional types",
  },
  "schema.patternProperties": {
    severity: "degraded",
    reason: "property name patterns are not modeled; read as an open object",
  },
  "schema.additionalPropertiesType": {
    severity: "degraded",
    reason: "the value type of extra keys is not modeled; read as an open object",
    aggregate: true,
  },
  "schema.numericEnum": {
    severity: "degraded",
    reason: "enum members of a number or integer are not modeled; read as the bare numeric type",
    aggregate: true,
  },
  "schema.not": { severity: "degraded", reason: "not is not modeled; the excluded shape is accepted" },
  "schema.conditional": {
    severity: "degraded",
    reason: "if/then/else is not modeled; only the unconditional keywords are read",
  },
  "schema.dependent": {
    severity: "degraded",
    reason: "dependentSchemas and dependentRequired are not modeled; the dependency is not enforced",
  },
  "schema.propertyNames": { severity: "degraded", reason: "propertyNames is not modeled; any key is accepted" },
  "schema.contains": { severity: "degraded", reason: "contains is not modeled; any item is accepted" },
  "schema.unevaluated": {
    severity: "degraded",
    reason: "unevaluatedProperties and unevaluatedItems are not modeled; read as open",
  },
  "schema.dynamicRef": { severity: "degraded", reason: "$dynamicRef is not resolved; read as unknown" },
  "schema.refSiblings": {
    severity: "degraded",
    reason: "shape keywords beside $ref are ignored; only the referenced schema, nullable and description are read",
  },
  "schema.constraints": {
    severity: "info",
    reason: "value constraints are not enforced by generated types",
    aggregate: true,
  },
  "schema.integerFormat": {
    severity: "info",
    reason: "integer format is not carried; int64 values are typed as the language's plain integer or number",
    aggregate: true,
  },
  "schema.readWriteOnly": {
    severity: "info",
    reason: "readOnly and writeOnly are not modeled; the field appears in both request and response types",
    aggregate: true,
  },
  "schema.xml": { severity: "info", reason: "xml serialization hints are not read; bodies are JSON, form or multipart", aggregate: true },
  "ref.remote": { severity: "degraded", reason: "remote $ref was not fetched; the target is read as unknown" },
  "ref.file": {
    severity: "degraded",
    reason: "file $ref could not be read (missing, or outside the spec folder); the target is read as unknown",
  },
  "ref.unresolved": { severity: "degraded", reason: "$ref points at nothing in the document; the target is read as unknown" },
  "parameter.in": { severity: "degraded", reason: "parameter location is not modeled; the parameter is not sent" },
  "parameter.unnamed": { severity: "degraded", reason: "parameter has no name; it is not sent" },
  "parameter.content": {
    severity: "degraded",
    reason: "parameter content serialization is not modeled; the value is typed from its schema and sent as a plain string",
  },
  "parameter.style": {
    severity: "degraded",
    reason: "parameter style is not written by generated transports; arrays go one key per item and objects are not expanded",
  },
  "parameter.arrayFormat": {
    severity: "degraded",
    reason: "array format is recorded on the parameter but generated transports send one key per item",
  },
  "operation.servers": {
    severity: "degraded",
    reason: "server override is not applied; the operation is sent to the API base URL",
  },
  "operation.callbacks": { severity: "info", reason: "callbacks are not modeled; no receiver is generated", aggregate: true },
  "servers.variables": {
    severity: "degraded",
    reason: "server URL variables are set to their declared defaults and other values are not offered; a variable with no default stays in the URL as written",
  },
  "servers.alternates": { severity: "info", reason: "only the first server is used as the base URL", aggregate: true },
  "requestBody.alternateContent": {
    severity: "info",
    reason: "only one request content type is sent; the others are not offered",
    aggregate: true,
  },
  "response.alternateSuccess": {
    severity: "info",
    reason: "only one success response is typed; other 2xx bodies are not",
    aggregate: true,
  },
  "response.headers": { severity: "info", reason: "response headers are not typed", aggregate: true },
  "response.links": { severity: "info", reason: "response links are not modeled", aggregate: true },
  "media.itemSchema": {
    severity: "degraded",
    reason: "itemSchema is read for text/event-stream only; items of this sequential media type are not typed",
  },
  "media.encoding": {
    severity: "info",
    reason: "per-part encoding (content type, headers, style) is not applied to form and multipart bodies",
    aggregate: true,
  },
  "schema.unionSiblings": {
    severity: "degraded",
    reason: "properties beside oneOf/anyOf are not merged into each arm; where the schema is used directly, only the arms are read",
  },
  "schema.constraintUnion": {
    severity: "degraded",
    reason: "oneOf/anyOf arms that only add constraints are not enforced; read as the object they constrain",
  },
  "schema.mixedEnum": {
    severity: "degraded",
    reason: "enum members of a type other than the one the field is read as are dropped",
  },
  "schema.constValue": {
    severity: "degraded",
    reason: "a const or enum whose values are not strings is read as its bare type; the values are not pinned",
    aggregate: true,
  },
  "schema.contentSchema": {
    severity: "info",
    reason: "contentSchema is not read; the encoded content is typed as a plain string",
    aggregate: true,
  },
  "schema.discriminatorName": {
    severity: "degraded",
    reason: "a Swagger 2 discriminator (a bare property name) is not read; subtypes are not narrowed by it",
  },
  "parameter.allowReserved": {
    severity: "degraded",
    reason: "allowReserved is not applied; reserved characters in the value are percent-encoded",
  },
  "parameter.allowEmptyValue": {
    severity: "info",
    reason: "allowEmptyValue is not applied; an empty value is not sent as a bare key",
    aggregate: true,
  },
  "parameter.transportHeader": {
    severity: "degraded",
    reason: "the transport owns this header; the declared parameter is not offered and its value is not sent",
  },
  "requestBody.unsendableContent": {
    severity: "degraded",
    reason: "the body parameter is sent as JSON, but the operation consumes no JSON type",
  },
  "response.unreadableContent": {
    severity: "degraded",
    reason: "the success response is read as JSON, but the operation produces no JSON type",
  },
  "response.streamSchema": {
    severity: "degraded",
    reason: "the event-stream schema beside a JSON response is not read; stream events are typed as the JSON response",
  },
  "response.file": {
    severity: "degraded",
    reason: "a Swagger 2 file response is read as an untyped JSON value; the bytes are not returned as a file",
  },
  "keyword.unknown": {
    severity: "info",
    reason: "keyword is not read by the compiler and not otherwise named; it has no effect on the kit",
    aggregate: true,
  },
} as const satisfies Record<string, ConstructSpec>;

export type UnmodeledConstruct = keyof typeof UNMODELED;

/** A row written by the parser itself, with the same shape the scan writes. */
export function omission(
  severity: OmissionSeverity,
  construct: string,
  reason: string,
  at: { path: string; method?: string; pointer?: string },
): Omission {
  return {
    path: at.path,
    ...(at.method ? { method: at.method } : {}),
    reason,
    ...(at.pointer ? { pointer: at.pointer } : {}),
    construct,
    severity,
  };
}

export function omissionSeverity(row: Omission): OmissionSeverity {
  return row.severity ?? "operation";
}

const CONSTRAINT_KEYWORDS = [
  "pattern", "minLength", "maxLength", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum",
  "multipleOf", "minItems", "maxItems", "uniqueItems", "minProperties", "maxProperties", "minContains", "maxContains",
];

/**
 * Annotations: keys that describe the API to a reader and change no type and
 * no request. They are never reported. `test/keyword-ablation.test.ts` keeps
 * its own reviewed copy of this list, so widening this one does not widen the
 * oracle.
 */
const ANNOTATION_KEYS = [
  "description", "summary", "title", "example", "examples", "default", "deprecated", "externalDocs",
  "$comment", "$schema", "$id", "$anchor", "$dynamicAnchor", "$vocabulary",
];

/**
 * The allow list. For each kind of object the scan walks, the keys the parser
 * reads or the scan names with a construct of its own. Any other key that is
 * not an `x-` extension or an annotation is a `keyword.unknown` row, so a
 * keyword nobody taught the compiler is named instead of ignored. Adding a key
 * here is a claim that it is read; `test/keyword-ablation.test.ts` deletes each
 * occurrence in the real fixtures and fails when the IR does not change and no
 * row names it.
 */
const KNOWN_KEYS = {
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

type KeyKind = keyof typeof KNOWN_KEYS;

const KNOWN_KEY_SETS = Object.fromEntries(
  Object.entries(KNOWN_KEYS).map(([kind, keys]) => [kind, new Set<string>([...keys, ...ANNOTATION_KEYS])]),
) as Record<KeyKind, Set<string>>;

/** Keys that give a schema a shape. An arm with none of them only adds constraints (`{ required: [a] }`) and reads as `any`. */
const SHAPE_KEYS = [
  "$ref", "type", "properties", "items", "prefixItems", "allOf", "oneOf", "anyOf", "enum", "const",
  "additionalProperties", "patternProperties",
];

/** `{ required: [a] }`, `{ minProperties: 1 }`: a oneOf/anyOf arm that narrows the object beside it and declares no shape. */
export function isConstraintOnlySchema(node: unknown): boolean {
  return isRecord(node) && !SHAPE_KEYS.some((key) => key in node);
}

/** Request header names the transport writes itself. OpenAPI 3 says a parameter with one of these names SHALL be ignored. */
export const TRANSPORT_HEADER_NAMES = new Set(["content-type", "accept", "authorization"]);

/** JSON, a `+json` suffix, or a wildcard: a content type a JSON body satisfies. */
function acceptsJson(contentType: string): boolean {
  const base = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  return base === "*/*" || base === "application/*" || /(^|[/+])json$/.test(base) || base.includes("json");
}

/** Keys beside `$ref` that would change the shape if they were read. `nullable` and `description` are read. */
const REF_SHAPE_SIBLINGS = [
  "type", "properties", "required", "items", "allOf", "oneOf", "anyOf", "enum", "const", "additionalProperties",
];

const OPERATION_KEYS = ["get", "put", "post", "delete", "options", "head", "patch", "trace", "query"];

/** OpenAPI 3 defaults: the style a transport that writes one key per item already produces. */
function styleIsDefault(location: string, style: unknown, explode: unknown, isArrayOrObject: boolean): boolean {
  if (location === "query" || location === "cookie") {
    if (style !== undefined && style !== "form") return false;
    return explode === undefined || explode === true || !isArrayOrObject;
  }
  if (location === "path" || location === "header") {
    if (style !== undefined && style !== "simple") return false;
    // A scalar is written the same way under every simple variant; arrays and objects are not expanded.
    return !isArrayOrObject;
  }
  return true;
}

interface Hit {
  construct: UnmodeledConstruct;
  pointer: string;
  path?: string;
  method?: string;
  detail?: string;
  /** Overrides the table's severity for this occurrence (an optional transport header is info, a required one is degraded). */
  severity?: OmissionSeverity;
}

interface Where {
  path?: string;
  method?: string;
}

/**
 * Walks an OpenAPI or Swagger document and returns one row for every construct
 * in `UNMODELED`. `$ref` targets are not followed, so a shared schema reports
 * once, at its definition, however many operations use it.
 */
export function scanUnmodeled(doc: unknown, options: { aggregate?: boolean } = {}): Omission[] {
  if (!isRecord(doc)) return [];
  const hits: Hit[] = [];
  const swagger2 = typeof doc.swagger === "string";

  const hit = (construct: UnmodeledConstruct, pointer: string, where: Where, detail?: string, severity?: OmissionSeverity): void => {
    hits.push({ construct, pointer, ...where, ...(detail ? { detail } : {}), ...(severity ? { severity } : {}) });
  };

  /** One `keyword.unknown` hit per key outside the allow list for this kind of object. */
  const unknownKeys = (node: Json, kind: KeyKind, pointer: string, where: Where, also?: KeyKind): void => {
    const known = KNOWN_KEY_SETS[kind];
    const extra = also ? KNOWN_KEY_SETS[also] : undefined;
    for (const [key, value] of Object.entries(node)) {
      if (value === undefined || key.startsWith("x-") || known.has(key) || extra?.has(key)) continue;
      hit("keyword.unknown", childPointer(pointer, key), where, `${kind} ${key}`);
    }
  };

  const deref = (node: unknown): unknown => {
    let cur = node;
    for (let depth = 0; depth < 16 && isRecord(cur) && typeof cur.$ref === "string" && cur.$ref.startsWith("#"); depth += 1) {
      cur = pointerGet(doc, cur.$ref);
    }
    return cur;
  };

  /** Reports a `$ref` that leads nowhere. Returns true when the node is a reference, resolved or not. */
  const checkRef = (node: Json, pointer: string, where: Where): boolean => {
    if (typeof node.$ref !== "string") return false;
    const ref = node.$ref;
    if (/^https?:\/\//i.test(ref)) hit("ref.remote", pointer, where, ref);
    else if (!ref.startsWith("#")) hit("ref.file", pointer, where, ref);
    else if (pointerGet(doc, ref) === undefined) hit("ref.unresolved", pointer, where, ref);
    return true;
  };

  const walkSchema = (node: unknown, pointer: string, where: Where): void => {
    if (!isRecord(node)) return;
    unknownKeys(node, "schema", pointer, where);
    if (checkRef(node, pointer, where)) {
      const siblings = REF_SHAPE_SIBLINGS.filter((key) => key in node);
      if (siblings.length) hit("schema.refSiblings", pointer, where, siblings.join(", "));
      return;
    }
    if (typeof node.$dynamicRef === "string") hit("schema.dynamicRef", pointer, where, node.$dynamicRef);
    if (Array.isArray(node.prefixItems)) hit("schema.prefixItems", childPointer(pointer, "prefixItems"), where);
    if (isRecord(node.patternProperties) && Object.keys(node.patternProperties).length) {
      hit("schema.patternProperties", childPointer(pointer, "patternProperties"), where);
    }
    if (isRecord(node.additionalProperties) && Object.keys(node.additionalProperties).length) {
      hit("schema.additionalPropertiesType", childPointer(pointer, "additionalProperties"), where);
    }
    if (node.not !== undefined) hit("schema.not", childPointer(pointer, "not"), where);
    // The row points at the schema, because if, then and else are all unread and a pointer at one would leave the others unnamed.
    const conditional = ["if", "then", "else"].filter((key) => node[key] !== undefined);
    if (conditional.length) hit("schema.conditional", pointer, where, conditional.join(", "));
    for (const key of ["dependentSchemas", "dependentRequired"]) {
      if (isRecord(node[key]) && Object.keys(node[key] as Json).length) hit("schema.dependent", childPointer(pointer, key), where, key);
    }
    if (node.propertyNames !== undefined) hit("schema.propertyNames", childPointer(pointer, "propertyNames"), where);
    if (node.contains !== undefined) hit("schema.contains", childPointer(pointer, "contains"), where);
    for (const key of ["unevaluatedProperties", "unevaluatedItems"]) {
      if (node[key] !== undefined) hit("schema.unevaluated", childPointer(pointer, key), where, key);
    }
    const types = Array.isArray(node.type) ? node.type : [node.type];
    const numeric = types.some((type) => type === "integer" || type === "number");
    if (numeric && Array.isArray(node.enum) && node.enum.some((member) => typeof member === "number")) {
      hit("schema.numericEnum", childPointer(pointer, "enum"), where);
    }
    if (types.includes("integer") && typeof node.format === "string" && node.format) {
      hit("schema.integerFormat", childPointer(pointer, "format"), where, node.format);
    }
    for (const key of CONSTRAINT_KEYWORDS) {
      if (node[key] !== undefined) hit("schema.constraints", childPointer(pointer, key), where, key);
    }
    for (const key of ["readOnly", "writeOnly"]) {
      if (node[key] === true) hit("schema.readWriteOnly", childPointer(pointer, key), where, key);
    }
    if (isRecord(node.xml)) hit("schema.xml", childPointer(pointer, "xml"), where);
    if (node.contentSchema !== undefined) hit("schema.contentSchema", childPointer(pointer, "contentSchema"), where);
    if (typeof node.discriminator === "string") hit("schema.discriminatorName", childPointer(pointer, "discriminator"), where, node.discriminator);
    // The parser reads oneOf before anyOf and either one instead of the properties beside it.
    const unionKey = Array.isArray(node.oneOf) ? "oneOf" : Array.isArray(node.anyOf) ? "anyOf" : undefined;
    if (unionKey) {
      const arms = node[unionKey] as unknown[];
      const hasProperties = isRecord(node.properties) && Object.keys(node.properties).length > 0;
      if (arms.length && arms.every(isConstraintOnlySchema) && (hasProperties || node.type === "object")) {
        hit("schema.constraintUnion", childPointer(pointer, unionKey), where);
      } else if (hasProperties) {
        // At the schema: the sibling properties and type are what is lost, not the arms.
        hit("schema.unionSiblings", pointer, where, unionKey);
      }
    }
    if (node.const !== undefined && typeof node.const !== "string") hit("schema.constValue", childPointer(pointer, "const"), where, "const");
    if (Array.isArray(node.enum)) {
      // null is read as nullable; every other member is kept only if it has the type the field is read as.
      const enumMembers = node.enum.filter((member) => member !== null);
      const memberKinds = new Set(enumMembers.map((member) => typeof member));
      const untypedNumeric = !types.some((type) => typeof type === "string" && type !== "null")
        && enumMembers.length > 0 && memberKinds.size === 1 && memberKinds.has("number");
      if (untypedNumeric) hit("schema.numericEnum", childPointer(pointer, "enum"), where);
      else if (!numeric && enumMembers.length && memberKinds.size === 1 && memberKinds.has("boolean")) {
        hit("schema.constValue", childPointer(pointer, "enum"), where, "enum");
      } else if (!numeric && (memberKinds.size > 1 || (memberKinds.size === 1 && !memberKinds.has("string")))) {
        const dropped = [...memberKinds].filter((kind) => kind !== "string").sort().join(", ");
        hit("schema.mixedEnum", childPointer(pointer, "enum"), where, `${dropped} members`);
      }
    }

    for (const key of ["properties", "patternProperties", "dependentSchemas", "$defs"]) {
      const map = node[key];
      if (!isRecord(map)) continue;
      for (const [name, value] of Object.entries(map)) walkSchema(value, childPointer(pointer, key, name), where);
    }
    for (const key of ["items", "additionalProperties", "not", "if", "then", "else", "contains", "propertyNames", "unevaluatedProperties", "unevaluatedItems"]) {
      walkSchema(node[key], childPointer(pointer, key), where);
    }
    for (const key of ["allOf", "oneOf", "anyOf", "prefixItems"]) {
      const list = node[key];
      if (!Array.isArray(list)) continue;
      list.forEach((value, index) => walkSchema(value, childPointer(pointer, key, index), where));
    }
  };

  const walkMedia = (node: unknown, mediaType: string, pointer: string, where: Where): void => {
    if (!isRecord(node)) return;
    unknownKeys(node, "media", pointer, where);
    walkSchema(node.schema, childPointer(pointer, "schema"), where);
    if (node.itemSchema !== undefined) {
      const base = (mediaType.split(";")[0] ?? "").trim().toLowerCase();
      if (base !== "text/event-stream") hit("media.itemSchema", childPointer(pointer, "itemSchema"), where, mediaType);
      walkSchema(node.itemSchema, childPointer(pointer, "itemSchema"), where);
    }
    if (isRecord(node.encoding) && Object.keys(node.encoding).length) hit("media.encoding", childPointer(pointer, "encoding"), where);
  };

  const walkContent = (content: unknown, pointer: string, where: Where): void => {
    if (!isRecord(content)) return;
    for (const [mediaType, media] of Object.entries(content)) walkMedia(media, mediaType, childPointer(pointer, mediaType), where);
  };

  const walkParam = (node: unknown, pointer: string, where: Where): void => {
    if (!isRecord(node)) return;
    if (checkRef(node, pointer, where)) {
      unknownKeys(node, "parameter", pointer, where);
      return;
    }
    const location = typeof node.in === "string" ? node.in : "";
    const name = typeof node.name === "string" ? node.name : "";
    const known = swagger2 ? ["path", "query", "header", "body", "formData"] : ["path", "query", "header", "cookie"];
    if (!known.includes(location)) {
      hit("parameter.in", pointer, where, `${name || "(unnamed)"} in ${location || "(none)"}`);
      return;
    }
    if (!name && location !== "body") {
      hit("parameter.unnamed", pointer, where, `in ${location}`);
      return;
    }
    if (location === "header" && TRANSPORT_HEADER_NAMES.has(name.toLowerCase())) {
      // A required Accept with a vendor media type is a request the kit cannot make; an optional one costs nothing.
      hit("parameter.transportHeader", pointer, where, name, node.required === true ? "degraded" : "info");
    }
    if (node.allowReserved === true) hit("parameter.allowReserved", childPointer(pointer, "allowReserved"), where, name);
    if (node.allowEmptyValue === true) hit("parameter.allowEmptyValue", childPointer(pointer, "allowEmptyValue"), where, name);
    if (swagger2) {
      if (location === "body") {
        unknownKeys(node, "swagger2Parameter", pointer, where);
        walkSchema(node.schema, childPointer(pointer, "schema"), where);
        return;
      }
      // A Swagger 2 non-body parameter is its own schema.
      walkSchema(
        { ...node, required: undefined, in: undefined, name: undefined, collectionFormat: undefined, allowEmptyValue: undefined },
        pointer,
        where,
      );
      if (node.type === "array") {
        const format = typeof node.collectionFormat === "string" ? node.collectionFormat : "csv";
        if (format !== "multi") hit("parameter.arrayFormat", pointer, where, `${name}: ${format}`);
      }
      return;
    }
    unknownKeys(node, "parameter", pointer, where);
    if (isRecord(node.content) && Object.keys(node.content).length) {
      hit("parameter.content", childPointer(pointer, "content"), where, `${name}: ${Object.keys(node.content)[0]}`);
      walkContent(node.content, childPointer(pointer, "content"), where);
      return;
    }
    walkSchema(node.schema, childPointer(pointer, "schema"), where);
    const schema = deref(node.schema);
    const types = isRecord(schema) ? (Array.isArray(schema.type) ? schema.type : [schema.type]) : [];
    const isArray = types.includes("array");
    const isObject = types.includes("object") || (isRecord(schema) && isRecord(schema.properties));
    if (!styleIsDefault(location, node.style, node.explode, isArray || isObject)) {
      const style = typeof node.style === "string" ? node.style : location === "query" || location === "cookie" ? "form" : "simple";
      const explode = node.explode === undefined ? "" : `, explode ${String(node.explode)}`;
      const construct = isArray && !isObject && arrayFormatOf(location, node.style, node.explode) ? "parameter.arrayFormat" : "parameter.style";
      hit(construct, pointer, where, `${name}: ${style}${explode}`);
    }
  };

  const walkParams = (list: unknown, pointer: string, where: Where): void => {
    if (!Array.isArray(list)) return;
    list.forEach((param, index) => walkParam(param, childPointer(pointer, index), where));
  };

  const walkResponse = (node: unknown, pointer: string, where: Where): void => {
    if (!isRecord(node)) return;
    unknownKeys(node, swagger2 ? "swagger2Response" : "response", pointer, where);
    if (checkRef(node, pointer, where)) return;
    const fileSchema = deref(node.schema);
    if (swagger2 && isRecord(fileSchema) && fileSchema.type === "file") hit("response.file", childPointer(pointer, "schema"), where);
    if (isRecord(node.headers) && Object.keys(node.headers).length) hit("response.headers", childPointer(pointer, "headers"), where);
    if (isRecord(node.links) && Object.keys(node.links).length) hit("response.links", childPointer(pointer, "links"), where);
    walkContent(node.content, childPointer(pointer, "content"), where);
    if (isRecord(node.content)) {
      const content = node.content;
      const sse = Object.keys(content).find((type) => (type.split(";")[0] ?? "").trim().toLowerCase() === "text/event-stream");
      const media = sse ? content[sse] : undefined;
      // successFromResponses reads application/json first and the stream only when there is no JSON.
      if (sse && isRecord(media) && (media.schema !== undefined || media.itemSchema !== undefined)
        && Object.keys(content).some((type) => type !== sse && acceptsJson(type) && !type.includes("*"))) {
        hit("response.streamSchema", childPointer(pointer, "content", sse), where);
      }
    }
    if (swagger2) walkSchema(node.schema, childPointer(pointer, "schema"), where);
  };

  const walkRequestBody = (node: unknown, pointer: string, where: Where): void => {
    if (!isRecord(node)) return;
    unknownKeys(node, "requestBody", pointer, where);
    if (checkRef(node, pointer, where)) return;
    walkContent(node.content, childPointer(pointer, "content"), where);
    if (isRecord(node.content) && Object.keys(node.content).length > 1) {
      hit("requestBody.alternateContent", childPointer(pointer, "content"), where);
    }
  };

  const walkOperation = (op: Json, pointer: string, where: Where, inherited: unknown): void => {
    unknownKeys(op, swagger2 ? "swagger2Operation" : "operation", pointer, where);
    if (swagger2) {
      const params = [...(Array.isArray(inherited) ? inherited : []), ...(Array.isArray(op.parameters) ? op.parameters : [])].map(deref);
      const consumes = Array.isArray(op.consumes) ? op.consumes : Array.isArray(doc.consumes) ? doc.consumes : [];
      const types = consumes.filter((value): value is string => typeof value === "string");
      const consumesAt = childPointer(pointer, Array.isArray(op.consumes) ? "consumes" : "parameters");
      if (params.some((param) => isRecord(param) && param.in === "body") && types.length && !types.some(acceptsJson)) {
        hit("requestBody.unsendableContent", consumesAt, where, types.join(", "));
      }
      const formTypes = ["application/x-www-form-urlencoded", "multipart/form-data"];
      const form = params.some((param) => isRecord(param) && param.in === "formData");
      if (form && types.length && !types.some((type) => formTypes.includes((type.split(";")[0] ?? "").trim().toLowerCase()))) {
        hit("requestBody.unsendableContent", consumesAt, where, `formData is sent as a form; consumes ${types.join(", ")}`);
      }
      const produces = (Array.isArray(op.produces) ? op.produces : Array.isArray(doc.produces) ? doc.produces : [])
        .filter((value): value is string => typeof value === "string");
      const typedSuccess = isRecord(op.responses) && Object.entries(op.responses).some(([code, response]) => {
        const target = deref(response);
        const schema = isRecord(target) ? deref(target.schema) : undefined;
        return /^2\d\d$/.test(code) && isRecord(schema) && schema.type !== "file";
      });
      if (typedSuccess && produces.length && !produces.some(acceptsJson)) {
        hit("response.unreadableContent", childPointer(pointer, Array.isArray(op.produces) ? "produces" : "responses"), where, produces.join(", "));
      }
    }
    if (Array.isArray(op.servers) && op.servers.length) hit("operation.servers", childPointer(pointer, "servers"), where);
    if (isRecord(op.callbacks) && Object.keys(op.callbacks).length) hit("operation.callbacks", childPointer(pointer, "callbacks"), where);
    walkParams(op.parameters, childPointer(pointer, "parameters"), where);
    walkRequestBody(op.requestBody, childPointer(pointer, "requestBody"), where);
    if (isRecord(op.responses)) {
      const withBody = Object.entries(op.responses).filter(([code, response]) => {
        const target = deref(response);
        return /^2\d\d$/.test(code) && isRecord(target) && (isRecord(target.content) ? Object.keys(target.content).length > 0 : target.schema !== undefined);
      });
      if (withBody.length > 1) hit("response.alternateSuccess", childPointer(pointer, "responses"), where);
      for (const [code, response] of Object.entries(op.responses)) walkResponse(response, childPointer(pointer, "responses", code), where);
    }
  };

  const walkPathItem = (item: unknown, pointer: string, path: string | undefined): void => {
    if (!isRecord(item)) return;
    const where: Where = path === undefined ? {} : { path };
    // A path item that is itself an unresolved $ref is an operation-level loss; parse.ts names it.
    if (typeof item.$ref === "string") return;
    unknownKeys(item, "pathItem", pointer, where);
    if (Array.isArray(item.servers) && item.servers.length) hit("operation.servers", childPointer(pointer, "servers"), where);
    walkParams(item.parameters, childPointer(pointer, "parameters"), where);
    for (const method of OPERATION_KEYS) {
      const op = item[method];
      if (isRecord(op)) walkOperation(op, childPointer(pointer, method), { ...where, method }, item.parameters);
    }
  };

  if (Array.isArray(doc.servers)) {
    if (doc.servers.length > 1) hit("servers.alternates", "#/servers", {}, `${doc.servers.length} servers`);
    const first = doc.servers[0];
    if (isRecord(first) && typeof first.url === "string" && /\{[^}]+\}/.test(first.url)) {
      const variables = isRecord(first.variables) ? first.variables : {};
      const resolved = first.url.replace(/\{([^}]+)\}/g, (whole, name: string) => {
        const variable = variables[name];
        return isRecord(variable) && typeof variable.default === "string" ? variable.default : whole;
      });
      hit("servers.variables", "#/servers/0", {}, resolved === first.url ? first.url : `${first.url} is ${resolved}`);
    }
  }
  const components = isRecord(doc.components) ? doc.components : {};
  const eachOf = (map: unknown, visit: (name: string, value: unknown) => void): void => {
    if (!isRecord(map)) return;
    for (const [name, value] of Object.entries(map)) visit(name, value);
  };
  eachOf(components.schemas, (name, value) => walkSchema(value, pointerOf("components", "schemas", name), {}));
  eachOf(doc.definitions, (name, value) => walkSchema(value, pointerOf("definitions", name), {}));
  eachOf(components.parameters, (name, value) => walkParam(value, pointerOf("components", "parameters", name), {}));
  eachOf(doc.parameters, (name, value) => walkParam(value, pointerOf("parameters", name), {}));
  eachOf(components.requestBodies, (name, value) => walkRequestBody(value, pointerOf("components", "requestBodies", name), {}));
  eachOf(components.responses, (name, value) => walkResponse(value, pointerOf("components", "responses", name), {}));
  eachOf(doc.responses, (name, value) => walkResponse(value, pointerOf("responses", name), {}));
  eachOf(components.headers, (name, value) => {
    if (isRecord(value)) walkSchema(value.schema, pointerOf("components", "headers", name, "schema"), {});
  });
  eachOf(components.pathItems, (name, value) => walkPathItem(value, pointerOf("components", "pathItems", name), undefined));
  eachOf(doc.paths, (path, value) => walkPathItem(value, pointerOf("paths", path), path));
  eachOf(doc.webhooks, (name, value) => walkPathItem(value, pointerOf("webhooks", name), undefined));

  return rowsFromHits(hits, options.aggregate ?? true);
}

/** The array serialization a declared OpenAPI 3 style asks for, when it is a delimiter-joined single key. */
export function arrayFormatOf(location: string, style: unknown, explode: unknown): "csv" | "ssv" | "pipes" | undefined {
  if (location !== "query") return undefined;
  if ((style === undefined || style === "form") && explode === false) return "csv";
  // spaceDelimited and pipeDelimited only have a defined wire form with explode=false.
  if (style === "spaceDelimited" && explode !== true) return "ssv";
  if (style === "pipeDelimited" && explode !== true) return "pipes";
  return undefined;
}

/** `aggregate: false` writes one row per occurrence for every construct; the keyword-ablation test needs each pointer. */
function rowsFromHits(hits: Hit[], aggregate: boolean): Omission[] {
  const rows: Omission[] = [];
  const aggregated = new Map<UnmodeledConstruct, { first: Hit; count: number; details: Set<string> }>();
  const seen = new Set<string>();
  for (const item of hits) {
    const spec: ConstructSpec = UNMODELED[item.construct];
    if (spec.aggregate && aggregate) {
      const entry = aggregated.get(item.construct) ?? { first: item, count: 0, details: new Set<string>() };
      entry.count += 1;
      if (item.detail) entry.details.add(item.detail);
      aggregated.set(item.construct, entry);
      continue;
    }
    const key = `${item.construct} ${item.pointer}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({
      path: item.path ?? item.pointer,
      ...(item.method ? { method: item.method } : {}),
      reason: item.detail ? `${spec.reason} (${item.detail})` : spec.reason,
      pointer: item.pointer,
      construct: item.construct,
      severity: item.severity ?? spec.severity,
    });
  }
  for (const [construct, entry] of aggregated) {
    const spec: ConstructSpec = UNMODELED[construct];
    const details = [...entry.details].sort();
    rows.push({
      path: entry.first.path ?? entry.first.pointer,
      reason: details.length && details.length <= 16 ? `${spec.reason} (${details.join(", ")})` : spec.reason,
      pointer: entry.first.pointer,
      construct,
      severity: spec.severity,
      count: entry.count,
    });
  }
  return rows;
}

/** Sorted so two parses of the same document write the same list. */
export function sortOmissions(rows: Omission[]): Omission[] {
  const rank: Record<OmissionSeverity, number> = { operation: 0, degraded: 1, info: 2 };
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) =>
      rank[omissionSeverity(a.row)] - rank[omissionSeverity(b.row)]
      || (a.row.construct ?? "").localeCompare(b.row.construct ?? "")
      || a.index - b.index)
    .map((entry) => entry.row);
}

/** How many pointers `inspect` prints under each construct before it says "and N more". */
const INSPECT_SAMPLE = 3;

/**
 * The `inspect` section for kept-but-reduced constructs: one block per
 * construct, a count, the reason, and the first few pointers. The full list is
 * `degraded` in the IR (`lockstep analyze --out ir.json`).
 */
export function formatDegraded(rows: Omission[] | undefined): string[] {
  if (!rows?.length) return [];
  const groups = new Map<string, Omission[]>();
  for (const row of rows) {
    const key = row.construct ?? "other";
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const total = rows.reduce((sum, row) => sum + (row.count ?? 1), 0);
  const degraded = rows.filter((row) => omissionSeverity(row) === "degraded").reduce((sum, row) => sum + (row.count ?? 1), 0);
  const lines = [
    "",
    `${total} construct${total === 1 ? "" : "s"} kept with reduced fidelity (${degraded} degraded, ${total - degraded} info) in ${groups.size} kind${groups.size === 1 ? "" : "s"}`,
  ];
  for (const [construct, group] of groups) {
    const count = group.reduce((sum, row) => sum + (row.count ?? 1), 0);
    const first = group[0]!;
    const base = (UNMODELED as Record<string, ConstructSpec>)[construct]?.reason;
    // A per-occurrence row is "<base reason> (<detail>)". Print the base once and the detail per pointer.
    const detailOf = (row: Omission): string =>
      base && row.reason.startsWith(`${base} (`) ? row.reason.slice(base.length + 1) : "";
    const shared = base && group.every((row) => row.reason === base || detailOf(row)) ? base : first.reason;
    lines.push(`- [${omissionSeverity(first)}] ${construct} x${count}: ${shared}`);
    for (const row of group.slice(0, INSPECT_SAMPLE)) {
      const where = row.method ? `${row.method.toUpperCase()} ${row.path}` : "";
      const detail = shared === base ? detailOf(row) : row.reason === shared ? "" : `(${row.reason})`;
      lines.push(`    ${row.pointer ?? row.path}${where ? `  [${where}]` : ""}${detail ? ` ${detail}` : ""}`);
    }
    if (group.length > INSPECT_SAMPLE) lines.push(`    and ${group.length - INSPECT_SAMPLE} more`);
  }
  return lines;
}
