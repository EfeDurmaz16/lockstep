/**
 * Go identifier rules for the generated module. One place decides how a spec
 * word becomes a Go name, so the emitter, the check harness and the docs agree.
 *
 * Go Code Review Comments: initialisms keep one case (ID, URL, HTTP), exported
 * names are MixedCaps, and a package name is one short lower-case word.
 */

/** Initialisms Go spells in one case. Matched per word after splitting. */
const INITIALISMS = new Set([
  "acl", "api", "ascii", "cpu", "css", "dns", "eof", "guid", "html", "http", "https", "id", "ip",
  "json", "lhs", "qps", "ram", "rhs", "rpc", "sla", "smtp", "sql", "ssh", "tcp", "tls", "ttl",
  "udp", "ui", "uid", "uuid", "uri", "url", "utf8", "vm", "xml", "xmpp", "xsrf", "xss", "sku", "sms",
]);

/** Go keywords and predeclared identifiers a package-level name must not shadow. */
export const GO_KEYWORDS = new Set([
  "break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough", "for",
  "func", "go", "goto", "if", "import", "interface", "map", "package", "range", "return", "select",
  "struct", "switch", "type", "var",
]);

const GO_PREDECLARED = new Set([
  "any", "bool", "byte", "comparable", "complex64", "complex128", "error", "float32", "float64",
  "int", "int8", "int16", "int32", "int64", "rune", "string", "uint", "uint8", "uint16", "uint32",
  "uint64", "uintptr", "true", "false", "iota", "nil", "append", "cap", "clear", "close", "complex",
  "copy", "delete", "imag", "len", "make", "max", "min", "new", "panic", "print", "println", "real",
  "recover",
]);

/** Standard library package names the generated files import. A package named one of
 *  these would shadow the import inside its own files. */
const STDLIB_IMPORTS = new Set([
  "bufio", "bytes", "context", "errors", "fmt", "http", "io", "iter", "json", "math", "mime",
  "multipart", "os", "rand", "runtime", "slog", "sort", "strconv", "strings", "sync", "time", "url",
  "base64", "hex", "textproto", "httptest", "testing", "log",
]);

