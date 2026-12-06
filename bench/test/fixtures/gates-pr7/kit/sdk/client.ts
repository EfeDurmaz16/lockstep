import { WidgetsResource } from "./resources/widgets.js";

export class Fakeco {
  readonly widgets: WidgetsResource;
  constructor(readonly baseUrl: string) {
    this.widgets = new WidgetsResource(this);
  }
  async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await fetch(`${this.baseUrl}${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
    return response.json();
  }
}
