import { describe, expect, it } from "vitest";
import { DIAGNOSTIC_CODES, ANNOTATION_KEYS, KNOWN_KEYS, DIAGNOSTIC_CODE_TABLE as UNMODELED } from "../src/graph/diagnostics.js";
import type { Dialect } from "../src/source/document.js";
import { HTTP_METHODS } from "../src/ir.js";
import { KEYWORDS, keywordRule, PATH_ITEM_METHODS, REFUSED_PATH_ITEM_METHODS, type KeywordContext } from "../src/source/keywords.js";

const SWAGGER2: readonly Dialect[] = ["swagger2"];
const OAS3: readonly Dialect[] = ["openapi3.0", "openapi3.1", "openapi3.2"];
const OAS31: readonly Dialect[] = ["openapi3.1", "openapi3.2"];
const ALL: readonly Dialect[] = [...SWAGGER2, ...OAS3];

type Need = readonly [context: KeywordContext, keywords: string, dialects: readonly Dialect[]];

/**
 * Every keyword src/parse.ts reads from the raw document, by context, in the
 * dialects it reads it in (checked by reading parse.ts at the g1-source stage).
 * The graph lowerer replaces parse.ts; each of these must have a fate.
 */
const PARSE_READS: readonly Need[] = [
  ["root", "openapi paths info servers components security", OAS3],
  ["root", "webhooks", OAS31],
  ["root", "swagger paths info host schemes basePath definitions security securityDefinitions consumes", SWAGGER2],
  ["info", "title version description", ALL],
  ["server", "url variables", OAS3],
  ["components", "schemas securitySchemes parameters", OAS3],
  ["pathItem", "$ref parameters additionalOperations get put post delete options head patch trace query", ALL],
  ["operation", "responses security parameters tags operationId x-lockstep-name summary description deprecated", ALL],
  ["operation", "requestBody", OAS3],
  ["operation", "consumes", SWAGGER2],
  ["parameter", "in name required description example default schema", ALL],
  ["parameter", "content style explode", OAS3],
  ["parameter", "collectionFormat type enum format items x-nullable", SWAGGER2],
  ["requestBody", "content required", OAS3],
  ["mediaType", "schema itemSchema", OAS3],
  ["response", "content description", OAS3],
  ["response", "schema description", SWAGGER2],
  [
    "schema",
    "$ref nullable x-nullable oneOf anyOf allOf type enum prefixItems items properties patternProperties additionalProperties required title description format const contentEncoding contentMediaType discriminator example default",
    ALL,
  ],
  ["securityScheme", "type scheme in name", OAS3],
  ["securityScheme", "type in name", SWAGGER2],
];

/**
 * The keywords each UNMODELED construct of src/omissions.ts is about. A construct
 * the graph models (a tuple, a map, integer formats) now has a `lowered` rule;
 * the rest keep a degraded or info rule. `keyword.unknown` is the code for a
 * keyword with no rule, so it names no keyword.
 */
