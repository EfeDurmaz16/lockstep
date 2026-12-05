import type { AuthPlacement, ClientOptions, CredentialValue, KitConstants, OperationDescriptor } from "./descriptor.ts";
import { MissingCredentialError } from "./errors.ts";
import type { TokenSource } from "./oauth.ts";
import { envValue } from "./platform.ts";

// Credentials (design 5.3): where each scheme's value comes from (its own option, the primary apiKey, OAuth
// client credentials, then the environment), which alternative of an operation's OR of AND is sent, and the
// construct-time check that fails before any request when the API needs a credential and none resolves.

type Source =
  | { readonly kind: "value"; readonly value: CredentialValue }
  | { readonly kind: "oauth"; readonly tokens: TokenSource };

/** Standard base64 of a UTF-8 string, with no Node built-in. */
export function base64Text(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export interface Placed {
  /** Credential values the request carries: redacted from errors and logs. */
  readonly secrets: string[];
  /** True when an OAuth token was placed: a 401 then drops it and retries once. */
  readonly oauth: boolean;
}

/** A basic credential from one string: user:pass as given, a bare value as the user name with no password. */
function basicValue(value: string): string {
  return value.includes(":") ? value : `${value}:`;
}

export class Credentials {
  private readonly sources = new Map<string, Source>();
  private readonly fallback: Source | undefined;
  private readonly constants: KitConstants;
  constructor(constants: KitConstants, options: ClientOptions, tokens: TokenSource | undefined) {
    this.constants = constants;
    const named = options.credentials ?? {};
    const own = options as Readonly<Record<string, unknown>>;
    for (const scheme of constants.authSchemes) {
      const option = named[scheme.id] ?? (typeof own[scheme.id] === "string" || typeof own[scheme.id] === "function" ? own[scheme.id] as CredentialValue : undefined);
      const primary = scheme.env === constants.credentialEnv;
      let source: Source | undefined;
      if (option !== undefined) source = { kind: "value", value: option };
      else if (scheme.placement === "basic") {
        if (options.username !== undefined) source = { kind: "value", value: `${options.username}:${options.password ?? ""}` };
        // The kit's main variable may stand for basic: user:pass as given, a bare value as the user name with an
        // empty password (the earlier kits' rule, and how lockstep check builds its Basic header).
        else if (primary && typeof options.apiKey === "string") source = { kind: "value", value: basicValue(options.apiKey) };
      } else if (primary && options.apiKey !== undefined) source = { kind: "value", value: options.apiKey };
      if (!source && tokens && scheme.placement === "bearer") source = { kind: "oauth", tokens };
      if (!source) {
        const env = envValue(constants.extraCredentialEnv[scheme.id] ?? scheme.env) ?? (constants.extraCredentialEnv[scheme.id] ? envValue(scheme.env) : undefined);
        if (env !== undefined) source = { kind: "value", value: scheme.placement === "basic" ? basicValue(env) : env };
      }
      if (source) this.sources.set(scheme.id, source);
    }
    if (constants.authFallback) {
      const value = options.apiKey ?? envValue(constants.authFallback.env);
      if (value !== undefined) this.fallback = { kind: "value", value };
    }
  }

  private satisfied(alternative: readonly string[]): boolean {
    return alternative.every((id) => this.sources.has(id));
  }

  /**
   * The construct-time rule: an API whose every operation needs a credential fails here when no credential
   * resolves at all. A client holding the credential of some scheme is built; an operation whose own
   * alternatives it cannot satisfy fails at call time, before anything is sent.
   */
  check(): void {
    if (!this.constants.authRequired || this.sources.size > 0 || this.fallback) return;
    throw this.missing();
  }

  private missing(alternative?: readonly string[]): MissingCredentialError {
    const ids = alternative ?? this.constants.defaultAuth[0] ?? [];
    const lacking = ids.filter((id) => !this.sources.has(id));
    const names = lacking.map((id) => {
      const scheme = this.constants.authSchemes.find((entry) => entry.id === id);
      const env = this.constants.extraCredentialEnv[id] ?? scheme?.env ?? this.constants.credentialEnv;
      const option = scheme?.placement === "basic" ? "username and password" : env === this.constants.credentialEnv ? "apiKey" : id;
      return `${option} (or set ${env})`;
    });
    const what = names.length ? names.join(" and ") : `apiKey (or set ${this.constants.credentialEnv})`;
    return new MissingCredentialError({ message: `${this.constants.product}: no credential for this request. Pass ${what} to the client.` });
  }

  /** Place the credentials of the first satisfiable alternative on one attempt. Throws before sending when none is. */
  async place(op: OperationDescriptor, url: URL, headers: Headers, signal: AbortSignal | undefined, held: ReadonlySet<string> = new Set()): Promise<Placed> {
    const placed: Placed = { secrets: [], oauth: false };
    const taken = new Set(held);
    if (op.auth === "none") return placed;
    const alternatives = op.auth ?? this.constants.defaultAuth;
    const chosen = alternatives.find((alternative) => this.satisfied(alternative));
    if (chosen) {
      for (const id of chosen) {
        const scheme = this.constants.authSchemes.find((entry) => entry.id === id)!;
        const source = this.sources.get(id)!;
        await this.put(scheme.placement, source, url, headers, signal, placed, taken);
      }
      return placed;
    }
    if (this.fallback) {
      await this.put(this.constants.authFallback!.placement, this.fallback, url, headers, signal, placed, taken);
      return placed;
    }
    if (alternatives.length && !alternatives.some((alternative) => alternative.length === 0)) throw this.missing(alternatives[0]);
    return placed;
  }

  private async put(placement: AuthPlacement, source: Source, url: URL, headers: Headers, signal: AbortSignal | undefined, placed: Placed, taken: Set<string>): Promise<void> {
    let value: string;
    if (source.kind === "oauth") {
      value = await source.tokens.token(signal);
      (placed as { oauth: boolean }).oauth = true;
    } else value = typeof source.value === "function" ? await source.value() : source.value;
    placed.secrets.push(value);
    // A credential replaces a header the runtime set itself (a key sent as User-Agent), but not a header the caller
    // set (default headers, a declared header parameter, per-call headers) or an earlier credential of the same
    // request: those are in taken. The same rule as the Python and Go runtimes.
    const named = placement === "bearer" || placement === "basic" ? "authorization" : "header" in placement ? placement.header.toLowerCase() : undefined;
    if (named !== undefined) {
      if (taken.has(named)) return;
      taken.add(named);
    }
    // A token that already names its scheme ("Basic xyz", "Bearer t") goes verbatim, as in Go and the HTTP oracle.
    if (placement === "bearer") headers.set("authorization", value.includes(" ") ? value : `Bearer ${value}`);
    else if (placement === "basic") {
      headers.set("authorization", `Basic ${base64Text(value)}`);
      placed.secrets.push(base64Text(value));
      const cut = value.indexOf(":");
      if (cut >= 0) placed.secrets.push(value.slice(cut + 1));
    } else if ("header" in placement) headers.set(placement.header, value);
    else if ("query" in placement) url.searchParams.set(placement.query, value);
    else {
      const cookie = `${placement.cookie}=${value}`;
      const prior = headers.get("cookie");
      headers.set("cookie", prior ? `${prior}; ${cookie}` : cookie);
    }
  }

  /** Header and query names this client may put a credential in: dropped on a redirect to another origin. */
  credentialNames(): { headers: string[]; query: string[] } {
    const headerNames = new Set(["authorization", "cookie", "proxy-authorization"]);
    const query: string[] = [];
    const placements: AuthPlacement[] = this.constants.authSchemes.map((scheme) => scheme.placement);
    if (this.constants.authFallback) placements.push(this.constants.authFallback.placement);
    for (const placement of placements) {
      if (typeof placement !== "object") continue;
      if ("header" in placement) headerNames.add(placement.header.toLowerCase());
      else if ("query" in placement) query.push(placement.query);
    }
    return { headers: [...headerNames], query };
  }
}
