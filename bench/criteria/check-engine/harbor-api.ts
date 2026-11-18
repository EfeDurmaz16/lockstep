// An independent Harbor API as a wirekit script: hand-written from examples/harbor/openapi.yaml,
// no Lockstep code, its own seed data (3 customers, 5 orders in cursor pages of 2, 1 line item,
// 1 shipment). Served by the kernel's recording server, so every request a command sends is
// recorded. Toggles plant one API drift each (the drift-matrix plants of the regrade, R1).
import type { Respond, Script, Step } from "../../../src/wirekit/index.js";

export const HARBOR_TOKEN = "bench-harbor-token";

/** The eight drift toggles of drift-matrix R1. */
export const API_TOGGLES = ["rename", "nullable", "extra", "type", "cursor", "removed", "auth", "status"] as const;
export type ApiToggle = (typeof API_TOGGLES)[number];

export interface HarborApiOptions {
  toggles?: readonly ApiToggle[];
  /** Routes answered 404 as if removed ("GET /v1/orders/{id}/items" style keys). */
  removeRoutes?: readonly string[];
  /** POST, PUT, PATCH and DELETE to this API answer this status (default: a 2xx created or updated record). */
  writeStatus?: number;
  /** A create requires this extra body field and answers 422 without it. */
  requireOnCreate?: string;
}

const NOW = "2026-11-17T00:00:00Z";
type Json = Record<string, unknown>;

function seed() {
  const customers: Json[] = [1, 2, 3].map((i) => ({ id: `cus_${i}`, email: `c${i}@example.com`, name: `Customer ${i}`, phone: null, created_at: NOW }));
  const orders: Json[] = [1, 2, 3, 4, 5].map((i) => ({ id: `ord_${i}`, customer_id: "cus_1", status: "paid", total: 100 * i, created_at: NOW }));
  const items: Json[] = [{ id: "li_1", order_id: "ord_1", sku: "SKU-1", quantity: 2 }];
  const shipments: Json[] = [{ id: "shp_1", order_id: "ord_1", carrier: "UPS", tracking: "1Z999", created_at: NOW }];
  return { customers, orders, items, shipments };
}

function drift(toggles: ReadonlySet<ApiToggle>) {
  const customer = (row: Json): Json => {
    const out = { ...row };
    if (toggles.has("nullable")) out.email = null;
    if (toggles.has("extra")) out.tier = "gold";
    return out;
  };
  const order = (row: Json): Json => {
    const out = { ...row };
    if (toggles.has("rename")) {
      out.state = out.status;
      delete out.status;
    }
    if (toggles.has("type")) out.total = `${String(out.total)}.00`;
    return out;
  };
  return { customer, order };
}

const json = (status: number, body: unknown): Respond => ({ status, headers: { "content-type": "application/json" }, body: { json: body } });
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const AUTH = { authorization: `^Bearer ${escape(HARBOR_TOKEN)}$` };

