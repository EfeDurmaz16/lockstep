/**
 * Words are the unit the naming engine works in. A name is decided once as a
 * list of lower-case words, then spelled per surface: camelCase for
 * TypeScript, snake_case for Python, Exported for Go, kebab-case for the CLI,
 * snake_case joined by underscores for MCP tool names.
 */

/** Pairs a camel-hump split tears apart that every reader sees as one word. */
const COMPOUNDS: ReadonlyArray<readonly [string, string]> = [
  ["o", "auth"],
  ["open", "id"],
  ["git", "hub"],
  ["git", "lab"],
  ["graph", "ql"],
  ["java", "script"],
  ["type", "script"],
  ["pay", "pal"],
  ["i", "os"],
  ["mac", "os"],
  ["you", "tube"],
  ["linked", "in"],
  ["m", "tls"],
];

/**
 * Go spells these as initialisms (`APIKeys`, `GetURL`, `UserID`). The list is
 * the golint one, trimmed to what an HTTP API names.
 */
const GO_INITIALISMS = new Set([
  "acl", "api", "ascii", "cpu", "css", "dns", "eof", "guid", "html", "http", "https", "id", "ip", "json",
  "jwt", "oauth", "qps", "ram", "rpc", "sdk", "sip", "sla", "smtp", "sms", "sql", "ssh", "sso", "tcp", "tls",
  "ttl", "udp", "ui", "uid", "uri", "url", "utf8", "uuid", "vm", "xml", "xsrf", "xss",
]);

