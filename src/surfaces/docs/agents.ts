/**
 * AGENTS.md and MAINTAINING.md (design-pr7 5.11). AGENTS.md tells a coding agent which files are generated, the
 * commands that run in a fresh clone, the real server, and the surface map, capped at 200 lines with a pointer to
 * api.md. MAINTAINING.md is for the team that owns the kit. Commands sit in code spans; the only fence is the
 * checked install block.
 */
import { IR_FORMAT } from "../../release-artifacts.js";
import { clientLines } from "../mcp/install.js";
import { staticFence } from "./include.js";
import { cell, cliUsage, contractOf, referenceLink, type DocsInput } from "./pages.js";

/** Lines of the surface map AGENTS.md holds before it points at api.md. */
export const SURFACE_MAP_LINES = 200;

export function agentsText(input: DocsInput): string {
  const { identity } = input.model;
  const rows: string[] = [];
  for (const page of input.pages) {
    for (const row of page.operations) {
      const contract = contractOf(input, row);
      const ts = contract.names.ts ? `\`client.${contract.names.ts.path.join(".")}()\`` : "no TypeScript method";
      const command = contract.names.cli ? `\`${cliUsage(identity.bins.cli, row)}\`` : "no command";
      const tool = contract.names.mcp ? `\`${row.mcp.tool}\`` : "no tool";
      rows.push(`- [${row.method.toUpperCase()} ${cell(row.path)}](${referenceLink(input, row, "root")}): ${ts}, ${command}, ${tool}. ${row.safety.class}.`);
    }
  }
  const shown = rows.slice(0, SURFACE_MAP_LINES);
  const start = input.install.publishable && input.install.command.length ? [input.install.command.join(" ")] : input.install.fromSource;
  const spec = specName(input);
  return `${[
    `# ${identity.product} kit: notes for coding agents`,
    "",
    `Lockstep generated this folder from ${spec} and \`lockstep.yaml\`. Every file is generated except \`lockstep.yaml\` and the hooks files under \`sdk/lib/\`, \`go/hooks.go\` and the Python package's \`lib/\`, which are yours. To change a generated file, change ${spec} or \`lockstep.yaml\` and run \`lockstep generate\`; \`lockstep verify\` fails when a generated file was edited by hand.`,
    "",
    "## In a fresh clone",
    "",
    "Build the package, the CLI and the MCP server, then start the server:",
    "",
    staticFence("install", "bash", start.join("\n")),
    "",
    "Register the server with Claude Code or Codex from this folder:",
    "",
    ...clientLines(input.clients, ["Claude Code", "Codex"]),
    "",
    `\`npm test\` runs the TypeScript SDK's tests. \`lockstep parity\` runs every example in \`examples/\` on every surface against the stand-in server and compares what each one sent and returned.`,
    "",
    "## When the spec changes",
    "",
    `Update ${spec}, then run \`lockstep generate --previous <old spec>\`, \`lockstep check\` and \`lockstep diff --observe\`, which records the predicted drift. \`lockstep audit\` compares published clients to live HTTP once adapters are wired.`,
    "",
    "## The real server",
    "",
    `Requests go to \`${input.table.identity.baseUrl}\`; \`${identity.baseUrlEnv}\` overrides it. ${[...input.model.operations.values()].some((contract) => contract.auth.alternatives.length > 0) ? "The key is read" : "This API does not declare authentication. A key is sent only when it is set, read"} from \`${identity.credentialEnv}\` and from no other name. Never print it or write it to a file. Money and destructive calls ask for consent: \`--yes\` in the CLI, an approval in the MCP server.`,
    "",
    "## Surface map",
    "",
    `Each operation: its route, the TypeScript call, the \`${identity.bins.cli}\` command, the MCP tool, and its safety class.`,
    "",
    ...shown,
    ...(rows.length > shown.length ? ["", `${rows.length - shown.length} more operations are in [api.md](api.md).`] : []),
  ].join("\n").trimEnd()}\n`;
}

/** The spec as the kit holds it: its copy by file name, or "the spec" when the kit holds none. */
function specName(input: DocsInput): string {
  return input.specCopy ? `\`${input.specCopy}\`` : "the spec";
}

