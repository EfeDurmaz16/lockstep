// lockstep fix and lockstep dashboard as commands (design PR 10 sections 4.13 and 4.14): a judged report file in,
// plan folders, a fix report and GitHub writes out. GitHub is FakeGitHub, reached through the runtime's githubApi
// endpoint and the token in the runtime's credential store, so the commands' own client is the one under test.
// Nothing is written without --write; exit 2 when the file is not a lockstep.org-report/v2 report or a write is
// refused.
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runDashboardCommand } from "../src/commands/dashboard.js";
import { FIX_REPORT_SCHEMA, runFix } from "../src/commands/fix.js";
import { canonicalJson } from "../src/corpus-registry.js";
import { score } from "../src/org/judged/score.js";
import { toJudgedJson } from "../src/org/report/model.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/index.js";
import { harborReport } from "./fixtures/org-judged/report/harbor.js";
import { FakeGitHub } from "./helpers/github-fake.js";

/** Not shaped like a real GitHub token on purpose, so secret scanners ignore it. */
const TOKEN = "lockstep-test-token-0123456789";
const NAME = "harbor-labs/harbor-api";

let fake: FakeGitHub;
let dir: string;
let reportFile: string;
const report = harborReport();
const shown = report.findings.filter((row) => row.disposition === "shown" && row.fix);

async function start(options: ConstructorParameters<typeof FakeGitHub>[0] = {}): Promise<void> {
  fake = new FakeGitHub(options);
  await fake.start();
  fake.seedRepo(NAME, { "README.md": "harbor\n" });
}

beforeEach(async () => {
  await start();
  dir = mkdtempSync(join(tmpdir(), "lockstep-fix-command-"));
  reportFile = join(dir, "report.json");
  writeFileSync(reportFile, toJudgedJson(report));
});
afterEach(async () => {
  await fake.stop();
  rmSync(dir, { recursive: true, force: true });
});

function runtime(token = true): RuntimeContext {
  const ctx = createRuntimeContext({ processEnv: {}, cwd: dir, cacheDir: join(dir, "cache"), endpoints: { githubApi: fake.url }, now: () => new Date("2026-12-06T12:00:00Z") });
  if (token) ctx.creds.add("LOCKSTEP_GITHUB_TOKEN", TOKEN, { origins: [new URL(fake.url).origin], from: "env" });
  return ctx;
}

async function fix(argv: string[], ctx = runtime()): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await runFix(argv, ctx, { out: (text) => (out += text), err: (text) => (err += text) });
  return { code, out, err };
}

async function dashboard(argv: string[], ctx = runtime()): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await runDashboardCommand(argv, ctx, { out: (text) => (out += text), err: (text) => (err += text) });
  return { code, out, err };
}

