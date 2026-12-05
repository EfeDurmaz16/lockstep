/**
 * The MCP server's token check over HTTP (design-pr7 5.15). The server is an OAuth resource server: it checks a
 * bearer token minted by an authorization server the operator named, and it never forwards that token upstream.
 * The upstream API is always called with the server's own credential.
 *
 * Two ways to check a token:
 * - introspection (RFC 7662) when `introspection` is configured: a form POST with the server's client credentials;
 * - otherwise a JWT signed with RS256, ES256 or EdDSA, checked with WebCrypto against the issuer's JWKS. `none`
 *   and every HS* algorithm are refused, so a shared secret can never verify a token.
 *
 * Every path fails closed: a token that cannot be checked is a 401, never a pass. Descriptions never repeat any
 * part of the token.
 *
 * Runs inside the customer's process. It imports Node built-ins and the kit runtime only, reads no process.env
 * (the caller passes env values in) and gets fetch and the clock injected.
 */
import { webcrypto } from "node:crypto";
import type { OperationRow } from "../core/row.js";
import { isPlainObject as isRecord } from "../core/shapes.js";

export interface IntrospectionConfig {
  readonly url: string;
  /** The env var that holds the server's client id at the introspection endpoint. */
  readonly clientIdEnv: string;
  /** The env var that holds the matching client secret. */
  readonly clientSecretEnv: string;
}

export interface AuthorizationConfig {
  /** The issuers whose tokens this server accepts, compared as exact strings with the token's `iss`. */
  readonly servers: readonly string[];
  /** Scopes every call needs. */
  readonly scopes?: readonly string[];
  /** The `aud` a token must carry. Default: the server's public URL. */
  readonly audience?: string;
  readonly introspection?: IntrospectionConfig;
}

export interface VerifiedToken {
  readonly subject?: string;
  readonly clientId?: string;
  readonly scopes: readonly string[];
  readonly issuer: string;
  /** Seconds since the epoch, as the token states it. */
  readonly expiresAt?: number;
}

export type TokenFailure =
  | { readonly status: 401; readonly error: "invalid_token"; readonly description: string }
  | { readonly status: 403; readonly error: "insufficient_scope"; readonly missing: readonly string[]; readonly scope: string };

export interface TokenVerifier {
  /** Checks one bearer token: the credential alone, without the "Bearer " prefix (see bearerOf). */
  verify(token: string): Promise<VerifiedToken | TokenFailure>;
  /** The WWW-Authenticate value for a failure, or for a request that carried no token when failure is undefined. */
  challenge(failure: TokenFailure | undefined, resourceMetadataUrl: string): string;
}

export interface VerifierDeps {
  readonly fetch: typeof fetch;
  /** Milliseconds since the epoch. */
  now(): number;
  /** Env values, read for the introspection client credentials only. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** The server's public URL: the audience when config.audience is unset. */
  readonly publicUrl?: string;
}

export const ALLOWED_ALGS = ["RS256", "ES256", "EdDSA"] as const;
type Alg = (typeof ALLOWED_ALGS)[number];

/** Keys are kept this long before the issuer is asked again. */
export const KEY_TTL_MS = 10 * 60_000;
/** An unknown kid refetches the JWKS at most this often. */
export const UNKNOWN_KID_REFETCH_MS = 60_000;
/** After a failed fetch, requests fail without asking again for this long. */
export const FAILURE_BACKOFF_MS = 10_000;
export const CLOCK_SKEW_S = 60;
const FETCH_TIMEOUT_MS = 5_000;
const MAX_BODY_BYTES = 512 * 1024;
const MAX_TOKEN_CHARS = 16 * 1024;
const MAX_KEYS = 64;
const MIN_RSA_BITS = 2048;
const ACCEPTED_TYP = new Set(["jwt", "at+jwt", "application/at+jwt"]);

const B64URL = /^[A-Za-z0-9_-]*$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;

