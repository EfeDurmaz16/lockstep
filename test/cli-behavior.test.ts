import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { seededIds } from "./helpers/reference.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { writeGenerated } from "../src/write.js";
import { scoreDirectory } from "../bench/lab/dx-score.js";
import { startReferenceServer } from "../src/serve.js";
import { cliProcessEnv } from "../src/cli-kit/model.js";

const spec = readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8");
const ir = parseOpenApi("harbor", spec);

function writeHarborCli(): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-cli-"));
  writeGenerated(dir, generateSurfaces(ir).files);
  for (const name of ["sdk.ts", "cli.ts"] as const) {
    const js = ts.transpileModule(readFileSync(join(dir, name), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      fileName: name,
    }).outputText;
    writeFileSync(join(dir, name.replace(".ts", ".js")), js);
  }
  return dir;
}

function runCli(dir: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [join(dir, "cli.js"), ...args], {
      env: { ...process.env, ...env },
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error("cli timed out"));
    }, 15_000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      done({ status, stdout, stderr });
    });
  });
}

describe("generated CLI behavior", () => {
  it("groups root and resource help by semantic namespace without duplicate verbs", async () => {
    const dir = writeHarborCli();
    const root = await runCli(dir, ["--help"]);
    expect(root.status).toBe(0);
    const orderLines = root.stdout.split("\n").filter((line) => /^\s*orders\s{2,}/.test(line));
    expect(orderLines).toHaveLength(1);
    const verbs = (orderLines[0] ?? "").trim().split(/\s{2,}/)[1]?.split(", ") ?? [];
    expect(new Set(verbs).size).toBe(verbs.length);
    const resource = await runCli(dir, ["orders", "--help"]);
    expect(resource.status).toBe(0);
    const commands = resource.stdout.split("\n").filter((line) => /^  \w/.test(line) && !line.trimStart().startsWith("orders "));
    expect(new Set(commands).size).toBe(commands.length);
  });

  it("emits a real completion script per shell (CLI-05)", async () => {
    const dir = writeHarborCli();
    // The scripts call back into the CLI (`harbor __complete ...`), so the words come from the command table.
    const bash = await runCli(dir, ["completion", "bash"]);
    expect(bash.status).toBe(0);
    expect(bash.stderr).toBe("");
    expect(bash.stdout).toContain("complete -o default -F _harbor harbor");
    expect(bash.stdout).toContain("harbor __complete");
    const zsh = await runCli(dir, ["completion", "zsh"]);
    expect(zsh.status).toBe(0);
    expect(zsh.stdout).toContain("#compdef harbor");
    expect(zsh.stdout).toContain("compdef _harbor harbor");
    const fish = await runCli(dir, ["completion", "fish"]);
    expect(fish.status).toBe(0);
    expect(fish.stdout).toContain("complete -c harbor -f");
    const words = await runCli(dir, ["__complete", "cus"]);
    expect(words.stdout).toBe("customers\n");
    const pwsh = await runCli(dir, ["completion", "powershell"]);
    expect(pwsh.status).toBe(0);
    expect(pwsh.stdout).toContain("Register-ArgumentCompleter");
    const bad = await runCli(dir, ["completion", "cmd"]);
    expect(bad.status).toBe(2);
    expect(bad.stdout).toBe("");
  });

  it("writes CLI --json equal to JSON.stringify of the SDK result (claim 2)", async () => {
    const dir = writeHarborCli();
    const server = await startReferenceServer(ir);
    try {
      const mod = await import(pathToFileURL(join(dir, "sdk.js")).href);
      const Client = mod[clientClassName(ir)] as new (opts: { baseUrl: string; apiKey?: string }) => {
        customers: { get: (id: string) => Promise<unknown>; list: () => Promise<unknown> };
      };
      const client = new Client({ baseUrl: server.url, apiKey: server.token });
      const env = cliProcessEnv(generateSurfaces(ir).files, server.url, server.token);
      const [id] = await seededIds(server, "/v1/customers");
      const got = await client.customers.get(id!);
      const listed = await client.customers.list();
      const cliGet = await runCli(dir, ["customers", "get", id!, "--json"], env);
      const cliList = await runCli(dir, ["customers", "list", "--json"], env);
      const again = await runCli(dir, ["customers", "get", "--id", id!, "--json"], env);
      expect(cliGet.status).toBe(0);
      expect(cliGet.stderr).toBe("");
      expect(cliGet.stdout).toBe(`${JSON.stringify(got)}\n`);
      expect(cliList.status).toBe(0);
      expect(cliList.stdout).toBe(`${JSON.stringify(listed)}\n`);
      expect(again.stdout).toBe(cliGet.stdout);
    } finally {
      await server.close();
    }
  });

  it("shows a two-word command in kebab-case and still runs the camelCase spelling", async () => {
    const dir = writeHarborCli();
    const server = await startReferenceServer(ir);
    try {
      const env = cliProcessEnv(generateSurfaces(ir).files, server.url, server.token);
      const help = await runCli(dir, ["orders", "--help"]);
      expect(help.stdout).toContain("list-items");
      expect(help.stdout).not.toContain("listItems");
      const listed = JSON.parse((await runCli(dir, ["orders", "list", "--json"], env)).stdout) as Array<{ id: string }> | { data: Array<{ id: string }> };
      const id = (Array.isArray(listed) ? listed : listed.data)[0]!.id;
      const kebab = await runCli(dir, ["orders", "list-items", id, "--json"], env);
      const camel = await runCli(dir, ["orders", "listItems", id, "--json"], env);
      expect(kebab.status, kebab.stderr).toBe(0);
      expect(kebab.stderr).toBe("");
      expect(camel.status, camel.stderr).toBe(0);
      expect(camel.stdout).toBe(kebab.stdout);
      const unknown = await runCli(dir, ["orders", "list-item"], env);
      expect(unknown.status).toBe(2);
      expect(unknown.stderr).toContain("list-item");
    } finally {
      await server.close();
    }
  });

  it("exits 4 with a JSON auth error when the API rejects the credential (CLI-03)", async () => {
    const dir = writeHarborCli();
    const server = await startReferenceServer(ir);
    try {
      const [id] = await seededIds(server, "/v1/customers");
      const result = await runCli(dir, ["customers", "get", id!, "--json"], cliProcessEnv(generateSurfaces(ir).files, server.url, "wrong"));
      expect(result.status).toBe(4);
      expect(result.stdout).toBe("");
      expect(JSON.parse(result.stderr)).toMatchObject({ status: 401, reason: "unauthenticated", exit_code: 4 });
    } finally {
      await server.close();
    }
  });

  it("scores Harbor CLI-05 pass", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-clidex-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    const report = scoreDirectory(dir);
    expect(report.results.find((row) => row.id === "CLI-05")?.status).toBe("pass");
    expect(report.surfaces.CLI?.fail).toEqual([]);
  });
});
