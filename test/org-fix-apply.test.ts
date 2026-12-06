// applyFix against FakeGitHub (real sockets, no stubbed fetch): one pull request or issue per plan, 0 writes on a
// second run, 0 writes on a dry run with the planned count reported, branches under lockstep/ only.
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GitHubClient, type RepoRef } from "../src/github/client.js";
import type { ReadResult } from "../src/read/index.js";
import { applyFix, TEST_FOLDER } from "../src/org/fix/apply.js";
import { planFix, type FixPlan } from "../src/org/fix/plan.js";
import type { JudgedFinding } from "../src/org/judged/types.js";
import { FakeGitHub } from "./helpers/github-fake.js";
import { TOKEN } from "./helpers/github-fixture.js";
import { contextOf, FIX_FIXTURES, findingOn, judgedOf, readFixture, surfaceOf } from "./fixtures/org-judged/fix/harness.js";

const TS = "harbor/sdk-node";
const FIXED = "harbor/sdk-fixed";
const REPO: RepoRef = { owner: "harbor", repo: "sdk-node" };
const NAME = "harbor/sdk-node";
const surfaces = [surfaceOf(TS, "javascript", { system: "npm", name: "@harbor-fixture/sdk", version: "1.0.0" }), surfaceOf(FIXED, "javascript", { system: "npm", name: "@harbor-fixture/fixed-host", version: "1.0.0" })];

let reads: Record<string, ReadResult>;
let findings: Record<string, JudgedFinding[]>;
let fake: FakeGitHub;

beforeAll(async () => {
  reads = { [TS]: await readFixture(join(FIX_FIXTURES, "harbor-ts")), [FIXED]: await readFixture(join(FIX_FIXTURES, "harbor-fixed-host")) };
  findings = Object.fromEntries(Object.entries(reads).map(([id, read]) => [id, judgedOf(read, id)]));
}, 120_000);

beforeEach(async () => {
  fake = new FakeGitHub();
  fake.seedRepo(NAME, { "README.md": "# Harbor\n", "docs/quickstart.md": "Call client.shipments.create with PUT.\n" });
  await fake.start();
});

afterEach(async () => {
  await fake.stop();
});

const client = (write: boolean): GitHubClient => new GitHubClient({ apiUrl: fake.url, token: TOKEN, write, sleep: async () => {} });

function planned(surface: string, operationKey: string, kind: JudgedFinding["kind"]): { finding: JudgedFinding; plan: FixPlan } {
  const finding = findingOn(findings[surface]!, operationKey, kind);
  return { finding: { ...finding, surface: TS }, plan: planFix(finding, contextOf(surfaces, reads)) };
}

