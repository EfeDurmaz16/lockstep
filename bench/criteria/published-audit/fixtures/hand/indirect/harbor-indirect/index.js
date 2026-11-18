// Bench fixture: two verbs a reader must follow: one in request options, one in a helper module.
const { Core } = require("./lib/core.js");
const { createOrder } = require("./lib/orders-helpers.js");
class Page {}
class Customers {
  constructor(client) { this._client = client; }
  list() { return this._client.getAPIList("/v1/customers", Page); }
  retrieve(id) { return this._client.get(`/v1/customers/${encodeURIComponent(id)}`); }
  create(body) { return this._client.getAPIList("/v1/customers", Page, { method: "post", body }); }
}
class Orders {
  constructor(client) { this._client = client; }
  list() { return this._client.getAPIList("/v1/orders", Page); }
  retrieve(id) { return this._client.get(`/v1/orders/${encodeURIComponent(id)}`); }
  create(body) { return createOrder(this._client, body); }
}
class Harbor {
  constructor(o) { const client = new Core(o); this.customers = new Customers(client); this.orders = new Orders(client); }
}
module.exports = { Harbor };
