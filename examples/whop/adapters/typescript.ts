import { WhopClient } from "@whop/sdk";

/**
 * Thin adapter over @whop/sdk.
 * Fern 1.0.14 reads no environment variables. Lockstep passes auth explicitly.
 * Package 1.0.14 already compiles in this exact Api-Version-Date. The pin keeps HTTP
 * and both clients on one date when a later package moves that default.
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
