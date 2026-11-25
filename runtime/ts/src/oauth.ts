import type { KitConstants } from "./descriptor.ts";

// OAuth client credentials: token fetch, expiry cache and single flight (design 5.3). R.1 fixes the
// module and its types; stage C.1 implements the flow. A kit without CONSTANTS.oauth never calls it.

export type OAuthSettings = NonNullable<KitConstants["oauth"]>;

export interface OAuthToken {
  readonly accessToken: string;
  /** Epoch milliseconds after which the token is fetched again (expires_in minus 30 s). */
  readonly expiresAt: number;
}
