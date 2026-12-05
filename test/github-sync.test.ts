// `lockstep sync` (the release train, src/train) end to end in process, against the GitHub fake on a real
// loopback socket: a legacy .lockstep/fleet.yml read as train targets, Harbor v1 kit in the SDK repository, the
// v2 spec as the change. Rolling-branch rules (human commits, base moves, refusals) are in test/train-rolling.test.ts;
// the 20 labeled changes on 3 fleets are in test/train-fleets.test.ts.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FakeGitHub } from "./helpers/github-fake.js";
import { harbor, HARBOR_CLIENTS, harborV1Kit, run, startFake, tempDir, TOKEN, writeFleet } from "./helpers/github-fixture.js";

const SDK = "acme/harbor-sdk";
const PY = "acme/harbor-python";
const BRANCH = "lockstep/kit";

let fake: FakeGitHub | undefined;
afterEach(async () => {
  await fake?.stop();
  fake = undefined;
});

/** A fleet of one generated SDK repository holding the Harbor v1 kit, and one hand-written Python SDK. */
async function fleet(options: Parameters<typeof startFake>[0] = {}, fleetText?: string): Promise<{ fake: FakeGitHub; dir: string; args: string[] }> {
  fake = await startFake(options);
  fake.seedRepo(SDK, harborV1Kit());
  fake.seedRepo(PY, { "README.md": "# harbor-python\n" });
  const dir = tempDir();
  return { fake, dir, args: [harbor(2).path, "--base-spec", harbor(1).path, "--fleet", writeFleet(dir, fleetText), "--out", join(dir, "out")] };
}

/** The TypeScript SDK's source as one text: the sdk/ module tree (sdk.ts only re-exports it). */
function sdkText(files: Record<string, string>): string {
  return Object.entries(files).filter(([path]) => path.startsWith("sdk/")).map(([, text]) => text).join("\n");
}

