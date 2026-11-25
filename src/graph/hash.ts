import { createHash, hash as hashOnce, type Hash } from "node:crypto";
import type { OperationKey } from "../match/key.js";
import type { Digest } from "../source/document.js";
import { componentOf, operationResponses, operationUses, type TypeComponent } from "./index.js";
import { sentMedia } from "./resolve.js";
import {
  GRAPH_FORMAT,
  isTypeRef,
  type ApiGraph,
  type ErrorTypeDecl,
  type GraphIndex,
  type OperationNode,
  type ResponseDecl,
  type Shape,
  type TypeDecl,
  type TypeId,
} from "./types.js";

/**
 * Canonical JSON straight into sha256: object keys sorted by UTF-16 code unit
 * (JavaScript's default sort), no whitespace, numbers and strings as
 * `JSON.stringify` writes them. The bytes are fed in small chunks as they are
 * produced; one string of the whole value is never built, so a large graph
 * hashes in constant extra memory.
 *
 * Values outside JSON are read the way `JSON.stringify` reads them (an
 * undefined, function or symbol property is left out; in an array it is
 * `null`; a non-finite number is `null`; `toJSON` is honored), with two
 * additions the graph needs: a `Map` is an object of its entries (keys as
 * strings, sorted like any object's keys) and a `Set` is an array of its values
 * ordered by each value's own canonical digest, so insertion order never
 * matters. A bigint or a cycle throws. Keys sort as strings in every object,
 * integer-like ones included (RFC 8785 order), unlike JavaScript's enumeration.
 *
 * The digest functions over graph nodes (nodeDigest, contractDigest,
 * graphDigest) are added to this file by the stage that builds the index.
 */
export class CanonicalHasher {
  /** The streaming hash, made at the first full chunk. A value that never fills one (every graph node) is hashed in one call. */
  private hash: Hash | undefined;
  private buffer = "";
  private result: Digest | undefined;

  /** Feeds canonical JSON bytes (sorted keys, no whitespace) straight into the hash. Never builds one string of the whole value. */
  update(value: unknown): this {
    if (this.result) throw new Error("CanonicalHasher: update after digest");
    this.write(value, []);
    return this;
  }

  digest(): Digest {
    if (!this.result) {
      if (this.hash) {
        this.flush();
        this.result = `sha256:${this.hash.digest("hex")}`;
      } else {
        this.result = `sha256:${hashOnce("sha256", this.buffer, "hex")}`;
      }
      this.buffer = "";
    }
    return this.result;
  }

  private flush(): void {
    if (!this.buffer) return;
    (this.hash ??= createHash("sha256")).update(this.buffer, "utf8");
    this.buffer = "";
  }

  /**
   * `ancestors` is the chain of containers from the root to here. It is searched only past CYCLE_DEPTH: a
   * cycle never ends, so it reaches that depth and is found there, and a value that is not that deep pays
   * one push and one pop per container instead of a set insert and delete.
   *
   * This runs once per value of every node of a graph, mostly before the engine has optimized it, so it
   * appends to the buffer itself, tests a plain object before a Map or a Set, sorts keys only when they are
   * out of order, and hands the buffer to the hash once per container instead of asking after every token.
   */
  private write(input: unknown, ancestors: object[]): void {
    if (typeof input === "string") {
      this.buffer += JSON.stringify(input);
      return;
    }
    let value = input;
    if (value !== null && typeof value === "object" && typeof (value as { toJSON?: unknown }).toJSON === "function") {
      // `toJSON`, as JSON.stringify applies it.
      value = (value as { toJSON(): unknown }).toJSON();
    }
    if (value === null || typeof value !== "object") {
      if (typeof value === "string") this.buffer += JSON.stringify(value);
      else if (typeof value === "number") this.buffer += Number.isFinite(value) ? JSON.stringify(value) : "null";
      else if (typeof value === "boolean") this.buffer += value ? "true" : "false";
      else if (typeof value === "bigint") throw new TypeError("CanonicalHasher: a bigint has no JSON form");
      // null, and undefined, a function or a symbol at the top or in an array.
      else this.buffer += "null";
      return;
    }
    if (ancestors.length >= CYCLE_DEPTH && ancestors.includes(value)) throw new TypeError("CanonicalHasher: the value holds a cycle");
    ancestors.push(value);
    const plain = !Array.isArray(value) && isPlainObject(value);
    if (plain) {
      // The default sort orders strings by UTF-16 code unit, which is the order the Map branch spells out.
      const keys = Object.keys(value);
      for (let index = 1; index < keys.length; index += 1) {
        if (keys[index - 1]! > keys[index]!) {
          keys.sort();
          break;
        }
      }
      let open = "{";
      for (let index = 0; index < keys.length; index += 1) {
        const key = keys[index]!;
        const item = (value as Record<string, unknown>)[key];
        if (item === undefined || typeof item === "function" || typeof item === "symbol") continue;
        let label = KEY_LABELS.get(key);
        if (label === undefined) label = keyLabel(key);
        if (typeof item === "string") {
          this.buffer += open + label + JSON.stringify(item);
        } else {
          this.buffer += open + label;
          this.write(item, ancestors);
        }
        open = ",";
      }
      this.buffer += open === "{" ? "{}" : "}";
    } else if (Array.isArray(value) || value instanceof Set) {
      const items = value instanceof Set ? sortedValues(value) : value;
      this.buffer += "[";
      let first = true;
      for (const item of items) {
        if (!first) this.buffer += ",";
        first = false;
        this.write(skippable(item) ? null : item, ancestors);
      }
      this.buffer += "]";
    } else if (value instanceof Map) {
      const entries: Array<[string, unknown]> = [...value].map(([key, item]) => [String(key), item]);
      entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      this.buffer += "{";
      let first = true;
      for (const [key, item] of entries) {
        if (skippable(item)) continue;
        this.buffer += first ? `${JSON.stringify(key)}:` : `,${JSON.stringify(key)}:`;
        first = false;
        this.write(item, ancestors);
      }
      this.buffer += "}";
    } else {
      // An object with another prototype (a class instance, Object.create(null)): its own keys, like any object's.
      const keys = Object.keys(value);
      if (keys.length > 1) keys.sort();
      this.buffer += "{";
      let first = true;
      for (const key of keys) {
        const item = (value as Record<string, unknown>)[key];
        if (skippable(item)) continue;
        const label = keyLabel(key);
        this.buffer += first ? label : `,${label}`;
        first = false;
        this.write(item, ancestors);
      }
      this.buffer += "}";
    }
    ancestors.pop();
    if (this.buffer.length >= CHUNK) this.flush();
  }
}

