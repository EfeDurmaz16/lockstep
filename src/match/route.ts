// The one verb plus path-template matcher, and the generic path helpers every reader shares.
// The path helpers moved here unchanged from src/routes/normalize.ts, which keeps only the
// name heuristics (identWords, verbFromName and the receiver tests).

export type HttpVerb = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";

export const HTTP_VERBS: readonly HttpVerb[] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"];

const VERB_SET = new Set<string>(HTTP_VERBS);

export function asVerb(text: string | undefined): HttpVerb | undefined {
  if (!text) return undefined;
  const upper = text.toUpperCase();
  if (VERB_SET.has(upper)) return upper as HttpVerb;
  return undefined;
}

/** A leading hole only stands for the host when its name says so: {baseUrl}, {self.api_base}, {BASE}. */
const HOST_HOLE = /base|url|uri|host|endpoint|origin|server|domain|root|api|prefix|address/i;

export interface CleanPath {
  path: string;
  /** Static query keys found after ? in the raw template. */
  query: string[];
  /** "absolute" paths started with / or a host; "relative" ones did not. */
  kind: "absolute" | "relative";
}

const RELATIVE_PATH = /^[A-Za-z0-9_.~{}-]+(\/[A-Za-z0-9_.~{}:-]*)*$/;

/**
 * Reduce a raw template to a comparable path, or undefined when the text is not
 * a path at all. Handles full URLs, a base-URL hole in front, query suffixes,
 * and a query hole glued to the last segment (`/templates{query}`).
 */
export function cleanPath(raw: string): CleanPath | undefined {
  let text = raw.trim();
  if (!text || /\s/.test(text)) return undefined;
  let kind: CleanPath["kind"] = "relative";
  const url = /^https?:\/\/[^/]+(\/.*)?$/i.exec(text);
  if (url) {
    text = url[1] ?? "/";
    kind = "absolute";
  } else if (/^(\{[^}]+\})+\//.test(text)) {
    // `${this.baseUrl}/notes/${id}`: the leading hole is the host, not a path parameter. Any other
    // leading hole (`Inbox::path($id) . '/drafts'`, `${cardId}/orders`) is a path prefix this
    // reader cannot see, so the path is unknown rather than shorter than it really is.
    const holes = /^(\{[^}]+\})+/.exec(text)![0];
    if (!HOST_HOLE.test(holes)) return undefined;
    text = text.slice(holes.length);
    kind = "absolute";
  } else if (text.startsWith("/")) {
    kind = "absolute";
  }
  const [beforeQuery, queryText] = splitOnce(text, "?");
  const query = queryText
    ? queryText
        .split("&")
        .map((pair) => pair.split("=")[0] ?? "")
        .filter((key) => /^[A-Za-z_][A-Za-z0-9_.[\]-]*$/.test(key))
    : [];
  let path = beforeQuery;
  // A hole glued to the end of a static segment is a query or suffix, not a path parameter.
  path = path.replace(/([A-Za-z0-9_-])\{[^}/]+\}$/, "$1");
  path = path.replace(/\/{2,}/g, "/");
  if (path.length > 1) path = path.replace(/\/+$/, "");
  if (kind === "relative") {
    if (!RELATIVE_PATH.test(path)) return undefined;
    path = `/${path}`;
  } else if (!/^\/[A-Za-z0-9_.~{}:@%/$+,;=*()!'-]*$/.test(path)) {
    return undefined;
  }
  // A path that is only holes says nothing about the route.
  if (!/[A-Za-z0-9]/.test(path.replace(/\{[^}]*\}/g, ""))) return undefined;
  return { path, query, kind };
}

function splitOnce(text: string, separator: string): [string, string | undefined] {
  const index = text.indexOf(separator);
  return index === -1 ? [text, undefined] : [text.slice(0, index), text.slice(index + 1)];
}

export function pathParams(path: string): string[] {
  return [...path.matchAll(/\{([^}]*)\}/g)].map((match) => match[1] ?? "");
}

/** Convert :id, <id>, [id] and {id} notations to {id}. */
export function unifyHoles(path: string): string {
  return path
    .replace(/\/:([A-Za-z_][A-Za-z0-9_]*)/g, "/{$1}")
    .replace(/<([A-Za-z_][A-Za-z0-9_ -]*)>/g, "{$1}")
    .replace(/\[([A-Za-z_][A-Za-z0-9_]*)\]/g, "{$1}");
}

/** Path with every hole anonymized: /form/{formID}/files to /form/{}/files. */
export function pathShape(path: string): string {
  const shaped = unifyHoles(path).replace(/\{[^}]*\}/g, "{}");
  return shaped.length > 1 ? shaped.replace(/\/+$/, "") : shaped;
}

export function routeShape(verb: HttpVerb, path: string): string {
  return `${verb} ${pathShape(path)}`;
}

/** Parameter names compare without case, underscores or dashes: order_by equals orderBy. */
export function paramKey(name: string): string {
  return name.replace(/\[\]$/, "").replace(/[_-]/g, "").toLowerCase();
}

