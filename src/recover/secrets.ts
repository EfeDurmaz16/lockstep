// What counts as a credential in recorded traffic, and a fast way to remove
// known credential values wherever they were echoed.
//
// Two tests, on purpose:
//   - isCredentialName is anchored on the whole name. It decides which values
//     are learned as secrets and then scrubbed from every other string in a
//     recording, so a false positive here destroys data (sort_key=created_at
//     would erase every "created_at" in the file). It must stay narrow.
//   - isSecretField is broad (any *key, *token, *secret name). It only decides
//     whether one field's own value is replaced, which loses one value at most.
import { isSecretKey, REDACTED } from "../redact.js";

/** Whole names that carry a credential, after lowercasing and turning - into _. */
const CREDENTIAL_NAME = new RegExp(
  "^(" +
    [
      "authorization", "proxy_authorization", "cookie", "set_cookie",
      "password", "passwd", "pwd", "pass", "passphrase", "passcode", "new_password", "old_password", "current_password",
      "pin", "otp", "totp", "mfa_code", "mfa_token", "one_time_code", "verification_code",
      "cvc", "cvv", "cvv2", "card_number", "cardnumber", "credit_card", "security_code", "ssn",
      "secret", "client_secret", "app_secret", "api_secret", "secret_key", "private_key", "signing_key", "consumer_secret",
      "(x_)?(api|access|auth|refresh|id|session|bearer|private|personal_access|app|client|consumer)_?(key|token)",
      "token", "auth", "jwt", "signature", "sig", "hmac", "credential", "credentials", "auth_data", "secrets",
      "session", "session_id", "sessionid", "sid", "phpsessid", "jsessionid", "connect_sid",
      "csrf", "csrf_token", "csrftoken", "xsrf", "xsrf_token", "_csrf", "authenticity_token",
      "[a-z0-9_]*_(secret|password|passwd|api_key|apikey|access_token|auth_token|refresh_token|private_key)",
      "x_api_key", "x_auth", "x_auth_token", "x_access_token", "x_session_id", "x_session_token", "x_csrf", "x_csrf_token", "x_xsrf_token",
    ].join("|") +
  ")$",
);

/** Header families whose every member is a credential: x-auth-*, x-session-*, x-csrf-*, x-xsrf-*, x-*-signature. */
const CREDENTIAL_HEADER = /^x-(auth|session|csrf|xsrf|access-token|api-key)([-_]|$)|^x-.*-signature(-\d+)?$/;

/** Field names that are a credential only inside a card object: card.number, card.cvc. */
const CARD_CHILD = /^(number|cvc|cvv2?|pan|security_code)$/;

function normalized(name: string): string {
  return name.toLowerCase().replace(/-/g, "_");
}

/** The last component of a bracketed form name: user[password] -> password. */
function leafName(name: string): string {
  const match = /\[([^\]]*)\]$/.exec(name);
  return match && match[1] ? match[1] : name;
}

/** True when the whole name says its value is a credential. Narrow: values under these names are scrubbed everywhere. */
export function isCredentialName(name: string, extra: readonly string[] = []): boolean {
  const leaf = leafName(name);
  const lower = leaf.toLowerCase();
  if (extra.some((key) => key.toLowerCase() === lower)) return true;
  return CREDENTIAL_NAME.test(normalized(leaf)) || CREDENTIAL_HEADER.test(lower);
}

/** True when a field's own value should be replaced. Broad: any *key, *token, *secret, plus every credential name. */
export function isSecretField(name: string, extra: readonly string[] = [], parent?: string): boolean {
  const leaf = leafName(name);
  if (parent !== undefined && /card/i.test(parent) && CARD_CHILD.test(normalized(leaf))) return true;
  return isSecretKey(leaf) || isCredentialName(leaf, extra);
}

/** Cookie names that hold a session or a credential rather than a preference. */
const SESSION_COOKIE = /(^|[_.-])(sid|sess|session|token|auth|jwt|csrf|xsrf|remember|login|identity|access|refresh)|^(sid|connect\.sid|phpsessid|jsessionid)$/i;

/** True when a cookie is worth learning as a secret: a session-like name, or a long random value. */
export function isSessionCookie(name: string, value: string): boolean {
  return SESSION_COOKIE.test(name) || looksRandom(value);
}

/** A value with the character mix of a generated token: 16+ characters and at least two of lower, upper, digit. */
export function looksRandom(value: string): boolean {
  if (value.length < 16 || /\s/.test(value)) return false;
  const classes = [/[a-z]/, /[A-Z]/, /\d/].filter((pattern) => pattern.test(value)).length;
  return classes >= 2 && /\d/.test(value);
}

