"use strict";
// A Harbor client with its host written into the code and no base URL option, made up for tests.

const ORIGIN = "https://api.harbor.example";

class Shipments {
  constructor(client) {
    this._client = client;
  }

  create(params) {
    return this._client._send("PUT", "/v1/shipments", { order_id: params.orderId });
  }

  retrieve(shipmentId) {
    return this._client._send("GET", `/v1/shipments/${encodeURIComponent(shipmentId)}`, undefined);
  }
}

class HarborClient {
  constructor(apiKey) {
    this.apiKey = apiKey;
    this.shipments = new Shipments(this);
  }

  async _send(method, path, body) {
    const headers = { authorization: `Bearer ${this.apiKey}` };
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${ORIGIN}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return response.json();
  }
}

module.exports = { HarborClient };