/** True for an https URL, or an http URL on a loopback host (local development and tests). */
export function isAllowedUrl(text: string): boolean {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]");
}

/** RFC 9728 3.1: the well-known path goes between the host and the resource's path. */
export function resourceMetadataUrl(publicUrl: string): string {
  const url = new URL(publicUrl);
  const path = url.pathname === "/" ? "" : url.pathname.replace(/\/$/, "");
  return `${url.origin}/.well-known/oauth-protected-resource${path}`;
}

/** The token in an Authorization header value, or undefined when the header is not a single bearer token. */
export function bearerOf(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const match = /^Bearer +([A-Za-z0-9\-._~+/]+=*) *$/i.exec(header);
  return match?.[1];
}

/**
 * The scope sets a call may hold, one per alternative: the baseline plus that alternative's scopes. An operation with
 * no scopes needs the baseline only.
 */
export function requiredScopes(row: Pick<OperationRow, "auth">, baseline: readonly string[]): string[][] {
  const alternatives = row.auth.scopes ?? [];
  if (!alternatives.length) return [unique(baseline)];
  return alternatives.map((alternative) => unique([...baseline, ...alternative]));
}

/**
 * The scope check for one call. A token that satisfies no alternative fails with 403 insufficient_scope naming the
 * scopes missing from the closest alternative; the challenge's scope lists that alternative plus what the token
 * holds, so a client that asks again does not lose what it had.
 */
export function checkScopes(token: VerifiedToken, need: readonly (readonly string[])[]): VerifiedToken | TokenFailure {
  if (!need.length) return token;
  const held = new Set(token.scopes);
  let best: { alternative: readonly string[]; missing: string[] } | undefined;
  for (const alternative of need) {
    const missing = alternative.filter((scope) => !held.has(scope));
    if (!missing.length) return token;
    if (!best || missing.length < best.missing.length) best = { alternative, missing };
  }
  const chosen = best ?? { alternative: [], missing: [] };
  const scope = unique([...chosen.alternative, ...token.scopes]).filter(isScopeToken).join(" ");
  return { status: 403, error: "insufficient_scope", missing: chosen.missing, scope };
}

export function isTokenFailure(value: VerifiedToken | TokenFailure): value is TokenFailure {
  return "status" in value;
}

/** RFC 9728 protected resource metadata, served at resourceMetadataUrl(publicUrl). */
export function protectedResourceMetadata(
  config: AuthorizationConfig,
  publicUrl: string,
  options: { readonly scopes?: readonly string[]; readonly name?: string } = {},
): Record<string, unknown> {
  const scopes = unique([...(config.scopes ?? []), ...(options.scopes ?? [])]);
  return {
    resource: publicUrl,
    ...(options.name ? { resource_name: options.name } : {}),
    authorization_servers: [...config.servers],
    ...(scopes.length ? { scopes_supported: scopes } : {}),
    bearer_methods_supported: ["header"],
  };
}

/**
 * Builds the verifier. Throws at start, before any request, when the config cannot be checked safely: no issuer, an
 * issuer or introspection URL that is not https (or loopback http), no audience, or introspection credentials missing
 * from env.
 */
