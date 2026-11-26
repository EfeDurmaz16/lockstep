/**
 * The dependency graph between operations (DESIGN 3.6, 4.8, cut C4): which call returns a value
 * a later call needs.
 *
 * Reused, not rebuilt: the operation kind (list, create, get, update, delete) is the graph's own
 * fact (`OperationNode.kind`), the place a list keeps its rows is the pagination fact or
 * `pageItemsPath` (src/graph/semantics/pagination.ts), object and array shapes are read with
 * `objectOf` and `arrayOf` (src/graph/resolve.ts), and names are split and made singular with
 * `words` and `singular` (src/client/names/words.ts). The client's resource tree
 * (src/client/resources.ts) is a tree of SDK namespaces built from a solved naming plan; a flow
 * needs the collection and item paths of the wire, so resources here are grouped by path stem.
 *
 * Five kinds of evidence, strongest first: authored (a person wrote the capture), link (an
 * OpenAPI link), location (a Location header on a create), path-hierarchy, name-and-type. When
 * two kinds give the same edge (same producer, consumer and input) only the strongest is kept.
 * An edge never has the same operation on both ends.
 *
 * Pure. The output order depends only on the document: resources in the order their first
 * operation appears; edges by consumer (document order), then input, then evidence, then producer.
 */
import { isPlural, singular, words } from "../client/names/words.js";
import type { Confidence } from "../findings/types.js";
import type { Contract, ContractOperation } from "../contract/types.js";
import { objectOf } from "../graph/resolve.js";
import type { Field, Shape, Use, ValuePath } from "../graph/types.js";
import type { OperationKey } from "../match/key.js";
import { isRecord } from "../source/json.js";
import { pointerParts } from "../source/pointers.js";
import { captureReferences, capturesOf, listRows, resolveOperation, successBody } from "./authored.js";
import type { AuthoredFlow, DependencyEdge, FlowGraph, ResourceDef, ValueRef } from "./types.js";

type Evidence = DependencyEdge["evidence"];
type InputPlace = DependencyEdge["input"]["in"];
type ObjectShape = Extract<Shape, { kind: "object" }>;

/** Dedupe order: the first kind that gives an edge keeps it. */
const EVIDENCE_RANK: readonly Evidence[] = ["authored", "link", "location", "path-hierarchy", "name-and-type"];
const CONFIDENCE: Readonly<Record<Evidence, Confidence>> = { authored: "certain", link: "high", location: "high", "path-hierarchy": "high", "name-and-type": "medium" };
const PLACE_RANK: readonly InputPlace[] = ["path", "query", "header", "body"];
/** An object that only wraps the resource: looked into, one level, when the body itself does not declare the id. */
const ENVELOPE_FIRST: readonly string[] = ["data", "result"];

interface Segment { text: string; param?: string }

interface Op {
  key: OperationKey;
  order: number;
  operation: ContractOperation;
  segments: Segment[];
}

interface Producer { from: OperationKey; value: ValueRef }

interface Resource {
  def: ResourceDef;
  stem: string;
  literals: string[];
  /** The id's JSON type as the response declares it: "string", "integer", "number". */
  idType?: string;
  producers: Producer[];
}

function segmentsOf(path: string): Segment[] {
  return path.split("/").filter(Boolean).map((text) => {
    const param = /^\{([^{}]+)\}$/.exec(text)?.[1];
    return param === undefined ? { text } : { text, param };
  });
}

/** A path with its parameter names removed: "/v1/orders/{id}/items" and "/v1/orders/{order_id}/items" are one stem. */
const stemOf = (segments: readonly Segment[]): string => `/${segments.map((segment) => (segment.param === undefined ? segment.text : "{}")).join("/")}`;

