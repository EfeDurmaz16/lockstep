// Template against template: which rows of a route table does a path template with holes match.
// matchRoute answers the same question for a concrete request path; a reader holds templates
// ("/v1/customers/{id}") read from SDK source, and the reference holds templates too. Built on the
// rows of a kernel RouteTable and on cleanPath and unifyHoles; it compiles no regular expression
// per route and keeps no second concrete-path matcher.
import type { RouteTable } from "./route.js";
import { cleanPath, unifyHoles } from "./route.js";

export interface TemplateMatchOptions {
  /** Server or version prefixes the SDK side may carry or lack ("/v1", "/api/v2"). Tried with and without each. */
  basePaths?: readonly string[];
  /** Default true. Static segments compare case-insensitively. */
  caseInsensitive?: boolean;
  /** Default true. One hole on one side may stand for one literal segment on the other. */
  holeForLiteral?: boolean;
  /** Verbs an API treats as the same call ({ PUT: ["PATCH"] }). From configuration only, never inferred. */
  verbSynonyms?: Readonly<Record<string, readonly string[]>>;
}

export type TemplateMatch<T> =
  | { kind: "exact"; value: T; template: string }
  | { kind: "hole-literal"; value: T; template: string; holes: number }
  | { kind: "wrong-verb"; value: T; template: string; allowed: string[] }
  | { kind: "near"; value: T; template: string; differs: "prefix" | "one-segment" }
  | { kind: "none" };

type Seg = { lit: string } | { hole: true } | { mixed: string; parts: string[] };

interface Row<T> {
  value: T;
  method: string;
  template: string;
  /** The row's segments, then the same with each base path it starts with removed. */
  variants: Seg[][];
}

/** Holes, a query suffix and slashes normalized; cleanPath first, a plain fallback for what it refuses. */
function normalize(template: string): string {
  const unified = unifyHoles(template.trim());
  const cleaned = cleanPath(unified);
  if (cleaned) return cleaned.path;
  const withoutQuery = unified.split(/[?#]/, 1)[0] ?? "";
  const slashed = (withoutQuery.startsWith("/") ? withoutQuery : `/${withoutQuery}`).replace(/\/{2,}/g, "/");
  return slashed.length > 1 ? slashed.replace(/\/+$/, "") : slashed;
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function segmentsOf(path: string): Seg[] {
  if (path === "/" || path === "") return [];
  return path
    .slice(1)
    .split("/")
    .map((part): Seg => {
      if (/^\{[^}]*\}$/.test(part)) return { hole: true };
      if (!part.includes("{")) return { lit: decode(part) };
      return { mixed: part.replace(/\{[^}]*\}/g, "{}"), parts: part.split(/\{[^}]*\}/).map(decode) };
    });
}

function baseSegments(basePaths: readonly string[] | undefined): Seg[][] {
  const out: Seg[][] = [];
  for (const base of basePaths ?? []) {
    const segments = segmentsOf(normalize(base));
    if (segments.length && segments.every((segment) => "lit" in segment)) out.push(segments);
  }
  // Longest first, so "/api/v2" is tried before "/api".
  return out.sort((a, b) => b.length - a.length);
}

