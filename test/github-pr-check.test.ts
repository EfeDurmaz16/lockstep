// lockstep pr-check on the ChangeSet (design-pr8 2.13; stage W1-flip), against the GitHub fake on a real
// loopback socket. Every request goes through runtime.http with the token from the runtime's credential
// store. Harbor v1 to v2 is diffed with --engine native (an explicit choice: no banner, no exit 3), so these
// tests need no oasdiff binary; the pinned engine is covered in change-changeset and change-cli-e2e.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { afterEach, describe, expect, it } from "vitest";
import { GithubFake } from "../bench/criteria/ci-github/github-fake.js";
import { BREAKING_OK_LABEL } from "../src/change/approvals.js";
import { parseChangeSet } from "../src/change/changeset.js";
import type { CommandIo } from "../src/commands/diff.js";
import { fenced, runPrCheck } from "../src/commands/pr-check.js";
import { readActionsContext } from "../src/github/context.js";
import { FakeGitHub } from "./helpers/github-fake.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/index.js";

const API = "acme/harbor-api";
const TOKEN = "lockstep-test-token-0123456789";
const HARBOR_V1 = resolve("examples/harbor/openapi.yaml");
const HARBOR_V2 = resolve("examples/harbor/openapi-v2.yaml");
const NATIVE = ["--engine", "native"];
const BASE = ["--base-spec", HARBOR_V1, ...NATIVE];

let fake: FakeGitHub | undefined;
let stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  await fake?.stop();
  fake = undefined;
  for (const stop of stops) await stop();
  stops = [];
});

function tempDir(prefix = "lockstep-pr-check-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
}

async function startFake(options: ConstructorParameters<typeof FakeGitHub>[0] = {}): Promise<FakeGitHub> {
  const started = new FakeGitHub(options);
  await started.start();
  return started;
}

interface RunResult { code: number; stdout: string; stderr: string }

