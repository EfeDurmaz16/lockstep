export class HarborClient {
    options;
    constructor(options) {
        this.options = options;
    }
    async request(method, path, body, query) {
        const root = this.options.baseUrl.replace(/\/$/, "");
        const url = new URL(root + (path.startsWith("/") ? path : `/${path}`));
        if (query) {
            for (const [key, value] of Object.entries(query)) {
                if (value !== undefined)
                    url.searchParams.set(key, String(value));
            }
        }
        const headers = { accept: "application/json" };
        if (this.options.token)
            headers.authorization = `Bearer ${this.options.token}`;
        if (body !== undefined)
            headers["content-type"] = "application/json";
        const response = await fetch(url, {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        if (!response.ok)
            throw new Error(`${method} ${path} failed: ${response.status}`);
        if (response.status === 204)
            return {};
        return response.json();
    }
    async getHealth() {
        return this.request("GET", "/v1/health");
    }
    async listCustomers() {
        return this.request("GET", "/v1/customers");
    }
    async createCustomer(body) {
        return this.request("POST", "/v1/customers", body);
    }
    async getCustomer(id) {
        return this.request("GET", `/v1/customers/${encodeURIComponent(String(id))}`);
    }
    async updateCustomer(id, body) {
        return this.request("PATCH", `/v1/customers/${encodeURIComponent(String(id))}`, body);
    }
    async listOrders(query) {
        return this.request("GET", "/v1/orders", undefined, query);
    }
    async createOrder(body) {
        return this.request("POST", "/v1/orders", body);
    }
    async getOrder(id) {
        return this.request("GET", `/v1/orders/${encodeURIComponent(String(id))}`);
    }
    async listOrderItems(id) {
        return this.request("GET", `/v1/orders/${encodeURIComponent(String(id))}/items`);
    }
    async addOrderItem(id, body) {
        return this.request("POST", `/v1/orders/${encodeURIComponent(String(id))}/items`, body);
    }
    async createShipment(body) {
        return this.request("POST", "/v1/shipments", body);
    }
    async getShipment(id) {
        return this.request("GET", `/v1/shipments/${encodeURIComponent(String(id))}`);
    }
}