/** Split any authored spelling into lower-case words. Digits stay attached to their word. */
export function words(raw: string): string[] {
  const parts = raw
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/['’]/g, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part.toLowerCase());
  const out: string[] = [];
  for (const part of parts) {
    const prev = out.at(-1);
    if (prev !== undefined && COMPOUNDS.some(([head, tail]) => head === prev && tail === part)) {
      out[out.length - 1] = `${prev}${part}`;
      continue;
    }
    out.push(part);
  }
  return out;
}

export function capitalize(word: string): string {
  return word ? `${word[0]!.toUpperCase()}${word.slice(1)}` : word;
}

export function camel(list: readonly string[]): string {
  return list.map((word, index) => (index === 0 ? word : capitalize(word))).join("");
}

export function pascal(list: readonly string[]): string {
  return list.map(capitalize).join("");
}

export function snake(list: readonly string[]): string {
  return list.join("_");
}

export function kebab(list: readonly string[]): string {
  return list.join("-");
}

/** Exported Go identifier with initialisms upper-cased. */
export function goExported(list: readonly string[]): string {
  const out = list.map((word) => (GO_INITIALISMS.has(word) ? word.toUpperCase() : capitalize(word))).join("");
  return /^[0-9]/.test(out) ? `X${out}` : out || "X";
}

/** camelCase back to words, for names that were decided before this module existed (lock pins, overrides). */
export function fromIdent(ident: string): string[] {
  return words(ident);
}

const UNINFLECTED = new Set([
  "news", "series", "species", "status", "analytics", "metrics", "settings", "sms", "dns", "tls", "https", "access",
  "address", "progress", "process", "business", "class", "bonus", "campus", "census", "chassis", "data", "media",
  "metadata", "info", "usage", "billing", "search", "this", "is", "has", "was", "does", "os", "ios", "status",
  "pass", "press", "kubernetes", "apis", "always", "plus", "minus", "bus", "gas", "alias", "atlas", "canvas", "lens",
  "focus", "bias", "basis", "corpus", "nexus", "radius", "virus", "sas", "saas", "paas", "aws", "js", "css", "sis",
  "diagnosis", "analysis", "synthesis", "thesis", "axis", "crisis", "oasis", "previous", "various", "anonymous",
  "synchronous", "asynchronous", "miscellaneous", "s", "us", "as", "vs",
]);

const IRREGULAR_SINGULAR: Readonly<Record<string, string>> = {
  people: "person",
  children: "child",
  men: "man",
  women: "woman",
  indices: "index",
  vertices: "vertex",
  matrices: "matrix",
  statuses: "status",
  aliases: "alias",
  addresses: "address",
  analyses: "analysis",
  leaves: "leaf",
  lives: "life",
  knives: "knife",
  shelves: "shelf",
  criteria: "criterion",
  phenomena: "phenomenon",
  schemata: "schema",
  quotas: "quota",
  buses: "bus",
  gases: "gas",
  canvases: "canvas",
  lenses: "lens",
  businesses: "business",
  processes: "process",
  classes: "class",
  bonuses: "bonus",
  caches: "cache",
  releases: "release",
  leases: "lease",
  purchases: "purchase",
  databases: "database",
  responses: "response",
  expenses: "expense",
  licenses: "license",
  phases: "phase",
  cases: "case",
  bases: "base",
  uses: "use",
  houses: "house",
  courses: "course",
  resources: "resource",
  sources: "source",
  devices: "device",
  services: "service",
  invoices: "invoice",
  voices: "voice",
  choices: "choice",
  prices: "price",
  notices: "notice",
  offices: "office",
  spaces: "space",
  workspaces: "workspace",
  namespaces: "namespace",
  interfaces: "interface",
  instances: "instance",
  balances: "balance",
  references: "reference",
  preferences: "preference",
  sequences: "sequence",
  audiences: "audience",
  movies: "movie",
  cookies: "cookie",
  zombies: "zombie",
  ties: "tie",
  pies: "pie",
  // `AddOns` splits to add + ons, too short for the suffix rules below.
  ons: "on",
};

/** Singular of one word. Unknown shapes come back unchanged, which is the safe answer for a name. */
export function singular(word: string): string {
  if (UNINFLECTED.has(word)) return word;
  const irregular = IRREGULAR_SINGULAR[word];
  if (irregular) return irregular;
  if (word.length <= 3) return word;
  if (word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (/(ches|shes|xes|zes|sses)$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("oes") && word.length > 4) return word.slice(0, -2);
  if (word.endsWith("s") && !word.endsWith("ss") && !word.endsWith("us") && !word.endsWith("is")) return word.slice(0, -1);
  return word;
}

/** True when the last word of a segment reads as a plural noun, which is how a path names a collection. */
export function isPlural(word: string): boolean {
  return singular(word) !== word;
}

/** Singular of a multi-word name: only the head noun (the last word) inflects. */
export function singularWords(list: readonly string[]): string[] {
  if (!list.length) return [];
  return [...list.slice(0, -1), singular(list.at(-1)!)];
}

/** Two words name the same thing when they agree after singularizing. */
export function sameStem(left: string, right: string): boolean {
  return left === right || singular(left) === singular(right);
}

/**
 * Words a language refuses in member position. TypeScript refuses nothing
 * there (`client.items.delete()` is legal), so only the class constructor is
 * held back. Python refuses its keywords and gets the PEP 8 trailing
 * underscore. Go members are exported, so no keyword can match. The Python
 * target profile escapes member names with this set (src/client/targets/registry.ts).
 */
export const PY_MEMBER_KEYWORDS: ReadonlySet<string> = new Set([
  "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else", "except",
  "False", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "None", "nonlocal", "not",
  "or", "pass", "raise", "return", "True", "try", "while", "with", "yield", "match", "case",
]);

export function tsMember(list: readonly string[]): string {
  const ident = camel(list) || "op";
  const safe = /^[0-9]/.test(ident) ? `op${capitalize(ident)}` : ident;
  return safe === "constructor" ? "construct" : safe;
}

export function pyMember(list: readonly string[]): string {
  const ident = snake(list) || "op";
  const safe = /^[0-9]/.test(ident) ? `op_${ident}` : ident;
  return PY_MEMBER_KEYWORDS.has(safe) ? `${safe}_` : safe;
}

/** `HARBOR_API_KEY` from `["harbor", "api", "key"]`: the spelling of an environment variable. */
export function screaming(list: readonly string[]): string {
  return list.join("_").toUpperCase();
}

/** Unexported Go identifier: the exported spelling with its first word lower-cased, an initialism whole (`["id", "list"]` is `idList`, `["customer", "id"]` is `customerID`). */
export function goUnexported(list: readonly string[]): string {
  const exported = goExported(list);
  const first = list[0];
  if (first !== undefined && GO_INITIALISMS.has(first) && exported.startsWith(first.toUpperCase())) return first + exported.slice(first.length);
  return exported ? `${exported[0]!.toLowerCase()}${exported.slice(1)}` : "x";
}

/**
 * The TypeScript spelling of a member that was decided as a camelCase string
 * (a lock pin, an override, a GraphQL field). Keeps the authored casing and
 * only repairs what cannot be an identifier.
 */
export function tsMemberIdent(raw: string): string {
  // A trailing underscore survives: older lockfiles pinned `delete_`, and a pin is kept verbatim.
  let value = raw.replace(/[^A-Za-z0-9_$]/g, "_").replace(/_+/g, "_").replace(/^_+/, "");
  if (!value) value = "op";
  if (/^[0-9]/.test(value)) value = `op${capitalize(value)}`;
  return value === "constructor" ? "construct" : value;
}
