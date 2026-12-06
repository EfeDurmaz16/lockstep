// Tool text from the spec's own words (design-pr7 4.10, 5.7): the lead of the operation's description joins the
// summary, read on into the next prose paragraph, without saying "deprecated" twice and without dropping the approval
// note, all inside DESCRIPTION_MAX_CHARS. The body argument is advertised in place when its def is used once.
import { describe, expect, it } from "vitest";
import type { OperationRow, TypeRow } from "../src/kit-runtime/core/row.js";
import { typeLookup } from "../src/kit-runtime/core/shapes.js";
import { DESCRIPTION_MAX_CHARS, toolDescription } from "../src/kit-runtime/mcp/describe.js";
import { toolSchemas } from "../src/kit-runtime/mcp/tools.js";

function row(over: Partial<OperationRow>): OperationRow {
  return {
    key: "POST /certificates", method: "post", path: "/certificates", kind: "create",
    sdk: { descriptor: {} as OperationRow["sdk"]["descriptor"] }, inputs: [],
    response: { kind: "json" }, safety: { class: "write", reason: "", confirm: "none" },
    retry: { class: "never", statuses: [], respectRetryAfter: false }, idempotency: { mint: "never" }, auth: { required: true }, errors: [],
    cli: { path: ["certificates", "create"] }, mcp: { tool: "acme_certificates_create", title: "", toolset: "certificates" }, docs: { anchor: "", page: [] }, prose: {}, examples: [],
    ...over,
  };
}
const noTool = (): undefined => undefined;

describe("tool descriptions carry the spec's own description", () => {
  it("prints the lead of the description after the summary, read on into the next prose paragraph", () => {
    const text = toolDescription(row({ prose: {
      summary: "Create a Certificate",
      description: "Creates a new [Certificate](#tag/certificates).\n\nThe default type **uploaded** takes your existing `certificate` and `private_key` in PEM format.\n\n| type | meaning |\n|---|---|\n| managed | issued for you |",
      returns: "OK - the request has succeeded.",
    } }), noTool);
    expect(text).toBe("Create a Certificate. Creates a new Certificate. The default type uploaded takes your existing certificate and private_key in PEM format.");
  });

  it("says deprecated once when the lead already says it", () => {
    const text = toolDescription(row({ deprecated: {}, prose: { summary: "List Data Centers", description: "**Deprecated:** This endpoint will be removed after 01 October 2026.\n\nReturns all Data Centers." } }), noTool);
    expect(text.match(/deprecated/gi)).toHaveLength(1);
    expect(text).toContain("This endpoint will be removed after 01 October 2026.");
  });

  it("keeps the approval note and the length cap when the lead is long", () => {
    const long = "Moves the funds of the payment to the merchant account after the authorisation is checked again by the acquirer. ".repeat(6);
    const text = toolDescription(row({ safety: { class: "money", reason: "", confirm: "yes" }, prose: { summary: "Capture an authorised payment", description: long } }), noTool);
    expect(text.length).toBeLessThanOrEqual(DESCRIPTION_MAX_CHARS);
    expect(text).toContain("Moves the funds of the payment");
    expect(text.endsWith("Needs human approval for each call: it moves money.")).toBe(true);
  });
});

describe("the advertised body argument", () => {
  const item: TypeRow = { id: "c:Item", name: "Item", shape: { k: "object", extra: "closed", fields: [{ wire: "name", type: { scalar: { k: "string", maxLength: 64 } }, required: true, doc: "The item's name." }, { wire: "parent", type: { ref: "c:Item" } }] } };
  const note: TypeRow = { id: "c:Note", name: "Note", shape: { k: "object", extra: "closed", fields: [{ wire: "text", type: { scalar: { k: "string", minLength: 1 } }, required: true, doc: "The note." }] } };
  const create = (type: string): OperationRow => row({ body: { encoding: "json", required: true, type: { ref: type }, mode: "value" } });

  it("is written out in place when its def is used once, so a client that does not follow $ref sees its fields", () => {
    const schema = toolSchemas(create("c:Note"), typeLookup([note]), { maxAdvertisedChars: 8000 }).advertised as { properties: Record<string, { $ref?: string; properties?: Record<string, { minLength?: number; description?: string }> }>; $defs?: unknown };
    expect(schema.properties.body!.$ref).toBeUndefined();
    expect(schema.properties.body!.properties?.text).toMatchObject({ minLength: 1, description: "The note." });
    expect(schema.$defs).toBeUndefined();
  });

  it("stays a reference when its def is recursive", () => {
    const schema = toolSchemas(create("c:Item"), typeLookup([item]), { maxAdvertisedChars: 8000 }).advertised as { properties: Record<string, { $ref?: string }> };
    expect(schema.properties.body!.$ref).toMatch(/^#\/\$defs\//);
  });
});
