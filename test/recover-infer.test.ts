import { describe, expect, it } from "vitest";
import { observe, schemaFor, type Shape } from "../src/recover/infer.js";
import { TemplateSet, looksLikeId } from "../src/recover/template.js";

function shapeOf(values: unknown[]): Shape {
  let shape: Shape | undefined;
  for (const value of values) shape = observe(shape, value, "har:t");
  return shape!;
}

const response = { role: "response" as const };

describe("recover: schema inference from observed JSON", () => {
  it("requires a property only when every sample had it", () => {
    const schema = schemaFor(shapeOf([{ id: "a", note: "x" }, { id: "b" }]), response);
    expect(schema.required).toEqual(["id"]);
    const note = (schema.properties as Record<string, Record<string, unknown>>).note!;
    expect((note["x-lockstep-source"] as { note: string }).note).toBe("present in 1 of 2 samples");
  });

  it("does not require request fields on a single sample", () => {
    expect(schemaFor(shapeOf([{ title: "a" }]), { role: "request" }).required).toBeUndefined();
    expect(schemaFor(shapeOf([{ title: "a" }, { title: "b" }]), { role: "request" }).required).toEqual(["title"]);
  });

  it("marks a field nullable when null is seen beside a type", () => {
    const schema = schemaFor(shapeOf([{ phone: null }, { phone: "555" }]), response);
    expect((schema.properties as Record<string, Record<string, unknown>>).phone!.type).toEqual(["string", "null"]);
  });

  it("types nothing when only null was seen", () => {
    const phone = (schemaFor(shapeOf([{ phone: null }, { phone: null }]), response).properties as Record<string, Record<string, unknown>>).phone!;
    expect(phone.type).toBeUndefined();
    expect((phone["x-lockstep-source"] as { note: string; confidence: string })).toMatchObject({ note: "only null was observed, so the type is unknown", confidence: "low" });
  });

  it("closes an enum only with enough samples", () => {
    const few = schemaFor(shapeOf(["paid", "draft", "paid"]), response);
    expect(few.enum).toBeUndefined();
    const enough = schemaFor(shapeOf(["paid", "draft", "paid", "shipped", "draft", "paid"]), response);
    expect(enough.enum).toEqual(["draft", "paid", "shipped"]);
  });

  it("never closes ids or free-text fields into enums, however often they repeat", () => {
    const values = Array.from({ length: 12 }, (_, index) => ({ id: `cus_${index % 2}`, customer_id: `cus_${index % 3}`, tags: [index % 2 ? "work" : "home"], labels: index % 2 ? "urgent" : "later", status: index % 2 ? "a" : "b" }));
    const properties = schemaFor(shapeOf(values), response).properties as Record<string, Record<string, unknown>>;
    expect(properties.id!.enum).toBeUndefined();
    expect(properties.customer_id!.enum).toBeUndefined();
    expect((properties.tags!.items as Record<string, unknown>).enum).toBeUndefined();
    expect(properties.labels!.enum).toBeUndefined();
    expect(properties.status!.enum).toEqual(["a", "b"]);
  });

  it("reads a format only when every string matches it", () => {
    expect(schemaFor(shapeOf(["2026-08-20T12:00:00Z", "2026-08-21T12:00:00Z"]), response).format).toBe("date-time");
    expect(schemaFor(shapeOf(["2026-08-20T12:00:00Z", "soon"]), response).format).toBeUndefined();
  });

  it("merges integer and number into number, and other mixes into anyOf", () => {
    expect(schemaFor(shapeOf([1, 2.5]), response).type).toBe("number");
    const conflicts: string[] = [];
    const mixed = schemaFor(shapeOf([{ v: 1 }, { v: "one" }]), { role: "response", onConflict: (pointer) => conflicts.push(pointer) });
    expect((mixed.properties as Record<string, Record<string, unknown>>).v!.anyOf).toEqual([{ type: "integer" }, { type: "string" }]);
    expect(conflicts).toEqual(["$.v"]);
  });

  it("reads an object keyed by ids as a map", () => {
    const schema = schemaFor(shapeOf([{ "231": { q: "a" }, "232": { q: "b" } }]), response);
    expect(schema.properties).toBeUndefined();
    expect((schema.additionalProperties as Record<string, unknown>).type).toBe("object");
  });
});

describe("recover: path templating", () => {
  it("uses a template a source states, with its hole names", () => {
    const templates = new TemplateSet();
    templates.add("/v1/orders/{orderId}/items", 3);
    expect(templates.template("/v1/orders/ord_3/items", new Set()).path).toBe("/v1/orders/{orderId}/items");
  });

  it("turns id-shaped and body-observed segments into holes and leaves resource names alone", () => {
    const templates = new TemplateSet();
    const ids = new Set(["alpha"]);
    expect(templates.template("/v1/customers/cus_1", ids).path).toBe("/v1/customers/{id}");
    expect(templates.template("/v1/customers/alpha", ids).path).toBe("/v1/customers/{id}");
    expect(templates.template("/v1/customers", ids).path).toBe("/v1/customers");
    expect(templates.template("/v1/orders", ids).path).toBe("/v1/orders");
    expect(templates.template("/forms/231456/submissions/99", ids).path).toBe("/forms/{formId}/submissions/{submissionId}");
  });

  it("keeps version and date prefixes static", () => {
    expect(looksLikeId("v2")).toBe(false);
    expect(looksLikeId("2010-04-01")).toBe(false);
    expect(looksLikeId("sub_users")).toBe(false);
    expect(looksLikeId("cus_1")).toBe(true);
  });

  it("prefers the most specific stated template", () => {
    const templates = new TemplateSet();
    templates.add("/user/{id}", 3);
    templates.add("/user/forms", 3);
    expect(templates.template("/user/forms", new Set()).path).toBe("/user/forms");
  });
});
