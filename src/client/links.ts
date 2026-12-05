/**
 * Operation links (design-pr7 4.2, cut C12): which list holds an operation's resource, which get reads it back,
 * which get is its parent, and which operation's result holds valid values for each of its path inputs. A front
 * uses them for hints ("ids come from `orders list`") and for the read-back after a write whose outcome is unknown.
 *
 * Three rules only, and no guessing: when no exact producer exists the link is left out.
 *   collection-path  the list is the GET list on the exact collection path (the route up to the input), and an
 *                    item of it has an `id` field, or a field with the input's own wire name.
 *   openapi-link     a declared OpenAPI response link names the input and a `$response.body#/...` pointer. The
 *                    graph does not carry response links (src/contract reads them from the raw document), so a
 *                    caller passes them in `declared`; planClient has none to pass today.
 *   type-id          the input is a get's identity and exactly one list returns items of the get's own type.
 *
 * Route templates are compared with their parameter names erased, so `/orders/{orderId}/items` and
 * `/orders/{order_id}/items` are one collection. Pure: no file read, no environment.
 */
import type { ApiGraph, GraphIndex, TypeId, Use, ValuePath } from "../graph/types.js";
import { arrayOf, objectOf } from "../graph/resolve.js";
import type { OperationKey } from "../match/key.js";
import { pathShape } from "../match/route.js";
import type { OperationContract } from "./model.js";

export interface OperationLinks {
  /** The list whose items are this operation's resource, by exact collection path. */
  readonly list?: OperationKey;
  /** The get-by-id of the resource a create, update or list item belongs to. */
  readonly get?: OperationKey;
  readonly parent?: OperationKey;
  /** For each identity input: the operation whose result holds valid values for it, and where in an item. */
  readonly feeds: readonly {
    readonly field: string;
    readonly from: OperationKey;
    readonly itemPath: ValuePath;
    readonly rule: "collection-path" | "openapi-link" | "type-id";
  }[];
}

/** A response link as src/contract reads it from the raw document (ContractLink): target input name to runtime expression. */
export interface DeclaredLink {
  readonly target: OperationKey;
  readonly parameters: Readonly<Record<string, string>>;
}

type Feed = OperationLinks["feeds"][number];

/** "/orders/{order_id}/items/" to "/orders/{}/items": the kernel's path shape, with "/" for the root. */
const normalized = (path: string): string => pathShape(path) || "/";

/** The route's segments, with the index of each path parameter by its wire name. */
function segmentsOf(path: string): { segments: string[]; params: Map<string, number> } {
  const segments = path.replace(/\/+$/, "").split("/");
  const params = new Map<string, number>();
  segments.forEach((segment, at) => {
    const match = /^\{([^}]+)\}$/.exec(segment);
    if (match) params.set(match[1]!, at);
  });
  return { segments, params };
}

const joinSegments = (segments: readonly string[]): string => normalized(segments.join("/") || "/");

/** The decl a use names, following aliases. */
function declId(use: Use | undefined, index: GraphIndex): TypeId | undefined {
  return use ? index.resolve(use).decl?.id : undefined;
}

/** The item type of a list: the page's item, else the items of an array answer. */
function itemOf(contract: OperationContract, index: GraphIndex): Use | undefined {
  if (contract.page?.item) return contract.page.item;
  if (contract.response.kind !== "json") return undefined;
  return arrayOf(contract.response.type, index)?.items;
}

/** Where in an item the value for an input sits: `id`, else a field with the input's own wire name. */
function itemPathFor(item: Use | undefined, wire: string, index: GraphIndex): ValuePath | undefined {
  if (!item) return undefined;
  const fields = objectOf(item, index)?.fields ?? [];
  if (fields.some((field) => field.wire === "id")) return ["id"];
  if (fields.some((field) => field.wire === wire)) return [wire];
  return undefined;
}

/** `$response.body#/a/b` as a value path; undefined for any other expression. */
function bodyPointerPath(expression: string): ValuePath | undefined {
  const match = /^\$response\.body#(\/.*)?$/.exec(expression.trim());
  if (!match) return undefined;
  const pointer = match[1] ?? "";
  return pointer.split("/").slice(1).map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
}

/** The only operation of a list, or undefined when there is none or more than one. */
function only<T>(list: readonly T[] | undefined): T | undefined {
  return list && list.length === 1 ? list[0] : undefined;
}

/**
 * The links of every operation. `declared` holds the OpenAPI response links per source operation, when the
 * caller read them (the graph does not carry them).
 */
