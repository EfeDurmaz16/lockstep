// Bench fixture: a helper in another module sends the request for orders.create.
function createOrder(client, body) {
  return client.post("/v1/orders", { body });
}
module.exports = { createOrder };
