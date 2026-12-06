/**
 * The kit CLI under a coding agent (design-pr7 4.6, 5.6 Agent mode): who is running it, a command's input and output
 * as JSON Schema with the wire mapping (`schema`), and a search over the commands (`search`). Under an agent nothing
 * prompts, output is JSON by default, and a usage error also prints the command's full help.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { JSON_SCHEMA_DIALECT, schemaWriter, toJsonSchema, type JsonSchema } from "../core/json-schema.js";
import type { OperationRow, TableSource } from "../core/row.js";
import { isGated } from "../core/safety.js";
import { untrusted } from "../core/sanitize.js";
import type { TypeLookup } from "../core/shapes.js";

/** Environment variables that say a coding agent runs the command, checked in order. AI_AGENT carries the name. */
const AGENT_ENV: ReadonlyArray<readonly [string, string]> = [
  ["AI_AGENT", ""],
  ["CLAUDECODE", "claude-code"],
  ["CURSOR_AGENT", "cursor"],
  ["GEMINI_CLI", "gemini-cli"],
  ["CODEX_SANDBOX", "codex"],
];

/** The detected agent's name, or undefined. A variable set to "" or "0" does not count. */
export function detectAgent(env: Readonly<Record<string, string | undefined>>): string | undefined {
  for (const [name, label] of AGENT_ENV) {
    const value = env[name];
    if (value === undefined || value === "" || value === "0" || value.toLowerCase() === "false") continue;
    const named = label || value;
    return /^[A-Za-z0-9._-]{1,40}$/.test(named) ? named : "agent";
  }
  return undefined;
}

function schemaOf(use: Parameters<typeof toJsonSchema>[0], types: TypeLookup, direction: "request" | "response"): JsonSchema {
  try {
    return toJsonSchema(use, types, { direction, form: "full" }).schema;
  } catch {
    return {};
  }
}

/** A command's input and output as JSON Schema, and how each input is written on the command line and on the wire. */
export function schemaCommand(bin: string, row: OperationRow, types: TypeLookup): Record<string, unknown> {
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];
  const writer = schemaWriter(types, "request", "full");
  const inputs = row.inputs.map((input) => {
    const name = input.position !== undefined ? input.wire : (input.flag ?? `--${input.wire}`).replace(/^--/, "");
    let schema: JsonSchema;
    try {
      schema = writer.use(input.type);
    } catch {
      schema = {};
    }
    properties[name] = { ...schema, ...(input.doc ? { description: untrusted(input.doc, "model", { maxChars: 300 }) } : {}) };
    if (input.required && !input.context) required.push(name);
    return {
      name,
      ...(input.position !== undefined ? { position: input.position } : { flag: input.flag ?? `--${input.wire}` }),
      in: input.in,
      wire: input.wire,
      required: input.required,
      ...(input.context ? { context: input.context } : {}),
    };
  });
  return {
    command: [bin, ...row.cli.path].join(" "),
    operation: row.key,
    method: row.method.toUpperCase(),
    path: row.path,
    safety: row.safety.class,
    ...(isGated(row) ? { confirm: "--yes" } : {}),
    paged: row.page !== undefined,
    input: (() => {
      const defs = writer.defs();
      return { $schema: JSON_SCHEMA_DIALECT, type: "object", properties, ...(required.length ? { required } : {}), ...(Object.keys(defs).length ? { $defs: defs } : {}) };
    })(),
    ...(row.body ? { body: { flag: "--data", schema: schemaOf(row.body.type, types, "request") } } : {}),
    inputs,
    output: row.response.type ? schemaOf(row.page && row.response.item ? row.response.item : row.response.type, types, "response") : {},
    ...(row.page ? { envelope: { data: "array of output", next: "string or null: pass it to --next" } } : {}),
  };
}

/** Commands whose path, operation or summary contain the words of `query`, best first. */
export async function searchCommands(table: Pick<TableSource, "all">, query: string, limit: number): Promise<Array<{ path: string[]; summary?: string; score: number }>> {
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (!words.length) return [];
  const out: Array<{ path: string[]; summary?: string; score: number }> = [];
  for await (const row of table.all()) {
    if (!row.cli.path.length) continue;
    const path = row.cli.path.join(" ").toLowerCase();
    const summary = (row.prose.summary ?? "").toLowerCase();
    let score = 0;
    for (const word of words) {
      if (row.cli.path.some((part) => part === word)) score += 3;
      else if (path.includes(word)) score += 2;
      if (summary.includes(word) || row.key.toLowerCase().includes(word)) score += 1;
    }
    if (score > 0) out.push({ path: [...row.cli.path], ...(row.prose.summary ? { summary: untrusted(row.prose.summary, "terminal", { maxChars: 120 }) } : {}), score });
  }
  out.sort((a, b) => b.score - a.score || a.path.length - b.path.length || (a.path.join(" ") < b.path.join(" ") ? -1 : 1));
  return out.slice(0, limit);
}
