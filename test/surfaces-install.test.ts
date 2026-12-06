// The MCP install plan, the client configuration blocks and the registry manifest (design-pr7 5.13, stage m2).
// Decision D9: a kit names a registry package only under the name the project declared. The shell lines run in a
// real shell, the deeplinks are decoded, and server.json is validated against the registry's pinned schema.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Ajv } from "ajv";
import { afterAll, describe, expect, it } from "vitest";
import type { KitIdentity } from "../src/client/model.js";
import { planClient } from "../src/client/plan.js";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { inputsOf } from "../src/kit/inputs.js";
import { loadProjectFile } from "../src/project.js";
import { clientConfigs, clientLines, installLines, installPlan, serverJson, SERVER_SCHEMA_URL, type ClientConfigs, type InstallPlan } from "../src/surfaces/mcp/install.js";

const ROOT = resolve(".");
const SCHEMA_FILE = join(ROOT, "test/fixtures/kit-mcp-auth/server.schema.2025-12-11.json");
const SCHEMA_SHA256 = "3fba09590c99f61735d234822279f4223fab9e300c0a81e81c91ab62a4114de0";
const cache = process.env.BENCH_CACHE;
/** The install-check gate specs (bench/data/gates/pr7.json): harbor from the repo, the others from the bench cache. */
const SPECS: ReadonlyArray<{ id: string; path: string | undefined }> = [
  { id: "harbor", path: join(ROOT, "examples/harbor/openapi.yaml") },
  { id: "resend", path: cache && join(cache, "specs/e706637116ab3cf6b3ca99854c4cab4933a193c607b2b18b9d79c0cb16c68dd8.yaml") },
  { id: "hetzner-cloud", path: cache && join(cache, "specs/772d662e1336ea01925ba30381f47d5c0e23265767dcf9399983aba3dada082a.json") },
  { id: "adyen-checkout", path: cache && join(cache, "specs/cc68947b5ef67aea4fd87abb9b7b3a2070e7659e81e0f997bb52b85849877f4c.json") },
];