/** Split any spelling (snake, kebab, camel, dotted, spaced) into lower-case words. */
export function goWords(raw: string): string[] {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

function wordCase(word: string): string {
  if (INITIALISMS.has(word)) return word.toUpperCase();
  return word[0]!.toUpperCase() + word.slice(1);
}

/** Exported Go name: `customer_id` -> `CustomerID`, `listOrders` -> `ListOrders`. */
export function goExported(raw: string, fallback = "Value"): string {
  const words = goWords(raw);
  let name = words.map(wordCase).join("");
  if (!name) name = fallback;
  if (/^[0-9]/.test(name)) name = `V${name}`;
  return name;
}

/** Unexported Go name for a local variable: `customer_id` -> `customerID`. */
export function goLocal(raw: string, fallback = "value"): string {
  const exported = goExported(raw, fallback);
  const words = goWords(raw);
  const first = words[0];
  let name: string;
  if (first && INITIALISMS.has(first)) name = first + exported.slice(first.length);
  else name = exported[0]!.toLowerCase() + exported.slice(1);
  if (!/^[A-Za-z_]/.test(name)) name = `v${name}`;
  if (GO_KEYWORDS.has(name) || GO_PREDECLARED.has(name) || STDLIB_IMPORTS.has(name) || RESERVED_LOCALS.has(name)) name = `${name}Value`;
  return name;
}

/** Locals the generated method bodies declare themselves. */
const RESERVED_LOCALS = new Set(["ctx", "opts", "params", "body", "out", "err", "r", "s", "q", "h", "res", "req"]);

/**
 * The Go package name. One lower-case word from the API title, never a Go
 * keyword or an imported standard package. `Harbor` -> `harbor`, `Whop API` ->
 * `whop`, `GitHub v3 REST API` -> `github`.
 */
export function goPackageName(apiName: string): string {
  const words = goWords(apiName).filter((word) => !["api", "rest", "openapi", "sdk", "service", "the"].includes(word) && !/^v\d+$/.test(word));
  let name = (words.length ? words : goWords(apiName)).join("").replace(/[^a-z0-9]/g, "");
  if (!name) name = "client";
  if (/^[0-9]/.test(name)) name = `api${name}`;
  if (GO_KEYWORDS.has(name) || GO_PREDECLARED.has(name) || STDLIB_IMPORTS.has(name)) name = `${name}api`;
  return name;
}

/** `HARBOR` from `harbor`: the prefix of the customer-branded environment variables. */
export function goEnvPrefix(packageName: string): string {
  return packageName.toUpperCase();
}

/** Allocates package-level identifiers without collisions, deterministically. */
export class GoNames {
  private readonly used = new Set<string>();

  constructor(reserved: Iterable<string> = []) {
    for (const name of reserved) this.used.add(name);
  }

  has(name: string): boolean {
    return this.used.has(name);
  }

  /** Reserve `want`, or the first free `want` + suffix + n. */
  take(want: string, suffix = ""): string {
    if (!this.used.has(want)) {
      this.used.add(want);
      return want;
    }
    if (suffix && !this.used.has(`${want}${suffix}`)) {
      this.used.add(`${want}${suffix}`);
      return `${want}${suffix}`;
    }
    let n = 2;
    while (this.used.has(`${want}${suffix}${n}`)) n += 1;
    const out = `${want}${suffix}${n}`;
    this.used.add(out);
    return out;
  }
}

/** A Go string literal for any text. JSON escaping is a subset Go accepts, except
 *  for U+2028/U+2029, which Go also accepts inside interpreted literals. */
export function goString(value: string): string {
  return JSON.stringify(value);
}

/** One struct tag: `json:"name,omitempty"`. */
export function goTag(...parts: string[]): string {
  return `\`${parts.join(" ")}\``;
}

/**
 * Doc comment lines for spec prose. godoc expects the first sentence to start
 * with the symbol name. A summary that opens with a verb ("List customers")
 * becomes that sentence ("List lists customers."). Anything else keeps the
 * generated clause ("Get calls GET /v1/health.") and follows as its own
 * paragraph, so spec prose is never bent into a wrong sentence.
 */
export function goDoc(symbol: string, text: string | undefined, clause: string, indent = ""): string[] {
  const prose = sanitizeDoc(text);
  const lines: string[] = [];
  const proseLines = prose ? prose.split("\n") : [];
  const lead = proseLines[0] ?? "";
  const verb = leadingVerb(lead);
  if (verb) {
    lines.push(`${symbol} ${verb}`);
    lines.push(...proseLines.slice(1));
  } else {
    lines.push(`${symbol} ${clause}`);
    if (prose) lines.push("", ...proseLines);
  }
  return lines.map((line) => (line.trim() ? `${indent}// ${line.trimEnd()}` : `${indent}//`));
}

/**
 * Spec prose made plain for a Go doc comment, so gofmt has nothing to rewrite:
 * no indentation (gofmt would make a code block), no list markers or markdown
 * headings (gofmt would re-indent them), and every one-line paragraph ends in
 * punctuation (gofmt would turn it into a "# Heading").
 */
export function sanitizeDoc(text: string | undefined): string {
  const lines = (text ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim()
      .replace(/^#+\s*/, "")
      .replace(/^(?:[-*+\u2022]|\d+[.)])\s+/, "")
      .replace(/^\[([^\]]+)\]:\s*/, "$1: ")
      .trimEnd());
  const paragraphs: string[][] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (!line) {
      if (current.length) paragraphs.push(current);
      current = [];
      continue;
    }
    current.push(line);
  }
  if (current.length) paragraphs.push(current);
  return paragraphs
    .map((paragraph) => {
      if (paragraph.length === 1 && !/[.!?:;,)]$/.test(paragraph[0]!)) return [`${paragraph[0]}.`];
      return paragraph;
    })
    .map((paragraph) => paragraph.join("\n"))
    .join("\n\n");
}

const VERBS = /^(list|fetch|get|create|update|delete|add|remove|retrieve|return|send|start|stop|cancel|search|set|upload|download|replace|run|check|verify|refund|capture|confirm|archive|close|open|move|copy|read|write|count|find|export|import|issue|revoke|rotate|invite|accept|reject|approve|generate|register|submit|query|modify|change|enable|disable|attach|detach|link|unlink|assign|reset|resend|retry|apply|validate|void|reverse|create)\b(.*)$/i;

/** `List customers` -> `lists customers.`; undefined when the line does not open with a verb. */
function leadingVerb(text: string): string | undefined {
  const match = VERBS.exec(text.trim());
  if (!match) return undefined;
  const verb = match[1]!.toLowerCase();
  const third = /(s|sh|ch|x|z)$/.test(verb) ? `${verb}es` : /[^aeiou]y$/.test(verb) ? `${verb.slice(0, -1)}ies` : `${verb}s`;
  const sentence = `${third}${match[2] ?? ""}`.trimEnd();
  return /[.!?:]$/.test(sentence) ? sentence : `${sentence}.`;
}

/**
 * True when encoding/json can carry `name` as a struct tag name: letters,
 * digits, spaces and the punctuation its isValidTag allows. A comma would
 * split the name from its options, a quote or a backslash makes encoding/json
 * ignore the tag, and a backtick ends the raw string the tag is written in.
 */
export function goTagName(name: string): boolean {
  return /^[\p{L}\p{Nd}!#$%&()*+\-./:;<=>?@[\]^_{|}~ ]+$/u.test(name);
}
