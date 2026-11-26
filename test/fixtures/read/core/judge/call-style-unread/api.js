// Synthetic. Most paths come from a builder in another module the reader does not follow.
const { buildPath } = require("./paths");
class Api {
  ping() { return this.client.get("/ping"); }
  customers(id) { return this.client.get(buildPath("customers", id)); }
  orders(id) { return this.client.get(buildPath("orders", id)); }
  refunds(id) { return this.client.post(buildPath("refunds", id)); }
}
module.exports = { Api };
