import { WhopClient } from "@whop/sdk";

/**
 * Thin adapter over @whop/sdk.
 * Fern 1.0.14 reads no environment variables. Lockstep passes auth explicitly.
 * The package and HTTP oracle use the same Api-Version-Date pin.
 */
export class WhopPublished {
  private readonly client: WhopClient;

  constructor(options: { baseUrl: string; token?: string }) {
    this.client = new WhopClient({
      token: options.token,
      baseUrl: options.baseUrl,
      apiVersionDate: "2026-08-21-1",
    });
  }

  getUser(id: string): Promise<unknown> {
    return this.client.users.retrieve({ id: String(id) });
  }
}
