/**
 * The naming engine. One deterministic pass turns every operation of an API
 * into a resource path and a method name, and records which rule decided each
 * part and what the rejected alternatives were.
 *
 * The pipeline, in order of authority:
 *
 *   1. lockfile        a name a kit already shipped never moves
 *   2. config          `names:` in lockstep.yaml, then the older `naming:` overlay
 *   3. extension       `x-lockstep-name` on the operation in the spec
 *   4. graphql.field   a GraphQL field is already a name
 *   5. rpc.path        `/chat.postMessage` is `chat.postMessage`
 *   6. id.scope        `pulls/list-review-comments` when the author's grouping is not the path
 *   7. path            static path segments nest: `inboxes.threads.emails`
 *   8. verbs           path verb, then operationId verb, then summary verb, then CRUD from method and shape
 *   9. depth, fold     the depth policy, then one-off leaves fold into their parent
 *  10. collision       twins inside one namespace get a second word, never an underscore or a raw id
 *
 * Nothing here reads the clock, the network, or a model. The same input and the
 * same options give the same plan, byte for byte.
 *
 * Input. The engine reads one row per operation (`NameInput`). `nameInputs`
 * builds the rows from an ApiGraph, in graph order. `planNames` also still
 * takes an ApiIR, which it turns into the same rows, so today's callers keep
 * their NamePlan; stage m1-switch removes that branch (design-pr3 3.9, M1.2).
 * Owner hints (`x-fern-sdk-*`, `x-speakeasy-*`) enter between x-lockstep-name
 * and inference (design-pr3 4.11); only rows from a graph carry them.
 */
import type { ApiIR, HttpMethod, Operation, OperationKind } from "../../ir.js";
import type { ApiGraph, OperationHints } from "../../graph/types.js";
import type { OperationKey } from "../../match/key.js";
import { pointerParts } from "../../source/pointers.js";
import { classify, isRpcPath } from "../../semantic-classify.js";
import {
  groupingTags,
  groupResources,
  isContainerSegment,
  isNoiseSegment,
  isVerbLeaf,
  isVersionSegment,
  pathForNaming,
  roleFromVerbLeaf,
  skipContainers,
  staticPathSegments,
} from "../../shape.js";
import {
  camel,
  capitalize,
  goExported,
  isPlural,
  kebab,
  pyMember,
  sameStem,
  singular,
  singularWords,
  snake,
  tsMemberIdent,
  words,
} from "./words.js";
import { CRUD_VERBS, GENERIC_READ_VERBS, PHRASE_VERBS, STRONG_VERBS, VERBS } from "./verbs.js";
import { explicitNameProblem } from "./config.js";

export type NameRule =
  | "lockfile"
  | "config"
  | "config.legacy"
  | "extension"
  | "graphql.field"
  | "rpc.path"
  | "id.scope"
  | "path"
  | "path.verb"
  | "id.verb"
  | "summary.verb"
  | "crud"
  | "config.verbs"
  | "fold"
  | "depth"
  | "collision"
  /** The collision ladder ran out of words that mean something: `via <method>`, the whole route, the raw operationId, a number. */
  | "collision.fallback"
  /** A name the API owner declared for another SDK generator in their own document. */
  | "owner-hint.fern"
  | "owner-hint.speakeasy"
  | "owner-hint.stainless";

export interface NameOverride {
  /** Dotted resource path, `inboxes.threads`. */
  resource?: string;
  method?: string;
}

/** The `names:` section of lockstep.yaml. */
export interface NamesConfig {
  /**
   * How a sub-resource is spelled.
   * `flat` (default): one resource per collection, sub-resources are methods on
   * it: `inboxes.listThreads`, `inboxes.replyThreadEmail`.
   * `nested`: the path nests: `inboxes.threads.list`, `inboxes.threads.emails.reply`.
   */
  nesting?: "flat" | "nested";
  /** Nested only: deepest resource chain to emit. Segments past it join into the last one. Default 4. */
  maxDepth?: number;
  /** House vocabulary for inferred CRUD verbs: `{ delete: remove, get: retrieve }`. */
  verbs?: Partial<Record<Exclude<OperationKind, "action">, string>>;
  /** Per operation, keyed by operationId or `METHOD /path`. A string is `resource.path.method`, or a bare method. */
  operations?: Record<string, string | NameOverride>;
}

/** The older `naming:` overlay. Still honored. */
export interface LegacyNaming {
  resources?: Record<string, string>;
  methods?: Record<string, string>;
}

export interface FrozenName {
  /** The flat identifier the kit shipped. */
  resource: string;
  method: string;
  /** The chain, when the kit shipped one. */
  resourcePath?: readonly string[];
}

export interface PlanOptions {
  /** lockstep.yaml `names:`. */
  config?: NamesConfig;
  /** lockstep.yaml `naming:` (still honored). */
  legacy?: LegacyNaming;
  /** Names a lockfile pinned, keyed by the lock unit key (`operationKey` below: method, path, operationId). */
  frozen?: ReadonlyMap<string, FrozenName>;
  /**
   * Nesting when `names.nesting` is not set. Rows default to "nested" (design-pr3 decision 4); an ApiIR input
   * defaults to "flat", today's behavior. generationClientConfig (src/client/plan.ts) passes "flat".
   */
  defaultNesting?: "flat" | "nested";
  /** Read owner hints from the rows. Default true (design-pr3 decision 2). An ApiIR input carries none. */
  readOwnerHints?: boolean;
}

/**
 * One operation as the name engine reads it. `nameInputs` builds these from a
 * graph. Fields past `variant` are what the engine reads today and the design's
 * row left out: the v1 resource name (the grouping in src/shape.ts), whether the
 * operation pages or streams, and x-lockstep-name.
 */
export interface NameInput {
  key: OperationKey;
  operationId: string;
  idAuthored: boolean;
  method: HttpMethod;
  /** The wire path: no query string, no fragment. */
  path: string;
  kind: OperationKind;
  tags: readonly string[];
  summary?: string;
  hints?: OperationHints;
  graphqlField?: string;
  variant?: { of: OperationKey; name: string };
  /** The resource the src/shape.ts grouping gives the operation. The engine reads it for a GraphQL field only. */
  resource: string;
  /** The operation declares pagination. */
  paged: boolean;
  /** The operation answers an event stream. */
  stream: boolean;
  /** `x-lockstep-name` as written. */
  nameOverride?: string;
}

/** A name the planner refused or could not plan, reported instead of thrown. */
export interface NameProblem {
  /** `hint.unusable`: an owner hint that cannot be emitted as written. `flat.unplanned`: the flat aliases could not be planned. */
  readonly code: "hint.unusable" | "flat.unplanned";
  readonly key?: OperationKey;
  readonly message: string;
}

/** One operation's canonical name before any target spells it. */
export interface CanonicalName {
  readonly key: OperationKey;
  readonly operationId: string;
  /** The role the engine settled on (it can differ from the graph's kind: a POST to an item reads as an update). */
  readonly role: OperationKind;
  /** camelCase chain: ["inboxes", "threads"]. */
  readonly resourcePath: readonly string[];
  /** The method as one camelCase identifier, verbatim when a pin or override wrote it. */
  readonly method: string;
  /** The method's words: ["list", "threads"]. */
  readonly verb: readonly string[];
  /** Dotted: "inboxes.threads.list". */
  readonly full: string;
  readonly rules: { readonly resource: NameRule; readonly method: NameRule; readonly adjusted: readonly NameRule[] };
  readonly why: readonly string[];
  readonly alternatives: readonly NameAlternative[];
  /** Method word lists to try, in order, when a target owns the chosen word in that namespace. */
  readonly fallbacks: readonly (readonly string[])[];
  /** A lockfile, names.operations, naming: or x-lockstep-name wrote it. */
  readonly pinned: boolean;
  /** The flat spelling of a nested name ("inboxes" + "listThreads"), kept as a deprecated alias when nesting is the default. */
  readonly flat?: { readonly resource: string; readonly method: string };
}

export interface CanonicalPlan {
  /** In input order. */
  readonly names: ReadonlyMap<OperationKey, CanonicalName>;
  /** Every namespace, parents before children, keyed by flat identifier. */
  readonly nodes: ReadonlyMap<string, NameNode>;
  readonly style: { readonly nesting: "flat" | "nested"; readonly maxDepth: number; readonly authority: "path" | "operationId" | "owner-hint"; readonly ids: "scoped" | "plain" };
  readonly problems: readonly NameProblem[];
}

export interface NameAlternative {
  name: string;
  rule: NameRule;
  /** Why it lost. */
  reason: string;
}

export interface PlannedName {
  key: string;
  operationId: string;
  httpMethod: string;
  path: string;
  role: OperationKind;
  /** Resource chain as camelCase segments: `["inboxes", "threads", "emails"]`. */
  resourcePath: readonly string[];
  /** The one identifier the emitters key a resource class on: the chain joined in camelCase. */
  resource: string;
  /** camelCase method. */
  method: string;
  /** Canonical dotted name: `inboxes.threads.emails.reply`. */
  name: string;
  rules: { readonly resource: NameRule; readonly method: NameRule; readonly adjusted: readonly NameRule[] };
  /** One line per decision, in the order they were made. */
  why: readonly string[];
  alternatives: readonly NameAlternative[];
  /** Method spellings to try, in order, when an emitter owns the chosen word in that namespace. */
  fallbacks: readonly string[];
  /** The engine's spelling per surface. */
  surfaces: { readonly ts: string; readonly python: string; readonly go: string; readonly cli: string; readonly mcp: string };
}

export interface NameNode {
  /** camelCase chain. */
  path: readonly string[];
  /** Flat identifier: the chain joined. */
  resource: string;
  /** Last segment: the accessor a parent exposes. */
  segment: string;
  /** False for a namespace that only holds children (`terminal` in `terminal.readers`). */
  hasOperations: boolean;
  children: readonly string[];
}

