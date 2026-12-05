// The contract CLI on the Harbor kit as `lockstep generate` writes it (design-pr7 5.5), against the reference server.
//
// Ported at stage x1-switch-cut from the legacy cli.ts cases. Deleted, with the case that covers each now:
// - "emits a real completion script per shell (CLI-05)": test/kit-cli-behavior.test.ts "emits bash, zsh, fish, and
//   powershell scripts that call back into the CLI" and test/kit-cli-front.test.ts "prints a script per shell and
//   completes groups, flags and enum values offline".
// - "exits 4 with a JSON auth error when the API rejects the credential (CLI-03)": test/kit-cli-behavior.test.ts
//   "separates success, usage, API failure, and auth" and "reports an SDK auth refusal as exit 4".
// The camelCase spelling of a two-word command is gone by design (design-pr7 5.5): the case now checks that it is
// refused with a suggestion instead of run.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scoreDirectory } from "../bench/lab/dx-score.js";
import { startReferenceServer } from "../src/serve.js";
import { errorDoc, writeContractKit, type ContractKit } from "./fixtures/kit-cli/kit.js";
import { seededIds } from "./helpers/reference.js";
import { specView } from "./helpers/kit-gen.js";


const SPEC = "examples/harbor/openapi.yaml";
let harbor: ContractKit;

beforeAll(() => {
  harbor = writeContractKit(SPEC);
}, 120_000);

afterAll(() => harbor?.cleanup());

/** Runs the kit's CLI with pipes (not a terminal). */
function runCli(args: readonly string[], env: Record<string, string> = {}): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const home = mkdtempSync(join(tmpdir(), "lockstep-cli-behavior-home-"));
    const child = spawn(process.execPath, [harbor.bin, ...args], { env: { PATH: process.env.PATH ?? "", HOME: home, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error("cli timed out"));
    }, 15_000);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      rmSync(home, { recursive: true, force: true });
      done({ status, stdout, stderr });
    });
  });
}

describe("generated CLI behavior", () => {
  it("groups root and group help by resource without duplicate commands", async () => {
    const root = await runCli(["--help"]);
    expect(root.status).toBe(0);
    const groups = [...root.stdout.matchAll(/(\S+) \(\d+\)/g)].map((match) => match[1]);
    expect(groups).toContain("orders");
    expect(new Set(groups).size).toBe(groups.length);
    const group = await runCli(["orders", "--help"]);
    expect(group.status).toBe(0);
    const commands = group.stdout.split("\n").filter((line) => /^  \S/.test(line)).map((line) => line.trim().split(/\s{2,}/)[0]);
    expect(commands).toEqual(expect.arrayContaining(["list", "get", "create", "items"]));
    expect(new Set(commands).size).toBe(commands.length);
  });

  it("writes CLI --json equal to JSON.stringify of the SDK result (claim 2)", async () => {
    const server = await startReferenceServer(specView("harbor", readFileSync(SPEC, "utf8")));
    try {
      const sdk = (await import(pathToFileURL(join(harbor.dir, "dist/sdk/index.mjs")).href)) as Record<string, unknown>;
      const Client = sdk.HarborClient as new (options: { baseUrl: string; apiKey: string }) => {
        customers: { get(id: string): Promise<unknown>; list(): Promise<unknown> };
      };
      const client = new Client({ baseUrl: server.url, apiKey: server.token });
      const env = { [harbor.identity.baseUrlEnv]: server.url, [harbor.identity.credentialEnv]: server.token };
      const [id] = await seededIds(server, "/v1/customers");
      const got = await client.customers.get(id!);
      const listed = await client.customers.list();
      const cliGet = await runCli(["customers", "get", id!, "--json"], env);
      const cliList = await runCli(["customers", "list", "--json"], env);
      const again = await runCli(["customers", "get", "--id", id!, "--json"], env);
      expect(cliGet.status, cliGet.stderr).toBe(0);
      expect(cliGet.stderr).toBe("");
      expect(cliGet.stdout).toBe(`${JSON.stringify(got)}\n`);
      expect(cliList.status, cliList.stderr).toBe(0);
      // A list under --json is {data, next}: data is the page the SDK returns.
      expect(JSON.stringify((JSON.parse(cliList.stdout) as { data: unknown }).data)).toBe(JSON.stringify(listed));
      expect(again.stdout).toBe(cliGet.stdout);
    } finally {
      await server.close();
    }
  });

  it("shows a two-word command in kebab-case and refuses the camelCase spelling with a suggestion", async () => {
    const help = await runCli(["orders", "items", "--help"]);
    expect(help.status).toBe(0);
    expect(help.stdout).toMatch(/^\s+list\s/m);
    const camel = await runCli(["orders", "listItems", "ord_1"]);
    expect(camel.status).toBe(2);
    expect(errorDoc(camel.stderr)).toMatchObject({ cause: "usage", sent: "none" });
    expect(camel.stderr).toContain("listItems");
    const near = await runCli(["orders", "lst"]);
    expect(near.status).toBe(2);
    // One question mark ends the suggestion; no period follows it.
    expect(errorDoc(near.stderr)?.error).toBe('unknown command "lst" for harbor orders; did you mean harbor orders list, harbor orders get? Nothing was sent.');
  });

  it("scores Harbor CLI-05 pass", () => {
    const report = scoreDirectory(harbor.dir);
    expect(report.results.find((row) => row.id === "CLI-05")?.status).toBe("pass");
    expect(report.surfaces.CLI?.fail).toEqual([]);
  });
});
