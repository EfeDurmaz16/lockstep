// Placeholders in a docs block: the parts of an example a reader must fill in before it runs. One lexicon
// (design PR 9 section 3.6) read by the model, the lowering and the judges, so every stage agrees on what
// is a placeholder and what is a literal the docs promise.
import type { DocBlock, DocValue, Hole } from "./types.js";

type Syntax = DocBlock["syntax"];

/** One row of the lexicon: a pattern, which syntaxes it applies to, and how a match names and types itself. */
export interface HolePattern {
  id: string;
  re: RegExp;
  /** Undefined: every syntax. */
  syntaxes?: readonly Syntax[];
  /** The group holding the hole's name; 0 means the whole match. */
  nameGroup: number;
  /** The group holding the raw placeholder when it is narrower than the match ("string" without its quotes). */
  rawGroup?: number;
  /** A kind fixed by the pattern; otherwise the kind is decided from the name and the context. */
  kind?: Hole["kind"];
  /** Drops a match (an HTML tag, a word that only looks like a placeholder). */
  reject?: (name: string, match: RegExpExecArray) => boolean;
}

const NOT_CODE: readonly Syntax[] = ["curl", "http", "shell", "json", "text"];

/** Tag names that read as <name> placeholders but are markup in a string ("<p>", "<strong>"). */
const HTML_TAGS = new Set(
  "a abbr b body br button code div em footer form h1 h2 h3 h4 h5 h6 head header hr html i img input label li link main meta nav ol option p pre script section select small span strong style sub sup table tbody td template textarea th thead title tr u ul".split(" "),
);

/** Prefixes of literal tokens that are credentials ("re_xxxxxxxxx", "sk_test_..."). */
const CREDENTIAL_PREFIXES = new Set(["sk", "pk", "rk", "re", "key", "api", "token", "secret", "whsec", "ghp", "gho", "xoxb", "xoxp", "pat", "tok"]);

/** In lexicon order: an earlier row claims its characters first. */
export const HOLE_PATTERNS: readonly HolePattern[] = [
  { id: "angle-double", re: /<<\s*([A-Za-z_][\w -]*?)\s*>>/g, nameGroup: 1 },
  { id: "mustache", re: /\{\{\s*([A-Za-z_$][\w.$-]*)\s*\}\}/g, nameGroup: 1 },
  { id: "dollar-brace", re: /\$\{([A-Za-z_]\w*)\}/g, nameGroup: 1 },
  { id: "dollar-shell", re: /\$([A-Za-z_]\w*)/g, nameGroup: 1, syntaxes: NOT_CODE },
  { id: "dollar-env", re: /\$([A-Z][A-Z0-9_]+)\b/g, nameGroup: 1, syntaxes: ["code"] },
  {
    id: "angle",
    re: /(?<![\w<])<([A-Za-z_][\w -]*\w)>(?!>)/g,
    nameGroup: 1,
    reject: (name) => HTML_TAGS.has(name.toLowerCase()),
  },
  { id: "brace", re: /(?<![{$\w])\{([A-Za-z_][\w.-]*)\}(?!\})/g, nameGroup: 1, syntaxes: NOT_CODE },
  { id: "brace-path", re: /(?<=\/)\{([A-Za-z_][\w.-]*)\}(?!\})/g, nameGroup: 1, syntaxes: ["code"] },
  { id: "colon-path", re: /(?<=\/):([A-Za-z_]\w*)/g, nameGroup: 1 },
  { id: "your", re: /\b(?:YOUR|Your|your)[_-][A-Za-z0-9_-]*[A-Za-z0-9]/g, nameGroup: 0 },
  { id: "token-test-live", re: /\b(?:sk|pk|rk)_(?:test|live)_[A-Za-z0-9]+/g, nameGroup: 0, kind: "credential" },
  {
    id: "token",
    re: /\b([a-z]{2,6})_(?:(?:test|live)_)?([A-Za-z0-9]{3,})\b/g,
    nameGroup: 0,
    // A snake_case word ("first_page") is not a token: the tail must hold a digit or be a run of x.
    reject: (_name, match) => !/\d/.test(match[2]!) && !/^x{3,}$/i.test(match[2]!),
  },
  // A bare UPPER_SNAKE value in a URL, query or form field ("code=AUTHORIZATION_CODE", "key:CLIENT_SECRET").
  { id: "upper-snake", re: /(?<=[=/:])[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g, nameGroup: 0, syntaxes: ["curl", "http", "shell", "text"] },
  { id: "string-default", re: /"(string)"/g, nameGroup: 1, rawGroup: 1, kind: "value" },
  { id: "x-run", re: /\b[xX]{4,}(?:[-_][xX]{2,})*\b/g, nameGroup: 0, kind: "value" },
];

const CREDENTIAL_NAME = /(api[_-]?key|apikey|token|secret|password|passwd|^auth$|auth[_-]?(?:key|header)|bearer|credential|access[_-]?key|private[_-]?key)/i;
/** Matched against the field the hole is the value of: a header, an option or a form pair. */
const CREDENTIAL_CONTEXT = /(authorization\s*:|x-api-key\s*:|api[-_]?key\s*[:=]|bearer\s+|token\s*[:=]|secret\s*[:=]|password\s*[:=]|(?:^|\s)-u\s|--user\b)/i;
const ID_NAME = /(^id$|[_-]id$|[a-z]Id$|ID$|[_-]ids$|[a-z]Ids$|uuid)/;
const HOST_NAME = /(^host$|hostname|base[_-]?url|baseurl|^url$|api[_-]?url|server|endpoint|origin|^domain$)/i;

