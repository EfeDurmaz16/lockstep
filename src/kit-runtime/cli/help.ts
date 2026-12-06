/**
 * Help text and exit codes of the kit CLI (design-pr7 4.6, 5.6): root, group and leaf help, `help exit-codes`,
 * `help environment`. Everything printed from the table goes through untrusted("terminal") first: a summary or a
 * description is text from the spec, and a spec can carry escape sequences.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import type { FailureReason } from "../core/result.js";
import type { IdentityRow, InputRow, OpKey, OperationRow, TableSource } from "../core/row.js";
import { consentLevel, isGated, typedExpectation } from "../core/safety.js";
import { untrusted } from "../core/sanitize.js";
import { describeUse, resolveUse, type TypeLookup } from "../core/shapes.js";
import type { CliNode, GroupNode } from "./tree.js";

export const EXIT = Object.freeze({ ok: 0, failure: 1, usage: 2, auth: 4, interrupted: 130, terminated: 143 } as const);

/** The exit code of a failure reason (design-pr7 5.6). */
export function exitCodeFor(reason: FailureReason): number {
  switch (reason) {
    case "usage":
    case "validation":
    case "context_missing":
    case "confirmation_required":
    case "approval_required":
    case "approval_declined":
    case "config_invalid":
      return EXIT.usage;
    case "auth_missing":
    case "auth_rejected":
    case "forbidden":
      return EXIT.auth;
    case "interrupted":
      return EXIT.interrupted;
    default:
      return EXIT.failure;
  }
}

export const EXIT_CODES: ReadonlyArray<{ code: number; name: string; meaning: string }> = Object.freeze([
  { code: EXIT.ok, name: "ok", meaning: "the command succeeded" },
  { code: EXIT.failure, name: "failure", meaning: "the API answered with an error, or the network or the time budget failed" },
  { code: EXIT.usage, name: "usage", meaning: "a usage, validation, context or confirmation problem; nothing was sent" },
  { code: EXIT.auth, name: "auth", meaning: "no credential, or the API answered 401 or 403" },
  { code: EXIT.interrupted, name: "interrupted", meaning: "interrupted with Ctrl+C" },
  { code: EXIT.terminated, name: "terminated", meaning: "ended by SIGTERM" },
]);

/** The global flags, in help order: flag, short, takes a value, what it does. */
export const GLOBAL_FLAGS: ReadonlyArray<{ flag: string; short?: string; value?: string; doc: string }> = Object.freeze([
  { flag: "--help", short: "-h", doc: "show help; with --all, every command and flag" },
  { flag: "--version", doc: "print the version" },
  { flag: "--json", doc: "print the result as JSON ({data, next} for lists)" },
  { flag: "--jsonl", doc: "print one JSON value per line" },
  { flag: "--raw", doc: "print the API's own response body" },
  { flag: "--fields", value: "a,b", doc: "keep only these fields" },
  { flag: "--limit", value: "n", doc: "rows a list returns (default 30)" },
  { flag: "--all", doc: "every row of a list, bounded by --max-all" },
  { flag: "--max-all", value: "n", doc: "the bound of --all (default 10000)" },
  { flag: "--page-size", value: "n", doc: "rows asked for per request" },
  { flag: "--next", value: "token", doc: "resume a list where the last one stopped" },
  { flag: "--yes", short: "-y", doc: "confirm an operation that moves money or deletes; --yes=<text> also gives the text a delete of a whole collection asks to be typed" },
  { flag: "--dry-run", doc: "print the request and send nothing" },
  { flag: "--no-input", doc: "never prompt" },
  { flag: "--debug", doc: "print request details on stderr" },
  { flag: "--quiet", short: "-q", doc: "print no warnings" },
  { flag: "--no-color", doc: "no color" },
  { flag: "--base-url", value: "url", doc: "send requests to this base URL" },
  { flag: "--profile", value: "name", doc: "use this stored profile" },
  { flag: "--timeout", value: "seconds", doc: "seconds the whole command may take, retries included (default 60)" },
  { flag: "--max-retries", value: "n", doc: "retries of a read, or of a write with an idempotency key (default 2)" },
  { flag: "--idempotency-key", value: "key", doc: "the key a write carries" },
  { flag: "--data", value: "json", doc: "the whole request body: JSON, @file or - for stdin" },
  { flag: "--token-stdin", doc: "read the credential from one line of stdin" },
]);

