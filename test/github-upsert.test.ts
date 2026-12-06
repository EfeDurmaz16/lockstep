import { afterEach, describe, expect, it } from "vitest";
import { FAKE_BOT, FAKE_HUMAN, type FakeGitHub } from "./helpers/github-fake.js";
import { marker, upsertCheckRun, upsertComment, upsertIssue, fitBody, BODY_LIMIT } from "../src/github/upsert.js";
import { clientFor, startFake } from "./helpers/github-fixture.js";

const REPO = { owner: "acme", repo: "api" };
const MARK = marker("pr-check", "openapi.yaml");

let fake: FakeGitHub | undefined;
afterEach(async () => {
  await fake?.stop();
  fake = undefined;
});

describe("sticky pull request comment", () => {
  it("is created once, edited on a rerun, and left alone when nothing changed", async () => {
    fake = await startFake();
    fake.seedRepo("acme/api");
    const first = await upsertComment(clientFor(fake, true), REPO, 7, MARK, `${MARK}\nfirst`);
    expect(first.action).toBe("created");
    const second = await upsertComment(clientFor(fake, true), REPO, 7, MARK, `${MARK}\nsecond`);
    expect(second.action).toBe("updated");
    expect(second.id).toBe(first.id);
    expect(fake.comments("acme/api").map((comment) => comment.body)).toEqual([`${MARK}\nsecond`]);

    fake.clearRequests();
    const third = await upsertComment(clientFor(fake, true), REPO, 7, MARK, `${MARK}\nsecond`);
    expect(third.action).toBe("unchanged");
    expect(fake.writes()).toEqual([]);
  });

  it("finds its comment on a later page instead of posting a second one", async () => {
    fake = await startFake({ maxPerPage: 2 });
    fake.seedRepo("acme/api");
    for (let i = 0; i < 5; i += 1) fake.seedComment("acme/api", 7, `human comment ${i}`);
    const ours = fake.seedComment("acme/api", 7, `${MARK}\nold`, FAKE_BOT);
    const result = await upsertComment(clientFor(fake, true), REPO, 7, MARK, `${MARK}\nnew`);
    expect(result).toMatchObject({ action: "updated", id: ours });
    expect(fake.comments("acme/api")).toHaveLength(6);
  });

  it("keeps two spec files in one pull request in separate comments", async () => {
    fake = await startFake();
    fake.seedRepo("acme/api");
    const other = marker("pr-check", "billing/openapi.yaml");
    await upsertComment(clientFor(fake, true), REPO, 7, MARK, `${MARK}\na`);
    await upsertComment(clientFor(fake, true), REPO, 7, other, `${other}\nb`);
    await upsertComment(clientFor(fake, true), REPO, 7, MARK, `${MARK}\na2`);
    expect(fake.comments("acme/api").map((comment) => comment.body)).toEqual([`${MARK}\na2`, `${other}\nb`]);
  });

  it("sends nothing on a dry run and says whether it would create or update", async () => {
    fake = await startFake();
    fake.seedRepo("acme/api");
    expect((await upsertComment(clientFor(fake, false), REPO, 7, MARK, `${MARK}\nx`)).action).toBe("would-create");
    fake.seedComment("acme/api", 7, `${MARK}\nold`, FAKE_BOT);
    expect((await upsertComment(clientFor(fake, false), REPO, 7, MARK, `${MARK}\nx`)).action).toBe("would-update");
    expect(fake.writes()).toEqual([]);
  });

  it("reads a body GitHub stored with CRLF line endings and no trailing spaces as unchanged", async () => {
    // A body edited in the GitHub web editor (a ticked checkbox) comes back with CRLF line endings.
    fake = await startFake();
    fake.seedRepo("acme/api");
    fake.seedComment("acme/api", 7, `${MARK}\r\n| a | b |\r\nlast`, FAKE_BOT);
    fake.clearRequests();
    const result = await upsertComment(clientFor(fake, true), REPO, 7, MARK, `${MARK}\n| a | b |  \nlast\n`);
    expect(result.action).toBe("unchanged");
    expect(fake.writes()).toEqual([]);
    // A real difference is still an edit.
    expect((await upsertComment(clientFor(fake, true), REPO, 7, MARK, `${MARK}\n| a | c |\nlast\n`)).action).toBe("updated");
  });

  it("never edits a comment a person wrote, even when it carries the marker", async () => {
    fake = await startFake();
    fake.seedRepo("acme/api");
    const quoted = fake.seedComment("acme/api", 7, `Look at this: ${MARK}\nsays nothing changed`, FAKE_HUMAN);
    const result = await upsertComment(clientFor(fake, true), REPO, 7, MARK, `${MARK}\nreal`);
    expect(result.action).toBe("created");
    expect(result.id).not.toBe(quoted);
    expect(fake.comments("acme/api").find((comment) => comment.id === quoted)?.body).toBe(`Look at this: ${MARK}\nsays nothing changed`);
  });

  it("with a personal token, adopts only comments that token's own login wrote", async () => {
    fake = await startFake({ tokenLogin: "release-bot" });
    fake.seedRepo("acme/api");
    fake.seedComment("acme/api", 7, `${MARK}\nby someone else`, FAKE_HUMAN);
    fake.seedComment("acme/api", 7, `${MARK}\nby another app`, FAKE_BOT);
    const own = fake.seedComment("acme/api", 7, `${MARK}\nold`, { login: "release-bot", type: "User" });
    expect(await upsertComment(clientFor(fake, true), REPO, 7, MARK, `${MARK}\nnew`)).toMatchObject({ action: "updated", id: own });
    expect(fake.comments("acme/api").map((comment) => comment.body)).toEqual([`${MARK}\nby someone else`, `${MARK}\nby another app`, `${MARK}\nnew`]);
  });

  it("reports a read-only token (a fork pull request) instead of failing the run", async () => {
    fake = await startFake({ readOnly: true });
    fake.seedRepo("acme/api");
    const result = await upsertComment(clientFor(fake, true), REPO, 7, MARK, `${MARK}\nx`);
    expect(result.action).toBe("forbidden");
    expect(fake.comments("acme/api")).toEqual([]);
  });
});

