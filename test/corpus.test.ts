import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "./helpers/compat.js";

describe("real OpenAPI corpus", () => {
  it("parses PayPal Orders", () => {
    const file = "corpus/raw/paypal-orders.json";
    if (!existsSync(file)) return;
    const ir = parseOpenApi(file, readFileSync(file, "utf8"));
    expect(ir.source.operationCount).toBe(9);
    expect(ir.auth).toBe("bearer");
    expect(ir.resources.length).toBeGreaterThan(0);
  });

  it("parses Adyen Checkout 3.1", () => {
    const file = "corpus/raw/adyen-checkout.json";
    if (!existsSync(file)) return;
    const ir = parseOpenApi(file, readFileSync(file, "utf8"));
    expect(ir.source.operationCount).toBe(28);
    expect(ir.schemas.PaymentRequest || Object.keys(ir.schemas).length > 50).toBeTruthy();
  });
});
