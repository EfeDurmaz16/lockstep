/**
 * The stand-in's memory: one store per resource of the flow graph, seeded with three records.
 *
 * A record is the resource as one of its own responses would carry it: the success answer of the
 * resource's get, list or create, built by `exampleResponse` (the declared example when it passes
 * its schema, else a generated value), with an id made from the id's own schema node so it honors
 * `format` and `pattern`. Nothing here reads the lowered model's shapes or the old reference
 * values. Nothing resets during a run, and there is one state for every subject.
 */
import { exampleResponse, nodeAt, readPath, writePath as writeInPlace } from "../../cases/serialize.js";
import type { CaseInput } from "../../cases/types.js";
import { buildUnchecked, nodeType } from "../../cases/values.js";
import { pickResponse } from "../../contract/responses.js";
import type { Contract, ContractMedia, ContractOperation, SchemaHandle } from "../../contract/types.js";
import { buildFlowGraph } from "../../flows/graph.js";
import type { ResourceDef } from "../../flows/types.js";
import type { ValuePath } from "../../graph/types.js";
import type { OperationKey } from "../../match/key.js";
import { isRecord, type JsonValue } from "../../source/json.js";
import type { Respond } from "../../wirekit/script.js";

export const SEED_RECORDS = 3;

type Node = Readonly<Record<string, unknown>>;
export type Role = "list" | "create" | "get" | "update" | "remove";

export interface StoredRecord {
  /** The id as text: path values arrive as text. */
  key: string;
  value: Record<string, JsonValue>;
  /** The path values above the collection, in order, when a subject created it under a parent. Seeds have none and show under every parent. */
  scope?: readonly string[];
  seeded: boolean;
}

export interface ResourceStore {
  def: ResourceDef;
  /** Insertion order: the order lists serve. */
  records: StoredRecord[];
  /** The schema the id node was read from, and the id node itself; absent when no response declares the id. */
  id?: { handle: SchemaHandle; node: Node };
  /** How many ids this store has asked for. */
  minted: number;
}

export interface StandInState {
  readonly seed: number;
  readonly stores: ReadonlyMap<string, ResourceStore>;
  /** The store and the role of an operation, when the flow graph gives it one. */
  roleOf(key: OperationKey): { store: ResourceStore; role: Role } | undefined;
  /** A fresh id for the store that honors the id's schema and is not held yet. Undefined when the schema allows no further value. */
  mintId(store: ResourceStore): JsonValue | undefined;
  /** Cursor text the stand-in handed out, to the offset it stands for. */
  readonly cursors: Map<string, number>;
  /** Answers given so far: a part of every seed, so two creates do not get the same generated fields. */
  tick(): number;
}

/* ------------------------------------------------------------------ helpers */

/** One reader of a value path and one of the schema node at it: the case serializer's. */
export { readPath, nodeAt as nodeAtPath };

export function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

/** Sets one place in a copy, making objects on the way; `undefined` deletes. Returns the new root. */
export function writePath(root: JsonValue, path: ValuePath, value: JsonValue | undefined): JsonValue {
  return writeInPlace(clone(root), path, clone(value));
}

export const EMPTY_INPUT: CaseInput = { path: {}, query: {}, headers: {}, cookies: {} };

/** The JSON body of a Respond, when it has one. */
export function jsonOf(respond: Respond): JsonValue | undefined {
  return respond.body && "json" in respond.body ? (respond.body.json as JsonValue) : undefined;
}

/** The JSON media type a status of the operation declares. */
export function jsonMediaOf(operation: ContractOperation, status: number): ContractMedia | undefined {
  return pickResponse(operation, status).response?.media.find((media) => media.kind === "json");
}

/**
 * Where the resource sits in a get, create or update body: the body itself when it holds the id
 * field (or is not an envelope), else the first object under it that does.
 */
export function entityPrefix(body: unknown, idField: string): ValuePath {
  if (!isRecord(body) || idField in body) return [];
  for (const [key, value] of Object.entries(body)) if (isRecord(value) && idField in value) return [key];
  return [];
}

/** Where a list body keeps its rows when no pagination fact says: the body, or its first array of objects (an empty array counts). */
export function rowsPath(body: unknown): ValuePath | undefined {
  if (Array.isArray(body)) return [];
  if (!isRecord(body)) return undefined;
  const arrays = Object.entries(body).filter(([, value]) => Array.isArray(value));
  const typed = arrays.find(([, value]) => (value as unknown[]).some((item) => isRecord(item)));
  const found = typed ?? arrays[0];
  return found ? [found[0]] : undefined;
}

/** True when a string id passes what the id node says about text: pattern and length. Enums and constants allow no second value. */
function idTextFits(node: Node, text: string): boolean {
  if (Array.isArray(node.enum) || "const" in node) return false;
  if (typeof node.minLength === "number" && text.length < node.minLength) return false;
  if (typeof node.maxLength === "number" && text.length > node.maxLength) return false;
  if (typeof node.pattern !== "string") return true;
  try {
    return new RegExp(node.pattern, "u").test(text);
  } catch {
    return false;
  }
}

