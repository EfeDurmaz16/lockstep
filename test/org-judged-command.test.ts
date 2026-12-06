// lockstep org --depth judged end to end on real sockets (design PR 10 section 3.11): a GitHub API recording server
// and a smart-HTTP git server hold an org of two hand-written SDKs (the Harbor node and Python fixtures). The judged
// run clones and reads them, and writes the judged report beside the facts. The judged-only flags are refused at
// another depth, and a wrong judged value is refused, both before any request.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runOrg } from "../src/commands/org.js";
import { judgedExit } from "../src/org/report/fleet-view.js";
import type { JudgedReport } from "../src/org/report/model.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/index.js";
import type { RecordingServer } from "../src/wirekit/index.js";
import { DOCS, SDK, SPEC } from "./fixtures/org-judged/core/harbor.js";
import { registryEndpoints, serve } from "./fixtures/org/scripts.js";
import { fixtureFiles, makeBareRepo, startGitHttpServer, type GitHttpServer } from "./helpers/runtime-git-http.js";

const NOW = new Date("2026-12-06T12:00:00Z");
const root = mkdtempSync(join(tmpdir(), "lockstep-org-judged-"));
let git: GitHttpServer;
let api: RecordingServer;
let raw: RecordingServer;
let registry: RecordingServer;

function listing(name: string, description: string, language: string): Record<string, unknown> {
  return { name, owner: { login: "harbor" }, description, language, topics: ["sdk"], archived: false, fork: false, disabled: false, size: 12, pushed_at: "2026-10-01T00:00:00Z", default_branch: "main", homepage: "", stargazers_count: 3 };
}

function context(): RuntimeContext {
  return createRuntimeContext({
    processEnv: { PATH: process.env.PATH },
    cacheDir: join(root, "cache"),
    allowLoopbackRepos: true,
    now: () => NOW,
    endpoints: { githubApi: api.url, githubWeb: git.url, githubRaw: raw.url, ...registryEndpoints(registry.url) },
  });
}

async function org(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await runOrg(argv, context(), { out: (text) => (out += text), err: (text) => (err += text) }, { probeIntervalMs: 0 });
  return { code, out, err };
}

const requestsSoFar = (): number => git.requests.length + api.exchanges().length + raw.exchanges().length + registry.exchanges().length;

beforeAll(async () => {
  const srv = join(root, "srv");
  makeBareRepo(srv, "harbor/harbor-node", [{ files: fixtureFiles(SDK.node), tag: "v2.3.1" }]);
  makeBareRepo(srv, "harbor/harbor-python", [{ files: fixtureFiles(SDK.python), tag: "v1.4.0" }]);
  git = await startGitHttpServer(srv, { smart: true });
  const json = (body: unknown, remaining: string) => [{ status: 200, headers: { "content-type": "application/json", "x-ratelimit-remaining": remaining }, body: { json: body } }];
  api = await serve({
    steps: [
      { match: { method: "GET", path: "/users/harbor" }, respond: json({ login: "harbor", type: "Organization", blog: "" }, "50") },
      { match: { method: "GET", path: "/orgs/harbor/repos" }, respond: json([listing("harbor-node", "Official Harbor Node.js SDK", "JavaScript"), listing("harbor-python", "Official Harbor Python SDK", "Python")], "49") },
    ],
    fallback: { status: 404, headers: { "content-type": "application/json" }, body: { json: { message: "Not Found" } } },
  });
  raw = await serve({ steps: [], fallback: { status: 429, body: { text: "Too Many Requests" } } });
  registry = await serve({ steps: [], fallback: { status: 404, headers: { "content-type": "application/json" }, body: { json: { error: "not found" } } } });
}, 60_000);

afterAll(async () => {
  await git?.close();
  await api?.close();
  await raw?.close();
  await registry?.close();
  rmSync(root, { recursive: true, force: true });
});

describe("lockstep org --depth judged", () => {
  it("refuses a judged-only flag at another depth, before any request, with exit 2", async () => {
    const before = requestsSoFar();
    for (const argv of [["harbor", "--prove"], ["harbor", "--depth", "facts", "--spec", SPEC], ["harbor", "--min-severity", "high", "--show-score"]]) {
      const run = await org(argv);
      expect(run.code).toBe(2);
      expect(run.err).toMatch(/read only with --depth judged/);
      expect(run.out).toBe("");
    }
    expect(requestsSoFar()).toBe(before);
  });

  it("refuses a wrong judged value before any request, with exit 2", async () => {
    const before = requestsSoFar();
    const cases: Array<[string[], RegExp]> = [
      [["--prove-on", "host"], /does nothing without --prove/],
      [["--prove", "--prove-on", "moon"], /host or container/],
      [["--min-severity", "urgent"], /--min-severity/],
      [["--spec", join(root, "missing.yaml")], /does not exist/],
      [["--sandbox-token-env", "HARBOR_KEY"], /give the URL too/],
      [["--sandbox-base-url", "ftp://sandbox.harbor.test"], /http or https/],
    ];
    for (const [flags, message] of cases) {
      const run = await org(["harbor", "--depth", "judged", ...flags]);
      expect(run.code, flags.join(" ")).toBe(2);
      expect(run.err).toMatch(message);
    }
    expect(requestsSoFar()).toBe(before);
  });

  it("clones and judges each SDK, writes the judged report beside the facts, and exits as the report says", async () => {
    const out = join(root, "out");
    const run = await org(["harbor", "--depth", "judged", "--spec", SPEC, "--docs", DOCS, "--json", "--out", out]);
    const report = JSON.parse(run.out) as JudgedReport;
    expect(report.schema).toBe("lockstep.org-report/v2");
    expect(run.code).toBe(judgedExit(report));
    expect(report.facts.inventory.apis.flatMap((family) => family.surfaces.map((surface) => surface.id)).sort()).toEqual(["harbor/harbor-node", "harbor/harbor-python"]);
    // Both SDKs were cloned and read: each is a column of the matrix, judged by its reader.
    const columns = report.matrix.columns.filter((column) => column.kind === "sdk");
    expect(columns.map((column) => column.surface).sort()).toEqual(["harbor/harbor-node", "harbor/harbor-python"]);
    for (const name of ["report.json", "report.html", "facts.json", "facts.html", "inventory.json"]) expect(existsSync(join(out, name)), name).toBe(true);
    expect(JSON.parse(readFileSync(join(out, "report.json"), "utf8")).digest).toBe(report.digest);
    expect(readFileSync(join(out, "report.html"), "utf8")).not.toMatch(/<script/i);
  }, 120_000);

  it("prints the text report without --json and keeps the facts depth's own exit when judged is not asked", async () => {
    const judged = await org(["harbor", "--depth", "judged", "--spec", SPEC]);
    // The shipped precision table holds every candidate back: nothing is shown, so the run cannot say "no drift" (review S1).
    expect(judged.code).toBe(2);
    expect(judged.out).toMatch(/held back/);
    expect(judged.out).not.toMatch(/^\{/);
    const facts = await org(["harbor", "--json"]);
    expect(facts.code).toBe(0);
    expect(JSON.parse(facts.out).schema).toBe("lockstep.org-facts/v1");
  }, 120_000);
});
