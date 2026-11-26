/**
 * Emit the customer CLI (`cli.ts`) and its reference page (`CLI.md`) from the command table.
 *
 * The emitted program is three parts: the command table as data, one SDK call
 * per command, and the shared runtime. Nothing in the runtime is per-command,
 * so a reviewer reads the data to know what the CLI does.
 */
import { buildCliModel, pathParamsInPathOrder, shellWord, type CliCommand, type CliModel, type CliModelInput, type CliOperationInput } from "./model.js";
import { CLI_RUNTIME } from "./runtime.js";
import { nativeNewClient, tsCallExpression, type TsCallSources } from "../emit/ts/calls.js";
import { paramsObjectDeclaration } from "../wirekit/params.js";

export interface CliEmitInput extends CliModelInput {
  /** The generated SDK client class. */
  className: string;
  /** The command of the golden path's first operation (`<group> <command>`): CLI.md's first example. */
  quickstart?: string;
  /** File name of the spec the kit came from, for the header comment. */
  source: string;
  /** The SDK is the native TypeScript client (design-pr6): newClient maps the CLI's init to its options. */
  native?: boolean;
}

export interface CliEmitResult {
  model: CliModel;
  cliTs: string;
  reference: string;
}

function callArgs(row: CliOperationInput): string {
  const { op } = row;
  // input.path holds the CLI's positionals in path order; the SDK takes them in declared order.
  const cliOrder = pathParamsInPathOrder(op);
  const args = op.pathParams.map((param) => `input.path[${cliOrder.indexOf(param)}] as never`);
  if (op.body) args.push("input.body as never");
  if (op.queryParams.length) args.push("input.query as never");
  if (op.headerParams.length) args.push("input.headers as never");
  if (op.cookieParams.length) args.push("input.cookies as never");
  args.push("input.opts");
  return args.join(", ");
}

/** Where the CLI's CallInput holds each part of the call, for the native method's binding. */
function nativeSources(row: CliOperationInput): TsCallSources {
  const { op } = row;
  const cliOrder = pathParamsInPathOrder(op);
  return {
    path: (wire) => `input.path[${cliOrder.findIndex((param) => param.name === wire)}]`,
    ...(op.queryParams.length ? { query: "input.query" } : {}),
    ...(op.headerParams.length ? { headers: "input.headers" } : {}),
    ...(op.cookieParams.length ? { cookies: "input.cookies" } : {}),
    ...(op.body ? { body: "input.body" } : {}),
    options: "input.opts",
  };
}

/** The CALLS entry: one SDK call; a native list answers with its first page's body, what the API sent. */
function callExpression(row: CliOperationInput): string {
  if (!row.ts) return `client.${row.sdkMethod}(${callArgs(row)})`;
  const call = tsCallExpression("client", row.ts.binding, nativeSources(row));
  if (row.ts.entry === "list") return `${call}.then((page: { body: unknown }) => page.body)`;
  // An event stream answers --json with every event once the stream ends.
  if (row.ts.entry === "stream") return `(async () => { const events: unknown[] = []; for await (const event of (await ${call}) as AsyncIterable<unknown>) events.push(event); return events; })()`;
  return call;
}

/** The PAGERS entry: a native list is its own pager (iterate it for every item). */
function pagerExpression(row: CliOperationInput): string {
  if (!row.ts) return `client[${JSON.stringify(row.pager!.namespace)}][${JSON.stringify(row.pager!.member)}](${pagerArgs(row)})`;
  return tsCallExpression("client", row.ts.binding, nativeSources(row));
}

/** The STREAMS entry: the events of a native stream method, or of a dual-mode method called with its flag on. */
function streamExpression(row: CliOperationInput): string {
  if (!row.ts) return `client[${JSON.stringify(row.stream!.namespace)}][${JSON.stringify(row.stream!.member)}](${callArgs(row)})`;
  const sources = nativeSources(row);
  const call = tsCallExpression("client", row.ts.binding, row.ts.streamFlag ? { ...sources, extra: { [row.ts.streamFlag]: "true" } } : sources);
  return `(async function* () { yield* (await ${call}) as AsyncIterable<unknown>; })()`;
}

