// Written for this test, in the shape of the bench fixtures harbor-indirect and harbor-node
// (bench/criteria/published-audit/fixtures/hand): a transport handed to each resource's constructor, a
// verb chosen by a ternary on the options, a base URL stripped of its trailing slash by a regular
// expression and parsed with new URL, and a body sent through JSON.stringify.
class Core {
  constructor(o) { this.o = o; }
  async request(method, path, opts = {}) {
    const url = new URL((this.o.baseUrl || "https://api.harbor.test").replace(/\/$/, "") + path);
    const r = await fetch(url, { method, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
    return r.json();
  }
  get(path, opts) { return this.request("GET", path, opts); }
  getAPIList(path, Page, opts = {}) { return this.request(opts.method ? opts.method.toUpperCase() : "GET", path, opts); }
}
class Page {}
class Customers {
  constructor(client) { this._client = client; }
  list() { return this._client.getAPIList("/v1/customers", Page); }
  retrieve(id) { return this._client.get(`/v1/customers/${encodeURIComponent(id)}`); }
  create(body) { return this._client.getAPIList("/v1/customers", Page, { method: "post", body: { name: body.name, email: body.email } }); }
}
class Base {
  constructor(client) { this.client = client; }
}
class Orders extends Base {
  list() { return this.client.getAPIList("/v1/orders", Page); }
}
class Harbor {
  constructor(o) {
    const client = new Core(o);
    this.customers = new Customers(client);
    this.orders = new Orders(client);
  }
}
module.exports = { Harbor };
