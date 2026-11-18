import { type ApiIR, type Operation, operationsOf } from "../ir.js";
import { generateGoKit } from "../go/emit.js";
import { clientClassName, type SurfacePlan, buildSurfacePlan, isPageable, kitVersion } from "./plan.js";

/**
 * The Go name each operation gets in the generated go/ module, as `Service.Method`. Read
 * off the module's own plan, so `lockstep names` reports what the Go SDK really carries.
 * A GraphQL operation has no Go method and no entry.
 */
export function goMethodNames(api: ApiIR, surface: SurfacePlan = buildSurfacePlan(api)): Map<Operation, string> {
  const plan = generateGoKit(api, {
    surface: surface.operations,
    version: kitVersion(api),
    product: clientClassName(api).replace(/Client$/, "") || api.name,
    isPageable: (op) => isPageable(op, api.schemas),
  }).plan;
  const ops = operationsOf(api);
  return new Map(plan.operations.flatMap((row) => (ops[row.index] ? [[ops[row.index]!, `${row.service}.${row.method}`] as const] : [])));
}