function sameLiteral(a: string, b: string, fold: boolean): boolean {
  return fold ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** The segment lists of one side: as written, and with each base path it starts with removed. */
function variantsOf(segments: Seg[], bases: Seg[][], fold: boolean): Seg[][] {
  const out = [segments];
  for (const base of bases) {
    if (base.length > segments.length) continue;
    const starts = base.every((segment, index) => {
      const own = segments[index]!;
      return "lit" in own && "lit" in segment && sameLiteral(own.lit, segment.lit, fold);
    });
    if (starts) out.push(segments.slice(base.length));
  }
  return out;
}

/** A literal against a mixed segment ("{id}.json"): its static parts in order with something between. */
function literalFitsMixed(literal: string, parts: readonly string[], fold: boolean): boolean {
  const text = fold ? literal.toLowerCase() : literal;
  let at = 0;
  for (let index = 0; index < parts.length; index += 1) {
    const part = fold ? parts[index]!.toLowerCase() : parts[index]!;
    if (index === 0) {
      if (!text.startsWith(part)) return false;
      at = part.length;
      continue;
    }
    const found = index === parts.length - 1 ? (text.endsWith(part) && text.length - part.length > at ? text.length - part.length : -1) : text.indexOf(part, at + 1);
    if (found < 0) return false;
    at = found + part.length;
  }
  return true;
}

interface SegmentResult {
  ok: boolean;
  /** Hole-for-literal substitutions used. */
  holes: number;
  /** Literal-against-literal segments that differ. */
  differing: number;
  /** Literal-against-literal segments that are equal. */
  equal: number;
}

/** Compare two segment lists of the same length; `differing` lets the near rule count mismatches. */
function compareSegments(a: readonly Seg[], b: readonly Seg[], fold: boolean, holeForLiteral: boolean): SegmentResult {
  const result: SegmentResult = { ok: true, holes: 0, differing: 0, equal: 0 };
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index]!;
    const right = b[index]!;
    if ("lit" in left && "lit" in right) {
      if (sameLiteral(left.lit, right.lit, fold)) result.equal += 1;
      else {
        result.differing += 1;
        result.ok = false;
      }
      continue;
    }
    if ("hole" in left && "hole" in right) continue;
    if ("mixed" in left && "mixed" in right) {
      if (!sameLiteral(left.mixed, right.mixed, fold)) result.ok = false;
      continue;
    }
    // A hole against a literal or a mixed segment, or a literal against a mixed segment.
    const literal = "lit" in left ? left.lit : "lit" in right ? right.lit : undefined;
    const mixed = "mixed" in left ? left : "mixed" in right ? right : undefined;
    if (literal !== undefined && mixed !== undefined && !literalFitsMixed(literal, mixed.parts, fold)) {
      result.ok = false;
      continue;
    }
    if (!holeForLiteral) {
      result.ok = false;
      continue;
    }
    result.holes += 1;
  }
  return result;
}

/** Best path match of two sides over every base-path variant pair: fewest holes wins. */
function pathMatch(sdk: readonly Seg[][], row: readonly Seg[][], fold: boolean, holeForLiteral: boolean): { holes: number } | undefined {
  let best: { holes: number } | undefined;
  for (const left of sdk) {
    for (const right of row) {
      if (left.length !== right.length) continue;
      const result = compareSegments(left, right, fold, holeForLiteral);
      if (result.ok && (!best || result.holes < best.holes)) best = { holes: result.holes };
    }
  }
  return best;
}

/** Near: one side equals the other after dropping one or two leading static segments, or one static segment differs. */
function nearMatch(sdk: readonly Seg[][], row: readonly Seg[][], fold: boolean, holeForLiteral: boolean): "prefix" | "one-segment" | undefined {
  for (const left of sdk) {
    for (const right of row) {
      const [long, short] = left.length >= right.length ? [left, right] : [right, left];
      const extra = long.length - short.length;
      if ((extra === 1 || extra === 2) && short.length > 0 && long.slice(0, extra).every((segment) => "lit" in segment)) {
        // The rest must share a static segment: "/orders/{id}" minus "orders" is "/{id}", which is not near "/charges".
        const rest = compareSegments(long.slice(extra), short, fold, holeForLiteral);
        if (rest.ok && rest.equal >= 1) return "prefix";
      }
    }
  }
  for (const left of sdk) {
    for (const right of row) {
      if (left.length !== right.length || left.length < 2) continue;
      const result = compareSegments(left, right, fold, holeForLiteral);
      if (!result.ok && result.differing === 1 && result.equal >= 1 && onlyLiteralMismatch(left, right, fold, holeForLiteral)) return "one-segment";
    }
  }
  return undefined;
}

/** True when every segment pair except literal-against-literal ones matches under the normal rules. */
function onlyLiteralMismatch(a: readonly Seg[], b: readonly Seg[], fold: boolean, holeForLiteral: boolean): boolean {
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index]!;
    const right = b[index]!;
    if ("lit" in left && "lit" in right) continue;
    if (!compareSegments([left], [right], fold, holeForLiteral).ok) return false;
  }
  return true;
}

function verbsAgree(a: string, b: string, synonyms: TemplateMatchOptions["verbSynonyms"]): boolean {
  if (a === b) return true;
  if (!synonyms) return false;
  const upper = (list: readonly string[] | undefined): string[] => (list ?? []).map((verb) => verb.toUpperCase());
  const entry = (verb: string): readonly string[] | undefined => Object.entries(synonyms).find(([key]) => key.toUpperCase() === verb)?.[1];
  return upper(entry(a)).includes(b) || upper(entry(b)).includes(a);
}

