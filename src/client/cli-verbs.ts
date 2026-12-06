/**
 * The CLI command tree (design-pr7 5.5, decision D6): where each operation sits
 * in the generated CLI and which leaf verb it takes. Used by the `cli` branch of
 * spellTarget (src/client/names/collisions.ts) when the planner spells the
 * standard tree; the flat `<group> <command>` ladder there stays for the legacy
 * CLI renderer.
 *
 * Groups are the route's literal segments, after a leading version segment
 * (`v1`, `api`, `rest`). The resource tree of PR 3 is flat on large specs
 * (GitHub plans 1,281 operations under one segment each), so the route is what
 * tells `pulls comments` from `pulls reviews`. The leaf verb:
 *
 *   kind          list, get, create, update, delete as the operation's kind says; a PUT where the same route
 *                 also takes PATCH is `replace`
 *   path-action   a POST to a literal that follows a path parameter (or that the canonical verb names) and is
 *                 not a collection: that literal, singular (`/payments/{id}/cancels` is `cancel`)
 *   canonical     a route several operations share (GraphQL, a dispatch): the resource chain and the
 *                 canonical verb
 *
 * A clash inside one group keeps the standard verb for the operation it fits
 * best (its canonical verb is that verb, then the route shape the verb names: an
 * item for get, update, delete and replace, a collection for list and create);
 * the others fall back to the path action, the canonical verb without the words
 * the group already says, the whole canonical verb, the operationId's words and
 * then a counter. A leaf never takes a name a sibling group has, and a root
 * group never takes a command the CLI runtime owns (it becomes `<name>-api`).
 *
 * Pure: no file read, no environment, no module state.
 */
import type { HttpMethod, OperationKind } from "../ir.js";
import type { OperationKey } from "../match/key.js";
import type { OperationContract } from "./model.js";
import { singular, words } from "./names/words.js";

/**
 * Every flag the CLI runtime owns (design 5.6), long names without the dashes. A field never takes one of these
 * as its flag: a paging field maps to the global flag of its role, any other field is renamed `<location>-<name>`.
 */
export const RESERVED_FLAGS: ReadonlySet<string> = Object.freeze(new Set([
  "help", "version", "json", "jsonl", "raw", "fields", "limit", "all", "page-size", "next", "yes", "dry-run",
  "no-input", "debug", "quiet", "no-color", "base-url", "profile", "timeout", "max-retries", "idempotency-key", "data",
  "token-stdin", "max-all",
]));

/**
 * The short forms of the global flags, `-h`, `-y` and `-q`. Every other single letter is reserved for later short
 * forms. A field never takes a short form: its flag is always long, so a field named `q` is `--q`, which the parser
 * reads apart from `-q` (src/kit-runtime/cli/parse.ts takes a lone dash and one letter as a short form only).
 */
export const SHORT_FLAGS: Readonly<Record<string, string>> = Object.freeze({ h: "help", y: "yes", q: "quiet" });

/** A long flag name a field may not take: one the CLI runtime owns. */
export function isReservedFlag(name: string): boolean {
  return RESERVED_FLAGS.has(name);
}

/** The global flag a paging field maps to when its own name is reserved (design 5.5). */
export const PAGING_GLOBAL: Readonly<Record<string, string>> = Object.freeze({ "page-size": "page-size", cursor: "next" });

/** The leaf verbs of rule "kind" (design 5.5), and `replace` and `search` as the gate counts them. */
export const STANDARD_VERBS: readonly string[] = Object.freeze(["list", "get", "create", "update", "delete", "replace", "search"]);

/**
 * Root commands the generated CLI owns (src/kit-runtime/cli). An API group with one of these names is renamed
 * `<name>-api`; `__complete` is the hidden completion entry.
 */
export const CLI_COMMANDS: readonly string[] = Object.freeze(["help", "auth", "completion", "context", "schema", "search", "version", "__complete"]);