export interface NamePlan {
  readonly names: readonly PlannedName[];
  readonly byKey: ReadonlyMap<string, PlannedName>;
  /** Every namespace, parents before children, keyed by flat identifier. */
  readonly nodes: ReadonlyMap<string, NameNode>;
  readonly style: {
    readonly ids: "scoped" | "plain";
    readonly authority: "path" | "operationId";
    readonly nesting: "flat" | "nested";
    readonly maxDepth: number;
  };
}

export const DEFAULT_MAX_DEPTH = 4;

export function operationKey(op: Pick<Operation, "method" | "path" | "id">): string {
  return `${op.method.toUpperCase()} ${op.path} ${op.id}`;
}

/** A row as the engine works on it: the NameInput fields under the names the engine always used. */
interface EngineOp {
  /** The graph key. Absent for an ApiIR input, which gets a NamePlan keyed by the lock unit key. */
  graphKey?: OperationKey;
  id: string;
  idAuthored: boolean;
  method: HttpMethod;
  path: string;
  kind: OperationKind;
  summary?: string;
  stream: boolean;
  paged: boolean;
  graphqlField?: string;
  nameOverride?: string;
  resource: string;
  hints?: OperationHints;
}

const ROLE_VERB: Record<Exclude<OperationKind, "action">, string> = {
  list: "list",
  get: "get",
  create: "create",
  update: "update",
  delete: "delete",
};

const HTTP_WORDS = new Set(["get", "post", "put", "patch", "delete", "head", "options", "query"]);
const FILLER = new Set(["a", "an", "the"]);
const PREPOSITIONS = new Set(["for", "of", "by", "in", "on", "to", "from", "with", "and", "at", "via", "using"]);
const METHOD_ORDER: Record<string, number> = { get: 0, post: 1, patch: 2, put: 3, delete: 4, query: 5 };

type Segment = string[];

interface Draft {
  op: EngineOp;
  key: string;
  role: OperationKind;
  resource: Segment[];
  method: string[];
  /** Verbatim camelCase spellings, set when a name arrives already spelled (lock, override, rpc). */
  resourceIdents?: string[];
  methodIdent?: string;
  resourceRule: NameRule;
  methodRule: NameRule;
  adjusted: NameRule[];
  why: string[];
  alternatives: NameAlternative[];
  authored?: AuthoredPhrase;
  pinned: boolean;
  /** An owner hint named it. Not a pin: a collision renames it like an inferred name, after the pinned ones. */
  hinted?: boolean;
  /** Who pinned the name, for an error that has to name both sides: `names.operations "getWidget"`. */
  pinSource?: string;
  /** The owner wrote the name down (x-lockstep-name, `names:`, `naming:`), as opposed to the lock keeping a planned one. */
  ownerPinned?: boolean;
  /** Segments the path analysis treated as the leaf this operation acts on. */
  leaf?: Segment;
  /** Per resource segment: the route addresses one item of it (a path parameter follows). */
  itemized: boolean[];
}

interface AuthoredPhrase {
  scope: string[];
  /** Every word of the phrase, fillers dropped. */
  full: string[];
  /** The verb, when the phrase leads with one. */
  verb?: string;
  /** Words after the verb that do not restate the resource. */
  rest: string[];
}

interface ApiStyle {
  separator?: "/" | ":";
  authority: "path" | "operationId";
}

/**
 * The route as the engine reads it: no query or fragment, and no format
 * suffix. Twilio writes `/Accounts/{Sid}.json`; the `.json` names nothing.
 */
function cleanPath(path: string): string {
  return pathForNaming(path)
    .split("/")
    .map((part) => part.replace(/\.(json|xml|csv|ya?ml|txt)$/i, ""))
    .join("/");
}

function lastIsParam(path: string): boolean {
  const last = cleanPath(path).split("/").filter(Boolean).at(-1) ?? "";
  return last.startsWith("{") && last.endsWith("}");
}

function paramWords(path: string): string[] {
  return [...pathForNaming(path).matchAll(/\{([^}]+)\}/g)].flatMap((match) => words(match[1] ?? ""));
}

function stems(list: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const word of list) {
    out.add(word);
    out.add(singular(word));
  }
  return out;
}

function compact(list: readonly string[]): string {
  return list.join("");
}

function scopeSeparator(id: string): "/" | ":" | undefined {
  if (id.includes("/")) return "/";
  if (id.includes(":")) return ":";
  return undefined;
}

/** How this API writes operationIds, and whether its grouping follows the path. */
function detectStyle(ops: readonly EngineOp[]): ApiStyle {
  const authored = ops.filter((op) => op.idAuthored && op.graphqlField === undefined);
  if (!authored.length) return { authority: "path" };
  const counts = new Map<"/" | ":", number>();
  for (const op of authored) {
    const sep = scopeSeparator(op.id);
    if (sep) counts.set(sep, (counts.get(sep) ?? 0) + 1);
  }
  const best = [...counts.entries()].sort((left, right) => right[1] - left[1])[0];
  if (!best || best[1] / authored.length < 0.7) return { authority: "path" };
  const separator = best[0];
  // The path can carry the nesting only when the author's scope is where the
  // path starts. Resend files `emails/send` under `/emails`; GitHub files
  // `pulls/list` under `/repos/{owner}/{repo}/pulls`, so its scopes are their
  // own grouping and the path is not.
  let scoped = 0;
  let first = 0;
  for (const op of authored) {
    const parts = op.id.split(separator);
    if (parts.length < 2) continue;
    scoped += 1;
    const head = skipContainers(staticPathSegments(op.path))[0];
    if (head !== undefined && sameStem(compact(words(head)), compact(words(parts[0] ?? "")))) first += 1;
  }
  return { separator, authority: scoped > 0 && first / scoped >= 0.8 ? "path" : "operationId" };
}

/** The words an author chose for an operation, or nothing when the id only restates the route. */
function authoredPhrase(op: EngineOp, style: ApiStyle, resourceStems: Set<string>, pathStems: Set<string>): AuthoredPhrase | undefined {
  if (!op.idAuthored || op.graphqlField !== undefined) return undefined;
  let id = op.id.replace(/\[\d+\]$/, "");
  const controller = /^[A-Za-z0-9]*Controller[_.](.+)$/.exec(id);
  if (controller) id = controller[1] ?? id;
  let scope: string[] = [];
  let phrase = id;
  if (style.separator && id.includes(style.separator)) {
    const parts = id.split(style.separator).filter(Boolean);
    phrase = parts.at(-1) ?? id;
    scope = parts.slice(0, -1).map((part) => camel(words(part)));
  }
  let tokens = words(phrase).filter((token) => !FILLER.has(token));
  if (!tokens.length) return undefined;
  // `GetTreasuryTransactionEntries`, `get_files_id_versions_id`: the HTTP method
  // followed by the route. A machine wrote it; it carries no verb to respect.
  const mechanical =
    scope.length === 0 &&
    HTTP_WORDS.has(tokens[0]!) &&
    tokens.slice(1).every((token) => pathStems.has(token) || pathStems.has(singular(token)) || token === "id" || token === "by");
  // `PostV2CoreAccountLinks`: the id opens with its own HTTP method. POST, PUT
  // and PATCH are not verbs anyone chose; the route says what the call does.
  if (scope.length === 0 && tokens[0] === op.method && (op.method === "post" || op.method === "put" || op.method === "patch")) return undefined;
  if (mechanical && (tokens.length > 2 || tokens[0] === op.method)) {
    // `get-agent` on a GET still says one thing the route cannot: it reads one, not many.
    return tokens[0] === "get" ? { scope, full: tokens, verb: "get", rest: [] } : undefined;
  }
  // FastAPI's default id is `<function>_<route>_<method>`: drop the echo.
  if (tokens.length > 2 && tokens.at(-1) === op.method) {
    tokens = tokens.slice(0, -1);
    while (tokens.length > 1 && (pathStems.has(tokens.at(-1)!) || pathStems.has(singular(tokens.at(-1)!)))) tokens = tokens.slice(0, -1);
  }
  const full = [...tokens];
  const verbIndex = tokens.findIndex((token) => VERBS.has(token));
  // A verb counts only when nothing but resource words precede it:
  // `billingHistory_list` leads with its resource, `usersCount` has no verb.
  const lead = verbIndex >= 0 ? tokens.slice(0, verbIndex) : [];
  const leadsWithVerb =
    verbIndex >= 0 &&
    (verbIndex === 0 || lead.every((token) => resourceStems.has(token) || resourceStems.has(singular(token))) || resourceStems.has(compact(lead)));
  if (!leadsWithVerb) return { scope, full, rest: [] };
  const verb = tokens[verbIndex]!;
  let rest = tokens.slice(verbIndex + 1).filter((token) => !(resourceStems.has(token) || resourceStems.has(singular(token))));
  // A run of words can restate a resource the path writes as one segment (`gen-ai` vs `genai`).
  rest = rest.filter((token) => !resourceStems.has(token));
  while (rest.length && PREPOSITIONS.has(rest.at(-1)!)) rest = rest.slice(0, -1);
  while (rest.length && PREPOSITIONS.has(rest[0]!)) rest = rest.slice(1);
  return { scope, full, verb, rest };
}

function summaryVerb(op: EngineOp): string | undefined {
  const first = words(op.summary ?? "")[0];
  return first && STRONG_VERBS.has(first) ? first : undefined;
}

/**
 * A route often writes a compound as one lower-case run (`/productcatalog`,
 * `/removecustomfieldsetting`) while the operationId keeps the humps. When a
 * run of the id's words spells the segment exactly, the id's split is the name.
 */
