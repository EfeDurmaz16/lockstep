// Builds every URL from configuration pieces a static reader cannot resolve.
const ROUTES = require("./routes.json");
class Harbor {
  constructor(o) { this.o = o; }
  async call(name, args = {}) {
    const route = ROUTES[name];
    const url = `${this.o.protocol}${this.o.host}${this.o.version}${route.p}`;
    const r = await fetch(url, { method: route.m, headers: { authorization: `Bearer ${this.o.apiKey}` }, body: args.body ? JSON.stringify(args.body) : undefined });
    return r.json();
  }
  listCustomers() { return this.call("a"); }
  getCustomer(id) { return this.call("b", { id }); }
  createCustomer(body) { return this.call("c", { body }); }
  listOrders() { return this.call("d"); }
}
module.exports = { Harbor };