const ROWS = new WeakMap<object, Map<string, Row<unknown>[]>>();

function compiledRows<T>(table: RouteTable<T>, bases: Seg[][], fold: boolean, cacheKey: string): Row<T>[] {
  let byKey = ROWS.get(table);
  if (!byKey) {
    byKey = new Map();
    ROWS.set(table, byKey);
  }
  const cached = byKey.get(cacheKey);
  if (cached) return cached as Row<T>[];
  const rows = table.rows.map((row): Row<T> => ({ value: row.value, method: row.method.toUpperCase(), template: row.path, variants: variantsOf(segmentsOf(normalize(row.path)), bases, fold) }));
  byKey.set(cacheKey, rows as Row<unknown>[]);
  return rows;
}

const KIND_RANK: Record<Exclude<TemplateMatch<unknown>["kind"], "none">, number> = { exact: 0, "hole-literal": 1, "wrong-verb": 2, near: 3 };

/** Best match first: exact, then hole-literal with the fewest holes, then wrong-verb, then near. Ties keep table order. */
export function matchTemplate<T>(table: RouteTable<T>, verb: string, template: string, options: TemplateMatchOptions = {}): TemplateMatch<T>[] {
  const fold = options.caseInsensitive ?? true;
  const holeForLiteral = options.holeForLiteral ?? true;
  const bases = baseSegments(options.basePaths);
  const rows = compiledRows(table, bases, fold, `${fold}|${bases.map((base) => base.map((segment) => ("lit" in segment ? segment.lit : "")).join("/")).join(",")}`);
  const sdk = variantsOf(segmentsOf(normalize(template)), bases, fold);
  const wanted = verb.trim().toUpperCase();

  type Ranked = { match: Exclude<TemplateMatch<T>, { kind: "none" }>; holes: number; order: number };
  const ranked: Ranked[] = [];
  /** Per template: rows whose path matched, and whether one of them took the verb. */
  const byTemplate = new Map<string, { rows: Array<{ row: Row<T>; order: number; holes: number }>; verbMatched: boolean }>();
  rows.forEach((row, order) => {
    const path = pathMatch(sdk, row.variants, fold, holeForLiteral);
    if (path) {
      const entry = byTemplate.get(row.template) ?? { rows: [], verbMatched: false };
      entry.rows.push({ row, order, holes: path.holes });
      byTemplate.set(row.template, entry);
      if (verbsAgree(wanted, row.method, options.verbSynonyms)) {
        entry.verbMatched = true;
        const match: Ranked["match"] = path.holes === 0 ? { kind: "exact", value: row.value, template: row.template } : { kind: "hole-literal", value: row.value, template: row.template, holes: path.holes };
        ranked.push({ match, holes: path.holes, order });
      }
      return;
    }
    if (!verbsAgree(wanted, row.method, options.verbSynonyms)) return;
    const differs = nearMatch(sdk, row.variants, fold, holeForLiteral);
    if (differs) ranked.push({ match: { kind: "near", value: row.value, template: row.template, differs }, holes: 0, order });
  });
  for (const [templateText, entry] of byTemplate) {
    if (entry.verbMatched) continue;
    const first = entry.rows[0]!;
    const allowed = [...new Set(entry.rows.map((item) => item.row.method))].sort();
    ranked.push({ match: { kind: "wrong-verb", value: first.row.value, template: templateText, allowed }, holes: first.holes, order: first.order });
  }
  ranked.sort((a, b) => KIND_RANK[a.match.kind] - KIND_RANK[b.match.kind] || (a.match.kind === "hole-literal" ? a.holes - b.holes : 0) || a.order - b.order);
  return ranked.map((entry) => entry.match);
}

/** The static segments of a template in order, lower case: "/v1/customers/{id}/cards" gives ["v1", "customers", "cards"]. */
export function staticSegments(template: string): string[] {
  const out: string[] = [];
  for (const part of normalize(template).split("/")) {
    if (!part || /^\{[^}]*\}$/.test(part)) continue;
    const rest = decode(part.replace(/\{[^}]*\}/g, ""));
    if (/[A-Za-z0-9]/.test(rest)) out.push(rest.toLowerCase());
  }
  return out;
}
