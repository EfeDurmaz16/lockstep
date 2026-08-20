import { createServer, type IncomingMessage } from "node:http";

export const HARBOR_TOKEN = "harbor_test_key";
export const HARBOR_VERSION = "2026-08";

interface Customer {
  id: string;
  email: string;
  name: string;
  phone: string | null;
  created_at: string;
}

interface Order {
  id: string;
  customer_id: string;
  status: "draft" | "paid" | "shipped" | "cancelled";
  total: number;
  created_at: string;
}

interface LineItem {
  id: string;
  order_id: string;
  sku: string;
  quantity: number;
}

interface Shipment {
  id: string;
  order_id: string;
  carrier: string;
  tracking: string;
  created_at: string;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function now(): string {
  return "2026-08-20T12:00:00Z";
}

export async function startHarborServer(
  port = 0,
  options?: { seed?: boolean },
): Promise<{ url: string; token: string; close: () => Promise<void> }> {
  const customers = new Map<string, Customer>();
  const orders = new Map<string, Order>();
  const items = new Map<string, LineItem[]>();
  const shipments = new Map<string, Shipment>();
  let n = 0;
  const nextId = (prefix: string) => {
    n += 1;
    return `${prefix}_${n}`;
  };

  if (options?.seed !== false) {
    const ada: Customer = {
      id: "cus_1",
      email: "ada@example.com",
      name: "Ada",
      phone: null,
      created_at: now(),
    };
    const ben: Customer = {
      id: "cus_2",
      email: "ben@example.com",
      name: "Ben",
      phone: "555-0100",
      created_at: now(),
    };
    customers.set(ada.id, ada);
    customers.set(ben.id, ben);
    n = 2;
    const statuses: Order["status"][] = ["draft", "paid", "paid", "shipped", "cancelled"];
    for (const status of statuses) {
      const id = nextId("ord");
      orders.set(id, {
        id,
        customer_id: ada.id,
        status,
        total: 0,
        created_at: now(),
      });
      items.set(id, []);
    }
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const send = (status: number, body?: unknown) => {
      res.statusCode = status;
      res.setHeader("x-api-version", HARBOR_VERSION);
      if (body === undefined) {
        res.end();
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(body));
    };

    try {
      if (req.method === "GET" && url.pathname === "/v1/health") {
        return send(200, { ok: true, version: HARBOR_VERSION });
      }

      const auth = req.headers.authorization;
      if (auth !== `Bearer ${HARBOR_TOKEN}`) {
        return send(401, { error: "unauthorized" });
      }

      if (req.method === "GET" && url.pathname === "/v1/customers") {
        return send(200, [...customers.values()]);
      }
      if (req.method === "POST" && url.pathname === "/v1/customers") {
        const body = JSON.parse(await readBody(req)) as Partial<Customer>;
        if (!body.email || !body.name) return send(422, { error: "invalid" });
        const customer: Customer = {
          id: nextId("cus"),
          email: body.email,
          name: body.name,
          phone: body.phone ?? null,
          created_at: now(),
        };
        customers.set(customer.id, customer);
        return send(201, customer);
      }
      const customerMatch = url.pathname.match(/^\/v1\/customers\/([^/]+)$/);
      if (req.method === "GET" && customerMatch?.[1]) {
        const customer = customers.get(customerMatch[1]);
        return customer ? send(200, customer) : send(404, { error: "not_found" });
      }
      if (req.method === "PATCH" && customerMatch?.[1]) {
        const customer = customers.get(customerMatch[1]);
        if (!customer) return send(404, { error: "not_found" });
        const body = JSON.parse(await readBody(req)) as Partial<Customer>;
        const next: Customer = {
          ...customer,
          email: body.email ?? customer.email,
          name: body.name ?? customer.name,
          phone: body.phone === undefined ? customer.phone : body.phone,
        };
        customers.set(customer.id, next);
        return send(200, next);
      }

      if (req.method === "GET" && url.pathname === "/v1/orders") {
        const status = url.searchParams.get("status");
        const limit = Number(url.searchParams.get("limit") ?? 2);
        const offset = Number(url.searchParams.get("cursor") ?? 0);
        let rows = [...orders.values()];
        if (status) rows = rows.filter((order) => order.status === status);
        const slice = rows.slice(offset, offset + limit);
        const next = offset + limit < rows.length ? String(offset + limit) : null;
        return send(200, { data: slice, next_cursor: next });
      }
      if (req.method === "POST" && url.pathname === "/v1/orders") {
        const body = JSON.parse(await readBody(req)) as Partial<Order>;
        if (!body.customer_id || !customers.has(body.customer_id)) {
          return send(422, { error: "invalid" });
        }
        const order: Order = {
          id: nextId("ord"),
          customer_id: body.customer_id,
          status: body.status ?? "draft",
          total: 0,
          created_at: now(),
        };
        orders.set(order.id, order);
        items.set(order.id, []);
        return send(201, order);
      }
      const itemMatch = url.pathname.match(/^\/v1\/orders\/([^/]+)\/items$/);
      if (itemMatch?.[1]) {
        const order = orders.get(itemMatch[1]);
        if (!order) return send(404, { error: "not_found" });
        if (req.method === "GET") return send(200, items.get(order.id) ?? []);
        if (req.method === "POST") {
          const body = JSON.parse(await readBody(req)) as Partial<LineItem>;
          if (!body.sku || !body.quantity) return send(422, { error: "invalid" });
          const item: LineItem = {
            id: nextId("li"),
            order_id: order.id,
            sku: body.sku,
            quantity: body.quantity,
          };
          const list = items.get(order.id) ?? [];
          list.push(item);
          items.set(order.id, list);
          order.total += body.quantity;
          return send(201, item);
        }
      }
      const orderMatch = url.pathname.match(/^\/v1\/orders\/([^/]+)$/);
      if (req.method === "GET" && orderMatch?.[1]) {
        const order = orders.get(orderMatch[1]);
        return order ? send(200, order) : send(404, { error: "not_found" });
      }

      if (req.method === "POST" && url.pathname === "/v1/shipments") {
        const body = JSON.parse(await readBody(req)) as Partial<Shipment>;
        if (!body.order_id || !orders.has(body.order_id)) return send(422, { error: "invalid" });
        const shipment: Shipment = {
          id: nextId("shp"),
          order_id: body.order_id,
          carrier: body.carrier ?? "usps",
          tracking: `trk_${n}`,
          created_at: now(),
        };
        shipments.set(shipment.id, shipment);
        const order = orders.get(body.order_id);
        if (order) order.status = "shipped";
        return send(201, shipment);
      }
      const shipmentMatch = url.pathname.match(/^\/v1\/shipments\/([^/]+)$/);
      if (req.method === "GET" && shipmentMatch?.[1]) {
        const shipment = shipments.get(shipmentMatch[1]);
        return shipment ? send(200, shipment) : send(404, { error: "not_found" });
      }

      send(404, { error: "not_found" });
    } catch {
      send(500, { error: "server" });
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("harbor failed to bind");
  return {
    url: `http://127.0.0.1:${address.port}`,
    token: HARBOR_TOKEN,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