function pagerArgs(row: CliOperationInput): string {
  const { op } = row;
  const args: string[] = [];
  if (op.pagination?.location === "body") args.push("input.body as never");
  if (op.queryParams.length) args.push("input.query as never");
  args.push("input.opts");
  return args.join(", ");
}

/**
 * Commands per typed chunk. TypeScript reduces an array literal's element types to their union and gives up
 * (TS2590) past about a million subtype comparisons, which Cloudflare's 3,700 commands pass; a typed chunk of
 * at most this many keeps every array below that.
 */
const SPEC_CHUNK = 1000;
const CHUNK_NAME = "SPEC_COMMANDS_";

function specRows(commands: readonly CliModel["commands"][number][]): string {
  // aliasOf is the emitter's own bookkeeping (which call an alias row runs); the runtime's command type has no such field.
  return commands.map(({ aliasOf: _aliasOf, ...command }) => `    ${JSON.stringify(command)}`).join(",\n");
}

/** The SPEC declaration, preceded by typed command chunks when the table is larger than one chunk. */
function specDeclaration(model: CliModel): string {
  const { commands, ...rest } = model;
  const head = JSON.stringify(rest, null, 2).replace(/\n}$/, "");
  if (commands.length <= SPEC_CHUNK) return `const SPEC: CliSpec = ${head},\n  "commands": [\n${specRows(commands)}\n  ]\n};`;
  const chunks: string[] = [];
  for (let start = 0; start < commands.length; start += SPEC_CHUNK) {
    chunks.push(`const ${CHUNK_NAME}${chunks.length}: CliCommand[] = [\n${specRows(commands.slice(start, start + SPEC_CHUNK))}\n];`);
  }
  const spread = chunks.map((_, index) => `...${CHUNK_NAME}${index}`).join(", ");
  return `${chunks.join("\n\n")}\n\nconst SPEC: CliSpec = ${head},\n  "commands": [${spread}]\n};`;
}

export function emitCli(input: CliEmitInput): CliEmitResult {
  const model = buildCliModel(input);
  const own = input.operations.map((row, index) => ({ row, command: model.commands[index] as CliCommand }));
  // A deprecated alias row runs the call of the command it names.
  const rows = [...own, ...model.commands.flatMap((command) => {
    const original = command.aliasOf ? own.find((entry) => entry.command.key === command.aliasOf) : undefined;
    return original ? [{ row: original.row, command }] : [];
  })];
  const calls = rows
    .map(({ row, command }) => `  ${JSON.stringify(command.key)}: (client, input) => ${callExpression(row)},`)
    .join("\n");
  const pagers = rows
    .filter(({ row, command }) => (row.ts ? row.ts.entry === "list" : row.pager) && command.pager)
    .map(({ row, command }) => `  ${JSON.stringify(command.key)}: (client, input) => ${pagerExpression(row)},`)
    .join("\n");
  const streams = rows
    .filter(({ row, command }) => (row.ts ? row.ts.entry === "stream" || row.ts.entry === "callOrStream" : row.stream) && command.output === "stream")
    .map(({ row, command }) => `  ${JSON.stringify(command.key)}: (client, input) => ${streamExpression(row)},`)
    .join("\n");
  // A native call with a params slot builds its params object through the one params rule, declared once here.
  const usesParams = rows.some(({ row }) => row.ts?.binding.args.some((slot) => slot.slot === "params"));
  const cliTs = `#!/usr/bin/env node
// ${model.title} CLI, generated from ${input.source}. Do not edit by hand: change the spec and regenerate.
// SPEC is the command table: parsing, validation, help, completion, and the schema dump all read it.
import * as cliFs from "node:fs";
import * as cliOs from "node:os";
import * as cliPath from "node:path";
import * as cliUrl from "node:url";
import { ${input.className} } from "./sdk.ts";

${specDeclaration(model)}

${input.native ? nativeNewClient(input.className, "ClientInit") : `function newClient(init: ClientInit): ${input.className} {
  return new ${input.className}(init);
}`}
${usesParams ? `\n${paramsObjectDeclaration()}\n` : ""}

/** One SDK call per command. buildInput checked every value against SPEC first, so the casts only bridge types. */
const CALLS: Record<string, (client: ${input.className}, input: CallInput) => Promise<unknown>> = {
${calls}
};

/** Pagers for lists the SDK can walk. --limit and --all use these; a plain list call is one page, exactly what the SDK returns. */
const PAGERS: Record<string, (client: ${input.className}, input: CallInput) => AsyncIterable<unknown>> = {
${pagers}
};

/** Live event iterators for server-sent event streams. Every mode but an explicit --json prints each event as it arrives. */
const STREAMS: Record<string, (client: ${input.className}, input: CallInput) => AsyncIterable<unknown>> = {
${streams}
};
${CLI_RUNTIME}`;
  return { model, cliTs, reference: emitCliReference(model, input.quickstart) };
}

