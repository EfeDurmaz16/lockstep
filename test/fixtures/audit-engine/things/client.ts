// A hand-written client of the Things API (test/fixtures/engine/things.yaml), in the shape an
// audit config names: a class built with { baseUrl, token }, one method per operation.
export const capabilities = { responseMap: "identity", bodyComplete: true };

export class ThingsClient {
  constructor(private readonly options: { baseUrl: string; token?: string }) {}

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.options.token) headers.authorization = `Bearer ${this.options.token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${this.options.baseUrl.replace(/\/$/, "")}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) throw Object.assign(new Error(`${method} ${path} failed: ${response.status}`), { status: response.status });
    return response.status === 204 ? undefined : response.json();
  }

  listThings() {
    return this.request("GET", "/things");
  }
  createThing(body: Record<string, unknown>) {
    return this.request("POST", "/things", body);
  }
  getThing(id: string) {
    return this.request("GET", `/things/${encodeURIComponent(id)}`);
  }
  deleteThing(id: string) {
    return this.request("DELETE", `/things/${encodeURIComponent(id)}`);
  }
}
