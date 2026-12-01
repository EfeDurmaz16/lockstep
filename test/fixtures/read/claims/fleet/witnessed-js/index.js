// Synthetic fixture (no third-party code): archive goes through relay(), which no reader follows.
// No request is read for it, and the literal below names its path, so its absence is not proven.
const ARCHIVE_ROUTE = "notes/{id}/archive";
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
  history(id) {
    return this.http.get(`/notes/${id}/history`);
  }
  archive(id) {
    return this.http.relay(ARCHIVE_ROUTE.replace("{id}", id));
  }
}
module.exports = { Notes };