describe("applyFix", () => {
  it("a failing test becomes one pull request on lockstep/test-<fingerprint>; a second run sends 0 writes", async () => {
    const { finding, plan } = planned(TS, "POST /v1/shipments", "verb-or-path-differs");
    expect(plan.kind).toBe("failingTest");
    if (plan.kind !== "failingTest") return;
    const first = await applyFix(finding, plan, client(true), REPO, { write: true });
    const branch = `lockstep/test-${finding.finding.fingerprint.replace(/_/g, "-")}`;
    expect(first).toMatchObject({ action: "pr-opened", repo: NAME, branch });
    const pulls = fake.pulls(NAME);
    expect(pulls).toHaveLength(1);
    expect(pulls[0]).toMatchObject({ head: branch, base: "main", state: "open" });
    expect(pulls[0]!.body).toContain(`<!-- lockstep:fix ${finding.finding.fingerprint} -->`);
    expect(fake.filesOn(NAME, branch)[`${TEST_FOLDER.ts}/${plan.file}`]).toBe(plan.text);
    expect(fake.commitOn(NAME, branch)?.message).toContain(`Lockstep-Train-Target: test-${finding.finding.fingerprint.replace(/_/g, "-")}`);

    fake.clearRequests();
    const second = await applyFix(finding, plan, client(true), REPO, { write: true });
    expect(second).toMatchObject({ action: "pr-unchanged", number: pulls[0]!.number });
    expect(fake.writes()).toHaveLength(0);
    expect(fake.pulls(NAME)).toHaveLength(1);
  });

  it("a dry run sends 0 writes and reports how many it would send", async () => {
    const { finding, plan } = planned(TS, "POST /v1/shipments", "verb-or-path-differs");
    const dry = await applyFix(finding, plan, client(false), REPO, { write: false });
    expect(dry.action).toBe("planned");
    // A tree, a commit, the branch and the pull request.
    expect(dry).toEqual({ action: "planned", writes: 4 });
    expect(fake.writes()).toHaveLength(0);
    await applyFix(finding, plan, client(true), REPO, { write: true });
    fake.clearRequests();
    expect(await applyFix(finding, plan, client(false), REPO, { write: false })).toEqual({ action: "planned", writes: 0 });
    expect(fake.writes()).toHaveLength(0);
  });

  it("one pull request per plan: two findings, two branches, two pull requests", async () => {
    const call = planned(TS, "POST /v1/shipments", "verb-or-path-differs");
    const presence = planned(TS, "GET /v1/orders/{id}/items", "endpoint-missing-in-sdk");
    for (const { finding, plan } of [call, presence]) expect((await applyFix(finding, plan, client(true), REPO, { write: true })).action).toBe("pr-opened");
    expect(new Set(fake.pulls(NAME).map((pull) => pull.head)).size).toBe(2);
  });

  it("a pull request a person closed is not opened again", async () => {
    const { finding, plan } = planned(TS, "POST /v1/shipments", "verb-or-path-differs");
    const first = await applyFix(finding, plan, client(true), REPO, { write: true });
    if (first.action !== "pr-opened") throw new Error(first.action);
    fake.closePull(NAME, first.number!);
    fake.clearRequests();
    expect(await applyFix(finding, plan, client(true), REPO, { write: true })).toMatchObject({ action: "skipped", why: expect.stringContaining("closed without a merge") });
    expect(fake.writes()).toHaveLength(0);
  });

  it("a wire repro becomes one issue labeled lockstep; a second run sends 0 writes", async () => {
    const { finding, plan } = planned(FIXED, "POST /v1/shipments", "verb-or-path-differs");
    expect(plan.kind).toBe("wireRepro");
    const first = await applyFix(finding, plan, client(true), REPO, { write: true });
    expect(first).toMatchObject({ action: "issue-opened", repo: NAME });
    const issues = fake.issues(NAME);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.labels).toEqual(["lockstep"]);
    expect(issues[0]!.body).toContain("curl -sS -X POST");
    fake.clearRequests();
    expect(await applyFix(finding, plan, client(true), REPO, { write: true })).toMatchObject({ action: "issue-unchanged" });
    expect(fake.writes()).toHaveLength(0);
    expect(await applyFix(finding, plan, client(false), REPO, { write: false })).toEqual({ action: "planned", writes: 0 });
  });

  it("an edit becomes a pull request when its offsets fit the file, and is skipped when they do not", async () => {
    const { finding } = planned(TS, "POST /v1/shipments", "verb-or-path-differs");
    const text = "Call client.shipments.create with PUT.\n";
    const at = text.indexOf("PUT");
    const edit: FixPlan = { kind: "edit", file: "docs/quickstart.md", start: at, end: at + 3, text: "POST", prompt: "Replace PUT with POST." };
    const opened = await applyFix({ ...finding, kind: "docs-sample-wrong" }, edit, client(true), REPO, { write: true });
    expect(opened.action).toBe("pr-opened");
    if (opened.action !== "pr-opened") return;
    expect(fake.filesOn(NAME, opened.branch)["docs/quickstart.md"]).toBe("Call client.shipments.create with POST.\n");
    const wide: FixPlan = { ...edit, end: 10_000 };
    expect(await applyFix({ ...finding, finding: { ...finding.finding, fingerprint: "lsf_other" } }, wide, client(true), REPO, { write: true })).toMatchObject({ action: "skipped" });
  });

  it("never writes a path from report.json that leaves the surface folder or lands under .git or .github (review S6)", async () => {
    const { finding, plan } = planned(TS, "POST /v1/shipments", "verb-or-path-differs");
    const files = [".github/workflows/release.yml", "../other/x.md", "/etc/passwd", "docs/../../x.md", "a\\b.md", "src/.git/config"];
    for (const file of files) {
      const edit: FixPlan = { kind: "edit", file, start: 0, end: 0, text: "x", prompt: "" };
      expect(await applyFix({ ...finding, kind: "docs-sample-wrong" }, edit, client(true), REPO, { write: true }), file).toMatchObject({ action: "skipped", why: expect.stringMatching(/relative repository path|"\." or "\.\." part|under \.git or \.github/) });
    }
    if (plan.kind !== "failingTest") throw new Error("expected a failing test plan");
    expect(await applyFix({ ...finding, surface: `${TS}#..` }, plan, client(true), REPO, { write: true })).toMatchObject({ action: "skipped" });
    expect(fake.writes()).toHaveLength(0);
  });

  it("a regeneration and a none plan send nothing; a dry run on a client built to write is refused", async () => {
    const { finding, plan } = planned(TS, "POST /v1/shipments", "verb-or-path-differs");
    expect(await applyFix(finding, { kind: "regeneratePr", target: "node", command: "lockstep sync --only node", note: "" }, client(true), REPO, { write: true })).toMatchObject({ action: "skipped", why: expect.stringContaining("lockstep sync --only node --write") });
    expect(await applyFix(finding, { kind: "none", why: "nothing to fix" }, client(true), REPO, { write: true })).toEqual({ action: "skipped", why: "nothing to fix" });
    expect(fake.writes()).toHaveLength(0);
    await expect(applyFix(finding, plan, client(true), REPO, { write: false })).rejects.toThrow(/dry run needs a GitHub client built with write: false/);
  });
});
