/**
 * README.md (design-pr7 5.11): one-line description, Install, Quickstart, Authentication, Usage, CLI, AI agents,
 * then the spec's own description under Overview, then Versioning and Contributing. The spec's prose never comes
 * before Install. Every code block is an include of a tested example or a checked static block (include.ts).
 */
import type { AuthPlan, CredentialPlacement, OperationContract } from "../../client/model.js";
import { exampleIdOf } from "../../examples/types.js";
import { clientLines } from "../mcp/install.js";
import { exampleFence, outputFence, quotedProse, staticFence } from "./include.js";
import { goldenExamples, minimalId, type DocsInput } from "./pages.js";

function where(placement: CredentialPlacement): string {
  if (placement === "bearer") return "as a bearer token in the `Authorization` header";
  if (placement === "basic") return "as HTTP basic auth (`user:password`)";
  if ("header" in placement) return `in the \`${placement.header}\` header`;
  if ("query" in placement) return `as the \`${placement.query}\` query parameter`;
  return `as the \`${placement.cookie}\` cookie`;
}

/**
 * The credential the README teaches, and where it is sent: the first one an operation declares, else the fallback
 * the kit sends only when it is set (decision 3, 2026-11-22), marked undeclared so the README does not present it as
 * required.
 */
function credentialOf(input: DocsInput): { env: string; placement: CredentialPlacement; declared: boolean } | undefined {
  let fallback: { env: string; placement: CredentialPlacement; declared: boolean } | undefined;
  for (const contract of input.model.operations.values()) {
    const auth: AuthPlan = contract.auth;
    const first = auth.alternatives[0]?.[0];
    if (first) return { env: first.env, placement: first.placement, declared: true };
    if (auth.fallback && !fallback) fallback = { env: auth.fallback.env, placement: auth.fallback.placement, declared: false };
  }
  return fallback;
}

function install(input: DocsInput): string[] {
  const { identity } = input.model;
  if (input.install.publishable && input.install.packages.length) {
    // A project that declared its npm name and no PyPI distribution still installs Python from this folder.
    const pypi = input.install.packages.some((line) => line.startsWith("pip install "));
    return [
      "## Install",
      "",
      staticFence("install", "bash", input.install.packages.join("\n")),
      "",
      `${pypi ? "" : `Python is not published yet: install this folder with pip (\`pip install .\`); the import is \`${identity.packages.pyImport}\`. `}The Go module is \`${identity.packages.goModule}\`.`,
    ];
  }
  return [
    "## Install",
    "",
    "This kit is not published to a registry yet. Build the TypeScript package, the CLI and the MCP server in this folder:",
    "",
    staticFence("install", "bash", input.install.fromSource.slice(0, 2).join("\n")),
    "",
    `For Python, install this folder with pip (\`pip install .\`); the import is \`${identity.packages.pyImport}\`. The Go module \`${identity.packages.goModule}\` is in \`go/\`.`,
  ];
}

function fences(input: DocsInput, id: string, langs: readonly ("ts" | "python" | "python-async" | "go" | "cli" | "curl" | "mcp")[]): string[] {
  return langs.flatMap((lang) => {
    const fence = exampleFence(input.examples, id, lang);
    return fence ? [fence, ""] : [];
  });
}

function quickstart(input: DocsInput, golden: readonly OperationContract[]): string[] {
  const first = golden[0];
  if (!first) return ["## Quickstart", "", "This API has no operation the kit can call with the spec's own values; the reference lists every call."];
  const id = minimalId(first);
  const output = outputFence(input.examples, id);
  const { identity } = input.model;
  return [
    "## Quickstart",
    "",
    `${first.prose.summary ? `${first.prose.summary.replace(/\.$/, "")}: ` : ""}\`${first.route.method.toUpperCase()} ${first.route.path}\`, with a client \`client\` built as in Usage.`,
    "",
    ...fences(input, id, ["ts", "python", "go"]),
    ...(output ? ["It prints:", "", output, ""] : []),
    ...cliLine(input, id, `${identity.bins.cli} ${[...first.cli.group, first.cli.command].join(" ")}`.trim()),
  ];
}

/**
 * The quickstart's command line. The CLI section shows the call's tested CLI example first; a bare command name would
 * leave out the flags the call needs, so it is named alone only when the catalog has no CLI example.
 */
function cliLine(input: DocsInput, id: string, command: string): string[] {
  return input.examples.snippet(id, "cli") !== undefined
    ? [`The same call from the command line is the first example under [CLI](#cli).`]
    : [`From the command line the command is \`${command}\`.`];
}

