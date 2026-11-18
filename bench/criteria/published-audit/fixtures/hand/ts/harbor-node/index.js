// Hand-written Harbor SDK v2.3.1. Lags the spec: no shipments, no line items, PUT on update, page instead of cursor.
class Base {
  constructor(o) { this.o = o; }
  async req(method, path, body, query) {
    const url = new URL((this.o.baseUrl || "https://api.harbor.test").replace(/\/$/, "") + path);
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined) url.searchParams.set(k, String(v));
    const headers = { accept: "application/json", authorization: `Bearer ${this.o.apiKey}` };
    if (body !== undefined) headers["content-type"] = "application/json";
    const r = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!r.ok) throw Object.assign(new Error(`${method} ${path} ${r.status}`), { status: r.status });
    return r.status === 204 ? {} : r.json();
  }
}
class Customers extends Base {
  list() { return this.req("GET", "/v1/customers"); }
  retrieve(id) { return this.req("GET", `/v1/customers/${encodeURIComponent(id)}`); }
  create(p) { return this.req("POST", "/v1/customers", p); }
  update(id, p) { return this.req("PUT", `/v1/customers/${encodeURIComponent(id)}`, p); }
}
class Orders extends Base {
  list(p = {}) { return this.req("GET", "/v1/orders", undefined, { limit: p.limit, page: p.page ?? p.cursor, status: p.status }); }
  retrieve(id) { return this.req("GET", `/v1/orders/${encodeURIComponent(id)}`); }
  create(p) { return this.req("POST", "/v1/orders", p); }
}
class Harbor {
  constructor(o) { this.customers = new Customers(o); this.orders = new Orders(o); }
}
module.exports = { Harbor };
