import { tsSdkSource, pySdkSource } from "./helpers/kit-source.js";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";

type Json = Record<string, unknown>;

function jsonBody(schema: Json): Json {
  return { description: "ok", content: { "application/json": { schema } } };
}

// The brace and the apostrophe are the point: a doc comment carries spec prose, and the
// scanner that decides interface versus type alias reads braces.
const PROSE = "Prefix such as { opens a template, at the shopper's request.";

function wide(count: number, described = false): Json {
  const properties: Json = {};
  for (let i = 0; i < count; i += 1) {
    properties[`field_${i}`] = described ? { type: "string", description: PROSE } : { type: "string" };
  }
  return { type: "object", properties };
}

function deep(levels: number): Json {
  let schema: Json = { type: "object", properties: { leaf: { type: "string" } } };
  for (let level = 1; level <= levels; level += 1) {
    schema = { type: "object", properties: { [`level_${level}`]: schema } };
  }
  return schema;
}

/** Operations that return inline objects, so nothing is named by the spec itself. */
function spec(options: { properties?: number; depth?: number; extraOp?: boolean; errors?: boolean; described?: boolean } = {}): string {
  const item: Json = {
    type: "object",
    required: ["id"],
    properties: { id: { type: "string" }, attributes: wide(options.properties ?? 2, options.described) },
  };
  const properties: Json = { data: { type: "array", items: item } };
  if (options.depth) properties.deep = deep(options.depth);
  const responses: Json = { "200": jsonBody({ type: "object", required: ["data"], properties }) };
  if (options.errors) {
    responses["402"] = jsonBody({
      type: "object",
      required: ["code"],
      properties: { code: { type: "string" }, retry_after: { type: "integer" } },
    });
  }
  const paths: Json = { "/payments": { get: { operationId: "listPayments", responses } } };
  if (options.extraOp) {
    paths["/audits"] = {
      get: {
        operationId: "listAudits",
        responses: {
          "200": jsonBody({
            type: "object",
            required: ["entries"],
            properties: { entries: { type: "array", items: { type: "object", properties: { actor: { type: "string" } } } } },
          }),
        },
      },
    };
  }
  return JSON.stringify({ openapi: "3.0.3", info: { title: "Named Types", version: "1" }, paths });
}

function filesOf(text: string): Record<string, string> {
  return generateSurfaces(parseOpenApi("named-types", text), { sanitizeIds: true }).files;
}

function sdkOf(text: string): string {
  return tsSdkSource(filesOf(text)) ?? "";
}

describe("hoisted response types", () => {
  it("names the response and every shape under it instead of inlining one expression", () => {
    const sdk = sdkOf(spec());
    expect(sdk).not.toMatch(/Promise<\{/);
    expect(sdk).toContain("export interface PaymentsListResponse {");
    expect(sdk).toContain("export interface PaymentsListResponseDataItem {");
    expect(sdk).toContain("export interface PaymentsListResponseDataItemAttributes {");
    expect(sdk).toContain('listPayments: PaymentsResource["list"];');
    expect(sdk).toMatch(/^  list\([^)]*\): (?:APIPromise<PaymentsListResponse>|PagePromise<PaymentsListResponse, PaymentsListResponseDataItem>) \{$/m);
  });

  it("keeps every property of a wide object rather than collapsing it to an open map", () => {
    const sdk = sdkOf(spec({ properties: 60 }));
    const head = sdk.slice(sdk.indexOf("export interface PaymentsListResponseDataItemAttributes {"));
    expect(head.slice(0, head.indexOf("\n}"))).toContain("field_59?: string;");
  });

  it("keeps typing past the depth the old cap cut off", () => {
    const sdk = sdkOf(spec({ depth: 12 }));
    const leaf = "PaymentsListResponseDeep" + Array.from({ length: 12 }, (_, i) => `Level${12 - i}`).join("");
    expect(sdk).toContain(`export interface ${leaf} {\n  leaf?: string;\n}`);
  });

  it("gives the same names when an unrelated operation is added, because names come from the path", () => {
    const before = sdkOf(spec());
    const after = sdkOf(spec({ extraOp: true }));
    for (const name of ["PaymentsListResponse", "PaymentsListResponseDataItem", "PaymentsListResponseDataItemAttributes"]) {
      expect(before).toContain(`export interface ${name} {`);
      expect(after).toContain(`export interface ${name} {`);
    }
    expect(after).not.toMatch(/export (?:interface|type) \w+_\d+\b/);
    expect(sdkOf(spec())).toBe(before);
  });

  it("names the declared error body, which is what ApiError.body can be cast to", () => {
    const files = filesOf(spec({ errors: true }));
    const sdk = tsSdkSource(files) ?? "";
    expect(sdk).toContain("export interface PaymentsListError402 {");
    expect(sdk).toContain("export type PaymentsListError = PaymentsListError402;");
    expect(sdk).toContain("@throws {ApiError} `body` is PaymentsListError");
    const py = pySdkSource(files) ?? "";
    expect(py).toContain("class PaymentsListError402(TypedDict):");
    expect(py).toContain("PaymentsListError = PaymentsListError402");
    expect(py.indexOf("class PaymentsListError402")).toBeLessThan(py.indexOf("PaymentsListError = "));
  });

  it("carries the spec's property prose onto the field, braces and all", () => {
    const sdk = sdkOf(spec({ described: true }));
    expect(sdk).toContain(`  /** ${PROSE} */`);
    // The brace inside the comment must not read as an open object.
    expect(sdk).toContain("export interface PaymentsListResponseDataItemAttributes {");
    expect(sdk).not.toMatch(/export type PaymentsListResponseDataItemAttributes = \{/);
  });

  it("retires the numeric suffix by naming after the namespace the caller types", () => {
    // Two writes in one shape pass resource, under two namespaces, both aliased create.
    // The old root was the resource name, so both wanted ModificationsCreateBody and the
    // second took ModificationsCreateBody_2. Which one took the suffix depended on emit
    // order, so adding an operation renamed an exported type.
    const write = (id: string) => ({
      tags: ["Modifications"],
      operationId: id,
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["reference"], properties: { reference: { type: "string" } } } } } },
      responses: { "200": jsonBody({ type: "object", properties: { status: { type: "string" } } }) },
    });
    const sdk = sdkOf(JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Modifications", version: "1" },
      paths: { "/cancels": { post: write("cancelAuthorisation") }, "/refunds": { post: write("refundPayment") } },
    }));
    expect(sdk).toContain("export interface CancelsCreateBody {");
    expect(sdk).toContain("export interface RefundsCreateBody {");
    expect(sdk).not.toMatch(/export (?:interface|type) \w+_\d+\b/);
  });

  it("names the same shapes in Python instead of returning an open dict", () => {
    const py = pySdkSource(filesOf(spec())) ?? "";
    expect(py).toContain("class PaymentsListResponse(TypedDict):");
    expect(py).toContain("class PaymentsListResponseDataItem(TypedDict):");
    expect(py).toContain("class PaymentsListResponseDataItemAttributes(TypedDict):");
    expect(py).toMatch(/def listPayments\([^)]*\) -> PaymentsListResponse:/);
    expect(py).not.toMatch(/-> dict\[str, object\]:/);
  });
});
