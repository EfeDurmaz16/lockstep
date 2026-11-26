import { contractTypeNames, pyProbe, tsMemberDoc, tsProbe, writeKit } from "./helpers/kit-probe.js";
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

/** The kit's TypeScript type names (surface-contract.json), which bind checks against what the kit declares. */
function tsNames(files: Record<string, string>): Set<string> {
  return contractTypeNames(files, "ts");
}

const PAYMENT_TYPES = ["PaymentsListResponse", "PaymentsListResponseDataItem", "PaymentsListResponseDataItemAttributes"];

// Design 6.8 class (b) throughout: type names through surface-contract.json and a consumer compiled against the
// kit, Python through importing the generated package. The flat `client.raw` alias the old assertions read is
// gone by design (CHANGELOG, PR 6 breaking changes).
describe("hoisted response types", () => {
  it("names the response and every shape under it instead of inlining one expression", () => {
    const files = filesOf(spec());
    for (const name of PAYMENT_TYPES) expect(tsNames(files)).toContain(name);
    const dir = writeKit(files, "named");
    expect(tsProbe(dir, `import { NamedTypesClient, type PaymentsListResponse, type PaymentsListResponseDataItem, type PaymentsListResponseDataItemAttributes } from "./sdk/index.ts";
const client = new NamedTypesClient({ apiKey: "k" });
type Returned = Awaited<ReturnType<typeof client.payments.list>>;
export const same: PaymentsListResponse = null as unknown as Returned;
export const back: Returned = same;
export const item: PaymentsListResponseDataItem = same.data[0]!;
export const attributes: PaymentsListResponseDataItemAttributes | undefined = item.attributes;
`)).toEqual([]);
  });

  it("keeps every property of a wide object rather than collapsing it to an open map", () => {
    const dir = writeKit(filesOf(spec({ properties: 60 })), "wide");
    expect(tsProbe(dir, `import type { PaymentsListResponseDataItemAttributes } from "./sdk/index.ts";
export const last: string | undefined = ({} as PaymentsListResponseDataItemAttributes).field_59;
// @ts-expect-error a closed set of properties, not an open map
export const missing = ({} as PaymentsListResponseDataItemAttributes).field_60;
`)).toEqual([]);
  });

  it("keeps typing past the depth the old cap cut off", () => {
    const leaf = "PaymentsListResponseDeep" + Array.from({ length: 12 }, (_, i) => `Level${12 - i}`).join("");
    const files = filesOf(spec({ depth: 12 }));
    expect(tsNames(files)).toContain(leaf);
    expect(tsProbe(writeKit(files, "deep"), `import type { ${leaf} } from "./sdk/index.ts";
export const leaf: string | undefined = ({} as ${leaf}).leaf;
`)).toEqual([]);
  });

  it("gives the same names when an unrelated operation is added, because names come from the path", () => {
    const before = tsNames(filesOf(spec()));
    const after = tsNames(filesOf(spec({ extraOp: true })));
    for (const name of PAYMENT_TYPES) {
      expect(before).toContain(name);
      expect(after).toContain(name);
    }
    // Every name the smaller kit exported is still exported, for TypeScript, Python and Go alike.
    for (const target of ["ts", "python", "go"] as const) {
      const smaller = contractTypeNames(filesOf(spec()), target);
      const larger = contractTypeNames(filesOf(spec({ extraOp: true })), target);
      for (const name of smaller) expect(larger, target).toContain(name);
    }
    expect([...after].filter((name) => /\d$/.test(name) && !/Error\d+$/.test(name))).toEqual([]);
    expect(tsNames(filesOf(spec()))).toEqual(before);
  });

  it("renames nothing when an added operation repeats a shape and sorts first", () => {
    // `/audits` sorts before `/payments` and returns the same shape, so it represents the group; the payments
    // names stay, declared as aliases of the audits ones, in every language.
    const payments = { get: { operationId: "listPayments", responses: { "200": jsonBody({ type: "object", properties: { total: { type: "integer" } } }) } } };
    const one = filesOf(JSON.stringify({ openapi: "3.0.3", info: { title: "Named Types", version: "1" }, paths: { "/payments": payments } }));
    const two = filesOf(JSON.stringify({ openapi: "3.0.3", info: { title: "Named Types", version: "1" }, paths: { "/audits": { get: { ...payments.get, operationId: "listAudits" } }, "/payments": payments } }));
    for (const target of ["ts", "python", "go"] as const) {
      const before = contractTypeNames(one, target);
      expect(before.size, target).toBeGreaterThan(0);
      for (const name of before) expect(contractTypeNames(two, target), target).toContain(name);
    }
    expect(tsProbe(writeKit(two, "repeat"), `import { NamedTypesClient, type AuditsListResponse, type PaymentsListResponse } from "./sdk/index.ts";
const client = new NamedTypesClient({ apiKey: "k" });
export const payments: PaymentsListResponse = null as unknown as Awaited<ReturnType<typeof client.payments.list>>;
export const audits: AuditsListResponse = payments;
`)).toEqual([]);
  });

  it("names the declared error body, which is what ApiError.body can be cast to", async () => {
    const files = filesOf(spec({ errors: true }));
    expect(tsNames(files)).toContain("PaymentsListError402");
    expect(contractTypeNames(files, "python")).toContain("PaymentsListError402Type");
    expect(contractTypeNames(files, "go")).toContain("PaymentsListError402");
    const dir = writeKit(files, "errors");
    expect(tsProbe(dir, `import { ApiError, type PaymentsListError402 } from "./sdk/index.ts";
export function codeOf(error: unknown): string | undefined {
  return ApiError.isInstance(error) ? (error.body as PaymentsListError402).code : undefined;
}
`)).toEqual([]);
    const fields = await pyProbe(dir, `import json
from named_types.types import PaymentsListError402Type
print(json.dumps(sorted(PaymentsListError402Type.model_fields)))
`);
    expect(fields).toEqual(["code", "retry_after"]);
  });

  it("carries the spec's property prose onto the field, braces and all", () => {
    const dir = writeKit(filesOf(spec({ described: true })), "prose");
    // The doc comment reaches the user as the quick-info a TypeScript editor shows.
    const probe = `import type { PaymentsListResponseDataItemAttributes } from "./sdk/index.ts";
export const value: PaymentsListResponseDataItemAttributes = { field_0: "x" };
`;
    expect(tsProbe(dir, probe)).toEqual([]);
    expect(tsMemberDoc(dir, "PaymentsListResponseDataItemAttributes", "field_0")).toBe(PROSE);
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
    const names = tsNames(filesOf(JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Modifications", version: "1" },
      paths: { "/cancels": { post: write("cancelAuthorisation") }, "/refunds": { post: write("refundPayment") } },
    })));
    expect(names).toContain("CancelsCreateBody");
    expect(names).toContain("RefundsCreateBody");
    expect([...names].filter((name) => /\d$/.test(name))).toEqual([]);
  });

  it("names the same shapes in Python instead of returning an open dict", async () => {
    const dir = writeKit(filesOf(spec()), "py");
    const seen = await pyProbe(dir, `import json, typing
from named_types import types
from named_types.resources.payments import PaymentsResource
returned = typing.get_type_hints(PaymentsResource.list)["return"]
names = ["PaymentsListResponseType", "PaymentsListResponseDataItemType", "PaymentsListResponseDataItemAttributesType"]
print(json.dumps({"returns": returned.__name__, "models": [getattr(types, name).__mro__[1].__name__ for name in names]}))
`);
    expect(seen).toEqual({ returns: "PaymentsListResponseType", models: ["BaseModel", "BaseModel", "BaseModel"] });
  });
});
