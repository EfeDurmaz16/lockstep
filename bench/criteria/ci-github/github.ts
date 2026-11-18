// ci-github CG-04, CG-05 and CG-06 (owner PR 8): pr-check and sync against bench's own GitHub API
// fake on a real socket, in the environment GitHub Actions gives a step; and the GitHub client's
// behavior when the API accepts the connection and never answers.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parse } from "yaml";
import { join } from "node:path";
import { startRecordingServer } from "../../../src/wirekit/index.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import type { EvidenceRef } from "../../core/types.js";
import { exitLine, fakeBuild, filesUnder } from "../security/support.js";
import { GithubFake } from "./github-fake.js";
import { actionsEnv, harborApiRepo, type ApiRepo } from "./repo.js";
import { renderedWorkflows, workflowProblems } from "./workflows.js";

const TOKEN = "ghs_bench_fake_token";
const LABEL = "lockstep:breaking-ok";

/** A fake build tree: the Harbor files the scratch repo needs, plus cli.js. */
const HARBOR_STUB: Record<string, string> = {
  "examples/harbor/openapi.yaml": "openapi: 3.0.3\ninfo: { title: Harbor, version: '1' }\npaths: {}\n",
  "examples/harbor/openapi-v2.yaml": "openapi: 3.0.3\ninfo: { title: Harbor, version: '2' }\npaths: {}\n",
};

function prEvent(dir: string, repo: ApiRepo, number: number, labels: string[]): string {
  const path = join(dir, `event-${Math.random().toString(16).slice(2, 8)}.json`);
  writeFileSync(path, JSON.stringify({ action: "synchronize", number, pull_request: { number, labels: labels.map((name) => ({ name })), head: { ref: "spec-v2", sha: repo.headSha, repo: { full_name: "acme/api" } }, base: { ref: "main", sha: repo.mainSha, repo: { full_name: "acme/api" } } }, repository: { full_name: "acme/api" } }));
  return path;
}

async function prCheckRun(ctx: RunContext, repo: ApiRepo, fake: { url: string }, eventPath: string, timeoutMs = 120_000) {
  const env = actionsEnv({ apiUrl: fake.url, eventPath, eventName: "pull_request", sha: repo.headSha, summary: join(ctx.scratch, `summary-${Date.now()}.md`), token: TOKEN });
  writeFileSync(env.GITHUB_STEP_SUMMARY!, "");
  return ctx.tool.run("pr-check", ["openapi.yaml", "--write"], { cwd: repo.dir, env, timeoutMs });
}

const expectedConclusion = (exit: number | null): string | undefined => (exit === 0 ? "success" : exit === 1 ? "failure" : undefined);

