import { describe, expect, it } from "vitest";
import { getPath, parseScenarioDoc, substitute } from "../src/scenario.js";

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
});