/** "string", "integer", "number", "boolean" for a use that is one JSON scalar type; undefined for anything else. */
function jsonType(use: Use | undefined, contract: Contract): string | undefined {
  if (!use) return undefined;
  const resolved = contract.index.resolve(use);
  const shape = resolved.decl?.shape;
  if (shape?.kind === "enum") return shape.base;
  const scalar = shape?.kind === "scalar" ? shape.scalar : resolved.scalar;
  if (!scalar) return undefined;
  if (scalar.kind === "literal") return typeof scalar.value === "number" ? (Number.isInteger(scalar.value) ? "integer" : "number") : typeof scalar.value;
  return scalar.kind === "string" || scalar.kind === "integer" || scalar.kind === "number" || scalar.kind === "boolean" ? scalar.kind : undefined;
}

/** True when a caller has no choice to make: an enum or a constant. The generator can always fill it. */
function isClosedChoice(use: Use, contract: Contract): boolean {
  const resolved = contract.index.resolve(use);
  return resolved.decl?.shape.kind === "enum" || resolved.scalar?.kind === "literal" || (resolved.decl?.shape.kind === "scalar" && resolved.decl.shape.scalar.kind === "literal");
}

const fieldOf = (object: ObjectShape | undefined, wire: string): Field | undefined => object?.fields.find((field) => field.wire === wire);

/** The id field of a resource body, by the rule of DESIGN 4.8. */
function pickIdField(object: ObjectShape, itemParam: string | undefined, noun: readonly string[], contract: Contract): Field | undefined {
  const named = [itemParam, "id", noun.length ? `${noun.join("_")}_id` : undefined, noun.length ? `${noun.join("_")}Id` : undefined];
  for (const name of named) {
    const found = name === undefined ? undefined : fieldOf(object, name);
    if (found) return found;
  }
  // "<thing>Id" in camel case, whatever the casing of the path segment.
  const target = [...noun, "id"].join(" ");
  const camel = noun.length ? object.fields.find((field) => words(field.wire).join(" ") === target) : undefined;
  if (camel) return camel;
  const only = object.fields.filter((field) => field.required && /id$/i.test(field.wire) && jsonType(field.type, contract) === "string");
  return only.length === 1 ? only[0] : undefined;
}

/** The object that holds the resource in a get or create body: the body, or the one envelope field under it. */
function resourceObjects(body: Use | undefined, contract: Contract): Array<{ object: ObjectShape; prefix: ValuePath }> {
  const top = objectOf(body, contract.index);
  if (!top) return [];
  const out: Array<{ object: ObjectShape; prefix: ValuePath }> = [{ object: top, prefix: [] }];
  const inner = [...ENVELOPE_FIRST.map((name) => fieldOf(top, name)).filter((field): field is Field => field !== undefined), ...top.fields.filter((field) => !ENVELOPE_FIRST.includes(field.wire))];
  for (const field of inner) {
    const object = objectOf(field.type, contract.index);
    if (object) out.push({ object, prefix: [field.wire] });
  }
  return out;
}

/** "$response.body#/data/id" and "$response.header.Location" as a value reference; undefined for anything a response does not carry. */
function linkValue(expression: string): ValueRef | undefined {
  if (expression === "$response.body") return { from: "body", path: [] };
  if (expression.startsWith("$response.body#")) {
    const pointer = expression.slice("$response.body".length);
    if (pointer !== "#" && !pointer.startsWith("#/")) return undefined;
    return { from: "body", path: pointerParts(pointer).map((part) => (/^(0|[1-9]\d*)$/.test(part) ? Number(part) : part)) };
  }
  if (expression.startsWith("$response.header.") && expression.length > "$response.header.".length) return { from: "header", name: expression.slice("$response.header.".length) };
  return undefined;
}

/** The target input a link parameter names: "id", or qualified as "path.id", "query.id", "header.id". */
function linkInput(target: ContractOperation, name: string): DependencyEdge["input"] | undefined {
  const qualified = /^(path|query|header|cookie)\.(.+)$/.exec(name);
  if (qualified) {
    const [, where, wire] = qualified;
    if (where === "cookie") return undefined;
    return target.params.some((param) => param.decl.in === where && param.decl.wire === wire) ? { in: where as InputPlace, name: wire! } : undefined;
  }
  for (const where of ["path", "query", "header"] as const) {
    if (target.params.some((param) => param.decl.in === where && param.decl.wire === name)) return { in: where, name };
  }
  return undefined;
}