describe("lockstep fix", () => {
  it("writes one plan folder per shown finding and a fix report, and sends nothing without --repo", async () => {
    const run = await fix([reportFile, "--out", "plans"]);
    expect(run.code).toBe(0);
    expect(fake.requests).toEqual([]);
    const doc = JSON.parse(readFileSync(join(dir, "plans/fix-report.json"), "utf8"));
    expect(doc.schema).toBe(FIX_REPORT_SCHEMA);
    expect(doc.report.digest).toBe(report.digest);
    expect(doc.scope).toBe("static run, no request was sent to the API");
    expect(doc.items.map((item: { fingerprint: string }) => item.fingerprint)).toEqual(shown.map((row) => row.finding.fingerprint));
    for (const row of shown) {
      const folder = join(dir, "plans/fix", row.finding.fingerprint);
      expect(existsSync(join(folder, "plan.json"))).toBe(true);
      expect(existsSync(join(folder, "PROMPT.md"))).toBe(true);
      if (row.fix!.kind === "failingTest") expect(readFileSync(join(folder, row.fix!.file.split("/").at(-1)!), "utf8")).toBe(row.fix!.text);
    }
    const html = readFileSync(join(dir, "plans/fix-report.html"), "utf8");
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain("noindex");
    expect(run.out).toContain(`${shown.length} shown finding(s) with a plan`);
  });

  it("keeps to the --finding fingerprints, and refuses one that names no shown finding with exit 2", async () => {
    const [first] = shown;
    const one = await fix([reportFile, "--out", "one", "--finding", first!.finding.fingerprint]);
    expect(one.code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "one/fix-report.json"), "utf8")).items).toHaveLength(1);
    const wrong = await fix([reportFile, "--finding", "lsf_00000000"]);
    expect(wrong.code).toBe(2);
    expect(wrong.err).toContain("lsf_00000000");
  });

  it("prints the score again from the stored checks with --rescore and writes nothing", async () => {
    const run = await fix([reportFile, "--rescore", "--out", "rescore"]);
    expect(run.code).toBe(0);
    expect(run.out.trim()).toBe(canonicalJson(score(report.checks, report.tool.scoreAlgorithm)));
    expect(existsSync(join(dir, "rescore"))).toBe(false);
  });

  it("exits 2 on a file that is not a lockstep.org-report/v2 report, on --write without --repo, and on an unknown flag", async () => {
    writeFileSync(join(dir, "facts.json"), JSON.stringify(report.facts));
    expect((await fix([join(dir, "facts.json")])).code).toBe(2);
    writeFileSync(join(dir, "broken.json"), "{");
    expect((await fix([join(dir, "broken.json")])).code).toBe(2);
    expect((await fix([join(dir, "missing.json")])).code).toBe(2);
    expect((await fix([reportFile, "--write"])).code).toBe(2);
    expect((await fix([reportFile, "--depth", "judged"])).code).toBe(2);
    expect(fake.requests).toEqual([]);
  });

  it("refuses a report whose fix plan names a path outside the surface, under .github, or is not a plan, before any request (review S6)", async () => {
    const index = report.findings.findIndex((row) => row.disposition === "shown" && row.fix?.kind === "failingTest");
    const bad = (given: unknown): string => {
      const file = join(dir, `bad-${Math.random().toString(36).slice(2)}.json`);
      writeFileSync(file, toJudgedJson({ ...report, findings: report.findings.map((row, at) => (at === index ? { ...row, fix: given as never } : row)) }));
      return file;
    };
    const plan = report.findings[index]!.fix!;
    const cases: Array<[unknown, RegExp]> = [
      [{ kind: "edit", file: ".github/workflows/release.yml", start: 0, end: 0, text: "x", prompt: "" }, /under \.git or \.github/],
      [{ kind: "edit", file: "../../x.md", start: 0, end: 0, text: "x", prompt: "" }, /"\." or "\.\." part/],
      [{ kind: "edit", file: "README.md", start: 5, end: 1, text: "x", prompt: "" }, /edit range/],
      [{ ...plan, file: "lockstep-tests/../../.github/x.mjs" }, /"\." or "\.\." part/],
      [{ ...plan, language: "ruby" }, /unknown language/],
      [{ kind: "push", file: "x" }, /unknown kind/],
    ];
    for (const [given, message] of cases) {
      const file = bad(given);
      const run = await fix([file, "--repo", NAME]);
      expect(run.code, JSON.stringify(given)).toBe(2);
      expect(run.err).toMatch(message);
      const board = await dashboard([file, "--repo", NAME]);
      expect(board.code).toBe(2);
      expect(board.err).toMatch(message);
    }
    expect(fake.requests).toEqual([]);
  });

  it("plans the GitHub writes with --repo and sends none of them without --write", async () => {
    const run = await fix([reportFile, "--repo", NAME, "--out", "dry"]);
    expect(run.code).toBe(0);
    expect(fake.writes()).toEqual([]);
    expect(run.out).toMatch(/GitHub: dry run, \d+ write\(s\) planned/);
    expect(JSON.parse(readFileSync(join(dir, "dry/fix-report.json"), "utf8")).github).toEqual({ repo: NAME, write: false });
  });

  it("opens one pull request per failing test with --write, and a second run sends no new pull request", async () => {
    const first = await fix([reportFile, "--repo", NAME, "--write", "--out", "w1"]);
    expect(first.code).toBe(0);
    expect(fake.pulls(NAME)).toHaveLength(shown.filter((row) => row.fix!.kind === "failingTest").length);
    expect(fake.requests.every((request) => request.authorization === `Bearer ${TOKEN}` || request.authorization === `token ${TOKEN}`)).toBe(true);
    const second = await fix([reportFile, "--repo", NAME, "--write", "--out", "w2"]);
    expect(second.code).toBe(0);
    expect(fake.pulls(NAME)).toHaveLength(first.out.match(/pr-opened/g)!.length);
    expect(second.out).not.toContain("pr-opened");
  });

  it("exits 2 when GitHub refuses the write, and says the token may not write", async () => {
    await fake.stop();
    await start({ readOnly: true });
    const run = await fix([reportFile, "--repo", NAME, "--write", "--out", "refused"]);
    expect(run.code).toBe(2);
    expect(run.out).toContain("the token may not");
  });

  it("turns a wire repro into an issue plan and an executable repro.sh", async () => {
    const [first] = shown;
    const plan = { kind: "wireRepro" as const, expectation: first!.fix!.kind === "failingTest" ? first!.fix!.expectation : ({} as never), curl: "curl -sS -X PATCH https://api.harbor.test/v1/customers/1", check: "test \"$status\" = 200", prompt: "Send PATCH." };
    const withRepro = { ...report, findings: report.findings.map((row) => (row === first ? { ...row, fix: plan } : row)) };
    writeFileSync(reportFile, toJudgedJson(withRepro));
    const run = await fix([reportFile, "--out", "repro", "--finding", first!.finding.fingerprint, "--repo", NAME]);
    expect(run.code).toBe(0);
    const script = join(dir, "repro/fix", first!.finding.fingerprint, "repro.sh");
    expect(statSync(script).mode & 0o111).not.toBe(0);
    expect(readFileSync(script, "utf8")).toContain(plan.curl);
    expect(run.out).toMatch(/GitHub: dry run, 1 write\(s\) planned/);
    expect(fake.writes()).toEqual([]);
  });
});

