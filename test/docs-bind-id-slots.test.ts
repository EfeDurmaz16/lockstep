// A plain word where the site's own examples put ids names a route the spec lacks (Resend GET /segments/metrics
// against GET /segments/{id}): the binder binds nothing, so no response sample or query parameter is judged
// against the parameterized operation.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { idSlotsOf, operationFor, wordInIdSlot } from "../src/docs/bind.js";
import { matchRoute } from "../src/match/route.js";
import { loadSpecView } from "../src/read/spec-view.js";

const view = loadSpecView([join(import.meta.dirname, "fixtures", "docs", "model", "resend", "openapi.yaml")]);
const context = { table: view.table, basePaths: view.basePaths };

describe("id slots", () => {
  const idSlots = idSlotsOf([{ method: "GET", path: "/segments/78261eea-8f8b-4381-83c6-79fa7120f1cf" }, { method: "GET", path: "/segments/metrics" }], view.table);

  it("records a slot only from values that are not plain words", () => {
    expect([...idSlots]).toEqual(["/segments/{id} {id}"]);
  });

  it("a plain word in an id slot binds nothing; an id still binds", () => {
    expect(operationFor("GET", "/segments/metrics", undefined, { ...context, idSlots })).toBeUndefined();
    expect(operationFor("GET", "/segments/9b1c2d3e", undefined, { ...context, idSlots })).toBe("GET /segments/{id}");
    expect(wordInIdSlot(matchRoute(view.table, "GET", "/segments/metrics"), idSlots)).toEqual({ name: "id", value: "metrics" });
  });

  it("the parameter's own name in its place is a placeholder, not a route (Brevo /smtp/emails/uuid)", () => {
    const slots = new Set(["/smtp/emails/{uuid} {uuid}"]);
    const hit = (value: string) => ({ kind: "match" as const, value: undefined, template: "/smtp/emails/{uuid}", params: { uuid: value }, path: `/smtp/emails/${value}` });
    expect(wordInIdSlot(hit("uuid"), slots)).toBeUndefined();
    expect(wordInIdSlot(hit("statistics"), slots)).toEqual({ name: "uuid", value: "statistics" });
  });

  it("with no id seen in the slot, the word still binds as the spec routes it", () => {
    expect(operationFor("GET", "/segments/metrics", undefined, context)).toBe("GET /segments/{id}");
  });
});