/** pr-check in process: a runtime with no ambient environment, the Actions variables handed in as the CLI hands them. */
async function run(argv: string[], options: { cwd: string; api?: string; env?: Record<string, string>; token?: string | null }): Promise<RunResult> {
  let stdout = "";
  let stderr = "";
  const io: CommandIo = { out: async (text) => void (stdout += text), err: (text) => void (stderr += text) };
  const runtime = createRuntimeContext({ cwd: options.cwd, processEnv: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" }, cacheDir: join(options.cwd, ".cache") });
  const env: Record<string, string> = {
    ...(options.api ? { GITHUB_API_URL: options.api } : {}),
    ...(options.token === null ? {} : { LOCKSTEP_GITHUB_TOKEN: options.token ?? TOKEN }),
    ...options.env,
  };
  const code = await fenced({ cwd: options.cwd, env }, io, (deps, fencedIo) => runPrCheck(argv, fencedIo, runtime, deps));
  return { code, stdout, stderr };
}

/** A spec repository with Harbor v1 on main and v2 on a branch, like a real spec pull request. */
function specRepo(): { dir: string; spec: string } {
  const dir = tempDir("lockstep-spec-repo-");
  git(dir, "init", "-q", "-b", "main");
  mkdirSync(join(dir, "api"));
  const spec = join(dir, "api/openapi.yaml");
  writeFileSync(spec, readFileSync(HARBOR_V1, "utf8"));
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "v1");
  git(dir, "checkout", "-q", "-b", "change");
  writeFileSync(spec, readFileSync(HARBOR_V2, "utf8"));
  git(dir, "commit", "-q", "-am", "v2");
  return { dir, spec };
}

describe("lockstep pr-check", () => {
  it("posts one comment, edits it on a rerun, sends nothing when it is current, and passes once approved", async () => {
    fake = await startFake();
    fake.seedRepo(API);
    const dir = tempDir();
    const args = [HARBOR_V2, ...BASE, "--repo", API, "--pr", "12", "--write"];
    const first = await run(args, { cwd: dir, api: fake.url });
    expect(first.code).toBe(1);
    expect(fake.comments(API)).toHaveLength(1);
    const body = fake.comments(API)[0]!.body;
    expect(body).toMatch(/^<!-- lockstep:pr-check /);
    expect(body).toMatch(/\*\*Failing: [^*]*breaking for existing clients/);
    expect(body).toContain("### What changes in each package");
    expect(first.stdout).not.toContain(TOKEN);

    fake.clearRequests();
    const same = await run(args, { cwd: dir, api: fake.url });
    expect(fake.writes()).toEqual([]);
    expect(same.stdout).toContain("comment: already up to date");

    const accepted = await run([...args, "--allow-breaking"], { cwd: dir, api: fake.url });
    expect(accepted.code).toBe(0);
    expect(fake.comments(API)).toHaveLength(1);
    expect(fake.comments(API)[0]!.body).toMatch(/\*\*Passing: [^*]*approved/);
    expect(fake.writes().map((request) => request.method)).toEqual(["PATCH"]);
  }, 60_000);

  it("sends zero writes without --write and prints the comment it would post", async () => {
    fake = await startFake();
    fake.seedRepo(API);
    const result = await run([HARBOR_V2, ...BASE, "--repo", API, "--pr", "12"], { cwd: tempDir(), api: fake.url });
    expect(result.code).toBe(1);
    expect(fake.writes()).toEqual([]);
    expect(result.stdout).toContain("## Lockstep: API change impact");
    expect(result.stdout).toContain("comment: would be created on acme/harbor-api#12 (dry run)");
    expect(result.stdout).toContain("Dry run: 1 write request planned, 0 sent");
    expect(result.stdout).not.toContain(TOKEN);
  }, 30_000);

  it("reads the base spec from git at the merge base", async () => {
    const { dir, spec } = specRepo();
    git(dir, "checkout", "-q", "main");
    writeFileSync(spec, readFileSync(HARBOR_V1, "utf8").replace("phone: { type: string, nullable: true }", "phone: { type: string, nullable: true }\n        fax: { type: string }"));
    git(dir, "commit", "-q", "-am", "unrelated");
    git(dir, "checkout", "-q", "change");
    const result = await run([spec, "--base", "main", "--json", ...NATIVE], { cwd: dir, token: null });
    expect(result.code).toBe(1);
    const set = parseChangeSet(result.stdout);
    expect(set.base.label).toMatch(/^main \([0-9a-f]{7}\)$/);
    expect(set.base.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(set.head.label).toBe("api/openapi.yaml");
    expect(set.wire.some((row) => row.text.includes("fax"))).toBe(false);
    expect(set.verdict.conclusion).toBe("failure");
  }, 30_000);

  it("explains how to fix an unknown base ref, exit 2", async () => {
    const { dir, spec } = specRepo();
    const result = await run([spec, "--base", "origin/main", ...NATIVE], { cwd: dir, token: null });
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(/fetch-depth: 0/);
  });

  it("is neutral, never green, when the spec file is new on this branch", async () => {
    const { dir } = specRepo();
    const fresh = join(dir, "api/billing.yaml");
    writeFileSync(fresh, readFileSync(HARBOR_V2, "utf8"));
    const result = await run([fresh, "--base", "main", "--out", "out"], { cwd: dir, token: null });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("PR CHECK NEUTRAL: No base spec to compare");
    expect(result.stdout).toContain("does not exist on the base");
    expect(result.stdout).not.toContain("No API change");
    expect(readFileSync(join(dir, "out/comment.md"), "utf8")).toContain("**Not checked: No base spec to compare.**");
  });

  it("follows a spec that was moved and broken in the same pull request", async () => {
    const dir = tempDir("lockstep-spec-move-");
    git(dir, "init", "-q", "-b", "main");
    writeFileSync(join(dir, "openapi.yaml"), readFileSync(HARBOR_V1, "utf8"));
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "v1");
    git(dir, "checkout", "-q", "-b", "move");
    mkdirSync(join(dir, "api"));
    git(dir, "mv", "openapi.yaml", "api/openapi.yaml");
    writeFileSync(join(dir, "api/openapi.yaml"), readFileSync(HARBOR_V2, "utf8"));
    git(dir, "commit", "-q", "-am", "move and change");
    const result = await run([join(dir, "api/openapi.yaml"), "--base", "main", ...NATIVE], { cwd: dir, token: null });
    expect(result.code).toBe(1);
    expect(result.stdout).toMatch(/^FAILURE: /m);
    expect(result.stdout).toContain("moved from openapi.yaml");
  }, 30_000);

  it("follows a moved spec by its old name when git does not see a rename", async () => {
    const dir = tempDir("lockstep-spec-rewrite-");
    git(dir, "init", "-q", "-b", "main");
    mkdirSync(join(dir, "spec"));
    writeFileSync(join(dir, "spec/openapi.yaml"), readFileSync(HARBOR_V1, "utf8"));
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "v1");
    git(dir, "checkout", "-q", "-b", "move");
    git(dir, "rm", "-q", "spec/openapi.yaml");
    mkdirSync(join(dir, "api"));
    writeFileSync(join(dir, "api/openapi.yaml"), JSON.stringify(parseYaml(readFileSync(HARBOR_V2, "utf8")), null, 1));
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "move and rewrite");
    const result = await run([join(dir, "api/openapi.yaml"), "--base", "main", ...NATIVE], { cwd: dir, token: null });
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("moved from spec/openapi.yaml");
  }, 30_000);

  it("is neutral when no base was given at all", async () => {
    const result = await run([HARBOR_V2], { cwd: tempDir(), token: null });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("PR CHECK NEUTRAL: No base spec to compare");
    expect(result.stdout).toContain("--base");
  });

  it("in Actions: takes repo, pull request, base and the accept label from the event, writes summary and annotations", async () => {
    fake = await startFake();
    fake.seedRepo(API);
    const { dir, spec } = specRepo();
    const baseSha = git(dir, "rev-parse", "main").trim();
    const headSha = git(dir, "rev-parse", "HEAD").trim();
    const event = join(dir, "event.json");
    const summary = join(dir, "summary.md");
    const write = (labels: string[]): void => writeFileSync(event, JSON.stringify({
      number: 31,
      pull_request: { number: 31, labels: labels.map((name) => ({ name })), head: { sha: headSha, repo: { full_name: API } }, base: { ref: "main", sha: baseSha, repo: { full_name: API } } },
    }));
    const env = { GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: API, GITHUB_EVENT_PATH: event, GITHUB_EVENT_NAME: "pull_request", GITHUB_STEP_SUMMARY: summary };
    write([]);
    const failing = await run([spec, "--write", ...NATIVE], { cwd: dir, api: fake.url, env });
    expect(failing.code).toBe(1);
    expect(fake.comments(API)).toHaveLength(1);
    expect(fake.checkRuns(API)).toMatchObject([{ name: "Lockstep API change", head_sha: headSha, conclusion: "failure" }]);
    expect(failing.stdout).toMatch(/^::error file=[^,]*api\/openapi\.yaml,line=\d+,title=wc_[0-9a-f]{12} high/m);
    expect(readFileSync(summary, "utf8")).toContain("## Lockstep: API change impact");

    // The fake has no labels endpoint, so the event's labels stand (a 404 there is not a failure).
    write([BREAKING_OK_LABEL]);
    const accepted = await run([spec, "--write", ...NATIVE], { cwd: dir, api: fake.url, env });
    expect(accepted.code).toBe(0);
    expect(fake.comments(API)).toHaveLength(1);
    // The verdict changed, so a new run replaces the failing one: its error annotations would be wrong now.
    expect(fake.checkRuns(API)).toHaveLength(2);
    expect(fake.checkRuns(API).at(-1)).toMatchObject({ conclusion: "success", head_sha: headSha });
    expect(accepted.stdout).not.toMatch(/^::error /m);
  }, 60_000);

  it("honors a label added on GitHub after the pull request opened (read from the API, not the event)", async () => {
    const hub = new GithubFake();
    hub.seedRepo(API, { "README.md": "# api\n" });
    const number = hub.seedPull(API, { title: "spec v2", head: "change", base: "main" });
    await hub.start();
    stops.push(() => hub.stop());
    const dir = tempDir();
    const args = [HARBOR_V2, ...BASE, "--repo", API, "--pr", String(number), "--write"];
    const before = await run(args, { cwd: dir, api: hub.url });
    expect(before.code).toBe(1);
    hub.addLabel(API, number, BREAKING_OK_LABEL);
    const after = await run(args, { cwd: dir, api: hub.url });
    expect(after.code).toBe(0);
    expect(hub.comments(API)).toHaveLength(1);
    expect(hub.requests.some((request) => request.method === "GET" && request.path === `/repos/${API}/issues/${number}/labels`)).toBe(true);
  }, 60_000);

  it("ends with exit 2 inside 60 s when the GitHub API accepts the connection and never answers", async () => {
    const hung: RecordingServer = await startRecordingServer();
    stops.push(() => hung.close());
    hung.load({ steps: [{ match: {}, respond: [{ status: 200 }], fault: { kind: "hang", ms: 100_000 }, faultOn: Array.from({ length: 50 }, (_, index) => index) }] });
    const started = Date.now();
    const result = await run([HARBOR_V2, ...BASE, "--repo", API, "--pr", "7", "--write"], { cwd: tempDir(), api: hung.url });
    expect(result.code).toBe(2);
    expect(Date.now() - started).toBeLessThan(60_000);
    expect(result.stderr).toMatch(/GitHub did not complete a request/);
    expect(result.stderr).not.toContain(TOKEN);
  }, 70_000);

  it("stores an approval with --approve and --reason, and the next run counts the cause approved", async () => {
    const dir = tempDir();
    const first = await run([HARBOR_V2, ...BASE, "--json"], { cwd: dir, token: null });
    const set = parseChangeSet(first.stdout);
    const breaking = set.causes.filter((cause) => cause.severity === "high");
    expect(breaking.length).toBeGreaterThan(0);
    const missing = await run([HARBOR_V2, ...BASE, "--approve", breaking[0]!.finding], { cwd: dir, token: null });
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain("--reason");
    for (const cause of breaking) {
      const approved = await run([HARBOR_V2, ...BASE, "--approve", cause.finding, "--reason", "announced in the v2 notes", "--json"], { cwd: dir, token: null });
      expect(approved.code).toBeLessThanOrEqual(1);
    }
    const baseline = JSON.parse(readFileSync(join(dir, "lockstep-baseline.json"), "utf8")) as { entries: Array<{ fingerprint: string; reason: string }> };
    expect(baseline.entries.map((entry) => entry.fingerprint).sort()).toEqual(breaking.map((cause) => cause.finding).sort());
    const after = parseChangeSet((await run([HARBOR_V2, ...BASE, "--json"], { cwd: dir, token: null })).stdout);
    expect(after.api.breaking).toEqual([]);
    expect(after.causes.filter((cause) => cause.approval?.by === "baseline")).toHaveLength(breaking.length);
  }, 120_000);

  it("on a fork pull request the token is read-only: the verdict still stands and nothing crashes", async () => {
    fake = await startFake({ readOnly: true });
    fake.seedRepo(API);
    const result = await run([HARBOR_V2, ...BASE, "--repo", API, "--pr", "12", "--write"], { cwd: tempDir(), api: fake.url });
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("comment: not written on acme/harbor-api#12");
    expect(fake.comments(API)).toEqual([]);
  });

  it("writes SARIF, the ChangeSet and the comment to --out", async () => {
    const dir = tempDir();
    await run([HARBOR_V2, ...BASE, "--out", "out"], { cwd: dir, token: null });
    const sarif = JSON.parse(readFileSync(join(dir, "out/lockstep.sarif"), "utf8")) as { runs: Array<{ results: unknown[] }> };
    const set = parseChangeSet(readFileSync(join(dir, "out/pr-check.json"), "utf8"));
    expect(sarif.runs[0]?.results).toHaveLength(set.causes.length);
    expect(readFileSync(join(dir, "out/comment.md"), "utf8")).toContain("<!-- lockstep:pr-check ");
  });

  it("lets no spec text run as a workflow command in Actions, only Lockstep's own annotations", async () => {
    const dir = tempDir();
    const evil = join(dir, "evil.yaml");
    const spec = parseYaml(readFileSync(HARBOR_V2, "utf8")) as { info: { title: string }; components: { schemas: Record<string, { properties?: Record<string, unknown> }> } };
    spec.info.title = "Harbor\n::error file=README.md,line=1::injected by spec title\n";
    spec.components.schemas.Customer!.properties!["x\n::error file=README.md,line=2::injected by a field name"] = { type: "string" };
    writeFileSync(evil, JSON.stringify(spec));
    const summary = join(dir, "summary.md");
    const result = await run([evil, ...BASE, "--out", "out"], { cwd: dir, token: null, env: { GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: summary } });
    expect(result.code).toBe(1);
    const executed: string[] = [];
    let stopToken: string | undefined;
    for (const line of result.stdout.split("\n")) {
      if (stopToken) {
        if (line === `::${stopToken}::`) stopToken = undefined;
        continue;
      }
      const stop = /^::stop-commands::(.+)$/.exec(line);
      if (stop) stopToken = stop[1];
      else if (line.startsWith("::")) executed.push(line);
    }
    expect(executed.length).toBeGreaterThan(0);
    expect(executed.every((line) => /^::(error|warning|notice) file=[^,]*evil\.yaml,line=\d+,/.test(line))).toBe(true);
    expect(result.stdout.split("\n")[0]).toMatch(/^::stop-commands::[0-9a-f]{32}$/);
    for (const text of [result.stdout, readFileSync(join(dir, "out/comment.md"), "utf8"), readFileSync(summary, "utf8")]) {
      expect(text).not.toMatch(/^::error file=README\.md/m);
    }
  }, 30_000);

  it("rejects a bad --fail-on instead of silently passing", async () => {
    const result = await run([HARBOR_V2, ...BASE, "--fail-on", "brekaing"], { cwd: tempDir(), token: null });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("--fail-on must be");
  });
});

describe("Actions context", () => {
  it("prefers LOCKSTEP_GITHUB_TOKEN and marks a fork pull request", () => {
    const dir = tempDir();
    const event = join(dir, "event.json");
    writeFileSync(event, JSON.stringify({ pull_request: { number: 4, head: { sha: "abc", repo: { full_name: "someone/fork" } }, base: { ref: "main", sha: "def", repo: { full_name: API } } } }));
    const context = readActionsContext({ GITHUB_REPOSITORY: API, GITHUB_EVENT_PATH: event, GITHUB_TOKEN: "a", LOCKSTEP_GITHUB_TOKEN: "b", GITHUB_SHA: "merge-sha" });
    expect(context).toMatchObject({ token: "b", fromFork: true, pullNumber: 4, sha: "abc", baseSha: "def", inActions: false });
    expect(readActionsContext({}).repo).toBeUndefined();
  });
});