const UNMODELED_KEYWORDS: Record<string, readonly Need[]> = {
  "schema.prefixItems": [["schema", "prefixItems", ALL]],
  "schema.patternProperties": [["schema", "patternProperties", ALL]],
  "schema.additionalPropertiesType": [["schema", "additionalProperties", ALL]],
  "schema.numericEnum": [["schema", "enum", ALL]],
  "schema.not": [["schema", "not", ALL]],
  "schema.conditional": [["schema", "if then else", ALL]],
  "schema.dependent": [["schema", "dependentSchemas dependentRequired", ALL]],
  "schema.propertyNames": [["schema", "propertyNames", ALL]],
  "schema.contains": [["schema", "contains", ALL]],
  "schema.unevaluated": [["schema", "unevaluatedProperties unevaluatedItems", ALL]],
  "schema.dynamicRef": [["schema", "$dynamicRef", ALL]],
  "schema.refSiblings": [["schema", "$ref", ALL]],
  "schema.constraints": [
    ["schema", "pattern minLength maxLength minimum maximum exclusiveMinimum exclusiveMaximum multipleOf minItems maxItems uniqueItems minProperties maxProperties minContains maxContains", ALL],
  ],
  "schema.integerFormat": [["schema", "format", ALL]],
  "schema.readWriteOnly": [["schema", "readOnly writeOnly", ALL]],
  "schema.xml": [["schema", "xml", ALL]],
  "ref.remote": [["schema", "$ref", ALL], ["parameter", "$ref", ALL], ["response", "$ref", ALL], ["pathItem", "$ref", ALL], ["requestBody", "$ref", OAS3]],
  "ref.file": [["schema", "$ref", ALL], ["parameter", "$ref", ALL], ["response", "$ref", ALL], ["pathItem", "$ref", ALL], ["requestBody", "$ref", OAS3]],
  "ref.unresolved": [["schema", "$ref", ALL], ["parameter", "$ref", ALL], ["response", "$ref", ALL], ["pathItem", "$ref", ALL], ["requestBody", "$ref", OAS3]],
  "parameter.in": [["parameter", "in", ALL]],
  "parameter.unnamed": [["parameter", "name", ALL]],
  "parameter.content": [["parameter", "content", OAS3]],
  "parameter.style": [["parameter", "style explode", OAS3]],
  "parameter.arrayFormat": [["parameter", "style explode", OAS3], ["parameter", "collectionFormat", SWAGGER2]],
  "operation.servers": [["operation", "servers", OAS3], ["pathItem", "servers", OAS3]],
  "operation.callbacks": [["operation", "callbacks", OAS3]],
  "servers.variables": [["server", "variables", OAS3]],
  "servers.alternates": [["root", "servers", OAS3]],
  "requestBody.alternateContent": [["requestBody", "content", OAS3]],
  "response.alternateSuccess": [["operation", "responses", ALL]],
  "response.headers": [["response", "headers", ALL]],
  "response.links": [["response", "links", OAS3]],
  "media.itemSchema": [["mediaType", "itemSchema", OAS3]],
  "media.encoding": [["mediaType", "encoding", OAS3]],
  "schema.unionSiblings": [["schema", "oneOf anyOf properties", ALL]],
  "schema.constraintUnion": [["schema", "oneOf anyOf", ALL]],
  "schema.mixedEnum": [["schema", "enum", ALL]],
  "schema.constValue": [["schema", "const enum", ALL]],
  "schema.contentSchema": [["schema", "contentSchema", ALL]],
  "schema.discriminatorName": [["schema", "discriminator", SWAGGER2]],
  "parameter.allowReserved": [["parameter", "allowReserved", OAS3]],
  "parameter.allowEmptyValue": [["parameter", "allowEmptyValue", ALL]],
  "parameter.transportHeader": [["parameter", "name", ALL]],
  "requestBody.unsendableContent": [["operation", "consumes", SWAGGER2]],
  "response.unreadableContent": [["operation", "produces", SWAGGER2]],
  "response.streamSchema": [["mediaType", "schema", OAS3]],
  "response.file": [["response", "schema", SWAGGER2]],
  "keyword.unknown": [],
};

/** The v1 scan's allow list (KNOWN_KEYS kinds) read as registry contexts. */
const SCAN_KINDS: Record<keyof typeof KNOWN_KEYS, readonly [KeywordContext, readonly Dialect[]]> = {
  schema: ["schema", ALL],
  parameter: ["parameter", OAS3],
  swagger2Parameter: ["parameter", SWAGGER2],
  media: ["mediaType", OAS3],
  requestBody: ["requestBody", OAS3],
  response: ["response", OAS3],
  swagger2Response: ["response", SWAGGER2],
  operation: ["operation", OAS3],
  swagger2Operation: ["operation", SWAGGER2],
  pathItem: ["pathItem", OAS3],
};

/** Codes a rule may carry that are not in DIAGNOSTIC_CODES; the rule's `why` is their text. */
const NEW_CODES = ["example.externalValue", "operation.schemes", "spec.annotation", "spec.metadata"];

