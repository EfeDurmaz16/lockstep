"use strict";
// A hand-written client for the Harbor reference API (examples/harbor/openapi.yaml), made up for tests.

class Customers {
  constructor(client) {
    this._client = client;
  }

  list() {
    return this._client._send("GET", "/v1/customers", undefined);
  }

  create(params) {
    return this._client._send("POST", "/v1/customers", { email: params.email, name: params.name });
  }

  retrieve(customerId) {
    return this._client._send("GET", `/v1/customers/${encodeURIComponent(customerId)}`, undefined);
  }

  update(customerId, params) {
    return this._client._send("PATCH", `/v1/customers/${encodeURIComponent(customerId)}`, { name: params.name });
  }
}

class Orders {
  constructor(client) {
    this._client = client;
  }

  list() {
    return this._client._send("GET", "/v1/orders", undefined);
  }

  create(params) {
    return this._client._send("POST", "/v1/orders", { customer_id: params.customerId });
  }

  retrieve(orderId) {
    return this._client._send("GET", `/v1/orders/${encodeURIComponent(orderId)}`, undefined);
  }
  // REVERT: listItems(orderId) sends GET /v1/orders/{id}/items
}

class Shipments {
  constructor(client) {
    this._client = client;
  }

  create(params) {
    return this._client._send("PUT", "/v1/shipments", { order_id: params.orderId }); // PLANT: the spec declares POST
  }

  retrieve(shipmentId) {
    return this._client._send("GET", `/v1/shipments/${encodeURIComponent(shipmentId)}`, undefined);
  }
}

class HarborClient {
  constructor(options) {
    this.baseUrl = (options.baseUrl || "https://api.harbor.example").replace(/\/$/, "");
    this.apiKey = options.apiKey;
    this.customers = new Customers(this);
    this.orders = new Orders(this);
    this.shipments = new Shipments(this);
  }

  async _send(method, path, body) {
    const headers = { authorization: `Bearer ${this.apiKey}`, accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${this.baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`harbor: HTTP ${response.status}`);
    return text ? JSON.parse(text) : undefined;
  }
}

module.exports = { HarborClient };
