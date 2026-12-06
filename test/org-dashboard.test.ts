import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitHubClient, type RepoRef } from "../src/github/client.js";
import { BODY_LIMIT } from "../src/github/upsert.js";
import { DASHBOARD_MARK, parseDashboard, runDashboard, safeKey, type ApplyFix } from "../src/org/dashboard.js";
import type { FixContext } from "../src/org/fix/plan.js";
import { DASHBOARD_TITLES, findingSentence } from "../src/org/report/judged-wording.js";
import type { JudgedReport } from "../src/org/report/model.js";
import { FakeGitHub } from "./helpers/github-fake.js";
import { bigReport, harborReport } from "./fixtures/org-judged/report/harbor.js";

/** Not shaped like a real GitHub token on purpose, so secret scanners ignore it. */
const TOKEN = "lockstep-test-token-0123456789";
const NAME = "harbor-labs/harbor-api";
const REPO: RepoRef = { owner: "harbor-labs", repo: "harbor-api" };

let fake: FakeGitHub;
beforeEach(async () => {
  fake = new FakeGitHub();
  await fake.start();
  fake.seedRepo(NAME, { "README.md": "harbor\n" });
});
afterEach(async () => {
  await fake.stop();
});

const client = (write: boolean): GitHubClient => new GitHubClient({ apiUrl: fake.url, token: TOKEN, write, sleep: async () => {} });
const context = (report: JudgedReport): FixContext => ({ inventory: report.facts.inventory, reads: new Map(), generatedTarget: () => undefined });
const body = (): string => fake.issues(NAME)[0]!.body;

/** A person ticks the box of one command and key in the issue, as GitHub's checkbox does. */
function tick(command: string, key: string): void {
  const issue = fake.issues(NAME)[0]!;
  const tag = `<!-- lockstep:${command}=${key} -->`;
  expect(issue.body).toContain(tag);
  issue.body = issue.body
    .split("\n")
    .map((line) => (line.includes(tag) ? line.replace("- [ ] ", "- [x] ") : line))
    .join("\n");
}

/** The injected apply: pushes the fix branch (as applyFix's git writes would) and opens the pull request through the client. */
function recordingApply(): { apply: ApplyFix; calls: string[] } {
  const calls: string[] = [];
  const apply: ApplyFix = async (finding, plan, github, repo, options) => {
    calls.push(`${finding.finding.fingerprint} ${plan.kind} ${repo.owner}/${repo.repo} ${options.write}`);
    const branch = `lockstep/test-${finding.finding.fingerprint}`;
    if (!options.write) return { action: "planned", writes: 2 };
    fake.commitFiles(`${repo.owner}/${repo.repo}`, branch, { "fix.test.mjs": "// failing test\n" }, "test: add a failing test");
    const pull = await github.mutate<{ number: number }>("POST", `/repos/${repo.owner}/${repo.repo}/pulls`, { title: "Add a failing test", head: branch, base: "main", body: "" }, "open the fix pull request");
    return { action: "pr-opened", repo: `${repo.owner}/${repo.repo}`, branch, ...(pull ? { number: pull.number } : {}) };
  };
  return { apply, calls };
}

async function run(report: JudgedReport, apply: ApplyFix = recordingApply().apply, write = true) {
  return runDashboard(report, client(write), REPO, { write, fixContext: context(report), apply });
}

