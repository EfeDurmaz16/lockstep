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

/** The credential most operations send, and where: the first operation that sends one. */
function credentialOf(input: DocsInput): { env: string; placement: CredentialPlacement } | undefined {
  for (const contract of input.model.operations.values()) {
    const auth: AuthPlan = contract.auth;
    const first = auth.alternatives[0]?.[0];
    if (first) return { env: first.env, placement: first.placement };
    if (auth.fallback) return { env: auth.fallback.env, placement: auth.fallback.placement };
  }
  return undefined;
}

function install(input: DocsInput): string[] {
  const { identity } = input.model;
  if (input.install.publishable && input.install.packages.length) {
    return [
      "## Install",
      "",
      staticFence("install", "bash", input.install.packages.join("\n")),
      "",
      `The Go module is \`${identity.packages.goModule}\`.`,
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
    `The same call from the command line: \`${identity.bins.cli} ${first.cli.group.join(" ")} ${first.cli.command}\`.`.replace(/\s+`$/, "`"),
  ];
}

function authentication(input: DocsInput): string[] {
  const credential = credentialOf(input);
  const { identity } = input.model;
  if (!credential) return ["## Authentication", "", `The spec declares no credential. Set \`${identity.baseUrlEnv}\` to send requests somewhere other than \`${input.table.identity.baseUrl}\`.`];
  return [
    "## Authentication",
    "",
    `Every surface of this kit reads one environment name for the key, \`${credential.env}\`, and sends it ${where(credential.placement)}. Keep it in the environment, never in code:`,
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
    `Create one client and reuse it: \`new ${identity.clientClass.ts}()\` in TypeScript, \`${identity.clientClass.python}()\` or \`${identity.clientClass.pythonAsync}()\` in Python, \`${identity.packages.goPackage}.NewClient()\` in Go. Each reads \`${identity.credentialEnv}\`, and \`${identity.baseUrlEnv}\` when it is set.`,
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
  );
  return lines;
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

export function readmeText(input: DocsInput): string {
  const { identity } = input.model;
  const golden = goldenExamples(input);
  const operations = input.model.operations.size;
  const sections = [
    `# ${identity.product}`,
    "",
    `Typed TypeScript, Python and Go clients for the ${identity.product} API, a \`${identity.bins.cli}\` command line and a \`${identity.bins.mcp}\` MCP server for agents: ${operations} operation${operations === 1 ? "" : "s"}. Every example below is a tested program in \`examples/\`.`,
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
    "## Overview",
    "",
    input.description ? quotedProse(input.description) : `The spec gives no description of the ${identity.product} API. [api.md](api.md) lists every operation.`,
    "",
    "## Versioning",
    "",
    `This kit is version ${identity.version}, generated from version ${input.table.identity.apiVersion} of the spec. Releases follow semantic versioning: a breaking change to a call, a command or a tool comes in a new major version. While the version is 0.x, a breaking change raises the minor version instead. [CHANGELOG.md](CHANGELOG.md) lists what changed in each release.`,
    "",
    "## Requirements",
    "",
    `Node.js ${input.requirements.node} or later for the TypeScript package, the \`${identity.bins.cli}\` command and the \`${identity.bins.mcp}\` server; Python ${input.requirements.python} or later; Go ${input.requirements.go} or later.`,
    "",
    "## Contributing",
    "",
    "Lockstep generates this folder from the spec and `lockstep.yaml`. Change those and generate again rather than editing a generated file; [MAINTAINING.md](MAINTAINING.md) is for the team that owns it.",
  ];
  return `${sections.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}