export function createTokenVerifier(config: AuthorizationConfig, deps: VerifierDeps): TokenVerifier {
  if (!config.servers.length) throw new Error("authorization: at least one issuer is required");
  for (const server of config.servers) {
    if (!isAllowedUrl(server)) throw new Error(`authorization: issuer ${server} must be an https URL`);
  }
  const audience: string = config.audience ?? deps.publicUrl ?? "";
  if (!audience) throw new Error("authorization: an audience or the server's public URL is required");
  const baseline = unique(config.scopes ?? []);
  const issuers = new Set(config.servers);
  let introspect: ((token: string) => Promise<VerifiedToken | TokenFailure>) | undefined;
  if (config.introspection) {
    const { url, clientIdEnv, clientSecretEnv } = config.introspection;
    if (!isAllowedUrl(url)) throw new Error(`authorization: introspection URL ${url} must be an https URL`);
    for (const name of [clientIdEnv, clientSecretEnv]) {
      if (!ENV_NAME.test(name)) throw new Error(`authorization: ${name} is not an env var name`);
    }
    const clientId = deps.env?.[clientIdEnv];
    const clientSecret = deps.env?.[clientSecretEnv];
    if (!clientId || !clientSecret) throw new Error(`authorization: introspection needs ${clientIdEnv} and ${clientSecretEnv} set`);
    const basic = Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString("base64");
    introspect = (token) => introspectToken(token, { url, basic, audience, issuers, servers: config.servers, deps });
  }
  const keys = new KeyStore(deps);

  async function verify(token: string): Promise<VerifiedToken | TokenFailure> {
    try {
      if (!token || token.length > MAX_TOKEN_CHARS) return invalid("the token is malformed");
      return introspect ? await introspect(token) : await verifyJwt(token, { audience, issuers, keys, deps });
    } catch {
      return invalid("the token could not be verified");
    }
  }

  function challenge(failure: TokenFailure | undefined, metadataUrl: string): string {
    const params: string[] = [];
    if (failure?.status === 403) {
      params.push(`error="insufficient_scope"`, `scope="${quoted(failure.scope)}"`);
    } else {
      if (failure) params.push(`error="invalid_token"`);
      const scope = baseline.filter(isScopeToken).join(" ");
      if (scope) params.push(`scope="${quoted(scope)}"`);
    }
    params.push(`resource_metadata="${quoted(metadataUrl)}"`);
    if (failure?.status === 401) params.push(`error_description="${quoted(failure.description)}"`);
    if (failure?.status === 403) params.push(`error_description="${quoted(`missing scope: ${failure.missing.join(" ")}`)}"`);
    return `Bearer ${params.join(", ")}`;
  }

  return { verify, challenge };
}

interface CheckContext {
  readonly audience: string;
  readonly issuers: ReadonlySet<string>;
  readonly keys: KeyStore;
  readonly deps: VerifierDeps;
}

async function verifyJwt(token: string, ctx: CheckContext): Promise<VerifiedToken | TokenFailure> {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts.every((part) => B64URL.test(part))) return invalid("the token is malformed");
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = jsonPart(headerPart);
  const payload = jsonPart(payloadPart);
  if (!header || !payload) return invalid("the token is malformed");
  const alg = header.alg;
  if (typeof alg !== "string" || !(ALLOWED_ALGS as readonly string[]).includes(alg)) return invalid("the token's algorithm is not accepted");
  if (header.crit !== undefined) return invalid("the token has critical header parameters");
  if (header.typ !== undefined && (typeof header.typ !== "string" || !ACCEPTED_TYP.has(header.typ.toLowerCase()))) {
    return invalid("the token is not an access token");
  }
  const kid = header.kid;
  if (kid !== undefined && typeof kid !== "string") return invalid("the token is malformed");
  const iss = payload.iss;
  if (typeof iss !== "string" || !ctx.issuers.has(iss)) return invalid("the token's issuer is not accepted");
  const signature = Buffer.from(signaturePart, "base64url");
  const signed = Buffer.from(`${headerPart}.${payloadPart}`, "ascii");
  const candidates = await ctx.keys.keysFor(iss, kid, alg as Alg);
  if (!candidates.length) return invalid("no key of the issuer matches the token");
  let valid = false;
  for (const key of candidates) {
    if (await verifySignature(alg as Alg, key, signature, signed)) {
      valid = true;
      break;
    }
  }
  if (!valid) return invalid("the token's signature is not valid");
  const claims = checkClaims(payload, ctx.audience, ctx.deps.now(), true);
  if (claims) return claims;
  return {
    issuer: iss,
    scopes: scopesOf(payload),
    ...(typeof payload.sub === "string" ? { subject: payload.sub } : {}),
    ...(clientIdOf(payload) ? { clientId: clientIdOf(payload) } : {}),
    ...(typeof payload.exp === "number" ? { expiresAt: payload.exp } : {}),
  };
}