const isSuccess = (status: unknown): boolean => (typeof status === "number" && status >= 200 && status < 300) || status === "2XX";

/** Not public: shared with plan.ts. The top-level fields of the body a generated client sends, when it is an object. */
export function bodyFields(operation: ContractOperation, contract: Contract): readonly Field[] {
  const body = operation.node.body;
  if (!body) return [];
  const media = body.chosen !== undefined ? body.media[body.chosen] : (body.media.find((entry) => entry.kind === "json") ?? body.media[0]);
  return objectOf(media?.type, contract.index)?.fields ?? [];
}

/** True when a declared example of the request body, or the field itself, gives a value for `field`. */
function bodyFieldHasExample(operation: ContractOperation, field: Field): boolean {
  if (field.examples?.length || field.default !== undefined) return true;
  if ("scalar" in field.type && (field.type.examples?.length || field.type.default !== undefined)) return true;
  // The graph's count first: ContractMedia.examples compiles a validator, so it is asked only when there is something to ask.
  const declared = operation.node.body?.media.some((media) => media.examples?.length) ?? false;
  if (!declared) return false;
  return (operation.body?.media ?? []).some((media) => media.examples.some((example) => isRecord(example) && example[field.wire] !== undefined && example[field.wire] !== null));
}

function paramHasExample(operation: ContractOperation, wire: string, contract: Contract): boolean {
  const param = operation.params.find((entry) => entry.decl.in === "path" && entry.decl.wire === wire);
  if (!param) return false;
  if (param.decl.default !== undefined || isClosedChoice(param.decl.type, contract)) return true;
  if ("scalar" in param.decl.type && (param.decl.type.examples?.length || param.decl.type.default !== undefined)) return true;
  return Boolean(param.decl.examples?.length) && param.examples.length > 0;
}

/** "customer_id", "customerId", "customerID" -> ["customer"]; undefined for a name that is not "<words> id". */
function referencedNoun(name: string): string[] | undefined {
  const parts = words(name);
  return parts.length >= 2 && parts.at(-1) === "id" ? parts.slice(0, -1) : undefined;
}

function commonPrefix(left: readonly Segment[], right: readonly string[]): number {
  let count = 0;
  while (count < left.length && count < right.length && left[count]!.param === undefined && left[count]!.text === right[count]) count += 1;
  return count;
}