function respell(segment: Segment, idWords: readonly string[]): Segment {
  if (segment.length !== 1) return segment;
  const target = segment[0]!;
  for (let start = 0; start < idWords.length; start += 1) {
    let joined = "";
    for (let end = start; end < idWords.length && joined.length < target.length; end += 1) {
      joined += idWords[end]!;
      if (joined === target && end > start) return idWords.slice(start, end + 1);
    }
  }
  return segment;
}

function segmentWords(raw: string): Segment {
  const list = words(raw);
  return list.length ? list : ["root"];
}

interface RouteSegment {
  raw: string;
  itemized: boolean;
}

/** Static segments of a route, each marked when a path parameter follows it. */
function routeSegments(path: string): RouteSegment[] {
  const parts = cleanPath(path).replace(/^\//, "").split("/").filter(Boolean);
  // A dotted method name is the name. `oauth.v2.access` keeps its `v2`.
  if (isRpcPath(cleanPath(path))) return parts.flatMap((part) => part.split(".")).filter(Boolean).map((raw) => ({ raw, itemized: false }));
  const out: RouteSegment[] = [];
  for (const part of parts) {
    if (part.startsWith("{") && part.endsWith("}")) {
      const last = out.at(-1);
      if (last) last.itemized = true;
      continue;
    }
    for (const bit of part.split(".")) {
      if (!bit || isVersionSegment(bit) || isNoiseSegment(bit)) continue;
      out.push({ raw: bit, itemized: false });
    }
  }
  // Same rule as skipContainers: a `resources` wrapper names nothing when a real segment follows it.
  return out.filter((segment, index) => !isContainerSegment(segment.raw) || !out.slice(index + 1).some((later) => !isVerbLeaf(later.raw)));
}

interface PathShape {
  role: OperationKind;
  resource: Segment[];
  itemized: boolean[];
  /** The trailing verb segment, when the route ends in one. */
  action?: Segment;
  /** Method words read straight off the route. */
  routeVerb?: string[];
  routeVerbIdent?: string;
  rule: NameRule;
  note: string;
}

function shapeOf(input: EngineOp, hasGetOnPath: boolean, authoredLead: string | undefined, tenant: string | undefined): PathShape {
  const op = { ...input, path: cleanPath(input.path) };
  const all = routeSegments(op.path);
  // Nearly every route starts `/accounts/{id}/`: the account is the caller, not a resource to spell each time.
  const route = tenant !== undefined && all.length > 1 && all[0]!.itemized && all[0]!.raw === tenant ? all.slice(1) : all;
  const raw = route.map((segment) => segment.raw);
  const idWords = op.idAuthored ? words(op.id) : [];
  const segments = raw.map((segment) => respell(segmentWords(segment), idWords));
  const itemized = route.map((segment) => segment.itemized);
  const elided = route.length < all.length ? `; the tenant prefix ${all[0]!.raw} is implied` : "";
  if (isRpcPath(op.path) && raw.length >= 2) {
    const leaf = raw.at(-1)!;
    return {
      role: classify(op).role,
      resource: segments.slice(0, -1),
      itemized: itemized.slice(0, -1),
      routeVerb: words(leaf),
      routeVerbIdent: tsMemberIdent(/^[a-z]/.test(leaf) ? leaf : camel(words(leaf))),
      rule: "rpc.path",
      note: `the route ${op.path} is a dotted method name`,
    };
  }
  const row = classify(op);
  if (!segments.length) return { role: row.role, resource: [["root"]], itemized: [false], rule: "path", note: "the route has no static segment" };
  const leaf = segments.at(-1)!;
  const leafIsLast = !lastIsParam(op.path);
  // POST to an item is how Stripe-style APIs write an update. A verb in the
  // operationId can still say otherwise (`contacts/add-segment`).
  if (op.method === "post" && !leafIsLast) {
    return { role: "update", resource: segments, itemized, rule: "path", note: "POST to an item path reads as an update" };
  }
  if (segments.length >= 2 && leafIsLast) {
    const rawLeaf = raw.at(-1)!;
    if (isVerbLeaf(rawLeaf)) {
      const role = roleFromVerbLeaf(rawLeaf);
      return {
        role,
        resource: segments.slice(0, -1),
        itemized: itemized.slice(0, -1),
        action: leaf,
        routeVerb: leaf,
        rule: "path.verb",
        note: `the route ends in the verb "${rawLeaf}"`,
      };
    }
    const writes = op.method === "post" || op.method === "put" || op.method === "patch";
    // The classifier calls any POST under an item an action. A segment that
    // also answers GET is a thing, not a verb: `/cancel` acts, `/cash_balance` is read and written.
    // A noun leaf with no GET beside it still names a thing when the author's
    // verb is plain CRUD: Twilio's CreateMessageFeedback creates feedback.
    const authorSaysCrud = authoredLead !== undefined && CRUD_VERBS[authoredLead] !== undefined;
    const classifiedAction = row.role === "action" && row.action !== undefined && (VERBS.has(leaf[0]!) || (!hasGetOnPath && !authorSaysCrud));
    const authoredAgrees = writes && authoredLead !== undefined && authoredLead === leaf[0] && VERBS.has(leaf[0]!);
    const strong = writes && STRONG_VERBS.has(leaf[0]!) && singular(leaf.at(-1)!) === leaf.at(-1) && !hasGetOnPath;
    // `add_lines`, `mark_uncollectible`: a verb and its object in one segment.
    const phrase = op.method === "post" && leaf.length >= 2 && PHRASE_VERBS.has(leaf[0]!) && !hasGetOnPath;
    if (classifiedAction || authoredAgrees || strong || phrase) {
      return {
        role: "action",
        resource: segments.slice(0, -1),
        itemized: itemized.slice(0, -1),
        action: leaf,
        routeVerb: leaf,
        rule: "path.verb",
        note: `the route ends in the action "${rawLeaf}"`,
      };
    }
  }
  // POST to a singular thing that can also be read is how a singleton is
  // written: `/balance_settings`, `/customers/{id}/cash_balance`.
  if (op.method === "post" && leafIsLast && hasGetOnPath && !isPlural(leaf.at(-1)!)) {
    return { role: "update", resource: segments, itemized, rule: "path", note: "POST to a singular path that also answers GET reads as an update" };
  }
  const role: OperationKind = row.role === "action" && segments.length >= 2 ? roleFromHttpOnly(op) : row.role;
  return { role, resource: segments, itemized, rule: "path", note: `static path segments, in order${elided}` };
}

function roleFromHttpOnly(op: EngineOp): OperationKind {
  if (op.method === "get" || op.method === "query") return op.kind === "get" || lastIsParam(op.path) ? "get" : "list";
  if (op.method === "post") return "create";
  if (op.method === "put" || op.method === "patch") return "update";
  if (op.method === "delete") return "delete";
  return "action";
}

function dotted(resource: readonly string[], method: string): string {
  return [...resource, method].join(".");
}

function parseOverride(value: string | NameOverride): { resource?: string[]; method?: string } {
  if (typeof value !== "string") {
    return {
      ...(value.resource ? { resource: value.resource.split(".").filter(Boolean) } : {}),
      ...(value.method ? { method: value.method } : {}),
    };
  }
  const parts = value.split(".").filter(Boolean);
  if (parts.length <= 1) return { method: parts[0] };
  return { resource: parts.slice(0, -1), method: parts.at(-1) };
}

function draftResourceIdents(draft: Draft): string[] {
  return draft.resourceIdents ?? draft.resource.map((segment) => camel(segment));
}

function draftMethodIdent(draft: Draft): string {
  return draft.methodIdent ?? camel(draft.method);
}

/** The one identifier a resource class is keyed on: the chain joined in camelCase (`terminalReaders`). */
export function flatIdent(idents: readonly string[]): string {
  return idents.map((ident, index) => (index === 0 ? ident : capitalize(ident))).join("") || "root";
}

function setResource(draft: Draft, idents: string[], rule: NameRule): void {
  draft.resourceIdents = idents;
  draft.resource = idents.map((ident) => words(ident));
  draft.resourceRule = rule;
}

function setMethod(draft: Draft, ident: string, rule: NameRule): void {
  draft.methodIdent = ident;
  draft.method = words(ident);
  draft.methodRule = rule;
}

/** The segment that opens at least four routes in five as `/<segment>/{id}/...`, when there is one. */
function detectTenant(ops: readonly EngineOp[]): string | undefined {
  const rest = ops.filter((op) => op.graphqlField === undefined);
  if (rest.length < 10) return undefined;
  const counts = new Map<string, number>();
  for (const op of rest) {
    const route = routeSegments(op.path);
    if (route.length > 1 && route[0]!.itemized) counts.set(route[0]!.raw, (counts.get(route[0]!.raw) ?? 0) + 1);
  }
  const best = [...counts.entries()].sort((left, right) => right[1] - left[1])[0];
  return best && best[1] / rest.length >= 0.8 ? best[0] : undefined;
}

function buildDraft(
  op: EngineOp,
  resourceName: string,
  style: ApiStyle,
  hasGetOnPath: boolean,
  config: NamesConfig | undefined,
  tenant: string | undefined,
): Draft {
  const key = operationKey(op);
  if (op.graphqlField !== undefined) {
    return {
      op,
      key,
      role: op.kind,
      resource: [words(resourceName)],
      resourceIdents: [resourceName],
      method: words(op.graphqlField),
      methodIdent: op.graphqlField,
      resourceRule: "graphql.field",
      methodRule: "graphql.field",
      adjusted: [],
      why: ["a GraphQL field is already a name; the schema's type graph grouped it"],
      alternatives: [],
      pinned: true,
      itemized: [false],
    };
  }
  const pathStems = stems([...staticPathSegments(op.path).flatMap((segment) => words(segment)), ...paramWords(op.path)]);
  // First pass reads the id against every word of the route, so the route can
  // ask whether the author leads with its last segment (`events/send`).
  const probe = authoredPhrase(op, style, pathStems, pathStems);
  const probeLead = probe?.verb ?? probe?.full[0];
  const shape = shapeOf(op, hasGetOnPath, probeLead, tenant);
  const resourceStems = stems([
    ...shape.resource.flat(),
    ...shape.resource.map((segment) => compact(segment)),
    ...paramWords(op.path).filter((word) => word !== "id"),
  ]);
  const authored = authoredPhrase(op, style, resourceStems, pathStems);
  const draft: Draft = {
    op,
    key,
    role: shape.role,
    resource: shape.resource,
    method: [],
    resourceRule: shape.rule === "rpc.path" ? "rpc.path" : "path",
    methodRule: "crud",
    adjusted: [],
    why: [`resource: ${shape.note}`],
    alternatives: [],
    authored,
    pinned: false,
    leaf: shape.resource.at(-1),
    itemized: shape.itemized,
  };
  const crudWord = (role: OperationKind): string =>
    role === "action" ? (op.method === "get" ? "get" : "run") : config?.verbs?.[role] ?? ROLE_VERB[role];

  if (op.stream) {
    // A declared stream owns its whole route as one namespace, verb segment
    // included: the stream and iterate helpers live there, and kits already
    // address them that way (`client.ticksStream.iterate()`). The method is
    // the plain inferred verb, because `stream` is the helper's own name.
    const whole = routeSegments(op.path).flatMap((segment) => segmentWords(segment.raw));
    const role = shape.role === "action" ? roleFromHttpOnly(op) : shape.role;
    draft.role = role;
    draft.resourceIdents = [camel(whole.length ? whole : ["root"])];
    draft.resource = [whole.length ? whole : ["root"]];
    draft.itemized = [false];
    draft.method = [crudWord(role)];
    draft.methodRule = "crud";
    draft.why = [
      "resource: a declared stream keeps its whole route as one namespace",
      `method: ${op.method.toUpperCase()} on this path is ${crudWord(role)}; stream and iterate are the helpers beside it`,
    ];
    return draft;
  }

  if (style.authority === "operationId" && authored?.scope.length) {
    // The author grouped operations by something the path does not say. Their
    // scope is the resource and their phrase is the method, word for word.
    const pathName = dotted(shape.resource.map((segment) => camel(segment)), camel(shape.routeVerb ?? [crudWord(shape.role)]));
    draft.resourceIdents = authored.scope;
    draft.resource = authored.scope.map((segment) => words(segment));
    draft.resourceRule = "id.scope";
    draft.method = authored.full;
    draft.methodRule = "id.scope";
    draft.why = [`resource and method: operationId "${op.id}" is scope and phrase, and this API's scopes do not follow its paths`];
    draft.alternatives.push({ name: pathName, rule: "path", reason: "the author's operationId grouping wins over the path for this API" });
    return draft;
  }

  if (shape.routeVerb) {
    draft.method = shape.routeVerb;
    if (shape.routeVerbIdent) draft.methodIdent = shape.routeVerbIdent;
    draft.methodRule = shape.rule === "rpc.path" ? "rpc.path" : "path.verb";
    draft.why.push(`method: ${shape.note}`);
    if (authored?.verb && authored.verb !== shape.routeVerb[0]) {
      draft.alternatives.push({
        name: camel([authored.verb, ...authored.rest]),
        rule: "id.verb",
        reason: "the route already ends in a verb",
      });
    }
    return draft;
  }

  const inferred = crudWord(shape.role);
  if (authored?.verb) {
    const generic = GENERIC_READ_VERBS.has(authored.verb);
    // Words after the verb that the route does not carry (`getCurrentToken`,
    // `listActiveUsers`) qualify the name without identifying it. The short
    // form wins; the full phrase is the first thing a collision reaches for.
    const rest: string[] = [];
    const leafWord = shape.resource.at(-1)?.at(-1) ?? "";
    const stutters = shape.resource.at(-1)?.some((word) => sameStem(word, authored.verb!)) ?? false;
    if (stutters) {
      // `refundPayment` on `/refunds`, `search` on `/search`: the verb is the
      // resource's own name, and `refunds.refund()` says it twice.
      draft.method = [inferred];
      draft.methodRule = config?.verbs?.[shape.role as Exclude<OperationKind, "action">] ? "config.verbs" : "crud";
      draft.why.push(`method: operationId verb "${authored.verb}" repeats the resource, so ${inferred}`);
      draft.alternatives.push({ name: authored.verb, rule: "id.verb", reason: "the verb repeats the resource name" });
    } else if (generic && shape.role === "list" && (isPlural(leafWord) || op.paged)) {
      // `getTasksForSection` answers many: the caller's word for that is list.
      draft.method = [inferred, ...rest];
      draft.methodRule = "crud";
      draft.why.push(`method: operationId says "${authored.verb}" but the route answers a collection, so ${inferred}`);
      draft.alternatives.push({ name: camel([authored.verb, ...rest]), rule: "id.verb", reason: "a read verb on a collection is spelled list" });
    } else if (CRUD_VERBS[authored.verb] === shape.role && config?.verbs?.[shape.role as Exclude<OperationKind, "action">]) {
      const house = config.verbs[shape.role as Exclude<OperationKind, "action">]!;
      draft.method = [house, ...rest];
      draft.methodRule = "config.verbs";
      draft.why.push(`method: names.verbs spells ${shape.role} as "${house}"`);
      draft.alternatives.push({ name: camel([authored.verb, ...rest]), rule: "id.verb", reason: "names.verbs sets the house verb" });
    } else {
      draft.method = [authored.verb, ...rest];
      draft.methodRule = "id.verb";
      draft.why.push(`method: operationId "${op.id}" leads with the verb "${authored.verb}"`);
      if (authored.verb !== inferred || rest.length) {
        draft.alternatives.push({ name: inferred, rule: "crud", reason: "the author's verb is more specific than the inferred one" });
      }
    }
    return draft;
  }
  const fromSummary = shape.role !== "list" && shape.role !== "get" ? summaryVerb(op) : undefined;
  if (fromSummary && fromSummary !== inferred) {
    draft.method = [fromSummary];
    draft.methodRule = "summary.verb";
    draft.why.push(`method: summary "${op.summary}" leads with the verb "${fromSummary}"`);
    draft.alternatives.push({ name: inferred, rule: "crud", reason: "the summary names a more specific verb" });
    return draft;
  }
  draft.method = [inferred];
  draft.methodRule = config?.verbs?.[shape.role as Exclude<OperationKind, "action">] ? "config.verbs" : "crud";
  draft.why.push(
    draft.methodRule === "config.verbs"
      ? `method: names.verbs spells ${shape.role} as "${inferred}"`
      : `method: ${op.method.toUpperCase()} on ${lastIsParam(op.path) ? "an item" : "a collection"} path is ${inferred}`,
  );
  if (authored && authored.full.length && !authored.verb) {
    draft.alternatives.push({ name: camel(authored.full), rule: "id.verb", reason: "the operationId carries no verb" });
  }
  return draft;
}

function applyDepth(draft: Draft, maxDepth: number): void {
  if (draft.pinned || draft.resourceIdents || draft.resource.length <= maxDepth) return;
  const before = draft.resource.map((segment) => camel(segment)).join(".");
  const head = draft.resource.slice(0, maxDepth - 1);
  const tail = draft.resource.slice(maxDepth - 1).flat();
  draft.resource = [...head, tail];
  draft.adjusted.push("depth");
  draft.why.push(`depth: ${before} is deeper than ${maxDepth}, so the tail joins into one segment`);
  draft.alternatives.push({ name: dotted(before.split("."), camel(draft.method)), rule: "path", reason: `deeper than names.maxDepth ${maxDepth}` });
}

/**
 * Flat nesting. One resource per collection: the chain is cut at the first
 * segment that is a real resource (an operation lives on it, or a route
 * addresses one of its items), and everything after joins the method.
 * `/inboxes/{id}/threads/{tid}/emails/{eid}/reply` is `inboxes.replyThreadEmail`;
 * `/terminal/readers/{id}` is `terminalReaders.get`, because nothing lives on `/terminal`.
 */
function flatten(drafts: Draft[]): void {
  const chainKey = (segments: Segment[]): string => segments.map((segment) => compact(segment)).join("/");
  const real = new Set<string>();
  for (const draft of drafts) {
    if (draft.resourceRule !== "path") continue;
    real.add(chainKey(draft.resource));
    draft.itemized.forEach((itemized, index) => {
      if (itemized) real.add(chainKey(draft.resource.slice(0, index + 1)));
    });
  }
  for (const draft of drafts) {
    if (draft.pinned || draft.resourceIdents || draft.resourceRule !== "path" || draft.resource.length < 2) continue;
    let cut = draft.resource.length;
    for (let size = 1; size < draft.resource.length; size += 1) {
      if (real.has(chainKey(draft.resource.slice(0, size)))) {
        cut = size;
        break;
      }
    }
    const nested = dotted(draft.resource.map((segment) => camel(segment)), camel(draft.method));
    const head = draft.resource.slice(0, cut);
    const tail = draft.resource.slice(cut);
    const itemized = draft.itemized.slice(cut);
    const said = new Set(draft.authored?.full ?? []);
    const object = tail.flatMap((segment, index) => {
      if (itemized[index]) return singularWords(segment);
      if (index < tail.length - 1) return segment;
      // The last segment is a collection the route does not index into. The
      // author's own word settles its number (`add-thread-labels`); with no
      // word from them, a create makes one (`createLabel`).
      const head = segment.at(-1)!;
      if (draft.role === "list" || said.has(head)) return segment;
      if (said.has(singular(head))) return singularWords(segment);
      return draft.role === "create" ? singularWords(segment) : segment;
    });
    // `listClickedLinks` on `/clicked-links`: the author's words already name the object.
    const have = draft.method.slice(1);
    const add = object.filter((word) => !have.some((other) => sameStem(other, word)));
    draft.resource = [head.flat()];
    draft.itemized = [draft.itemized.slice(0, cut).some(Boolean)];
    if (tail.length) {
      draft.method = [...draft.method, ...add];
      draft.methodIdent = undefined;
    }
    if (cut > 1 || tail.length) {
      draft.why.push(
        tail.length
          ? `flat: ${head.map((segment) => camel(segment)).join(".")} is the resource; ${tail.map((segment) => camel(segment)).join(".")} joins the method`
          : `flat: nothing lives on ${camel(head[0]!)} alone, so the chain is one resource`,
      );
      draft.alternatives.push({ name: nested, rule: "path", reason: "names.nesting is flat; set it to nested for this spelling" });
    }
  }
}

/** Segments a generated resource class cannot expose as an accessor: it keeps its client under this name. */
const RESERVED_SEGMENTS = new Set(["client"]);

/** Nested only. A chain that would need a reserved accessor stops before it; the rest joins the method. */
function foldReserved(draft: Draft): void {
  if (draft.pinned || draft.resourceIdents || draft.resourceRule !== "path") return;
  const at = draft.resource.findIndex((segment, index) => index > 0 && RESERVED_SEGMENTS.has(camel(segment)));
  if (at < 0) return;
  const before = dotted(draft.resource.map((segment) => camel(segment)), camel(draft.method));
  const tail = draft.resource.slice(at).flat();
  draft.resource = draft.resource.slice(0, at);
  draft.itemized = draft.itemized.slice(0, at);
  draft.method = [...draft.method, ...tail];
  draft.adjusted.push("fold");
  draft.why.push(`fold: "${camel(tail)}" is a member every resource class already has, so it joins the method`);
  draft.alternatives.push({ name: before, rule: "path", reason: "the segment is a reserved member name" });
}

function resourceKey(draft: Draft): string {
  return draftResourceIdents(draft).join(".");
}

/**
 * A leaf that holds one operation and hangs off a real resource is not a
 * resource of its own: `webhooks.signingSecret.rotate` reads better as
 * `webhooks.rotateSigningSecret`.
 */
function foldOneOffs(drafts: Draft[]): void {
  const byResource = new Map<string, Draft[]>();
  for (const draft of drafts) byResource.set(resourceKey(draft), [...(byResource.get(resourceKey(draft)) ?? []), draft]);
  const keys = [...byResource.keys()];
  for (const [key, group] of byResource.entries()) {
    if (group.length !== 1) continue;
    const draft = group[0]!;
    if (draft.pinned || draft.resourceIdents || draft.resource.length < 2) continue;
    if (draft.resourceRule !== "path") continue;
    if (keys.some((other) => other.startsWith(`${key}.`))) continue;
    const parentKey = draft.resource.slice(0, -1).map((segment) => camel(segment)).join(".");
    if (!byResource.has(parentKey)) continue;
    const leaf = draft.resource.at(-1)!;
    // A plural leaf is a collection. It holds one operation today and may hold
    // four tomorrow, and a name that has to move then is worse than a deep one now.
    if (isPlural(leaf.at(-1)!)) continue;
    const before = dotted(draft.resource.map((segment) => camel(segment)), camel(draft.method));
    const object = draft.role === "list" || draft.role === "action" ? leaf : singularWords(leaf);
    const restatesLeaf = draft.method.length > 1 && object.every((word) => draft.method.some((have) => sameStem(have, word)));
    draft.resource = draft.resource.slice(0, -1);
    if (!restatesLeaf) draft.method = [...draft.method, ...object];
    draft.adjusted.push("fold");
    draft.why.push(`fold: ${before.split(".").slice(0, -1).join(".")} would hold this one operation, so it joins its parent`);
    draft.alternatives.push({ name: before, rule: "path", reason: "a namespace for a single operation" });
  }
}

/** Rules a person wrote down. The collision ladder may not rename them. */
const EXPLICIT_RULES: ReadonlySet<NameRule> = new Set(["config", "config.legacy", "extension"]);

/** `get /v1/orders/{id}` is `GET /v1/orders/{id}`; an operationId is kept as written. */
function normalizeOperationKey(key: string): string {
  const match = /^([A-Za-z]+)\s+(\/\S*)$/.exec(key.trim());
  return match && HTTP_WORDS.has(match[1]!.toLowerCase()) ? `${match[1]!.toUpperCase()} ${match[2]}` : key;
}

interface ConfiguredOperations {
  /** Normalized key to the key as written and its value. */
  byKey: Map<string, { key: string; value: string | NameOverride }>;
  /** Keys as written that matched an operation. */
  hits: Set<string>;
}

function indexOperations(operations: NamesConfig["operations"]): ConfiguredOperations {
  const byKey = new Map<string, { key: string; value: string | NameOverride }>();
  for (const [key, value] of Object.entries(operations ?? {})) {
    const normal = normalizeOperationKey(key);
    const twin = byKey.get(normal);
    if (twin) throw new Error(`lockstep.yaml names: operations "${twin.key}" and "${key}" name the same route; keep one`);
    byKey.set(normal, { key, value });
  }
  return { byKey, hits: new Set() };
}

/**
 * An owner hint (design-pr3 4.11): the resource chain and method the API owner
 * declared for Fern or Speakeasy. It sits below x-lockstep-name and above
 * inference. A hint that cannot be emitted as written (explicitNameProblem) is
 * ignored and reported, never thrown: the spec is not ours to reject. A group
 * with no vendor is not an owner hint (src/graph/from-legacy.ts keeps the
 * legacy grouping there) and is not read. A Fern method with an empty group
 * sits at the client root, which no target emits, so the inferred resource stays.
 */
function applyOwnerHint(draft: Draft, problems: NameProblem[], open: { resource: boolean; method: boolean }): void {
  const op = draft.op;
  const hints = op.hints;
  if (!hints?.vendor || (!hints.group && !hints.method)) return;
  if (!open.resource && !open.method) return;
  const rule = `owner-hint.${hints.vendor}` as NameRule;
  const routeKey = `${op.method.toUpperCase()} ${op.path}`;
  const chain = (hints.group?.value ?? []).map((segment) => camel(words(segment)));
  const method = hints.method ? camel(words(hints.method.value)) : undefined;
  const written = [...(hints.group?.value ?? []), ...(hints.method ? [hints.method.value] : [])].join(".");
  const problem = explicitNameProblem([...chain, ...(method !== undefined ? [method] : [])].join("."));
  if (problem || (chain.length === 0 && method === undefined)) {
    problems.push({
      code: "hint.unusable",
      ...(op.graphKey ? { key: op.graphKey } : {}),
      message: `the ${hints.vendor} name ${JSON.stringify(written)} on ${routeKey} is ignored: it ${problem ?? "names no resource and no method"}`,
    });
    return;
  }
  const before = dotted(draftResourceIdents(draft), draftMethodIdent(draft));
  const takeResource = open.resource && chain.length > 0;
  const takeMethod = open.method && method !== undefined;
  if (!takeResource && !takeMethod) return;
  if (takeResource) setResource(draft, chain.map(tsMemberIdent), rule);
  if (takeMethod) setMethod(draft, tsMemberIdent(method), rule);
  draft.hinted = true;
  draft.why.push(`${rule}: the ${hints.vendor} name ${JSON.stringify(written)}${chain.length === 0 && hints.group ? "; it sits at the client root, so the inferred resource stays" : ""}`);
  const after = dotted(draftResourceIdents(draft), draftMethodIdent(draft));
  if (after !== before) draft.alternatives.push({ name: before, rule: "path", reason: "an owner hint wins over the inferred name" });
}

function applyOverrides(draft: Draft, options: PlanOptions, configured: ConfiguredOperations, problems: NameProblem[], readOwnerHints: boolean): void {
  const op = draft.op;
  const routeKey = `${op.method.toUpperCase()} ${op.path}`;
  const inferredName = dotted(draftResourceIdents(draft), draftMethodIdent(draft));
  const record = (rule: NameRule, source: string, override: { resource?: string[]; method?: string }, pinSource: string): void => {
    if (!override.resource && !override.method) return;
    if (override.resource) setResource(draft, override.resource.map(tsMemberIdent), rule);
    if (override.method) setMethod(draft, tsMemberIdent(override.method), rule);
    draft.pinned = true;
    draft.ownerPinned = true;
    draft.pinSource = pinSource;
    draft.why.push(`${rule}: ${source}`);
  };
  const extension = op.nameOverride;
  if (extension) {
    const problem = explicitNameProblem(extension);
    if (problem) throw new Error(`x-lockstep-name on ${routeKey} ${problem}`);
    record("extension", `x-lockstep-name: ${extension}`, parseOverride(extension), "x-lockstep-name");
  }
  // The legacy overlay is keyed by the spelling it was written against, which never saw an owner hint.
  const legacyFlat = flatIdent(draftResourceIdents(draft));
  const legacyMethod = draftMethodIdent(draft);
  // An owner hint ranks below x-lockstep-name: it fills only the parts the extension left open.
  if (readOwnerHints) {
    const set = extension ? parseOverride(extension) : {};
    applyOwnerHint(draft, problems, { resource: set.resource === undefined, method: set.method === undefined });
  }
  const legacy = options.legacy;
  if (legacy) {
    const methodHit = legacy.methods?.[routeKey] ?? legacy.methods?.[op.id] ?? legacy.methods?.[`${legacyFlat}.${legacyMethod}`];
    const resourceHit = legacy.resources?.[op.id] ?? legacy.resources?.[legacyFlat];
    if (methodHit || resourceHit) {
      record(
        "config.legacy",
        `naming: in lockstep.yaml${resourceHit ? ` resource ${resourceHit}` : ""}${methodHit ? ` method ${methodHit}` : ""}`,
        {
          ...(resourceHit ? { resource: resourceHit.split(".").filter(Boolean) } : {}),
          ...(methodHit ? { method: methodHit } : {}),
        },
        "naming: in lockstep.yaml",
      );
    }
  }
  const byId = configured.byKey.get(op.id);
  const byRoute = configured.byKey.get(routeKey);
  if (byId && byRoute) throw new Error(`lockstep.yaml names: operations "${byId.key}" and "${byRoute.key}" both name ${routeKey}; keep one`);
  const hit = byId ?? byRoute;
  if (hit) {
    configured.hits.add(hit.key);
    const shown = typeof hit.value === "string" ? hit.value : JSON.stringify(hit.value);
    record("config", `names.operations in lockstep.yaml: ${shown}`, parseOverride(hit.value), `names.operations "${hit.key}"`);
  }
  const frozen = options.frozen?.get(draft.key);
  if (frozen) {
    const current = dotted(draftResourceIdents(draft), draftMethodIdent(draft));
    draft.resourceIdents = frozen.resourcePath?.length ? [...frozen.resourcePath] : [frozen.resource];
    draft.resource = draft.resourceIdents.map((ident) => words(ident));
    draft.methodIdent = frozen.method;
    draft.method = words(frozen.method);
    draft.resourceRule = "lockfile";
    draft.methodRule = "lockfile";
    draft.adjusted = [];
    draft.pinned = true;
    draft.pinSource = "lockstep.lock";
    draft.why.push(`lockfile: lockstep.lock pinned ${frozen.resource}.${frozen.method}; run lockstep upgrade to rename`);
    if (current !== `${frozen.resource}.${frozen.method}`) {
      draft.alternatives.push({ name: current, rule: "path", reason: "the lockfile pin wins until lockstep upgrade" });
    }
  }
  const finalName = dotted(draftResourceIdents(draft), draftMethodIdent(draft));
  if (draft.pinned && finalName !== inferredName && !draft.alternatives.some((alt) => alt.name === inferredName)) {
    draft.alternatives.push({ name: inferredName, rule: "path", reason: "an explicit name wins over the inferred one" });
  }
}

function versionWord(path: string): string | undefined {
  const match = /\/(v\d+)(?=\/|$)/i.exec(pathForNaming(path));
  return match?.[1]?.toLowerCase();
}

interface CollisionCandidate {
  words: string[];
  /** A last resort: it tells the twins apart without saying anything a caller would recognize. */
  fallback?: boolean;
}

/** Second words for a twin, most readable first. None is an underscore or an HTTP verb alone; the last rungs are marked. */
function collisionCandidates(draft: Draft, winner: Draft | undefined): CollisionCandidate[] {
  const base = draft.method;
  const out: string[][] = [];
  if (draft.op.method === "put" && base[0] === "update") out.push(["replace", ...base.slice(1)]);
  if (draft.authored?.verb) {
    const all = draft.authored.full.slice(draft.authored.full.indexOf(draft.authored.verb));
    out.push(all);
  }
  // Two routes that differ only in how they spell one segment (`/people` and
  // `/persons`): the route's own spelling tells them apart.
  const rawLeaf = routeSegments(draft.op.path).filter((segment) => !isVerbLeaf(segment.raw)).at(-1);
  if (rawLeaf && base.length > 1) out.push([base[0]!, ...words(rawLeaf.raw)]);
  if (lastIsParam(draft.op.path)) {
    const last = words(/\{([^}]+)\}\s*$/.exec(pathForNaming(draft.op.path).replace(/\/$/, ""))?.[1] ?? "");
    if (last.length && !last.every((word) => base.some((have) => sameStem(have, word)))) out.push([...base, "by", ...last]);
  }
  const version = versionWord(draft.op.path);
  if (version && version !== (winner ? versionWord(winner.op.path) : undefined)) out.push([...base, version]);
  if (draft.leaf && draft.leaf.length && !draft.resource.some((segment) => segment.join(" ") === draft.leaf!.join(" "))) {
    out.push([...base, ...draft.leaf]);
  }
  const raw = staticPathSegments(draft.op.path).flatMap((segment) => words(segment));
  const mine = new Set(draft.resource.flat());
  const extra = raw.filter((word) => !mine.has(word));
  if (extra.length) out.push([...base, "for", ...extra]);
  const lastResort: string[][] = [[...base, "via", draft.op.method], [...base, ...raw, ...paramWords(draft.op.path)]];
  if (draft.op.idAuthored) lastResort.push([...base, ...words(draft.op.id)]);
  return [...out.map((list) => ({ words: list })), ...lastResort.map((list) => ({ words: list, fallback: true }))];
}