/** An object literal or a JSON.parse object: not an array, a Map, a Set or an instance of anything else. */
function isPlainObject(value: object): boolean {
  return Object.getPrototypeOf(value) === Object.prototype;
}

/** Depth past which the ancestor chain is searched for a cycle. Graph nodes are a handful of levels deep. */
const CYCLE_DEPTH = 64;

/** `"key":` for the property names seen so far. A graph has a few hundred of them and writes each many thousands of times. */
const KEY_LABELS = new Map<string, string>();
const KEY_LABEL_LIMIT = 4096;

function keyLabel(key: string): string {
  let label = KEY_LABELS.get(key);
  if (label === undefined) {
    label = `${JSON.stringify(key)}:`;
    if (KEY_LABELS.size < KEY_LABEL_LIMIT) KEY_LABELS.set(key, label);
  }
  return label;
}

/** Characters buffered before they are handed to the hash. */
const CHUNK = 64 * 1024;

/** Left out of an object, `null` in an array: what JSON.stringify drops. */
function skippable(value: unknown): boolean {
  return value === undefined || typeof value === "function" || typeof value === "symbol";
}

/** A set's values in the order of their canonical text, so insertion order does not matter. */
function sortedValues(values: Set<unknown>): unknown[] {
  return [...values]
    .map((item) => ({ item, key: new CanonicalHasher().update(item).digest() }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((entry) => entry.item);
}

/* ------------------------------------------------------------------------
 * Digests over graph nodes (design-pr3 3.5, 4.6, 4.7).
 *
 * A child is named by its id, never hashed in, so a change to Address changes
 * Address's digest only. Arrays the graph fills from JSON object keys (fields
 * from `properties`, responses from `responses`, media from `content`, headers)
 * are hashed in a fixed order, so reordering keys in the spec text changes no
 * digest; arrays the spec writes as arrays (parameters, enum values, union
 * variants, servers) keep their order.
 * --------------------------------------------------------------------- */

function byText<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  return [...items].sort((a, b) => {
    const left = keyOf(a);
    const right = keyOf(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

function hashOf(value: unknown): Digest {
  return new CanonicalHasher().update(value).digest();
}

/** A shape with its fields in wire order. Everything else as it is. */
function orderedShape(shape: Shape): Shape {
  return shape.kind === "object" ? { ...shape, fields: byText(shape.fields, (field) => field.wire) } : shape;
}

/** A node in the order its digest reads it. */
function canonicalNode(node: TypeDecl | OperationNode | ResponseDecl | ErrorTypeDecl): unknown {
  // `structural` and `sameAs` are derived from the shape and the ids, which are hashed already.
  if ("shape" in node) return { ...node, shape: orderedShape(node.shape), structural: undefined, sameAs: undefined };
  if ("route" in node) {
    const body = node.body;
    const chosen = sentMedia(body)?.mediaType;
    return {
      ...node,
      responses: byText(node.responses, (use) => String(use.status)),
      errors: byText(node.errors, (error) => String(error.status)),
      ...(body
        ? { body: { ...body, media: byText(body.media, (media) => media.mediaType), chosen: undefined, chosenMediaType: chosen } }
        : {}),
    };
  }
  if ("content" in node) {
    return {
      ...node,
      headers: byText(node.headers, (header) => header.wire),
      content: byText(node.content, (media) => media.mediaType),
    };
  }
  return node;
}

/** Children are named by id, not hashed in. A change to Address changes Address only. */
export function nodeDigest(node: TypeDecl | OperationNode | ResponseDecl | ErrorTypeDecl): Digest {
  return hashOf(canonicalNode(node));
}

interface ContractMemo {
  readonly nodes: Map<TypeId, Digest>;
  readonly components: Map<TypeComponent, Digest>;
  readonly operations: Map<OperationKey, Digest>;
}

/** Digests already computed for an index. A cache keyed by the index object; it holds nothing the index does not determine. */
const CONTRACT_MEMO = new WeakMap<GraphIndex, ContractMemo>();

function memoFor(index: GraphIndex): ContractMemo {
  let memo = CONTRACT_MEMO.get(index);
  if (!memo) {
    memo = { nodes: new Map(), components: new Map(), operations: new Map() };
    CONTRACT_MEMO.set(index, memo);
  }
  return memo;
}

/**
 * Merkle over the component graph: a component's digest is its members' node
 * digests and its successors' digests. Computed once per component, with an
 * explicit stack, so a long chain of decls does not deepen the call stack.
 */
function componentDigest(index: GraphIndex, memo: ContractMemo, start: TypeComponent): Digest {
  const stack = [start];
  while (stack.length) {
    const component = stack[stack.length - 1]!;
    if (memo.components.has(component)) {
      stack.pop();
      continue;
    }
    const pending = component.next.filter((next) => !memo.components.has(next));
    if (pending.length) {
      stack.push(...pending);
      continue;
    }
    const members = [...component.members].sort().map((id) => {
      let digest = memo.nodes.get(id);
      if (!digest) {
        digest = nodeDigest(index.type(id));
        memo.nodes.set(id, digest);
      }
      return [id, digest];
    });
    const next = [...new Set(component.next.map((item) => memo.components.get(item)!))].sort();
    memo.components.set(component, hashOf({ members, next }));
    stack.pop();
  }
  return memo.components.get(start)!;
}

/** Merkle: nodeDigest folded over the transitive closure. Changes when anything the node can reach changes. Memoized per component. */
export function contractDigest(index: GraphIndex, node: { type: TypeId } | { operation: OperationKey }): Digest {
  const memo = memoFor(index);
  if ("type" in node) {
    return hashOf(["type", node.type, componentDigest(index, memo, componentOf(index, node.type))]);
  }
  const cached = memo.operations.get(node.operation);
  if (cached) return cached;
  const op = index.op(node.operation);
  const roots = new Set<Digest>();
  for (const entry of operationUses(op, index.graph.responses)) {
    if (!isTypeRef(entry.use) || !index.graph.types.has(entry.use.id)) continue;
    roots.add(componentDigest(index, memo, componentOf(index, entry.use.id)));
  }
  const responses = byText(operationResponses(op, index.graph.responses), (decl) => decl.id).map((decl) => [decl.id, nodeDigest(decl)]);
  const digest = hashOf(["operation", node.operation, nodeDigest(op), responses, [...roots].sort()]);
  memo.operations.set(node.operation, digest);
  return digest;
}

/** The (kind, key, digest) triples of the three records that are not nodes: api, auth, events. */
export function graphRecordTriples(graph: ApiGraph): Array<[string, string, Digest]> {
  return [["api", "", hashOf(graph.api)], ["auth", "", hashOf(graph.auth)], ["events", "", eventsDigest(graph.events)]];
}

/** One (kind, key, digest) triple per record graphDigest covers. The graph file collects the node triples as it writes. */
function graphTriples(graph: ApiGraph): Array<[string, string, Digest]> {
  const triples = graphRecordTriples(graph);
  for (const decl of graph.types.values()) triples.push(["type", decl.id, nodeDigest(decl)]);
  for (const decl of graph.responses.byId.values()) triples.push(["response", decl.id, nodeDigest(decl)]);
  for (const decl of graph.errorTypes.values()) triples.push(["errorType", decl.id, nodeDigest(decl)]);
  for (const op of graph.operations.values()) triples.push(["op", op.key, nodeDigest(op)]);
  return triples;
}

function eventsDigest(events: ApiGraph["events"]): Digest {
  return hashOf({ ...events, deliveries: byText(events.deliveries, (delivery) => `${delivery.name} ${delivery.method}`) });
}

/** The digest of a set of triples: the format tag, then the triples sorted by kind and key. */
export function digestOfTriples(triples: ReadonlyArray<readonly [string, string, Digest]>): Digest {
  const hasher = new CanonicalHasher().update(GRAPH_FORMAT);
  const sorted = [...triples].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  for (const triple of sorted) hasher.update(triple);
  return hasher.digest();
}

/**
 * Format tag, then the sorted (kind, key, nodeDigest) triples of every decl,
 * operation, response, error type, the auth model and events, plus the `api`
 * block (title, version, servers, base URL), as the v1 IR hash covered it.
 * `source` (file bytes and digests) and `diagnostics` are not covered: the
 * digest says what the API is, and reformatting or reordering the spec text
 * leaves it equal.
 */
export function graphDigest(graph: ApiGraph): Digest {
  return digestOfTriples(graphTriples(graph));
}
