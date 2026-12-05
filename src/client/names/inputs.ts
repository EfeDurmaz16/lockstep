/**
 * Input type names (design-pr6 4.2 and 5.7): a type used both as input and as
 * output whose decl holds a readOnly or a writeOnly field (at any depth) is
 * emitted twice, the output under its planned name and the input under the
 * name spelled here: `<name>Params`, or `<name>Input` when that is taken. The
 * base is the planned (possibly pinned) name, so a pin carries to the input.
 *
 * Pure and deterministic: types are visited in graph order, and a name is
 * taken against every planned type name of the target plus the input names
 * spelled before it.
 */
import type { ApiGraph, TypeDecl, TypeId, Use } from "../../graph/types.js";
import { isTypeRef } from "../../graph/types.js";
import type { PartialSymbols, TargetSymbol, TypeSymbol } from "../model.js";
import type { PROFILES, TargetId } from "../targets/registry.js";

const INPUT_TARGETS = ["ts", "python", "go"] as const satisfies readonly TargetId[];

function usesOf(decl: TypeDecl): Use[] {
  const shape = decl.shape;
  switch (shape.kind) {
    case "object": return [...shape.fields.map((field) => field.type), ...(typeof shape.extra === "object" ? [shape.extra.values] : [])];
    case "map": return [shape.values];
    case "array": return [shape.items];
    case "tuple": return [...shape.prefix, ...(shape.rest ? [shape.rest] : [])];
    case "union": return [...shape.variants];
    case "alias": return [shape.target];
    default: return [];
  }
}

/** True when a readOnly or writeOnly field sits under `id`, the decl itself included. */
function hasAccessSplit(graph: ApiGraph, id: TypeId, memo: Map<TypeId, boolean>): boolean {
  const known = memo.get(id);
  if (known !== undefined) return known;
  // A cycle reached again is answered by the walk already in progress.
  memo.set(id, false);
  const decl = graph.types.get(id);
  let found = false;
  if (decl) {
    if (decl.shape.kind === "object" && decl.shape.fields.some((field) => field.access !== "readWrite")) found = true;
    else {
      for (const use of usesOf(decl)) {
        if (isTypeRef(use) && hasAccessSplit(graph, use.id, memo)) {
          found = true;
          break;
        }
      }
    }
  }
  memo.set(id, found);
  return found;
}

export function spellInputTypes(graph: ApiGraph, types: ReadonlyMap<TypeId, TypeSymbol>, profiles: typeof PROFILES): Map<TypeId, PartialSymbols> {
  const out = new Map<TypeId, PartialSymbols>();
  const memo = new Map<TypeId, boolean>();
  const split: TypeSymbol[] = [];
  for (const decl of graph.types.values()) {
    const symbol = types.get(decl.id);
    // A sameAs member is emitted as its target, which gets the input name.
    if (!symbol || symbol.sameAs) continue;
    if (!symbol.usage.includes("input") || !symbol.usage.includes("output")) continue;
    if (!hasAccessSplit(graph, decl.id, memo)) continue;
    split.push(symbol);
  }
  if (!split.length) return out;
  const spelled = new Map<TypeId, Partial<Record<TargetId, TargetSymbol>>>();
  for (const target of INPUT_TARGETS) {
    // profiles is the source of truth for which targets spell types; a target with no type casing is skipped.
    if (!profiles[target]) continue;
    const used = new Set<string>();
    for (const symbol of types.values()) {
      const name = symbol.names[target]?.name;
      if (name) used.add(name);
    }
    for (const symbol of split) {
      const planned = symbol.names[target];
      if (!planned) continue;
      let name = `${planned.name}Params`;
      let rule: TargetSymbol["rule"] = "path";
      if (used.has(name)) {
        name = `${planned.name}Input`;
        rule = "collision";
        for (let n = 2; used.has(name); n += 1) name = `${planned.name}Input${n}`;
      }
      used.add(name);
      const row = spelled.get(symbol.id) ?? {};
      row[target] = { name, path: [name], rule, pinned: planned.pinned };
      spelled.set(symbol.id, row);
    }
  }
  for (const [id, row] of spelled) out.set(id, row);
  return out;
}
