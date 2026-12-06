/**
 * How a kit's MCP server is installed and started (design-pr7 5.13, founder default D9). A kit prints a registry
 * command only when the project declared its own npm name (publish.npm.name); until then every install line is a
 * from-source line run in the kit folder, so no document names a package the owner may not control. The README's
 * static install fence and the fence lint read this one plan, and so do the client configuration blocks and the
 * MCP registry manifest (stage m2).
 *
 * The kit's package has two bins, the CLI and the MCP server. `npx -y <name> <bin>` runs the package's default bin
 * (the CLI) with <bin> as its argument, so every registry command names the package with -p and the bin after it.
 */
import type { KitIdentity } from "../../client/model.js";
import type { GenerationInputs } from "../../kit/inputs.js";
import { shellWord } from "../../ci-workflow.js";
import { mcpBinPath } from "../layout.js";

export interface InstallPlan {
  /** The project declared its npm name: the kit may print registry commands under it. */
  readonly publishable: boolean;
  readonly npmName?: string;
  /** The command that starts the MCP server from the registry, as argv; empty when the kit is not publishable. */
  readonly command: readonly string[];
  /** The lines that build and start the server from the kit folder, in order. */
  readonly fromSource: readonly string[];
  /** The registry lines that install the SDK packages: only names the project declared. */
  readonly packages: readonly string[];
  /** The environment names the server reads. */
  readonly env: readonly string[];
}

type PlanIdentity = Pick<KitIdentity, "bins" | "packages" | "credentialEnv" | "baseUrlEnv" | "extraCredentialEnv">;

export function installPlan(identity: PlanIdentity, registries: GenerationInputs["options"]["registries"]): InstallPlan {
  const publishable = registries.npm;
  return {
    publishable,
    ...(publishable ? { npmName: identity.packages.npm } : {}),
    command: publishable ? ["npx", "-y", "-p", identity.packages.npm, identity.bins.mcp] : [],
    fromSource: ["npm install", "npm run build", `node ${mcpBinPath(identity)}`],
    packages: [
      ...(registries.npm ? [`npm install ${identity.packages.npm}`] : []),
      ...(registries.pypi ? [`pip install ${identity.packages.pypi}`] : []),
    ],
    env: [identity.credentialEnv, ...Object.values(identity.extraCredentialEnv), identity.baseUrlEnv],
  };
}

/**
 * Every line the plan allows in a static install fence (design-pr7 5.11): the registry command, the from-source
 * lines and the package lines. The client commands are not install lines; the documents print them as list items
 * (`clientLines`), outside any fence.
 */
export function installLines(plan: InstallPlan): ReadonlySet<string> {
  return new Set([...(plan.command.length ? [plan.command.join(" ")] : []), ...plan.fromSource, ...plan.packages]);
}

/** The one-line client commands as Markdown list items, each in a code span. `only` picks clients by name. */
export function clientLines(clients: ClientConfigs, only: readonly ("Claude Code" | "Codex" | "VS Code")[] = ["Claude Code", "Codex", "VS Code"]): string[] {
  const lines = { "Claude Code": clients.claudeCode, Codex: clients.codex, "VS Code": clients.vscodeCommand } as const;
  return only.map((client) => `- ${client}: \`${lines[client]}\``);
}

export interface ClientConfigs {
  /** `claude mcp add ...`, one shell line. From source it is run in the kit folder. */
  readonly claudeCode: string;
  /** `codex mcp add ...`, one shell line. From source it is run in the kit folder. */
  readonly codex: string;
  /** `code --add-mcp '...'`, one shell line. From source it is run in the kit folder. */
  readonly vscodeCommand: string;
  /** A Cursor install link. Only for a publishable kit: a link carries no folder, so it cannot start a server from source. */
  readonly cursorDeeplink?: string;
  /** A VS Code install link, under the same rule. */
  readonly vscodeDeeplink?: string;
  /** The `mcpServers` JSON block most clients read, with placeholders for the folder and the credentials. */
  readonly generic: string;
}

type ClientIdentity = Pick<KitIdentity, "slug" | "bins" | "credentialEnv" | "extraCredentialEnv">;

/**
 * The client configuration for each supported client (cut C7: Claude Code, Cursor, VS Code, Codex and a generic
 * block). Registry forms appear only for a publishable kit, and only under the name the project declared. The
 * credential is passed by reference wherever the client supports one (Cursor and VS Code read `${env:NAME}` at
 * start); the shell lines expand the caller's own env var when the line runs. `env` overrides the names passed,
 * for an API that needs no credential.
 */