const pad = (text: string, width: number): string => (text.length >= width ? `${text}  ` : text.padEnd(width));
const clean = (text: string | undefined, max = 200): string => (text ? untrusted(text, "terminal", { maxChars: max }) : "");
const firstSentence = (text: string | undefined): string => {
  const one = clean(text, 400);
  const end = one.search(/\.(\s|$)/);
  return (end > 0 ? one.slice(0, end) : one).slice(0, 80);
};

/** Root help: what the CLI is, its groups (names only, so the text stays small on a large API) and its own commands. */
export function rootHelp(identity: IdentityRow, root: GroupNode): string {
  const bin = identity.bins.cli;
  const lines = [`${bin} ${identity.version}: the ${clean(identity.product, 80)} API from the command line.`, "", `Usage: ${bin} <group> ... <command> [arguments] [flags]`, ""];
  const groups = root.children.filter((node) => !node.hidden);
  const named = groups.map((node) => (node.kind === "group" ? `${node.name} (${node.count})` : node.name));
  lines.push("Groups and commands:");
  // Several names per line keeps a large API's root help under 4 KB.
  let line = " ";
  for (const name of named) {
    if (line.length + name.length + 2 > 78) {
      lines.push(line.trimEnd());
      line = " ";
    }
    line += ` ${name}`;
  }
  if (line.trim()) lines.push(line.trimEnd());
  lines.push(
    "",
    "Also:",
    `  auth login|status|logout   store, check or remove the credential (${identity.credentialEnv} wins over a stored one)`,
    "  context show|set|clear     values that fill the same argument on every command",
    "  search <words>             find a command",
    "  schema <command>           the command's input and output as JSON Schema",
    "  completion <shell>         a completion script for bash, zsh, fish or powershell",
    "  help exit-codes            what each exit code means",
    "  help environment           the environment variables the CLI reads",
    "",
    `Run ${bin} <group> --help for a group's commands and ${bin} --help --all for every flag.`,
  );
  return `${lines.join("\n")}\n`;
}

/** Group help: the group's subgroups and commands, deprecated ones only under --all. */
export async function groupHelp(identity: IdentityRow, node: GroupNode, table: TableSource, options: { all: boolean }): Promise<string> {
  const bin = identity.bins.cli;
  const path = node.path.join(" ");
  const lines = [`Usage: ${bin} ${path} <command> [arguments] [flags]`, ""];
  const groups = node.children.filter((child): child is GroupNode => child.kind === "group" && !child.hidden);
  if (groups.length) {
    lines.push("Groups:");
    for (const child of groups) lines.push(`  ${pad(child.name, 26)} ${child.count} command${child.count === 1 ? "" : "s"}`);
    lines.push("");
  }
  const leaves = node.children.filter((child): child is Extract<CliNode, { kind: "leaf" }> => child.kind === "leaf");
  const shown: string[] = [];
  for (const leaf of leaves) {
    const row = await table.operation(leaf.op);
    if (!row || ((row.deprecated || row.cli.hidden) && !options.all)) continue;
    const marks = [row.deprecated ? "deprecated" : "", isGated(row) ? "needs --yes" : ""].filter(Boolean);
    shown.push(`  ${pad(leaf.name, 26)} ${firstSentence(row.prose.summary ?? row.prose.description) || row.key}${marks.length ? ` (${marks.join(", ")})` : ""}`);
  }
  if (shown.length) lines.push("Commands:", ...shown, "");
  lines.push(`Run ${bin} ${path} <command> --help for its arguments.`);
  return `${lines.join("\n")}\n`;
}

/** How one input is written on the command line. */
function inputUsage(input: InputRow): string {
  if (input.position !== undefined) return `<${input.wire}>`;
  return input.flag ?? `--${input.wire}`;
}