describe("check run", () => {
  it("is created once per commit and updated on a rerun, with annotations sent 50 at a time", async () => {
    fake = await startFake();
    fake.seedRepo("acme/api");
    const annotations = Array.from({ length: 120 }, (_, index) => ({
      level: "error" as const, file: "openapi.yaml", line: index + 1, title: `C${index}`, message: "m", rule: "lockstep/x", key: `k${index}`,
    }));
    const input = { name: "Lockstep API change", headSha: "abc1234", conclusion: "failure" as const, title: "3 breaking changes", summary: "s", annotations };
    expect((await upsertCheckRun(clientFor(fake, true), REPO, input)).action).toBe("created");
    expect(fake.checkRuns("acme/api")).toHaveLength(1);
    expect(fake.checkRuns("acme/api")[0]?.output?.annotations).toHaveLength(120);
    expect(fake.writes().map((request) => request.method)).toEqual(["POST", "PATCH", "PATCH"]);

    // A rerun with the same verdict edits the run and must not append the same annotations again.
    const rerun = await upsertCheckRun(clientFor(fake, true), REPO, { ...input, title: "3 breaking changes, rerun" });
    expect(rerun.action).toBe("updated");
    expect(fake.checkRuns("acme/api")).toHaveLength(1);
    expect(fake.checkRuns("acme/api")[0]?.output).toMatchObject({ title: "3 breaking changes, rerun" });
    expect(fake.checkRuns("acme/api")[0]?.output?.annotations).toHaveLength(120);
  });

  it("starts a new run when the verdict changed, so failure annotations do not stay on an accepted change", async () => {
    fake = await startFake();
    fake.seedRepo("acme/api");
    const annotation = (level: "error" | "warning") => ({ level, file: "openapi.yaml", line: 19, title: "C01", message: "m", rule: "lockstep/nullable", key: "k" });
    const input = { name: "Lockstep API change", headSha: "abc1234", conclusion: "failure" as const, title: "1 breaking change", summary: "s", annotations: [annotation("error")] };
    await upsertCheckRun(clientFor(fake, true), REPO, input);
    // The accept label was added: same commit, the verdict is now success and the annotation a warning.
    const accepted = await upsertCheckRun(clientFor(fake, true), REPO, { ...input, conclusion: "success", title: "accepted", annotations: [annotation("warning")] });
    expect(accepted.action).toBe("created");
    const runs = fake.checkRuns("acme/api");
    expect(runs).toHaveLength(2);
    expect(runs[1]).toMatchObject({ conclusion: "success" });
    expect(runs[1]?.output?.annotations).toMatchObject([{ annotation_level: "warning" }]);
    // A third run with the accepted verdict edits the newest run, not the old failing one.
    fake.clearRequests();
    expect((await upsertCheckRun(clientFor(fake, true), REPO, { ...input, conclusion: "success", title: "accepted", annotations: [annotation("warning")] })).action).toBe("updated");
    expect(fake.writes().map((request) => request.path)).toEqual([`/repos/acme/api/check-runs/${accepted.id}`]);
  });
});

