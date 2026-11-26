// Synthetic. Two requests in one region, read at the call.
class Orders {
  list() { return this.client.get("/v1/orders"); }
  create(body) { return this.client.post("/v1/orders", body); }
}
module.exports = { Orders };
