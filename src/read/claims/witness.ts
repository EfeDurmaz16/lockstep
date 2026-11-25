// The literal witness: every short string literal in a source, indexed by the static path segments
// it names. An operation whose segments some literal names in order may be sent by code the reader
// could not follow, so its absence is not proven. One pass per file through the reader's one
// string-and-comment scanner (lex.ts). No syntax tree. The same pass collects the few code signals
// the judgment needs (a GraphQL endpoint or document, method_missing, __getattr__, a Proxy).
import { cleanPath, unifyHoles } from "../../match/route.js";
import { staticSegments } from "../../match/template.js";
import type { SourceFile } from "../files.js";
import { joinsAdjacentLiterals, lexFile, type LexedSource } from "../lex.js";
import type { RequestFact, SourceRef, UnreadSite } from "../model.js";
import { LineIndex } from "../text.js";

export interface LiteralHit {
  at: SourceRef;
  text: string;
}

export interface LiteralIndex {
  readonly size: number;
  /** Literals (and adjacent literal runs joined by the lexer) that contain these static segments in this order,
   *  each as a whole path segment or as a whole literal, case-insensitive. */
  search(segments: readonly string[]): LiteralHit[];
  /** Path-like literals no request fact accounts for (section 4.1 of the design). Straight from buildWitness,
   *  before any fact exists, that is every path-like literal; readSdk returns the index narrowed by its facts. */
  pathLike(): LiteralHit[];
}

/** The plain form of an index, for a worker to send to its parent. `pathLike` holds indexes into `hits`. */
export interface WitnessData {
  hits: LiteralHit[];
  pathLike: number[];
}

/** Code signals the judgment reads, each with where it was seen (at most 20 kept per kind). */
export interface SourceSignals {
  /** A literal endpoint ending in /graphql, a gql`` tag or a "query {" document. */
  graphql: SourceRef[];
  /**
   * method_missing, respond_to_missing?, __getattr__, __call, new Proxy(, and an import of openapi-client-axios,
   * which builds one method per operationId of a spec at run time (`api[operationId](...)`, notion-mcp-server).
   */
  dynamicDispatch: SourceRef[];
}

/** Libraries that build their request methods from a spec at run time: an import of one is dynamic dispatch. */
const DISPATCH_LIBRARIES: ReadonlySet<string> = new Set(["openapi-client-axios"]);

const MAX_LITERAL = 300;
const MAX_SIGNALS = 20;

