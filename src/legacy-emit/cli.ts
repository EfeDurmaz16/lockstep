import type { ApiIR, Operation } from "../ir.js";
import { jsIdent } from "../ident.js";
import { asObject } from "../schema.js";
import { exampleBody } from "../serve.js";
import { packageNames } from "../package-artifacts.js";
import { emitCli } from "../cli-kit/emit.js";
import type { CliOperationInput } from "../cli-kit/model.js";
import type { NamingOverlay } from "../client/names/overlay.js";
import { schemaContainsBinary, uniqueIdent, seedArg } from "./shared.js";
import { nsPagerName, clientClassName, methodIds, methodId, resourceAliasMaps, surfaceNs, groupSurfaceEntries, aliasName, isPageable, kitSourceName, kitVersion } from "./plan.js";

/** Everything the CLI emitter needs per operation that the IR alone does not carry. */
export function cliOperationInputs(api: ApiIR, sanitize: boolean, naming?: NamingOverlay): CliOperationInput[] {
  const ids = methodIds(api, "js", sanitize, naming);
  const aliasesMap = resourceAliasMaps(api, "js", sanitize, ids, naming);
  // Pager members mirror the TS SDK namespace members, so the CLI walks pages with the SDK's own pager.
  const pagers = new Map<Operation, { namespace: string; member: string }>();
  const streams = new Map<Operation, { namespace: string; member: string }>();
  for (const [ns, rows] of groupSurfaceEntries(api, "js", naming)) {
    const lists = rows.filter(({ op }) => isPageable(op, api.schemas));
    const used = new Set<string>();
    for (const list of lists) {
      const member = uniqueIdent(nsPagerName("js", aliasName(aliasesMap, list.resource, list.op), lists.length === 1), used);
      pagers.set(list.op, { namespace: jsIdent(ns), member });
    }
    // Same names as the namespace's `iterate` members, so the CLI prints events as they arrive.
    const streamRows = rows.filter(({ op }) => op.stream);
    for (const row of streamRows) {
      const alias = aliasName(aliasesMap, row.resource, row.op);
      streams.set(row.op, { namespace: jsIdent(ns), member: streamRows.length === 1 ? "iterate" : `${alias}Iterate` });
    }
  }
  return api.resources.flatMap((resource) =>
    resource.operations.map((op): CliOperationInput => {
      const pager = pagers.get(op);
      const stream = streams.get(op);
      let example: Record<string, unknown> | undefined;
      try {
        example = op.body && asObject(op.body, api.schemas) ? exampleBody(op, api.schemas) : undefined;
      } catch {
        example = undefined;
      }
      return {
        op,
        resource: surfaceNs(op, "js", naming, resource.name),
        method: aliasName(aliasesMap, resource, op),
        singular: resource.singular,
        seeds: Object.fromEntries(op.pathParams.map((param) => [param.name, seedArg(api, resource, param)])),
        ...(example ? { exampleBody: example } : {}),
        pageable: Boolean(pager),
        binaryBody: Boolean(op.body && op.bodyEncoding === "multipart" && schemaContainsBinary(op.body, api.schemas)),
        sdkMethod: methodId(op, "js", sanitize, ids, resource.name),
        ...(pager ? { pager } : {}),
        ...(stream ? { stream } : {}),
      };
    }),
  );
}

export function generateCli(api: ApiIR, sanitize: boolean, naming?: NamingOverlay, bin?: string, version?: string): { cliTs: string; reference: string } {
  const emitted = emitCli({
    api,
    bin: bin ?? packageNames(api).npmBin,
    version: version ?? kitVersion(api),
    operations: cliOperationInputs(api, sanitize, naming),
    className: clientClassName(api),
    source: kitSourceName(api),
  });
  return { cliTs: emitted.cliTs, reference: emitted.reference };
}
