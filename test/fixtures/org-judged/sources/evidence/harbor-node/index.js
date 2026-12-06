"use strict";
// A synthetic hand-written Node SDK for ../harbor.yaml, written for test/org-judged-sources-evidence.test.ts after
// test/fixtures/published/widgets-ts. Its planted difference: create sends "note": null when the caller gives no
// note, where the spec has no null for it.

class HarborError extends Error {
  constructor(status, body) {
    super(`harbor: HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

class Orders {
  constructor(client) {
    this._client = client;
  }

  retrieve(orderId) {
    return this._client._send("GET", `/orders/${encodeURIComponent(orderId)}`, undefined);
  }

  create(params) {
    return this._client._send("POST", "/orders", { customer_id: params.customer_id, note: params.note === undefined ? null : params.note });
  }
}

class HarborClient {
  constructor(options) {
    this.baseUrl = options.baseUrl;
    this.token = options.token;
    this.orders = new Orders(this);
  }

  async _send(method, path, body) {
    const headers = { authorization: `Bearer ${this.token}`, accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${this.baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    const parsed = text ? JSON.parse(text) : undefined;
    if (!response.ok) throw new HarborError(response.status, parsed);
    return parsed;
  }
}

module.exports = { HarborClient, HarborError };