/** printf placeholders and `{0}` become holes; everything else is kept as written. */
function holesOf(text: string): string {
  return text.replace(/%[-+ #0]*\d*(?:\.\d+)?[sdvifuxXqtcg]/g, "{}");
}

const BASE_SEGMENT = /^(v\d+(?:\.\d+)?|\d{4}-\d{2}-\d{2}|\d+(?:\.\d+)*|api|rest)$/i;

/** "/v1", "/api/v2", "https://api.x.com/v1": a base path every route shares, not a route. */
function isBasePath(statics: readonly string[]): boolean {
  return statics.every((segment) => BASE_SEGMENT.test(segment));
}

interface LiteralShape {
  statics: string[];
  /** Path-like by the rule of design section 4.1, before the import and file-kind exclusions. */
  pathLike: boolean;
}

const TIME_ZONE_AREA = new Set(["Africa", "America", "Antarctica", "Arctic", "Asia", "Atlantic", "Australia", "Brazil", "Canada", "Chile", "Europe", "Indian", "Mexico", "Pacific", "US", "Etc"]);
const MIME_TOP = new Set(["application", "text", "image", "audio", "video", "multipart", "font", "model", "message", "example"]);
const FILE_EXTENSION = /\.(js|mjs|cjs|ts|tsx|jsx|py|pyc|rb|php|java|go|cs|kt|swift|md|txt|html|htm|css|scss|png|jpe?g|gif|svg|ico|ya?ml|toml|lock|sh|bash|zip|gz|tgz|tar|pdf|csv|ini|cfg|env|log|map|wasm|so|dll|exe|jar|class|gem|whl|egg)$/i;
const DATE_FORMAT = /^[%yYmMdDhHsSIpbBaAjZz]{1,4}(?:[/:-][%yYmMdDhHsSIpbBaAjZz]{1,4}){1,4}$/;

function shapeOf(text: string): LiteralShape {
  let path = holesOf(text);
  const urlMatch = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)(.*)$/i.exec(path);
  if (urlMatch) {
    const host = urlMatch[1] ?? "";
    path = urlMatch[2] ?? "";
    // A URL to the API's own host is path-like; a docs page, a CDN or another service is not. A host that is
    // all hole (`https://${server}/v2/enqueue`, the server from options) is the API's, whatever its value.
    const apiHost = /^api[.-]|\.api\.|-api\./i.test(host) || /^\{[^}]*\}(?::\d+)?$/.test(host);
    const statics = path ? staticSegments(path) : [];
    return { statics, pathLike: apiHost && statics.length > 0 && !isBasePath(statics) };
  }
  const bare = path.split(/[?#]/, 1)[0] ?? "";
  const statics = bare ? staticSegments(unifyHoles(bare)) : [];
  if (!bare || bare.startsWith(".") || bare.startsWith("~") || !/^[A-Za-z0-9_{}:.$%/-]+$/.test(bare)) return { statics, pathLike: false };
  const parts = bare.split("/").filter((part, index, all) => part !== "" || (index > 0 && index < all.length - 1));
  if (parts.some((part) => part === "")) return { statics, pathLike: false };
  if (statics.length === 0 || !statics.some((segment) => /[a-z]/.test(segment)) || isBasePath(statics)) return { statics, pathLike: false };
  if (FILE_EXTENSION.test(bare) || DATE_FORMAT.test(bare)) return { statics, pathLike: false };
  if (bare.startsWith("/")) return { statics, pathLike: true };
  if (parts.length < 2) return { statics, pathLike: false };
  if (parts.length === 2 && MIME_TOP.has(parts[0]!.toLowerCase())) return { statics, pathLike: false };
  // An IANA time zone ("Africa/Abidjan", "America/Argentina/Buenos_Aires"): stripe-node's ReportRuns types list
  // 530 of them, and as path literals with no request they kept the source under the graph share bar.
  if (TIME_ZONE_AREA.has(parts[0]!) && parts.every((part) => /^[A-Z][A-Za-z0-9_+-]*$/.test(part))) return { statics, pathLike: false };
  // "N/A", "a/b": a relative path needs a real word in it.
  return { statics, pathLike: statics.some((segment) => /[a-z]{3,}/.test(segment)) };
}

const OPERAND = String.raw`[A-Za-z_$][\w$]*(?:(?:\.|->|::|\?\.)[A-Za-z_$][\w$]*)*(?:\([^()'"\x60]*\))?`;
const DIRECT_JOIN = /^\s*[+.]\s*$/;
const OPERAND_JOIN = new RegExp(String.raw`^\s*[+.]\s*${OPERAND}\s*[+.]\s*$`);
const ADJACENT = /^\s*$/;

function tokenish(text: string): boolean {
  return text.length > 0 && text.length <= MAX_LITERAL && !/\s/.test(text) && /[A-Za-z0-9]/.test(text);
}

interface Built {
  hits: LiteralHit[];
  /** Per hit: the static segments, lower case. */
  statics: string[][];
  pathLike: number[];
}

function addSignal(list: SourceRef[], ref: SourceRef): void {
  if (list.length < MAX_SIGNALS) list.push(ref);
}

function collect(files: readonly SourceFile[], signals: SourceSignals): Built {
  const built: Built = { hits: [], statics: [], pathLike: [] };
  // One shape per distinct text: a source repeats its literals ("GET", "application/json", a path per method).
  const shapes = new Map<string, LiteralShape>();
  const shapeFor = (text: string): LiteralShape => {
    let shape = shapes.get(text);
    if (!shape) {
      shape = shapeOf(text);
      shapes.set(text, shape);
    }
    return shape;
  };
  for (const file of files) {
    let lexed: LexedSource;
    try {
      lexed = lexFile(file);
    } catch {
      continue;
    }
    const adjacent = joinsAdjacentLiterals(file.language);
    const { literals, code } = lexed;
    // Runs: literals joined by + or . (with at most one simple operand between), or adjacent in Python and Ruby.
    const inRun = new Set<number>();
    const runs: Array<{ from: number; to: number; text: string }> = [];
    for (let first = 0; first < literals.length; first += 1) {
      let last = first;
      let joined = literals[first]!.text;
      while (last + 1 < literals.length) {
        const gap = code.slice(literals[last]!.end, literals[last + 1]!.start);
        if (DIRECT_JOIN.test(gap) || (adjacent && ADJACENT.test(gap))) joined += literals[last + 1]!.text;
        else if (OPERAND_JOIN.test(gap)) joined += `{}${literals[last + 1]!.text}`;
        else break;
        last += 1;
      }
      if (last > first) {
        runs.push({ from: first, to: last, text: joined });
        for (let member = first; member <= last; member += 1) inRun.add(member);
        first = last;
      }
    }
    const add = (at: SourceRef, value: string, pathCandidate: boolean): void => {
      if (!tokenish(value)) return;
      const shape = shapeFor(value);
      const id = built.hits.length;
      const hit: LiteralHit = { at, text: value };
      built.hits.push(hit);
      built.statics.push(shape.statics);
      if (pathCandidate && shape.pathLike) {
        built.pathLike.push(id);
        PATH_STATICS.set(hit, shape.statics);
      }
    };
    literals.forEach((literal, index) => {
      const at = { file: file.rel, line: literal.line };
      if (/^\s*(query|mutation|subscription)\b[^{]*\{/.test(literal.text)) addSignal(signals.graphql, at);
      const statics = tokenish(literal.text) ? shapeFor(literal.text).statics : [];
      if (statics.length && statics[statics.length - 1] === "graphql") addSignal(signals.graphql, at);
      if (literal.import && DISPATCH_LIBRARIES.has(literal.text)) addSignal(signals.dynamicDispatch, at);
      add(at, literal.text, !inRun.has(index) && !literal.import);
    });
    for (const run of runs) {
      const first = literals[run.from]!;
      add({ file: file.rel, line: first.line }, run.text, !first.import);
    }
    let lines: LineIndex | undefined;
    for (const match of code.matchAll(/\bgql\s*`|\bdef\s+method_missing\b|\brespond_to_missing\?|\bdef\s+__getattr__\s*\(|\bfunction\s+__call\s*\(|\bnew\s+Proxy\s*\(/g)) {
      const at = { file: file.rel, line: (lines ??= new LineIndex(code)).lineAt(match.index) };
      if (match[0].startsWith("gql")) addSignal(signals.graphql, at);
      else addSignal(signals.dynamicDispatch, at);
    }
  }
  return built;
}

const DATA = new WeakMap<LiteralIndex, WitnessData>();

/** An index over literal hits. `pathLike` are indexes into `hits`. */
export function indexWitness(data: WitnessData, known?: readonly string[][]): LiteralIndex {
  // Built at the first search: `routes` and a read with no reference never search, and an index is made three
  // times per read (the scan, the narrowed one readSdk returns, the copy the worker's parent rebuilds).
  let built: { statics: readonly string[][]; postings: Map<string, number[]> } | undefined;
  const build = (): NonNullable<typeof built> => {
    const statics = known ?? data.hits.map((hit) => shapeOf(hit.text).statics);
    const postings = new Map<string, number[]>();
    statics.forEach((segments, id) => {
      for (const segment of new Set(segments)) {
        const list = postings.get(segment);
        if (list) list.push(id);
        else postings.set(segment, [id]);
      }
    });
    return { statics, postings };
  };
  const index: LiteralIndex = {
    size: data.hits.length,
    search(segments: readonly string[]): LiteralHit[] {
      const wanted = segments.map((segment) => segment.toLowerCase()).filter(Boolean);
      if (wanted.length === 0) return [];
      const { statics, postings } = (built ??= build());
      let candidates: number[] | undefined;
      for (const segment of wanted) {
        const list = postings.get(segment);
        if (!list) return [];
        if (!candidates || list.length < candidates.length) candidates = list;
      }
      return candidates!.filter((id) => isSubsequence(wanted, statics[id]!)).map((id) => data.hits[id]!);
    },
    pathLike(): LiteralHit[] {
      return data.pathLike.map((id) => data.hits[id]!);
    },
  };
  DATA.set(index, data);
  return index;
}

/** The plain form of an index built here, for a worker to post. */
export function witnessDataOf(index: LiteralIndex): WitnessData {
  const data = DATA.get(index);
  if (!data) throw new Error("witnessDataOf: the index was not built by indexWitness");
  return data;
}

function isSubsequence(wanted: readonly string[], have: readonly string[]): boolean {
  let at = 0;
  for (const segment of have) {
    if (segment === wanted[at]) at += 1;
    if (at === wanted.length) return true;
  }
  return false;
}

/** One pass over every non-skipped source file: the literal index and the code signals together. */
export function scanSources(files: readonly SourceFile[]): { witness: LiteralIndex; signals: SourceSignals } {
  const signals: SourceSignals = { graphql: [], dynamicDispatch: [] };
  const built = collect(files, signals);
  return { witness: indexWitness({ hits: built.hits, pathLike: built.pathLike }, built.statics), signals };
}

/** One pass over every non-skipped source file with a string-literal scanner per language family. */
export function buildWitness(files: readonly SourceFile[]): LiteralIndex {
  return scanSources(files).witness;
}

const VERSION = /^(v\d+(?:\.\d+)?|\d{4}-\d{2}-\d{2}|\d+(?:\.\d+)+)$/i;

/**
 * Literals that name the operation's static segments in order. A declared base path and a leading
 * version segment are left out of the search, so "terminal/refunds" in an SDK whose base URL holds
 * /v1 still witnesses GET /v1/terminal/refunds.
 */
export function witnessFor(index: LiteralIndex, pathTemplate: string, basePaths: readonly string[] = []): LiteralHit[] {
  const full = staticSegments(pathTemplate);
  let segments = full;
  for (const base of [...basePaths].map((path) => staticSegments(path)).sort((a, b) => b.length - a.length)) {
    if (base.length && base.length <= segments.length && base.every((segment, at) => segments[at] === segment)) {
      segments = segments.slice(base.length);
      break;
    }
  }
  if (segments.length > 1 && VERSION.test(segments[0]!)) segments = segments.slice(1);
  return index.search(segments.length ? segments : full);
}

/** The static segments the scan already worked out for its path-like hits. */
const PATH_STATICS = new WeakMap<LiteralHit, string[]>();

/** The static segments of a path-like literal, for the accounting rule below. */
function literalStatics(hit: LiteralHit): string[] {
  return PATH_STATICS.get(hit) ?? shapeOf(hit.text).statics;
}

/** A static path prefix written at the start of an unread site's argument: `"/v1/customers/" + id`. */
export function prefixOfSnippet(snippet: string): string | undefined {
  const match = /^\s*(?:[rRbBuUfF]{0,2})?(['"`])([^'"`$\s{%#]*)/.exec(snippet);
  if (!match) return undefined;
  const text = (match[2] ?? "").replace(/[?#].*$/, "");
  if (!/[A-Za-z]/.test(text) || !text.includes("/")) return undefined;
  const cleaned = cleanPath(text.endsWith("/") ? text.slice(0, -1) || "/" : text);
  return cleaned?.path;
}

/**
 * Path-like literals no request fact and no unread site accounts for. A literal is accounted for when it
 * sits on a fact's or an unread site's line, when its static segments appear in order in a fact's path,
 * or when they appear in an unread site's known prefix (or the prefix starts the literal).
 */
export function unaccounted(hits: readonly LiteralHit[], facts: readonly RequestFact[], unread: readonly UnreadSite[]): LiteralHit[] {
  const lines = new Set<string>();
  for (const fact of facts) {
    lines.add(`${fact.site.file}:${fact.site.line}`);
    for (const step of fact.via) lines.add(`${step.at.file}:${step.at.line}`);
  }
  for (const site of unread) lines.add(`${site.site.file}:${site.site.line}`);
  const factStatics = facts.map((fact) => staticSegments(fact.pathTemplate));
  const prefixStatics = unread.flatMap((site) => (site.pathPrefix ? [staticSegments(site.pathPrefix)] : []));
  return hits.filter((hit) => {
    if (lines.has(`${hit.at.file}:${hit.at.line}`)) return false;
    const statics = literalStatics(hit);
    if (statics.length === 0) return false;
    if (factStatics.some((have) => isSubsequence(statics, have))) return false;
    if (prefixStatics.some((prefix) => isSubsequence(statics, prefix) || (prefix.length > 0 && prefix.every((segment, at) => statics[at] === segment)))) return false;
    return true;
  });
}
