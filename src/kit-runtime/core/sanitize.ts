/**
 * untrusted() (design-pr7 4.5): text that came from an API, a spec or a caller, made safe to show on a terminal or to
 * hand to a model. Every string a front prints or returns goes through here, so one function decides what a hostile
 * value can do to a screen or a prompt.
 *
 * Both targets replace, each with U+FFFD: C0 controls, DEL, C1 controls, every escape sequence (CSI, OSC, DCS, APC, PM,
 * SOS and the short ESC forms, in their 7-bit and 8-bit spellings, terminator included), bidi controls, zero-width
 * characters, Unicode tag characters, other invisible format characters and lone surrogates. A run of replaced
 * characters becomes one U+FFFD. Line feed and tab become a space unless the caller keeps them (`keepNewlines`, for
 * a detail view or a long description); a lone carriage return is never kept, since it rewrites the line it is on.
 * The model target also removes the supplementary variation selectors (a known way to hide text from a reader) and
 * caps the length.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */

export const REPLACEMENT = "�";
/** The cap of untrusted(text, "model") when the caller gives none. untrustedDeep applies no cap by default. */
export const MODEL_MAX_CHARS = 2000;

export type UntrustedTarget = "terminal" | "model";
export interface UntrustedOptions {
  /** Cut the result to this many characters, saying how many were left out. */
  maxChars?: number;
  /** Keep line feeds and tabs (a CR LF pair becomes a line feed). Default: each becomes a space. */
  keepNewlines?: boolean;
}

const ESC = 0x1b;
const BEL = 0x07;
const ST8 = 0x9c;

/** 8-bit introducers of string sequences that run to a terminator: DCS, SOS, OSC, PM, APC. */
const STRING_8BIT = new Set([0x90, 0x98, 0x9d, 0x9e, 0x9f]);
/** 7-bit final characters after ESC that open a string sequence: P (DCS), X (SOS), ] (OSC), ^ (PM), _ (APC). */
const STRING_7BIT = new Set([0x50, 0x58, 0x5d, 0x5e, 0x5f]);

/** Format and invisible characters both targets remove. */
function invisible(cp: number): boolean {
  return (
    cp === 0x061c ||                       // Arabic letter mark
    cp === 0x180e ||                       // Mongolian vowel separator
    (cp >= 0x200b && cp <= 0x200f) ||      // zero-width space, joiners, LRM, RLM
    (cp >= 0x202a && cp <= 0x202e) ||      // bidi embeddings and overrides
    (cp >= 0x2060 && cp <= 0x2064) ||      // word joiner, invisible operators
    (cp >= 0x2066 && cp <= 0x206f) ||      // bidi isolates, deprecated format characters
    cp === 0xfeff ||                       // zero-width no-break space
    (cp >= 0xfff9 && cp <= 0xfffb) ||      // interlinear annotation
    (cp >= 0xe0000 && cp <= 0xe007f)       // tag characters
  );
}

function control(cp: number): boolean {
  return cp < 0x20 || cp === 0x7f || (cp >= 0x80 && cp <= 0x9f);
}

/** The index just past a CSI sequence whose parameters start at `at`, or -1 when it has no final byte. */
function csiEnd(text: string, at: number): number {
  let i = at;
  while (i < text.length && text.charCodeAt(i) >= 0x30 && text.charCodeAt(i) <= 0x3f) i += 1;
  while (i < text.length && text.charCodeAt(i) >= 0x20 && text.charCodeAt(i) <= 0x2f) i += 1;
  if (i < text.length && text.charCodeAt(i) >= 0x40 && text.charCodeAt(i) <= 0x7e) return i + 1;
  return -1;
}

/** The index just past the terminator (BEL, ST, ESC \) of a string sequence whose body starts at `at`, or -1. */
function stringEnd(text: string, at: number): number {
  for (let i = at; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === BEL || code === ST8) return i + 1;
    if (code === ESC && text.charCodeAt(i + 1) === 0x5c) return i + 2;
  }
  return -1;
}

/** Where a sequence that starts at `at` (an ESC or an 8-bit introducer) ends. Always past `at`. */
function sequenceEnd(text: string, at: number): number {
  const code = text.charCodeAt(at);
  if (code === 0x9b) {
    const end = csiEnd(text, at + 1);
    return end < 0 ? at + 1 : end;
  }
  if (STRING_8BIT.has(code)) {
    const end = stringEnd(text, at + 1);
    return end < 0 ? at + 1 : end;
  }
  // ESC: what follows decides.
  const next = text.charCodeAt(at + 1);
  if (Number.isNaN(next)) return at + 1;
  if (next === 0x5b) {
    const end = csiEnd(text, at + 2);
    return end < 0 ? at + 2 : end;
  }
  if (STRING_7BIT.has(next)) {
    const end = stringEnd(text, at + 2);
    return end < 0 ? at + 2 : end;
  }
  // nF and Fp/Fe/Fs forms: intermediates 0x20 to 0x2F, then one final 0x30 to 0x7E.
  let i = at + 1;
  while (i < text.length && text.charCodeAt(i) >= 0x20 && text.charCodeAt(i) <= 0x2f) i += 1;
  if (i < text.length && text.charCodeAt(i) >= 0x30 && text.charCodeAt(i) <= 0x7e) return i + 1;
  return at + 1;
}