export type CliVerbRule = "kind" | "path-action" | "canonical" | "collision";

/** What the tree reads of one operation. One row per operation, in graph order. */
export interface CliTreeRow {
  readonly key: OperationKey;
  readonly operationId: string;
  readonly method: HttpMethod;
  /** The wire path: no query, no fragment. */
  readonly path: string;
  readonly kind: OperationKind;
  /** The canonical verb words (CanonicalName.verb). */
  readonly verb: readonly string[];
  /** The canonical resource chain, camelCase (CanonicalName.resourcePath). */
  readonly resource: readonly string[];
  /** The route is shared with other operations (GraphQL, a dispatch): the path says nothing about the operation. */
  readonly shared?: boolean;
  /** lockstep.yaml names the resource (`names:` or the older `naming:` overlay): its groups are that name, as on every other target. */
  readonly configured?: boolean;
}

export interface CliPlace {
  /** Groups, then the leaf verb. */
  readonly path: readonly string[];
  readonly rule: CliVerbRule;
}

const VERSION_SEGMENT = /^(v\d+([a-z]+\d*)?|api|rest)$/i;
const STOP_WORDS = new Set(["a", "an", "the", "for", "of", "to", "in", "on", "by", "with", "from", "and", "or"]);
const KIND_VERBS: ReadonlySet<OperationKind> = new Set(["list", "get", "create", "update", "delete"]);
const ITEM_VERBS = new Set(["get", "update", "delete", "replace"]);

/** One kebab word chain for a route segment or an identifier: camel humps and every non-alphanumeric run split. */
export function cliWord(raw: string): string {
  const out = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return out || "x";
}

const isParam = (segment: string): boolean => segment.includes("{") || segment.startsWith(":");

/** The route's segments after a leading version segment. */
function routeSegments(path: string): string[] {
  const segments = path.split("?")[0]!.split("/").filter(Boolean);
  let start = 0;
  while (start < segments.length && !isParam(segments[start]!) && VERSION_SEGMENT.test(segments[start]!)) start += 1;
  return segments.slice(start);
}

const shapeOf = (segments: readonly string[]): string => segments.map((segment) => (isParam(segment) ? "{}" : segment)).join("/");

/** The singular kebab form of a segment's last word: `cancels` is `cancel`, `change_protection` stays. */
function actionWord(segment: string): string {
  const parts = cliWord(segment).split("-");
  return [...parts.slice(0, -1), singular(parts.at(-1)!)].join("-");
}

interface Draft {
  row: CliTreeRow;
  groups: string[];
  verb?: string;
  rule: CliVerbRule;
  /** The literal a path action names, kept to put back as a group when the leaf would shadow a group. */
  action?: string;
}

/**
 * Where every operation sits in the CLI tree. `taken` holds pinned paths (a lockfile that pins its names): they
 * keep their slot and are not returned; the tree places every other row around them.
 */