/**
 * The type of an input as help shows it: an enum as `enum: a|b|c` so each value can be copied, else the core's
 * description of the type.
 */
export function inputType(input: InputRow, types: TypeLookup): string {
  try {
    const { shape, nullable } = resolveUse(input.type, types);
    if (shape.k === "enum" && !shape.open) {
      const values = shape.values.slice(0, 12).map((value) => untrusted(String(value), "terminal", { maxChars: 40 }));
      return `enum: ${values.join("|")}${shape.values.length > 12 ? `|... (${shape.values.length} values)` : ""}${nullable ? " or null" : ""}`;
    }
    return untrusted(describeUse(input.type, types), "terminal", { maxChars: 60 });
  } catch {
    return "value";
  }
}

/** Leaf help: usage, arguments, flags with their types, what it returns, safety, paging and up to three examples. */
export function leafHelp(identity: IdentityRow, row: OperationRow, types: TypeLookup, options: { all: boolean; context?: ReadonlyMap<string, string>; examples?: readonly string[] }): string {
  const bin = identity.bins.cli;
  const path = row.cli.path.join(" ");
  const positionals = row.inputs.filter((input) => input.position !== undefined).sort((a, b) => a.position! - b.position!);
  const flags = row.inputs.filter((input) => input.position === undefined && input.flag);
  const body = row.body && row.inputs.some((input) => input.in === "body") ? " [--data <json>]" : "";
  const lines: string[] = [];
  const summary = clean(row.prose.summary, 300);
  if (summary) lines.push(summary, "");
  lines.push(`Usage: ${bin} ${path}${positionals.map((input) => ` ${inputUsage(input)}`).join("")}${flags.some((input) => input.required) ? " <flags>" : " [flags]"}${body}`, "");
  if (row.deprecated) lines.push(`Deprecated${row.deprecated.message ? `: ${clean(row.deprecated.message)}` : "."}`, "");
  if (options.all || !summary) {
    const description = clean(row.prose.description, 1200);
    if (description && description !== summary) lines.push(description, "");
  }
  const typeOf = (input: InputRow): string => inputType(input, types);
  if (positionals.length) {
    lines.push("Arguments:");
    for (const input of positionals) lines.push(`  ${pad(`<${input.wire}>`, 26)} ${typeOf(input)}${input.doc ? `  ${firstSentence(input.doc)}` : ""}`);
    lines.push("");
  }
  if (flags.length) {
    lines.push("Flags:");
    for (const input of flags) {
      const notes = [input.required ? "required" : "", input.context ? `or context ${input.context}` : "", input.deprecated !== undefined ? "deprecated" : ""].filter(Boolean);
      lines.push(`  ${pad(input.flag!, 26)} ${typeOf(input)}${notes.length ? ` (${notes.join(", ")})` : ""}${input.doc ? `  ${firstSentence(input.doc)}` : ""}`);
    }
    lines.push("");
  }
  if (body) lines.push(`  ${pad("--data", 26)} the whole body as JSON, @file or - for stdin; a field flag overrides one field of it`, "");
  const facts: string[] = [];
  if (row.page) facts.push(`A list: --limit, --all, --page-size and --next page through it${row.page.kind === "page" ? " (page-numbered)" : ""}.`);
  if (isGated(row)) {
    const what = row.safety.class === "money" ? "Moves money" : row.safety.class === "destructive" ? "Deletes or ends something" : "Asks for confirmation";
    facts.push(`${what}: pass ${consentLevel(row) === "typed" ? `--yes=${typedExpectation(row)} (or --yes and type ${typedExpectation(row)} at the prompt)` : "--yes"} to send it; --dry-run shows the request.`);
  }
  if (row.response.kind === "sse" || row.response.kind === "jsonOrSse") facts.push("Streams events, one JSON value per line.");
  if (row.response.kind === "bytes") facts.push("Writes the response bytes to stdout.");
  if (facts.length) lines.push(...facts, "");
  // Examples are the kit's tested catalog lines (cli-surface.json), so each one parses.
  const examples = (options.examples ?? []).filter((line) => line.startsWith(`${bin} `)).slice(0, 3);
  if (examples.length) lines.push("Examples:", ...examples.map((line) => `  $ ${untrusted(line, "terminal", { maxChars: 400 })}`), "");
  lines.push(`Global flags: ${GLOBAL_FLAGS.map((flag) => flag.flag).join(" ")}`, `Run ${bin} help flags for what each global flag does.`);
  return `${lines.join("\n")}\n`;
}

