/**
 * The join between the two ledgers (design-pr8 2.6, 3.4). A surface change is explained by the wire causes
 * that reach its symbol's origin; a high cause that reaches an operation a package exposes, while no change
 * of that package names it, is a silent wire break.
 *
 * Generic over targets: it reads only SymbolOrigin (operation, type) and the GraphIndex closures, so the
 * CLI and MCP snapshots built from the model join the same way the SDK snapshots will.
 */
import type { GraphIndex, TypeId } from "../graph/types.js";
import type { OperationKey } from "../match/key.js";
import { compareText } from "./surface/snapshot.js";
import type { SurfaceChange, SurfaceSnapshot, SurfaceSymbol, SymbolOrigin, WireCause } from "./model.js";

/** The closure of a type, or just the type when the index does not know it (a type only one side has). */
function closureOf(index: GraphIndex, id: TypeId): ReadonlySet<TypeId> {
  try {
    return index.closure(id);
  } catch {
    return new Set([id]);
  }
}

function sideClosure(index: GraphIndex, key: OperationKey, direction: WireCause["direction"]): ReadonlySet<TypeId> | undefined {
  try {
    if (direction === "request") return index.requestClosure(key);
    if (direction === "response") return index.responseClosure(key);
    return new Set([...index.requestClosure(key), ...index.responseClosure(key)]);
  } catch {
    return undefined;
  }
}

/** Whether one cause reaches one origin, as seen through one side's index. */
function reaches(cause: WireCause, origin: SymbolOrigin, operation: OperationKey | undefined, index: GraphIndex): boolean {
  const owner = cause.owner?.type;
  const op = origin.operation ?? operation;
  if (!owner) return op !== undefined && cause.operations.includes(op);
  // The symbol is the owner type, or a type that holds it.
  if (origin.type !== undefined && (origin.type === owner || closureOf(index, origin.type).has(owner))) return true;
  // The symbol belongs to an operation the cause reaches whose request or response holds the owner type.
  if (op !== undefined && cause.operations.includes(op)) {
    const closure = sideClosure(index, op, cause.direction);
    return closure === undefined || closure.has(owner);
  }
  return false;
}

function directionFits(direction: WireCause["direction"], variance: SurfaceSymbol["variance"] | undefined): boolean {
  if (variance === "in") return direction !== "response";
  if (variance === "out") return direction !== "request";
  return true;
}

function originsOf(symbol: SurfaceSymbol | undefined): readonly SymbolOrigin[] {
  return symbol?.origin ?? [];
}

/**
 * Each change with `causes` set to the cause ids that reach it, sorted. The before symbol is joined through
 * the base index and the after symbol through the head index, so a removal and an addition both join.
 */
export function joinCauses(
  changes: readonly SurfaceChange[],
  causes: readonly WireCause[],
  snapshots: { base: SurfaceSnapshot; head: SurfaceSnapshot },
  index: { base: GraphIndex; head: GraphIndex },
): SurfaceChange[] {
  const baseById = new Map(snapshots.base.symbols.map((symbol) => [symbol.id, symbol]));
  const headById = new Map(snapshots.head.symbols.map((symbol) => [symbol.id, symbol]));
  return changes.map((change) => {
    const before = change.before ?? baseById.get(change.symbol);
    const after = change.after ?? headById.get(change.symbol);
    const sides: Array<[readonly SymbolOrigin[], GraphIndex]> = [
      [originsOf(before), index.base],
      [originsOf(after), index.head],
    ];
    const ids = new Set<string>();
    const variance = (after ?? before)?.variance ?? change.variance;
    for (const cause of causes) {
      // A request-side change cannot explain an output symbol, nor a response-side change an input one:
      // Harbor's response enum removal must not join to the request flag --status that shares the enum.
      if (!directionFits(cause.direction, variance)) continue;
      const hit = sides.some(([origins, graph]) =>
        origins.length ? origins.some((origin) => reaches(cause, origin, change.operation, graph)) : reaches(cause, {}, change.operation, graph),
      );
      if (hit) ids.add(cause.id);
    }
    return { ...change, causes: [...ids].sort(compareText) };
  });
}

/**
 * Cause ids of severity high that reach an operation the head package exposes while no change of the
 * package names them (design-pr8 2.5 `silentWire`). Sorted.
 */
export function silentWire(causes: readonly WireCause[], changes: readonly SurfaceChange[], head: SurfaceSnapshot): string[] {
  const exposed = new Set<OperationKey>();
  for (const symbol of head.symbols) for (const origin of symbol.origin) if (origin.operation) exposed.add(origin.operation);
  const named = new Set(changes.flatMap((change) => change.causes));
  return causes
    .filter((cause) => (cause.severity === "high" || cause.severity === "critical") && !named.has(cause.id) && cause.operations.some((key) => exposed.has(key)))
    .map((cause) => cause.id)
    .sort(compareText);
}
