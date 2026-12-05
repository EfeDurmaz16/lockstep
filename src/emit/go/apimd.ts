/**
 * The Go section of api.md (design-pr6 4.5 and 4.7): one line per method in
 * the Stainless form the api.md reader parses (src/read/manifests/apimd.ts).
 * Stage I joins the three sections into the kit's api.md. Pure.
 */
import { apiMdSection } from "../stats.js";
import type { GoMethod } from "./resources.js";

function callOf(service: string, name: string, method: GoMethod): string {
  const args = ["ctx", ...method.pathArgs.map((arg) => arg.local), ...(method.body ? ["body"] : []), ...(method.params ? ["params"] : [])];
  return `client.${service}.${name}(${args.join(", ")})`;
}

export function emitApiMd(methods: readonly GoMethod[]): string {
  const rows = methods.flatMap((method) => {
    const route = { method: method.contract.route.method, path: method.contract.route.path, deprecated: method.contract.deprecation !== undefined };
    const out = [{ call: callOf(method.service, method.name, method), returns: method.result.text ? `(${method.result.text}, error)` : "error", ...route }];
    if (method.streaming) out.push({ call: callOf(method.service, method.streaming.name, method), returns: `(*Stream[${method.streaming.event.text}], error)`, ...route });
    if (method.pager) out.push({ call: callOf(method.service, method.pager.name, method), returns: `iter.Seq2[${method.pager.item.text}, error]`, ...route });
    return out;
  });
  return apiMdSection("go", rows);
}