function authentication(input: DocsInput): string[] {
  const credential = credentialOf(input);
  const { identity } = input.model;
  if (!credential) return ["## Authentication", "", `The spec declares no credential. Set \`${identity.baseUrlEnv}\` to send requests somewhere other than \`${input.table.identity.baseUrl}\`.`];
  return [
    "## Authentication",
    "",
    credential.declared
      ? `Every surface of this kit reads one environment name for the key, \`${credential.env}\`, and sends it ${where(credential.placement)}. Keep it in the environment, never in code:`
      : `This API does not declare authentication. Every surface of this kit still reads one environment name, \`${credential.env}\`, and sends it ${where(credential.placement)} only when it is set. Keep it in the environment, never in code:`,
    "",
    staticFence("env", "bash", `export ${credential.env}="your-key"`),
    "",
    `Requests go to \`${input.table.identity.baseUrl}\`. Set \`${identity.baseUrlEnv}\` to send them somewhere else, such as a sandbox.`,
  ];
}

function usage(input: DocsInput, golden: readonly OperationContract[]): string[] {
  const { identity } = input.model;
  const paged = golden.find((contract) => contract.page) ?? [...input.model.operations.values()].find((contract) => contract.page);
  const pager = paged?.page?.symbols;
  const lines = [
    "## Usage",
    "",
    // The import is the setup a quickstart call needs: the package names are the kit's own, never a Node builtin's.
    `Create one client and reuse it. In TypeScript, \`import { ${identity.clientClass.ts} } from ${JSON.stringify(identity.packages.npm)}\` and \`new ${identity.clientClass.ts}()\`; in Python, \`from ${identity.packages.pyImport} import ${identity.clientClass.python}, ${identity.clientClass.pythonAsync}\` and \`${identity.clientClass.python}()\` or \`${identity.clientClass.pythonAsync}()\`; in Go, import \`${identity.packages.goModule}\` and call \`${identity.packages.goPackage}.NewClient()\`. Each reads \`${identity.credentialEnv}\`, and \`${identity.baseUrlEnv}\` when it is set.`,
  ];
  if (pager && paged) {
    const calls = [
      pager.ts ? `\`client.${pager.ts.path.join(".")}()\` in TypeScript` : undefined,
      pager.python ? `\`client.${pager.python.path.join(".")}()\` in Python` : undefined,
      pager.go ? `\`client.${pager.go.path.join(".")}()\` in Go` : undefined,
    ].filter((call): call is string => call !== undefined);
    const id = exampleIdOf(paged, "page");
    lines.push("", "### Pagination", "", `List calls are paged. ${calls.length ? `To walk every page, iterate the list call as below, or call its pager: ${calls.join(", ")}.` : ""}`.trimEnd(), "", ...fences(input, id, ["ts", "python"]));
  }
  lines.push(
    "",
    "### Errors",
    "",
    "A call that fails raises an error that carries the HTTP status, the API's error code and message when the answer has them, and the request id.",
    "",
    "### Retries",
    "",
    "Reads and other safe calls are retried on 429 and 5xx, honoring `Retry-After`; a write is retried only when it carries an idempotency key.",
    ...idempotency(input),
  );
  return lines;
}

const SAFE_METHODS: ReadonlySet<string> = new Set(["get", "head", "options"]);

/**
 * The keyed writes. The client never makes a key up (IdempotencyPolicy.mint "never", DECISIONS 2026-08-25), so when
 * the spec requires one the README says how each surface passes it, with every name taken from the field's symbols.
 * Prose and code spans only: the fence lint admits no untested call.
 */
function idempotency(input: DocsInput): string[] {
  const contracts = [...input.model.operations.values()];
  const keyOf = (contract: OperationContract) => contract.fields.find((field) => field.role === "idempotency-key");
  const keyed = contracts.filter((contract) => keyOf(contract)?.required);
  if (!keyed.length) return [];
  const writes = contracts.filter((contract) => !SAFE_METHODS.has(contract.route.method));
  const field = keyOf(keyed[0]!)!;
  const { symbols } = field;
  const ways = [
    symbols.ts ? `\`${JSON.stringify(symbols.ts.name)}\` in TypeScript` : undefined,
    // A Python method takes the key as its idempotency_key request option (OPTION_KEYS, src/emit/python/resources.ts).
    `\`${symbols.python?.name ?? "idempotency_key"}=\` in Python`,
    symbols.go ? `\`${symbols.go.name}\` in Go` : undefined,
    symbols.cli ? `\`--${symbols.cli.name}\` on the command line` : undefined,
    symbols.mcp ? `the \`${symbols.mcp.name}\` argument of the MCP tool` : undefined,
  ].filter((way): way is string => way !== undefined);
  const list = ways.length > 1 ? `${ways.slice(0, -1).join(", ")} and ${ways.at(-1)}` : ways[0] ?? "";
  return [
    "",
    "### Idempotency",
    "",
    "The client sends the key you pass and never makes one up: a key it made up would not survive the crash that makes you retry. With no key, a write goes out once and its failure comes back to you.",
    "",
    `\`${field.wire}\` is required on ${keyed.length} of the ${writes.length} write operations. Derive the value from something stable in your own system, such as an order id, and send the same key on every retry of the same request.${list ? ` Pass it as ${list}.` : ""}`,
  ];
}

