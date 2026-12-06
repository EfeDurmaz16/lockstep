// The kit CI jobs for the agent surfaces (design-pr7 4.10, stage m2): added to ci/lockstep.yml only under a
// contract renderer, pinned, read-only, and the shell they run is checked by bash and run on synthetic results.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { afterAll, describe, expect, it } from "vitest";
import { ACTION_PINS, renderReleaseWorkflow, type ReleaseWorkflowOptions } from "../src/ci-workflow.js";
import { KIT_CI_PINS, mcpJob } from "../src/surfaces/kit-ci.js";
import { installPlan } from "../src/surfaces/mcp/install.js";
import { HARBOR, writeMcpKit } from "./fixtures/kit-mcp/generate.js";

const scratch = mkdtempSync(join(tmpdir(), "surfaces-install-ci-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const identity = {
  bins: { cli: "harbor", mcp: "harbor-mcp" },
  packages: { npm: "harbor", pypi: "harbor", pyImport: "harbor", goModule: "example.com/harbor", goPackage: "harbor" },
  credentialEnv: "HARBOR_API_KEY",
  baseUrlEnv: "HARBOR_BASE_URL",
  extraCredentialEnv: {},
};
const BASE: ReleaseWorkflowOptions = {
  publish: { version: "0.1.0" },
  names: { npm: "harbor", npmBin: "harbor", pythonDistribution: "harbor", pythonImport: "harbor" },
  auth: true,
  credentialEnv: "HARBOR_API_KEY",
  baseUrlEnv: "HARBOR_BASE_URL",
};
const unpublished = installPlan(identity, { npm: false, pypi: false });
const published = installPlan({ ...identity, packages: { ...identity.packages, npm: "@acme/harbor" } }, { npm: true, pypi: false });

interface Step { name?: string; uses?: string; run?: string; env?: Record<string, string> }
interface Job { if?: string; needs?: string[]; permissions: Record<string, string>; steps: Step[] }
const jobsOf = (yaml: string) => (parse(yaml) as { jobs: Record<string, Job> }).jobs;

describe("ci/lockstep.yml", () => {
  it("is unchanged without a contract renderer", () => {
    const legacy = renderReleaseWorkflow(BASE);
    expect(renderReleaseWorkflow({ ...BASE, agentSurfaces: { identity, plan: unpublished, renderers: { cli: "legacy", mcp: "legacy" } } })).toBe(legacy);
    expect(Object.keys(jobsOf(legacy))).not.toContain("mcp");
  });

  it("adds a read-only, pinned job per contract surface after verify", () => {
    const both = jobsOf(renderReleaseWorkflow({ ...BASE, agentSurfaces: { identity, plan: unpublished, renderers: { cli: "contract", mcp: "contract" } } }));
    const onlyMcp = jobsOf(renderReleaseWorkflow({ ...BASE, agentSurfaces: { identity, plan: unpublished, renderers: { cli: "legacy", mcp: "contract" } } }));
    expect(Object.keys(onlyMcp)).toContain("mcp");
    expect(Object.keys(onlyMcp)).not.toContain("cli");
    for (const id of ["cli", "mcp"]) {
      const job = both[id]!;
      expect(job.permissions).toEqual({ contents: "read" });
      expect(job.needs).toEqual(["verify"]);
      expect(job.if).toBe("github.event_name != 'schedule'");
      // YAML drops the "# vX" comment after a pin.
      expect(job.steps[0]!.uses).toBe(ACTION_PINS.checkout.split(" #")[0]);
      expect(job.steps[1]!.uses).toBe(ACTION_PINS.setupNode.split(" #")[0]);
      for (const step of job.steps) if (step.uses) expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
      for (const step of job.steps) {
        if (!step.run) continue;
        const syntax = spawnSync("bash", ["-n"], { input: step.run, encoding: "utf8" });
        expect(syntax.status, `${id} / ${step.name}: ${syntax.stderr}`).toBe(0);
      }
    }
    expect(both.cli!.steps.at(-1)!.run).toContain("./node_modules/.bin/harbor --help");
  });

  it("runs the printed command: npx -p offline when published, the bin and the from-source line otherwise", () => {
    const stepsOf = (plan: typeof unpublished) => mcpJob(identity, plan, KIT_CI_PINS, { checkout: "c", setupNode: "s", nodeVersion: "26.7.0" }).steps;
    const runs = (plan: typeof unpublished) => stepsOf(plan).map((step) => step.run ?? "").join("\n");
    const pub = runs(published);
    expect(pub).toMatch(/^node -e '.*' -- env npm_config_offline=true npx -y -p @acme\/harbor harbor-mcp$/m);
    const src = runs(unpublished);
    expect(src).not.toMatch(/npx -y -p|npx -y harbor/);
    expect(src).toMatch(/^node -e '.*' -- \.\/node_modules\/\.bin\/harbor-mcp$/m);
    expect(src).toMatch(/^node -e '.*' -- node bin\/harbor-mcp\.mjs$/m);
    for (const plan of [published, unpublished]) {
      const smokes = stepsOf(plan).filter((step) => step.run?.includes("tools/list"));
      expect(smokes.length).toBe(plan === published ? 1 : 2);
      for (const step of smokes) expect(step.env).toEqual({ HARBOR_API_KEY: "ci-placeholder", HARBOR_BASE_URL: "http://127.0.0.1:9" });
    }
    const { repo, commit } = KIT_CI_PINS.conformance;
    for (const text of [pub, src]) {
      expect(text).toContain(`git -C "$RUNNER_TEMP/mcp-conformance" fetch -q --depth 1 ${repo} ${commit}`);
      expect(text).toContain("npm ci --ignore-scripts --no-audit --no-fund");
      for (const revision of KIT_CI_PINS.requirements) expect(text).toContain(`node "$RUNNER_TEMP/mcp-conformance/dist/index.js" server --url http://127.0.0.1:18765/mcp --requirements ${revision}`);
      // The job fetches no tool by name from the registry: npx starts only the project's own published package.
      const asked = [...text.matchAll(/npx -y (?:-p )?(\S+)/g)].map((match) => match[1]);
      expect(asked).toEqual(text === pub ? ["@acme/harbor"] : []);
    }
  });

  it("builds the conformance suite gate G7-01 builds: the same repository, commit, version and revisions", () => {
    const gate = JSON.parse(readFileSync("bench/data/gates/pr7.json", "utf8")) as { conformance: { repo: string; commit: string; version: string; requirements: string[] } };
    expect(KIT_CI_PINS.conformance).toEqual({ repo: gate.conformance.repo, commit: gate.conformance.commit, version: gate.conformance.version });
    expect(KIT_CI_PINS.requirements).toEqual(gate.conformance.requirements);
  });

  it("refuses a bin, package name, repository or commit that is not safe in a shell line", () => {
    const actions = { checkout: "c", setupNode: "s", nodeVersion: "26" };
    expect(() => mcpJob({ ...identity, bins: { cli: "harbor", mcp: "harbor;rm" } }, unpublished, KIT_CI_PINS, actions)).toThrow(/not safe/);
    const bad = { ...published, command: ["npx", "-y", "-p", "$(id)", "harbor-mcp"] };
    expect(() => mcpJob(identity, bad, KIT_CI_PINS, actions)).toThrow(/not safe/);
    const suite = KIT_CI_PINS.conformance;
    expect(() => mcpJob(identity, unpublished, { ...KIT_CI_PINS, conformance: { ...suite, commit: "main" } }, actions)).toThrow(/commit "main" is not safe/);
    expect(() => mcpJob(identity, unpublished, { ...KIT_CI_PINS, conformance: { ...suite, repo: "https://example.com/x;id" } }, actions)).toThrow(/repository .* is not safe/);
  });
});

describe("the verdict scripts the job runs", () => {
  const job = mcpJob(identity, unpublished, KIT_CI_PINS, { checkout: "c", setupNode: "s", nodeVersion: "26" });
  const conformance = job.steps.at(-1)!.run!.split("\n").find((line) => line.startsWith("node -e"))!.replace(/ \|\| \{ cat server\.log; exit 1; \}$/, "");
  const smoke = job.steps.find((step) => step.run?.includes("tools/list"))!.run!.split("\n").find((line) => line.startsWith("node -e"))!;
  /** The job's stdio client line, pointed at another server command. */
  const smokeAt = (argv: string) => `${smoke.slice(0, smoke.lastIndexOf(" -- "))} -- ${argv}`;

  function run(line: string, files: Record<string, unknown>): number {
    const dir = mkdtempSync(join(scratch, "verdict-"));
    for (const [path, value] of Object.entries(files)) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), JSON.stringify(value));
    }
    return spawnSync("bash", ["-c", line], { cwd: dir, encoding: "utf8" }).status ?? -1;
  }

  it("fails the conformance step on a FAILURE or a revision with no checks", () => {
    const ok = [{ id: "server-initialize", status: "SUCCESS" }];
    const [first, second] = KIT_CI_PINS.requirements;
    expect(run(conformance, { [`conformance/${first}/a/checks.json`]: ok, [`conformance/${second}/b/checks.json`]: ok })).toBe(0);
    expect(run(conformance, { [`conformance/${first}/a/checks.json`]: ok, [`conformance/${second}/b/checks.json`]: [...ok, { id: "tools-list", status: "FAILURE" }] })).toBe(1);
    expect(run(conformance, { [`conformance/${first}/a/checks.json`]: ok })).toBe(1);
  });

  it("passes the tools/list step on a generated kit's MCP server over stdio", () => {
    const kit = join(scratch, "harbor-kit");
    writeMcpKit(HARBOR, kit);
    const env = { PATH: process.env.PATH ?? "", ...job.steps.find((step) => step.run?.includes("tools/list"))!.env };
    const result = spawnSync("bash", ["-c", smokeAt("node bin/harbor-mcp.mjs")], { cwd: kit, env, encoding: "utf8", timeout: 60_000 });
    expect(result.stderr).not.toMatch(/exited|no tools|not JSON-RPC|failed/);
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^\d+ tools\n$/);
  }, 120_000);

  it("fails the tools/list step on an empty list, an error, a server that exits, or a line that is not JSON-RPC", () => {
    const server = (answer: string) => {
      const file = join(mkdtempSync(join(scratch, "standin-")), "server.cjs");
      writeFileSync(file, [
        'const rl = require("readline").createInterface({ input: process.stdin });',
        'rl.on("line", (line) => { const m = JSON.parse(line); if (m.id === undefined) return;',
        `  const tools = (n) => ({ jsonrpc: "2.0", id: m.id, result: { tools: Array.from({ length: n }, (_, i) => ({ name: "t" + i, inputSchema: { type: "object" } })) } });`,
        '  const init = { jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "s", version: "1" } } };',
        `  ${answer} });`,
      ].join("\n"));
      return spawnSync("bash", ["-c", smokeAt(`node ${file}`)], { encoding: "utf8", timeout: 30_000 });
    };
    const ok = server('console.log(JSON.stringify(m.method === "initialize" ? init : tools(2)));');
    expect([ok.status, ok.stdout]).toEqual([0, "2 tools\n"]);
    const empty = server('console.log(JSON.stringify(m.method === "initialize" ? init : tools(0)));');
    expect([empty.status, empty.stderr]).toEqual([1, expect.stringContaining("tools/list returned no tools")]);
    const error = server('console.log(JSON.stringify(m.method === "initialize" ? init : { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "no" } }));');
    expect([error.status, error.stderr]).toEqual([1, expect.stringContaining("request 2 failed")]);
    const exits = server('if (m.method === "initialize") console.log(JSON.stringify(init)); else process.exit(3);');
    expect([exits.status, exits.stderr]).toEqual([1, expect.stringContaining("the server exited (3)")]);
    const noisy = server('console.log("starting harbor"); console.log(JSON.stringify(init));');
    expect([noisy.status, noisy.stderr]).toEqual([1, expect.stringContaining("stdout is not JSON-RPC: starting harbor")]);
  });
});
