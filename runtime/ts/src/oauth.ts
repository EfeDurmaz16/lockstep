import type { KitConstants } from "./descriptor.ts";
import { ApiConnectionError, AuthenticationError, errorOfResponse, transportError } from "./errors.ts";

// OAuth client credentials (design 5.3): the token is fetched from the kit's token URL (relative to the
// base URL when it is relative), cached until 30 seconds before it expires, fetched by one request at a
// time however many calls wait for it, and dropped when a call that carried it gets a 401.

export type OAuthSettings = NonNullable<KitConstants["oauth"]>;

export interface OAuthToken {
  readonly accessToken: string;
  /** Epoch milliseconds after which the token is fetched again (expires_in minus 30 s). */
  readonly expiresAt: number;
}

const EARLY_MS = 30_000;

export class TokenSource {
  private cached: OAuthToken | undefined;
  private pending: Promise<OAuthToken> | undefined;
  private readonly constants: KitConstants;
  private readonly settings: OAuthSettings;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly baseUrl: () => string;
  private readonly send: (request: Request) => Promise<Response>;
  private readonly now: () => number;
  constructor(constants: KitConstants, settings: OAuthSettings, clientId: string, clientSecret: string, baseUrl: () => string, send: (request: Request) => Promise<Response>, now: () => number = Date.now) {
    this.constants = constants;
    this.settings = settings;
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.baseUrl = baseUrl;
    this.send = send;
    this.now = now;
  }

  /** A token that is valid now: the cached one, else one fetch shared by every caller waiting. */
  async token(signal?: AbortSignal): Promise<string> {
    const cached = this.cached;
    if (cached && cached.expiresAt > this.now()) return cached.accessToken;
    this.pending ??= this.fetch(signal).finally(() => {
      this.pending = undefined;
    });
    return (await this.pending).accessToken;
  }

  /** Forget a token the server refused, so the next call fetches a new one. */
  invalidate(): void {
    this.cached = undefined;
  }

  private async fetch(signal: AbortSignal | undefined): Promise<OAuthToken> {
    const root = this.baseUrl().replace(/\/+$/, "");
    const url = /^https?:\/\//i.test(this.settings.tokenUrl) ? this.settings.tokenUrl : `${root}${this.settings.tokenUrl.startsWith("/") ? "" : "/"}${this.settings.tokenUrl}`;
    const form = new URLSearchParams({ grant_type: "client_credentials", client_id: this.clientId, client_secret: this.clientSecret });
    if (this.settings.scopes.length) form.set("scope", this.settings.scopes.join(" "));
    const secrets = [this.clientSecret];
    let response: Response;
    try {
      response = await this.send(new Request(url, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: form.toString(),
        ...(signal ? { signal } : {}),
      }));
    } catch (cause) {
      throw transportError(ApiConnectionError, "the token request failed", cause, secrets);
    }
    const text = await response.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON: kept as text for the error */
    }
    if (!response.ok) throw errorOfResponse({ constants: this.constants, status: response.status, statusText: response.statusText, headers: response.headers, body, secrets });
    const record = body !== null && typeof body === "object" ? body as Record<string, unknown> : {};
    const accessToken = record.access_token;
    if (typeof accessToken !== "string" || !accessToken) {
      throw new AuthenticationError({ message: `${this.constants.product}: the token response has no access_token`, status: response.status });
    }
    const expiresIn = typeof record.expires_in === "number" ? record.expires_in : Number(record.expires_in);
    const expiresAt = Number.isFinite(expiresIn) ? this.now() + expiresIn * 1000 - EARLY_MS : Number.POSITIVE_INFINITY;
    this.cached = { accessToken, expiresAt };
    return this.cached;
  }
}
