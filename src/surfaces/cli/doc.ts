/**
 * CLI.md (design-pr7 4.10, 5.11): how to run the kit's CLI, its credential, output, exit codes and environment, then
 * every command with its usage and the tested example of the catalog. Every fence in this file is an include of a
 * catalog example (docs/include.ts exampleFence), so the fence lint can check each one against the program that
 * runs it; usage lines are inline code, not fences.
 */
import type { ExampleCatalog, ExampleEntry } from "../../examples/types.js";
import { environmentRows, EXIT_CODES, GLOBAL_FLAGS } from "../../kit-runtime/cli/help.js";
import type { KitTable, OperationRow } from "../../kit-runtime/core/row.js";
import { isGated } from "../../kit-runtime/core/safety.js";
import { untrusted } from "../../kit-runtime/core/sanitize.js";
import { exampleFence } from "../docs/include.js";
import type { SurfaceContext } from "../registry.js";
import { SAFETY_CLASS_TEXT } from "../notices.js";

const PURPOSE_ORDER: Readonly<Record<string, number>> = { minimal: 0, page: 1, stream: 2, "not-found": 3 };

/** Text from the spec for one Markdown line: no control characters, no table pipes, no heading or fence starts. */
function prose(text: string | undefined, max = 300): string {
  if (!text) return "";
  return untrusted(text, "model", { maxChars: max }).replace(/\|/g, "\\|").replace(/`/g, "'").replace(/^#+\s*/, "").trim();
}

function usageOf(bin: string, row: OperationRow): string {
  const positionals = row.inputs.filter((input) => input.position !== undefined).sort((a, b) => a.position! - b.position!).map((input) => `<${input.wire}>`);
  const required = row.inputs.filter((input) => input.position === undefined && input.flag && input.required && !input.context).map((input) => `${input.flag} <${input.wire}>`);
  return [bin, ...row.cli.path, ...positionals, ...required, "[flags]"].join(" ");
}

function examplesOf(catalog: ExampleCatalog): Map<string, ExampleEntry[]> {
  const out = new Map<string, ExampleEntry[]>();
  for (const entry of catalog.entries) {
    const list = out.get(entry.operation) ?? [];
    list.push(entry);
    out.set(entry.operation, list);
  }
  for (const list of out.values()) list.sort((a, b) => (PURPOSE_ORDER[a.purpose] ?? 9) - (PURPOSE_ORDER[b.purpose] ?? 9));
  return out;
}

/**
 * The tested example command lines of each operation, for cli-surface.json and leaf help: the catalog's cli snippets
 * in purpose order, one line each (a continued line joined), at most three, only lines that run the CLI itself.
 */
export function cliExamples(ctx: Pick<SurfaceContext, "examples" | "catalog">, table: KitTable): Map<string, string[]> {
  const bin = table.identity.bins.cli;
  const out = new Map<string, string[]>();
  for (const [op, entries] of examplesOf(ctx.catalog)) {
    const lines: string[] = [];
    for (const entry of entries) {
      const body = ctx.examples.snippet(entry.id, "cli");
      if (body === undefined) continue;
      for (const line of body.replace(/\\\n\s*/g, " ").split("\n")) {
        const text = line.trim();
        if (text.startsWith(`${bin} `) && !lines.includes(text)) lines.push(text);
      }
      if (lines.length >= 3) break;
    }
    if (lines.length) out.set(op, lines.slice(0, 3));
  }
  return out;
}

function commandSection(ctx: Pick<SurfaceContext, "examples">, bin: string, row: OperationRow, examples: readonly ExampleEntry[]): string[] {
  const lines = [`### ${bin} ${row.cli.path.join(" ")}`, ""];
  const summary = prose(row.prose.summary ?? row.prose.description, 400);
  if (summary) lines.push(summary, "");
  lines.push(`Usage: \`${usageOf(bin, row)}\``, "");
  const flags = row.inputs.filter((input) => input.position === undefined && input.flag);
  if (flags.length) lines.push(`Flags: ${flags.map((input) => `\`${input.flag}\`${input.required ? " (required)" : ""}`).join(", ")}.`, "");
  const notes: string[] = [];
  if (row.page) notes.push("A list: `--limit`, `--all` and `--next` page through it; `--json` prints `{data, next}`.");
  if (row.response.kind === "bytes") notes.push(`Answers with a file: its bytes go to stdout; \`--json\` prints \`{bytes, media}\` (its size and media type) instead.`);
  if (isGated(row)) notes.push(`${row.safety.class === "money" ? "Moves money" : row.safety.class === "destructive" ? "Deletes" : "Asks for confirmation"}: it is sent only with \`--yes\`; without it the command exits 2 and sends nothing.`);
  if (row.deprecated) notes.push(`Deprecated${row.deprecated.message ? `: ${prose(row.deprecated.message)}` : "."}`);
  if (row.cli.aliases?.length) notes.push(`Old name${row.cli.aliases.length > 1 ? "s" : ""} that still work${row.cli.aliases.length > 1 ? "" : "s"} and warn: ${row.cli.aliases.slice(0, 3).map((alias) => `\`${bin} ${alias.join(" ")}\``).join(", ")}.`);
  if (notes.length) lines.push(...notes, "");
  for (const entry of examples.slice(0, 2)) {
    const fence = exampleFence(ctx.examples, entry.id, "cli");
    if (fence) lines.push(fence, "");
  }
  return lines;
}

/** The text of CLI.md. */
export function cliDoc(ctx: Pick<SurfaceContext, "examples" | "catalog">, table: KitTable): string {
  const identity = table.identity;
  const bin = identity.bins.cli;
  const lines: string[] = [
    `# ${bin}`,
    "",
    `The command line for the ${prose(identity.product, 80)} API. It runs every operation of the API from the same contract as the SDKs, with the kit's own TypeScript client underneath.`,
    "",
    "## Credential",
    "",
    `Set \`${identity.credentialEnv}\`, or store the credential once with \`${bin} auth login --token-stdin\` (it reads one line from stdin; the file is readable by you only and the credential is bound to the base URL it is for). The credential is never a flag. \`${bin} auth status\` checks it with one read; \`${bin} auth logout\` removes it.`,
    "",
    "## Output",
    "",
    "On a terminal a list is a table and one object a key and value view. Piped, the output is tab-separated with a header, or JSON when a coding agent runs the command. `--json` prints one JSON document: a list as `{data, next}`, where `next` goes to `--next`. `--raw` prints the API's own body. A command that answers with a file writes its bytes to stdout as they came; where the output is JSON (`--json`, `--jsonl`, a coding agent) it prints `{bytes, media}` instead, the size and media type, as the MCP server does; `--raw` still writes the bytes. Errors go to stderr; with `--json` an error is one JSON line with `reason`, `message`, `status`, `request_id`, `retryable` and `next`.",
    "",
    "Operations that move money or delete are sent only with `--yes`. Without it the command exits 2 and sends nothing; on a terminal it asks first. `--dry-run` prints the request and sends nothing.",
    "",
    SAFETY_CLASS_TEXT,
    "",
    "## Global flags",
    "",
    "| Flag | What it does |",
    "|---|---|",
    ...GLOBAL_FLAGS.map((flag) => `| \`${flag.short ? `${flag.short}, ` : ""}${flag.flag}${flag.value ? ` <${flag.value}>` : ""}\` | ${flag.doc} |`),
    "",
    "## Exit codes",
    "",
    "| Code | Meaning |",
    "|---|---|",
    ...EXIT_CODES.map((row) => `| ${row.code} | ${row.meaning} |`),
    "",
    "## Environment",
    "",
    "| Variable | What it does |",
    "|---|---|",
    ...environmentRows(identity, table.context).map((row) => `| \`${row.name}\` | ${prose(row.doc)} |`),
    "",
    `Also: \`${bin} context show|set|clear\` for values that fill the same argument on every command, \`${bin} search <words>\`, \`${bin} schema <command>\` and \`${bin} completion bash|zsh|fish|powershell\`.`,
    "",
    "Command lines written for the CLI before these command names still run: an old command name works and warns once, and a command still takes every path parameter as a word in path order, so a context parameter can come as a word instead of its flag.",
    "",
    "## Commands",
    "",
  ];
  const examples = examplesOf(ctx.catalog);
  const rows = table.operations.filter((row) => row.cli.path.length && !row.cli.hidden);
  const byRoot = new Map<string, OperationRow[]>();
  for (const row of rows) {
    const root = row.cli.path.length > 1 ? row.cli.path[0]! : "";
    byRoot.set(root, [...(byRoot.get(root) ?? []), row]);
  }
  for (const [root, members] of [...byRoot].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    lines.push(`## ${root ? `${bin} ${root}` : "Top-level commands"}`, "");
    for (const row of members.sort((a, b) => (a.cli.path.join(" ") < b.cli.path.join(" ") ? -1 : 1))) lines.push(...commandSection(ctx, bin, row, examples.get(row.key) ?? []));
  }
  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}