/**
 * One spelling per route segment. respell reads a lower-case run against each operation's own id, so one segment
 * can come out two ways (Zoom's /metrics/zoomrooms is `zoomRooms` for dashboardZoomRooms and `zoomrooms` for
 * dashboardZoomRoom). Two sibling namespaces whose identifiers differ only in case are one resource split in two,
 * and their files collide on a case-insensitive file system. Every draft takes one spelling per segment, keyed by
 * its lower-cased chain: a written-down one (a pin, config, an extension) first, else the one with the most words,
 * else the first in graph order. A written-down spelling is never changed.
 */
function unifySpellings(drafts: Draft[]): void {
  const written = (draft: Draft): boolean => draft.pinned || draft.resourceRule === "lockfile" || EXPLICIT_RULES.has(draft.resourceRule);
  const chosen = new Map<string, { ident: string; words: string[]; written: boolean }>();
  const keyAt = (idents: readonly string[], depth: number): string => idents.slice(0, depth + 1).map((ident) => ident.toLowerCase()).join("/");
  for (const draft of drafts) {
    if (draft.op.graphqlField !== undefined) continue;
    const idents = draftResourceIdents(draft);
    idents.forEach((ident, depth) => {
      const key = keyAt(idents, depth);
      const list = draft.resourceIdents ? words(ident) : [...draft.resource[depth]!];
      const known = chosen.get(key);
      const mine = { ident, words: list, written: written(draft) };
      if (!known || (mine.written && !known.written) || (mine.written === known.written && !known.written && list.length > known.words.length)) chosen.set(key, mine);
    });
  }
  for (const draft of drafts) {
    if (draft.op.graphqlField !== undefined || written(draft)) continue;
    const idents = draftResourceIdents(draft);
    const want = idents.map((ident, depth) => chosen.get(keyAt(idents, depth))?.ident ?? ident);
    if (want.every((ident, depth) => ident === idents[depth])) continue;
    draft.resource = want.map((ident, depth) => (ident === idents[depth] ? [...draft.resource[depth]!] : [...chosen.get(keyAt(idents, depth))!.words]));
    if (draft.resourceIdents) draft.resourceIdents = want;
    draft.why.push(`resource: ${want.join(".")} is the spelling the other operations on this route segment use`);
  }
}

