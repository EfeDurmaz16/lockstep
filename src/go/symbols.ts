import type { ApiIR, Operation } from "../ir.js";
import { buildSurfacePlan } from "../generate.js";
import { goExported } from "./names.js";

const CACHE = new WeakMap<ApiIR, Map<Operation, string>>();

/**
 * The Go symbol a customer calls for an operation, `Orders.Get`, as the
 * emitter names it from the same surface plan TypeScript and Python use.
 * Read by change impact, so a predicted break names the Go method that breaks.
 */
export function goSymbolFor(api: ApiIR, op: Operation): string {
  let table = CACHE.get(api);
  if (!table) {
    table = new Map();
    const rows = buildSurfacePlan(api).operations;
    for (const resource of api.resources) {
      for (const candidate of resource.operations) {
        const row = rows.find((item) => item.operationId === candidate.id && item.method === candidate.method.toUpperCase() && item.path === candidate.path);
        if (row) table.set(candidate, `${goExported(row.semantic.ts.resource, "API")}.${goExported(row.semantic.ts.method, "Call")}`);
      }
    }
    CACHE.set(api, table);
  }
  return table.get(op) ?? goExported(op.id, "Operation");
}
