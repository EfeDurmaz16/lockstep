/**
 * MCP.md (design-pr7 5.11): how the kit's MCP server is configured, what a client sees, the toolsets, read-only and
 * the approval rules, the environment, results and errors, and every tool with its access class. The install
 * section is the install plan's (src/surfaces/mcp/install.ts, stage m2); this module places it.
 *
 * Every fence is an include of a tested example or one of the checked static kinds; the renderer runs the fence lint
 * on the text before it is written.
 *
 * Reads the kit table, the plan and the example set only.
 */
import type { ExampleSet } from "../../examples/render.js";
import type { KitTable, OperationRow } from "../../kit-runtime/core/row.js";
import { DEFAULT_MAX_RESULT_TOKENS, DEFAULT_TIMEOUT_MS, KEY_SCOPE } from "../../kit-runtime/mcp/config.js";
import { isGated } from "../../kit-runtime/core/safety.js";
import { DEFAULT_MAX_LIST_TOKENS, metaToolNames } from "../../kit-runtime/mcp/search.js";
import { exampleFence, staticFence } from "../docs/include.js";
import type { McpPlan } from "./plan.js";
import { SAFETY_CLASS_TEXT } from "../notices.js";

export interface McpDocInput {
  readonly table: KitTable;
  readonly plan: McpPlan;
  /** The generation's examples, when the docs renderer writes their programs; the example calls come from them. */
  readonly examples?: ExampleSet;
  /** The "## Install" section, from the install plan. */
  readonly install: string;
}

/** A Markdown table cell: one line, pipes escaped. */
function cell(text: string): string {
  return text.replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
}

function code(text: string): string {
  return `\`${text.replace(/`/g, "'")}\``;
}

/** A code span inside a table cell: a pipe is escaped, or it would end the cell. */
function cellCode(text: string): string {
  return code(text).replace(/\|/g, "\\|");
}

const ACCESS: Readonly<Record<OperationRow["safety"]["class"], string>> = Object.freeze({
  read: "read",
  write: "write",
  destructive: "destructive",
  money: "money",
});

function settingsTable(table: KitTable): string[] {
  const prefix = `${table.identity.envPrefix}_MCP_`;
  const rows: Array<[string, string, string]> = [
    ["--transport <stdio|http>", "TRANSPORT", "stdio. http serves Streamable HTTP on --port (default 3000), bound to 127.0.0.1."],
    ["--read-only", "READ_ONLY", "Off. On, only tools that read are listed and callable."],
    ["--toolsets <a,b>", "TOOLSETS", "Every toolset. A comma list keeps only those."],
    ["--tools <a,b>", "TOOLS", "Every tool. A comma list of tool names or selectors keeps only those."],
    ["--allow-unapproved <selector>", "ALLOW_UNAPPROVED", "None. Operations that run without a human's approval; printed at start."],
    ["--approval <require|off>", "APPROVAL", "require. off runs every call without approval and prints a warning at start."],
    ["--no-approval-page", "NO_APPROVAL_PAGE", "Off. On, a client without approval forms gets a refusal instead of the approval page."],
    ["--mode <auto|tools|search>", "MODE", "auto: one tool per operation when the list fits --max-list-tokens, else the search tools."],
    ["--max-list-tokens <n>", "MAX_LIST_TOKENS", `${DEFAULT_MAX_LIST_TOKENS}`],
    ["--max-result-tokens <n>", "MAX_RESULT_TOKENS", `${DEFAULT_MAX_RESULT_TOKENS}`],
    ["--timeout-ms <n>", "TIMEOUT_MS", `${DEFAULT_TIMEOUT_MS}. The whole call, retries included.`],
    ["--output-schemas <verified|always|never>", "OUTPUT_SCHEMAS", "verified: the result is typed only for operations whose answers were seen to match the spec."],
  ];
  return [
    "| Flag | Environment | Default |",
    "| --- | --- | --- |",
    ...rows.map(([flag, env, meaning]) => `| ${cellCode(flag)} | ${cellCode(`${prefix}${env}`)} | ${cell(meaning)} |`),
    `| ${cellCode("--base-url <url>")} | ${cellCode(table.identity.baseUrlEnv)} | ${cell(table.identity.baseUrl)} |`,
    `| ${cellCode("--profile <name>")} | ${cellCode(table.identity.cliEnv.profile)} | The CLI's default profile. |`,
  ];
}