/**
 * One chain per flat namespace. A resource class is emitted under its flat identifier, so `chatCompletions`
 * and `chat.completions` are one class, and the SDKs reach it through one chain. When two drafts spell one
 * flat identifier with different chains (OpenAI: the declared stream POST /chat/completions keeps its route
 * as one namespace, its siblings nest as chat.completions), every draft takes the deepest chain, the first
 * one written on a tie. Without this the plan names `chatCompletions.create` while the emitters write it
 * under `chat.completions`, and bind refuses the kit.
 */
function unifyChains(drafts: Draft[]): void {
  const chainOf = new Map<string, Draft>();
  for (const draft of drafts) {
    if (draft.op.graphqlField !== undefined) continue;
    const idents = draftResourceIdents(draft);
    const key = flatIdent(idents);
    const known = chainOf.get(key);
    if (!known || draftResourceIdents(known).length < idents.length) chainOf.set(key, draft);
  }
  for (const draft of drafts) {
    if (draft.op.graphqlField !== undefined) continue;
    const idents = draftResourceIdents(draft);
    const canon = chainOf.get(flatIdent(idents))!;
    const want = draftResourceIdents(canon);
    if (canon === draft || want.join("\0") === idents.join("\0")) continue;
    draft.resourceIdents = [...want];
    draft.resource = canon.resource.map((segment) => [...segment]);
    draft.itemized = [...canon.itemized];
    draft.why.push(`resource: ${want.join(".")} is the chain its siblings already use for this namespace`);
  }
}

