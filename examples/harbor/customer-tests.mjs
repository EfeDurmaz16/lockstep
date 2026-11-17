// A stand-in for a customer's own integration tests against Harbor: plain
// fetch, no Lockstep, no spec. `lockstep record` runs it with HARBOR_BASE_URL
// pointing at the recording proxy. See docs/recover.md.
//
//   lockstep record --target http://127.0.0.1:8788 --env HARBOR_BASE_URL --out traffic.har \
//     -- node examples/harbor/customer-tests.mjs
import assert from "node:assert/strict";

const base = process.env.HARBOR_BASE_URL ?? "http://127.0.0.1:8788";
const token = process.env.HARBOR_TOKEN ?? "harbor_test_key";

async function call(method, path, { body, auth = true, expect = [200] } = {}) {
  const headers = { accept: "application/json" };
  if (auth) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  assert.ok(expect.includes(response.status), `${method} ${path}: expected ${expect.join(" or ")}, got ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}

let passed = 0;
async function test(name, run) {
  await run();
  passed += 1;
  process.stdout.write(`ok ${passed} ${name}\n`);
}

await test("health is public", async () => {
  const health = await call("GET", "/v1/health", { auth: false });
  assert.equal(health.ok, true);
});
await test("customers need a token", async () => {
  await call("GET", "/v1/customers", { auth: false, expect: [401] });
});
let created;
await test("customers: list, create, get, update", async () => {
  const list = await call("GET", "/v1/customers");
  assert.ok(list.length >= 2);
  created = await call("POST", "/v1/customers", { body: { email: "grace@example.com", name: "Grace" }, expect: [201] });
  await call("POST", "/v1/customers", { body: { email: "linus@example.com", name: "Linus", phone: "555-0101" }, expect: [201] });
  await call("POST", "/v1/customers", { body: { email: "margaret@example.com", name: "Margaret", phone: null }, expect: [201] });
  await call("POST", "/v1/customers", { body: { name: "No Email" }, expect: [422] });
  for (const id of ["cus_1", "cus_2", created.id]) await call("GET", `/v1/customers/${id}`);
  await call("GET", "/v1/customers/cus_404", { expect: [404] });
  await call("PATCH", "/v1/customers/cus_2", { body: { phone: null } });
  await call("PATCH", `/v1/customers/${created.id}`, { body: { name: "Grace Hopper" } });
  await call("GET", "/v1/customers");
});
const orderIds = [];
await test("orders: paginate and filter", async () => {
  let cursor;
  do {
    const page = await call("GET", `/v1/orders?limit=2${cursor ? `&cursor=${cursor}` : ""}`);
    for (const order of page.data) orderIds.push(order.id);
    cursor = page.next_cursor;
  } while (cursor);
  for (const status of ["paid", "shipped", "draft", "cancelled"]) await call("GET", `/v1/orders?status=${status}&limit=5`);
});
let order;
await test("orders: create, get, items", async () => {
  order = await call("POST", "/v1/orders", { body: { customer_id: "cus_1", status: "paid" }, expect: [201] });
  await call("POST", "/v1/orders", { body: { customer_id: created.id }, expect: [201] });
  await call("POST", "/v1/orders", { body: { customer_id: "cus_404" }, expect: [422] });
  for (const id of [...orderIds.slice(0, 3), order.id]) await call("GET", `/v1/orders/${id}`);
  await call("GET", `/v1/orders/${order.id}/items`);
  await call("POST", `/v1/orders/${order.id}/items`, { body: { sku: "sku_tea", quantity: 2 }, expect: [201] });
  await call("POST", `/v1/orders/${order.id}/items`, { body: { sku: "sku_cup", quantity: 1 }, expect: [201] });
  await call("GET", `/v1/orders/${order.id}/items`);
});
await test("shipments: create and get", async () => {
  const shipment = await call("POST", "/v1/shipments", { body: { order_id: order.id, carrier: "ups" }, expect: [201] });
  const second = await call("POST", "/v1/shipments", { body: { order_id: orderIds[0], carrier: "usps" }, expect: [201] });
  await call("GET", `/v1/shipments/${shipment.id}`);
  await call("GET", `/v1/shipments/${second.id}`);
  await call("GET", `/v1/orders/${order.id}`);
});
process.stdout.write(`${passed} tests passed\n`);
