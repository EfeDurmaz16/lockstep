import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FakeGitHub } from "../src/github/fake.js";
import { parseFleet } from "../src/github/fleet.js";
import { generateRepoKit as generateKit, parseSpec } from "../src/github/kit.js";
import { releaseVersion } from "../src/github/sdk-impact.js";
import { applySync, planSync } from "../src/github/sync.js";
import { clientFor, harbor, HARBOR_CLIENTS, harborV1Kit, run, startFake, tempDir, TOKEN, writeFleet } from "./helpers/github-fixture.js";

const SDK = "acme/harbor-sdk";
const PY = "acme/harbor-python";
const BRANCH = "lockstep/sync-kit";

let fake: FakeGitHub | undefined;
afterEach(async () => {
  await fake?.stop();
  fake = undefined;
});

/** A fleet of one generated SDK repository holding the Harbor v1 kit, and one hand-written Python SDK. */
async function fleet(options: Parameters<typeof startFake>[0] = {}, extraFiles: Record<string, string> = {}): Promise<{ fake: FakeGitHub; dir: string; args: string[] }> {
  fake = await startFake(options);
  fake.seedRepo(SDK, { ...harborV1Kit(), ...extraFiles });
  fake.seedRepo(PY, { "README.md": "# harbor-python\n" });
  const dir = tempDir();
  return { fake, dir, args: [harbor(2).path, "--fleet", writeFleet(dir), "--out", join(dir, "out")] };
}


/** The TypeScript SDK's source as one text: the sdk/ module tree (sdk.ts only re-exports it). */
function sdkText(files: Record<string, string>): string {
  return Object.entries(files).filter(([path]) => path.startsWith("sdk/")).map(([, text]) => text).join("\n");
}

