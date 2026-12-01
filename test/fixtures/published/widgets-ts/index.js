"use strict";
// A hand-written TypeScript SDK for widgets.yaml. Its planted difference: create sends "note": null
// when the caller gives no note, where the spec has no null for it.

class WidgetsError extends Error {
  constructor(status, body) {
    super(`widgets: HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

class Widgets {
  constructor(client) {
    this._client = client;
  }

  retrieve(widgetId) {
    return this._client._send("GET", `/widgets/${encodeURIComponent(widgetId)}`, undefined);
  }

  create(params) {
    return this._client._send("POST", "/widgets", { name: params.name, note: params.note === undefined ? null : params.note });
  }
}

class WidgetsClient {
  constructor(options) {
    this.baseUrl = options.baseUrl;
    this.token = options.token;
    this.widgets = new Widgets(this);
  }

  async _send(method, path, body) {
    const headers = { authorization: `Bearer ${this.token}`, accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${this.baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    const parsed = text ? JSON.parse(text) : undefined;
    if (!response.ok) throw new WidgetsError(response.status, parsed);
    return parsed;
  }
}

module.exports = { WidgetsClient, WidgetsError };
