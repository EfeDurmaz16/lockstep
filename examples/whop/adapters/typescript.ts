import Whop from "@whop/sdk";

/**
 * Thin adapter over @whop/sdk.
 * Official constructor requires apiKey. Public GET /users/{id} accepts a dummy Bearer.
 * The package sends Api-Version-Date. Default pin is 2026-07-20.
 */
export class WhopPublished {
  private readonly client: Whop;

  constructor(options: { baseUrl: string; token?: string }) {
    this.client = new Whop({
      apiKey: options.token || "unused",
      baseURL: options.baseUrl,
      version: "2026-07-20",
    });
  }

  getUser(id: string) {
    return this.client.users.retrieve(String(id));
  }
}
