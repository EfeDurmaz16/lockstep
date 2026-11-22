import type { OperationKey } from "../match/key.js";
import { resolveUse } from "./resolve.js";
import {
  isTypeRef,
  type ApiGraph,
  type GraphIndex,
  type OperationNode,
  type ResponseDecl,
  type ResponseId,
  type ResponseTable,
  type Shape,
  type TypeDecl,
  type TypeId,
  type Use,
  type UseSite,
} from "./types.js";

export type { GraphIndex, Resolved, UseSite } from "./types.js";

/**
 * The graph index: lookups, the one resolver, reverse edges and closures.
 *
 * Edges run from a decl to every decl its shape names: each `TypeRef` in the
 * shape and each discriminator mapping target. An id no decl carries (a
 * dangling ref) is not a node: it is never in a closure, and `usesOf` still
 * lists who names it. Strongly connected components are found once, with an
 * iterative Tarjan over every decl, the first time a closure question is asked.
 * Closures are walked over the components and memoized per component.
 *
 * Unknown keys throw in `op`, `type`, `response`, `closure`, `recursive`,
 * `operationsUsing` and the two operation closures. `usesOf` answers for any id,
 * and `byOperationId` answers undefined.
 */

/** Every use a shape holds, in field and variant order. */
export function shapeUses(shape: Shape): Use[] {
  switch (shape.kind) {
    case "object":
      return [...shape.fields.map((field) => field.type), ...(typeof shape.extra === "object" ? [shape.extra.values] : [])];
    case "map":
      return [shape.values];
    case "array":
      return [shape.items];
    case "tuple":
      return [...shape.prefix, ...(shape.rest ? [shape.rest] : [])];
    case "union":
      return [...shape.variants];
    case "alias":
      return [shape.target];
    default:
      return [];
  }
}

/** The ids a decl points at: every TypeRef of its shape, then discriminator targets, once each. */
export function declEdges(decl: TypeDecl): TypeId[] {
  const out = new Set<TypeId>();
  for (const use of shapeUses(decl.shape)) if (isTypeRef(use)) out.add(use.id);
  if ((decl.shape.kind === "union" || decl.shape.kind === "object") && decl.shape.discriminator) {
    for (const id of Object.values(decl.shape.discriminator.mapping)) out.add(id);
  }
  return [...out];
}

/** One use an operation makes, directly: a parameter, a request body, a response or error body, a header, a stream event. */
export interface OperationUse {
  readonly use: Use;
  readonly location: "request" | "response" | "error" | "param";
  /** The response it sits in, for response, error and header uses. */
  readonly response?: ResponseId;
}

/** The uses an operation makes directly, each Use object once. */
export function operationUses(op: OperationNode, responses: ResponseTable): OperationUse[] {
  const out: OperationUse[] = [];
  const seen = new Set<Use>();
  const add = (use: Use | undefined, location: OperationUse["location"], response?: ResponseId): void => {
    if (!use || seen.has(use)) return;
    seen.add(use);
    out.push({ use, location, ...(response ? { response } : {}) });
  };
  for (const param of op.params) add(param.type, "param");
  for (const media of op.body?.media ?? []) add(media.type, "request");
  const errorIds = new Set(op.errors.map((error) => error.response));
  for (const ref of op.responses) {
    const decl = responses.byId.get(ref.response);
    if (!decl) continue;
    const location = errorIds.has(ref.response) ? "error" : "response";
    for (const media of decl.content) add(media.type, location, decl.id);
    for (const header of decl.headers) add(header.type, location, decl.id);
  }
  add(op.stream?.event, "response");
  return out;
}

/** The response decls an operation names, each once, in the order it names them. */
export function operationResponses(op: OperationNode, responses: ResponseTable): ResponseDecl[] {
  const out = new Map<ResponseId, ResponseDecl>();
  for (const ref of op.responses) {
    const decl = responses.byId.get(ref.response);
    if (decl && !out.has(decl.id)) out.set(decl.id, decl);
  }
  return [...out.values()];
}

/** A strongly connected component of the type graph. */
export interface TypeComponent {
  readonly members: readonly TypeId[];
  /** The components it has an edge to, itself excluded, once each. */
  readonly next: readonly TypeComponent[];
  /** More than one member, or one member with an edge to itself. */
  readonly cyclic: boolean;
}

interface Components {
  readonly of: ReadonlyMap<TypeId, TypeComponent>;
  /** Components in Tarjan order: every component comes after the ones it reaches. */
  readonly order: readonly TypeComponent[];
}

