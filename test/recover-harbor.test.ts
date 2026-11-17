// The whole recovery loop on Harbor, against real HTTP: the published TypeScript
// client runs a customer-style test session through `lockstep record`, recover
// reads the HAR plus both published SDKs' source, and the draft goes through the
// compiler, the generator and both checks. The original spec is used only to grade.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HarborClient } from "../examples/harbor/clients/typescript/sdk.js";
import { startHarborServer } from "../examples/harbor/server.js";
import { runLocalCheck } from "../src/check.js";
import { generateSurfaces } from "../src/generate.js";
import type { ApiIR, Operation, Schema } from "../src/ir.js";
import { runOracleCheck } from "../src/oracle-check.js";
import { parseOpenApi } from "../src/parse.js";
import { recoverFrom } from "../src/recover/command.js";
import { startRecorder } from "../src/recover/proxy.js";
import type { RecoverReport } from "../src/recover/types.js";

const scratch = mkdtempSync(join(tmpdir(), "lockstep-recover-harbor-"));
let harbor: Awaited<ReturnType<typeof startHarborServer>>;
let report: RecoverReport;
let recovered: ApiIR;
let truth: ApiIR;
let har = "";

/** A customer's own test session: every published method, a refused call, a miss, pagination. */
async function customerSession(baseUrl: string, token: string): Promise<void> {
  const client = new HarborClient({ baseUrl, token });
  const anonymous = new HarborClient({ baseUrl });
  await client.getHealth();
  await anonymous.listCustomers().catch(() => undefined);
  await client.listCustomers();
  const grace = await client.createCustomer({ email: "grace@example.com", name: "Grace" });
  await client.createCustomer({ email: "linus@example.com", name: "Linus", phone: "555-0101" });
  for (const id of ["cus_1", "cus_2", grace.id]) await client.getCustomer(id);
  await client.getCustomer("cus_missing").catch(() => undefined);
  await client.updateCustomer("cus_2", { phone: null });
  await client.updateCustomer(grace.id, { name: "Grace Hopper", email: "grace@example.com" });
  let cursor: string | undefined;
  do {
    const page = await client.listOrders({ limit: 2, ...(cursor ? { cursor } : {}) });
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  for (const status of ["paid", "shipped"]) await client.listOrders({ status, limit: 5 });
  const order = await client.createOrder({ customer_id: "cus_1", status: "paid" });
  await client.createOrder({ customer_id: grace.id });
  for (const id of ["ord_3", "ord_4", order.id]) await client.getOrder(id);
  await client.addOrderItem(order.id, { sku: "sku_tea", quantity: 2 });
  await client.addOrderItem(order.id, { sku: "sku_cup", quantity: 1 });
  await client.listOrderItems(order.id);
  const shipment = await client.createShipment({ order_id: order.id, carrier: "ups" });
  await client.createShipment({ order_id: "ord_3", carrier: "usps" });
  await client.getShipment(shipment.id);
}

beforeAll(async () => {
  harbor = await startHarborServer(0);
  har = join(scratch, "traffic.har");
  const recorder = await startRecorder({ target: harbor.url, out: har });
  await customerSession(recorder.url, harbor.token);
  await recorder.close();
  report = await recoverFrom({ sdks: [`typescript=${resolve("examples/harbor/clients/typescript")}`, `python=${resolve("examples/harbor/clients/python")}`], har: [har], postman: [], docs: [], title: "Harbor" });
  const text = JSON.stringify(report.document);
  recovered = parseOpenApi(join(scratch, "openapi.json"), text);
  truth = parseOpenApi(resolve("examples/harbor/openapi.yaml"), readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
}, 60_000);

afterAll(async () => {
  await harbor.close();
  rmSync(scratch, { recursive: true, force: true });
});

const ops = (ir: ApiIR): Map<string, Operation> => new Map(ir.resources.flatMap((resource) => resource.operations).map((op) => [`${op.method} ${op.path.replace(/\{[^}]+\}/g, "{}")}`, op]));

function fields(ir: ApiIR, schema: Schema | undefined): Record<string, string> {
  let node = schema;
  if (node?.kind === "ref") node = ir.schemas[node.name];
  if (node?.kind === "array") node = node.items.kind === "ref" ? ir.schemas[node.items.name] : node.items;
  if (node?.kind !== "object") return {};
  return Object.fromEntries(Object.entries(node.properties).map(([name, child]) => {
    const resolved = child.kind === "ref" ? ir.schemas[child.name] ?? child : child;
    return [name, `${resolved.kind}${"nullable" in resolved && resolved.nullable ? "?" : ""}${resolved.kind === "string" && resolved.enum ? `[${[...resolved.enum].sort().join("|")}]` : ""}`];
  }));
}

describe("recover: Harbor round trip from recorded traffic", () => {
  it("records without the token and recovers every operation the session called", () => {
    expect(readFileSync(har, "utf8")).not.toContain(harbor.token);
    const truthOps = ops(truth);
    const gotOps = ops(recovered);
    expect([...gotOps.keys()].sort()).toEqual([...truthOps.keys()].sort());
    for (const [key, op] of truthOps) expect(gotOps.get(key)!.id, key).toBe(op.id);
  });

  it("matches the original spec's response fields, kinds, nullability and enums on every operation", () => {
    const truthOps = ops(truth);
    for (const [key, op] of ops(recovered)) {
      const expected = fields(truth, truthOps.get(key)!.success);
      const got = fields(recovered, op.success);
      expect(got, key).toEqual(expected);
      expect(op.successStatus, key).toBe(truthOps.get(key)!.successStatus);
    }
  });

  it("recovers auth: bearer everywhere, health public", () => {
    expect(recovered.auth).toBe("bearer");
    const health = ops(recovered).get("get /v1/health")!;
    expect(health.authRequirements).toEqual([]);
  });

  it("leaves out the Python client's /v1/shipment typo and reports it", () => {
    expect(ops(recovered).has("post /v1/shipment")).toBe(false);
    expect(report.review[0]).toMatchObject({ kind: "path-mismatch", severity: "high", title: "python calls POST /v1/shipment; the API answered POST /v1/shipments" });
  });

  it("generates a kit that passes check", async () => {
    const files = generateSurfaces(recovered, { sanitizeIds: true }).files;
    const result = await runLocalCheck(recovered, { limit: 20, files });
    expect(result.claims.filter((claim) => !claim.ok).map((claim) => `${claim.title}: ${claim.detail}`)).toEqual([]);
    expect(result.ok).toBe(true);
  }, 300_000);

  it("generated SDKs from the draft match the live Harbor server on every covered GET", async () => {
    const result = await runOracleCheck(recovered, harbor.url, { limit: 20, token: harbor.token });
    const sdkClaim = result.claims.find((claim) => claim.title.startsWith("generated SDKs match"))!;
    expect(sdkClaim.ok).toBe(true);
    expect(result.covered).toBeGreaterThanOrEqual(6);
  }, 300_000);
});