function resolveCollisions(drafts: Draft[]): void {
  // Keyed by the flat identifier, because that is what a resource class is
  // emitted under: `a.bC` and `a.b.c` share one class and so one namespace.
  const byResource = new Map<string, Draft[]>();
  const children = new Map<string, Set<string>>();
  for (const draft of drafts) {
    const idents = draftResourceIdents(draft);
    const key = flatIdent(idents);
    byResource.set(key, [...(byResource.get(key) ?? []), draft]);
    for (let depth = 1; depth < idents.length; depth += 1) {
      const parent = flatIdent(idents.slice(0, depth));
      children.set(parent, (children.get(parent) ?? new Set()).add(idents[depth]!));
    }
  }
  for (const [key, group] of byResource.entries()) {
    // A child namespace is a member of its parent; a method may not take its name.
    const used = new Map<string, Draft | undefined>();
    for (const child of children.get(key) ?? []) used.set(child.toLowerCase(), undefined);
    // A draft whose method is the author's whole phrase outranks one that
    // reached the same spelling by dropping words: OpenAI's createRun keeps
    // `createRun`, and createThreadAndRun, which flattens to it, steps aside.
    const verbatim = (draft: Draft): boolean =>
      draft.authored !== undefined && camel(draft.authored.full).toLowerCase() === draftMethodIdent(draft).toLowerCase();
    // A shipped name outranks a new explicit one: the lock is a promise to callers.
    const ordered = [...group].sort(
      (left, right) =>
        Number(right.pinned) - Number(left.pinned) ||
        Number(right.methodRule === "lockfile") - Number(left.methodRule === "lockfile") ||
        Number(right.hinted === true) - Number(left.hinted === true) ||
        Number(verbatim(right)) - Number(verbatim(left)) ||
        (left.op.path.match(/\{/g)?.length ?? 0) - (right.op.path.match(/\{/g)?.length ?? 0) ||
        (METHOD_ORDER[left.op.method] ?? 9) - (METHOD_ORDER[right.op.method] ?? 9) ||
        left.op.path.localeCompare(right.op.path) ||
        left.op.id.localeCompare(right.op.id),
    );
    for (const draft of ordered) {
      const want = draftMethodIdent(draft).toLowerCase();
      if (!used.has(want)) {
        used.set(want, draft);
        continue;
      }
      const winner = used.get(want);
      const taken = draftMethodIdent(draft);
      if (EXPLICIT_RULES.has(draft.methodRule)) {
        // Somebody wrote this name down. Renaming it would ship a spelling nobody asked for.
        const name = dotted(draftResourceIdents(draft), taken);
        const mine = `${draft.pinSource ?? draft.methodRule} for ${draft.op.method.toUpperCase()} ${draft.op.path}`;
        if (!winner) throw new Error(`naming: ${name} is a child namespace of ${key}, so ${mine} cannot use it as a method. Give it another name.`);
        const theirs = `${winner.pinSource ?? `the ${winner.methodRule} rule`} for ${winner.op.method.toUpperCase()} ${winner.op.path}`;
        const upgrade = winner.methodRule === "lockfile" ? ", or run lockstep upgrade to move the shipped one" : "";
        throw new Error(`naming: ${name} is wanted twice: ${theirs}, and ${mine}. Give one of them another name${upgrade}.`);
      }
      let chosen: string[] | undefined;
      let fallback = false;
      for (const candidate of collisionCandidates(draft, winner)) {
        const ident = camel(candidate.words).toLowerCase();
        if (ident && !used.has(ident)) {
          chosen = candidate.words;
          fallback = candidate.fallback === true;
          break;
        }
      }
      if (!chosen) {
        // Unreachable while a method and path identify an operation; counted, never colliding.
        let n = 2;
        while (used.has(`${want}${n}`)) n += 1;
        chosen = [...draft.method, String(n)];
        fallback = true;
      }
      draft.method = chosen;
      draft.methodIdent = undefined;
      draft.adjusted.push("collision");
      if (fallback) draft.adjusted.push("collision.fallback");
      draft.why.push(
        winner
          ? `collision: ${key}.${taken} is ${winner.op.method.toUpperCase()} ${winner.op.path}, so this one is ${camel(chosen)}`
          : `collision: ${key}.${taken} is a child namespace, so this one is ${camel(chosen)}`,
      );
      draft.alternatives.push({ name: dotted(draftResourceIdents(draft), taken), rule: draft.methodRule, reason: "taken in this namespace" });
      used.set(camel(chosen).toLowerCase(), draft);
    }
  }
}

/** Method word lists to try, in order, when an emitter owns the chosen word in that namespace. */
function fallbackWords(draft: Draft): string[][] {
  const base = draft.method;
  const leaf = draft.resource.at(-1) ?? [];
  const object = draft.role === "list" ? leaf : singularWords(leaf);
  const lists = [[...base, ...object], [...base, ...draft.resource.flat()], [...base, "request"], [...base, "via", draft.op.method]];
  const seen = new Set<string>([camel(base)]);
  const out: string[][] = [];
  for (const list of lists) {
    const name = camel(list);
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(list);
  }
  return out;
}

function fallbacksFor(draft: Draft): string[] {
  return fallbackWords(draft).map((list) => camel(list));
}

/**
 * RPC-style APIs (design-pr3 4.11): the tree rule misfires when most routes are
 * method names. True when more than half of the operations take their resource
 * from the dotted route (rule rpc.path), or when no path segment is shared by
 * three or more operations.
 */
function rpcStyled(drafts: readonly Draft[]): boolean {
  const rest = drafts.filter((draft) => draft.op.graphqlField === undefined);
  if (!rest.length) return false;
  if (rest.filter((draft) => draft.resourceRule === "rpc.path").length * 2 > rest.length) return true;
  const counts = new Map<string, number>();
  for (const draft of rest) {
    for (const segment of new Set(routeSegments(draft.op.path).map((row) => row.raw))) counts.set(segment, (counts.get(segment) ?? 0) + 1);
  }
  return ![...counts.values()].some((count) => count >= 3);
}

/**
 * The flat fallback. A dotted route's first group is the resource and the rest
 * is the method (`users.profile.get` is `users.profileGet`); a leading version
 * or noise group names nothing. Every other route takes the flat nesting rule,
 * because on a REST route the rest is nouns, not a verb.
 */
function rpcFlatten(drafts: Draft[]): void {
  for (const draft of drafts) {
    if (draft.pinned || draft.op.graphqlField !== undefined || draft.op.stream || draft.resourceRule !== "rpc.path") continue;
    const groups = [...draft.resource];
    while (groups.length > 1 && (isVersionSegment(compact(groups[0]!)) || isNoiseSegment(compact(groups[0]!)))) groups.shift();
    if (!groups.length) continue;
    const before = dotted(draftResourceIdents(draft), draftMethodIdent(draft));
    const method = [...groups.slice(1).flat(), ...draft.method];
    draft.resource = [groups[0]!];
    draft.resourceIdents = [camel(groups[0]!)];
    draft.itemized = [false];
    draft.method = method;
    draft.methodIdent = undefined;
    const after = dotted(draftResourceIdents(draft), draftMethodIdent(draft));
    if (after !== before) {
      draft.why.push(`rpc: most routes of this API are method names, so ${camel(groups[0]!)} is the resource and ${camel(method)} the method`);
      draft.alternatives.push({ name: before, rule: "rpc.path", reason: "the flat fallback for an RPC-style API" });
    }
  }
  flatten(drafts);
}

interface Solved {
  drafts: Draft[];
  style: ApiStyle;
  nesting: "flat" | "nested";
  maxDepth: number;
  problems: NameProblem[];
}

/** The pipeline over engine rows. `fromRows`: the input came as NameInput rows (owner hints, the RPC fallback). */
function solve(ops: readonly EngineOp[], options: PlanOptions, defaultNesting: "flat" | "nested", fromRows: boolean): Solved {
  const maxDepth = Math.max(1, Math.floor(options.config?.maxDepth ?? DEFAULT_MAX_DEPTH));
  const style = detectStyle(ops);
  const getPaths = new Set(ops.filter((op) => op.method === "get").map((op) => pathForNaming(op.path)));
  const tenant = detectTenant(ops);
  const drafts = ops.map((op) => buildDraft(op, op.resource, style, getPaths.has(pathForNaming(op.path)), options.config, tenant));
  // The fallback corrects the nested default; a flat default (compat) or a names.nesting setting is taken as it is.
  const rpc = fromRows && options.config?.nesting === undefined && defaultNesting === "nested" && rpcStyled(drafts);
  const nesting = rpc ? "flat" : (options.config?.nesting ?? defaultNesting);
  if (rpc) {
    rpcFlatten(drafts);
  } else if (nesting === "nested") {
    for (const draft of drafts) foldReserved(draft);
    for (const draft of drafts) applyDepth(draft, maxDepth);
    foldOneOffs(drafts);
  } else {
    flatten(drafts);
  }
  const configured = indexOperations(options.config?.operations);
  const problems: NameProblem[] = [];
  const readOwnerHints = fromRows && (options.readOwnerHints ?? true);
  for (const draft of drafts) applyOverrides(draft, options, configured, problems, readOwnerHints);
  const unmatched = [...configured.byKey.values()].map((row) => row.key).filter((key) => !configured.hits.has(key));
  if (unmatched.length) {
    throw new Error(
      `lockstep.yaml ${unmatched.map((key) => `names.operations "${key}"`).join(", ")} ${unmatched.length === 1 ? "matches" : "match"} no operation. A key is an operationId or "METHOD /path" as the spec writes it.`,
    );
  }
  unifySpellings(drafts);
  unifyChains(drafts);
  resolveCollisions(drafts);
  return { drafts, style, nesting, maxDepth, problems };
}

function finalAlternatives(draft: Draft): NameAlternative[] {
  const resourcePath = draftResourceIdents(draft);
  return dedupeAlternatives(
    draft.alternatives.map((alternative) => (alternative.name.includes(".") ? alternative : { ...alternative, name: dotted(resourcePath, alternative.name) })),
    dotted(resourcePath, draftMethodIdent(draft)),
  );
}

/** Every namespace, parents before children, keyed by flat identifier. */
function nameNodes(paths: readonly (readonly string[])[]): Map<string, NameNode> {
  const nodes = new Map<string, NameNode>();
  const childSets = new Map<string, Set<string>>();
  const withOps = new Set(paths.map((path) => path.join(".")));
  for (const resourcePath of paths) {
    for (let depth = 1; depth <= resourcePath.length; depth += 1) {
      const path = resourcePath.slice(0, depth);
      const id = flatIdent(path);
      if (!nodes.has(id)) {
        nodes.set(id, { path, resource: id, segment: path.at(-1)!, hasOperations: withOps.has(path.join(".")), children: [] });
      }
      if (depth > 1) {
        const parent = flatIdent(resourcePath.slice(0, depth - 1));
        childSets.set(parent, (childSets.get(parent) ?? new Set()).add(id));
      }
    }
  }
  for (const [id, set] of childSets.entries()) {
    const node = nodes.get(id);
    if (node) nodes.set(id, { ...node, children: [...set] });
  }
  return nodes;
}

/** The engine rows of an ApiIR: resources in order, operations in order. */
function irEngineOps(api: ApiIR): EngineOp[] {
  return api.resources.flatMap((resource) =>
    resource.operations.map((op): EngineOp => ({
      id: op.id,
      // The engine always read `idAuthored` for truth, and a GraphQL operation can leave it unset.
      idAuthored: op.idAuthored === true,
      method: op.method,
      path: op.path,
      kind: op.kind,
      ...(op.summary !== undefined ? { summary: op.summary } : {}),
      stream: op.stream === true,
      paged: op.pagination !== undefined,
      ...(op.graphql ? { graphqlField: op.graphql.field } : {}),
      ...(op.nameOverride !== undefined ? { nameOverride: op.nameOverride } : {}),
      resource: resource.name,
    })),
  );
}

function rowEngineOps(inputs: readonly NameInput[]): EngineOp[] {
  return inputs.map((input): EngineOp => ({
    graphKey: input.key,
    id: input.operationId,
    idAuthored: input.idAuthored,
    method: input.method,
    path: input.path,
    kind: input.kind,
    ...(input.summary !== undefined ? { summary: input.summary } : {}),
    stream: input.stream,
    paged: input.paged,
    ...(input.graphqlField !== undefined ? { graphqlField: input.graphqlField } : {}),
    ...(input.nameOverride !== undefined ? { nameOverride: input.nameOverride } : {}),
    resource: input.resource,
    ...(input.hints ? { hints: input.hints } : {}),
  }));
}

function planFromIr(api: ApiIR, options: PlanOptions): NamePlan {
  const { drafts, style, nesting, maxDepth } = solve(irEngineOps(api), options, options.defaultNesting ?? "flat", false);
  const names = drafts.map((draft): PlannedName => {
    const resourcePath = draftResourceIdents(draft);
    const method = draftMethodIdent(draft);
    const resourceWords = draft.resource;
    return Object.freeze({
      key: draft.key,
      operationId: draft.op.id,
      httpMethod: draft.op.method.toUpperCase(),
      path: draft.op.path,
      role: draft.role,
      resourcePath: Object.freeze([...resourcePath]),
      resource: flatIdent(resourcePath),
      method,
      name: dotted(resourcePath, method),
      rules: Object.freeze({ resource: draft.resourceRule, method: draft.methodRule, adjusted: Object.freeze([...draft.adjusted]) }),
      why: Object.freeze([...draft.why]),
      alternatives: Object.freeze(finalAlternatives(draft)),
      fallbacks: Object.freeze(fallbacksFor(draft)),
      surfaces: Object.freeze({
        ts: dotted(resourcePath, tsMemberIdent(method)),
        python: [...resourceWords.map((segment) => pyMember(segment)), pyMember(draft.method)].join("."),
        go: [...resourceWords.map((segment) => goExported(segment)), goExported(draft.method)].join("."),
        cli: [...resourceWords.map((segment) => kebab(segment)), kebab(draft.method)].join(" "),
        mcp: snake([...resourceWords.flat(), ...draft.method]),
      }),
    });
  });
  return Object.freeze({
    names: Object.freeze(names),
    byKey: new Map(names.map((name) => [name.key, name])),
    nodes: nameNodes(names.map((name) => name.resourcePath)),
    style: Object.freeze({ ids: style.separator ? "scoped" : "plain", authority: style.authority, nesting, maxDepth }),
  });
}

function planFromRows(inputs: readonly NameInput[], options: PlanOptions): CanonicalPlan {
  const ops = rowEngineOps(inputs);
  const solved = solve(ops, options, options.defaultNesting ?? "nested", true);
  const problems = [...solved.problems];
  // Nested by default: keep the flat spelling of each inferred nested name as a deprecated alias (design-pr3
  // decision 4). The aliases must not depend on the lock, or a second generate (which reads the lock the first
  // one wrote) drops what the first one emitted and the kit is not a fixed point. So the flat spelling is solved
  // with no lock pin at all, the owner's own names still applied, and only a name that is nested (a chain of
  // two or more) and that nobody wrote down gets one.
  const flatByKey = new Map<OperationKey, { resource: string; method: string }>();
  if (solved.nesting === "nested" && options.config?.nesting === undefined) {
    try {
      const { frozen: _frozen, ...unpinned } = options;
      const flat = solve(ops, { ...unpinned, config: { ...options.config, nesting: "flat" } }, "flat", true);
      for (const draft of flat.drafts) flatByKey.set(draft.op.graphKey!, { resource: flatIdent(draftResourceIdents(draft)), method: draftMethodIdent(draft) });
    } catch (error) {
      problems.push({ code: "flat.unplanned", message: `no flat aliases: ${error instanceof Error ? error.message : String(error)}` });
    }
  }
  const names = new Map<OperationKey, CanonicalName>();
  let hinted = 0;
  let counted = 0;
  for (const draft of solved.drafts) {
    const key = draft.op.graphKey!;
    if (names.has(key)) throw new Error(`naming: two operations share the key ${key}`);
    const resourcePath = draftResourceIdents(draft);
    const method = draftMethodIdent(draft);
    const full = dotted(resourcePath, method);
    const flat = draft.hinted || draft.ownerPinned || resourcePath.length < 2 ? undefined : flatByKey.get(key);
    if (draft.op.graphqlField === undefined) {
      counted += 1;
      if (draft.hinted) hinted += 1;
    }
    names.set(
      key,
      Object.freeze({
        key,
        operationId: draft.op.id,
        role: draft.role,
        resourcePath: Object.freeze([...resourcePath]),
        method,
        verb: Object.freeze([...draft.method]),
        full,
        rules: Object.freeze({ resource: draft.resourceRule, method: draft.methodRule, adjusted: Object.freeze([...draft.adjusted]) }),
        why: Object.freeze([...draft.why]),
        alternatives: Object.freeze(finalAlternatives(draft)),
        fallbacks: Object.freeze(fallbackWords(draft).map((list) => Object.freeze(list))),
        pinned: draft.pinned,
        ...(flat && `${flat.resource}.${flat.method}` !== full ? { flat: Object.freeze(flat) } : {}),
      }),
    );
  }
  const authority = counted > 0 && hinted * 2 > counted ? "owner-hint" : solved.style.authority;
  return Object.freeze({
    names,
    nodes: nameNodes([...names.values()].map((name) => name.resourcePath)),
    style: Object.freeze({ nesting: solved.nesting, maxDepth: solved.maxDepth, authority, ids: solved.style.separator ? "scoped" : "plain" }),
    problems: Object.freeze(problems.map((problem) => Object.freeze(problem))),
  });
}

/**
 * Names every operation. Rows (`nameInputs(graph)`) give a CanonicalPlan keyed
 * by OperationKey; an ApiIR gives today's NamePlan, unchanged, keyed by the
 * lock unit key. Stage m1-switch removes the ApiIR branch.
 */
export function planNames(api: ApiIR, options?: PlanOptions): NamePlan;
export function planNames(inputs: readonly NameInput[], options?: PlanOptions): CanonicalPlan;
export function planNames(input: ApiIR | readonly NameInput[], options: PlanOptions = {}): NamePlan | CanonicalPlan {
  return isNameInputs(input) ? planFromRows(input, options) : planFromIr(input, options);
}

function isNameInputs(input: ApiIR | readonly NameInput[]): input is readonly NameInput[] {
  return Array.isArray(input);
}

/**
 * The spec path an operation was read from, query and fragment included, for
 * the grouping step. The lowerer points an operation at `#/paths/<path>/<method>`;
 * any other pointer (a GraphQL field, a v1 IR read back) gives the wire path.
 */
function specPathOf(pointer: string, wirePath: string): string {
  const parts = pointerParts(pointer);
  return parts.length === 3 && parts[0] === "paths" && parts[1] ? parts[1] : wirePath;
}

/**
 * One NameInput per operation, in graph order. The resource comes from the one
 * grouping step (src/shape.ts groupResources over groupingTags of the
 * operation's tags), except for a GraphQL field: its resource is the type the
 * schema grouped it under, which src/graph/from-legacy.ts keeps as the first
 * entry of `grouping.hints.group` with no vendor. An operation without an
 * operationId gets v1's synthetic id, `<resource>_<kind>_<position>`.
 */
export function nameInputs(graph: ApiGraph): NameInput[] {
  const nodes = [...graph.operations.values()];
  const grouping = groupResources(nodes.map((node) => ({
    method: node.route.method,
    path: specPathOf(node.pointer, node.route.path),
    tags: groupingTags(node.grouping.tags),
    ...(node.operationId?.authored ? { operationId: node.operationId.value } : {}),
  })));
  return nodes.map((node, index): NameInput => {
    const legacyGroup = node.grouping.hints && !node.grouping.hints.vendor ? node.grouping.hints.group?.value[0] : undefined;
    const resource = (node.graphql ? (legacyGroup ?? node.grouping.tags[0]) : undefined) ?? grouping.names[index]!;
    return {
      key: node.key,
      operationId: node.operationId?.value ?? `${resource}_${node.kind.value}_${index + 1}`,
      idAuthored: node.operationId?.authored ?? false,
      method: node.route.method,
      path: node.route.path,
      kind: node.kind.value,
      tags: node.grouping.tags,
      ...(node.doc?.summary !== undefined ? { summary: node.doc.summary } : {}),
      ...(node.grouping.hints ? { hints: node.grouping.hints } : {}),
      ...(node.graphql ? { graphqlField: node.graphql.field } : {}),
      ...(node.variant ? { variant: node.variant } : {}),
      resource,
      paged: node.pagination !== undefined,
      stream: node.stream !== undefined,
      ...(node.grouping.hints?.lockstepName ? { nameOverride: node.grouping.hints.lockstepName.value } : {}),
    };
  });
}

function dedupeAlternatives(alternatives: NameAlternative[], chosen: string): NameAlternative[] {
  const seen = new Set<string>([chosen]);
  const out: NameAlternative[] = [];
  for (const alternative of alternatives) {
    if (seen.has(alternative.name)) continue;
    seen.add(alternative.name);
    out.push(Object.freeze({ ...alternative }));
  }
  return out;
}

