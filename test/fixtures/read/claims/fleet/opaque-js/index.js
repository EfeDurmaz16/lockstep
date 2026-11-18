// Synthetic fixture (no third-party code): every URL is built from configuration pieces.
const ROUTES = require("./routes.json");
class Notes {
  constructor(o) {
    this.o = o;
  }
  async call(name, body) {
    const route = ROUTES[name];
    const r = await fetch(`${this.o.protocol}${this.o.host}${route.p}`, { method: route.m, body: body ? JSON.stringify(body) : undefined });
    return r.json();
  }
  list() {
    return this.call("a");
  }
  get(id) {
    return this.call("b", { id });
  }
  create(body) {
    return this.call("c", body);
  }
}
module.exports = { Notes };