export function operationLinks(
  graph: ApiGraph,
  index: GraphIndex,
  operations: ReadonlyMap<OperationKey, OperationContract>,
  declared?: ReadonlyMap<OperationKey, readonly DeclaredLink[]>,
): ReadonlyMap<OperationKey, OperationLinks> {
  // The graph is the design's argument (design-pr7 4.2); every rule here reads the contracts and the index.
  void graph;
  const lists = new Map<string, OperationContract[]>();
  const gets = new Map<string, OperationContract[]>();
  const listsByItem = new Map<TypeId, OperationContract[]>();
  const getsByType = new Map<TypeId, OperationContract[]>();
  const push = <K>(map: Map<K, OperationContract[]>, key: K, contract: OperationContract): void => {
    const rows = map.get(key);
    if (rows) rows.push(contract);
    else map.set(key, [contract]);
  };
  for (const contract of operations.values()) {
    if (contract.route.method !== "get") continue;
    const at = normalized(contract.route.path);
    if (contract.kind === "list") {
      push(lists, at, contract);
      const item = declId(itemOf(contract, index), index);
      if (item) push(listsByItem, item, contract);
    } else if (contract.kind === "get") {
      push(gets, at, contract);
      const answer = contract.response.kind === "json" ? declId(contract.response.type, index) : undefined;
      if (answer) push(getsByType, answer, contract);
    }
  }

  // Inputs fed by declared OpenAPI links, per target operation and input wire name.
  const linked = new Map<OperationKey, Map<string, Feed>>();
  for (const [from, links] of declared ?? []) {
    for (const link of links) {
      const target = operations.get(link.target);
      if (!target || !operations.has(from)) continue;
      for (const [input, expression] of Object.entries(link.parameters)) {
        const itemPath = bodyPointerPath(expression);
        const wire = input.replace(/^(path|query|header|cookie)\./, "");
        const field = target.fields.find((candidate) => candidate.in === "path" && candidate.wire === wire);
        if (!itemPath || !field) continue;
        const forTarget = linked.get(target.key) ?? new Map<string, Feed>();
        if (!forTarget.has(field.id)) forTarget.set(field.id, { field: field.id, from, itemPath, rule: "openapi-link" });
        linked.set(target.key, forTarget);
      }
    }
  }

  const out = new Map<OperationKey, OperationLinks>();
  for (const contract of operations.values()) {
    const { segments, params } = segmentsOf(contract.route.path);
    const last = segments.at(-1) ?? "";
    const endsWithParam = /^\{[^}]+\}$/.test(last);
    const self = normalized(contract.route.path);
    const collection = endsWithParam ? joinSegments(segments.slice(0, -1)) : self;

    let list: OperationKey | undefined;
    if (contract.kind === "get" || contract.kind === "update" || contract.kind === "delete" || contract.kind === "create") {
      const found = only(lists.get(collection));
      if (found && found.key !== contract.key) list = found.key;
    }

    let get: OperationKey | undefined;
    if (contract.kind === "update" || contract.kind === "delete") {
      get = only(gets.get(self))?.key;
    } else if (contract.kind === "create" || contract.kind === "list") {
      get = only(gets.get(normalized(`${self}/{}`)))?.key;
    }
    if (!get && (contract.kind === "create" || contract.kind === "update") && contract.response.kind === "json") {
      // type-id: exactly one get answers with the type this write answers with.
      const answer = declId(contract.response.type, index);
      if (answer) get = only(getsByType.get(answer))?.key;
    }
    if (get === contract.key) get = undefined;

    // The nearest enclosing item path, below this operation's own item, that has a get.
    let parent: OperationKey | undefined;
    const lastParamAt = endsWithParam ? segments.length - 1 : segments.length;
    for (let at = lastParamAt - 1; at > 0 && !parent; at -= 1) {
      if (!/^\{[^}]+\}$/.test(segments[at]!)) continue;
      parent = only(gets.get(joinSegments(segments.slice(0, at + 1))))?.key;
    }

    const feeds: Feed[] = [];
    const fromLinks = linked.get(contract.key);
    for (const field of contract.fields) {
      if (field.in !== "path") continue;
      const at = params.get(field.wire);
      let feed: Feed | undefined = fromLinks?.get(field.id);
      if (!feed && at !== undefined) {
        const producer = only(lists.get(joinSegments(segments.slice(0, at))));
        const itemPath = producer && producer.key !== contract.key ? itemPathFor(itemOf(producer, index), field.wire, index) : undefined;
        if (producer && itemPath) feed = { field: field.id, from: producer.key, itemPath, rule: "collection-path" };
      }
      if (!feed && field.role === "identity" && at === segments.length - 1) {
        // type-id: the identity of a get (or of the get an update or delete reads back) and one list of that type.
        const reader = contract.kind === "get" ? contract : get ? operations.get(get) : undefined;
        const answer = reader?.response.kind === "json" ? declId(reader.response.type, index) : undefined;
        const producer = answer ? only(listsByItem.get(answer)) : undefined;
        const itemPath = producer && producer.key !== contract.key ? itemPathFor(itemOf(producer, index), field.wire, index) : undefined;
        if (producer && itemPath) feed = { field: field.id, from: producer.key, itemPath, rule: "type-id" };
      }
      if (feed) feeds.push(feed);
    }

    out.set(contract.key, {
      ...(list ? { list } : {}),
      ...(get ? { get } : {}),
      ...(parent ? { parent } : {}),
      feeds,
    });
  }
  return out;
}

/** How many feeds each rule produced: the count the stage report prints per spec. */
export function linkRuleCounts(links: ReadonlyMap<OperationKey, OperationLinks>): Record<Feed["rule"] | "list" | "get" | "parent", number> {
  const counts = { "collection-path": 0, "openapi-link": 0, "type-id": 0, list: 0, get: 0, parent: 0 };
  for (const entry of links.values()) {
    if (entry.list) counts.list += 1;
    if (entry.get) counts.get += 1;
    if (entry.parent) counts.parent += 1;
    for (const feed of entry.feeds) counts[feed.rule] += 1;
  }
  return counts;
}