function surfaceSection(input: McpDocInput): string[] {
  const { plan, table } = input;
  const names = metaToolNames(table.identity);
  const list = plan.list;
  const shown = list.mode === "tools"
    ? `A default client gets one tool per operation: ${list.tools} tools, about ${list.tokens} tokens of tools/list. Each argument schema is shown within ${list.toolChars} characters; the server checks every call against the full schema, so a bound a client does not see is still enforced, and a call that breaks one is refused with the JSON path of the value.`
    : `A default client gets the search tools: ${code(names.search)}, ${code(names.describe)}, ${code(names.read)} and ${code(names.write)}. The ${list.tools} tools would take about ${list.tokens} tokens of tools/list, over the ${plan.maxListTokens} token budget. Search for an operation, describe it to see its arguments, then call it through ${code(names.read)} (operations that only read) or ${code(names.write)}.`;
  return [
    "## What a client sees",
    "",
    shown,
    "",
    `Either way the list also holds ${code(names.whoami)}: the account, the API environment in use and the server's settings, never the credential.`,
    "",
    "Tool titles and output schemas go to clients that speak protocol 2025-06-18 or later; an older client gets the same tools without them.",
    "",
    outputSchemaLine(plan),
  ];
}

/** Which tools declare an output schema by default, and why: only those whose answers were seen to match the spec. */
function outputSchemaLine(plan: McpPlan): string {
  const typed = plan.rows.filter((row) => plan.contractOf(row).status === "verified").length;
  const always = `${code("--output-schemas always")} declares the spec's type on every tool that has one.`;
  if (typed === 0) {
    return `By default no tool declares an output schema: a result is typed only for an operation whose answers were seen to match the spec, and this kit was generated with no such evidence (${code(".lockstep/contracts.json")}). ${always}`;
  }
  return `By default ${typed} of ${plan.rows.length} tools declare an output schema: the operations whose answers were seen to match the spec (${code(".lockstep/contracts.json")}). ${always}`;
}

function toolsetsSection(input: McpDocInput): string[] {
  const counts = new Map<string, number>();
  for (const row of input.plan.rows) counts.set(row.mcp.toolset, (counts.get(row.mcp.toolset) ?? 0) + 1);
  return [
    "## Toolsets",
    "",
    "Start the server with `--toolsets` to list only some of them.",
    "",
    "| Toolset | Tools |",
    "| --- | --- |",
    ...[...counts].map(([name, count]) => `| ${cellCode(name)} | ${count} |`),
  ];
}

function approvalSection(input: McpDocInput): string[] {
  const gated = input.plan.rows.filter((row) => isGated(row));
  return [
    "## Read-only and approval",
    "",
    "`--read-only` lists and runs only the tools that read. Tool annotations say which tools change data; a client may show them, but the server does not rely on them.",
    "",
    SAFETY_CLASS_TEXT,
    "",
    gated.length
      ? `${gated.length} tool${gated.length === 1 ? "" : "s"} move money, delete something, or ask for confirmation. Each call of one needs a human's approval for exactly those arguments, and nothing is sent until it is given:`
      : "No tool of this API is classed as moving money or deleting anything, so no call waits for approval.",
    ...(gated.length
      ? [
        "",
        "1. A client that shows forms (elicitation) asks the human in its own window.",
        "2. Otherwise, over stdio, the server writes a link to a page on 127.0.0.1 to its log (stderr, where the client keeps the server's log) and gives the agent only an approval id. The human opens the link and approves; the agent calls the tool again with the same arguments and the approval id. An approval is for one call, expires after 10 minutes, and is gone when the server restarts. At most 32 approvals wait at once. `--no-approval-page` turns this path off.",
        "3. Otherwise the call is refused. An operator can allow chosen operations at start with `--allow-unapproved <selector>`: a tool name, `toolset.*`, `METHOD /path`, or `*`. The allowed selectors are printed at start.",
        "",
        "Nothing in a tool's arguments can approve a call. The limit of path 2: it stops a model that can only call tools or fetch the links it is given. An agent that can read the server's log, or run commands as the user, can find the link and approve its own call; give such an agent `--no-approval-page`, or a client that shows forms.",
      ]
      : []),
  ];
}