function kindOf(name: string, raw: string, code: string, start: number, pattern: HolePattern, match: RegExpExecArray): Hole["kind"] {
  if (pattern.kind) return pattern.kind;
  if (pattern.id === "token") return CREDENTIAL_PREFIXES.has(match[1]!) || /_(test|live)_/.test(raw) ? "credential" : "id";
  if (CREDENTIAL_NAME.test(name)) return "credential";
  // The header or option the hole sits in: back to the quote that opens its string, or to the line start.
  const lineStart = code.lastIndexOf("\n", start - 1) + 1;
  const quoteStart = Math.max(code.lastIndexOf("'", start - 1), code.lastIndexOf('"', start - 1)) + 1;
  const field = code.slice(Math.max(lineStart, quoteStart), start).split(/[&?,;]/).pop() ?? "";
  if (CREDENTIAL_CONTEXT.test(field)) return "credential";
  if (ID_NAME.test(name)) return "id";
  if (HOST_NAME.test(name)) return "host";
  // In the host position of a URL: right after the scheme, or first in a word and followed by a path.
  const before = code.slice(Math.max(0, start - 3), start);
  if (before === "://") return "host";
  const after = code[start + raw.length];
  if (after === "/" && (start === 0 || /[\s'"`=(]/.test(code[start - 1]!))) return "host";
  return "value";
}

/**
 * <<NAME>>, <name>, {{name}}, {name}, :name, $NAME, ${NAME}, YOUR_API_KEY, sk_test_..., re_123..., "string" and xxxx runs.
 * Kind "credential" when the name or the header it sits in says so. Holes never overlap; sorted by start.
 * "123 where the schema says string" needs the schema and is left to the judges.
 */
export function findHoles(code: string, syntax: Syntax): Hole[] {
  const claimed: Array<[number, number]> = [];
  const free = (start: number, end: number) => claimed.every(([a, b]) => end <= a || start >= b);
  const out: Hole[] = [];
  for (const pattern of HOLE_PATTERNS) {
    if (pattern.syntaxes && !pattern.syntaxes.includes(syntax)) continue;
    const re = new RegExp(pattern.re.source, pattern.re.flags);
    for (let match = re.exec(code); match; match = re.exec(code)) {
      if (match[0].length === 0) {
        re.lastIndex += 1;
        continue;
      }
      const raw = pattern.rawGroup !== undefined ? match[pattern.rawGroup]! : match[0];
      const start = match.index + (pattern.rawGroup !== undefined ? match[0].indexOf(raw) : 0);
      const end = start + raw.length;
      const name = (pattern.nameGroup === 0 ? match[0] : match[pattern.nameGroup]!).trim();
      if (pattern.reject?.(name, match)) continue;
      if (!free(match.index, match.index + match[0].length)) continue;
      claimed.push([match.index, match.index + match[0].length]);
      out.push({ raw, kind: kindOf(name, raw, code, start, pattern, match), name, start, end });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * The holes of one block as the lowering sees them: the lexicon's holes, plus a hole a lowering adds for a
 * value only the snippet computes (an unresolved variable). Indexes are stable: an added hole goes last.
 */
export interface HoleTable {
  readonly holes: readonly Hole[];
  /** A string the docs write: a hole when it is exactly one placeholder, else a literal. */
  value(text: string): DocValue;
  /** The index of the hole with this raw text, adding one (found in the code, or at the end) when there is none. */
  add(raw: string, name: string): number;
}

export function holeTable(code: string, holes: readonly Hole[]): HoleTable {
  const list = [...holes];
  const byRaw = new Map<string, number>();
  list.forEach((hole, index) => {
    if (!byRaw.has(hole.raw)) byRaw.set(hole.raw, index);
  });
  return {
    holes: list,
    value(text) {
      const index = byRaw.get(text.trim());
      return index === undefined ? { t: "lit", v: text } : { t: "hole", hole: index };
    },
    add(raw, name) {
      const known = byRaw.get(raw);
      if (known !== undefined) return known;
      const at = code.indexOf(raw);
      const start = at === -1 ? code.length : at;
      const kind: Hole["kind"] = CREDENTIAL_NAME.test(name) ? "credential" : ID_NAME.test(name) ? "id" : HOST_NAME.test(name) ? "host" : "value";
      list.push({ raw, kind, name, start, end: at === -1 ? code.length : at + raw.length });
      byRaw.set(raw, list.length - 1);
      return list.length - 1;
    },
  };
}

/** A JSON value read from a docs block, with each string that is exactly one placeholder turned into a hole. Key order kept. */
export function docValueOf(value: unknown, table: HoleTable): DocValue {
  if (value === null) return { t: "lit", v: null };
  if (typeof value === "string") return table.value(value);
  if (typeof value === "number" || typeof value === "boolean") return { t: "lit", v: value };
  if (Array.isArray(value)) return { t: "arr", items: value.map((item) => docValueOf(item, table)) };
  if (typeof value === "object") return { t: "obj", fields: Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, docValueOf(item, table)]) };
  return { t: "lit", v: String(value) };
}

/** Replaces each hole's raw text in a URL or path with "{name}", so a holed path reads as a template. */
export function templateOf(text: string, holes: readonly Hole[]): string {
  let out = text;
  for (const hole of [...holes].sort((a, b) => b.raw.length - a.raw.length)) {
    if (hole.kind === "credential" || !out.includes(hole.raw)) continue;
    const name = (hole.name ?? "value").replace(/[^\w.-]/g, "_") || "value";
    out = out.split(hole.raw).join(`{${name}}`);
  }
  return out;
}

/** The value of a hole from --set, by its name or its raw text. The one --set lookup of the judges. */
export function holeValue(hole: Hole, set: Readonly<Record<string, string>>): string | undefined {
  if (hole.name !== undefined && Object.hasOwn(set, hole.name)) return set[hole.name];
  return Object.hasOwn(set, hole.raw) ? set[hole.raw] : undefined;
}