describe("lockstep dashboard", () => {
  it("plans the issue and writes nothing without --write", async () => {
    const run = await dashboard([reportFile, "--repo", NAME]);
    expect(run.code).toBe(0);
    expect(fake.writes()).toEqual([]);
    expect(fake.issues(NAME)).toEqual([]);
    expect(run.out).toContain("dry run: nothing was written");
  });

  it("creates the dashboard issue with --write, and a second run with the same report sends no write", async () => {
    const first = await dashboard([reportFile, "--repo", NAME, "--write"]);
    expect(first.code).toBe(0);
    expect(fake.issues(NAME)).toHaveLength(1);
    expect(first.out).toContain("created");
    fake.clearRequests();
    const second = await dashboard([reportFile, "--repo", NAME, "--write"]);
    expect(second.code).toBe(0);
    expect(fake.writes()).toEqual([]);
  });

  it("opens the fix of a ticked approve box through the same applyFix as lockstep fix", async () => {
    await dashboard([reportFile, "--repo", NAME, "--write"]);
    const issue = fake.issues(NAME)[0]!;
    const line = issue.body.split("\n").find((text) => /^- \[ \] .*<!-- lockstep:approve-fix=/.test(text));
    expect(line).toBeDefined();
    issue.body = issue.body.replace(line!, line!.replace("- [ ] ", "- [x] "));
    const run = await dashboard([reportFile, "--repo", NAME, "--write"]);
    expect(run.code).toBe(0);
    expect(run.out).toMatch(/approve-fix .*: pr-opened/);
    expect(fake.pulls(NAME)).toHaveLength(1);
  });

  it("exits 2 on a file that is not a judged report, without --repo, and when GitHub refuses the write", async () => {
    writeFileSync(join(dir, "facts.json"), JSON.stringify(report.facts));
    expect((await dashboard([join(dir, "facts.json"), "--repo", NAME])).code).toBe(2);
    expect((await dashboard([reportFile])).code).toBe(2);
    expect(fake.requests).toEqual([]);
    await fake.stop();
    await start({ readOnly: true });
    const refused = await dashboard([reportFile, "--repo", NAME, "--write"]);
    expect(refused.code).toBe(2);
  });
});
