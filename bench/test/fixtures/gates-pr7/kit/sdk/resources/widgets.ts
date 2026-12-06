import type { Fakeco } from "../client.js";

export class WidgetsResource {
  constructor(private readonly client: Fakeco) {}
  list(params: { per_page?: number } = {}): Promise<unknown> {
    return this.client.request("GET", `/widgets?per_page=${params.per_page ?? 30}`);
  }
  async *paginate(params: { per_page?: number } = {}): AsyncGenerator<unknown> {
    for (let page = 1; page < 3; page += 1) yield await this.client.request("GET", `/widgets?page=${page}&per_page=${params.per_page ?? 30}`);
  }
  get(id: string): Promise<unknown> {
    return this.client.request("GET", `/widgets/${id}`);
  }
  refund(id: string, body: { amount: number }): Promise<unknown> {
    return this.client.request("POST", `/widgets/${id}/refunds`, body);
  }
  delete(id: string): Promise<unknown> {
    return this.client.request("DELETE", `/widgets/${id}`);
  }
}
