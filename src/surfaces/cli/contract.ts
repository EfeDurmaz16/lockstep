/**
 * The CLI section of the surface contract (design-pr7 4.8, 5.14): every command a script can call, its arguments and
 * flags with their types, its output and safety class, and the CLI's global flags, exit codes, environment and
 * envelopes. Written into the kit as cli-surface.json; PR 8 diffs it between releases.
 *
 * Read from the kit table only, so it says exactly what the kit runtime's CLI does with that table.
 */
import type { CliCommandContract, CliContractSection } from "../../client/manifest.js";
import { environmentRows, EXIT_CODES, GLOBAL_FLAGS } from "../../kit-runtime/cli/help.js";
import type { KitTable, OperationRow, UseRow } from "../../kit-runtime/core/row.js";
import { consentLevel } from "../../kit-runtime/core/safety.js";
import { resolveUse, typeLookup, type TypeLookup } from "../../kit-runtime/core/shapes.js";

/** The fields of a JSON error line on stderr, in order (render.ts renderFailure). */
export const ERROR_ENVELOPE: readonly string[] = Object.freeze(["error", "reason", "cause", "message", "status", "code", "request_id", "retryable", "retry_after", "fields", "next", "sent", "outcome", "rows_fetched", "resume", "idempotency_key", "warnings", "exit_code"]);

/** The type of a flag as one word, and its enum values. */
function typeOf(use: UseRow, types: TypeLookup): { type: string; repeat: boolean; enum?: Array<string | number> } {
  try {
    const { shape } = resolveUse(use, types);
    switch (shape.k) {
      case "scalar":
        return { type: shape.scalar.k === "literal" ? typeof shape.scalar.value : shape.scalar.k, repeat: false };
      case "enum":
        return { type: shape.base, repeat: false, enum: [...shape.values] };
      case "array":
        return { ...typeOf(shape.items, types), repeat: true };
      case "tuple":
        return { type: "array", repeat: false };
      case "object":
      case "map":
        return { type: "object", repeat: false };
      case "union":
        return { type: "union", repeat: false };
      case "alias":
        return typeOf(shape.target, types);
    }
  } catch {
    return { type: "unknown", repeat: false };
  }
}

function outputOf(row: OperationRow): CliCommandContract["output"] {
  if (row.response.kind === "sse" || row.response.kind === "jsonOrSse") return "stream";
  if (row.response.kind === "empty") return "empty";
  if (row.response.kind === "bytes") return "bytes";
  return row.page || row.kind === "list" ? "list" : "object";
}

/** One command of the contract. */
export function cliCommand(row: OperationRow, types: TypeLookup): CliCommandContract {
  const positionals = row.inputs
    .filter((input) => input.position !== undefined)
    .sort((a, b) => a.position! - b.position!)
    .map((input) => ({ field: input.id, name: input.wire }));
  const flags = row.inputs.flatMap((input) => {
    if (input.position !== undefined || !input.flag) return [];
    const kind = typeOf(input.type, types);
    return [{
      field: input.id,
      flag: input.flag,
      type: kind.type,
      required: input.required,
      repeat: kind.repeat,
      ...(kind.enum ? { enum: kind.enum } : {}),
      ...(input.default !== undefined ? { default: input.default as NonNullable<CliCommandContract["flags"][number]["default"]> } : {}),
    }];
  });
  return {
    key: row.key as CliCommandContract["key"],
    path: [...row.cli.path],
    aliases: (row.cli.aliases ?? []).map((alias) => [...alias]),
    positionals,
    flags,
    output: outputOf(row),
    safety: row.safety.class,
    paged: row.page !== undefined,
    deprecated: row.deprecated !== undefined,
  };
}

export function cliContract(table: KitTable): CliContractSection {
  const types = typeLookup(table.types);
  return {
    commands: table.operations.filter((row) => row.cli.path.length).map((row) => cliCommand(row, types)),
    globalFlags: GLOBAL_FLAGS.map((flag) => ({ flag: flag.flag, ...(flag.short ? { short: flag.short } : {}), type: flag.value ? "value" as const : "boolean" as const })),
    exitCodes: EXIT_CODES.map((row) => ({ ...row })),
    // NO_COLOR and the proxy variables are every CLI's, not this API's: the contract records the variables the kit names.
    env: environmentRows(table.identity, table.context).flatMap((row) => (row.purpose === "output" || row.purpose === "network" ? [] : [{ name: row.name, purpose: row.purpose }])),
    envelopes: { list: ["data", "next"] as const, error: ERROR_ENVELOPE },
  };
}

/**
 * cli-surface.json: the section with the CLI's name and, per command, the confirmation a gated one needs and the
 * tested example lines leaf help prints.
 */
export function cliSurfaceFile(table: KitTable, section: CliContractSection = cliContract(table), examples: ReadonlyMap<string, readonly string[]> = new Map()): string {
  // The consent each command needs, by the core's rule (the gate every call goes through).
  const confirm = new Map(table.operations.map((row) => [row.key, consentLevel(row)] as const));
  const body = {
    schema: "lockstep.cli-surface/1",
    bin: table.identity.bins.cli,
    version: table.identity.version,
    ...section,
    commands: section.commands.map((command) => {
      const level = confirm.get(command.key);
      const needs = level === "none" ? undefined : level;
      const lines = examples.get(command.key);
      return { ...command, ...(needs ? { confirm: needs } : {}), ...(lines?.length ? { examples: [...lines] } : {}) };
    }),
  };
  return `${JSON.stringify(body, null, 2)}\n`;
}
