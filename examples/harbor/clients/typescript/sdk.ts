export class HarborClient {
  constructor(private readonly options: { baseUrl: string; token?: string }) {}

  private async request(method: string, path: string, body?: unknown, query?: Record<string, string | number | boolean | undefined>, authenticated = true): Promise<any> {
    const root = this.options.baseUrl.replace(/\/$/, "");
    const url = new URL(root + (path.startsWith("/") ? path : `/${path}`));
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
    }
    const headers: Record<string, string> = { accept: "application/json" };
    if (authenticated && this.options.token) headers.authorization = `Bearer ${this.options.token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`${method} ${path} failed: ${response.status}`);
    if (response.status === 204) return {};
    return response.json();
  }

  async getHealth() {
    return this.request("GET", "/v1/health", undefined, undefined, false);
  }

  async listCustomers() {
    return this.request("GET", "/v1/customers");
  }

  async createCustomer(body: Record<string, unknown>) {
    return this.request("POST", "/v1/customers", body);
  }

  async getCustomer(id: string) {
    return this.request("GET", `/v1/customers/${encodeURIComponent(String(id))}`);
  }

  async updateCustomer(id: string, body: Record<string, unknown>) {
    return this.request("PATCH", `/v1/customers/${encodeURIComponent(String(id))}`, body);
  }

  async listOrders(query?: Record<string, string | number | boolean | undefined>) {
    return this.request("GET", "/v1/orders", undefined, query);
  }

  async createOrder(body: Record<string, unknown>) {
    return this.request("POST", "/v1/orders", body);
  }

  async getOrder(id: string) {
    return this.request("GET", `/v1/orders/${encodeURIComponent(String(id))}`);
  }

  async listOrderItems(id: string) {
    return this.request("GET", `/v1/orders/${encodeURIComponent(String(id))}/items`);
  }

  async addOrderItem(id: string, body: Record<string, unknown>) {
    return this.request("POST", `/v1/orders/${encodeURIComponent(String(id))}/items`, body);
  }

  async createShipment(body: Record<string, unknown>) {
    return this.request("POST", "/v1/shipments", body);
  }

  async getShipment(id: string) {
    return this.request("GET", `/v1/shipments/${encodeURIComponent(String(id))}`);
  }
}
