/**
 * The TypeScript section of api.md (design-pr6 4.5): one line per method with
 * its HTTP route, in the form the api.md manifest reader parses
 * (src/read/manifests/apimd.ts). Return types are written in words of the
 * runtime surface, not rendered type expressions.
 */
import { apiMdSection } from "../stats.js";
import type { EmitContext } from "../pack.js";
import { kitPlan, type MethodPlan } from "./plan.js";
import type { EmittedMethod } from "./resources.js";

function typeName(ctx: EmitContext, method: MethodPlan): string {
  const contract = method.contract;
  const named = (id: string | undefined): string => (id ? ctx.model.types.get(id as never)?.names.ts?.name ?? "unknown" : "unknown");
  const response = contract.response;
  const value = response.kind === "json" || response.kind === "jsonOrSse" ? named("id" in response.type ? response.type.id : undefined)
    : response.kind === "empty" ? "void" : response.kind === "bytes" ? "Response" : response.kind === "text" ? "string" : "unknown";
  const event = response.kind === "sse" || response.kind === "jsonOrSse" ? named(response.event && "id" in response.event ? response.event.id : undefined) : "unknown";
  switch (method.entry) {
    case "list": return `PagePromise<${named(contract.page?.item && "id" in contract.page.item ? contract.page.item.id : undefined)}>`;
    case "stream": return `Stream<${event}>`;
    case "callOrStream": return `${value} | Stream<${event}>`;
    case "call": return value;
  }
}

/** The section for the methods the pack emitted, in emit order. */
export function emitApiMd(ctx: EmitContext, methods: readonly EmittedMethod[]): string {
  const plan = kitPlan(ctx);
  const rows = methods.map((emitted) => {
    const method = plan.byKey.get(emitted.key)!;
    const args = [...method.pathFields.map((field) => field.symbols.ts?.name ?? field.wire), ...(method.params ? ["params"] : [])];
    return {
      call: `client.${method.path.join(".")}(${args.join(", ")})`,
      returns: typeName(ctx, method),
      method: method.contract.route.method,
      path: method.contract.route.path,
      deprecated: method.contract.deprecation !== undefined,
    };
  });
  return apiMdSection("ts", rows);
}
