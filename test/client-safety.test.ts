import { describe, expect, test } from "vitest";
import { nameInputs, planNames } from "../src/client/names/solve.js";
import { safetyOf, type SafetyConfig } from "../src/client/safety.js";
import { literalGraph, type LiteralOperation } from "./support/graph-literal.js";

const OPERATIONS: LiteralOperation[] = [
  { method: "get", path: "/payments", operationId: "listPayments" },
  { method: "post", path: "/refunds", operationId: "createRefund" },
  { method: "delete", path: "/refunds/{id}", operationId: "deleteRefund" },
  { method: "delete", path: "/widgets/{id}", operationId: "deleteWidget" },
  { method: "post", path: "/subscriptions/{id}/cancel", operationId: "cancelSubscription", kind: "action" },
  { method: "post", path: "/invoices/{id}/pay", operationId: "payInvoice", kind: "action" },
  { method: "post", path: "/orders/{id}/pay", operationId: "payOrder", kind: "action" },
  { method: "post", path: "/orders", operationId: "createOrder" },
  { method: "post", path: "/widgets", operationId: "createWidget" },
  { method: "post", path: "/keys/{id}/revoke", operationId: "revokeKey", kind: "action" },
  { method: "query", path: "/charges/search", operationId: "searchCharges", kind: "list" },
];

function classes(config?: SafetyConfig): Record<string, { class: string; reason: string }> {
  const graph = literalGraph({ operations: OPERATIONS });
  const plan = planNames(nameInputs(graph));
  const out: Record<string, { class: string; reason: string }> = {};
  for (const node of graph.operations.values()) out[node.operationId!.value] = safetyOf(node, plan.names.get(node.key)!, config);
  return out;
}

describe("safetyOf", () => {
  test("safe methods read; money outranks destructive; DELETE and destroying verbs are destructive; the rest writes", () => {
    const got = classes();
    expect(got.listPayments).toEqual({ class: "read", reason: "safe method" });
    expect(got.searchCharges).toEqual({ class: "read", reason: "safe method" });
    expect(got.createRefund).toMatchObject({ class: "money", reason: '"refunds" names money' });
    // A refund deleted is both; money is the stronger warning.
    expect(got.deleteRefund?.class).toBe("money");
    expect(got.deleteWidget).toEqual({ class: "destructive", reason: "DELETE method" });
    expect(got.cancelSubscription).toEqual({ class: "destructive", reason: 'the verb "cancel" is destructive' });
    expect(got.revokeKey?.class).toBe("destructive");
    expect(got.payInvoice).toEqual({ class: "money", reason: '"invoice" with "pay" names money' });
    expect(got.payOrder?.class).toBe("money");
    // An order alone moves no money; neither does a widget.
    expect(got.createOrder?.class).toBe("write");
    expect(got.createWidget?.class).toBe("write");
  });

  test("lockstep.yaml safety: wins, by operationId or by OperationKey", () => {
    const got = classes({ operations: { createWidget: "destructive", "GET /payments": "money" } });
    expect(got.createWidget).toEqual({ class: "destructive", reason: "config" });
    expect(got.listPayments).toEqual({ class: "money", reason: "config" });
    expect(got.deleteWidget?.class).toBe("destructive");
  });
});
