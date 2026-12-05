/**
 * The Python section of api.md (design-pr6 4.5): one line per method with its
 * HTTP route, in the Stainless form the api.md reader parses
 * (src/read/manifests/apimd.ts). Pure.
 */
import type { EmitContext } from "../pack.js";
import { apiMdSection } from "../stats.js";
import type { EmittedMethod } from "./resources.js";

export function emitApiMd(ctx: EmitContext, methods: readonly EmittedMethod[]): string {
  const rows = methods.flatMap((method) => {
    const contract = ctx.model.operations.get(method.key);
    if (!contract) return [];
    return [{ call: method.call, returns: method.returns, method: contract.route.method, path: contract.route.path, deprecated: method.deprecated }];
  });
  return apiMdSection("python", rows);
}
