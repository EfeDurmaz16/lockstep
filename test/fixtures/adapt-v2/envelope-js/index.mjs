// A resend-shaped SDK: new Notes(key, { baseUrl }), resources hung off the client, and every
// call resolves to { data, error, headers } instead of throwing.
class NotesResource {
  constructor(client) {
    this.client = client;
  }
  list(options = {}) {
    const query = new URLSearchParams(options).toString();
    return this.client.get(query ? `/notes?${query}` : "/notes");
  }
  get(id) {
    return this.client.get(`/notes/${id}`);
  }
  create(payload) {
    return this.client.post("/notes", payload);
  }
}

export class Notes {
  constructor(key, options = {}) {
    this.key = key;
    this.baseUrl = options.baseUrl ?? "https://api.notes.test/v1";
    this.notes = new NotesResource(this);
  }
  async fetchRequest(path, init) {
    const response = await fetch(`${this.baseUrl}${path}`, { ...init, headers: { "X-Api-Key": this.key, "content-type": "application/json" } });
    const text = await response.text();
    const body = text ? JSON.parse(text) : null;
    if (!response.ok) return { data: null, error: { statusCode: response.status, message: body?.message ?? response.statusText }, headers: {} };
    return { data: body, error: null, headers: {} };
  }
  get(path) {
    return this.fetchRequest(path, { method: "GET" });
  }
  post(path, body) {
    return this.fetchRequest(path, { method: "POST", body: JSON.stringify(body) });
  }
}