const scratch = mkdtempSync(join(tmpdir(), "surfaces-install-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

interface Built { identity: KitIdentity; registries: { npm: boolean; pypi: boolean }; repository?: string }

/** The identity and registries `generate` would plan for a spec under a project file, built the way inputsOf does. */
function build(spec: string, publish: string): Built {
  const dir = mkdtempSync(join(scratch, "project-"));
  writeFileSync(join(dir, "lockstep.yaml"), `api:\n  spec: ${JSON.stringify(spec)}\n${publish}`);
  const project = loadProjectFile(join(dir, "lockstep.yaml"));
  const text = readFileSync(spec, "utf8");
  const inputs = inputsOf({}, { cwd: dir, project, specOverride: spec, specText: text });
  const model = planClient(graphOfView(legacyApi(spec, { text })), inputs.client, inputs.lock);
  return { identity: model.identity, registries: inputs.options.registries, ...(project.publish?.repository ? { repository: project.publish.repository } : {}) };
}

const PUBLISHED = (id: string) => `publish:\n  repository: https://github.com/Acme-Labs/${id}-kit\n  npm:\n    name: "@acme-labs/${id}"\n  pypi:\n    distribution: acme-${id}\n`;

/** Every package a line or argv names to a registry: npx's -p or first word, npm install, pip install. */
function packagesNamed(argv: readonly string[]): string[] {
  const named: string[] = [];
  const words = argv.map((word) => word.replace(/^['"]|['"]$/g, ""));
  words.forEach((word, index) => {
    if (word === "npx") {
      const rest = words.slice(index + 1);
      const p = rest.findIndex((item) => item === "-p" || item === "--package");
      const first = rest.find((item) => !item.startsWith("-"));
      const name = p >= 0 ? rest[p + 1] : first;
      if (name) named.push(name);
    }
    if ((word === "npm" || word === "pip" || word === "pnpm" || word === "yarn") && ["install", "add", "i"].includes(words[index + 1] ?? "")) {
      for (const item of words.slice(index + 2)) if (!item.startsWith("-")) named.push(item);
    }
  });
  return named;
}

/** The argv of every command a client config would run, from each form the kit prints. */
function commandsOf(plan: InstallPlan, clients: ClientConfigs, manifest: string | undefined): string[][] {
  const shell = (line: string) => line.split(/\s+/);
  const out: string[][] = [plan.command, ...plan.fromSource.map(shell), ...plan.packages.map(shell)].map((argv) => [...argv]);
  for (const line of [clients.claudeCode, clients.codex]) out.push(shell(line.slice(line.indexOf(" -- ") + 4)));
  const vscode = JSON.parse(runShell(`code() { printf '%s' "$2"; }\n${clients.vscodeCommand}`)) as { command: string; args: string[] };
  out.push([vscode.command, ...vscode.args]);
  const generic = JSON.parse(clients.generic) as { mcpServers: Record<string, { command: string; args: string[] }> };
  for (const server of Object.values(generic.mcpServers)) out.push([server.command, ...server.args]);
  if (clients.cursorDeeplink) {
    const config = JSON.parse(Buffer.from(new URL(clients.cursorDeeplink).searchParams.get("config")!, "base64").toString("utf8")) as { command: string; args: string[] };
    out.push([config.command, ...config.args]);
  }
  if (clients.vscodeDeeplink) {
    const config = JSON.parse(new URL(clients.vscodeDeeplink).searchParams.get("config")!) as { command: string; args: string[] };
    out.push([config.command, ...config.args]);
  }
  if (manifest) {
    const npm = (JSON.parse(manifest) as { packages: Array<{ identifier: string; version: string; runtimeHint: string; runtimeArguments: Array<{ value: string }>; packageArguments: Array<{ value: string }> }> }).packages[0]!;
    out.push([npm.runtimeHint, ...npm.runtimeArguments.map((arg) => arg.value), `${npm.identifier}@${npm.version}`, ...npm.packageArguments.map((arg) => arg.value)]);
  }
  return out;
}

function runShell(script: string, cwd = scratch): string {
  return execFileSync("bash", ["-c", script], { cwd, encoding: "utf8", env: { PATH: process.env.PATH ?? "", HARBOR_API_KEY: "k-123" } });
}

describe("no install line or client config names a package the project did not set (D9)", () => {
  for (const { id, path } of SPECS) {
    const present = path !== undefined && existsSync(path);
    it.skipIf(!present)(`${id}: from source without publish.npm.name, under the declared name with it`, () => {
      for (const publish of ["", PUBLISHED(id)]) {
        const { identity, registries, repository } = build(path!, publish);
        const plan = installPlan(identity, registries);
        const clients = clientConfigs(identity, plan);
        const manifest = serverJson(identity, plan, repository ? { repository } : {});
        const declared = publish ? [`@acme-labs/${id}`, `@acme-labs/${id}@${identity.version}`, `acme-${id}`] : [];
        const named = commandsOf(plan, clients, manifest).flatMap(packagesNamed);
        for (const name of named) expect(declared, `${id} names ${name}`).toContain(name);
        if (!publish) {
          expect(named).toEqual([]);
          expect(plan.publishable).toBe(false);
          expect(manifest).toBeUndefined();
          expect(clients.cursorDeeplink).toBeUndefined();
          expect(clients.vscodeDeeplink).toBeUndefined();
          const text = [...installLines(plan), clients.claudeCode, clients.codex, clients.vscodeCommand, clients.generic].join("\n");
          expect(text).not.toMatch(/\bnpx\b|npm install \S|pip install/);
        } else {
          expect(named).toContain(`@acme-labs/${id}`);
          expect(manifest).toBeDefined();
        }
      }
    });
  }
});

describe("the registry command starts the MCP bin, not the CLI", () => {
  it("names the package with -p and the MCP bin after it", () => {
    const { identity, registries } = build(join(ROOT, "examples/harbor/openapi.yaml"), PUBLISHED("harbor"));
    const plan = installPlan(identity, registries);
    expect(plan.command).toEqual(["npx", "-y", "-p", "@acme-labs/harbor", identity.bins.mcp]);
    expect(identity.bins.cli).not.toBe(identity.bins.mcp);
  });
});

describe("client configuration blocks", () => {
  const harbor = join(ROOT, "examples/harbor/openapi.yaml");

  it("from source: each shell line runs in a real shell and stores the kit's absolute launcher path", () => {
    const { identity, registries } = build(harbor, "");
    const plan = installPlan(identity, registries);
    const clients = clientConfigs(identity, plan);
    const kit = mkdtempSync(join(scratch, "kit with space-"));
    const argvOf = (fn: string, line: string) => runShell(`${fn}() { printf '%s\\n' "$@"; }\n${line}`, kit).trimEnd().split("\n");
    const launcher = join(kit, `bin/${identity.bins.mcp}.mjs`);
    const real = (path: string) => path.replace(/^\/private\//, "/");
    const claude = argvOf("claude", clients.claudeCode).map(real);
    expect(claude).toEqual(["mcp", "add", "--transport", "stdio", "--env", `${identity.credentialEnv}=k-123`, identity.slug, "--", "node", real(launcher)]);
    const codex = argvOf("codex", clients.codex).map(real);
    expect(codex).toEqual(["mcp", "add", identity.slug, "--env", `${identity.credentialEnv}=k-123`, "--", "node", real(launcher)]);
    const vscode = JSON.parse(runShell(`code() { printf '%s' "$2"; }\n${clients.vscodeCommand}`, kit)) as Record<string, unknown>;
    expect({ ...vscode, args: (vscode.args as string[]).map(real) }).toEqual({
      name: identity.slug,
      type: "stdio",
      command: "node",
      args: [real(launcher)],
      env: { [identity.credentialEnv]: `\${env:${identity.credentialEnv}}` },
    });
    // The generic block holds placeholders, never a value.
    const generic = JSON.parse(clients.generic) as { mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }> };
    expect(generic.mcpServers[identity.slug]).toEqual({
      command: "node",
      args: [`/path/to/kit/bin/${identity.bins.mcp}.mjs`],
      env: { [identity.credentialEnv]: `<your ${identity.credentialEnv}>` },
    });
    // The one-line commands are list items, never install lines: the docs lint refuses them in an install fence.
    expect(installLines(plan).has(clients.claudeCode)).toBe(false);
    expect(clientLines(clients)).toEqual([`- Claude Code: \`${clients.claudeCode}\``, `- Codex: \`${clients.codex}\``, `- VS Code: \`${clients.vscodeCommand}\``]);
  });

  it("published: the deeplinks carry the npx -p command and the credential by reference", () => {
    const { identity, registries } = build(harbor, PUBLISHED("harbor"));
    const plan = installPlan(identity, registries);
    const clients = clientConfigs(identity, plan);
    const argv = ["-y", "-p", "@acme-labs/harbor", identity.bins.mcp];
    const env = { [identity.credentialEnv]: `\${env:${identity.credentialEnv}}` };
    const cursor = new URL(clients.cursorDeeplink!);
    expect(`${cursor.protocol}//${cursor.host}${cursor.pathname}`).toBe("cursor://anysphere.cursor-deeplink/mcp/install");
    expect(cursor.searchParams.get("name")).toBe(identity.slug);
    expect(JSON.parse(Buffer.from(cursor.searchParams.get("config")!, "base64").toString("utf8"))).toEqual({ command: "npx", args: argv, env });
    const vscode = new URL(clients.vscodeDeeplink!);
    expect(vscode.origin + vscode.pathname).toBe("https://insiders.vscode.dev/redirect/mcp/install");
    expect(JSON.parse(vscode.searchParams.get("config")!)).toEqual({ type: "stdio", command: "npx", args: argv, env });
    const claude = runShell(`claude() { printf '%s\\n' "$@"; }\n${clients.claudeCode}`).trimEnd().split("\n");
    expect(claude.slice(-5)).toEqual(["npx", ...argv]);
    // An API with no credential gets no env at all.
    expect(clientConfigs(identity, plan, { env: [] }).claudeCode).toBe(`claude mcp add --transport stdio ${identity.slug} -- npx -y -p @acme-labs/harbor ${identity.bins.mcp}`);
  });
});

describe("server.json", () => {
  const schema = readFileSync(SCHEMA_FILE);
  const ajv = new Ajv({ strict: false, allErrors: true, formats: { uri: (text: string) => URL.canParse(text) } });
  const validate = ajv.compile(JSON.parse(schema.toString("utf8")) as object);

  it("is checked against the registry schema pinned at 2025-12-11", () => {
    expect(createHash("sha256").update(schema).digest("hex")).toBe(SCHEMA_SHA256);
    expect(SERVER_SCHEMA_URL).toBe((JSON.parse(schema.toString("utf8")) as { $id: string }).$id);
  });

  for (const { id, path } of SPECS) {
    it.skipIf(!(path && existsSync(path)))(`${id}: validates, names the declared package and the io.github namespace`, () => {
      const { identity, registries, repository } = build(path!, PUBLISHED(id));
      const text = serverJson(identity, installPlan(identity, registries), { repository: repository! })!;
      const manifest = JSON.parse(text) as Record<string, unknown>;
      expect(validate(manifest), JSON.stringify(validate.errors)).toBe(true);
      expect(manifest).toMatchObject({
        $schema: SERVER_SCHEMA_URL,
        name: `io.github.Acme-Labs/${identity.slug}`,
        version: identity.version,
        repository: { url: `https://github.com/Acme-Labs/${id}-kit`, source: "github" },
        packages: [{ registryType: "npm", identifier: `@acme-labs/${id}`, version: identity.version, transport: { type: "stdio" } }],
      });
      const secrets = (manifest.packages as Array<{ environmentVariables: Array<{ name: string; isSecret?: boolean }> }>)[0]!.environmentVariables;
      expect(secrets.find((item) => item.name === identity.credentialEnv)?.isSecret).toBe(true);
    });
  }

  it("is not written without a declared npm name or a GitHub repository", () => {
    const harbor = join(ROOT, "examples/harbor/openapi.yaml");
    const unpublished = build(harbor, "publish:\n  repository: https://github.com/acme/harbor\n");
    expect(serverJson(unpublished.identity, installPlan(unpublished.identity, unpublished.registries), { repository: unpublished.repository! })).toBeUndefined();
    const elsewhere = build(harbor, "publish:\n  repository: https://gitlab.com/acme/harbor\n  npm:\n    name: harbor-kit\n");
    expect(serverJson(elsewhere.identity, installPlan(elsewhere.identity, elsewhere.registries), { repository: elsewhere.repository! })).toBeUndefined();
    // A manifest the schema refuses fails the check: the gate is not vacuous.
    expect(validate({ name: "no-namespace", description: "x", version: "1.0.0" })).toBe(false);
  });
});
