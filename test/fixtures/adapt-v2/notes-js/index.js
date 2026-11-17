class NotesClient {
  constructor(apiKey, baseUrl = "https://api.notes.test/v1") { this.apiKey = apiKey; this.baseUrl = baseUrl; }
  async _req(method, path, body) {
    const r = await fetch(this.baseUrl + path, { method, headers: { "X-Api-Key": this.apiKey, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return r.status === 204 ? undefined : r.json();
  }
  listNotes(params = {}) { const q = new URLSearchParams(params).toString(); return this._req("GET", `/notes?${q}`); }
  getNote(id) { return this._req("GET", `/notes/${id}`); }
  createNote(input) { return this._req("POST", "/notes", input); }
  updateNote(id, input) { return this._req("PUT", `/notes/${id}`, input); }
  removeNote(id) { return this._req("DELETE", `/notes/${id}`); }
  archiveNote(id) { return this._req("POST", `/notes/${id}/archive`); }
}
module.exports = { NotesClient };