/**
 * Credential shapes that show up as a path segment: a bot token, a JWT, a vendor
 * key with a known prefix. A path segment matching one of these is replaced whole,
 * and recovery turns it into a {token} hole, never a static path.
 */
const PATH_SECRET = [
  /\d{5,}:[A-Za-z0-9_-]{16,}/, // Telegram-style bot token
  /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/, // JWT
  /xox[abposr]-[A-Za-z0-9-]{10,}/, // Slack
  /(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/, // GitHub
  /AKIA[0-9A-Z]{16}/, // AWS access key id
  /AIza[0-9A-Za-z_-]{30,}/, // Google API key
  /(sk|rk)_(live|test)_[A-Za-z0-9]{10,}/, // Stripe secret and restricted keys
];

export function looksLikePathSecret(segment: string): boolean {
  return PATH_SECRET.some((pattern) => pattern.test(segment));
}

/**
 * Remove values that sit next to a credential name in free text: `password=x`,
 * `<password>x</password>`, `"password":"x"`. Used on bodies that are not JSON
 * (XML, plain text, JSON labeled as a form) and on every string inside JSON,
 * so an echoed raw request body loses its password too.
 */
export function scrubNamedValues(text: string, isSecret: (name: string) => boolean): string {
  let out = text;
  if (out.includes("</")) {
    out = out.replace(/<([A-Za-z_][\w.:-]*)(\s[^<>]*)?>([^<]*)<\/\1\s*>/g, (whole, name: string, attrs: string | undefined, value: string) => {
      const local = name.includes(":") ? name.slice(name.lastIndexOf(":") + 1) : name;
      return value && isSecret(local) ? `<${name}${attrs ?? ""}>${REDACTED}</${name}>` : whole;
    });
  }
  if (out.includes("=")) {
    out = out.replace(/(^|[\s&;,?#"'{(])([A-Za-z_][\w.\-[\]]*)=([^&\s;,"'<>]*)/g, (whole, lead: string, name: string, value: string) => (value && value !== REDACTED && isSecret(name) ? `${lead}${name}=${REDACTED}` : whole));
  }
  if (out.includes('"') && out.includes(":")) {
    out = out.replace(/"([^"\\]{1,64})"(\s*:\s*)"((?:[^"\\]|\\.)*)"/g, (whole, name: string, colon: string, value: string) => (value && value !== REDACTED && isSecret(name) ? `"${name}"${colon}"${REDACTED}"` : whole));
  }
  return out;
}

/** The values scrubNamedValues would remove, decoded, so they can be scrubbed from the rest of a recording. */
export function namedValues(text: string, isSecret: (name: string) => boolean): string[] {
  const out: string[] = [];
  if (text.includes("</")) {
    for (const match of text.matchAll(/<([A-Za-z_][\w.:-]*)(?:\s[^<>]*)?>([^<]*)<\/\1\s*>/g)) {
      const name = match[1]!;
      const local = name.includes(":") ? name.slice(name.lastIndexOf(":") + 1) : name;
      if (match[2] && isSecret(local)) out.push(match[2]);
    }
  }
  if (text.includes("=")) {
    for (const match of text.matchAll(/(?:^|[\s&;,?#"'{(])([A-Za-z_][\w.\-[\]]*)=([^&\s;,"'<>]*)/g)) {
      if (!match[2] || !isSecret(match[1]!)) continue;
      out.push(match[2]);
      try {
        out.push(decodeURIComponent(match[2].replace(/\+/g, " ")));
      } catch {
        /* not percent-encoded */
      }
    }
  }
  if (text.includes('"') && text.includes(":")) {
    for (const match of text.matchAll(/"([^"\\]{1,64})"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
      if (!match[2] || !isSecret(match[1]!)) continue;
      try {
        out.push(JSON.parse(`"${match[2]}"`) as string);
      } catch {
        out.push(match[2]);
      }
    }
  }
  return out;
}

/** Below this length a secret is only removed where a whole string equals it, never as a substring. */
export const MIN_SUBSTRING_SECRET = 6;

const ALPHABET = 0x10000;

/**
 * Every known secret value, matched in one pass over a string (Aho-Corasick).
 * A recording can learn thousands of secrets (a fresh bearer token per test),
 * so checking each one with includes() would make the recorder quadratic.
 * Recently added secrets wait in a short list and are folded into the
 * automaton in batches, so adding one stays cheap too.
 */
export class SecretMatcher {
  private readonly long = new Set<string>();
  private readonly short = new Set<string>();
  private pending: string[] = [];
  private next = new Map<number, number>();
  private fail: number[] = [0];
  private depth: number[] = [0];
  /** Longest pattern that ends at this node, following failure links. 0 when none. */
  private longest: number[] = [0];
  /** Increases on every new secret: an entry redacted at generation g has seen every secret before g. */
  generation = 0;

  constructor(secrets: Iterable<string> = []) {
    for (const secret of secrets) this.add(secret);
  }

  get size(): number {
    return this.long.size + this.short.size;
  }

  /** Learn a secret and the forms it takes inside JSON text and a URL. Returns true when it was new. */
  add(secret: string): boolean {
    if (!secret || secret === REDACTED || secret.includes(REDACTED)) return false;
    let added = false;
    const forms = new Set([secret, JSON.stringify(secret).slice(1, -1)]);
    try {
      forms.add(encodeURIComponent(secret));
    } catch {
      /* lone surrogate */
    }
    for (const form of forms) {
      if (form.length < MIN_SUBSTRING_SECRET) {
        if (!this.short.has(form)) {
          this.short.add(form);
          added = true;
        }
      } else if (!this.long.has(form)) {
        this.long.add(form);
        this.pending.push(form);
        added = true;
      }
    }
    if (this.pending.length > 64) this.rebuild();
    if (added) this.generation += 1;
    return added;
  }

  private rebuild(): void {
    this.next = new Map();
    this.fail = [0];
    this.depth = [0];
    this.longest = [0];
    for (const pattern of this.long) {
      let node = 0;
      for (let index = 0; index < pattern.length; index += 1) {
        const key = node * ALPHABET + pattern.charCodeAt(index);
        let child = this.next.get(key);
        if (child === undefined) {
          child = this.fail.length;
          this.fail.push(0);
          this.depth.push(this.depth[node]! + 1);
          this.longest.push(0);
          this.next.set(key, child);
        }
        node = child;
      }
      this.longest[node] = Math.max(this.longest[node]!, pattern.length);
    }
    // Breadth-first failure links. Children are found by scanning the edge map once, grouped by parent.
    const children = new Map<number, Array<{ code: number; child: number }>>();
    for (const [key, child] of this.next) {
      const parent = Math.floor(key / ALPHABET);
      const list = children.get(parent) ?? [];
      list.push({ code: key % ALPHABET, child });
      children.set(parent, list);
    }
    const queue: number[] = [];
    for (const { child } of children.get(0) ?? []) queue.push(child);
    for (let head = 0; head < queue.length; head += 1) {
      const node = queue[head]!;
      for (const { code, child } of children.get(node) ?? []) {
        let fallback = this.fail[node]!;
        while (fallback !== 0 && !this.next.has(fallback * ALPHABET + code)) fallback = this.fail[fallback]!;
        const target = this.next.get(fallback * ALPHABET + code);
        this.fail[child] = target !== undefined && target !== child ? target : 0;
        this.longest[child] = Math.max(this.longest[child]!, this.longest[this.fail[child]!]!);
        queue.push(child);
      }
    }
    this.pending = [];
  }

  private step(node: number, code: number): number {
    let state = node;
    for (;;) {
      const target = this.next.get(state * ALPHABET + code);
      if (target !== undefined) return target;
      if (state === 0) return 0;
      state = this.fail[state]!;
    }
  }

  /** Spans [start, end) of every known secret in text, merged. */
  private spans(text: string): Array<[number, number]> {
    const spans: Array<[number, number]> = [];
    if (this.next.size) {
      let state = 0;
      for (let index = 0; index < text.length; index += 1) {
        state = this.step(state, text.charCodeAt(index));
        const length = this.longest[state]!;
        if (length) spans.push([index + 1 - length, index + 1]);
      }
    }
    for (const pattern of this.pending) {
      for (let at = text.indexOf(pattern); at !== -1; at = text.indexOf(pattern, at + 1)) spans.push([at, at + pattern.length]);
    }
    if (spans.length < 2) return spans;
    spans.sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [spans[0]!];
    for (const span of spans.slice(1)) {
      const last = merged[merged.length - 1]!;
      if (span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
      else merged.push(span);
    }
    return merged;
  }

  /** True when text holds a known secret anywhere. */
  hits(text: string): boolean {
    if (this.short.has(text)) return true;
    return this.spans(text).length > 0;
  }

  /** Replace every known secret in a string value. A short secret is replaced only when it is the whole value. */
  scrub(text: string): string {
    if (!text) return text;
    if (this.short.has(text)) return REDACTED;
    const spans = this.spans(text);
    if (!spans.length) return text;
    let out = "";
    let at = 0;
    for (const [start, end] of spans) {
      out += text.slice(at, start) + REDACTED;
      at = end;
    }
    return out + text.slice(at);
  }
}