/**
 * Help for a builtin command (`auth --help`, `auth login --help`, `help auth`): what it does and its usage lines.
 * Printing it runs nothing, so `auth login --help` never reads stdin or stores a credential.
 */
export function builtinHelp(identity: IdentityRow, name: string): string | undefined {
  const bin = identity.bins.cli;
  const pages: Record<string, string[]> = {
    auth: [
      `Store, check or remove the credential. ${identity.credentialEnv} wins over a stored one.`,
      "",
      "Usage:",
      `  ${bin} auth login [--token-stdin] [--profile <name>]   store a credential typed at a hidden prompt, or one line of stdin`,
      `  ${bin} auth status [--profile <name>]                  where the credential comes from, checked with a read`,
      `  ${bin} auth logout [--profile <name>]                  remove a stored profile`,
    ],
    context: [
      "Values that fill the same argument on every command that takes it.",
      "",
      "Usage:",
      `  ${bin} context show              each value and where it comes from`,
      `  ${bin} context set <name>=<value>`,
      `  ${bin} context clear [<name>]`,
    ],
    completion: ["A completion script for your shell.", "", "Usage:", `  ${bin} completion bash|zsh|fish|powershell`],
    schema: ["A command's input and output as JSON Schema.", "", "Usage:", `  ${bin} schema <group> ... <command>`],
    search: ["Find a command by words in its name or summary.", "", "Usage:", `  ${bin} search <words>`],
    version: ["The CLI's version and the API version it was built for.", "", "Usage:", `  ${bin} version [--json]`],
  };
  const page = pages[name];
  return page ? `${page.join("\n")}\n` : undefined;
}

export function exitCodesHelp(): string {
  return `${["Exit codes:", ...EXIT_CODES.map((row) => `  ${pad(String(row.code), 6)} ${row.meaning}`)].join("\n")}\n`;
}

/** The environment variables the CLI reads, by name. */
export function environmentRows(identity: IdentityRow, context: TableSource["context"]): Array<{ name: string; purpose: "credential" | "base-url" | "profile" | "config-dir" | "debug" | "output" | "network" | "context"; doc: string }> {
  return [
    { name: identity.credentialEnv, purpose: "credential", doc: "the credential (wins over a stored profile)" },
    ...Object.values(identity.extraCredentialEnv).map((name) => ({ name, purpose: "credential" as const, doc: "a credential of another scheme" })),
    { name: identity.baseUrlEnv, purpose: "base-url", doc: `the base URL (default ${identity.baseUrl})` },
    { name: identity.cliEnv.profile, purpose: "profile", doc: "the stored profile to use" },
    { name: identity.cliEnv.configDir, purpose: "config-dir", doc: "where profiles are stored" },
    { name: identity.cliEnv.debug, purpose: "debug", doc: "1 prints request details on stderr" },
    { name: "NO_COLOR", purpose: "output", doc: "honored: this CLI prints no color" },
    { name: "HTTPS_PROXY", purpose: "network", doc: "the proxy for https requests (HTTP_PROXY for http, NO_PROXY for hosts that skip it; either case)" },
    ...context.map((row) => ({ name: row.env, purpose: "context" as const, doc: `fills ${row.flag} on every command that takes it` })),
  ];
}

