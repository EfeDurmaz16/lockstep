import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runLocalCheck } from "../src/check.js";
import { validateValue } from "../src/legacy-emit/shared.js";
import { parseOpenApi } from "./helpers/compat.js";
import { listItemsPath } from "../src/schema.js";
import { startReferenceServer } from "../src/serve.js";
import { specWireFindings } from "../src/spec-wire.js";

const spec = readFileSync(resolve("test/fixtures/envelope-create.yaml"), "utf8");
const ir = parseOpenApi("envelope", spec);

describe("reference envelope", () => {
  it("finds a result array when the page is not items/data/results", () => {
    const page = ir.schemas.AccountPage;
    expect(page).toBeTruthy();
    expect(listItemsPath(page!, ir.schemas)).toBe("$.result");
  });

  it("returns a success-shaped payment envelope and amount object over HTTP", async () => {
    const server = await startReferenceServer(ir);
    try {
      const headers = { authorization: `Bearer ${server.token}`, "content-type": "application/json" };
      const created = await fetch(`${server.url}/v1/payments`, {
        method: "POST",
        headers,
        body: JSON.stringify({ source_id: "cnon:card", amount_money: { amount: 100, currency: "USD" } }),
      }).then((r) => r.json());
      expect(created).toEqual(
        expect.objectContaining({
          payment: expect.objectContaining({
            id: expect.any(String),
            risk_evaluation: expect.objectContaining({ status: expect.any(String) }),
          }),
        }),
      );
      expect(created).not.toHaveProperty("id");
      const paymentSchema = ir.resources.find((row) => row.name.includes("payment") && !row.name.includes("link"))
        ?.operations.find((op) => op.kind === "create")?.success;
      expect(paymentSchema).toBeTruthy();
      expect(() => validateValue(paymentSchema!, created)).not.toThrow();
      expect(specWireFindings(paymentSchema!, created, ir.schemas)).toEqual([]);

      const link = await fetch(`${server.url}/v1/payment-links`, {
        method: "POST",
        headers,
        body: JSON.stringify({ amount: "12.00" }),
      }).then((r) => r.json());
      expect((link as { amount: unknown }).amount).toEqual(expect.objectContaining({ currency: expect.any(String), value: expect.any(Number) }));
      const linkOp = ir.resources.flatMap((row) => row.operations).find((op) => op.id === "createPaymentLink");
      expect(linkOp).toBeTruthy();
      expect(() => validateValue(linkOp!.success, link)).not.toThrow();
      expect(specWireFindings(linkOp!.success, link, ir.schemas)).toEqual([]);

      const page = await fetch(`${server.url}/accounts`, { headers }).then((r) => r.json());
      expect(Array.isArray(page)).toBe(false);
      expect(page).toEqual(
        expect.objectContaining({
          result: expect.any(Array),
          success: expect.any(Boolean),
          errors: expect.any(Array),
          messages: expect.any(Array),
        }),
      );
      const listOp = ir.resources.flatMap((row) => row.operations).find((op) => op.id === "listAccounts");
      expect(specWireFindings(listOp!.success, page, ir.schemas)).toEqual([]);

      const user = await fetch(`${server.url}/user`, { headers }).then((r) => r.json());
      expect(user).toEqual(
        expect.objectContaining({
          success: expect.any(Boolean),
          errors: [],
          messages: expect.any(Array),
          result: expect.objectContaining({ id: expect.any(String) }),
        }),
      );
      const userOp = ir.resources.flatMap((row) => row.operations).find((op) => op.id === "getUser");
      expect(specWireFindings(userOp!.success, user, ir.schemas)).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("passes claim 1 through claim 4 on the envelope fixture", async () => {
    const report = await runLocalCheck(ir);
    expect(report.ok, report.lines.join("\n")).toBe(true);
    expect(report.claims.every((claim) => claim.ok)).toBe(true);
  }, 60_000);
});