export function buildFlowGraph(contract: Contract, authored: readonly AuthoredFlow[] = []): FlowGraph {
  const ops: Op[] = [];
  for (const key of contract.keys()) {
    const operation = contract.operation(key);
    if (operation) ops.push({ key, order: ops.length, operation, segments: segmentsOf(operation.node.route.path) });
  }
  const byKey = new Map(ops.map((op) => [op.key, op]));

  /* ------------------------------------------------------------ resources */

  const resources = new Map<string, Resource>();
  const itemParams = new Map<string, string>();
  const claim = (segments: readonly Segment[], path: string): Resource => {
    const stem = stemOf(segments);
    let found = resources.get(stem);
    if (!found) {
      found = { def: { name: "", idField: "id", idDeclared: false, path }, stem, literals: segments.filter((segment) => segment.param === undefined).map((segment) => segment.text), producers: [] };
      resources.set(stem, found);
    }
    return found;
  };
  for (const op of ops) {
    const last = op.segments.at(-1);
    if (!last) continue;
    const method = op.operation.node.route.method.toUpperCase();
    const kind = op.operation.node.kind.value;
    if (last.param === undefined) {
      // A collection path: list and create.
      if (method === "GET" && kind === "list" && listRows(contract, op.operation)) {
        const resource = claim(op.segments, op.operation.node.route.path);
        resource.def.list ??= op.key;
      } else if (method === "POST" && kind === "create") {
        const resource = claim(op.segments, op.operation.node.route.path);
        resource.def.create ??= op.key;
      }
      continue;
    }
    // An item path: one parameter after a literal segment.
    const before = op.segments.at(-2);
    if (!before || before.param !== undefined) continue;
    const role = method === "GET" && kind === "get" ? "get" : (method === "PATCH" || method === "PUT") && kind === "update" ? "update" : method === "DELETE" && kind === "delete" ? "remove" : undefined;
    if (!role) continue;
    const collection = op.segments.slice(0, -1);
    const resource = claim(collection, `/${collection.map((segment) => segment.text).join("/")}`);
    if (!itemParams.has(resource.stem)) itemParams.set(resource.stem, last.param);
    // PATCH is the update a round trip can use with a partial body; a PUT is kept only until a PATCH shows up.
    if (role === "update" && resource.def.update && method === "PATCH" && byKey.get(resource.def.update as OperationKey)?.operation.node.route.method.toUpperCase() === "PUT") resource.def.update = op.key;
    else resource.def[role] ??= op.key;
  }

  // A lone POST on a path whose last word is not a plural noun is an action ("/orders/{id}/capture"), not a collection.
  for (const [stem, resource] of [...resources]) {
    const def = resource.def;
    const lastWord = words(resource.literals.at(-1) ?? "").at(-1) ?? "";
    if (def.create && !def.list && !def.get && !def.update && !def.remove && !isPlural(lastWord)) resources.delete(stem);
  }

  // Names: the last literal segment; resources that share it take as many leading segments as it takes to differ.
  const all = [...resources.values()];
  const nameAt = (resource: Resource, depth: number): string => resource.literals.slice(-Math.min(depth, resource.literals.length)).join(".") || resource.stem;
  for (const resource of all) resource.def.name = nameAt(resource, 1);
  for (let depth = 2; depth <= 12; depth += 1) {
    const counts = new Map<string, number>();
    for (const resource of all) counts.set(resource.def.name, (counts.get(resource.def.name) ?? 0) + 1);
    const clashing = all.filter((resource) => (counts.get(resource.def.name) ?? 0) > 1);
    if (!clashing.length) break;
    for (const resource of clashing) resource.def.name = nameAt(resource, depth);
  }
  // Two collections with the same literal segments (parameters in different places) fall back to the stem.
  const finalCounts = new Map<string, number>();
  for (const resource of all) finalCounts.set(resource.def.name, (finalCounts.get(resource.def.name) ?? 0) + 1);
  for (const resource of all) if ((finalCounts.get(resource.def.name) ?? 0) > 1) resource.def.name = resource.stem;
  for (const resource of all) {
    // The parent is the resource whose item path this collection sits under: "/a/{}/b" under "/a".
    const cut = resource.stem.lastIndexOf("/{}/");
    const parent = cut > 0 && !resource.stem.slice(cut + 4).includes("/") ? resources.get(resource.stem.slice(0, cut)) : undefined;
    if (parent) resource.def.parent = parent.def.name;
  }

  // The id field, and the operations that return it.
  for (const resource of all) {
    const noun = words(resource.literals.at(-1) ?? "").map((word, at, list) => (at === list.length - 1 ? singular(word) : word));
    const itemParam = itemParams.get(resource.stem);
    const get = resource.def.get ? byKey.get(resource.def.get as OperationKey) : undefined;
    const create = resource.def.create ? byKey.get(resource.def.create as OperationKey) : undefined;
    const list = resource.def.list ? byKey.get(resource.def.list as OperationKey) : undefined;
    const rows = list ? listRows(contract, list.operation) : undefined;
    const rowObject = objectOf(rows?.items, contract.index);

    const bodies = [get, create].flatMap((op) => (op ? resourceObjects(successBody(contract, op.operation), contract) : []));
    let id: Field | undefined;
    for (const candidate of [...bodies.map((entry) => entry.object), ...(rowObject ? [rowObject] : [])]) {
      id = pickIdField(candidate, itemParam, noun, contract);
      if (id) break;
    }
    if (!id) continue;
    resource.def.idField = id.wire;
    resource.def.idDeclared = true;
    resource.idType = jsonType(id.type, contract);
    if (list && rows && fieldOf(rowObject, id.wire)) resource.producers.push({ from: list.key, value: { from: "list-item", itemsPath: rows.itemsPath, field: [id.wire] } });
    if (create) {
      const holder = resourceObjects(successBody(contract, create.operation), contract).find((entry) => fieldOf(entry.object, id.wire));
      if (holder) resource.producers.push({ from: create.key, value: { from: "body", path: [...holder.prefix, id.wire] } });
    }
  }

  /* ---------------------------------------------------------------- edges */

  const kept = new Map<string, DependencyEdge>();
  const offer = (evidence: Evidence, from: string, value: ValueRef, to: string, input: DependencyEdge["input"]): void => {
    if (from === to) return;
    const id = `${from}\u0000${to}\u0000${input.in}\u0000${input.name}`;
    const held = kept.get(id);
    if (held && EVIDENCE_RANK.indexOf(held.evidence) <= EVIDENCE_RANK.indexOf(evidence)) return;
    kept.set(id, { from, value, to, input, evidence, confidence: CONFIDENCE[evidence] });
  };

  // authored: a later step uses a value an earlier step captured.
  for (const flow of authored) {
    const captures = capturesOf(flow, contract);
    flow.steps.forEach((step, at) => {
      const key = resolveOperation(contract, step.operation);
      const consumer = key ? byKey.get(key) : undefined;
      if (!consumer) return;
      for (const reference of captureReferences(step, consumer.operation)) {
        if (reference.in === "cookie") continue;
        const source = captures.filter((capture) => capture.name === reference.capture && capture.step < at).at(-1);
        if (source) offer("authored", source.operationKey, source.value, consumer.key, { in: reference.in, name: reference.name });
      }
    });
  }

  // link: every link on a success response whose parameters read the response.
  for (const op of ops) {
    for (const response of op.operation.responses) {
      if (!isSuccess(response.status)) continue;
      for (const link of response.links) {
        const target = byKey.get(link.target);
        if (!target) continue;
        for (const [name, expression] of Object.entries(link.parameters)) {
          const input = linkInput(target.operation, name);
          const value = linkValue(expression);
          if (input && value) offer("link", op.key, value, target.key, input);
        }
      }
    }
  }

  // location: a create that answers with a Location header names the resource it made. The header
  // feeds the resource's get (DESIGN 4.8) and, so that a create with no body can still be updated
  // and removed, its update and delete.
  for (const resource of all) {
    const create = resource.def.create ? byKey.get(resource.def.create as OperationKey) : undefined;
    if (!create) continue;
    const declares = create.operation.responses.some((response) => isSuccess(response.status) && response.headers.some((header) => header.wire.toLowerCase() === "location"));
    if (!declares) continue;
    for (const key of [resource.def.get, resource.def.update, resource.def.remove]) {
      const item = key ? byKey.get(key as OperationKey) : undefined;
      const param = item?.segments.at(-1)?.param;
      if (item && param !== undefined) offer("location", create.key, { from: "header", name: "Location" }, item.key, { in: "path", name: param });
    }
  }

  // path-hierarchy: "{x}" right after a collection is an id of that collection.
  for (const op of ops) {
    op.segments.forEach((segment, at) => {
      if (segment.param === undefined || at === 0 || op.segments[at - 1]!.param !== undefined) return;
      const owner = resources.get(stemOf(op.segments.slice(0, at)));
      for (const producer of owner?.producers ?? []) offer("path-hierarchy", producer.from, producer.value, op.key, { in: "path", name: segment.param });
    });
  }

  // name-and-type: "<resource>_id" or "<resource>Id" with the type of that resource's id.
  const byNoun = new Map<string, Resource[]>();
  for (const resource of all) {
    if (!resource.producers.length || !resource.idType) continue;
    const noun = words(resource.literals.at(-1) ?? "").map((word, at, list) => (at === list.length - 1 ? singular(word) : word)).join(" ");
    if (noun) byNoun.set(noun, [...(byNoun.get(noun) ?? []), resource]);
  }
  const nearest = (op: Op, candidates: readonly Resource[]): Resource | undefined => {
    let best: Resource | undefined;
    let bestScore: readonly [number, number] = [-1, 0];
    for (const candidate of candidates) {
      // Most shared leading segments first (a v2 operation reads v2 resources), then the shallowest collection.
      const score = [commonPrefix(op.segments, candidate.stem.split("/").filter(Boolean)), -candidate.literals.length] as const;
      if (score[0] > bestScore[0] || (score[0] === bestScore[0] && score[1] > bestScore[1])) {
        best = candidate;
        bestScore = score;
      }
    }
    return best;
  };
  for (const op of ops) {
    const inputs: Array<{ in: InputPlace; name: string; type: Use }> = [
      ...op.operation.params.filter((param) => param.decl.in !== "cookie").map((param) => ({ in: param.decl.in as InputPlace, name: param.decl.wire, type: param.decl.type })),
      ...bodyFields(op.operation, contract).map((field) => ({ in: "body" as const, name: field.wire, type: field.type })),
    ];
    for (const input of inputs) {
      const noun = referencedNoun(input.name);
      const candidates = noun ? byNoun.get(noun.map((word, at) => (at === noun.length - 1 ? singular(word) : word)).join(" ")) : undefined;
      if (!candidates) continue;
      const type = jsonType(input.type, contract);
      const resource = nearest(op, candidates.filter((candidate) => candidate.idType === type));
      for (const producer of resource?.producers ?? []) offer("name-and-type", producer.from, producer.value, op.key, { in: input.in, name: input.name });
    }
  }

  const order = (key: string): number => byKey.get(key as OperationKey)?.order ?? Number.MAX_SAFE_INTEGER;
  const edges = [...kept.values()].sort((left, right) =>
    order(left.to) - order(right.to)
    || PLACE_RANK.indexOf(left.input.in) - PLACE_RANK.indexOf(right.input.in)
    || (left.input.name < right.input.name ? -1 : left.input.name > right.input.name ? 1 : 0)
    || EVIDENCE_RANK.indexOf(left.evidence) - EVIDENCE_RANK.indexOf(right.evidence)
    || order(left.from) - order(right.from));

  /* ---------------------------------------------------------------- unfed */

  const fed = new Set(edges.map((edge) => `${edge.to}\u0000${edge.input.in}\u0000${edge.input.name}`));
  const unfed: FlowGraph["unfed"] = [];
  for (const op of ops) {
    const inputs: string[] = [];
    // Every path parameter needs a real value: a made-up id answers 404.
    for (const segment of op.segments) {
      const names = segment.param !== undefined ? [segment.param] : [...segment.text.matchAll(/\{([^{}]+)\}/g)].map((match) => match[1]!);
      for (const name of names) {
        if (!fed.has(`${op.key}\u0000path\u0000${name}`) && !paramHasExample(op.operation, name, contract)) inputs.push(`/path/${name}`);
      }
    }
    // In a body, what cannot be made up is a reference to another resource: a required "<thing>_id".
    for (const field of bodyFields(op.operation, contract)) {
      if (!field.required || field.access === "readOnly" || !referencedNoun(field.wire) || isClosedChoice(field.type, contract)) continue;
      if (!fed.has(`${op.key}\u0000body\u0000${field.wire}`) && !bodyFieldHasExample(op.operation, field)) inputs.push(`/body/${field.wire}`);
    }
    if (inputs.length) unfed.push({ operationKey: op.key, inputs });
  }

  return { edges, resources: all.map((resource) => resource.def), unfed };
}