function resultsSection(input: McpDocInput): string[] {
  void input;
  return [
    "## Results and errors",
    "",
    "A result is one JSON object. The answer is under `result` when it matched the documented type, else under `unvalidated` with the differences under `drift`; the next page is under `page`, and a result cut to fit `--max-result-tokens` says what was kept under `truncated`. Pass `fields` to keep only some fields. Every string from the API is cleaned of control and formatting characters before a model reads it.",
    "",
    "A failed call is a tool result with `isError` set: the reason, the field errors, whether anything was sent, and the next tool calls to try. Only an unknown tool or a malformed request is a protocol error; an unknown tool's error names up to three close tool names.",
  ];
}

function envSection(table: KitTable): string[] {
  const identity = table.identity;
  return [
    "## Environment",
    "",
    `The server reads the same credential as the SDK and the CLI, and the CLI's stored profile when the environment has none:`,
    "",
    staticFence("env", "bash", [`export ${identity.credentialEnv}="your-key"`, `export ${identity.baseUrlEnv}="${identity.baseUrl}"`].join("\n")),
    "",
    KEY_SCOPE,
    "",
    "Every flag below can also be set in the environment:",
    "",
    ...settingsTable(table),
  ];
}

function toolsSection(input: McpDocInput): string[] {
  return [
    "## Tools",
    "",
    "| Tool | What it does | Access | Approval |",
    "| --- | --- | --- | --- |",
    ...input.plan.rows.map((row) => `| ${cellCode(row.mcp.tool)} | ${cell(row.mcp.title)} | ${ACCESS[row.safety.class]} | ${isGated(row) ? "each call" : ""} |`),
  ];
}

function examplesSection(input: McpDocInput): string[] {
  const examples = input.examples;
  if (!examples) return [];
  const fences: string[] = [];
  for (const key of input.table.goldenPath) {
    for (const entry of examples.catalog.entries) {
      if (entry.operation !== key || entry.purpose !== "minimal") continue;
      const fence = exampleFence(examples, entry.id, "mcp");
      if (fence) fences.push(fence);
    }
    if (fences.length >= 3) break;
  }
  if (!fences.length) return [];
  return ["## Example calls", "", "The arguments of a tool call, as the kit's parity run sends them:", "", ...fences.flatMap((fence) => [fence, ""])].slice(0, -1);
}

/** The text of MCP.md. */
export function mcpDocText(input: McpDocInput): string {
  const identity = input.table.identity;
  const sections = [
    [
      `# ${identity.product} MCP server`,
      "",
      `\`${identity.bins.mcp}\` gives an AI client the ${identity.product} API as MCP tools, over stdio or Streamable HTTP. It is generated from the API's spec together with the SDK it calls: a tool sends what the SDK method sends and returns the same data.`,
    ],
    input.install.trimEnd().split("\n"),
    surfaceSection(input),
    approvalSection(input),
    toolsetsSection(input),
    resultsSection(input),
    envSection(input.table),
    examplesSection(input),
    toolsSection(input),
  ].filter((section) => section.length);
  return `${sections.map((section) => section.join("\n")).join("\n\n")}\n`;
}