/** `text` with its tail replaced by (or followed by) the number, in the first spelling the node accepts. */
function variedId(text: string, n: number, node: Node): string | undefined {
  for (const digits of [n.toString(36), String(n), n.toString(16)]) {
    for (const width of [digits.length, 2, 3, 4, 6, 8]) {
      if (width < digits.length || width > text.length) continue;
      const tail = digits.padStart(width, "0");
      const replaced = `${text.slice(0, text.length - width)}${tail}`;
      if (replaced !== text && idTextFits(node, replaced)) return replaced;
    }
    for (const joined of [`${text}${digits}`, `${text}_${digits}`]) if (idTextFits(node, joined)) return joined;
  }
  return undefined;
}

/* -------------------------------------------------------------------- state */

export function createState(contract: Contract, seed: number): StandInState {
  const graph = buildFlowGraph(contract);
  const stores = new Map<string, ResourceStore>();
  const roles = new Map<string, { store: ResourceStore; role: Role }>();
  const cursors = new Map<string, number>();
  let ticks = 0;

  const mintId = (store: ResourceStore): JsonValue | undefined => {
    const held = new Set(store.records.map((record) => record.key));
    const node: Node | undefined = store.id ? { ...store.id.node, example: undefined, examples: undefined, default: undefined } : undefined;
    for (let turn = 0; store.id && node && turn < 8; turn += 1) {
      store.minted += 1;
      const made = buildUnchecked(store.id.handle, node, "response", seed * 7919 + store.minted, store.def.idField);
      if ((typeof made === "string" || typeof made === "number") && !held.has(String(made))) return made;
    }
    // The generator gives one text for a pattern: the next ids are that text with its tail counted up, as far as the node still accepts it.
    const last = store.records.length > 0 ? store.records[store.records.length - 1]!.value[store.def.idField] : undefined;
    if (node && typeof last === "string") {
      for (let n = store.records.length + 1; n < store.records.length + 40; n += 1) {
        const varied = variedId(last, n, node);
        if (varied !== undefined && !held.has(varied)) return varied;
      }
    }
    // An enum or a constant that is used up: the resource can hold no further record.
    if (node && (Array.isArray(node.enum) || "const" in node)) return undefined;
    // No id schema, or text the node's pattern could not be counted up in: a plain counter, typed like the node.
    const type = node ? nodeType(node) : "string";
    for (let n = store.records.length + 1; ; n += 1) {
      const value: JsonValue = type === "integer" || type === "number" ? n : `${store.def.name.replace(/[^A-Za-z0-9]+/g, "_")}_${n}`;
      if (!held.has(String(value))) return value;
    }
  };

  for (const def of graph.resources) {
    const store: ResourceStore = { def, records: [], minted: 0 };
    stores.set(def.name, store);
    for (const role of ["list", "create", "get", "update", "remove"] as const) {
      const key = def[role];
      if (key !== undefined && !roles.has(key)) roles.set(key, { store, role });
    }
    // Seeds are read out of the resource's own success answers: get first, then a list row, then create.
    const sources: Array<{ role: Role; key: string }> = (["get", "list", "create"] as const).flatMap((role) => (def[role] ? [{ role, key: def[role]! }] : []));
    for (const source of sources) {
      const operation = contract.operation(source.key as OperationKey);
      if (!operation) continue;
      const rows: Array<Record<string, JsonValue>> = [];
      let shape: { handle: SchemaHandle; node: Node } | undefined;
      for (let index = 0; index < SEED_RECORDS; index += 1) {
        const made = exampleResponse(operation, EMPTY_INPUT, seed * 100 + index + 1);
        if (!made.ok) break;
        const body = jsonOf(made.value);
        const handle = jsonMediaOf(operation, made.value.status)?.schema;
        let at: ValuePath;
        if (source.role === "list") {
          const edge = graph.edges.find((entry) => entry.from === source.key && entry.value.from === "list-item");
          const itemsPath = operation.node.pagination?.value.itemsPath ?? (edge && edge.value.from === "list-item" ? edge.value.itemsPath : undefined) ?? rowsPath(body);
          if (!itemsPath) break;
          at = [...itemsPath, 0];
        } else at = entityPrefix(body, def.idField);
        const entity = readPath(body, at);
        if (!isRecord(entity)) break;
        rows.push(clone(entity) as Record<string, JsonValue>);
        const idNode = handle ? nodeAt(handle, [...at, def.idField]) : undefined;
        if (handle && idNode && !shape) shape = { handle, node: idNode };
      }
      if (rows.length === 0) continue;
      if (shape) store.id = shape;
      for (const value of rows) {
        const wantsId = def.idDeclared || def.idField in value;
        const id = wantsId ? mintId(store) : undefined;
        // The id's schema allows no further value: the store holds what it has.
        if (wantsId && id === undefined) break;
        if (id !== undefined) value[def.idField] = id;
        const key = String(value[def.idField] ?? `seed_${store.records.length + 1}`);
        if (!store.records.some((record) => record.key === key)) store.records.push({ key, value, seeded: true });
      }
      break;
    }
  }

  return {
    seed,
    stores,
    roleOf: (key) => roles.get(key),
    mintId,
    cursors,
    tick: () => (ticks += 1),
  };
}
