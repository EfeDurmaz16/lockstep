import { describe, expect, it } from "vitest";
import { captureValue, getPath, parseScenarioDoc, substitute } from "../src/scenario.js";

describe("scenario language", () => {
  it("parses yaml and substitutes captures", () => {
    const doc = parseScenarioDoc(`
scenarios:
  - name: get-after-create
    steps:
      - operation: createCustomer
        body: { email: a@example.com, name: Ada }
        capture: { customer_id: $.id }
      - operation: getCustomer
        args: { id: $customer_id }
`);
    expect(doc.scenarios[0]?.steps).toHaveLength(2);
    const bindings = { customer_id: "cus_1" };
    expect(substitute({ id: "$customer_id" }, bindings)).toEqual({ id: "cus_1" });
    expect(getPath({ id: "cus_9", email: "a@example.com" }, "$.id")).toBe("cus_9");
  });

  it("parses expect.status on a missing-id step", () => {
    const doc = parseScenarioDoc(`
scenarios:
  - name: missing
    steps:
      - operation: getCustomer
        args: { id: cus_missing }
        expect: { status: 404 }
`);
    expect(doc.scenarios[0]?.steps[0]?.expect?.status).toBe(404);
  });

  it("reads a list item field when the capture path assumed a bare array", () => {
    expect(captureValue({ results: [{ title: "Home" }] }, "$.0.title")).toBe("Home");
    expect(captureValue({ results: [{ title: "Home" }] }, "$.0.id")).toBeUndefined();
    expect(captureValue({ data: [{ id: "p1" }] }, "$.0.id")).toBe("p1");
  });
});
