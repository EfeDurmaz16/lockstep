// @ts-nocheck: a frontend fixture, lowered as text and never compiled.
// Synthetic. A resource class that keeps its client in a constructor parameter property.
import type { Client } from "../client.js";

export class Emails {
  constructor(private readonly client: Client) {}

  @Deprecated("use sendBatch")
  send(payload: object) {
    return this.client.request("POST", "/emails", payload);
  }

  sendBatch = async (payloads: object[]) => this.client.request("POST", "/emails/batch", payloads);
}
