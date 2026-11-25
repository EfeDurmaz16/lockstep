import { CONSTANTS } from "./constants.ts";
import type { AuthPlacement, AuthRequirementSpec, AuthSchemeSpec, ClientOptions } from "./descriptor.ts";
import { AuthProviderError, RequestAbortedError, TimeoutError } from "./errors.ts";

// Credentials: the providers a caller may pass, the kit's scheme table read from CONSTANTS, and the
// placement of a resolved credential on one attempt (header, query or cookie).

export type BearerAuth = { kind: "bearer"; token: string };
export type ApiKeyAuth = { kind: "apiKey"; value: string };
export type BasicAuth = { kind: "basic"; username: string; password?: string };
export type AuthCredential = BearerAuth | ApiKeyAuth | BasicAuth;
export interface AuthContext { readonly attempt: number; readonly signal: AbortSignal }
export type AuthProvider = AuthCredential | ((context: AuthContext) => AuthCredential | Promise<AuthCredential>);

/** The wire form of one placement, in the shape the transport reads. */
export function schemeSpec(placement: AuthPlacement): AuthSchemeSpec {
  if (placement === "bearer") return { kind: "bearer", in: "header", name: "Authorization", scheme: "bearer" };
  if (placement === "basic") return { kind: "basic", in: "header", name: "Authorization", scheme: "basic" };
  if ("header" in placement) return { kind: "apiKey", in: "header", name: placement.header };
  if ("query" in placement) return { kind: "apiKey", in: "query", name: placement.query };
  return { kind: "apiKey", in: "cookie", name: placement.cookie };
}

export const AUTH_SCHEMES: Record<string, AuthSchemeSpec> = Object.fromEntries(
  CONSTANTS.authSchemes.map((scheme) => [scheme.id, schemeSpec(scheme.placement)]),
);

/** Query parameters that carry a credential; a same-origin redirect keeps them. */
export const AUTH_QUERY_NAMES: Set<string> = new Set<string>(
  Object.values(AUTH_SCHEMES)
    .filter((scheme) => scheme.kind === "apiKey" && scheme.in === "query" && scheme.name)
    .map((scheme) => scheme.name as string),
);

/** The alternatives a call without its own requirements sends. */
export const DEFAULT_AUTH_REQUIREMENTS: AuthRequirementSpec[] = CONSTANTS.defaultAuth.map((ids) => ({
  schemes: ids.map((name) => ({ name, scopes: [] })),
}));

/** The scheme the single apiKey or token option fills: the first default scheme, else the first scheme by id. */
export const LEGACY_AUTH_SCHEME: string = CONSTANTS.defaultAuth[0]?.[0] ?? Object.keys(AUTH_SCHEMES).sort()[0] ?? "";

export async function resolveCredential(provider: AuthProvider, context: AuthContext, timedOut: () => boolean): Promise<AuthCredential> {
  try {
    if (typeof provider !== "function") return provider;
    const pending = Promise.resolve(provider(context));
    return await new Promise<AuthCredential>((resolve, reject) => {
      const abort = () => reject(timedOut() ? new TimeoutError(context.signal.reason) : new RequestAbortedError(context.signal.reason));
      if (context.signal.aborted) return abort();
      context.signal.addEventListener("abort", abort, { once: true });
      pending.then(
        (credential) => { context.signal.removeEventListener("abort", abort); resolve(credential); },
        (cause) => { context.signal.removeEventListener("abort", abort); reject(cause); },
      );
    });
  } catch (cause) {
    if (cause instanceof TimeoutError || cause instanceof RequestAbortedError) throw cause;
    throw new AuthProviderError("authentication provider failed", cause);
  }
}

/** The single token option, shaped for one scheme: "user:pass" splits for basic. */
export function legacyCredential(token: string | undefined, scheme: AuthSchemeSpec): AuthCredential | undefined {
  if (!token) return undefined;
  if (scheme.kind === "basic") {
    const cut = token.indexOf(":");
    return cut < 0
      ? { kind: "basic", username: token, password: "" }
      : { kind: "basic", username: token.slice(0, cut), password: token.slice(cut + 1) };
  }
  if (scheme.kind === "apiKey") return { kind: "apiKey", value: token };
  return { kind: "bearer", token };
}

