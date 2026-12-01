import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { afterEach, describe, expect, it } from "vitest";
import { readActionsContext } from "../src/github/context.js";
import type { FakeGitHub } from "../src/github/fake.js";
import { diffIr } from "../src/impact.js";
import { BREAKING_OK_LABEL, decideVerdict } from "../src/github/pr-check.js";
import { harbor, run, startFake, tempDir, TOKEN } from "./helpers/github-fixture.js";

const API = "acme/harbor-api";

let fake: FakeGitHub | undefined;
afterEach(async () => {
  await fake?.stop();
  fake = undefined;
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
}

/** A spec repository with Harbor v1 on main and v2 on a branch, like a real spec pull request. */
function specRepo(): { dir: string; spec: string } {
  const dir = tempDir("lockstep-spec-repo-");
  git(dir, "init", "-q", "-b", "main");
  mkdirSync(join(dir, "api"));
  const spec = join(dir, "api/openapi.yaml");
  writeFileSync(spec, harbor(1).text);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "v1");
  git(dir, "checkout", "-q", "-b", "change");
  writeFileSync(spec, harbor(2).text);
  git(dir, "commit", "-q", "-am", "v2");
  return { dir, spec };
}

const BASE = ["--base-spec", harbor(1).path];

describe("verdict", () => {
  const report = diffIr(harbor(1).ir, harbor(2).ir);
  it("fails on a breaking change until someone accepts it", () => {
    expect(decideVerdict({ report, policy: "breaking", acknowledged: false })).toMatchObject({ conclusion: "failure", title: "3 breaking changes" });
    expect(decideVerdict({ report, policy: "breaking", acknowledged: true })).toMatchObject({ conclusion: "success", title: "3 breaking changes, accepted" });
    expect(decideVerdict({ report, policy: "never", acknowledged: false }).conclusion).toBe("success");
  });
  it("passes a change with nothing breaking", () => {
    const safe = { ...report, breaking: 0, changes: report.changes.filter((change) => change.kind !== "breaking") };
    expect(decideVerdict({ report: safe, policy: "breaking", acknowledged: false })).toMatchObject({ conclusion: "success", title: "2 changes, none breaking" });
  });
});