export function maintainingText(input: DocsInput): string {
  const { identity } = input.model;
  const npm = input.install.publishable ? `The npm name is \`${identity.packages.npm}\`.` : `The npm name is not declared yet, so \`package.json\` says \`"private": true\` and the docs print install lines that build from this folder. Set \`publish.npm.name\` in \`lockstep.yaml\` to publish under your own name.`;
  return `${[
    `# Maintaining the ${identity.product} kit`,
    "",
    "This page is for the team that owns and releases this folder. Users read `README.md`.",
    "",
    "## Ownership",
    "",
    `You own this folder. Nothing in it calls Lockstep at run time. Keep keys in the environment and out of the folder. ${npm} The Python import is \`${identity.packages.pyImport}\`; the Go module is \`${identity.packages.goModule}\`.`,
    "",
    "## Regenerate",
    "",
    `Keep ${input.specCopy ? `\`${input.specCopy}\`, the copy of the spec this kit was generated from,` : "the spec"} and \`lockstep.yaml\` in this folder. \`lockstep generate\` rewrites the generated files in place; review the diff. \`lockstep generate --previous <old spec>\` also writes a changelog entry and a migration guide.`,
    "",
    "## Examples and their outputs",
    "",
    "Every code block in the docs is a tagged region of a program under `examples/`, listed in `examples/catalog.yaml`. `lockstep parity` runs each one on every surface against the stand-in server. `lockstep parity --record` writes `examples/recordings.json`; the next `lockstep generate` prints each recorded output that still matches its operation's contract, and leaves out any that does not.",
    "",
    "## Verify",
    "",
    "`lockstep verify` fails when a generated file is stale against the spec or was edited by hand. `lockstep check` sends the spec's cases through every surface of this kit against the stand-in server and judges each exchange against the spec.",
    "",
    "## Publish",
    "",
    "`lockstep publish` builds the packages and shows what would upload; add `--live` to publish them with your own registry credentials. `ci/lockstep.yml` runs verify and check on every pull request when this kit is its own repository.",
    "",
    `The first release from CI reads a reviewed \`.lockstep-initial-release.json\` at the root of this folder. Commit it with exactly this content: \`${initialReleaseAttestation(input)}\`. It binds the first release to this version and to the digest of this API's graph, the \`irSha256\` of \`release-manifest.json\`. Later runs read the previous \`release-manifest.json\` from Git history and ignore the file.`,
    "",
    "## Maintenance",
    "",
    "On every spec change:",
    "",
    `1. Update ${specName(input)}.`,
    "2. `lockstep generate --previous <old spec>` writes the new files, a changelog entry and the migration guide.",
    "3. `lockstep check` runs the spec's cases through every surface against the stand-in server.",
    "4. `lockstep diff --observe` records predicted drift.",
    "5. `lockstep audit` compares published clients to live HTTP after adapters are wired.",
    "",
    "## Limits",
    "",
    "This kit ships generated surfaces. It does not claim to beat a hand-written SDK. `lockstep check` samples the spec's cases; it is evidence about those cases, not about every call.",
  ].join("\n")}\n`;
}

/**
 * The first-release attestation the kit's release job reads when there is no earlier release manifest
 * (src/ci-workflow.ts): the release version and the hex of the graph digest, the irSha256 of release-manifest.json.
 */
function initialReleaseAttestation(input: DocsInput): string {
  const { model } = input;
  const irSha256 = model.graph.slice("sha256:".length);
  return JSON.stringify({ format: 1, initialRelease: true, version: model.identity.version, irSha256, irFormat: IR_FORMAT }).replace(/":/g, '": ').replace(/,"/g, ', "');
}
