// The wire behavior of the published resend npm SDK 6.38.1, reproduced with plain fetch
// so the corpus runs without installing it. Read from the package itself:
// - dist/index.mjs:1710-1712: every request carries Authorization, User-Agent
//   "resend-node:6.38.1" and Content-Type: application/json, GETs included.
// - dist/index.mjs:1685: `this.audiences = this.segments`, so audiences.list() sends
//   GET /segments and audiences.get(id) sends GET /segments/{id}.
// - Responses are { data, error }; the audit adapters unwrapped data.
// The method names match the hand-written adapters the 2026-11-17 audits used.

export class ResendPublished {
  private readonly baseUrl: string;
  private readonly token: string;

  constructor(options: { baseUrl: string; token?: string }) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.token = options.token ?? "re_missing";
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        "User-Agent": "resend-node:6.38.1",
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    const parsed = text ? JSON.parse(text) as unknown : null;
    if (!response.ok) {
      throw Object.assign(new Error(JSON.stringify(parsed)), { status: response.status });
    }
    return parsed;
  }

  emails_send(body: Record<string, unknown>) { return this.request("POST", "/emails", body); }
  emails_get(email_id: string) { return this.request("GET", `/emails/${encodeURIComponent(email_id)}`); }
  api_keys_list() { return this.request("GET", "/api-keys"); }
  domains_list() { return this.request("GET", "/domains"); }
  domains_get(domain_id: string) { return this.request("GET", `/domains/${encodeURIComponent(domain_id)}`); }
  // The real divergence: the SDK aliases audiences to segments.
  audiences_list() { return this.request("GET", "/segments"); }
  audiences_get(id: string) { return this.request("GET", `/segments/${encodeURIComponent(id)}`); }
  segments_list() { return this.request("GET", "/segments"); }
  segments_get(id: string) { return this.request("GET", `/segments/${encodeURIComponent(id)}`); }
  topics_list() { return this.request("GET", "/topics"); }
}