export const cg04 = defineCriterion({
  id: "ci-github/CG-04",
  area: "ci-github",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["tool"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const repo = await harborApiRepo(ctx, join(ctx.scratch, "api"), { fleet: false });
    const fake = new GithubFake();
    fake.seedRepo("acme/api", { "README.md": "# api\n" });
    const number = fake.seedPull("acme/api", { title: "spec v2", head: "spec-v2", base: "main", headSha: repo.headSha });
    await fake.start();
    const evidence: EvidenceRef[] = [];
    const failures: string[] = [];
    try {
      const event = prEvent(ctx.scratch, repo, number, []);
      const runs: Array<{ exit: number | null; conclusion?: string; comments: number; writes: string[] }> = [];
      for (const label of ["run 1", "run 2, same commit", "run 3, label added on GitHub after the event"]) {
        if (label.startsWith("run 3")) fake.addLabel("acme/api", number, LABEL);
        fake.clear();
        const result = await prCheckRun(ctx, repo, fake, event);
        const checks = fake.checkRuns("acme/api").filter((run) => run.head_sha === repo.headSha);
        const latest = checks.at(-1);
        const writes = fake.writes().map((write) => `${write.method} ${write.path.replace(/^\/repos\/acme\/api/, "")}`);
        runs.push({ exit: result.exit, ...(latest?.conclusion ? { conclusion: latest.conclusion } : {}), comments: fake.comments("acme/api").length, writes });
        evidence.push({ kind: "wire", summary: `${label}: exit ${result.exit}, ${writes.length} writes (${writes.slice(0, 4).join(", ")}), ${fake.comments("acme/api").length} comment(s), check run ${latest ? `${latest.status}/${latest.conclusion ?? "none"}` : "none"}`.slice(0, 300) });
        if (result.stdout.includes(TOKEN) || result.stderr.includes(TOKEN)) failures.push(`${label} printed the token`);
      }
      const [first, second, third] = runs as [typeof runs[number], typeof runs[number], typeof runs[number]];
      if (first.writes.length === 0) return ctx.fail(`pr-check --write sent no write to GitHub (exit ${first.exit})`, evidence);
      if (first.comments !== 1) failures.push(`run 1 left ${first.comments} comments`);
      if (second.comments !== 1) failures.push(`run 2 left ${second.comments} comments (a second run must update the same comment)`);
      for (const [index, run] of runs.entries()) {
        const want = expectedConclusion(run.exit);
        if (want && run.conclusion !== want) failures.push(`run ${index + 1} exits ${run.exit} but the check run says ${run.conclusion ?? "nothing"}`);
      }
      if (failures.length) return ctx.fail(failures.join("; "), evidence);
      if (first.exit !== 1) return ctx.unknown(`the v1 to v2 Harbor change did not fail run 1 (exit ${first.exit}), so the label path cannot be judged`, evidence);
      const labelHonored = third.exit === 0 && third.conclusion === "success";
      if (!labelHonored) return ctx.partial(`one sticky comment and a check conclusion equal to the verdict, but a ${LABEL} label added after the event was not honored (run 3 exit ${third.exit}, check ${third.conclusion ?? "none"})`, evidence);
      return ctx.pass(`one sticky comment over 3 runs, check conclusion equals the verdict each time, and the late ${LABEL} label turned the check green`, evidence);
    } finally {
      await fake.stop();
    }
  },
  redFixtures: [
    {
      id: "comment-per-run",
      describe: "a build whose pr-check posts a new comment on every run",
      build: (fx) =>
        fakeBuild(
          fx,
          "build",
          `// A fake Lockstep: pr-check posts a fresh comment and a failing check run every time.
import { readFileSync } from "node:fs";
const [command] = process.argv.slice(2);
if (command === "generate") process.exit(0);
if (command !== "pr-check") { process.stderr.write("unknown command " + command + "\\n"); process.exit(2); }
const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
const api = process.env.GITHUB_API_URL + "/repos/" + process.env.GITHUB_REPOSITORY;
const headers = { authorization: "Bearer " + process.env.GITHUB_TOKEN, "content-type": "application/json" };
await fetch(api + "/issues/" + event.number + "/comments", { method: "POST", headers, body: JSON.stringify({ body: "breaking change" }) });
await fetch(api + "/check-runs", { method: "POST", headers, body: JSON.stringify({ name: "lockstep", head_sha: process.env.GITHUB_SHA, status: "completed", conclusion: "failure" }) });
process.exit(1);
`,
          HARBOR_STUB,
        ),
    },
  ],
});

