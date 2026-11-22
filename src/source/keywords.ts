import { HTTP_METHODS } from "../ir.js";
import type { Dialect } from "./document.js";
import { isRecord } from "./json.js";

/**
 * Every path item field that names an operation, in the order OpenAPI lists them. It is a fact of the
 * specification, not a second method list: HTTP_METHODS (src/ir.ts) stays the one list of methods Lockstep
 * generates, and the rest are refused (REFUSED_PATH_ITEM_METHODS, recorded on ir.omitted). The order is the
 * one v1's loss scan walked an item in, so its rows keep their order. The graph's readers take this list
 * instead of keeping a copy; test/source-keywords.test.ts holds it to HTTP_METHODS.
 */
export const PATH_ITEM_METHODS: readonly string[] = ["get", "put", "post", "delete", "options", "head", "patch", "trace", "query"];

/** Path item fields OpenAPI lets name an operation that Lockstep refuses: recorded on ir.omitted, never dropped in silence. */
export const REFUSED_PATH_ITEM_METHODS: readonly string[] = PATH_ITEM_METHODS.filter((method) => !(HTTP_METHODS as readonly string[]).includes(method));

/**
 * The keyword registry: every OpenAPI and JSON Schema keyword the compiler
 * knows, per context and dialect, with its fate in the graph (design-pr3 4.3).
 *
 * The lowerer reads a node through a NodeCursor and, when it is done, looks up
 * each keyword `rest()` still holds:
 *
 * - `structural` is skipped: references, identifiers and comments the loader
 *   and the pointer resolver consume.
 * - `degraded` and `info` write a diagnostic with the rule's code. A code in
 *   `DIAGNOSTIC_CODES` (src/graph/diagnostics.ts) takes that table's text; the
 *   rule's `why` says why the graph does not carry the keyword.
 * - `lowered` still in `rest()` is a bug in the lowerer (it said it carries the
 *   keyword and did not take it).
 * - A keyword with no rule that does not start with `x-` is `keyword.unknown`.
 *
 * Rules follow what the compiler reads, not only what each specification
 * allows: JSON Schema keywords are listed for every dialect because v1 read them
 * in any document (a Swagger 2 spec that writes `oneOf` gets a union), and the
 * same holds for the `query` method and `additionalOperations`.
 *
 * Two info codes are new here and are not in the v1 table: `spec.metadata`
 * (contact, license, terms, tag lists: no surface reads them) and
 * `spec.annotation` (an annotation where the graph has no slot for it, such as
 * a request body's description). v1 never reported either.
 */

export type KeywordContext = "root" | "info" | "server" | "pathItem" | "operation" | "parameter" | "requestBody" | "mediaType"
  | "response" | "header" | "schema" | "securityScheme" | "components" | "link" | "callback" | "encoding" | "example";

export type KeywordFate =
  | { fate: "lowered" }                                  // the graph carries it
  | { fate: "degraded"; code: string; why: string }      // the kit keeps the operation with less fidelity
  | { fate: "info"; code: string; why: string }          // no generated surface reads it
  | { fate: "structural" };                              // $ref, $id, $schema, $comment: consumed by the loader

export interface KeywordRule { context: KeywordContext; keyword: string; dialects: readonly Dialect[]; rule: KeywordFate }

const SWAGGER2: readonly Dialect[] = ["swagger2"];
const OAS3: readonly Dialect[] = ["openapi3.0", "openapi3.1", "openapi3.2"];
const OAS31: readonly Dialect[] = ["openapi3.1", "openapi3.2"];
const OAS32: readonly Dialect[] = ["openapi3.2"];
const ALL: readonly Dialect[] = [...SWAGGER2, ...OAS3];

const LOWERED: KeywordFate = { fate: "lowered" };
const STRUCTURAL: KeywordFate = { fate: "structural" };
const degraded = (code: string, why: string): KeywordFate => ({ fate: "degraded", code, why });
const info = (code: string, why: string): KeywordFate => ({ fate: "info", code, why });

const METADATA = info("spec.metadata", "API metadata no generated surface reads");
const ANNOTATION = info("spec.annotation", "an annotation in a place the graph keeps no documentation for");

/** JSON Schema identifiers and comments: consumed by the loader and the resolver, never by a surface. */
const SCHEMA_STRUCTURAL = "$schema $id $comment $anchor $dynamicAnchor $vocabulary";
/** Value constraints the graph carries (StringConstraints, NumberConstraints, ArrayConstraints). */
const CARRIED_CONSTRAINTS = "minLength maxLength pattern minimum maximum exclusiveMinimum exclusiveMaximum multipleOf minItems maxItems uniqueItems";
/** The Swagger 2 non-body parameter, header and items keywords beyond name, in and description: the parameter is its own schema. */
const SWAGGER2_SIMPLE = `type format items collectionFormat default enum ${CARRIED_CONSTRAINTS}`;

type Row = readonly [context: KeywordContext, keywords: string, dialects: readonly Dialect[], rule: KeywordFate];

