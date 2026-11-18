// Bench fixture: one method sends a literal route; the other nine build theirs from a route table
// keyed at run time, which a static reader cannot follow. The reader reaches a small share.
const TABLE = require("./table.json");
class Harbor {
  constructor(o) { this.o = o; }
  async req(method, path, body) {
    const r = await fetch(this.o.baseUrl + path, { method, headers: { authorization: `Bearer ${this.o.apiKey}` }, body: body ? JSON.stringify(body) : undefined });
    return r.json();
  }
  async op(key, params = {}, body) {
    const [method, template] = TABLE[key];
    return this.req(method, template.replace(/\{(\w+)\}/g, (_, name) => encodeURIComponent(params[name])), body);
  }
  health() { return this.req("GET", "/v1/health"); }
  listCustomers() { return this.op("lc"); }
  createCustomer(body) { return this.op("cc", {}, body); }
  getCustomer(id) { return this.op("gc", { id }); }
  updateCustomer(id, body) { return this.op("uc", { id }, body); }
  listOrders() { return this.op("lo"); }
  createOrder(body) { return this.op("co", {}, body); }
  getOrder(id) { return this.op("go", { id }); }
  createShipment(body) { return this.op("cs", {}, body); }
  getShipment(id) { return this.op("gs", { id }); }
}
module.exports = { Harbor };
