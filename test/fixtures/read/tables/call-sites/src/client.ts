// @ts-nocheck: a table-reader fixture, read as text and never compiled.
// Synthetic. Request options handed straight to a call are call sites for the evaluator, not table rows.
export class Users {
  list() { return this.request({ method: "GET", path: "/v1/users" }); }
  create(body) { return this.request({ method: "POST", path: "/v1/users", body }); }
  get(id) { return this.request({ method: "GET", path: `/v1/users/${id}` }); }
  update(id, body) { return this.request({ method: "PATCH", path: `/v1/users/${id}`, body }); }
  remove(id) { return this.request({ method: "DELETE", path: `/v1/users/${id}` }); }
  sessions() { return this.request({ method: "GET", path: "/v1/sessions" }); }
}