async function introspectToken(
  token: string,
  ctx: { url: string; basic: string; audience: string; issuers: ReadonlySet<string>; servers: readonly string[]; deps: VerifierDeps },
): Promise<VerifiedToken | TokenFailure> {
  const response = await ctx.deps.fetch(ctx.url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: {
      authorization: `Basic ${ctx.basic}`,
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: new URLSearchParams({ token, token_type_hint: "access_token" }).toString(),
  });
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    return invalid("the token could not be checked");
  }
  const body = jsonObject(await readCapped(response));
  if (!body) return invalid("the token could not be checked");
  if (body.active !== true) return invalid("the token is not active");
  if (body.iss !== undefined && (typeof body.iss !== "string" || !ctx.issuers.has(body.iss))) return invalid("the token's issuer is not accepted");
  const claims = checkClaims(body, ctx.audience, ctx.deps.now(), false);
  if (claims) return claims;
  return {
    issuer: typeof body.iss === "string" ? body.iss : (ctx.servers[0] as string),
    scopes: scopesOf(body),
    ...(typeof body.sub === "string" ? { subject: body.sub } : {}),
    ...(clientIdOf(body) ? { clientId: clientIdOf(body) } : {}),
    ...(typeof body.exp === "number" ? { expiresAt: body.exp } : {}),
  };
}

/** exp (required for a JWT, checked when present otherwise), nbf and aud. Returns the failure, or undefined. */
function checkClaims(claims: Record<string, unknown>, audience: string, nowMs: number, expRequired: boolean): TokenFailure | undefined {
  const now = Math.floor(nowMs / 1000);
  const { exp, nbf } = claims;
  if (exp === undefined ? expRequired : typeof exp !== "number" || !Number.isFinite(exp)) return invalid("the token has no valid expiry");
  if (typeof exp === "number" && now >= exp + CLOCK_SKEW_S) return invalid("the token has expired");
  if (nbf !== undefined && (typeof nbf !== "number" || !Number.isFinite(nbf))) return invalid("the token is malformed");
  if (typeof nbf === "number" && now + CLOCK_SKEW_S < nbf) return invalid("the token is not valid yet");
  const audiences = typeof claims.aud === "string" ? [claims.aud] : Array.isArray(claims.aud) ? claims.aud : [];
  const want = sameResource(audience);
  if (!audiences.some((aud) => typeof aud === "string" && sameResource(aud) === want)) return invalid("the token is not meant for this server");
  return undefined;
}

function sameResource(text: string): string {
  return text.endsWith("/") ? text.slice(0, -1) : text;
}

function scopesOf(claims: Record<string, unknown>): string[] {
  if (typeof claims.scope === "string") return unique(claims.scope.split(" ").filter(Boolean));
  if (Array.isArray(claims.scp)) return unique(claims.scp.filter((scope): scope is string => typeof scope === "string" && scope.length > 0));
  if (typeof claims.scp === "string") return unique(claims.scp.split(" ").filter(Boolean));
  return [];
}

function clientIdOf(claims: Record<string, unknown>): string | undefined {
  if (typeof claims.client_id === "string") return claims.client_id;
  return typeof claims.azp === "string" ? claims.azp : undefined;
}

interface KeyEntry {
  readonly kid?: string;
  readonly jwk: Record<string, unknown>;
  key?: Promise<webcrypto.CryptoKey | undefined>;
}

interface IssuerState {
  keys?: KeyEntry[];
  jwksUri?: string;
  /** When the current key set was fetched; the TTL counts from here. */
  fetchedAt: number;
  /** When the last JWKS fetch started; the unknown-kid limit counts from here. */
  lastFetch: number;
  failedAt?: number;
  inflight?: Promise<void>;
}

