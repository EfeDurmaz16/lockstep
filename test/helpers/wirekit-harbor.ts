import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { generateSurfaces } from "../../src/generate.js";
import { parseOpenApi } from "../../src/parse.js";
import type { Script } from "../../src/wirekit/script.js";
import { writeGenerated } from "../../src/write.js";

/** The Harbor reference kit written to a temp directory, the way `lockstep generate` writes it. */
export function writeHarborKit(): { dir: string; cleanup: () => void } {
  const ir = parseOpenApi("examples/harbor/openapi.yaml", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
  const dir = mkdtempSync(join(tmpdir(), "wirekit-harbor-"));
  writeGenerated(dir, generateSurfaces(ir).files);
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export const GET_CUSTOMER = "GET /v1/customers/{id}";
export const CREATE_CUSTOMER = "POST /v1/customers";
export const LIST_ORDERS = "GET /v1/orders";

export const customer = { id: "cus_1", email: "ada@example.com", name: "Ada", phone: null, created_at: "2026-11-18T00:00:00Z" };
const order = (id: string) => ({ id, customer_id: "cus_1", status: "paid", total: 100, created_at: "2026-11-18T00:00:00Z" });

export const getCustomerScript: Script = {
  steps: [{ match: { method: "GET", path: "/v1/customers/cus_1" }, respond: [{ status: 200, body: { json: customer } }] }],
};

export const createCustomerScript: Script = {
  steps: [{ match: { method: "POST", path: "/v1/customers" }, respond: [{ status: 201, body: { json: { ...customer, id: "cus_2" } } }] }],
};

export const notFoundScript: Script = {
  steps: [{ match: { method: "GET", path: "/v1/customers/cus_404" }, respond: [{ status: 404, headers: { "x-request-id": "req_404" }, body: { json: { error: "no such customer" } } }] }],
};

/** Page one names cursor c2; page two ends the list. Three orders in all. */
export const twoPageScript: Script = {
  steps: [
    { id: "page-2", match: { method: "GET", path: "/v1/orders", query: { cursor: "^c2$" } }, respond: [{ status: 200, body: { json: { data: [order("ord_3")], next_cursor: null } } }] },
    { id: "page-1", match: { method: "GET", path: "/v1/orders" }, respond: [{ status: 200, body: { json: { data: [order("ord_1"), order("ord_2")], next_cursor: "c2" } } }] },
  ],
};

export const hangScript: Script = {
  steps: [{ match: { method: "GET", path: "/v1/customers/cus_1" }, fault: { kind: "hang", ms: 30_000 }, respond: [{ status: 200, body: { json: customer } }] }],
};