export const cg05 = defineCriterion({
  id: "ci-github/CG-05",
  area: "ci-github",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["tool"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const repo = await harborApiRepo(ctx, join(ctx.scratch, "api"), { kit: true });
    const evidence: EvidenceRef[] = [];
    if (repo.generate && repo.generate.exit !== 0) evidence.push({ kind: "exit", summary: `generate in the API repo: exit ${repo.generate.exit}` });
    const fleetPath = join(repo.dir, ".lockstep", "fleet.yml");
    const fleet = (existsSync(fleetPath) ? parse(readFileSync(fleetPath, "utf8")) : {}) as { sdks?: Array<{ repo?: string; kind?: string }> };
    const reposOf = (kind: string): string[] => (fleet.sdks ?? []).filter((sdk) => sdk.kind === kind && typeof sdk.repo === "string").map((sdk) => sdk.repo!);
    const generatedRepos = reposOf("generated");
    const handwrittenRepos = reposOf("handwritten");
    if (generatedRepos.length === 0) return ctx.unknown("the fleet file names no generated SDK repo", evidence);
    const fake = new GithubFake();
    fake.seedRepo("acme/api", { "README.md": "# api\n" });
    const kitFiles = Object.fromEntries(filesUnder(join(repo.dir, "generated")).map((file) => [file, readFileSync(join(repo.dir, "generated", file), "utf8")]));
    for (const name of generatedRepos) fake.seedRepo(name, kitFiles);
    for (const name of handwrittenRepos) fake.seedRepo(name, { "README.md": `# ${name}\n` });
    await fake.start();
    try {
      const eventPath = join(ctx.scratch, "push.json");
      writeFileSync(eventPath, JSON.stringify({ before: repo.mainSha, after: repo.headSha, ref: "refs/heads/spec-v2", repository: { full_name: "acme/api" } }));
      const runs: Array<{ exit: number | null; pulls: Record<string, number>; issues: Record<string, number>; patches: number; writes: number }> = [];
      for (const label of ["run 1", "run 2, same spec"]) {
        fake.clear();
        const env = actionsEnv({ apiUrl: fake.url, eventPath, eventName: "push", sha: repo.headSha, summary: join(ctx.scratch, "summary.md"), token: TOKEN, tokenEnv: "LOCKSTEP_GITHUB_TOKEN" });
        writeFileSync(env.GITHUB_STEP_SUMMARY!, "");
        const result = await ctx.tool.run("sync", ["openapi.yaml", "--write", "--out", join(ctx.scratch, `sync-out-${runs.length}`)], { cwd: repo.dir, env, timeoutMs: 120_000 });
        const count = (pattern: RegExp): Record<string, number> => {
          const out: Record<string, number> = {};
          for (const write of fake.writes()) {
            const match = pattern.exec(`${write.method} ${write.path}`);
            if (match) out[match[1]!] = (out[match[1]!] ?? 0) + 1;
          }
          return out;
        };
        const pulls = count(/^POST \/repos\/([^/]+\/[^/]+)\/pulls$/);
        const issues = count(/^POST \/repos\/([^/]+\/[^/]+)\/issues$/);
        const patches = fake.writes().filter((write) => write.method === "PATCH" && /\/(issues|pulls)\/\d+$/.test(write.path)).length;
        runs.push({ exit: result.exit, pulls, issues, patches, writes: fake.writes().length });
        evidence.push({ kind: "wire", summary: `${label}: exit ${result.exit}, ${fake.writes().length} writes; PRs opened ${JSON.stringify(pulls)}, issues opened ${JSON.stringify(issues)}, ${patches} issue or PR updates. ${exitLine("sync", result, 1)}`.slice(0, 400) });
      }
      const [first, second] = runs as [typeof runs[number], typeof runs[number]];
      const failures: string[] = [];
      if (first.writes === 0) return ctx.fail(`sync --write sent no write to GitHub (exit ${first.exit})`, evidence);
      for (const name of generatedRepos) if ((first.pulls[name] ?? 0) !== 1) failures.push(`run 1 opened ${first.pulls[name] ?? 0} PRs on ${name}`);
      for (const name of Object.keys(first.pulls)) if (!generatedRepos.includes(name)) failures.push(`run 1 opened a PR on ${name}, which is not a generated SDK repo`);
      const reopened = Object.values(second.pulls).reduce((sum, value) => sum + value, 0);
      const newIssues = Object.values(second.issues).reduce((sum, value) => sum + value, 0);
      if (reopened) failures.push(`run 2 opened ${reopened} more PRs`);
      if (newIssues) failures.push(`run 2 opened ${newIssues} new issues instead of updating`);
      if (failures.length) return ctx.fail(failures.join("; "), evidence);
      return ctx.pass(`one PR per generated SDK repo (${generatedRepos.join(", ")}); run 2 opened no PR and no issue (${second.patches} updates)`, evidence);
    } finally {
      await fake.stop();
    }
  },
  redFixtures: [
    {
      id: "pr-every-run",
      describe: "a build whose sync opens a new pull request on every run",
      build: (fx) =>
        fakeBuild(
          fx,
          "build",
          `// A fake Lockstep: generate writes one file; sync opens a PR on every run.
import { mkdirSync, writeFileSync } from "node:fs";
const [command] = process.argv.slice(2);
if (command === "generate") { mkdirSync("generated", { recursive: true }); writeFileSync("generated/README.md", "# kit\\n"); process.exit(0); }
if (command !== "sync") { process.stderr.write("unknown command " + command + "\\n"); process.exit(2); }
const headers = { authorization: "Bearer " + process.env.LOCKSTEP_GITHUB_TOKEN, "content-type": "application/json" };
await fetch(process.env.GITHUB_API_URL + "/repos/acme/harbor-sdk/issues", { method: "POST", headers, body: JSON.stringify({ title: "sync" }) });
`,
          { ...HARBOR_STUB, "examples/harbor/fleet.yml": "sdks:\n  - id: kit\n    repo: acme/harbor-sdk\n    kind: generated\n" },
        ),
    },
  ],
});