class KeyStore {
  private readonly issuers = new Map<string, IssuerState>();

  constructor(private readonly deps: VerifierDeps) {}

  async keysFor(issuer: string, kid: string | undefined, alg: Alg): Promise<KeyEntry[]> {
    let state = this.issuers.get(issuer);
    if (!state) {
      state = { fetchedAt: Number.NEGATIVE_INFINITY, lastFetch: Number.NEGATIVE_INFINITY };
      this.issuers.set(issuer, state);
    }
    const fresh = (s: IssuerState) => s.keys !== undefined && this.deps.now() - s.fetchedAt < KEY_TTL_MS;
    if (!fresh(state)) {
      await this.refresh(issuer, state, true);
      if (!fresh(state)) return [];
    }
    const found = select(state.keys ?? [], kid, alg);
    if (found.length || this.deps.now() - state.lastFetch < UNKNOWN_KID_REFETCH_MS) return found;
    await this.refresh(issuer, state, false);
    return select(state.keys ?? [], kid, alg);
  }

  private async refresh(issuer: string, state: IssuerState, withMetadata: boolean): Promise<void> {
    if (state.inflight) return state.inflight;
    if (state.failedAt !== undefined && this.deps.now() - state.failedAt < FAILURE_BACKOFF_MS) return;
    const run = async () => {
      state.lastFetch = this.deps.now();
      try {
        if (withMetadata || !state.jwksUri) state.jwksUri = await this.jwksUriOf(issuer);
        const keys = await this.fetchKeys(state.jwksUri);
        state.keys = keys;
        state.fetchedAt = this.deps.now();
        state.failedAt = undefined;
      } catch {
        state.failedAt = this.deps.now();
        if (withMetadata) state.keys = undefined;
      }
    };
    state.inflight = run().finally(() => {
      state.inflight = undefined;
    });
    return state.inflight;
  }

  /** RFC 8414 3, then OpenID Connect Discovery, in the order the MCP authorization spec lists them. */
  private async jwksUriOf(issuer: string): Promise<string> {
    for (const url of metadataUrls(issuer)) {
      const response = await this.get(url);
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => undefined);
        continue;
      }
      const metadata = jsonObject(await readCapped(response));
      if (!metadata || metadata.issuer !== issuer) throw new Error("issuer metadata does not name the issuer");
      if (typeof metadata.jwks_uri !== "string" || !isAllowedUrl(metadata.jwks_uri)) throw new Error("issuer metadata has no usable jwks_uri");
      return metadata.jwks_uri;
    }
    throw new Error("issuer metadata not found");
  }

  private async fetchKeys(url: string): Promise<KeyEntry[]> {
    const response = await this.get(url);
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`JWKS answered ${response.status}`);
    }
    const body = jsonObject(await readCapped(response));
    if (!body || !Array.isArray(body.keys)) throw new Error("JWKS has no keys");
    return body.keys
      .filter((jwk): jwk is Record<string, unknown> => isRecord(jwk))
      .slice(0, MAX_KEYS)
      .map((jwk) => (typeof jwk.kid === "string" ? { kid: jwk.kid, jwk } : { jwk }));
  }

  private get(url: string): Promise<Response> {
    return this.deps.fetch(url, { redirect: "error", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: "application/json" } });
  }
}

function metadataUrls(issuer: string): string[] {
  const url = new URL(issuer);
  const path = url.pathname === "/" ? "" : url.pathname.replace(/\/$/, "");
  if (!path) return [`${url.origin}/.well-known/oauth-authorization-server`, `${url.origin}/.well-known/openid-configuration`];
  return [
    `${url.origin}/.well-known/oauth-authorization-server${path}`,
    `${url.origin}/.well-known/openid-configuration${path}`,
    `${url.origin}${path}/.well-known/openid-configuration`,
  ];
}

