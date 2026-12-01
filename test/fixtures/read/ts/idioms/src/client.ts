// @ts-nocheck: a frontend fixture, lowered as text and never compiled.
// Synthetic look-alike of the idioms of design step 4a.1, one method per idiom.
import { HttpMethod } from "./verbs.js";
import { createEmbedding, joinPath } from "./helpers.js";
import { Emails } from "./resources/emails.js";
import type { Transport } from "./transport.js";

export class Client {
  static readonly API_VERSION = "v2";
  readonly emails: Emails;
  private transport: Transport;
  baseUrl: string;
  retries = 2;

  constructor(apiKey?: string, options: { baseUrl?: string; timeout?: number } = {}) {
    this.baseUrl = options.baseUrl ?? "https://api.example.test";
    this.emails = new Emails(this);
  }

  get audiences() {
    return new Audiences(this);
  }

  /** Enum verb. */
  async getDomain(id: string) {
    return this.request(HttpMethod.GET, `/domains/${id}`);
  }

  /** Wrapper that adds a prefix built from a class constant; the verb is a default parameter. */
  async request(verb: string, path: string, body?: unknown, method = "GET") {
    return this.transport.send(verb ?? method, `/${Client.API_VERSION}` + path, body);
  }

  /** Base URL field. */
  async health() {
    return fetch(`${this.baseUrl}/health`, { method: "GET" });
  }

  /** Verb in an options callback that returns an object literal (openai getAPIList). */
  list(query?: object) {
    return this.getAPIList("/files", CursorPage<FileObject>, (opts) => ({ ...opts, query, method: "post" }));
  }

  /** Helper imported from another module. */
  embed(input: string) {
    return createEmbedding(this, { input });
  }

  /** Variadic path helper, with a spread argument. */
  folder(id: string, ...rest: string[]) {
    return this.request("GET", joinPath("folders", id, ...rest));
  }

  /** A reassigned parameter reads as a local; destructuring reads fields of the parameter. */
  async move({ from, to = "/archive" }: { from: string; to?: string }, path: string) {
    path = "/moves" + path;
    return this.request(HttpMethod.POST, path, { from, to });
  }

  private static build(name: string) {
    return `/static/${name}`;
  }

  #secret() {
    return this.transport.send("GET", "/secret");
  }
}