function cut(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let end = Math.max(0, maxChars);
  // Never split a surrogate pair.
  if (end > 0 && end < text.length) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return `${text.slice(0, end)}... (${text.length - end} more characters)`;
}

/** The text with every control, escape sequence and invisible character neutralized for `target`. */
export function untrusted(text: string, target: UntrustedTarget, options: UntrustedOptions = {}): string {
  const keep = options.keepNewlines === true;
  let out = "";
  let replaced = false;
  const replace = (): void => {
    if (!replaced) out += REPLACEMENT;
    replaced = true;
  };
  const put = (value: string): void => {
    out += value;
    replaced = false;
  };
  let i = 0;
  while (i < text.length) {
    const cp = text.codePointAt(i)!;
    const width = cp > 0xffff ? 2 : 1;
    if (cp === ESC || cp === 0x9b || STRING_8BIT.has(cp)) {
      i = sequenceEnd(text, i);
      replace();
      continue;
    }
    if (cp === 0x0a || cp === 0x09) {
      put(keep ? String.fromCharCode(cp) : " ");
      i += 1;
      continue;
    }
    if (cp === 0x0d) {
      if (text.charCodeAt(i + 1) === 0x0a) {
        put(keep ? "\n" : " ");
        i += 2;
      } else {
        replace();
        i += 1;
      }
      continue;
    }
    if (cp === 0x2028 || cp === 0x2029) {
      put(keep ? "\n" : " ");
      i += 1;
      continue;
    }
    if (control(cp) || invisible(cp) || (cp >= 0xd800 && cp <= 0xdfff) || (target === "model" && cp >= 0xe0100 && cp <= 0xe01ef)) {
      replace();
      i += width;
      continue;
    }
    put(text.slice(i, i + width));
    i += width;
  }
  const max = options.maxChars ?? (target === "model" ? MODEL_MAX_CHARS : undefined);
  return max === undefined ? out : cut(out, max);
}

/**
 * Every string of a JSON value through untrusted(), object keys included. No length cap unless the caller gives
 * one: a front that must bound its output (the MCP result budget) cuts with a stated count, never silently here.
 */
export function untrustedDeep(value: unknown, target: UntrustedTarget, options: Omit<UntrustedOptions, "maxChars"> & { maxChars?: number } = {}): unknown {
  const opts: UntrustedOptions = { keepNewlines: options.keepNewlines ?? true, ...(options.maxChars !== undefined ? { maxChars: options.maxChars } : { maxChars: Number.POSITIVE_INFINITY }) };
  const walk = (item: unknown): unknown => {
    if (typeof item === "string") return untrusted(item, target, opts);
    if (Array.isArray(item)) return item.map(walk);
    if (item !== null && typeof item === "object" && Object.getPrototypeOf(item) === Object.prototype) {
      const out: Record<string, unknown> = {};
      for (const [key, inner] of Object.entries(item as Record<string, unknown>)) {
        const clean = untrusted(key, target, { maxChars: Number.POSITIVE_INFINITY });
        if (!Object.hasOwn(out, clean)) out[clean] = walk(inner);
      }
      return out;
    }
    return item;
  };
  return walk(value);
}

export const REDACTED = "[redacted]";

/**
 * The text with every secret value replaced by "[redacted]", longest first, in its plain and percent-encoded forms.
 * Values shorter than 4 characters are left alone: they would redact ordinary words.
 */
export function redact(text: string, secrets: readonly string[]): string {
  const forms = new Set<string>();
  for (const secret of secrets) {
    if (typeof secret !== "string" || secret.length < 4) continue;
    forms.add(secret);
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) forms.add(encoded);
  }
  let out = text;
  for (const form of [...forms].sort((a, b) => b.length - a.length)) out = out.split(form).join(REDACTED);
  return out;
}

/** A query parameter name that carries a secret: a token, key, signature, password, session or credential. */
const SECRET_QUERY_NAME = /token|secret|pass|session|key|sig|auth|credential|cookie/i;

/**
 * The secrets a URL carries itself: its user name and password, and each query value under a secret name, in the
 * form the URL spells them and decoded. A base URL can hold any of these; every line that prints it redacts them.
 */
export function urlSecrets(url: string): string[] {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return [];
  }
  const out = new Set<string>();
  const add = (value: string): void => {
    if (!value) return;
    out.add(value);
    try {
      out.add(decodeURIComponent(value));
    } catch {
      // A malformed escape: the raw form is already listed.
    }
  };
  add(parsed.username);
  add(parsed.password);
  for (const [name, value] of parsed.searchParams) if (SECRET_QUERY_NAME.test(name)) add(value);
  for (const part of parsed.search.replace(/^\?/, "").split("&")) {
    const at = part.indexOf("=");
    if (at > 0 && SECRET_QUERY_NAME.test(part.slice(0, at))) add(part.slice(at + 1));
  }
  return [...out];
}

/** A URL fit to print: every secret it carries itself replaced by "[redacted]". */
export function shownUrl(url: string): string {
  return redact(url, urlSecrets(url));
}
