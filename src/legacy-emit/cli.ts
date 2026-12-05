import type { ApiIR, Operation } from "../ir.js";
import { jsIdent } from "../ident.js";
import { asObject } from "../schema.js";
import { exampleBody } from "./reference-values.js";
import { emitCli } from "../cli-kit/emit.js";
import type { CliEnvNames, CliOperationInput } from "../cli-kit/model.js";
import type { KitIdentity } from "../client/model.js";
import type { EmittedSymbols } from "../client/bind.js";
import { tsBindingOf } from "../emit/ts/calls.js";
import { schemaContainsBinary, seedArg } from "./shared.js";
import { groupSurfaceEntries, kitSourceName } from "./shared.js";
import { adapterCli, legacyKeyOf, legacyMember, legacyPageable, legacyPager, legacyRawId, type LegacyNames } from "./adapter.js";

/** The env names the generated CLI reads: the identity's one credential and base URL names, then the CLI's own. */
export function cliEnvOf(identity: KitIdentity): CliEnvNames {
  return { apiKey: identity.credentialEnv, baseUrl: identity.baseUrlEnv, profile: identity.cliEnv.profile, configDir: identity.cliEnv.configDir, debug: identity.cliEnv.debug };
}

/** The CLI command of the golden path's first operation, `<group> <command>`. */
function quickstartCommand(planned: LegacyNames): string | undefined {
  const first = planned.model.goldenPath[0];
  const cli = first ? planned.model.operations.get(first)?.names.cli : undefined;
  return cli ? cli.path.join(" ") : undefined;
}

/** The native TypeScript method of an operation (design-pr6), when the TypeScript target keeps it. */
export function nativeTsOf(planned: LegacyNames, op: Operation): Pick<CliOperationInput, "ts"> {
  const contract = planned.model.operations.get(legacyKeyOf(planned, op));
  if (!contract?.names.ts) return {};
  const response = contract.response;
  const entry = contract.page ? "list" : response.kind === "sse" ? "stream" : response.kind === "jsonOrSse" ? "callOrStream" : "call";
  return { ts: { binding: tsBindingOf(contract), entry, ...(response.kind === "jsonOrSse" ? { streamFlag: response.flag.name } : {}) } };
}

/** Everything the CLI emitter needs per operation that the IR alone does not carry. */
export function cliOperationInputs(api: ApiIR, planned: LegacyNames): CliOperationInput[] {
  // Pager members mirror the TS SDK namespace members, so the CLI walks pages with the SDK's own pager.
  const pagers = new Map<Operation, { namespace: string; member: string }>();
  const streams = new Map<Operation, { namespace: string; member: string }>();
  for (const [ns, rows] of groupSurfaceEntries(planned, api, "ts")) {
    for (const list of rows.filter(({ op }) => legacyPageable(planned, op))) {
      const member = legacyPager(planned, list.op, "ts");
      if (!member) throw new Error(`surface plan has no namespace pager for ${list.op.method.toUpperCase()} ${list.op.path}`);
      pagers.set(list.op, { namespace: jsIdent(ns), member });
    }
    // Same names as the namespace's `iterate` members, so the CLI prints events as they arrive.
    const streamRows = rows.filter(({ op }) => op.stream);
    for (const row of streamRows) {
      const alias = legacyMember(planned, row.op, "ts").method;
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
      const member = legacyMember(planned, op, "ts");
      const cli = adapterCli(planned.model, legacyKeyOf(planned, op));
      const cliAliases = (planned.model.operations.get(legacyKeyOf(planned, op))?.names.cli?.aliases ?? [])
        .flatMap((path) => (path.length === 2 ? [{ group: path[0]!, command: path[1]! }] : []));
      return {
        op,
        resource: member.namespace,
        method: member.method,
        cli: { group: cli.group, command: cli.command },
        ...(cliAliases.length ? { cliAliases } : {}),
        singular: resource.singular,
        seeds: Object.fromEntries(op.pathParams.map((param) => [param.name, seedArg(api, resource, param)])),
        ...(example ? { exampleBody: example } : {}),
        pageable: Boolean(pager),
        binaryBody: Boolean(op.body && op.bodyEncoding === "multipart" && schemaContainsBinary(op.body, api.schemas)),
        sdkMethod: legacyRawId(planned, op, "ts"),
        ...nativeTsOf(planned, op),
        ...(pager ? { pager } : {}),
        ...(stream ? { stream } : {}),
      };
    }),
  );
}

export function generateCli(api: ApiIR, planned: LegacyNames, bin?: string, version?: string, collected?: EmittedSymbols[]): { cliTs: string; reference: string } {
  const operations = cliOperationInputs(api, planned);
  const emitted = emitCli({
    api,
    bin: bin ?? planned.model.identity.bins.cli,
    version: version ?? planned.model.identity.version,
    env: cliEnvOf(planned.model.identity),
    operations,
    className: planned.model.identity.clientClass.ts,
    source: kitSourceName(api),
    native: true,
    ...(quickstartCommand(planned) ? { quickstart: quickstartCommand(planned) } : {}),
  });
  // The command table the binary dispatches on, for bind: one command per operation, `--all` beside a paged list.
  const byCommand = new Map<string, (typeof operations)[number]>(operations.map((row) => [`${row.cli.group} ${row.cli.command}`, row] as const));
  collected?.push({
    target: "cli",
    operations: emitted.model.commands.flatMap((command) => {
      const row = byCommand.get(command.key);
      if (!row) return [];
      return [{ key: legacyKeyOf(planned, row.op), path: [command.resource, command.name], ...(command.pager ? { pager: [command.resource, command.name, "--all"] } : {}) }];
    }),
  });
  return { cliTs: emitted.cliTs, reference: emitted.reference };
}