// ---------------------------------------------------------------------------
// The matcher: which template row does a concrete request hit.

export interface RouteRow<T> {
  method: string;
  path: string;
  value: T;
}

export interface RouteTable<T> {
  readonly size: number;
  readonly rows: readonly RouteRow<T>[];
}

/** path is the request path as it matched the template: trimmed, with a server base stripped or put in front. */
export type RouteMatch<T> =
  | { kind: "match"; value: T; template: string; params: Record<string, string>; path: string }
  | { kind: "wrong-method"; template: string; allowed: string[]; path: string }
  | { kind: "none" };

type Segment = { literal: string } | { hole: string } | { mixed: RegExp; names: string[] };

interface CompiledRow<T> {
  row: RouteRow<T>;
  method: string;
  segments: Segment[];
  /** One digit per segment: 2 literal, 1 mixed, 0 hole. Compared left to right. */
  rank: number[];
}

interface Table<T> extends RouteTable<T> {
  readonly compiled: readonly CompiledRow<T>[];
  readonly basePaths: readonly string[];
  readonly prependBase: boolean;
}

export interface RouteTableOptions {
  /** Server prefixes ("/v1", "/api/v2") a request path may carry in front of the template. */
  basePaths?: readonly string[];
  /**
   * Also try the request path with a base prefix put in front, for templates that carry the
   * prefix while the request (a docs example) leaves it out. Off by default: a request on the
   * wire carries what it carries.
   */
  prependBase?: boolean;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function trimPath(path: string): string {
  const withSlash = path.startsWith("/") ? path : `/${path}`;
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, "") : withSlash;
}

function splitSegments(path: string): string[] {
  const trimmed = trimPath(path);
  return trimmed === "/" ? [] : trimmed.slice(1).split("/");
}

function compileSegment(unified: string): Segment {
  const whole = /^\{([^}]*)\}$/.exec(unified);
  if (whole) return { hole: whole[1] ?? "" };
  if (!unified.includes("{")) return { literal: unified };
  const names: string[] = [];
  let source = "";
  let rest = unified;
  for (let match = /\{([^}]*)\}/.exec(rest); match; match = /\{([^}]*)\}/.exec(rest)) {
    source += escapeRegExp(rest.slice(0, match.index));
    source += "([^/]+?)";
    names.push(match[1] ?? "");
    rest = rest.slice(match.index + match[0].length);
  }
  source += escapeRegExp(rest);
  return { mixed: new RegExp(`^${source}$`), names };
}

function compareRank(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const diff = (b[i] ?? -1) - (a[i] ?? -1);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * A route table. basePaths are server prefixes ("/v1", "/api/v2") a request path may carry in
 * front of the template; prependBase also tries the prefix put in front of a request that lacks it.
 */
export function compileRoutes<T>(rows: readonly RouteRow<T>[], options: RouteTableOptions = {}): RouteTable<T> {
  const compiled = rows.map((row): CompiledRow<T> => {
    const segments = splitSegments(unifyHoles(row.path)).map(compileSegment);
    return {
      row,
      method: row.method.toUpperCase(),
      segments,
      rank: segments.map((segment) => ("literal" in segment ? 2 : "mixed" in segment ? 1 : 0)),
    };
  });
  const basePaths = [...new Set((options.basePaths ?? []).map(trimPath).filter((base) => base !== "/"))].sort((a, b) => b.length - a.length);
  const table: Table<T> = { size: rows.length, rows: [...rows], compiled, basePaths, prependBase: options.prependBase ?? false };
  return table;
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function matchSegments(segments: readonly Segment[], parts: readonly string[]): Record<string, string> | undefined {
  if (segments.length !== parts.length) return undefined;
  const params: Record<string, string> = {};
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i]!;
    const part = parts[i]!;
    if ("literal" in segment) {
      if (decode(part) !== decode(segment.literal)) return undefined;
    } else if ("hole" in segment) {
      if (part === "") return undefined;
      params[segment.hole] = decode(part);
    } else {
      // A client may percent-encode the literal text of a mixed segment (`1%3Aactivate` for
      // `{id}:activate`): try the segment as sent, then decoded.
      const raw = segment.mixed.exec(part);
      const decoded = raw ? undefined : segment.mixed.exec(decode(part));
      const found = raw ?? decoded;
      if (!found) return undefined;
      segment.names.forEach((name, index) => {
        const value = found[index + 1] ?? "";
        params[name] = raw ? decode(value) : value;
      });
    }
  }
  return params;
}

interface Candidate {
  parts: string[];
  /** The base prefix's segments, counted as literal matches in front of the template (a stripped base). */
  prefix: number;
  /** 0 the path as sent, 1 a base prefix stripped, 2 a base prefix put in front. Breaks rank ties only. */
  variant: number;
}

