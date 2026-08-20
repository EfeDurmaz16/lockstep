// Thin adapter. Lockstep calls operation ids on this class.
// Wire each method to the customer's published npm package. Do not regenerate a replacement SDK.
// See examples/jikan for a finished published-client adapter.

export class CustomerClient {
  constructor(private readonly options: { baseUrl: string; token?: string }) {}

  async listThings(): Promise<unknown> {
    throw new Error(`wire listThings to the published TypeScript SDK for ${this.options.baseUrl}`);
  }
}
