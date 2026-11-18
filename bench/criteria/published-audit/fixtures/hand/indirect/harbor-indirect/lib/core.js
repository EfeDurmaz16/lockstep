// Bench fixture: the transport. getAPIList takes the verb in its options object (default GET).
class Core {
  constructor(o) { this.o = o; }
  async request(method, path, opts = {}) {
    const r = await fetch(this.o.baseUrl + path, { method, headers: { authorization: `Bearer ${this.o.apiKey}`, "content-type": "application/json" }, body: opts.body ? JSON.stringify(opts.body) : undefined });
    return r.json();
  }
  get(path, opts) { return this.request("GET", path, opts); }
  post(path, opts) { return this.request("POST", path, opts); }
  getAPIList(path, Page, opts = {}) { return this.request(opts.method ? opts.method.toUpperCase() : "GET", path, opts); }
}
module.exports = { Core };
