// Synthetic fixture (no third-party code): every route is a literal at the call.
class Notes {
  constructor(http) {
    this.http = http;
  }
  list() {
    return this.http.get("/notes");
  }
  create(body) {
    return this.http.post("/notes", body);
  }
  get(id) {
    return this.http.get(`/notes/${id}`);
  }
  update(id, body) {
    return this.http.put(`/notes/${id}`, body);
  }
  remove(id) {
    return this.http.delete(`/notes/${id}`);
  }
  archive(id) {
    return this.http.post(`/notes/${id}/archive`);
  }
  history(id) {
    return this.http.get(`/notes/${id}/history`);
  }
}
module.exports = { Notes };
