// Cross-resource traps from the adapt v2 review, in plain CommonJS.
class Http {
  constructor(baseUrl, token) { this.baseUrl = baseUrl; this.token = token; }
  async request(method, path, body) {
    const response = await fetch(this.baseUrl + path, { method, headers: { authorization: `Bearer ${this.token}` }, body: body ? JSON.stringify(body) : undefined });
    return response.json();
  }
}
class Attachments {
  constructor(http) { this.http = http; }
  // Hung at emails.attachments, but sends the email list route. Shares the word "email" with it.
  list() { return this.http.request("GET", "/emails"); }
}
class Emails {
  constructor(http) { this.http = http; this.attachments = new Attachments(http); }
  // Named get, but sends the attachments route.
  get(id) { return this.http.request("GET", `/emails/${id}/attachments`); }
}
class Orders {
  constructor(http) { this.http = http; }
  call(verb, id) { return this.http.request(verb, `/orders/${id}`); }
  // The verb is a literal one call away: this sends GET /orders/{id}.
  get(id) { return this.call("GET", id); }
}
class Invoices {
  constructor(http) { this.http = http; }
  // Built at run time: only the name can speak for these, and "get" never means DELETE.
  get(id) { const path = this.http.paths[id]; return this.http.request("GET", path); }
  void(id) { const path = this.http.paths[id]; return this.http.request("POST", path); }
}
class ContactSegments {
  constructor(http) { this.http = http; }
  // Serves GET /contacts/{id}/segments. Its words also fit GET /segments/{id}/contacts, a different operation.
  list(contactId) { return this.http.request("GET", `/contacts/${contactId}/segments`); }
}
class Contacts {
  constructor(http) { this.http = http; this.segments = new ContactSegments(http); }
}
class CrossClient {
  constructor(token, options = {}) {
    this.http = new Http(options.baseUrl ?? "https://api.cross.test", token);
    this.emails = new Emails(this.http);
    this.orders = new Orders(this.http);
    this.invoices = new Invoices(this.http);
    this.contacts = new Contacts(this.http);
  }
}
module.exports = { CrossClient };