export function cliTree(rows: readonly CliTreeRow[], taken: ReadonlyMap<OperationKey, readonly string[]> = new Map()): Map<OperationKey, CliPlace> {
  const segmentsOf = new Map(rows.map((row) => [row.key, routeSegments(row.path)] as const));
  const collections = new Set<string>();
  const methodsAt = new Map<string, Set<HttpMethod>>();
  for (const row of rows) {
    const segments = segmentsOf.get(row.key)!;
    for (let i = 0; i < segments.length - 1; i += 1) {
      if (!isParam(segments[i]!) && isParam(segments[i + 1]!)) collections.add(shapeOf(segments.slice(0, i + 1)));
    }
    const shape = shapeOf(segments);
    (methodsAt.get(shape) ?? methodsAt.set(shape, new Set()).get(shape)!).add(row.method);
  }

  const drafts: Draft[] = rows.filter((row) => !taken.has(row.key)).map((row) => {
    if (row.shared) return { row, groups: row.resource.map(cliWord), verb: row.verb.map(cliWord).join("-") || "call", rule: "canonical" };
    const segments = segmentsOf.get(row.key)!;
    if (row.configured) {
      const shape = shapeOf(segments);
      if (!KIND_VERBS.has(row.kind)) return { row, groups: row.resource.map(cliWord), verb: row.verb.map(cliWord).join("-") || "call", rule: "canonical" };
      return { row, groups: row.resource.map(cliWord), verb: row.kind === "update" && row.method === "put" && methodsAt.get(shape)?.has("patch") ? "replace" : row.kind, rule: "kind" };
    }
    const literals = segments.filter((segment) => !isParam(segment)).map(cliWord);
    const last = segments.at(-1);
    const shape = shapeOf(segments);
    // A literal the API also reads with GET names a resource, so a POST to it creates there (`orders items create`).
    if (last !== undefined && !isParam(last) && row.method === "post" && !collections.has(shape) && !methodsAt.get(shape)?.has("get") && row.kind !== "list" && row.kind !== "get") {
      const action = actionWord(last);
      const afterParam = segments.length >= 2 && isParam(segments.at(-2)!);
      // The canonical verb names the literal (`POST /orders/cancel` is cancel), or the literal sits under an
      // `actions` collection (`POST /servers/{id}/actions/poweron`).
      const named = row.verb.length > 0 && (cliWord(row.verb[0]!) === action || cliWord(row.verb.join("-")) === action);
      const underActions = segments.length >= 2 && segments.at(-2) === "actions";
      const groups = literals.slice(0, underActions && !afterParam ? -2 : -1);
      if ((afterParam || named || underActions) && groups.length) {
        return { row, groups: underActions && !afterParam ? [...groups, literals.at(-2)!] : groups, verb: action, rule: "path-action", action: literals.at(-1)! };
      }
    }
    if (KIND_VERBS.has(row.kind)) {
      const verb = row.kind === "update" && row.method === "put" && methodsAt.get(shape)?.has("patch") ? "replace" : row.kind;
      return { row, groups: literals, verb, rule: "kind" };
    }
    return { row, groups: literals, rule: "canonical" };
  });

  // A root group never takes a command the runtime owns.
  for (const draft of drafts) {
    if (draft.groups.length && CLI_COMMANDS.includes(draft.groups[0]!)) draft.groups[0] = `${draft.groups[0]}-api`;
  }
  const groupPaths = (): Set<string> => {
    const out = new Set<string>();
    const add = (groups: readonly string[]): void => {
      for (let i = 1; i <= groups.length; i += 1) out.add(groups.slice(0, i).join(" "));
    };
    for (const draft of drafts) add(draft.groups);
    for (const path of taken.values()) add(path.slice(0, -1));
    return out;
  };
  // A path action whose leaf would shadow a group of the same name goes into that group under its kind's verb.
  let groups = groupPaths();
  for (const draft of drafts) {
    if (draft.rule !== "path-action" || !groups.has([...draft.groups, draft.verb].join(" "))) continue;
    draft.groups = [...draft.groups, draft.action!];
    draft.verb = KIND_VERBS.has(draft.row.kind) ? draft.row.kind : undefined;
    draft.rule = draft.verb ? "kind" : "canonical";
  }
  groups = groupPaths();

  const out = new Map<OperationKey, CliPlace>();
  const byGroup = new Map<string, Draft[]>();
  for (const draft of drafts) {
    const at = draft.groups.join(" ");
    (byGroup.get(at) ?? byGroup.set(at, []).get(at)!).push(draft);
  }
  const takenLeaves = new Set([...taken.values()].map((path) => path.join(" ")));
  for (const [at, list] of byGroup) {
    const prefix = at ? `${at} ` : "";
    // A leaf may not take a pinned slot, a child group's name or, at the root, a runtime command.
    const used = new Set<string>();
    const free = (verb: string): boolean => !used.has(verb) && !takenLeaves.has(prefix + verb) && !groups.has(prefix + verb) && !(at === "" && CLI_COMMANDS.includes(verb));
    const byVerb = new Map<string, Draft[]>();
    for (const draft of list) if (draft.verb !== undefined) (byVerb.get(draft.verb) ?? byVerb.set(draft.verb, []).get(draft.verb)!).push(draft);
    const losers: Draft[] = [];
    for (const [verb, candidates] of byVerb) {
      const fits = (draft: Draft): number => {
        const last = segmentsOf.get(draft.row.key)!.at(-1) ?? "";
        const natural = ITEM_VERBS.has(verb) ? isParam(last) : !isParam(last);
        return (draft.row.verb.join(" ") === verb ? 2 : 0) + (natural ? 1 : 0);
      };
      // Stable: the first in graph order wins a tie.
      const winner = free(verb) ? [...candidates].sort((left, right) => fits(right) - fits(left))[0] : undefined;
      if (winner) used.add(verb);
      for (const draft of candidates) if (draft !== winner) losers.push(draft);
    }
    for (const draft of list) if (draft.verb === undefined) losers.push(draft);
    for (const draft of losers) {
      const fallback = fallbackVerbs(draft, segmentsOf.get(draft.row.key)!);
      const verb = fallback.find(free) ?? counted(fallback.at(-1)!, free);
      used.add(verb);
      const firstChoice = draft.verb;
      out.set(draft.row.key, { path: [...draft.groups, verb], rule: firstChoice === undefined && verb === fallback[0] ? "canonical" : "collision" });
    }
    for (const draft of list) {
      if (out.has(draft.row.key)) continue;
      out.set(draft.row.key, { path: [...draft.groups, draft.verb!], rule: draft.rule });
    }
  }
  return new Map(rows.flatMap((row) => (out.has(row.key) ? [[row.key, out.get(row.key)!] as const] : [])));
}

