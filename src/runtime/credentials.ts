/**
 * Secrets, each bound to the origins it may be sent to. The value never leaves the store except as
 * the header value of a request to one of those origins, over https or to loopback.
 */
import { REDACTED, redactString } from "../redact.js";
import { classifyAddress } from "./address.js";

export interface Credential {
  /** The env name or "stdin". */
  name: string;
  /** Origins ("https://api.github.com") this secret may be sent to. Empty means not yet bound: it binds to the first
   *  origin it is used for (`bind`, or the first `authorize`). */
  origins: string[];
  /** Where the secret came from, for messages. Never the value. */
  from: "env" | "env-file" | "stdin";
}

export type CredentialRefusedCode = "plain-http" | "wrong-origin" | "inline-token" | "argv-token";

export class CredentialRefused extends Error {
  readonly code: CredentialRefusedCode;
  constructor(code: CredentialRefusedCode, message: string) {
    super(message.startsWith("refused:") ? message : `refused: ${message}`);
    this.name = "CredentialRefused";
    this.code = code;
  }
}

export interface CredentialStore {
  /** Registers a secret. The value is kept only inside the store. */
  add(name: string, secret: string, options: { origins?: string[]; from: Credential["from"] }): Credential;
  get(name: string): Credential | undefined;
  /** Binds an unbound credential to the origin of `url`. Throws CredentialRefused("wrong-origin") if bound elsewhere. */
  bind(name: string, url: string): void;
  /** The header value for this request, or throws: plain http to a host that is not loopback, or an origin not in `origins`. */
  authorize(name: string, url: string, scheme?: "bearer" | "raw"): string;
  /** True when `text` contains any registered secret of 8 or more characters. */
  contains(text: string): boolean;
  /** Replaces every registered secret with "[REDACTED]" (on top of src/redact.ts). */
  redact(text: string): string;
  /** For the fetch guards only: is this header value a registered secret, or does it embed one. */
  isSecretHeader(name: string, value: string): boolean;
}

/** Tokens for the GitHub API, in the order they are tried. bootstrap binds them to the API origin, so no other host gets them. */
export const GITHUB_TOKEN_NAMES: readonly string[] = ["LOCKSTEP_GITHUB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"];

/** Secrets shorter than this are not searched for in text: a 3-character value would match everywhere. */
const MIN_SEARCHABLE = 8;

/** localhost, a dotted IPv4 in 127.0.0.0/8, or [::1]. IPv6 forms that embed 127.0.0.1 are not loopback hosts here. */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host === "localhost") return true;
  if (host === "[::1]" || host === "::1") return true;
  return /^\d+\.\d+\.\d+\.\d+$/.test(host) && classifyAddress(host) === "loopback";
}

function credentialOrigin(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new CredentialRefused("wrong-origin", `${url} is not a URL a credential can be bound to`);
  }
  return parsed.origin;
}

export function createCredentialStore(): CredentialStore {
  const entries = new Map<string, { credential: Credential; secret: string }>();
  const entry = (name: string): { credential: Credential; secret: string } => {
    const found = entries.get(name);
    if (!found) throw new Error(`no credential named ${name}`);
    return found;
  };
  const copy = (credential: Credential): Credential => ({ ...credential, origins: [...credential.origins] });
  const searchable = (): string[] => [...entries.values()].map((item) => item.secret).filter((secret) => secret.length >= MIN_SEARCHABLE);

  const store: CredentialStore = {
    add(name, secret, options) {
      const credential: Credential = { name, origins: [...new Set((options.origins ?? []).map(credentialOrigin))], from: options.from };
      entries.set(name, { credential, secret });
      return copy(credential);
    },
    get(name) {
      const found = entries.get(name);
      return found ? copy(found.credential) : undefined;
    },
    bind(name, url) {
      const { credential } = entry(name);
      const origin = credentialOrigin(url);
      if (!credential.origins.length) {
        credential.origins.push(origin);
        return;
      }
      if (!credential.origins.includes(origin)) {
        throw new CredentialRefused("wrong-origin", `${name} is bound to ${credential.origins.join(", ")} and is not sent to ${origin}`);
      }
    },
    authorize(name, url, scheme = "bearer") {
      const { credential, secret } = entry(name);
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopbackHost(parsed.hostname))) {
        throw new CredentialRefused("plain-http", `${name} is only sent over https (or plain http to loopback), not to ${parsed.origin}`);
      }
      store.bind(name, url);
      if (!credential.origins.includes(parsed.origin)) throw new CredentialRefused("wrong-origin", `${name} is not sent to ${parsed.origin}`);
      return scheme === "bearer" ? `Bearer ${secret}` : secret;
    },
    contains(text) {
      return searchable().some((secret) => text.includes(secret));
    },
    redact(text) {
      let out = text;
      // Longest first, so a secret that contains another is replaced whole.
      for (const secret of searchable().sort((a, b) => b.length - a.length)) out = out.split(secret).join(REDACTED);
      return redactString(out);
    },
    isSecretHeader(_name, value) {
      if (store.contains(value)) return true;
      const shortSecrets = [...entries.values()].map((item) => item.secret).filter((secret) => secret.length > 0 && secret.length < MIN_SEARCHABLE);
      if (shortSecrets.some((secret) => value === secret || value === `Bearer ${secret}`)) return true;
      // A value src/redact.ts already recognizes as a token (a Bearer value, a known vendor prefix) counts too.
      return redactString(value) !== value;
    },
  };
  return store;
}