describe("dashboard issue", () => {
  const report = harborReport();
  const verb = report.findings.find((row) => row.kind === "verb-or-path-differs")!;
  const key = safeKey(verb.finding.fingerprint);

  it("creates one issue on the first run and sends nothing on a second run with the same report", async () => {
    const first = await run(report);
    expect(first.issue.action).toBe("created");
    expect(fake.issues(NAME)).toHaveLength(1);
    const text = body();
    expect(text.startsWith(DASHBOARD_MARK)).toBe(true);
    expect(parseDashboard(text).state?.reportDigest).toBe(report.digest);
    expect(text).toContain(`### ${DASHBOARD_TITLES.sections.drifting} (2)`);
    expect(text).toContain(`### ${DASHBOARD_TITLES.sections["pending-approval"]} (2)`);
    expect(text).toContain(`### ${DASHBOARD_TITLES.sections["cannot-judge"]} (2)`);
    // X5: no hand-edited or open-fix section without data.
    expect(text).not.toContain(DASHBOARD_TITLES.sections["hand-edited"]);
    expect(text).not.toContain(DASHBOARD_TITLES.sections["open-fixes"]);

    fake.clearRequests();
    const second = await run(report);
    expect(second.issue.action).toBe("unchanged");
    expect(fake.writes()).toEqual([]);
    expect(fake.issues(NAME)).toHaveLength(1);
  });

  it("writes nothing on a dry run", async () => {
    const dry = await run(report, recordingApply().apply, false);
    expect(dry.issue.action).toBe("would-create");
    expect(fake.writes()).toEqual([]);
    expect(fake.issues(NAME)).toHaveLength(0);
  });

  it("opens one pull request through the injected apply for a ticked approve-fix, then lists it under open fixes", async () => {
    await run(report);
    tick("approve-fix", key);
    const { apply, calls } = recordingApply();
    const acted = await run(report, apply);
    expect(calls).toEqual([`${verb.finding.fingerprint} failingTest harbor-labs/harbor-api true`]);
    expect(acted.acted).toEqual([{ command: "approve-fix", key, result: expect.objectContaining({ action: "pr-opened" }) }]);
    expect(fake.pulls(NAME)).toHaveLength(1);
    const number = fake.pulls(NAME)[0]!.number;
    const text = body();
    expect(text).toContain(`### ${DASHBOARD_TITLES.sections["open-fixes"]} (1)`);
    expect(text).toContain(`${NAME}#${number}: ${findingSentence(verb)} ([open](https://github.com/${NAME}/pull/${number}))`);
    expect(text).not.toContain(`lockstep:approve-fix=${key}`);
    expect(parseDashboard(text).state?.fixes[key]).toMatchObject({ state: "open", repo: NAME, number });

    // The next run neither opens a second pull request nor edits the issue.
    fake.clearRequests();
    await run(report, apply);
    expect(calls).toHaveLength(1);
    expect(fake.pulls(NAME)).toHaveLength(1);
    expect(fake.writes()).toEqual([]);
  });

  it("keeps an approve tick whose fix was only planned, for the run that writes", async () => {
    await run(report);
    tick("approve-fix", key);
    const { apply, calls } = recordingApply();
    const dry = await run(report, apply, false);
    expect(dry.acted[0]!.result).toEqual({ action: "planned", writes: 2 });
    expect(calls).toHaveLength(1);
    expect(fake.pulls(NAME)).toHaveLength(0);
    expect(parseDashboard(body()).ticked).toEqual([{ command: "approve-fix", key }]);
  });

  it("removes a ticked ignore-finding and keeps it out on the run after", async () => {
    await run(report);
    tick("ignore-finding", key);
    const acted = await run(report);
    expect(acted.acted).toEqual([{ command: "ignore-finding", key, result: "ignored" }]);
    const text = body();
    expect(text).not.toContain(`=${key} -->`);
    expect(text).toContain(`### ${DASHBOARD_TITLES.sections.drifting} (1)`);
    expect(parseDashboard(text).state?.ignored[key]).toEqual({ at: "2026-12-01" });
    // The annotation that would make the ignore last in every report is printed, not written.
    expect(text).toContain(`  - fingerprint: ${key}`);

    fake.clearRequests();
    await run(report);
    expect(body()).not.toContain(`=${key} -->`);
    expect(fake.writes()).toEqual([]);
  });

  it("rebuilds a body whose state comment was broken by hand without losing ticked boxes or ignores", async () => {
    await run(report);
    tick("ignore-finding", key);
    await run(report);
    const missing = report.findings.find((row) => row.kind === "endpoint-missing-in-sdk" && row.disposition === "shown")!;
    const other = safeKey(missing.finding.fingerprint);
    tick("ignore-finding", other);
    tick("rerun-live", "api:default");
    const issue = fake.issues(NAME)[0]!;
    issue.body = issue.body.replace(/<!-- lockstep:dashboard-state [A-Za-z0-9_-]+ -->/, "<!-- lockstep:dashboard-state AAAAedited -->");
    expect(parseDashboard(issue.body).state).toBeUndefined();

    const acted = await run(report);
    expect(acted.acted.map((row) => row.command)).toEqual(["ignore-finding", "rerun-live"]);
    const text = body();
    const parsed = parseDashboard(text);
    expect(parsed.state).toBeDefined();
    // The ignore made before the edit is read back from the annotation block; the new one is applied.
    expect(Object.keys(parsed.state!.ignored).sort()).toEqual([key, other].sort());
    expect(text).not.toContain(`ignore-finding=${key} -->`);
    expect(text).not.toContain(`ignore-finding=${other} -->`);
    // The rerun needs a sandbox URL the dashboard does not have: its box stays ticked.
    expect(parsed.ticked).toEqual([{ command: "rerun-live", key: "api:default" }]);
  });

  it("leaves alone a ticked line whose key this report cannot show", async () => {
    await run(report);
    const issue = fake.issues(NAME)[0]!;
    issue.body = `${issue.body}\n- [x] pasted <!-- lockstep:ignore-finding=__proto__ -->\n- [x] pasted <!-- lockstep:rerun-live=local/node -->\n`;
    const acted = await run(report);
    expect(acted.acted.map((row) => row.result)).toEqual([
      { action: "skipped", why: "no such item in this report" },
      { action: "skipped", why: "no such item in this report" },
    ]);
    const state = parseDashboard(body()).state!;
    expect(Object.keys(state.ignored)).toEqual([]);
    expect(body()).not.toContain("pasted");
  });

  it("keeps the body of a 400-finding report under GitHub's limit, with the state intact", async () => {
    const big = bigReport(400);
    await run(big);
    const text = body();
    expect(text.length).toBeLessThan(BODY_LIMIT);
    expect(text).not.toContain("Cut to fit");
    const parsed = parseDashboard(text);
    expect(Object.keys(parsed.state!.seen).length).toBeGreaterThanOrEqual(400);
    expect(text).toMatch(/- \d+ more items of this section are in report\.json\./);
    fake.clearRequests();
    await run(big);
    expect(fake.writes()).toEqual([]);
  });
});