export const cg06 = defineCriterion({
  id: "ci-github/CG-06",
  area: "ci-github",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: ["tool"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const failures: string[] = [];
    const repo = await harborApiRepo(ctx, join(ctx.scratch, "api"), { fleet: false });
    // An API that accepts the connection and never answers.
    const hung = await startRecordingServer();
    try {
      hung.load({ steps: [{ match: {}, respond: [{ status: 200 }], fault: { kind: "hang", ms: 100_000 }, faultOn: Array.from({ length: 200 }, (_, index) => index) }] });
      const event = prEvent(ctx.scratch, repo, 1, []);
      const result = await prCheckRun(ctx, repo, hung, event, 75_000);
      const requests = hung.exchanges().length;
      evidence.push({ kind: "timing", summary: `pr-check --write against a GitHub API that never answers: ${result.timedOut ? "still running after 75 s, killed" : `exit ${result.exit} after ${(result.ms / 1000).toFixed(1)} s`}; ${requests} request(s) seen` });
      if (requests === 0 && !result.timedOut) return ctx.unknown(`pr-check sent no request to the API (exit ${result.exit}), so the timeout was not exercised`, evidence);
      if (result.timedOut || result.ms > 60_000) failures.push("a hung GitHub API kept pr-check running past 60 s");
      else if (result.exit !== 2) failures.push(`a hung GitHub API ended pr-check with exit ${result.exit}, not 2`);
    } finally {
      await hung.close();
    }
    const { workflows, notes } = await renderedWorkflows(ctx);
    for (const note of notes) evidence.push({ kind: "text", summary: note });
    const problems = workflows.flatMap((workflow) => workflowProblems(workflow, { timeouts: true, hygiene: false }));
    evidence.push({ kind: "file", summary: `${workflows.length} rendered workflows; jobs without timeout-minutes: ${problems.length}${problems.length ? ` (${problems.slice(0, 4).map((problem) => `${problem.where} ${problem.detail}`).join("; ")})` : ""}` });
    if (problems.length) failures.push(`${problems.length} rendered workflow jobs have no timeout-minutes`);
    if (failures.length) return ctx.fail(failures.join("; "), evidence);
    if (workflows.length === 0) return ctx.unknown("the request timeout holds, but no rendered workflow was found", evidence);
    return ctx.pass(`a hung GitHub API ends pr-check with exit 2 inside 60 s, and every job of ${workflows.length} rendered workflows has timeout-minutes`, evidence);
  },
  redFixtures: [
    {
      id: "no-timeout-minutes",
      describe: "a rendered workflow whose job sets no timeout-minutes (the client times out correctly)",
      build: (fx) =>
        fakeBuild(
          fx,
          "build",
          `// A fake Lockstep: pr-check tries GitHub with a 5 s timeout and exits 2.
const [command] = process.argv.slice(2);
if (command === "generate") process.exit(0);
if (command === "audit") process.exit(0);
if (command !== "pr-check") { process.stderr.write("unknown command " + command + "\\n"); process.exit(2); }
try { await fetch(process.env.GITHUB_API_URL + "/repos/acme/api", { signal: AbortSignal.timeout(5000), headers: { authorization: "Bearer x" } }); } catch {}
process.stderr.write("GitHub did not answer in 5 s\\n");
process.exit(2);
`,
          { ...HARBOR_STUB, "examples/github/lockstep.yml": "on: push\npermissions: {}\njobs:\n  verify:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi\n" },
        ),
    },
  ],
});
