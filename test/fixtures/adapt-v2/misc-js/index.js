// Two traps for a name matcher, in plain CommonJS with no type declarations.
class Http {
  constructor(baseUrl, token) { this.baseUrl = baseUrl; this.token = token; }
  async request(method, path, body) {
    const response = await fetch(this.baseUrl + path, { method, headers: { authorization: `Bearer ${this.token}` }, body: body ? JSON.stringify(body) : undefined });
    return response.json();
  }
}
class Widgets {
  constructor(http) { this.http = http; }
  // Reads widgets, but its name says nothing about the path: a route match with no shared word.
  fetchAll() { return this.http.request("GET", "/gadgets"); }
  // The route is built at run time; only the name can speak for it.
  archive(id) { const path = this.http.paths[id]; return this.http.request("POST", path); }
}
class Reports {
  constructor(http) { this.http = http; }
  // Named like GET /widgets/{id}, but it sends GET /reports/{id}. Never map it by name.
  getWidget(id) { return this.http.request("GET", `/reports/${id}`); }
}
class MiscClient {
  constructor(token, options = {}) {
    this.http = new Http(options.baseUrl ?? "https://api.misc.test", token);
    this.widgets = new Widgets(this.http);
    this.reports = new Reports(this.http);
  }
}
module.exports = { MiscClient };