const ROWS: readonly Row[] = [
  // Document root.
  ["root", "openapi info servers paths components security", OAS3, LOWERED],
  ["root", "webhooks", OAS31, LOWERED],
  ["root", "jsonSchemaDialect", OAS31, STRUCTURAL],
  ["root", "$self", OAS32, STRUCTURAL],
  ["root", "swagger info host basePath schemes consumes produces paths definitions parameters responses securityDefinitions security", SWAGGER2, LOWERED],
  ["root", "tags externalDocs", ALL, METADATA],

  ["info", "title version description", ALL, LOWERED],
  ["info", "termsOfService contact license", ALL, METADATA],
  ["info", "summary", OAS31, METADATA],

  ["server", "url description variables", OAS3, LOWERED],
  ["server", "name", OAS32, METADATA],

  ["components", "schemas responses parameters examples requestBodies headers securitySchemes callbacks", OAS3, LOWERED],
  ["components", "links", OAS3, info("response.links", "links are not lowered")],
  ["components", "pathItems", OAS31, LOWERED],
  ["components", "mediaTypes", OAS32, LOWERED],

  // Path item. Every method key is taken by the lowerer: get, put, post, patch,
  // delete and query become operations; head, options and trace are refused
  // with an operation-severity row, as v1 refused them. v1 read query and
  // additionalOperations in any document, so they are listed for every dialect.
  ["pathItem", "$ref", ALL, STRUCTURAL],
  ["pathItem", "get put post delete options head patch trace query parameters additionalOperations", ALL, LOWERED],
  ["pathItem", "servers", OAS3, degraded("operation.servers", "a path item's servers are not applied")],
  ["pathItem", SCHEMA_STRUCTURAL, ALL, STRUCTURAL],
  // A path item's summary and description are not inherited by its operations
  // (v1 never read them, and the graph has no slot), in any dialect.
  ["pathItem", "summary description title example examples default deprecated externalDocs", ALL, ANNOTATION],

  // Operation.
  ["operation", "tags summary description externalDocs operationId parameters responses deprecated security x-lockstep-name", ALL, LOWERED],
  ["operation", "requestBody callbacks", OAS3, LOWERED],
  ["operation", "servers", OAS3, degraded("operation.servers", "an operation's servers are not applied")],
  ["operation", "consumes produces", SWAGGER2, LOWERED],
  ["operation", "schemes", SWAGGER2, info("operation.schemes", "per-operation schemes are not applied; the base URL's scheme is used")],
  ["operation", SCHEMA_STRUCTURAL, ALL, STRUCTURAL],
  ["operation", "title", ALL, LOWERED],
  ["operation", "example examples default", ALL, ANNOTATION],

  // Parameter.
  ["parameter", "$ref", ALL, STRUCTURAL],
  ["parameter", "name in description required deprecated", ALL, LOWERED],
  ["parameter", "style explode schema example examples", OAS3, LOWERED],
  ["parameter", "content", OAS3, degraded("parameter.content", "a parameter's content serialization is not lowered")],
  ["parameter", "allowReserved", OAS3, degraded("parameter.allowReserved", "allowReserved is not lowered")],
  ["parameter", "allowEmptyValue", ALL, info("parameter.allowEmptyValue", "allowEmptyValue is not lowered")],
  ["parameter", "schema x-nullable", SWAGGER2, LOWERED],
  ["parameter", SWAGGER2_SIMPLE, SWAGGER2, LOWERED],
  ["parameter", "title summary externalDocs", ALL, LOWERED],
  ["parameter", "default", OAS3, LOWERED],
  ["parameter", "example examples", SWAGGER2, LOWERED],
  ["parameter", SCHEMA_STRUCTURAL, ALL, STRUCTURAL],

  // Request body.
  ["requestBody", "$ref", OAS3, STRUCTURAL],
  ["requestBody", "content required", OAS3, LOWERED],
  ["requestBody", "description title summary example examples default deprecated externalDocs", OAS3, ANNOTATION],
  ["requestBody", SCHEMA_STRUCTURAL, OAS3, STRUCTURAL],

  // Media type.
  ["mediaType", "schema example examples", OAS3, LOWERED],
  // v1 read itemSchema for text/event-stream in every 3.x document; 3.2 names it.
  ["mediaType", "itemSchema", OAS3, LOWERED],
  // itemEncoding and prefixEncoding are 3.2 names; the v1 scan accepted them in every 3.x document.
  ["mediaType", "encoding itemEncoding prefixEncoding", OAS3, info("media.encoding", "per-part encoding is not lowered")],
  ["mediaType", "$ref", OAS32, STRUCTURAL],
  ["mediaType", "description title summary default deprecated externalDocs", OAS3, ANNOTATION],
  ["mediaType", SCHEMA_STRUCTURAL, OAS3, STRUCTURAL],

  // Response.
  ["response", "$ref", ALL, STRUCTURAL],
  ["response", "description headers", ALL, LOWERED],
  ["response", "content", OAS3, LOWERED],
  ["response", "links", OAS3, info("response.links", "links are not lowered")],
  ["response", "schema examples", SWAGGER2, LOWERED],
  ["response", "summary title example default deprecated externalDocs", ALL, ANNOTATION],
  ["response", "examples", OAS3, ANNOTATION],
  ["response", SCHEMA_STRUCTURAL, ALL, STRUCTURAL],

  // Header.
  ["header", "$ref", OAS3, STRUCTURAL],
  ["header", "required schema style explode", OAS3, LOWERED],
  ["header", "content", OAS3, degraded("parameter.content", "a header's content serialization is not lowered")],
  ["header", "description deprecated example examples", OAS3, ANNOTATION],
  ["header", "allowEmptyValue", OAS3, info("parameter.allowEmptyValue", "allowEmptyValue is not lowered")],
  ["header", SWAGGER2_SIMPLE, SWAGGER2, LOWERED],
  ["header", "description", SWAGGER2, ANNOTATION],

  // Schema. JSON Schema keywords v1 read in any document are listed for every dialect.
  ["schema", "$ref", ALL, STRUCTURAL],
  ["schema", `${SCHEMA_STRUCTURAL} $defs definitions`, ALL, STRUCTURAL],
  ["schema", "type properties required items allOf oneOf anyOf enum const nullable x-nullable additionalProperties format", ALL, LOWERED],
  ["schema", "prefixItems patternProperties contentEncoding contentMediaType readOnly writeOnly", ALL, LOWERED],
  ["schema", "title description default example examples deprecated externalDocs", ALL, LOWERED],
  ["schema", CARRIED_CONSTRAINTS, ALL, LOWERED],
  ["schema", "minProperties maxProperties minContains maxContains", ALL, info("schema.constraints", "the graph carries string, number and array constraints only")],
  ["schema", "discriminator", OAS3, LOWERED],
  ["schema", "discriminator", SWAGGER2, degraded("schema.discriminatorName", "a Swagger 2 discriminator is a bare property name with no mapping")],
  ["schema", "not", ALL, degraded("schema.not", "the graph has no negated shape")],
  ["schema", "if then else", ALL, degraded("schema.conditional", "the graph has no conditional shape")],
  ["schema", "dependentSchemas dependentRequired", ALL, degraded("schema.dependent", "the graph has no property dependencies")],
  ["schema", "propertyNames", ALL, degraded("schema.propertyNames", "the graph keeps a map's key pattern and enum, not a key schema")],
  ["schema", "contains", ALL, degraded("schema.contains", "the graph has no contains constraint")],
  ["schema", "unevaluatedProperties unevaluatedItems", ALL, degraded("schema.unevaluated", "the graph has no unevaluated keywords")],
  ["schema", "$dynamicRef", ALL, degraded("schema.dynamicRef", "dynamic scope is not resolved")],
  ["schema", "xml", ALL, info("schema.xml", "bodies are JSON, form or multipart")],
  ["schema", "contentSchema", ALL, info("schema.contentSchema", "the decoded content is not typed")],
  ["schema", "summary", ALL, ANNOTATION],

  // Security scheme.
  ["securityScheme", "$ref", OAS3, STRUCTURAL],
  ["securityScheme", "type name in scheme bearerFormat flows openIdConnectUrl", OAS3, LOWERED],
  ["securityScheme", "deprecated", OAS32, LOWERED],
  ["securityScheme", "oauth2MetadataUrl", OAS32, METADATA],
  ["securityScheme", "type name in flow authorizationUrl tokenUrl scopes", SWAGGER2, LOWERED],
  ["securityScheme", "description", ALL, ANNOTATION],

  // Objects the lowerer reaches only to name them: a link, a part encoding.
  ["link", "$ref", OAS3, STRUCTURAL],
  ["link", "operationRef operationId parameters requestBody description server", OAS3, info("response.links", "links are not lowered")],
  ["encoding", "contentType headers style explode allowReserved", OAS3, info("media.encoding", "per-part encoding is not lowered")],
  ["encoding", "encoding prefixEncoding itemEncoding", OAS32, info("media.encoding", "per-part encoding is not lowered")],
  // A callback is a map of runtime expressions to path items; only a reference is a keyword.
  ["callback", "$ref", OAS3, STRUCTURAL],
  ["example", "$ref", OAS3, STRUCTURAL],
  ["example", "summary description value", OAS3, LOWERED],
  ["example", "dataValue serializedValue", OAS32, LOWERED],
  ["example", "externalValue", OAS3, info("example.externalValue", "an external example is not fetched")],
];

export const KEYWORDS: readonly KeywordRule[] = ROWS.flatMap(([context, keywords, dialects, rule]) =>
  keywords.split(/\s+/).filter(Boolean).map((keyword): KeywordRule => ({ context, keyword, dialects, rule })));

const BY_KEY = new Map<string, KeywordRule[]>();
for (const rule of KEYWORDS) {
  const key = `${rule.context} ${rule.keyword}`;
  BY_KEY.set(key, [...(BY_KEY.get(key) ?? []), rule]);
}

/** The rule for a keyword in a context and dialect, or undefined when the registry does not know it. */
export function keywordRule(context: KeywordContext, keyword: string, dialect: Dialect): KeywordRule | undefined {
  return BY_KEY.get(`${context} ${keyword}`)?.find((rule) => rule.dialects.includes(dialect));
}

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