export function environmentHelp(identity: IdentityRow, context: TableSource["context"]): string {
  const bin = identity.bins.cli;
  return `${[
    "Environment:",
    ...environmentRows(identity, context).map((row) => `  ${pad(row.name, 30)} ${untrusted(row.doc, "terminal")}`),
    "",
    "Files:",
    `  ${pad(`.${bin}/config.json`, 30)} the project file, found walking up from the working directory: {"schema": "lockstep.config/1", "profile": ..., "baseUrl": ...}. A flag or variable wins over it, and it wins over the stored profile. Its baseUrl must be one of the API's servers; it never holds a credential`,
    ...(context.length ? [`  ${pad(`.${bin}/context.json`, 30)} context values for the project, written by ${bin} context set`] : []),
    `  ${pad("<config dir>/profiles.json", 30)} stored profiles (${bin} auth login), readable by you only; the config dir is ${identity.cliEnv.configDir}, else ~/.config/${bin}`,
    "",
    "Order: flag, then variable, then the project file, then the stored profile, then the spec's default.",
  ].join("\n")}\n`;
}

/** --help --all at the root: every global flag with what it does. */
export function globalFlagsHelp(): string {
  return `${["Global flags:", ...GLOBAL_FLAGS.map((flag) => `  ${pad(`${flag.short ? `${flag.short}, ` : ""}${flag.flag}${flag.value ? ` <${flag.value}>` : ""}`, 30)} ${flag.doc}`)].join("\n")}\n`;
}

/** The type of an input as one word for the JSON tree, and its values when it is a closed enum. */
function typeWord(input: InputRow, types: TypeLookup): { type: string; enum?: Array<string | number | boolean | null>; repeatable?: true } {
  try {
    const { shape } = resolveUse(input.type, types);
    switch (shape.k) {
      case "scalar":
        return { type: shape.scalar.k === "literal" ? typeof shape.scalar.value : shape.scalar.k };
      case "enum":
        return shape.open ? { type: shape.base } : { type: shape.base, enum: [...shape.values] };
      case "array":
        return { type: "array", repeatable: true };
      case "alias":
        return typeWord({ ...input, type: shape.target }, types);
      default:
        return { type: "json" };
    }
  } catch {
    return { type: "string" };
  }
}

/**
 * `help --json` at the root: every command as data, from the same table rows as the text help: its usage, typed
 * arguments and flags, output, safety and tested examples. A script or an agent indexes the CLI with it.
 */
export async function commandTree(identity: IdentityRow, table: TableSource, deps: { types(row: OperationRow): Promise<TypeLookup>; examples(op: OpKey): Promise<readonly string[]> }): Promise<Record<string, unknown>> {
  const bin = identity.bins.cli;
  const commands: unknown[] = [];
  for await (const row of table.all()) {
    if (!row.cli.path.length || row.cli.hidden) continue;
    const types = await deps.types(row);
    const positionals = row.inputs.filter((input) => input.position !== undefined).sort((a, b) => a.position! - b.position!);
    const flags = row.inputs.filter((input) => input.position === undefined && input.flag);
    const summary = clean(row.prose.summary ?? row.prose.description, 300);
    commands.push({
      name: row.cli.path.join(" "),
      ...(summary ? { summary } : {}),
      usage: `${bin} ${row.cli.path.join(" ")}${positionals.map((input) => ` <${input.wire}>`).join("")} [flags]`,
      method: row.method.toUpperCase(),
      path: row.path,
      safety: row.safety.class,
      paginated: row.page !== undefined,
      deprecated: row.deprecated !== undefined,
      ...(row.cli.aliases?.length ? { aliases: row.cli.aliases.map((alias) => alias.join(" ")) } : {}),
      args: positionals.map((input) => ({ name: input.wire, ...typeWord(input, types), required: true })),
      flags: flags.map((input) => ({ name: input.flag!, ...typeWord(input, types), required: input.required, ...(input.context ? { context: input.context } : {}) })),
      examples: [...(await deps.examples(row.key))],
    });
  }
  return {
    name: bin,
    version: identity.version,
    api_version: identity.apiVersion,
    base_url: identity.baseUrl,
    global_flags: GLOBAL_FLAGS.map((flag) => ({ name: flag.flag, type: flag.value ? "string" : "boolean", ...(flag.short ? { short: flag.short } : {}), description: flag.doc })),
    exit_codes: EXIT_CODES,
    builtins: ["auth login", "auth status", "auth logout", "context show", "context set", "context clear", "search", "schema", "completion", "help"],
    commands,
  };
}