export function clientConfigs(identity: ClientIdentity, plan: InstallPlan, options: { readonly env?: readonly string[] } = {}): ClientConfigs {
  const name = identity.slug;
  const env = options.env ?? [identity.credentialEnv, ...Object.values(identity.extraCredentialEnv)];
  const published = plan.publishable && plan.command.length > 0;
  const launchPath = `bin/${identity.bins.mcp}.mjs`;
  // The argv a client stores. From source the path is absolute: the shell lines put the kit folder ("$PWD") in front.
  const [command, ...args] = published ? plan.command : ["node", launchPath];
  const shellArgv = published ? plan.command.map(shellWord) : ["node", `"$PWD/${launchPath}"`];
  const envFlags = env.map((variable) => `--env ${variable}="$${variable}"`);
  const claudeCode = ["claude", "mcp", "add", "--transport", "stdio", ...envFlags, name, "--", ...shellArgv].join(" ");
  const codex = ["codex", "mcp", "add", name, ...envFlags, "--", ...shellArgv].join(" ");
  const byReference = Object.fromEntries(env.map((variable) => [variable, `\${env:${variable}}`]));
  const stdio = (argv: readonly string[]) => ({ type: "stdio", command: argv[0], args: argv.slice(1), ...(env.length ? { env: byReference } : {}) });
  const vscodeJson = JSON.stringify({ name, ...stdio(published ? plan.command : ["node", `${PWD_MARK}/${launchPath}`]) });
  const vscodeCommand = `code --add-mcp ${singleQuoted(vscodeJson).replace(PWD_MARK, `'"$PWD"'`)}`;
  const configs: ClientConfigs = {
    claudeCode,
    codex,
    vscodeCommand,
    ...(published
      ? {
        cursorDeeplink: `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(name)}&config=${encodeURIComponent(
          Buffer.from(JSON.stringify({ command, args, ...(env.length ? { env: byReference } : {}) })).toString("base64"),
        )}`,
        vscodeDeeplink: `https://insiders.vscode.dev/redirect/mcp/install?name=${encodeURIComponent(name)}&config=${encodeURIComponent(
          JSON.stringify(stdio(plan.command)),
        )}`,
      }
      : {}),
    generic: `${JSON.stringify(
      {
        mcpServers: {
          [name]: {
            command,
            args: published ? args : [`/path/to/kit/${launchPath}`],
            ...(env.length ? { env: Object.fromEntries(env.map((variable) => [variable, `<your ${variable}>`])) } : {}),
          },
        },
      },
      null,
      2,
    )}`,
  };
  return configs;
}

/** Stands for the kit folder inside the quoted JSON; replaced by the shell's "$PWD" after quoting. JSON keeps it as is. */
const PWD_MARK = "{{kit-folder}}";

function singleQuoted(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}


/** The schema version server.json is written and tested against (pinned; see test/fixtures/kit-mcp-auth/). */
export const SERVER_SCHEMA_URL = "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json";

export interface ServerJsonFacts {
  /** publish.repository: an https GitHub URL. The registry namespace io.github.<owner> comes from it. */
  readonly repository?: string;
  readonly product?: string;
}

/**
 * The MCP registry manifest (server.json), or undefined when the kit may not name a registry package: the project
 * declared no npm name (D9), or no GitHub repository to derive the io.github.<owner> namespace from. The npm
 * package must carry the same name in package.json `mcpName` for the registry to accept it.
 */
export function serverJson(identity: Pick<KitIdentity, "slug" | "product" | "version" | "bins" | "credentialEnv" | "extraCredentialEnv" | "baseUrlEnv">, plan: InstallPlan, facts: ServerJsonFacts): string | undefined {
  if (!plan.publishable || !plan.npmName) return undefined;
  const owner = githubOwnerOf(facts.repository);
  if (!owner || !facts.repository) return undefined;
  const product = facts.product ?? identity.product;
  const secret = (name: string, description: string) => ({ name, description, isRequired: true, isSecret: true, format: "string" });
  const manifest = {
    $schema: SERVER_SCHEMA_URL,
    name: serverName(owner, identity.slug),
    title: clip(product, 100),
    description: clip(`MCP server for the ${product} API, generated from its OpenAPI description`, 100),
    repository: { url: facts.repository, source: "github" },
    version: identity.version,
    packages: [
      {
        registryType: "npm",
        registryBaseUrl: "https://registry.npmjs.org",
        identifier: plan.npmName,
        version: identity.version,
        runtimeHint: "npx",
        // npx -y -p <name>@<version> <mcp bin>: the package's default bin is the CLI, so the MCP bin is named after it.
        runtimeArguments: [{ type: "positional", value: "-y" }, { type: "positional", value: "-p" }],
        packageArguments: [{ type: "positional", value: identity.bins.mcp }],
        transport: { type: "stdio" },
        environmentVariables: [
          secret(identity.credentialEnv, `The ${product} API credential`),
          ...Object.entries(identity.extraCredentialEnv).map(([scheme, name]) => secret(name, `The ${scheme} credential, sent with the primary one`)),
          { name: identity.baseUrlEnv, description: `Overrides the ${product} API base URL`, isRequired: false, format: "string" },
        ],
      },
    ],
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** The registry name: io.github.<owner>/<slug>, within the schema's pattern. */
export function serverName(owner: string, slug: string): string {
  return `io.github.${owner}/${slug.replace(/[^A-Za-z0-9._-]/g, "-")}`;
}

/**
 * The GitHub owner of an https repository URL (https://github.com/<owner>/<repo>), in the case it was written. Read
 * here rather than through src/org/registry.ts githubRepoOf, which would load the registry client (and the yaml
 * package) into every generate start.
 */
function githubOwnerOf(repository: string | undefined): string | undefined {
  if (!repository) return undefined;
  try {
    const url = new URL(repository.trim().replace(/^git\+/, ""));
    if (url.protocol !== "https:" || url.hostname.replace(/^www\./, "") !== "github.com") return undefined;
    const [owner, repo] = url.pathname.split("/").filter(Boolean);
    if (!owner || !repo || !/^[A-Za-z0-9._-]+$/.test(repo.replace(/\.git$/, ""))) return undefined;
    return /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(owner) ? owner : undefined;
  } catch {
    return undefined;
  }
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 3).trimEnd()}...`;
}