/** The request path, the path with each base prefix it carries removed, and (prependBase) with one put in front. */
function candidatePaths(rawPath: string, table: Table<unknown>): Candidate[] {
  const withoutQuery = rawPath.split(/[?#]/, 1)[0] ?? "";
  const path = trimPath(withoutQuery);
  const out: Candidate[] = [{ parts: splitSegments(path), prefix: 0, variant: 0 }];
  for (const base of table.basePaths) {
    const prefix = splitSegments(base).length;
    if (path === base) out.push({ parts: [], prefix, variant: 1 });
    else if (path.startsWith(`${base}/`)) out.push({ parts: splitSegments(path.slice(base.length)), prefix, variant: 1 });
    else if (table.prependBase) out.push({ parts: splitSegments(`${base}${path === "/" ? "" : path}`), prefix: 0, variant: 2 });
  }
  return out;
}

interface Hit<T> {
  entry: CompiledRow<T>;
  params: Record<string, string>;
  /** The candidate path that matched, as sent (not decoded). */
  path: string;
  /** Literal 2, mixed 1, hole 0 per segment, a stripped base counted literal; compared left to right. */
  rank: number[];
  variant: number;
  order: number;
}

/**
 * Every row whose template matches the path, most specific first: literal segments beat holes left
 * to right over every base-path variant together (a stripped server base counts as literal), then
 * the path as sent before a stripped or prepended one, then row order.
 */
function hitsOf<T>(table: RouteTable<T>, rawPath: string): Hit<T>[] {
  const own = table as Table<T>;
  const full = own.compiled ? own : (compileRoutes(table.rows) as Table<T>);
  const hits: Hit<T>[] = [];
  for (const candidate of candidatePaths(rawPath, full as Table<unknown>)) {
    full.compiled.forEach((entry, order) => {
      const params = matchSegments(entry.segments, candidate.parts);
      if (params) hits.push({ entry, params, path: `/${candidate.parts.join("/")}`, rank: [...Array<number>(candidate.prefix).fill(2), ...entry.rank], variant: candidate.variant, order });
    });
  }
  return hits.sort((a, b) => compareRank(a.rank, b.rank) || a.variant - b.variant || a.order - b.order);
}

const sameRank = (a: readonly number[], b: readonly number[]): boolean => compareRank(a, b) === 0;

/**
 * Which row a concrete request hits, as OpenAPI routes it: the most specific matching template
 * first, whatever its methods (a concrete path beats a templated one), then the method on that
 * template. GET /users/me with GET /users/{id} and DELETE /users/me is wrong-method on /users/me.
 * A trailing slash and the query string are ignored; HEAD falls back to GET on the same template.
 * A hole is one segment: a path parameter with a slash in it must be sent percent-encoded.
 */
export function matchRoute<T>(table: RouteTable<T>, method: string, rawPath: string): RouteMatch<T> {
  const hits = hitsOf(table, rawPath);
  const top = hits[0];
  if (!top) return { kind: "none" };
  const tier = hits.filter((hit) => sameRank(hit.rank, top.rank));
  const verb = method.toUpperCase();
  const exact = tier.find((hit) => hit.entry.method === verb) ?? (verb === "HEAD" ? tier.find((hit) => hit.entry.method === "GET") : undefined);
  if (exact) return { kind: "match", value: exact.entry.row.value, template: exact.entry.row.path, params: exact.params, path: exact.path };
  // allowed lists the methods of the template that names the route, as an Allow header would.
  return { kind: "wrong-method", template: top.entry.row.path, allowed: [...new Set(tier.map((hit) => hit.entry.method))].sort(), path: top.path };
}

/**
 * Every row with this method whose template matches, most specific first (HEAD falls back to GET
 * when no HEAD row matches). Two rows on one method and template both come back, so a caller can
 * pick by query or header (header-versioned or GraphQL-style operations on one path).
 */
export function matchAll<T>(table: RouteTable<T>, method: string, rawPath: string): Array<{ value: T; template: string; params: Record<string, string> }> {
  const hits = hitsOf(table, rawPath);
  const verb = method.toUpperCase();
  let chosen = hits.filter((hit) => hit.entry.method === verb);
  if (chosen.length === 0 && verb === "HEAD") chosen = hits.filter((hit) => hit.entry.method === "GET");
  const seen = new Set<CompiledRow<T>>();
  const out: Array<{ value: T; template: string; params: Record<string, string> }> = [];
  for (const hit of chosen) {
    if (seen.has(hit.entry)) continue;
    seen.add(hit.entry);
    out.push({ value: hit.entry.row.value, template: hit.entry.row.path, params: hit.params });
  }
  return out;
}

/** Regular expression source for one template, anchored, one capture group per hole. Used by bench to build a StepMatch. */
export function templatePattern(path: string): { source: string; names: string[] } {
  const names: string[] = [];
  const segments = splitSegments(unifyHoles(path)).map((segment) => {
    const compiled = compileSegment(segment);
    if ("literal" in compiled) return escapeRegExp(compiled.literal);
    if ("hole" in compiled) {
      names.push(compiled.hole);
      return "([^/]+)";
    }
    names.push(...compiled.names);
    return compiled.mixed.source.slice(1, -1);
  });
  return { source: `^/${segments.join("/")}/?$`.replace(/^\^\/\/\?\$$/, "^/?$"), names };
}