function select(keys: readonly KeyEntry[], kid: string | undefined, alg: Alg): KeyEntry[] {
  return keys.filter((entry) => (kid === undefined || entry.kid === kid) && usable(entry.jwk, alg));
}

function usable(jwk: Record<string, unknown>, alg: Alg): boolean {
  if (jwk.use !== undefined && jwk.use !== "sig") return false;
  if (jwk.key_ops !== undefined && !(Array.isArray(jwk.key_ops) && jwk.key_ops.includes("verify"))) return false;
  if (jwk.alg !== undefined && jwk.alg !== alg) return false;
  switch (alg) {
    case "RS256":
      return jwk.kty === "RSA" && typeof jwk.n === "string" && typeof jwk.e === "string" && rsaBits(jwk.n) >= MIN_RSA_BITS;
    case "ES256":
      return jwk.kty === "EC" && jwk.crv === "P-256" && typeof jwk.x === "string" && typeof jwk.y === "string";
    case "EdDSA":
      return jwk.kty === "OKP" && jwk.crv === "Ed25519" && typeof jwk.x === "string";
  }
}

function rsaBits(n: string): number {
  if (!B64URL.test(n)) return 0;
  const bytes = Buffer.from(n, "base64url");
  let start = 0;
  while (start < bytes.length && bytes[start] === 0) start += 1;
  if (start === bytes.length) return 0;
  return (bytes.length - start - 1) * 8 + (32 - Math.clz32(bytes[start] as number));
}

const IMPORT: Record<Alg, webcrypto.RsaHashedImportParams | webcrypto.EcKeyImportParams | webcrypto.Algorithm> = {
  RS256: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
  ES256: { name: "ECDSA", namedCurve: "P-256" },
  EdDSA: { name: "Ed25519" },
};
const VERIFY: Record<Alg, webcrypto.AlgorithmIdentifier | webcrypto.EcdsaParams> = {
  RS256: { name: "RSASSA-PKCS1-v1_5" },
  ES256: { name: "ECDSA", hash: "SHA-256" },
  EdDSA: { name: "Ed25519" },
};

/** Imports the public members only, so a JWKS that leaks a private member never makes a private key here. */
function publicJwk(jwk: Record<string, unknown>, alg: Alg): webcrypto.JsonWebKey {
  if (alg === "RS256") return { kty: "RSA", n: jwk.n as string, e: jwk.e as string };
  if (alg === "ES256") return { kty: "EC", crv: "P-256", x: jwk.x as string, y: jwk.y as string };
  return { kty: "OKP", crv: "Ed25519", x: jwk.x as string };
}

async function verifySignature(alg: Alg, entry: KeyEntry, signature: Buffer, signed: Buffer): Promise<boolean> {
  if ((alg === "ES256" || alg === "EdDSA") && signature.length !== 64) return false;
  entry.key ??= webcrypto.subtle.importKey("jwk", publicJwk(entry.jwk, alg), IMPORT[alg], false, ["verify"]).catch(() => undefined);
  const key = await entry.key;
  if (!key) return false;
  try {
    return await webcrypto.subtle.verify(VERIFY[alg], key, signature, signed);
  } catch {
    return false;
  }
}

async function readCapped(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error("response body too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function jsonPart(part: string): Record<string, unknown> | undefined {
  return jsonObject(Buffer.from(part, "base64url").toString("utf8"));
}

function jsonObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function invalid(description: string): TokenFailure {
  return { status: 401, error: "invalid_token", description };
}

/** RFC 6749 scope-token: printable ASCII except space, double quote and backslash. */
function isScopeToken(scope: string): boolean {
  return /^[\x21\x23-\x5B\x5D-\x7E]+$/.test(scope);
}

/** A quoted-string body with nothing that could end the quote or break the header. */
function quoted(text: string): string {
  return text.replace(/[^\x20\x21\x23-\x5B\x5D-\x7E]/g, "");
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}