describe("lockstep sync", () => {
  it("opens one pull request and one issue, then sends nothing on a rerun", async () => {
    const { fake, dir, args } = await fleet();
    const first = await run("sync", [...args, "--write"], { cwd: dir, fake });
    expect(first.code).toBe(0);
    expect(fake.pulls(SDK)).toHaveLength(1);
    expect(fake.issues(PY)).toHaveLength(1);
    const pull = fake.pulls(SDK)[0]!;
    expect(pull).toMatchObject({ head: BRANCH, base: "main", state: "open", title: "feat(sdk)!: sync with the Harbor API spec (0.1.0 to 0.2.0)" });
    expect(pull.body).toContain("`Customer.email` can now be null");
    expect(first.stdout).toContain(`opened pull request #${pull.number}`);

    // The branch holds exactly the kit v2 generates at the bumped version, one commit on top of main.
    const onBranch = fake.filesOn(SDK, BRANCH);
    expect(releaseVersion(onBranch)).toBe("0.2.0");
    // v2's new list: the branch's surface contract carries GET /v1/shipments.
    expect((JSON.parse(onBranch["surface-contract.json"] ?? "{}") as { operations: { key: string }[] }).operations.map((row) => row.key)).toContain("GET /v1/shipments");
    expect(onBranch["openapi.yaml"]).toBe(harbor(2).text);
    expect(onBranch["CHANGELOG.md"]).toContain("## [0.2.0]\n\n### Breaking");
    expect(onBranch["CHANGELOG.md"]).toContain("## [0.1.0]");
    expect(fake.commitOn(SDK, BRANCH)?.parents).toEqual([fake.branchSha(SDK, "main")]);
    expect(fake.filesOn(SDK, "main")["sdk.ts"]).not.toContain("listShipments");

    fake.clearRequests();
    const second = await run("sync", [...args, "--write"], { cwd: dir, fake });
    expect(second.code).toBe(0);
    expect(fake.writes()).toEqual([]);
    expect(fake.pulls(SDK)).toHaveLength(1);
    expect(fake.issues(PY)).toHaveLength(1);
    expect(second.stdout).toContain(`pull request #${pull.number} already carries this change`);
    expect(second.stdout).toContain("Sent 0 write requests");
  });

  it("updates the same pull request when the spec changes again", async () => {
    const { fake, dir, args } = await fleet();
    await run("sync", [...args, "--write"], { cwd: dir, fake });
    const number = fake.pulls(SDK)[0]!.number;
    const firstTip = fake.branchSha(SDK, BRANCH);

    const v3 = join(dir, "openapi-v3.yaml");
    writeFileSync(v3, harbor(2).text.replace("note: { type: string }", "note: { type: string }\n        nickname: { type: string }"));
    const third = await run("sync", [v3, ...args.slice(1), "--write"], { cwd: dir, fake });
    expect(third.code).toBe(0);
    expect(fake.pulls(SDK)).toHaveLength(1);
    expect(fake.pulls(SDK)[0]!.number).toBe(number);
    expect(fake.pulls(SDK)[0]!.body).toContain("`Customer.nickname` is a new field");
    expect(fake.branchSha(SDK, BRANCH)).not.toBe(firstTip);
    // Still one commit on top of main, not a stack.
    expect(fake.commitOn(SDK, BRANCH)?.parents).toEqual([fake.branchSha(SDK, "main")]);
    expect(sdkText(fake.filesOn(SDK, BRANCH))).toContain("nickname");
    expect(third.stdout).toContain(`updated pull request #${number}`);
  });

  it("sends zero write requests on a dry run, and still says what it would do", async () => {
    const { fake, dir, args } = await fleet();
    const result = await run("sync", args, { cwd: dir, fake });
    expect(result.code).toBe(0);
    expect(fake.writes()).toEqual([]);
    expect(fake.requests.length).toBeGreaterThan(0);
    expect(fake.pulls(SDK)).toEqual([]);
    expect(fake.issues(PY)).toEqual([]);
    expect(result.stdout).toContain("would open a pull request");
    expect(result.stdout).toContain("issue: would be created on acme/harbor-python (dry run)");
    expect(result.stdout).toMatch(/Dry run: \d+ write requests planned, 0 sent/);
    expect(result.stdout).toContain(`POST /repos/${SDK}/pulls`);
    const plan = JSON.parse(readFileSync(join(dir, "out/plan.json"), "utf8")) as { write: boolean; targets: Array<{ id: string; action: string }> };
    expect(plan.write).toBe(false);
    expect(plan.targets.map((target) => [target.id, target.action])).toEqual([["kit", "open"], ["python", "would-create"]]);
  });

  it("writes a patch that git applies to the SDK repository and that yields the planned kit", async () => {
    const { fake, dir, args } = await fleet();
    await run("sync", args, { cwd: dir, fake });
    const repo = join(dir, "checkout");
    for (const [path, text] of Object.entries(harborV1Kit())) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), text);
    }
    execFileSync("git", ["init", "-q"], { cwd: repo });
    execFileSync("git", ["apply", "--whitespace=nowarn", join(dir, "out/kit.patch")], { cwd: repo });
    const v2 = harbor(2);
    const expected = generateKit(v2.ir, { specText: v2.text, version: "0.2.0", changelog: readFileSync(join(repo, "CHANGELOG.md"), "utf8") });
    for (const [path, text] of Object.entries(expected)) {
      expect(readFileSync(join(repo, path), "utf8"), path).toBe(text);
    }
  });

  it("does nothing once the pull request is merged", async () => {
    const { fake, dir, args } = await fleet();
    await run("sync", [...args, "--write"], { cwd: dir, fake });
    // Merge: main now holds what the sync branch held.
    fake.commitFiles(SDK, "main", fake.filesOn(SDK, BRANCH), "Merge sync");
    fake.closePull(SDK, fake.pulls(SDK)[0]!.number);
    fake.clearRequests();
    const after = await run("sync", [...args, "--write"], { cwd: dir, fake });
    expect(after.stdout).toContain("acme/harbor-sdk already matches the spec");
    expect(fake.writes().filter((request) => request.path.startsWith(`/repos/${SDK}`))).toEqual([]);
    expect(fake.pulls(SDK)).toHaveLength(1);
  });

  it("refuses to overwrite a commit a human pushed to the sync branch", async () => {
    const { fake, dir, args } = await fleet();
    await run("sync", [...args, "--write"], { cwd: dir, fake });
    fake.commitFiles(SDK, BRANCH, { "sdk.ts": "// hand fix\n" }, "fix: patch the client by hand");
    const tip = fake.branchSha(SDK, BRANCH);
    const v3 = join(dir, "openapi-v3.yaml");
    writeFileSync(v3, harbor(2).text.replace("note: { type: string }", "note: { type: string }\n        nickname: { type: string }"));
    fake.clearRequests();
    const blocked = await run("sync", [v3, ...args.slice(1), "--write"], { cwd: dir, fake });
    expect(blocked.code).toBe(1);
    expect(blocked.stdout).toContain("BLOCKED");
    expect(blocked.stdout).toContain("fix: patch the client by hand");
    expect(fake.branchSha(SDK, BRANCH)).toBe(tip);
    expect(fake.writes().filter((request) => request.path.startsWith(`/repos/${SDK}`))).toEqual([]);

    const forced = await run("sync", [v3, ...args.slice(1), "--write", "--force-branch"], { cwd: dir, fake });
    expect(forced.code).toBe(0);
    expect(sdkText(fake.filesOn(SDK, BRANCH))).toContain("nickname");
  });

  it("keeps syncing a branch GitHub's Update branch button merged the base into, and blocks a merge of anything else", async () => {
    const { fake, dir, args } = await fleet();
    await run("sync", [...args, "--write"], { cwd: dir, fake });
    fake.commitFiles(SDK, "main", { "NOTES.md": "notes\n" }, "docs: add notes");
    fake.mergeBranch(SDK, BRANCH, "main", "Merge branch 'main' into lockstep/sync-kit");
    const spec = (field: string): string => {
      const path = join(dir, `openapi-${field}.yaml`);
      writeFileSync(path, harbor(2).text.replace("note: { type: string }", `note: { type: string }\n        ${field}: { type: string }`));
      return path;
    };
    const updated = await run("sync", [spec("nickname"), ...args.slice(1), "--write"], { cwd: dir, fake });
    expect(updated.code).toBe(0);
    expect(updated.stdout).not.toContain("BLOCKED");
    expect(sdkText(fake.filesOn(SDK, BRANCH))).toContain("nickname");
    expect(fake.pulls(SDK)).toHaveLength(1);

    // A merge that brings in a branch that is not the base carries a human's work.
    fake.commitFiles(SDK, "hand-fixes", { "sdk.ts": "// patched by hand\n" }, "fix: hand patch");
    fake.mergeBranch(SDK, BRANCH, "hand-fixes", "Merge branch 'hand-fixes' into lockstep/sync-kit");
    const tip = fake.branchSha(SDK, BRANCH);
    const blocked = await run("sync", [spec("alias"), ...args.slice(1), "--write"], { cwd: dir, fake });
    expect(blocked.code).toBe(1);
    expect(blocked.stdout).toContain("BLOCKED");
    expect(fake.branchSha(SDK, BRANCH)).toBe(tip);
  });

  it("does not move the sync branch when a human pushed to it after the plan was read", async () => {
    const { fake } = await fleet();
    const v2 = harbor(2);
    const target = parseFleet("sdks:\n  - { id: kit, repo: acme/harbor-sdk }\n", "/tmp/fleet.yml").targets[0];
    if (target?.kind !== "generated") throw new Error("fixture");
    const context = { client: clientFor(fake, true), specPath: v2.path, specText: v2.text, after: v2.ir };
    // The branch exists and is Lockstep's: an earlier sync pushed it.
    await applySync(await planSync(target, context), context);
    const v3text = v2.text.replace("note: { type: string }", "note: { type: string }\n        nickname: { type: string }");
    const v3 = { text: v3text, ir: parseSpec(v2.path, v3text) };
    const later = { ...context, specText: v3.text, after: v3.ir };
    const plan = await planSync(target, later);
    expect(plan.action).toBe("update");
    // Between plan and apply, a human pushes a fix to the sync branch.
    const human = fake.commitFiles(SDK, BRANCH, { "sdk.ts": "// hand fix\n" }, "fix: hand patch");
    fake.clearRequests();
    await expect(applySync(plan, later)).rejects.toThrow(/moved since the plan was read/);
    expect(fake.branchSha(SDK, BRANCH)).toBe(human);
    expect(fake.writes()).toEqual([]);
  });

  it("does not delete a workflow file the kit stopped emitting unless the fleet file allows workflows", async () => {
    fake = await startFake();
    const manifest = JSON.parse(harborV1Kit()["artifact-manifest.json"]!) as { files: Array<{ path: string; bytes: number; sha256: string }> };
    manifest.files.push({ path: "legacy.yml", bytes: 1, sha256: "0".repeat(64) });
    const kit: Record<string, string> = { ...harborV1Kit(), "artifact-manifest.json": `${JSON.stringify(manifest, null, 2)}\n`, "legacy.yml": "on: push\n" };
    fake.seedRepo(SDK, Object.fromEntries(Object.entries(kit).map(([file, text]) => [`.github/workflows/${file}`, text])));
    const dir = tempDir();
    const fleetPath = writeFleet(dir, "sdks:\n  - { id: kit, repo: acme/harbor-sdk, path: .github/workflows }\n");
    const result = await run("sync", [harbor(2).path, "--fleet", fleetPath, "--out", join(dir, "out"), "--write"], { cwd: dir, fake });
    expect(result.code).toBe(0);
    expect(fake.writes()).toEqual([]);
    expect(fake.filesOn(SDK, "main")[".github/workflows/legacy.yml"]).toBe("on: push\n");
  });

  it("does not reopen a pull request a human closed for the same change", async () => {
    const { fake, dir, args } = await fleet();
    await run("sync", [...args, "--write"], { cwd: dir, fake });
    fake.closePull(SDK, fake.pulls(SDK)[0]!.number);
    fake.clearRequests();
    const again = await run("sync", [...args, "--write"], { cwd: dir, fake });
    expect(again.code).toBe(1);
    expect(again.stdout).toContain("was closed without merging");
    expect(fake.pulls(SDK)).toHaveLength(1);
    expect(fake.writes().filter((request) => request.path.startsWith(`/repos/${SDK}`))).toEqual([]);
  });

  it("deletes a generated file the new kit no longer emits, and leaves files it does not own", async () => {
    const manifest = JSON.parse(harborV1Kit()["artifact-manifest.json"]!) as { files: Array<{ path: string; bytes: number; sha256: string }> };
    manifest.files.push({ path: "legacy_client.py", bytes: 1, sha256: "0".repeat(64) });
    const { fake, dir, args } = await fleet({}, {
      "artifact-manifest.json": `${JSON.stringify(manifest, null, 2)}\n`,
      "legacy_client.py": "# generated long ago\n",
      "NOTES.md": "hand-written notes\n",
    });
    const result = await run("sync", [...args, "--write"], { cwd: dir, fake });
    expect(result.code).toBe(0);
    const onBranch = fake.filesOn(SDK, BRANCH);
    expect("legacy_client.py" in onBranch).toBe(false);
    expect(onBranch["NOTES.md"]).toBe("hand-written notes\n");
    expect(result.stdout).toContain("- legacy_client.py");
  });

  it("never commits to the base branch when the fleet file names it as the sync branch", async () => {
    // `branch: main` with no `base`: the base is only known once the repository says its default branch is main.
    const { fake, dir } = await fleet();
    const mainBefore = fake.branchSha(SDK, "main");
    const fleetPath = writeFleet(dir, "sdks:\n  - id: kit\n    repo: acme/harbor-sdk\n    kind: generated\n    branch: main\n");
    const result = await run("sync", [harbor(2).path, "--fleet", fleetPath, "--out", join(dir, "out"), "--write"], { cwd: dir, fake });
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("BLOCKED");
    expect(result.stdout).toContain("is the base branch");
    expect(fake.writes()).toEqual([]);
    expect(fake.branchSha(SDK, "main")).toBe(mainBefore);
    expect(fake.filesOn(SDK, "main")["sdk.ts"]).not.toContain("listShipments");
    expect(fake.pulls(SDK)).toEqual([]);

    // Offline, the base is assumed to be main, and the same refusal holds.
    const offline = await run("sync", [harbor(2).path, "--fleet", fleetPath, "--base-spec", harbor(1).path, "--out", join(dir, "out")], { cwd: dir, fake, token: null });
    expect(offline.code).toBe(1);
    expect(offline.stdout).toContain("BLOCKED");
  });

  it("applySync refuses a plan whose branch is its base, before any write", async () => {
    const { fake } = await fleet();
    const v2 = harbor(2);
    const client = clientFor(fake, true);
    const target = parseFleet("sdks:\n  - { id: kit, repo: acme/harbor-sdk }\n", "/tmp/fleet.yml").targets[0];
    if (target?.kind !== "generated") throw new Error("fixture");
    const context = { client, specPath: v2.path, specText: v2.text, after: v2.ir };
    const plan = await planSync(target, context);
    expect(plan.action).toBe("open");
    await expect(applySync({ ...plan, branch: plan.base }, context)).rejects.toThrow(/is the base branch/);
    expect(fake.writes()).toEqual([]);
  });

  it("the fake answers 422 to a pull request with nothing to merge, as GitHub does", async () => {
    const { fake } = await fleet();
    const client = clientFor(fake, true);
    await expect(client.mutate("POST", `/repos/${SDK}/pulls`, { title: "t", head: "main", base: "main" }, "same branch")).rejects.toMatchObject({ status: 422 });
    await client.mutate("POST", `/repos/${SDK}/git/refs`, { ref: "refs/heads/empty", sha: fake.branchSha(SDK, "main") }, "branch at main");
    await expect(client.mutate("POST", `/repos/${SDK}/pulls`, { title: "t", head: "empty", base: "main" }, "no commits ahead")).rejects.toThrow(/No commits between main and empty/);
    expect(fake.pulls(SDK)).toEqual([]);
  });

  it("refuses a repository too large to list, rather than leave stale files behind", async () => {
    const { fake, dir, args } = await fleet({ truncateTrees: true });
    const result = await run("sync", [...args, "--write", "--only", "kit"], { cwd: dir, fake });
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("too large to list");
    expect(fake.writes()).toEqual([]);
  });

  it("never writes a workflow file unless the fleet file allows it", async () => {
    const { fake, dir } = await fleet();
    const fleetPath = writeFleet(dir, "sdks:\n  - { id: kit, repo: acme/harbor-sdk, path: .github/workflows }\n");
    const result = await run("sync", [harbor(2).path, "--fleet", fleetPath, "--out", join(dir, "out"), "--write"], { cwd: dir, fake });
    expect(result.stdout).toContain("already matches the spec");
    expect(fake.writes()).toEqual([]);
    const allowed = writeFleet(dir, "sdks:\n  - { id: kit, repo: acme/harbor-sdk, path: .github/workflows, allowWorkflows: true }\n");
    await run("sync", [harbor(2).path, "--fleet", allowed, "--out", join(dir, "out"), "--write"], { cwd: dir, fake });
    expect(Object.keys(fake.filesOn(SDK, BRANCH)).some((path) => path.startsWith(".github/workflows/"))).toBe(true);
  });

  it("keeps going when one repository fails, and exits non-zero", async () => {
    const { fake, dir } = await fleet();
    const fleetPath = writeFleet(dir, "sdks:\n  - { id: gone, repo: acme/does-not-exist }\n  - { id: kit, repo: acme/harbor-sdk }\n");
    const result = await run("sync", [harbor(2).path, "--fleet", fleetPath, "--out", join(dir, "out"), "--write"], { cwd: dir, fake });
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("gone (acme/does-not-exist): FAILED");
    expect(fake.pulls(SDK)).toHaveLength(1);
  });

  it("never prints the token, in output, files or errors", async () => {
    const { fake, dir } = await fleet({ echoAuthorization: true });
    const fleetPath = writeFleet(dir, "sdks:\n  - { id: gone, repo: acme/does-not-exist }\n  - { id: kit, repo: acme/harbor-sdk }\n");
    const result = await run("sync", [harbor(2).path, "--fleet", fleetPath, "--out", join(dir, "out"), "--write", "--verbose"], { cwd: dir, fake });
    expect(fake.requests.every((request) => request.authorization === `Bearer ${TOKEN}`)).toBe(true);
    expect(result.stderr).toContain("github: GET");
    for (const text of [result.stdout, result.stderr, readFileSync(join(dir, "out/plan.json"), "utf8"), readFileSync(join(dir, "out/kit.pr.md"), "utf8"), fake.pulls(SDK)[0]?.body ?? ""]) {
      expect(text).not.toContain(TOKEN);
    }
    // The fake echoes the bare token, so only a scrub that knows this token can produce this.
    expect(result.stdout).toContain("bad credentials [REDACTED]");
  });

  it("plans offline from the base spec when there is no token, and makes no request at all", async () => {
    const { fake, dir, args } = await fleet();
    const result = await run("sync", [...args, "--base-spec", harbor(1).path], { cwd: dir, fake, token: null });
    expect(result.code).toBe(0);
    expect(fake.requests).toEqual([]);
    expect(result.stdout).toContain("No token set");
    expect(result.stdout).toContain("would open a pull request");
    expect(result.stdout).toContain("0.1.0 -> 0.2.0");
    expect(existsSync(join(dir, "out/kit.patch"))).toBe(true);
    expect(existsSync(join(dir, "out/python.issue.md"))).toBe(true);
  });

  describe("the hand-written SDK issue tracks the SDK, not one push", () => {
    const NODE = "acme/harbor-node";
    const MODELS = "export interface Customer {\n  id: string;\n  email: string;\n}\nexport interface NewShipment {\n  order_id: string;\n}\n";

    /** A typed hand-written TypeScript SDK checkout, and a fleet that lists only it. */
    async function typedSdk(): Promise<{ fake: FakeGitHub; dir: string; checkout: string; args: (spec: string, base?: string) => string[] }> {
      const started = await startFake();
      fake = started;
      started.seedRepo(NODE, { "README.md": "# harbor-node\n" });
      const dir = tempDir();
      const checkout = join(dir, "harbor-node");
      mkdirSync(checkout);
      writeFileSync(join(checkout, "sdk.ts"), readFileSync(join(HARBOR_CLIENTS, "typescript/sdk.ts"), "utf8"));
      writeFileSync(join(checkout, "models.ts"), MODELS);
      const fleetPath = writeFleet(dir, `sdks:\n  - { id: node, repo: ${NODE}, kind: handwritten, language: typescript, checkout: ${checkout} }\n`);
      const args = (spec: string, base?: string): string[] => [spec, "--fleet", fleetPath, "--out", join(dir, "out"), "--write", ...(base ? ["--base-spec", base] : [])];
      return { fake: started, dir, checkout, args };
    }

    it("keeps open items across a push with an empty diff and a run with no base", async () => {
      const { fake, dir, args } = await typedSdk();
      const first = await run("sync", args(harbor(2).path, harbor(1).path), { cwd: dir, fake });
      expect(first.code).toBe(0);
      const issue = fake.issues(NODE)[0]!;
      expect(issue.body).toContain("### Changes this SDK must follow");
      expect(issue.body).toContain("`country` is now required in `NewShipment`");
      const open = (body: string): string[] => [...body.matchAll(/<!-- lockstep:item ([0-9a-f]{12}) -->/g)].map((match) => match[1] ?? "").sort();
      const keys = open(issue.body);
      expect(keys.length).toBeGreaterThan(1);

      // The next push does not touch the spec. Nothing was fixed, so nothing is dropped.
      const empty = await run("sync", args(harbor(2).path, harbor(2).path), { cwd: dir, fake });
      expect(empty.code).toBe(0);
      expect(fake.issues(NODE)).toHaveLength(1);
      expect(fake.issues(NODE)[0]).toMatchObject({ state: "open" });
      expect(open(fake.issues(NODE)[0]!.body)).toEqual(keys);
      expect(fake.issues(NODE)[0]!.body).toContain("`country` is now required in `NewShipment`. Requests without it are rejected. (from an earlier spec change)");
      expect(empty.stdout).toContain(`carried:  ${keys.length} open from earlier runs, 0 resolved now`);

      const noBase = await run("sync", args(harbor(2).path), { cwd: dir, fake });
      expect(noBase.stdout).toContain("no base spec:");
      expect(noBase.stdout).toContain("Items already open on the issue are kept");
      expect(noBase.stdout).toContain("issue: already up to date");
      expect(open(fake.issues(NODE)[0]!.body)).toEqual(keys);
    });

    it("drops an item a human ticked off, and closes the issue only when the code is fixed", async () => {
      const { fake, dir, checkout, args } = await typedSdk();
      await run("sync", args(harbor(2).path, harbor(1).path), { cwd: dir, fake });
      const issue = fake.issues(NODE)[0]!;
      // Tick the nullable email item by hand, as GitHub does when a box is clicked.
      issue.body = issue.body.replace(/- \[ \] (\*\*Breaking\.\*\* `Customer\.email` can now be null)/, "- [x] $1");
      const ticked = await run("sync", args(harbor(2).path, harbor(2).path), { cwd: dir, fake });
      // One tick resolves the change under every operation that listed it.
      expect(ticked.stdout).toMatch(/resolved: GET \/v1\/customers\/\{id\} now nullable \(ticked off in the issue\)/);
      expect(ticked.stdout).toMatch(/resolved: POST \/v1\/customers now nullable \(ticked off in the issue\)/);
      expect(fake.issues(NODE)[0]!.body).not.toContain("`Customer.email` can now be null");
      expect(fake.issues(NODE)[0]).toMatchObject({ state: "open" });

      // Fix the SDK: the required field, the new field, and the new operation.
      writeFileSync(join(checkout, "models.ts"), "export interface Customer {\n  id: string;\n  email: string | null;\n  note?: string;\n}\nexport interface NewShipment {\n  order_id: string;\n  country: string;\n}\n");
      writeFileSync(join(checkout, "shipments.ts"), "export const listShipments = (c: any) => c.request(\"GET\", \"/v1/shipments\");\n");
      const fixed = await run("sync", args(harbor(2).path, harbor(2).path), { cwd: dir, fake });
      expect(fixed.code).toBe(0);
      expect(fixed.stdout).toContain("(the code now handles it)");
      expect(fake.issues(NODE)[0]).toMatchObject({ state: "closed" });
      expect(fake.requests.find((request) => request.method === "PATCH" && (request.body as { state?: string })?.state === "closed")?.body).toMatchObject({ state_reason: "completed" });
    });

    it("lists nothing changed for an untyped SDK that passes bodies through (python-fixed)", async () => {
      fake = await startFake();
      fake.seedRepo(PY, { "README.md": "# harbor-python\n" });
      const dir = tempDir();
      const fleetPath = writeFleet(dir, `sdks:\n  - { id: python, repo: ${PY}, kind: handwritten, language: python, checkout: ${join(HARBOR_CLIENTS, "python-fixed")} }\n`);
      const result = await run("sync", [harbor(2).path, "--base-spec", harbor(1).path, "--fleet", fleetPath, "--out", join(dir, "out"), "--write"], { cwd: dir, fake });
      expect(result.stdout).toContain("0 removed, 0 changed, 1 missing");
      expect(fake.issues(PY)[0]!.body).not.toContain("### Changes this SDK must follow");
    });

    /** A spec repository whose last push moved the spec from Harbor v1 to v2, and the push event GitHub would send. */
    function pushedRepo(dir: string, before?: string): { spec: string; env: Record<string, string> } {
      const repo = join(dir, "api");
      mkdirSync(repo);
      const git = (...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: repo, encoding: "utf8" }).trim();
      git("init", "-q", "-b", "main");
      writeFileSync(join(repo, "openapi.yaml"), harbor(1).text);
      git("add", ".");
      git("commit", "-q", "-m", "v1");
      const v1 = git("rev-parse", "HEAD");
      writeFileSync(join(repo, "openapi.yaml"), harbor(2).text);
      git("commit", "-q", "-am", "v2");
      const event = join(dir, "push.json");
      writeFileSync(event, JSON.stringify({ ref: "refs/heads/main", before: before ?? v1, after: git("rev-parse", "HEAD") }));
      return { spec: join(repo, "openapi.yaml"), env: { GITHUB_EVENT_NAME: "push", GITHUB_EVENT_PATH: event } };
    }

    it("on a push event, compares against the commit before the push without --base", async () => {
      const { fake, dir, args } = await typedSdk();
      const pushed = pushedRepo(dir);
      const result = await run("sync", args(pushed.spec), { cwd: dir, fake, env: pushed.env });
      expect(result.code).toBe(0);
      expect(result.stdout).not.toContain("no base spec:");
      expect(fake.issues(NODE)[0]!.body).toContain("`country` is now required in `NewShipment`");
    });

    it("says plainly when the commit before the push is not in the checkout, and still runs", async () => {
      const { fake, dir, args } = await typedSdk();
      const pushed = pushedRepo(dir, "1234567890abcdef1234567890abcdef12345678");
      const result = await run("sync", args(pushed.spec), { cwd: dir, fake, env: pushed.env });
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("no base spec: the commit before this push (1234567) is not in this checkout (check out with fetch-depth: 0)");
      expect(result.stdout).toContain("Changes from this push could not be listed.");
    });
  });

  it("needs a fleet file and names the one it looked for", async () => {
    const result = await run("sync", [harbor(2).path], { cwd: tempDir(), token: null });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(".lockstep/fleet.yml");
  });
});
