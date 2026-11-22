/**
 * Lock unit keys (design-pr3 3.11 and 4.17). A unit is what the lock pins:
 * one per operation, type and namespace of the model.
 *
 *   op:id:<operationId>      the operationId is authored and no other operation has it
 *   op:route:<OperationKey>  otherwise
 *   type:<TypeId>
 *   ns:<canonical resource path joined by ".">
 *
 * The key lives here, not in src/lock/v2.ts where the design puts it, because
 * planClient reads the lock by these keys and src/lock/v2.ts will import
 * planClient to migrate a v1 lock: with the key in the lock module, the two
 * would import each other's values. src/lock/v2.ts re-exports it.
 *
 * Pure: no file read, no environment, no module state.
 */
import type { ApiGraph, GraphIndex, OperationNode, TypeId } from "../graph/types.js";
import type { OperationKey } from "../match/key.js";
import type { LockUnitV2, LockV2 } from "../lock/v2.js";

/** "op:id:<operationId>", "op:route:<OperationKey>", "type:<TypeId>" or "ns:<path>". */
export type UnitKey = string;

function routeUnit(key: OperationKey): UnitKey {
  return `op:route:${key}`;
}

function idKey(id: string): UnitKey {
  return `op:id:${id}`;
}

/** The unit key of one operation. Scans the graph for a second operation with the same authored id. */
export function unitKeyFor(node: OperationNode, index: GraphIndex): UnitKey {
  const id = node.operationId;
  if (!id?.authored) return routeUnit(node.key);
  let seen = 0;
  for (const other of index.graph.operations.values()) {
    if (other.operationId?.value === id.value) seen += 1;
    if (seen > 1) return routeUnit(node.key);
  }
  return idKey(id.value);
}

/** Every operation's unit key at once, in graph order. Equal to unitKeyFor on each node, in one pass. */
export function operationUnitKeys(graph: ApiGraph): Map<OperationKey, UnitKey> {
  const counts = new Map<string, number>();
  for (const node of graph.operations.values()) {
    if (node.operationId) counts.set(node.operationId.value, (counts.get(node.operationId.value) ?? 0) + 1);
  }
  const out = new Map<OperationKey, UnitKey>();
  for (const node of graph.operations.values()) {
    const id = node.operationId;
    out.set(node.key, id?.authored && counts.get(id.value) === 1 ? idKey(id.value) : routeUnit(node.key));
  }
  return out;
}

/** The route key an operation unit can always be found under, whatever its id key. */
export function operationRouteUnitKey(key: OperationKey): UnitKey {
  return routeUnit(key);
}

export function typeUnitKeyFor(id: TypeId): UnitKey {
  return `type:${id}`;
}

export function namespaceUnitKey(path: readonly string[]): UnitKey {
  return `ns:${path.join(".")}`;
}

/**
 * The unit an operation was pinned under: its unit key, else its route key (a
 * unit written before its id was unique). planClient reads pins and lockFrom
 * carries docs through this one lookup, so the two always find the same unit.
 */
export function pinnedOperationUnit(lock: LockV2 | undefined, unitKey: UnitKey, key: OperationKey): LockUnitV2 | undefined {
  if (!lock) return undefined;
  const unit = lock.units[unitKey] ?? lock.units[routeUnit(key)];
  return unit?.kind === "operation" ? unit : undefined;
}