/** The verbs a row tries after its first choice, in order (design 5.5): never empty. */
function fallbackVerbs(draft: Draft, segments: readonly string[]): string[] {
  const out: string[] = [];
  const last = segments.at(-1);
  if (draft.row.kind !== "list" && draft.row.kind !== "get" && last !== undefined && !isParam(last) && segments.length >= 2 && isParam(segments.at(-2)!)) {
    out.push(actionWord(last));
  }
  const said = new Set(draft.groups.flatMap((group) => group.split("-")).map(singular));
  const canonical = draft.row.verb.flatMap((word) => words(word));
  const trimmed = canonical.filter((word) => !said.has(singular(word)) && !STOP_WORDS.has(word));
  if (trimmed.length) out.push(trimmed.join("-"));
  if (canonical.length) out.push(canonical.join("-"));
  const id = words(draft.row.operationId).join("-");
  if (id) out.push(id);
  out.push(draft.row.method);
  return [...new Set(out)];
}

function counted(base: string, free: (verb: string) => boolean): string {
  for (let i = 2; ; i += 1) if (free(`${base}-${i}`)) return `${base}-${i}`;
}

/**
 * The leaf verb of one operation among the siblings of its group (design 4.2): the rule cliTree applies, for a
 * caller that holds contracts. The first sibling that wins a clash keeps the standard verb.
 */
export function cliLeafVerb(
  contract: Pick<OperationContract, "key" | "kind" | "route" | "canonical" | "resource" | "operationId">,
  siblings: readonly Pick<OperationContract, "key" | "kind" | "route" | "canonical" | "resource" | "operationId">[],
): { verb: string; rule: CliVerbRule } {
  const rowOf = (entry: typeof contract): CliTreeRow => ({
    key: entry.key,
    operationId: entry.operationId ?? entry.key,
    method: entry.route.method,
    path: entry.route.path,
    kind: entry.kind,
    verb: entry.canonical.verb,
    resource: entry.resource,
  });
  const all = [contract, ...siblings.filter((sibling) => sibling.key !== contract.key)].map(rowOf);
  const place = cliTree(all).get(contract.key)!;
  return { verb: place.path.at(-1)!, rule: place.rule };
}

