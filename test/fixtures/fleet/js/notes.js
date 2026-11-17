"use strict";
// Plain CommonJS, prototype methods, fetch with a method option, and a verb-first request helper.
var BASE = "/v2";

function Notes(baseUrl, fetchImpl) {
  this.baseUrl = baseUrl;
  this.fetch = fetchImpl;
}

Notes.prototype._request = function (method, path, body) {
  return this.fetch(this.baseUrl + path, { method: method, body: JSON.stringify(body) });
};

Notes.prototype.list = function () {
  return this._request("GET", "/notes");
};

Notes.prototype.update = function (id, title) {
  return this._request("PUT", "/notes/" + encodeURIComponent(id), { title: title });
};

Notes.prototype.remove = function (id) {
  return this.fetch(`${this.baseUrl}/notes/${id}`, { method: "DELETE" });
};

Notes.prototype.archive = function (id) {
  return this.fetch(`${BASE}/notes/${id}/archive`, { method: "POST", body: JSON.stringify({ reason: "old" }) });
};

// Not HTTP: a Map lookup with a slash in the key must not become a route.
Notes.prototype.cached = function (cache) {
  return cache.get("notes/all");
};

module.exports = Notes;