function missing(needs: readonly Need[]): string[] {
  return needs.flatMap(([context, keywords, dialects]) =>
    keywords.split(/\s+/).flatMap((keyword) =>
      dialects.filter((dialect) => !keywordRule(context, keyword, dialect)).map((dialect) => `${context} ${keyword} ${dialect}`)));
}

describe("path item methods", () => {
  it("are HTTP_METHODS and the refused options, head and trace, nothing else", () => {
    expect([...PATH_ITEM_METHODS].sort()).toEqual([...HTTP_METHODS, ...REFUSED_PATH_ITEM_METHODS].sort());
    expect([...REFUSED_PATH_ITEM_METHODS].sort()).toEqual(["head", "options", "trace"]);
    expect(new Set(PATH_ITEM_METHODS).size).toBe(PATH_ITEM_METHODS.length);
  });
});

describe("keyword registry", () => {
  it("has a rule for every keyword the v1 parser reads", () => {
    expect(missing(PARSE_READS)).toEqual([]);
  });

  it("has a rule for every keyword an UNMODELED construct is about, and the list covers the table", () => {
    expect(Object.keys(UNMODELED_KEYWORDS).sort()).toEqual(Object.keys(UNMODELED).sort());
    expect(missing(Object.values(UNMODELED_KEYWORDS).flat())).toEqual([]);
  });

  it("has a rule for every key the v1 omission scan accepts", () => {
    const needs = Object.entries(SCAN_KINDS).map(([kind, [context, dialects]]): Need =>
      [context, [...KNOWN_KEYS[kind as keyof typeof KNOWN_KEYS], ...ANNOTATION_KEYS].join(" "), dialects]);
    expect(missing(needs)).toEqual([]);
  });

  it("never gives a keyword two rules for one context and dialect", () => {
    const seen = new Map<string, number>();
    for (const rule of KEYWORDS) {
      expect(rule.dialects.length).toBeGreaterThan(0);
      for (const dialect of rule.dialects) {
        const key = `${rule.context} ${rule.keyword} ${dialect}`;
        seen.set(key, (seen.get(key) ?? 0) + 1);
      }
    }
    expect([...seen].filter(([, count]) => count > 1)).toEqual([]);
    expect(KEYWORDS.some((rule) => rule.dialects.includes("graphql"))).toBe(false);
  });

  it("uses the table's severity for a table code and names every other code", () => {
    const other = new Set<string>();
    for (const { rule, context, keyword } of KEYWORDS) {
      if (rule.fate !== "degraded" && rule.fate !== "info") continue;
      expect(rule.why.length, `${context} ${keyword}`).toBeGreaterThan(0);
      const spec = DIAGNOSTIC_CODES[rule.code];
      if (spec) expect(spec.severity, `${context} ${keyword} ${rule.code}`).toBe(rule.fate);
      else other.add(rule.code);
    }
    expect([...other].sort()).toEqual(NEW_CODES);
  });

  it("looks a keyword up by context and dialect", () => {
    expect(keywordRule("schema", "discriminator", "openapi3.1")?.rule).toEqual({ fate: "lowered" });
    expect(keywordRule("schema", "discriminator", "swagger2")?.rule).toMatchObject({ fate: "degraded", code: "schema.discriminatorName" });
    expect(keywordRule("schema", "$ref", "openapi3.0")?.rule).toEqual({ fate: "structural" });
    expect(keywordRule("requestBody", "content", "swagger2")).toBeUndefined();
    expect(keywordRule("schema", "x-vendor-thing", "openapi3.0")).toBeUndefined();
    expect(keywordRule("root", "webhooks", "openapi3.0")).toBeUndefined();
  });

  it("counts rules per context (printed for the stage report)", () => {
    const counts = new Map<string, Set<string>>();
    for (const rule of KEYWORDS) counts.set(rule.context, (counts.get(rule.context) ?? new Set()).add(rule.keyword));
    const line = [...counts].map(([context, keywords]) => `${context} ${keywords.size}`).join(", ");
    console.log(`keywords per context: ${line}; ${KEYWORDS.length} rules`);
    expect(counts.size).toBe(17);
  });
});