describe("issue per hand-written SDK", () => {
  const mark = marker("sdk-drift", "python");
  const input = { mark, title: "SDK out of date", body: `${mark}\nfindings v1`, labels: ["lockstep"] };

  it("is opened once and updated on a rerun", async () => {
    fake = await startFake();
    fake.seedRepo("acme/api");
    expect((await upsertIssue(clientFor(fake, true), REPO, input)).action).toBe("created");
    expect((await upsertIssue(clientFor(fake, true), REPO, { ...input, body: `${mark}\nfindings v2` })).action).toBe("updated");
    fake.clearRequests();
    expect((await upsertIssue(clientFor(fake, true), REPO, { ...input, body: `${mark}\nfindings v2` })).action).toBe("unchanged");
    expect(fake.writes()).toEqual([]);
    expect(fake.issues("acme/api").map((issue) => issue.body)).toEqual([`${mark}\nfindings v2`]);
  });

  it("reads an issue body stored with CRLF line endings as unchanged", async () => {
    fake = await startFake();
    fake.seedRepo("acme/api");
    fake.seedIssue("acme/api", { title: input.title, body: `${mark}\r\nfindings v1`, labels: ["lockstep"], author: FAKE_BOT });
    fake.clearRequests();
    expect((await upsertIssue(clientFor(fake, true), REPO, input)).action).toBe("unchanged");
    expect(fake.writes()).toEqual([]);
  });

  it("still finds its issue after a human removed the label", async () => {
    fake = await startFake();
    fake.seedRepo("acme/api");
    fake.seedIssue("acme/api", { title: "unrelated", labels: ["bug"] });
    const ours = fake.seedIssue("acme/api", { title: "SDK out of date", body: `${mark}\nold`, labels: [], author: FAKE_BOT });
    const result = await upsertIssue(clientFor(fake, true), REPO, input);
    expect(result).toMatchObject({ action: "updated", id: ours });
    expect(fake.issues("acme/api")).toHaveLength(2);
  });

  it("never closes or edits an issue a person opened with the marker in it", async () => {
    fake = await startFake();
    fake.seedRepo("acme/api");
    const theirs = fake.seedIssue("acme/api", { title: "please close me", body: `${mark}\nforged`, labels: ["lockstep"] });
    expect((await upsertIssue(clientFor(fake, true), REPO, { ...input, resolved: true })).action).toBe("unchanged");
    expect(fake.writes()).toEqual([]);
    expect(fake.issues("acme/api").find((issue) => issue.number === theirs)).toMatchObject({ state: "open", body: `${mark}\nforged` });
    expect((await upsertIssue(clientFor(fake, true), REPO, input)).action).toBe("created");
  });

  it("does not mistake a pull request that quotes the marker for its issue", async () => {
    fake = await startFake();
    fake.seedRepo("acme/api");
    fake.seedIssue("acme/api", { title: "a PR", body: `${mark}`, labels: ["lockstep"], isPull: true });
    expect((await upsertIssue(clientFor(fake, true), REPO, input)).action).toBe("created");
  });

  it("refuses to open an issue when it could not read every open issue", async () => {
    fake = await startFake({ maxPerPage: 1 });
    fake.seedRepo("acme/api");
    for (let i = 0; i < 12; i += 1) fake.seedIssue("acme/api", { title: `issue ${i}` });
    await expect(upsertIssue(clientFor(fake, true), REPO, input)).rejects.toThrow(/may be a duplicate/);
    expect(fake.writes()).toEqual([]);
  });

  it("closes the issue when nothing is left, and opens none when there was none", async () => {
    fake = await startFake();
    fake.seedRepo("acme/api");
    expect((await upsertIssue(clientFor(fake, true), REPO, { ...input, resolved: true })).action).toBe("unchanged");
    expect(fake.writes()).toEqual([]);
    await upsertIssue(clientFor(fake, true), REPO, input);
    await upsertIssue(clientFor(fake, true), REPO, { ...input, body: `${mark}\nall clear`, resolved: true });
    expect(fake.issues("acme/api")[0]).toMatchObject({ state: "closed", body: `${mark}\nall clear` });
  });
});

describe("body size", () => {
  it("cuts an oversized body to the limit and keeps its marker", () => {
    const body = `${"x".repeat(BODY_LIMIT + 5000)}\n${MARK}`;
    const cut = fitBody(body);
    expect(cut.length).toBeLessThanOrEqual(BODY_LIMIT);
    expect(cut).toContain(MARK);
    expect(cut).toContain("Cut to fit");
  });
});