/**
 * Place credentials for the first satisfiable alternative. A credential the caller already put on the
 * request wins. An anonymous alternative permits the call without credentials, but only after every
 * authenticated alternative was tried, so configured auth is never discarded.
 */
export async function applyAuth(options: ClientOptions, url: URL, headers: Record<string, string>, requirements: AuthRequirementSpec[], context: AuthContext, timedOut: () => boolean): Promise<void> {
  if (!requirements.length) return;
  const configured = options.auth;
  const isCredential = (value: unknown): value is AuthCredential =>
    Boolean(value && typeof value === "object" && ["bearer", "basic", "apiKey"].includes((value as { kind?: unknown }).kind as string));
  const providerMap = configured && typeof configured === "object" && !isCredential(configured)
    ? configured as Record<string, AuthProvider>
    : undefined;
  let anonymousAllowed = false;
  for (const alternative of requirements) {
    if (!alternative.schemes.length) { anonymousAllowed = true; continue; }
    const resolved: Array<{ scheme: AuthSchemeSpec; credential: AuthCredential }> = [];
    let complete = true;
    for (const required of alternative.schemes) {
      const scheme = AUTH_SCHEMES[required.name];
      if (!scheme || scheme.kind === "none") { complete = false; break; }
      const explicit = (scheme.kind === "bearer" || scheme.kind === "basic")
        ? headers.authorization !== undefined
        : scheme.in === "query" && scheme.name
          ? url.searchParams.has(scheme.name)
          : scheme.in === "cookie" && scheme.name
            ? (headers.cookie ?? "").split(";").some((part) => part.trim().startsWith(`${scheme.name}=`))
            : scheme.name
              ? headers[scheme.name.toLowerCase()] !== undefined
              : false;
      if (explicit) continue;
      const provider = providerMap?.[required.name] ?? (
        alternative.schemes.length === 1 && configured && (typeof configured === "function" || isCredential(configured))
          ? configured as AuthProvider
          : undefined
      );
      const credential = provider
        ? await resolveCredential(provider, context, timedOut)
        : required.name === LEGACY_AUTH_SCHEME || alternative.schemes.length === 1
          ? legacyCredential(options.token, scheme)
          : undefined;
      if (!credential || credential.kind !== scheme.kind) { complete = false; break; }
      resolved.push({ scheme, credential });
    }
    if (!complete) continue;
    for (const { scheme, credential } of resolved) {
      if (credential.kind === "bearer" && headers.authorization === undefined) headers.authorization = credential.token.includes(" ") ? credential.token : `Bearer ${credential.token}`;
      else if (credential.kind === "basic" && headers.authorization === undefined) headers.authorization = `Basic ${btoa(`${credential.username}:${credential.password ?? ""}`)}`;
      else if (credential.kind === "apiKey" && scheme.in === "query" && scheme.name && !url.searchParams.has(scheme.name)) url.searchParams.set(scheme.name, credential.value);
      else if (credential.kind === "apiKey" && scheme.in === "cookie" && scheme.name) {
        const present = (headers.cookie ?? "").split(";").some((part) => part.trim().startsWith(`${scheme.name}=`));
        if (!present) headers.cookie = [headers.cookie, `${scheme.name}=${credential.value}`].filter(Boolean).join("; ");
      } else if (credential.kind === "apiKey" && scheme.name && headers[scheme.name.toLowerCase()] === undefined) headers[scheme.name.toLowerCase()] = credential.value;
    }
    return;
  }
  if (anonymousAllowed) return;
  throw new AuthProviderError(`authentication required; provide auth for one declared security alternative. Pass apiKey to the client or set ${CONSTANTS.credentialEnv}.`);
}