/** How a field got its flag in the standard tree. */
export type CliFlagHow =
  /** Its own wire name, kebab. */
  | "own"
  /** A global flag of its role: the page size on a paged list, a reserved paging field, the Idempotency-Key header. */
  | "global"
  /** lockstep.yaml `cli.flags`. */
  | "config"
  /** Its wire name is a flag the CLI owns: `<location>-<name>` (design 5.5; a degraded ledger row). */
  | "renamed"
  /** Two fields of the command spell the same: a counter. */
  | "counter";

export interface CliFlagChoice {
  readonly flag: string;
  readonly how: CliFlagHow;
  /** For "renamed": the flag the CLI owns that the field would have taken. */
  readonly reserved?: string;
}

/** What the flag rule reads of one field (a WireField without its symbols). */
export interface CliFlagField {
  readonly id: string;
  readonly in: "path" | "query" | "header" | "cookie" | "body";
  readonly wire: string;
  readonly role?: "identity" | "page-size" | "cursor" | "page" | "offset" | "idempotency-key";
}

/**
 * The flag of every field of one command in the standard tree (design 5.5), keyed by field id: path parameters,
 * query, headers, cookies, then top-level body fields, each unique in the command. The whole body (`body`) has
 * none: it is `--data`. `binaryBody`: a multipart body with a binary part takes no field flags. `explicit` holds
 * the project's names (`cli.flags`) by field id; a reserved or repeated explicit name is not used.
 */
export function cliFieldFlags(
  fields: readonly CliFlagField[],
  options: { readonly limitWire?: string; readonly binaryBody?: boolean; readonly explicit?: ReadonlyMap<string, string> } = {},
): Map<string, CliFlagChoice> {
  const out = new Map<string, CliFlagChoice>();
  const used = new Set<string>();
  const take = (field: CliFlagField, choice: CliFlagChoice): void => {
    let flag = choice.flag;
    let how = choice.how;
    // A global flag of a role is shared on purpose: every field mapped to it reads the same value.
    if (how !== "global" && used.has(flag)) {
      const base = flag;
      for (let i = 2; used.has(flag); i += 1) flag = `${base}-${i}`;
      how = "counter";
    }
    if (how !== "global") used.add(flag);
    out.set(field.id, { ...choice, flag, how });
  };
  const ordered = (["path", "query", "header", "cookie", "body"] as const).flatMap((location) => fields.filter((field) => field.in === location));
  for (const field of ordered) {
    if (field.id === "body") continue;
    if (field.in === "body" && options.binaryBody) continue;
    const explicit = options.explicit?.get(field.id);
    if (explicit !== undefined && !isReservedFlag(explicit) && !used.has(explicit)) {
      take(field, { flag: explicit, how: "config" });
      continue;
    }
    if (field.in === "header" && (field.role === "idempotency-key" || field.wire.toLowerCase() === "idempotency-key")) {
      take(field, { flag: "idempotency-key", how: "global" });
      continue;
    }
    if (field.in === "query" && options.limitWire !== undefined && field.wire === options.limitWire) {
      take(field, { flag: "page-size", how: "global" });
      continue;
    }
    const base = cliWord(field.wire);
    if (!isReservedFlag(base)) {
      take(field, { flag: base, how: "own" });
      continue;
    }
    const global = field.role !== undefined ? PAGING_GLOBAL[field.role] : undefined;
    if (global !== undefined) {
      take(field, { flag: global, how: "global" });
      continue;
    }
    take(field, { flag: `${field.in}-${base}`, how: "renamed", reserved: `--${base}` });
  }
  return out;
}