/** The script. Steps are ordered: authorized routes first, then a 401 for every unauthorized request. */
export function harborApiScript(options: HarborApiOptions = {}): Script {
  const toggles = new Set(options.toggles ?? []);
  const removed = new Set(options.removeRoutes ?? []);
  if (toggles.has("removed")) removed.add("GET /v1/orders/{id}/items");
  const { customers, orders, items, shipments } = seed();
  const { customer, order } = drift(toggles);
  const steps: Step[] = [];
  const add = (key: string, step: Omit<Step, "id">): void => {
    const [method] = key.split(" ");
    const match = { ...step.match, method: method! };
    if (removed.has(key)) steps.push({ id: `${key} (removed)`, match, respond: [json(404, { error: "not found" })] });
    else steps.push({ id: key, ...step, match });
  };

  // Public.
  if (toggles.has("auth")) steps.push({ id: "GET /v1/health (now needs auth)", match: { method: "GET", path: "/v1/health", header: AUTH }, respond: [json(200, { ok: true, version: "2026-08" })] });
  if (toggles.has("auth")) steps.push({ id: "GET /v1/health (401)", match: { method: "GET", path: "/v1/health" }, respond: [json(401, { error: "unauthorized" })] });
  else add("GET /v1/health", { match: { path: "/v1/health" }, respond: [json(200, { ok: true, version: "2026-08" })] });

  // Customers.
  add("GET /v1/customers", { match: { path: "/v1/customers", header: AUTH }, respond: [json(200, customers.map(customer))] });
  for (const row of customers) {
    add("GET /v1/customers/{id}", { match: { path: `/v1/customers/${String(row.id)}`, header: AUTH }, respond: [json(200, customer(row))] });
  }
  // The record a create returns (cus_101) reads back, though it is not in the list.
  add("GET /v1/customers/{id}", { match: { path: "/v1/customers/cus_101", header: AUTH }, respond: [json(200, { ...customer(customers[0]!), id: "cus_101" })] });
  add("GET /v1/customers/{id}", { match: { pathPattern: "^/v1/customers/[^/]+$", header: AUTH }, respond: [json(404, { error: "not found" })] });

  // Orders, in cursor pages of two.
  // A page asked for by cursor comes before the first page, which matches any GET /v1/orders.
  const pages = [orders.slice(0, 2), orders.slice(2, 4), orders.slice(4)];
  const pageSteps = pages.map((page, index) => {
    const next = index < pages.length - 1 ? String(page.at(-1)!.id) : null;
    const body: Json = { data: page.map(order), ...(toggles.has("cursor") ? {} : { next_cursor: next }) };
    const cursor = index === 0 ? undefined : String(pages[index - 1]!.at(-1)!.id);
    return { match: { path: "/v1/orders", header: AUTH, ...(cursor ? { query: { cursor: `^${cursor}$` } } : {}) }, respond: [json(200, body)] };
  });
  for (const step of [...pageSteps.slice(1), pageSteps[0]!]) add("GET /v1/orders", step);
  for (const row of orders) {
    const id = String(row.id);
    add("GET /v1/orders/{id}/items", { match: { path: `/v1/orders/${id}/items`, header: AUTH }, respond: [json(200, items.filter((item) => item.order_id === id))] });
    add("GET /v1/orders/{id}", { match: { path: `/v1/orders/${id}`, header: AUTH }, respond: [json(200, order(row))] });
  }
  add("GET /v1/orders/{id}", { match: { pathPattern: "^/v1/orders/[^/]+(/items)?$", header: AUTH }, respond: [json(404, { error: "not found" })] });

  // Shipments.
  for (const row of shipments) add("GET /v1/shipments/{id}", { match: { path: `/v1/shipments/${String(row.id)}`, header: AUTH }, respond: [json(200, row)] });
  add("GET /v1/shipments/{id}", { match: { pathPattern: "^/v1/shipments/[^/]+$", header: AUTH }, respond: [json(404, { error: "not found" })] });

  // Writes: a fixed created or updated record, recorded like everything else.
  const created = toggles.has("status") ? 200 : 201;
  const write = (key: string, path: string | { pathPattern: string }, status: number, body: Json): void => {
    const match = typeof path === "string" ? { path } : path;
    if (options.requireOnCreate && key.startsWith("POST")) {
      add(key, { match: { ...match, header: AUTH, bodyContains: `"${options.requireOnCreate}"` }, respond: [json(options.writeStatus ?? status, body)] });
      add(key, { match: { ...match, header: AUTH }, respond: [json(422, { error: `missing ${options.requireOnCreate}` })] });
      return;
    }
    add(key, { match: { ...match, header: AUTH }, respond: [json(options.writeStatus ?? status, body)] });
  };
  write("POST /v1/customers", "/v1/customers", created, { ...customer(customers[0]!), id: "cus_101" });
  write("PATCH /v1/customers/{id}", { pathPattern: "^/v1/customers/[^/]+$" }, 200, customer(customers[0]!));
  write("POST /v1/orders", "/v1/orders", created, { ...order(orders[0]!), id: "ord_101", status: toggles.has("rename") ? undefined : "draft" });
  write("POST /v1/orders/{id}/items", { pathPattern: "^/v1/orders/[^/]+/items$" }, created, { id: "li_101", order_id: "ord_1", sku: "SKU-2", quantity: 1 });
  write("POST /v1/shipments", "/v1/shipments", created, { id: "shp_101", order_id: "ord_1", carrier: "UPS", tracking: "TRK101", created_at: NOW });

  // Anything else: 404 with the token, 401 without it.
  steps.push({ id: "no route", match: { header: AUTH }, respond: [json(404, { error: "no route" })] });
  steps.push({ id: "unauthorized", match: {}, respond: [json(401, { error: "unauthorized" })] });
  return { name: `independent harbor${toggles.size ? ` (${[...toggles].join(",")})` : ""}`, steps };
}

/** Counts of requests by method, from recorded exchanges. */
export function methodCounts(methods: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const method of methods) out[method] = (out[method] ?? 0) + 1;
  return out;
}

export const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