/** Iterative Tarjan over every decl. Edges to ids no decl carries are skipped. */
function stronglyConnected(graph: ApiGraph): Components {
  const edges = new Map<TypeId, TypeId[]>();
  for (const decl of graph.types.values()) edges.set(decl.id, declEdges(decl).filter((id) => graph.types.has(id)));
  const index = new Map<TypeId, number>();
  const low = new Map<TypeId, number>();
  const onStack = new Set<TypeId>();
  const stack: TypeId[] = [];
  const memberSets: Array<{ members: TypeId[]; self: boolean }> = [];
  const compIndex = new Map<TypeId, number>();
  let counter = 0;
  for (const root of graph.types.keys()) {
    if (index.has(root)) continue;
    const work: Array<{ id: TypeId; next: number }> = [{ id: root, next: 0 }];
    index.set(root, counter);
    low.set(root, counter);
    counter += 1;
    stack.push(root);
    onStack.add(root);
    while (work.length) {
      const frame = work[work.length - 1]!;
      const out = edges.get(frame.id)!;
      if (frame.next < out.length) {
        const target = out[frame.next]!;
        frame.next += 1;
        if (!index.has(target)) {
          index.set(target, counter);
          low.set(target, counter);
          counter += 1;
          stack.push(target);
          onStack.add(target);
          work.push({ id: target, next: 0 });
        } else if (onStack.has(target)) {
          low.set(frame.id, Math.min(low.get(frame.id)!, index.get(target)!));
        }
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent) low.set(parent.id, Math.min(low.get(parent.id)!, low.get(frame.id)!));
      if (low.get(frame.id) === index.get(frame.id)) {
        const members: TypeId[] = [];
        for (;;) {
          const id = stack.pop()!;
          onStack.delete(id);
          members.push(id);
          compIndex.set(id, memberSets.length);
          if (id === frame.id) break;
        }
        members.reverse();
        memberSets.push({ members, self: members.length === 1 && out.includes(frame.id) });
      }
    }
  }
  // Successors are emitted before the components that reach them, so `next` can be filled in order.
  const order: TypeComponent[] = [];
  const of = new Map<TypeId, TypeComponent>();
  memberSets.forEach((entry, position) => {
    const next: TypeComponent[] = [];
    const seen = new Set<number>([position]);
    for (const id of entry.members) {
      for (const target of edges.get(id)!) {
        const at = compIndex.get(target)!;
        if (seen.has(at)) continue;
        seen.add(at);
        next.push(order[at]!);
      }
    }
    const component: TypeComponent = { members: entry.members, next, cyclic: entry.members.length > 1 || entry.self };
    order.push(component);
    for (const id of entry.members) of.set(id, component);
  });
  return { of, order };
}

/** Every member of every component reachable from `starts`, starts included. */
function reachable(starts: Iterable<TypeComponent>): Set<TypeId> {
  const out = new Set<TypeId>();
  const seen = new Set<TypeComponent>();
  const queue = [...starts];
  while (queue.length) {
    const component = queue.pop()!;
    if (seen.has(component)) continue;
    seen.add(component);
    for (const id of component.members) out.add(id);
    for (const next of component.next) if (!seen.has(next)) queue.push(next);
  }
  return out;
}

interface Internals {
  components(): Components;
}

/** Index internals by index object, for the digest functions in hash.ts. A cache: it holds nothing an index does not. */
const INTERNALS = new WeakMap<GraphIndex, Internals>();

/** The strongly connected component a decl sits in. Throws on an id no decl carries. */
export function componentOf(index: GraphIndex, id: TypeId): TypeComponent {
  const internals = INTERNALS.get(index);
  if (!internals) throw new Error("componentOf: not an index built by indexGraph");
  const component = internals.components().of.get(id);
  if (!component) throw new Error(`unknown type ${id}`);
  return component;
}