describe("lockstep pr-check", () => {
  it("posts one comment, edits it on a rerun, and sends nothing when the comment is current", async () => {
    fake = await startFake();
    fake.seedRepo(API);
    const dir = tempDir();
    const args = [harbor(2).path, ...BASE, "--repo", API, "--pr", "12", "--write"];
    const first = await run("pr-check", args, { cwd: dir, fake });
    expect(first.code).toBe(1);
    expect(fake.comments(API)).toHaveLength(1);
    const body = fake.comments(API)[0]!.body;
    expect(body).toContain("**Failing: 3 breaking changes.**");
    expect(body).toMatch(/\| C01 \| now nullable: `Customer\.email` \| `[^`]*openapi-v2\.yaml:19` \|/);
    expect(body).toContain("| TypeScript SDK | 0.1.0 to 0.2.0 (breaking; below 1.0 that moves the minor) | new `client.shipments.list`");
    expect(body).toContain("`README.md:");

    fake.clearRequests();
    const same = await run("pr-check", args, { cwd: dir, fake });
    expect(fake.writes()).toEqual([]);
    expect(same.stdout).toContain("comment: already up to date");

    // The author accepts the break: same comment, new text, passing.
    const accepted = await run("pr-check", [...args, "--allow-breaking"], { cwd: dir, fake });
    expect(accepted.code).toBe(0);
    expect(fake.comments(API)).toHaveLength(1);
    expect(fake.comments(API)[0]!.body).toContain("**Passing: 3 breaking changes, accepted.**");
    expect(fake.writes().map((request) => request.method)).toEqual(["PATCH"]);
  });

  it("sends zero writes without --write and prints the comment it would post", async () => {
    fake = await startFake();
    fake.seedRepo(API);
    const result = await run("pr-check", [harbor(2).path, ...BASE, "--repo", API, "--pr", "12"], { cwd: tempDir(), fake });
    expect(result.code).toBe(1);
    expect(fake.writes()).toEqual([]);
    expect(fake.comments(API)).toEqual([]);
    expect(result.stdout).toContain("## Lockstep: API change impact");
    expect(result.stdout).toContain("comment: would be created on acme/harbor-api#12 (dry run)");
    expect(result.stdout).toContain("Dry run: 1 write request planned, 0 sent");
    expect(result.stdout).not.toContain(TOKEN);
  });

  it("reads the base spec from git at the merge base", async () => {
    const { dir, spec } = specRepo();
    // main moves on after the branch was cut. That change is not this pull request's.
    git(dir, "checkout", "-q", "main");
    writeFileSync(spec, harbor(1).text.replace("phone: { type: string, nullable: true }", "phone: { type: string, nullable: true }\n        fax: { type: string }"));
    git(dir, "commit", "-q", "-am", "unrelated");
    git(dir, "checkout", "-q", "change");
    const result = await run("pr-check", [spec, "--base", "main", "--json"], { cwd: dir, token: null });
    expect(result.code).toBe(1);
    const json = JSON.parse(result.stdout) as { specPath: string; report: { changes: Array<{ id: string; path: string }> }; lines: Record<string, number> };
    expect(json.specPath).toBe("api/openapi.yaml");
    expect(json.report.changes.map((change) => change.id).sort()).toEqual(["C01", "C02", "C03", "C06", "C20"]);
    expect(json.report.changes.some((change) => change.path.includes("fax"))).toBe(false);
    expect(json.lines.C01).toBe(19);
  });

  it("finds changed operations in --docs pages with the extensions v1 read: .md and .rst, not .txt or .adoc", async () => {
    const dir = tempDir("lockstep-docs-ext-");
    mkdirSync(join(dir, "docs"));
    for (const extension of ["md", "rst", "txt", "adoc"]) {
      writeFileSync(join(dir, "docs", `page.${extension}`), "Customers\n\nGET /customers/{id} returns one.\n\n    curl https://api.example.com/customers/cus_1\n\nclient.customers.get(id)\n");
    }
    const result = await run("pr-check", [harbor(2).path, ...BASE, "--docs", "docs", "--json"], { cwd: dir, token: null });
    const json = JSON.parse(result.stdout) as { impact: { docs: Array<{ file: string; source: string }> } };
    // main read SOURCE_EXTENSIONS.docs (.md, .mdx, .markdown, .rst) here; .txt and .adoc were never read by pr-check.
    expect([...new Set(json.impact.docs.filter((doc) => doc.source === "repo").map((doc) => doc.file))]).toEqual(["page.md", "page.rst"]);
  });

  it("explains how to fix an unknown base ref", async () => {
    const { dir, spec } = specRepo();
    await expect(run("pr-check", [spec, "--base", "origin/main"], { cwd: dir, token: null })).rejects.toThrow(/fetch-depth: 0/);
  });

  it("is neutral, never green, when the spec file is new on this branch", async () => {
    const { dir } = specRepo();
    const fresh = join(dir, "api/billing.yaml");
    writeFileSync(fresh, harbor(2).text);
    const result = await run("pr-check", [fresh, "--base", "main", "--out", "out"], { cwd: dir, token: null });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("PR CHECK NEUTRAL: No base spec to compare");
    expect(result.stdout).toContain("does not exist on the base");
    expect(result.stdout).not.toContain("No API change");
    const comment = readFileSync(join(dir, "out/comment.md"), "utf8");
    expect(comment).toContain("**Not checked: No base spec to compare.**");
    expect(comment).not.toContain("No SDK, CLI, MCP or docs change follows");
  });

  it("follows a spec that was moved and broken in the same pull request", async () => {
    const dir = tempDir("lockstep-spec-move-");
    git(dir, "init", "-q", "-b", "main");
    writeFileSync(join(dir, "openapi.yaml"), harbor(1).text);
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "v1");
    git(dir, "checkout", "-q", "-b", "move");
    mkdirSync(join(dir, "api"));
    git(dir, "mv", "openapi.yaml", "api/openapi.yaml");
    writeFileSync(join(dir, "api/openapi.yaml"), harbor(2).text);
    git(dir, "commit", "-q", "-am", "move and change");
    const result = await run("pr-check", [join(dir, "api/openapi.yaml"), "--base", "main"], { cwd: dir, token: null });
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("PR CHECK FAILURE: 3 breaking changes");
    expect(result.stdout).toContain("moved from openapi.yaml");
  });

  it("follows a moved spec by its old name when git does not see a rename", async () => {
    const dir = tempDir("lockstep-spec-rewrite-");
    git(dir, "init", "-q", "-b", "main");
    mkdirSync(join(dir, "spec"));
    writeFileSync(join(dir, "spec/openapi.yaml"), harbor(1).text);
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "v1");
    git(dir, "checkout", "-q", "-b", "move");
    git(dir, "rm", "-q", "spec/openapi.yaml");
    mkdirSync(join(dir, "api"));
    // Rewritten as JSON: too different for git's rename detection.
    writeFileSync(join(dir, "api/openapi.yaml"), JSON.stringify(parseYaml(harbor(2).text), null, 1));
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "move and rewrite");
    const result = await run("pr-check", [join(dir, "api/openapi.yaml"), "--base", "main"], { cwd: dir, token: null });
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("3 breaking changes");
    expect(result.stdout).toContain("moved from spec/openapi.yaml");
  });

  it("is neutral when no base was given at all", async () => {
    const result = await run("pr-check", [harbor(2).path], { cwd: tempDir(), token: null });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("PR CHECK NEUTRAL: No base spec to compare");
    expect(result.stdout).toContain("--base");
  });

  it("in Actions: takes repo, pull request, base and the accept label from the event, and writes summary and annotations", async () => {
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
    const env = { GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: API, GITHUB_EVENT_PATH: event, GITHUB_EVENT_NAME: "pull_request", GITHUB_STEP_SUMMARY: summary, GITHUB_TOKEN: TOKEN };
    write([]);
    const failing = await run("pr-check", [spec, "--write"], { cwd: dir, fake, env, token: null });
    expect(failing.code).toBe(1);
    expect(fake.comments(API)).toHaveLength(1);
    expect(fake.checkRuns(API)).toMatchObject([{ name: "Lockstep API change", head_sha: headSha, conclusion: "failure" }]);
    expect(failing.stdout).toContain("::error file=api/openapi.yaml,line=19,title=C01 breaking%3A now nullable::");
    expect(readFileSync(summary, "utf8")).toContain("## Lockstep: API change impact");

    write([BREAKING_OK_LABEL]);
    const accepted = await run("pr-check", [spec, "--write"], { cwd: dir, fake, env, token: null });
    expect(accepted.code).toBe(0);
    expect(fake.comments(API)).toHaveLength(1);
    // The verdict changed, so a new run replaces the failing one: its error annotations would be wrong now.
    expect(fake.checkRuns(API)).toHaveLength(2);
    expect(fake.checkRuns(API).at(-1)).toMatchObject({ conclusion: "success", head_sha: headSha });
    expect(fake.checkRuns(API).at(-1)?.output?.annotations).toMatchObject([{ annotation_level: "warning" }, { annotation_level: "warning" }, { annotation_level: "warning" }, { annotation_level: "notice" }, { annotation_level: "notice" }]);
    expect(accepted.stdout).toContain("::warning file=api/openapi.yaml,line=19");
    expect(accepted.stdout).not.toContain("::error ");
  });

  it("on a fork pull request the token is read-only: the verdict still stands and nothing crashes", async () => {
    fake = await startFake({ readOnly: true });
    fake.seedRepo(API);
    const result = await run("pr-check", [harbor(2).path, ...BASE, "--repo", API, "--pr", "12", "--write"], { cwd: tempDir(), fake });
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("comment: not written on acme/harbor-api#12");
    expect(fake.comments(API)).toEqual([]);
  });

  it("writes SARIF and the comment to --out", async () => {
    const dir = tempDir();
    await run("pr-check", [harbor(2).path, ...BASE, "--out", "out"], { cwd: dir, token: null });
    const sarif = JSON.parse(readFileSync(join(dir, "out/lockstep.sarif"), "utf8")) as { runs: Array<{ results: unknown[] }> };
    expect(sarif.runs[0]?.results).toHaveLength(5);
    expect(readFileSync(join(dir, "out/comment.md"), "utf8")).toContain("<!-- lockstep:pr-check ");
  });

  it("lets no spec text run as a workflow command in Actions, only Lockstep's own annotations", async () => {
    const dir = tempDir();
    // A fork's pull request can put anything in info.title, including a line that GitHub would run.
    const evil = join(dir, "evil.yaml");
    const spec = parseYaml(harbor(2).text) as { info: { title: string } };
    spec.info.title = "Harbor\n::error file=README.md,line=1::injected by spec title\n";
    writeFileSync(evil, JSON.stringify(spec));
    const summary = join(dir, "summary.md");
    const result = await run("pr-check", [evil, ...BASE, "--out", "out"], { cwd: dir, token: null, env: { GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: summary } });
    expect(result.code).toBe(1);

    // The runner's view: lines inside a stop-commands block are not run; outside it, a line starting with :: is.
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
    expect(executed.length).toBe(5);
    expect(executed.every((line) => /^::(error|warning|notice) file=evil\.yaml,line=\d+,/.test(line))).toBe(true);
    expect(result.stdout.split("\n")[0]).toMatch(/^::stop-commands::[0-9a-f]{32}$/);

    // The title is one line everywhere it is shown: stdout, the comment, the job summary.
    for (const text of [result.stdout, readFileSync(join(dir, "out/comment.md"), "utf8"), readFileSync(summary, "utf8")]) {
      expect(text).not.toMatch(/^::error file=README\.md/m);
      expect(text).toContain("Harbor ::error file=README.md,line=1::injected by spec title");
    }
  });

  it("rejects a bad --fail-on instead of silently passing", async () => {
    const result = await run("pr-check", [harbor(2).path, ...BASE, "--fail-on", "brekaing"], { cwd: tempDir(), token: null });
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