function cli(input: DocsInput, golden: readonly OperationContract[]): string[] {
  const { identity } = input.model;
  const shown = golden.filter((contract) => input.examples.snippet(minimalId(contract), "cli") !== undefined).slice(0, 3);
  return [
    "## CLI",
    "",
    `The \`${identity.bins.cli}\` command runs every operation. \`${identity.bins.cli} --help\` lists the commands; [CLI.md](CLI.md) has the flags, the exit codes and the environment.`,
    "",
    ...shown.flatMap((contract) => fences(input, minimalId(contract), ["cli"])),
  ];
}

function agents(input: DocsInput): string[] {
  const { identity } = input.model;
  const start = input.install.publishable && input.install.command.length ? [input.install.command.join(" ")] : input.install.fromSource;
  return [
    "## AI agents",
    "",
    `The \`${identity.bins.mcp}\` MCP server gives an agent one tool per operation, with the same safety rules as the CLI. Start it over stdio:`,
    "",
    staticFence("install", "bash", start.join("\n")),
    "",
    `Add it to Claude Code${input.install.publishable && input.install.command.length ? "" : ", in this folder"}:`,
    "",
    ...clientLines(input.clients, ["Claude Code"]),
    "",
    "[MCP.md](MCP.md) has the lines for Codex, VS Code and Cursor, the block other clients read, the toolsets and the approval rules. [AGENTS.md](AGENTS.md) tells a coding agent how this folder is built.",
  ];
}

/**
 * What the spec declares and the kit does not carry in full, so a buyer reads it before they hit it: the refused
 * operations with the reason, the ones only the SDKs send, and the constructs kept with less fidelity.
 */
function notCovered(input: DocsInput): string[] {
  const gaps = input.notCovered;
  if (!gaps) return [];
  const { omitted, sdkOnly, reduced } = gaps;
  return [
    "## Not in this kit",
    "",
    ...(omitted.length ? [`The spec declares ${omitted.length} operation${omitted.length === 1 ? "" : "s"} this package does not cover yet:`, "", ...omitted.map((line) => `- ${line}`), ""] : []),
    ...(sdkOnly.length
      ? [`The SDKs send ${sdkOnly.length === 1 ? "this operation's" : "these operations'"} raw request body; the CLI and the MCP server do not cover ${sdkOnly.length === 1 ? "it" : "them"} yet:`, "", ...sdkOnly.map((line) => `- ${line}`), ""]
      : []),
    ...reduced,
  ];
}

export function readmeText(input: DocsInput): string {
  const { identity } = input.model;
  const golden = goldenExamples(input);
  const operations = input.model.operations.size;
  const sections = [
    `# ${identity.product}`,
    "",
    `Typed TypeScript, Python and Go clients for the ${identity.product} API, the \`${identity.bins.cli}\` command line and the \`${identity.bins.mcp}\` MCP server for agents: ${operations} operation${operations === 1 ? "" : "s"}. Every example below is a tested program in \`examples/\`.`,
    "",
    ...install(input),
    "",
    ...quickstart(input, golden),
    "",
    ...authentication(input),
    "",
    ...usage(input, golden),
    "",
    ...cli(input, golden),
    "",
    ...agents(input),
    "",
    ...notCovered(input),
    "",
    "## Overview",
    "",
    input.description ? quotedProse(input.description) : `The spec gives no description of the ${identity.product} API. [api.md](api.md) lists every operation.`,
    "",
    "## Versioning",
    "",
    `This kit is version ${identity.version}, generated from version ${input.table.identity.apiVersion} of the spec. Releases follow semantic versioning: a breaking change to a call, a command or a tool comes in a new major version. While the version is 0.x, a breaking change raises the minor version instead. [CHANGELOG.md](CHANGELOG.md) lists what changed in each release.${input.migration ? " [MIGRATION.md](MIGRATION.md) shows the code to change for the breaking changes in this one." : ""}`,
    "",
    "## Requirements",
    "",
    `Node.js ${input.requirements.node} or later for the TypeScript package, the \`${identity.bins.cli}\` command and the \`${identity.bins.mcp}\` server; Python ${input.requirements.python} or later; Go ${input.requirements.go} or later.`,
    "",
    "## Contributing",
    "",
    // API users read this file: only the spec's own prose names the generator (MAINTAINING.md and AGENTS.md do, for the team).
    "This folder is generated from the API spec. Change the spec and generate again rather than editing a generated file; [MAINTAINING.md](MAINTAINING.md) is for the team that owns it.",
  ];
  return `${sections.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}