export function indexGraph(graph: ApiGraph): GraphIndex {
  let components: Components | undefined;
  let uses: Map<TypeId, UseSite[]> | undefined;
  let byId: Map<string, OperationNode> | undefined;
  let reverse: Map<TypeComponent, TypeComponent[]> | undefined;
  const closures = new Map<TypeComponent, ReadonlySet<TypeId>>();
  const requestClosures = new Map<OperationKey, ReadonlySet<TypeId>>();
  const responseClosures = new Map<OperationKey, ReadonlySet<TypeId>>();
  const users = new Map<TypeComponent, readonly OperationKey[]>();
  const lookup = (id: TypeId): TypeDecl | undefined => graph.types.get(id);

  const comps = (): Components => (components ??= stronglyConnected(graph));
  const component = (id: TypeId): TypeComponent => {
    const found = comps().of.get(id);
    if (!found) throw new Error(`unknown type ${id}`);
    return found;
  };
  const op = (key: OperationKey): OperationNode => {
    const found = graph.operations.get(key);
    if (!found) throw new Error(`unknown operation ${key}`);
    return found;
  };
  const roots = new Map<OperationKey, { request: TypeComponent[]; response: TypeComponent[]; both: TypeComponent[] }>();
  /** The components an operation's direct uses land in, by side, computed once per operation. Dangling refs are skipped. */
  const rootsOf = (node: OperationNode, side: "request" | "response" | "both"): TypeComponent[] => {
    let found = roots.get(node.key);
    if (!found) {
      const request = new Set<TypeComponent>();
      const response = new Set<TypeComponent>();
      for (const entry of operationUses(node, graph.responses)) {
        const target = isTypeRef(entry.use) ? comps().of.get(entry.use.id) : undefined;
        if (!target) continue;
        (entry.location === "request" || entry.location === "param" ? request : response).add(target);
      }
      found = { request: [...request], response: [...response], both: [...new Set([...request, ...response])] };
      roots.set(node.key, found);
    }
    return found[side];
  };

  const buildUses = (): Map<TypeId, UseSite[]> => {
    const out = new Map<TypeId, UseSite[]>();
    const add = (use: Use | undefined, site: Omit<UseSite, "pointer">): void => {
      if (!use || !isTypeRef(use)) return;
      const list = out.get(use.id) ?? [];
      list.push({ ...site, pointer: use.origin });
      out.set(use.id, list);
    };
    for (const decl of graph.types.values()) {
      const named = new Set<TypeId>();
      for (const use of shapeUses(decl.shape)) {
        add(use, { component: decl.id, location: "type" });
        if (isTypeRef(use)) named.add(use.id);
      }
      if ((decl.shape.kind === "union" || decl.shape.kind === "object") && decl.shape.discriminator) {
        for (const id of new Set(Object.values(decl.shape.discriminator.mapping))) {
          if (named.has(id)) continue;
          const list = out.get(id) ?? [];
          list.push({ component: decl.id, location: "type", pointer: decl.pointer });
          out.set(id, list);
        }
      }
    }
    const reached = new Set<ResponseId>();
    for (const node of graph.operations.values()) {
      for (const entry of operationUses(node, graph.responses)) {
        add(entry.use, { operation: node.key, location: entry.location });
        if (entry.response) reached.add(entry.response);
      }
    }
    for (const decl of graph.responses.byId.values()) {
      if (reached.has(decl.id)) continue;
      for (const media of decl.content) add(media.type, { location: "response" });
      for (const header of decl.headers) add(header.type, { location: "response" });
    }
    for (const delivery of graph.events.deliveries) add(delivery.body, { location: "event" });
    return out;
  };

  const reverseEdges = (): Map<TypeComponent, TypeComponent[]> => {
    if (reverse) return reverse;
    reverse = new Map();
    for (const from of comps().order) {
      for (const to of from.next) {
        const list = reverse.get(to) ?? [];
        list.push(from);
        reverse.set(to, list);
      }
    }
    return reverse;
  };

  const index: GraphIndex = {
    graph,
    op,
    type(id) {
      const found = graph.types.get(id);
      if (!found) throw new Error(`unknown type ${id}`);
      return found;
    },
    resolve: (use) => resolveUse(lookup, use),
    response(id) {
      const found = graph.responses.byId.get(id);
      if (!found) throw new Error(`unknown response ${id}`);
      return found;
    },
    usesOf(id) {
      uses ??= buildUses();
      return uses.get(id) ?? [];
    },
    closure(id) {
      const start = component(id);
      let found = closures.get(start);
      if (!found) {
        found = reachable([start]);
        closures.set(start, found);
      }
      return found;
    },
    requestClosure(key) {
      let found = requestClosures.get(key);
      if (!found) {
        found = reachable(rootsOf(op(key), "request"));
        requestClosures.set(key, found);
      }
      return found;
    },
    responseClosure(key) {
      let found = responseClosures.get(key);
      if (!found) {
        found = reachable(rootsOf(op(key), "response"));
        responseClosures.set(key, found);
      }
      return found;
    },
    operationsUsing(id) {
      const target = component(id);
      const cached = users.get(target);
      if (cached) return cached;
      // Components that reach the target, the target included, walked backwards once.
      const upstream = new Set<TypeComponent>();
      const queue = [target];
      const back = reverseEdges();
      while (queue.length) {
        const current = queue.pop()!;
        if (upstream.has(current)) continue;
        upstream.add(current);
        for (const from of back.get(current) ?? []) if (!upstream.has(from)) queue.push(from);
      }
      const keys: OperationKey[] = [];
      for (const node of graph.operations.values()) {
        if (rootsOf(node, "both").some((root) => upstream.has(root))) keys.push(node.key);
      }
      users.set(target, keys);
      return keys;
    },
    recursive(id) {
      return component(id).cyclic;
    },
    byOperationId(id) {
      if (!byId) {
        byId = new Map();
        for (const node of graph.operations.values()) {
          if (node.operationId && !byId.has(node.operationId.value)) byId.set(node.operationId.value, node);
        }
      }
      return byId.get(id);
    },
  };
  INTERNALS.set(index, { components: comps });
  return index;
}