describe("lockstep sync", () => {
  it("opens one pull request and one issue, then sends nothing on a rerun", async () => {
    const { fake, dir, args } = await fleet();
    const first = await run("sync", [...args, "--write"], { cwd: dir, fake });
    expect(first.code, first.stdout + first.stderr).toBe(0);
    expect(first.stderr).toContain("is the old fleet file");
    expect(fake.pulls(SDK)).toHaveLength(1);
    expect(fake.issues(PY)).toHaveLength(1);
    const pull = fake.pulls(SDK)[0]!;
    expect(pull).toMatchObject({ head: BRANCH, base: "main", state: "open" });
    expect(pull.title).toMatch(/^feat\(sdk\)!: sync with the Harbor API spec \(0\.1\.0 to 0\.2\.0\)$/);
    expect(pull.body).toContain("### What changed");
    expect(first.stdout).toContain(`opened pull request #${pull.number}`);

    // The branch holds the kit v2 generates at the bumped version, one commit on top of main.
    const onBranch = fake.filesOn(SDK, BRANCH);
    expect(JSON.parse(onBranch[".lockstep/release.json"]!).version).toBe("0.2.0");
    // v2's new list: the branch's surface contract carries GET /v1/shipments.
    expect((JSON.parse(onBranch["surface-contract.json"] ?? "{}") as { operations: { key: string }[] }).operations.map((row) => row.key)).toContain("GET /v1/shipments");
    expect(onBranch["openapi.yaml"]).toBe(harbor(2).text);
    expect(onBranch["CHANGELOG.md"]).toContain("## [0.2.0]");
    expect(onBranch["CHANGELOG.md"]).toContain("## [0.1.0]");
    expect(fake.commitOn(SDK, BRANCH)?.parents).toEqual([fake.branchSha(SDK, "main")]);
    expect(sdkText(fake.filesOn(SDK, "main"))).not.toContain("listShipments");

    fake.clearRequests();
    const second = await run("sync", [...args, "--write"], { cwd: dir, fake });
    expect(second.code).toBe(0);
    expect(fake.writes()).toEqual([]);
    expect(fake.pulls(SDK)).toHaveLength(1);
    expect(fake.issues(PY)).toHaveLength(1);
    expect(second.stdout).toContain(`up to date #${pull.number}`);
    expect(second.stdout).toContain("Sent 0 write requests");
  });

  it("updates the same pull request in place when the spec changes again", async () => {
    const { fake, dir, args } = await fleet();
    await run("sync", [...args, "--write"], { cwd: dir, fake });
    const number = fake.pulls(SDK)[0]!.number;
    const firstTip = fake.branchSha(SDK, BRANCH);
    const v3 = join(dir, "openapi-v3.yaml");
    writeFileSync(v3, harbor(2).text.replace("note: { type: string }", "note: { type: string }\n        nickname: { type: string }"));
    const third = await run("sync", [v3, ...args.slice(1), "--write"], { cwd: dir, fake });
    expect(third.code, third.stdout + third.stderr).toBe(0);
    expect(fake.pulls(SDK)).toHaveLength(1);
    expect(fake.pulls(SDK)[0]!.number).toBe(number);
    expect(fake.branchSha(SDK, BRANCH)).not.toBe(firstTip);
    // Still one commit on top of main, not a stack.
    expect(fake.commitOn(SDK, BRANCH)?.parents).toEqual([fake.branchSha(SDK, "main")]);
    expect(sdkText(fake.filesOn(SDK, BRANCH))).toContain("nickname");
    expect(third.stdout).toContain(`updated pull request #${number}`);
  });

  it("sends zero write requests on a dry run, and still says what it would do", async () => {
    const { fake, dir, args } = await fleet();
    const result = await run("sync", args, { cwd: dir, fake });
    expect(result.code, result.stdout + result.stderr).toBe(0);
    expect(fake.writes()).toEqual([]);
    expect(fake.requests.length).toBeGreaterThan(0);
    expect(fake.pulls(SDK)).toEqual([]);
    expect(fake.issues(PY)).toEqual([]);
    expect(result.stdout).toContain("would open a pull request");
    expect(result.stdout).toContain("would open an issue");
    expect(result.stdout).toMatch(/Dry run: \d+ write requests planned, 0 sent/);
    expect(result.stdout).toContain(`POST /repos/${SDK}/pulls`);
    const plan = JSON.parse(readFileSync(join(dir, "out/plan.json"), "utf8")) as { write: boolean; targets: Array<{ id: string; action: { kind: string } }> };
    expect(plan.write).toBe(false);
    expect(plan.targets.map((target) => [target.id, target.action.kind])).toEqual([["kit", "open-pr"], ["python", "open-issue"]]);
  });

  it("does nothing once the pull request is merged", async () => {
    const { fake, dir, args } = await fleet();
    await run("sync", [...args, "--write"], { cwd: dir, fake });
    fake.commitFiles(SDK, "main", fake.filesOn(SDK, BRANCH), "Merge sync");
    fake.closePull(SDK, fake.pulls(SDK)[0]!.number);
    fake.clearRequests();
    const after = await run("sync", [...args, "--write"], { cwd: dir, fake });
    expect(after.stdout).toContain("kit (acme/harbor-sdk, generated): nothing to do for this target");
    expect(fake.writes().filter((request) => request.path.startsWith(`/repos/${SDK}`))).toEqual([]);
    expect(fake.pulls(SDK)).toHaveLength(1);
  });

  it("lists the hand-written Python SDK's affected calls by file and line, read by the SDK reader", async () => {
    const { fake, dir, args } = await fleet();
    const result = await run("sync", [...args, "--write"], { cwd: dir, fake });
    expect(result.code).toBe(0);
    const issue = fake.issues(PY)[0]!;
    expect(issue.title).toMatch(/^Lockstep: \d+ API changes? the python SDK must follow$/);
    expect(issue.body).toMatch(/- \[ \] `[A-Z]+ \/v1\/[^`]+`: .*\(`sdk\.py:\d+`/);
    expect(issue.body).toContain("<!-- lockstep:train-state ");
    expect(readdirSync(join(HARBOR_CLIENTS, "python"))).toContain("sdk.py");
  });

  it("drops an item a human ticked off, and closes the issue when nothing is left", async () => {
    const { fake, dir, args } = await fleet();
    await run("sync", [...args, "--write"], { cwd: dir, fake });
    const issue = fake.issues(PY)[0]!;
    issue.body = issue.body.replace(/- \[ \]/g, "- [x]");
    const second = await run("sync", [...args, "--write"], { cwd: dir, fake });
    expect(second.code).toBe(0);
    expect(second.stdout).toContain("(ticked off in the issue)");
    expect(fake.issues(PY)[0]).toMatchObject({ state: "closed" });
  });

  it("keeps going when one repository fails, and exits non-zero", async () => {
    const { fake, dir, args } = await fleet({}, `sdks:\n  - id: gone\n    repo: acme/does-not-exist\n    kind: generated\n  - id: kit\n    repo: ${SDK}\n    kind: generated\n`);
    const result = await run("sync", [...args, "--write"], { cwd: dir, fake });
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("gone (acme/does-not-exist, generated): BLOCKED (unreadable)");
    expect(fake.pulls(SDK)).toHaveLength(1);
  });

  it("never prints the token, in output, files or errors", async () => {
    const { fake, dir, args } = await fleet({ echoAuthorization: true }, `sdks:\n  - id: gone\n    repo: acme/does-not-exist\n    kind: generated\n`);
    const result = await run("sync", [...args, "--write", "--verbose"], { cwd: dir, fake });
    expect(fake.requests.every((request) => request.authorization === `Bearer ${TOKEN}`)).toBe(true);
    expect(result.stderr).toContain("github: GET");
    for (const text of [result.stdout, result.stderr, readFileSync(join(dir, "out/plan.json"), "utf8")]) expect(text).not.toContain(TOKEN);
  });

  it("plans nothing against a repository it cannot read when there is no token, and sends nothing", async () => {
    const { fake, dir, args } = await fleet();
    const result = await run("sync", args, { cwd: dir, fake, token: null });
    expect(result.code).toBe(1);
    expect(fake.requests).toEqual([]);
    expect(result.stdout).toContain("No token set");
    expect(result.stdout).toContain("BLOCKED (unreadable)");
  });

  it("needs a train file and names the ones it looked for", async () => {
    const dir = tempDir();
    const result = await run("sync", [harbor(2).path], { cwd: dir });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(".lockstep/train.yml (or a legacy .lockstep/fleet.yml)");
  });

  it("refuses --only with a target the train file does not name", async () => {
    const { fake, dir, args } = await fleet();
    const result = await run("sync", [...args, "--only", "kit,nope"], { cwd: dir, fake });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("--only names a target that is not in the train file: nope");
  });
});