function flagLine(option: CliCommand["options"][number]): string {
  const type = option.enum?.length ? option.enum.map((value) => `\`${value}\``).join(", ") : option.type;
  const notes = [type, option.array ? "repeatable" : "", option.required ? "required" : "", option.in === "query" || option.in === "path" ? "" : option.in, option.default !== undefined ? `default \`${String(option.default)}\`` : ""].filter(Boolean).join(", ");
  return `| \`${option.positional ? `<${option.flag}>` : `--${option.flag}`}\` | ${notes} | ${(option.description ?? "").replace(/\|/g, "\\|")} |`;
}

/** The CLI reference page. Generated from the same table as --help, so the two cannot disagree. */
export function emitCliReference(model: CliModel, quickstart?: string): string {
  const bin = model.bin;
  // The golden path's first operation (design-pr3 4.14), else the first list that takes no path argument.
  const quickstartRow = quickstart ? model.commands.find((command) => command.key === quickstart) : undefined;
  const first = quickstartRow ?? model.commands.find((command) => command.output === "list" && !command.options.some((option) => option.positional)) ?? model.commands[0];
  const get = model.commands.find((command) => command.kind === "get" && command.options.some((option) => option.positional));
  const write = model.commands.find((command) => command.body?.fields && command.method === "POST");
  const lines: string[] = [
    `# ${model.title} CLI`,
    "",
    `\`${bin}\` is the command line for the ${model.title} API${model.apiVersion ? ` (version ${model.apiVersion})` : ""}. It ships in this package and runs on Node 22 or later with no other install step.`,
    "",
    "```sh",
    `npx ${bin} --help`,
    `npm install -g <this package> && ${bin} --version`,
    "```",
    "",
    "## Log in",
    "",
  ];
  if (model.auth === "none") {
    lines.push("This API declares no authentication.", "");
  } else {
    lines.push(
      "```sh",
      `export ${model.env.apiKey}=...            # wins over a stored key`,
      `printf %s "$KEY" | ${bin} auth login --with-token   # stores it, mode 600`,
      `${bin} auth status`,
      "```",
      "",
      `Keys are read from \`${model.env.apiKey}\`, then from the profile file written by \`${bin} auth login\` (\`$XDG_CONFIG_HOME/${bin}/config.json\`, owner-only). Keys are never accepted as flags, because flags end up in shell history and \`ps\`. Use \`--profile <name>\` or \`${model.env.profile}\` to keep several keys apart.`,
      "",
    );
  }
  lines.push("## First commands", "", "```sh");
  if (first) lines.push(`${bin} ${first.examples[0] ?? first.key}`);
  if (get) lines.push(`${bin} ${get.examples[0] ?? get.key}`);
  if (write) lines.push(`${bin} ${write.examples[0] ?? write.key}`);
  if (first) lines.push(`${bin} ${first.key} --json | jq '.'`);
  lines.push("```", "");
  lines.push(
    "## Output",
    "",
    "- On a terminal: tables for lists, key and value lines for one record.",
    "- When piped, or with `--json`: one JSON document, byte-for-byte what the SDK returns.",
    "- `--jsonl`: one JSON value per line. Lists print one row per line as pages arrive.",
    "- Event streams print one JSON line per event as it arrives, on a terminal and when piped. `--json` waits for the stream to end and prints one array.",
    "- `--fields id,status`: keep only these fields (dot paths allowed).",
    "- `--limit N` and `--all` on paged lists walk pages for you. JSON output is then `{\"data\": [...], \"complete\": true|false}`.",
    "- Errors go to stderr. In JSON mode an error is one line: `{\"error\", \"reason\", \"exit_code\", \"status\", \"request_id\", \"retryable\", \"hint\", \"next\"}`.",
    "- Color only on a terminal, never with `NO_COLOR`, `TERM=dumb`, or `--no-color`.",
    "",
    "## Exit codes",
    "",
    "| Code | Meaning |",
    "| --- | --- |",
    "| 0 | Success, including an empty list and a dry run. |",
    "| 1 | The API returned an error, timed out, or could not be reached. |",
    "| 2 | Bad input. Nothing was sent. |",
    "| 4 | No credential, or the API answered 401 or 403. |",
    "| 130 | Interrupted. |",
    "",
    "## Environment",
    "",
    "| Variable | Meaning |",
    "| --- | --- |",
    ...(model.auth === "none" ? [] : [`| \`${model.env.apiKey}\` | API key |`]),
    `| \`${model.env.baseUrl}\` | Base URL (default \`${model.baseUrl}\`) |`,
    `| \`${model.env.profile}\` | Profile name |`,
    `| \`${model.env.configDir}\` | Config directory |`,
    `| \`${model.env.debug}\` | \`1\` logs every request and response to stderr, redacted |`,
    "| `NO_COLOR` | Disable color |",
    "",
    "Precedence: flag, environment, profile, spec.",
    "",
    "## Agents and scripts",
    "",
    `- \`${bin} help --json\` prints every command, argument, flag, type, enum, and example as one JSON document.`,
    "- Nothing prompts when stdin is not a terminal, under CI, with `--no-input`, or under a detected coding agent. A destructive command then needs `--yes` and otherwise exits 2.",
    "- `--dry-run` prints the exact request with credentials redacted and sends nothing.",
    "- `--verbose` logs each request and response line to stderr, credentials redacted.",
    "",
    "## Shell completion",
    "",
    "```sh",
    `eval "$(${bin} completion bash)"`,
    `source <(${bin} completion zsh)`,
    `${bin} completion fish | source`,
    "```",
    "",
    "## Commands",
    "",
  );
  for (const resource of model.resources) {
    lines.push(`### ${resource.name}`, "");
    for (const command of model.commands.filter((row) => row.resource === resource.name)) {
      const args = command.options.filter((option) => option.positional).map((option) => `<${option.flag}>`).join(" ");
      lines.push(`#### \`${bin} ${command.key}${args ? ` ${args}` : ""}\``, "", `${command.summary}${command.deprecated ? " (deprecated)" : ""}. \`${command.method} ${command.path}\``, "");
      const flags = command.options;
      if (flags.length) {
        lines.push("| Flag | Type | Description |", "| --- | --- | --- |", ...flags.map(flagLine));
        if (command.pager) lines.push("| `--limit` | integer | Stop after N rows across pages |", "| `--all` | boolean | Fetch every page |");
        if (command.body) lines.push("| `--data` | json | Body as JSON, `@file.json`, or `-` for stdin |");
        lines.push("");
      }
      if (command.examples.length) {
        lines.push("```sh", ...command.examples.map((example) => `${bin} ${example}`), "```", "");
      }
    }
  }
  void shellWord;
  return `${lines.join("\n").trimEnd()}\n`;
}

/** Read the command table back out of a generated `cli.ts`. Undefined when the file is not a kit CLI. */
export function readCliSpec(cliTs: string): CliModel | undefined {
  const match = /\nconst SPEC: CliSpec = (\{[\s\S]*?\n\});\n/.exec(cliTs);
  if (!match?.[1]) return undefined;
  try {
    const spread = /"commands": \[(?:\.\.\.SPEC_COMMANDS_\d+(?:, )?)+\]/.exec(match[1]);
    if (!spread) return JSON.parse(match[1]) as CliModel;
    const model = JSON.parse(`${match[1].slice(0, spread.index)}"commands": []${match[1].slice(spread.index + spread[0].length)}`) as CliModel;
    const commands: CliModel["commands"][number][] = [];
    for (const chunk of cliTs.matchAll(/\nconst SPEC_COMMANDS_\d+: CliCommand\[\] = (\[[\s\S]*?\n\]);\n/g)) {
      commands.push(...(JSON.parse(chunk[1]!) as CliModel["commands"]));
    }
    return { ...model, commands };
  } catch {
    return undefined;
  }
}
