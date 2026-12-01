import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/index.js";
import { createCredentialStore } from "../src/runtime/credentials.js";
import { buildEnvView, type EnvView } from "../src/runtime/env.js";
import { createPolicyFetch, NetRefused } from "../src/runtime/net.js";
import { createSpawner } from "../src/runtime/spawn.js";
import { createWorkspace, QuotaExceeded, type Workspace, type WorkspaceBudget } from "../src/runtime/workspace.js";
import { deflatedZeros, tarGz, zipBytes } from "./helpers/runtime-archives.js";
import { fixtureGitEnv, makeBareRepo, startGitHttpServer, type BareRepo, type GitHttpServer } from "./helpers/runtime-git-http.js";

const run = promisify(execFile);
const MiB = 1024 * 1024;
const root = mkdtempSync(join(tmpdir(), "lockstep-runtime-workspace-"));
const serverRoot = join(root, "srv");
const fakeHome = join(root, "user-home");
const marker = join(root, "MARKER-hook-or-filter-ran");

let dumb: GitHttpServer;
let smart: GitHttpServer;
let lfs: RecordingServer;
let files: RecordingServer;
let sdk: BareRepo;
let scoped: BareRepo;
let view: EnvView;

function workspace(name: string, budget?: Partial<WorkspaceBudget>): Workspace {
  const credentials = createCredentialStore();
  return createWorkspace({
    spawn: createSpawner(view),
    http: createPolicyFetch({ credentials, userAgent: "lockstep/test" }),
    env: view,
    root: join(root, `cache-${name}`),
    ...(budget ? { budget } : {}),
    allowLoopbackRepos: true,
  });
}

beforeAll(async () => {
  lfs = await startRecordingServer();
  lfs.load({ steps: [], fallback: { status: 200, body: { json: {} } } });
  files = await startRecordingServer();
  const hook = "#!/bin/sh\ntouch " + JSON.stringify(marker) + "\n";
  sdk = makeBareRepo(serverRoot, "acme/sdk", [
    {
      files: {
        "README.md": "v1\n",
        "src/a.ts": "a1\n",
        ".gitattributes": "*.bin filter=lfs diff=lfs merge=lfs -text\n",
        ".lfsconfig": `[lfs]\n\turl = ${lfs.url}/lfs\n`,
        "model.bin": "version https://git-lfs.github.com/spec/v1\noid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\nsize 12\n",
        ".githooks/post-checkout": hook,
      },
      tag: "v1.0.0",
    },
    { files: { "src/b.ts": "b2\n" } },
    { files: { "src/a.ts": "a3\n", "docs/x.md": "x\n" }, tag: "v1.1.0" },
    { files: { "src/c.ts": "c4\n" }, remove: ["src/b.ts"] },
  ]);
  // A monorepo that tags releases <package>@<version>, as release-please and changesets do.
  scoped = makeBareRepo(serverRoot, "acme/monorepo", [
    { files: { "packages/sdk/package.json": '{ "name": "@acme/sdk", "version": "1.2.3" }\n' }, tag: "@acme/sdk@1.2.3" },
    { files: { "packages/sdk/src/index.ts": "export {};\n" } },
    { files: { "packages/sdk/README.md": "# sdk\n" } },
  ]);
  // A hook in the bare repository on the server side as well.
  writeFileSync(join(sdk.dir, "hooks", "post-checkout"), hook);
  chmodSync(join(sdk.dir, "hooks", "post-checkout"), 0o755);
  // 16 files of 4 MiB, each under the 5 MiB blob filter, so the pack itself is 64 MiB.
  makeBareRepo(serverRoot, "acme/big", [{ files: Object.fromEntries(Array.from({ length: 16 }, (_, index) => [`blob-${index}.bin`, randomBytes(4 * MiB)])) }]);

  // The user's own git config is hostile: a hooks path, a template dir with a hook and an LFS filter that runs a command.
  const hooks = join(fakeHome, "hooks");
  mkdirSync(join(fakeHome, "templates", "hooks"), { recursive: true });
  mkdirSync(hooks, { recursive: true });
  for (const dir of [hooks, join(fakeHome, "templates", "hooks")]) {
    writeFileSync(join(dir, "post-checkout"), hook);
    chmodSync(join(dir, "post-checkout"), 0o755);
  }
  writeFileSync(
    join(fakeHome, ".gitconfig"),
    `[core]\n\thooksPath = ${hooks}\n[init]\n\ttemplateDir = ${join(fakeHome, "templates")}\n[filter "lfs"]\n\tsmudge = "sh -c 'touch ${marker}; cat'"\n\trequired = true\n`,
  );
  view = buildEnvView({ processEnv: { PATH: process.env.PATH, HOME: fakeHome, TMPDIR: process.env.TMPDIR, LANG: "C", GIT_CONFIG_GLOBAL: join(fakeHome, ".gitconfig") } });
  dumb = await startGitHttpServer(serverRoot, { smart: false });
  smart = await startGitHttpServer(serverRoot, { smart: true });
}, 60_000);

afterAll(async () => {
  await dumb?.close();
  await smart?.close();
  await lfs?.close();
  await files?.close();
  rmSync(root, { recursive: true, force: true });
});

describe("runtime workspace clone", () => {
  // git refuses a shallow clone over the dumb protocol, so clones run against git http-backend; refs are also read over dumb HTTP.
  it("clones over smart HTTP, caches by sha, and drops the hooks dir", async () => {
    const ws = workspace("clone");
    const first = await ws.clone(`${smart.url}${sdk.path}`);
    expect(first.cached).toBe(false);
    expect(first.sha).toBe(sdk.shas[3]);
    expect(first.repo).toBe(`${smart.url}/acme/sdk`);
    expect(first.dir).toBe(join(ws.root, "repos", `127.0.0.1_${smart.port}`, "acme", "sdk", sdk.shas[3]!));
    expect(readFileSync(join(first.dir, "src/a.ts"), "utf8")).toBe("a3\n");
    expect(existsSync(join(first.dir, ".git", "hooks"))).toBe(false);
    expect(first.bytes).toBeGreaterThan(0);
    const used = ws.usedBytes();
    expect(used).toBe(first.bytes);
    const second = await ws.clone(`${smart.url}${sdk.path}`);
    expect(second).toMatchObject({ cached: true, dir: first.dir, sha: first.sha });
    expect(ws.usedBytes()).toBe(used);
    const tagged = await ws.clone(`${smart.url}${sdk.path}`, "v1.0.0");
    expect(tagged.sha).toBe(sdk.shas[0]);
    expect(readFileSync(join(tagged.dir, "src/a.ts"), "utf8")).toBe("a1\n");
    const bySha = await ws.clone(`${smart.url}${sdk.path}`, sdk.shas[1]);
    expect(bySha.sha).toBe(sdk.shas[1]);
    expect(readFileSync(join(bySha.dir, "src/b.ts"), "utf8")).toBe("b2\n");
    await ws.dispose();
  });

  it("runs no hook and no LFS filter, from the repository or from the user's git config", async () => {
    // The canary is armed: a plain clone under the user's config runs the hook and the filter.
    const armed = join(root, "armed-clone");
    // The system config is left out: a runner image installs git-lfs there (filter.lfs.process), which wins over the
    // user's smudge and fetches from the LFS server instead of running the canary. No prompt may wait for a credential.
    await run("git", ["clone", "-q", `${smart.url}${sdk.path}`, armed], { env: { PATH: process.env.PATH, HOME: fakeHome, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" } });
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);
    rmSync(armed, { recursive: true, force: true });
    const before = lfs.exchanges().length;
    const ws = workspace("canary");
    const checkout = await ws.clone(`${smart.url}${sdk.path}`, "v1.0.0");
    expect(existsSync(marker)).toBe(false);
    expect(lfs.exchanges().length).toBe(before);
    expect(readFileSync(join(checkout.dir, "model.bin"), "utf8")).toMatch(/^version https:\/\/git-lfs/);
    const partial = await ws.partialClone(`${smart.url}${sdk.path}`, "v1.0.0");
    expect(await partial.read("model.bin", 1024)).toBeDefined();
    expect(existsSync(marker)).toBe(false);
    await ws.dispose();
    // Four clones of one repository: a CI runner took over 20 s for them.
  }, 90_000);

  it("stops a 64 MiB repository at a 16 MiB clone cap and leaves no dir", async () => {
    const ws = workspace("big", { cloneCapBytes: 16 * MiB });
    let error: unknown;
    try {
      await ws.clone(`${smart.url}/acme/big.git`);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(QuotaExceeded);
    expect((error as QuotaExceeded).what).toBe("clone");
    expect((error as QuotaExceeded).limitBytes).toBe(16 * MiB);
    expect((error as Error).message).toMatch(/^refused: /);
    const home = join(ws.root, "repos", `127.0.0.1_${smart.port}`, "acme", "big");
    expect(readdirSync(home)).toEqual([]);
    expect(ws.usedBytes()).toBe(0);
    await ws.dispose();
  });

  it("resolves refs without cloning and refuses URLs and refs outside the rule", async () => {
    const ws = workspace("refs");
    expect(await ws.resolveRef(`${dumb.url}/acme/missing.git`)).toBeUndefined();
    expect(await ws.resolveRef(`${dumb.url}${sdk.path}`, "no-such-branch")).toBeUndefined();
    expect(await ws.resolveRef(`${dumb.url}${sdk.path}`)).toEqual({ sha: sdk.shas[3], ref: "main" });
    expect(await ws.resolveRef(`${dumb.url}${sdk.path}`, "v1.1.0")).toEqual({ sha: sdk.shas[2], ref: "v1.1.0" });
    for (const url of ["https://gitlab.com/acme/sdk", "https://github.com/acme", "https://github.com/acme/sdk/tree/main", "http://github.com/acme/sdk", "https://user:pw@github.com/acme/sdk", "file:///etc"]) {
      await expect(ws.resolveRef(url), url).rejects.toBeInstanceOf(NetRefused);
    }
    const strict = createWorkspace({ spawn: createSpawner(view), http: createPolicyFetch({ credentials: createCredentialStore(), userAgent: "t" }), env: view, root: join(root, "cache-strict") });
    await expect(strict.clone(`${smart.url}${sdk.path}`)).rejects.toBeInstanceOf(NetRefused);
    await expect(ws.clone(`${smart.url}${sdk.path}`, "--upload-pack=touch /tmp/x")).rejects.toThrow(/refused/);
    expect([...dumb.requests, ...smart.requests].some((request) => request.path.includes("upload-pack=touch"))).toBe(false);
    await ws.dispose();
  });
});

describe("runtime workspace ref names", () => {
  // '@slack/webhook@8.0.2' was refused as "not a branch, tag or sha name", and that one repository stopped a whole org.
  it("accepts a scoped <name>@<version> tag in resolveRef and commitsSince", async () => {
    const ws = workspace("scoped");
    const url = `${smart.url}${scoped.path}`;
    expect(await ws.resolveRef(url, "@acme/sdk@1.2.3")).toEqual({ sha: scoped.shas[0], ref: "@acme/sdk@1.2.3" });
    const clone = await ws.partialClone(url);
    expect(await clone.tags()).toEqual([{ name: "@acme/sdk@1.2.3", sha: scoped.shas[0] }]);
    const since = await clone.commitsSince("@acme/sdk@1.2.3");
    expect(since?.map((commit) => [commit.sha, commit.files])).toEqual([
      [scoped.shas[2], ["packages/sdk/README.md"]],
      [scoped.shas[1], ["packages/sdk/src/index.ts"]],
    ]);
    await ws.dispose();
  });

  it("refuses what git check-ref-format refuses, and a leading dash, before git runs", async () => {
    const ws = workspace("ref-rules");
    const url = `${smart.url}${scoped.path}`;
    const before = smart.requests.length;
    const refused = ["@", "main@{1}", "a..b", "-x", "--upload-pack=touch", "a//b", "/a", "a/", "a.", "a.lock", "a/b.lock/c", "a/.b", ".a", "a b", "a~1", "a^", "a:b", "a?", "a*", "a[", "a\\b", "a\u0001b", "a\u007fb", "", "x".repeat(201)];
    for (const ref of refused) await expect(ws.resolveRef(url, ref), JSON.stringify(ref)).rejects.toThrow(/^refused: /);
    expect(smart.requests.length).toBe(before);
    for (const ref of ["v1.0.0", "release/2.0", "@scope/pkg@1.0.0-beta.1", "sdk-v1+build.5", "pkg@v2"]) expect(await ws.resolveRef(url, ref), ref).toBeUndefined();
    await ws.dispose();
  });
});

describe("runtime workspace partial clone", () => {
  it("lists the tree with no blob fetched, reads one blob on demand, and is cached the second time", async () => {
    const ws = workspace("partial");
    const clone = await ws.partialClone(`${smart.url}${sdk.path}`);
    expect(clone).toMatchObject({ cached: false, sha: sdk.shas[3], repo: `${smart.url}/acme/sdk` });
    const afterClone = smart.uploadPacks();
    const tree = await clone.list();
    expect(tree).toContainEqual({ path: "src", type: "tree" });
    expect(tree).toContainEqual({ path: "src/c.ts", type: "blob" });
    expect(tree.map((entry) => entry.path)).not.toContain("src/b.ts");
    expect(smart.uploadPacks()).toBe(afterClone);
    const blob = await clone.read("src/a.ts", 1024);
    expect(Buffer.from(blob!).toString("utf8")).toBe("a3\n");
    expect(smart.uploadPacks()).toBe(afterClone + 1);
    expect(await clone.read("missing.txt", 1024)).toBeUndefined();
    await expect(clone.read("README.md", 1)).rejects.toBeInstanceOf(QuotaExceeded);
    const again = await ws.partialClone(`${smart.url}${sdk.path}`);
    expect(again).toMatchObject({ cached: true, gitDir: clone.gitDir });
    const old = await ws.partialClone(`${smart.url}${sdk.path}`, sdk.shas[1]);
    expect(old.sha).toBe(sdk.shas[1]);
    expect(Buffer.from((await old.read("src/b.ts", 1024))!).toString("utf8")).toBe("b2\n");
    await ws.dispose();
  });

  it("lists peeled tags and the commits since a tag with the paths each changed", async () => {
    const ws = workspace("history");
    const clone = await ws.partialClone(`${smart.url}${sdk.path}`);
    expect(await clone.tags()).toEqual([
      { name: "v1.0.0", sha: sdk.shas[0] },
      { name: "v1.1.0", sha: sdk.shas[2] },
    ]);
    const since = await clone.commitsSince("v1.0.0");
    expect(since?.map((commit) => [commit.sha, commit.files])).toEqual([
      [sdk.shas[3], ["src/b.ts", "src/c.ts"]],
      [sdk.shas[2], ["docs/x.md", "src/a.ts"]],
      [sdk.shas[1], ["src/b.ts"]],
    ]);
    expect(since?.[0]?.date).toBe("2026-01-01T00:00:00Z");
    expect(await clone.commitsSince("v1.1.0", 5)).toHaveLength(1);
    expect(await clone.commitsSince("no-such-tag")).toBeUndefined();
    await ws.dispose();
  });

  // pusher/pusher-http-python: a branch that started at the tag was merged with --no-ff after it, so the merge
  // has the tag as its first parent. `fetch --shallow-exclude=<tag>` cuts both parents of that merge, and the log
  // lost the branch's first commit and listed its second as a root that changed every file (7 code commits, not 8).
  it("lists every commit after a tag when a branch that started at the tag was merged after it", async () => {
    const work = join(root, "merge-work");
    mkdirSync(work, { recursive: true });
    const env = { ...process.env, ...fixtureGitEnv(join(root, "merge-home")) };
    const git = async (...args: string[]): Promise<string> => (await run("git", args, { cwd: work, env })).stdout.trim();
    await git("init", "-q", "-b", "main");
    writeFileSync(join(work, "a.py"), "1\n");
    writeFileSync(join(work, "README.md"), "r\n");
    await git("add", "-A");
    await git("commit", "-q", "-m", "base");
    await git("tag", "-a", "v1.0.0", "-m", "v1.0.0");
    await git("checkout", "-q", "-b", "x");
    writeFileSync(join(work, "a.py"), "1\n2\n");
    await git("commit", "-q", "-am", "a1");
    writeFileSync(join(work, "a.py"), "1\n2\n3\n");
    await git("commit", "-q", "-am", "a2");
    await git("checkout", "-q", "main");
    await git("merge", "-q", "--no-ff", "-m", "M1", "x");
    await git("checkout", "-q", "-b", "y", "v1.0.0");
    writeFileSync(join(work, "b.py"), "z\n");
    await git("add", "-A");
    await git("commit", "-q", "-m", "b1");
    await git("checkout", "-q", "main");
    await git("merge", "-q", "--no-ff", "-m", "M2", "y");
    const bySubject = new Map((await git("log", "--format=%s %H", "main")).split("\n").map((line) => line.split(" ") as [string, string]));
    const dir = join(serverRoot, "acme", "merged.git");
    await run("git", ["clone", "-q", "--bare", work, dir], { env });
    await run("git", ["--git-dir", dir, "update-server-info"], { env });
    const ws = workspace("merged");
    const clone = await ws.partialClone(`${smart.url}/acme/merged.git`);
    expect(clone.sha).toBe(bySubject.get("M2"));
    const since = await clone.commitsSince("v1.0.0");
    const rows = (since ?? []).map((commit) => [commit.sha, commit.files.join(",")]).sort();
    expect(rows).toEqual(
      [
        [bySubject.get("M2")!, ""],
        [bySubject.get("M1")!, ""],
        [bySubject.get("b1")!, "b.py"],
        [bySubject.get("a2")!, "a.py"],
        [bySubject.get("a1")!, "a.py"],
      ].sort(),
    );
    // The clone the readers share is left as it was: one commit deep.
    expect(readFileSync(join(clone.gitDir, "shallow"), "utf8").trim()).toBe(bySubject.get("M2"));
    await ws.dispose();
  });

  // box/kube-iptables-tailer: when nothing of the head's history is reachable from the tag, the shallow-exclude
  // fetch brings the whole history and the clone is no longer shallow; `--unshallow` then refuses ("on a complete
  // repository"), and the repository was reported as a network error.
  it("lists every commit of the head when the tag shares no history with it", async () => {
    const work = join(root, "orphan-work");
    mkdirSync(work, { recursive: true });
    const env = { ...process.env, ...fixtureGitEnv(join(root, "orphan-home")) };
    const git = async (...args: string[]): Promise<string> => (await run("git", args, { cwd: work, env })).stdout.trim();
    await git("init", "-q", "-b", "main");
    writeFileSync(join(work, "a.py"), "1\n");
    await git("add", "-A");
    await git("commit", "-q", "-m", "one");
    writeFileSync(join(work, "b.py"), "2\n");
    await git("add", "-A");
    await git("commit", "-q", "-m", "two");
    await git("checkout", "-q", "--orphan", "old");
    writeFileSync(join(work, "c.py"), "3\n");
    await git("add", "-A");
    await git("commit", "-q", "-m", "old");
    await git("tag", "-a", "v0.1.0", "-m", "v0.1.0");
    await git("checkout", "-q", "main");
    await git("branch", "-q", "-D", "old");
    const dir = join(serverRoot, "acme", "orphan.git");
    await run("git", ["clone", "-q", "--bare", "--single-branch", "--branch", "main", work, dir], { env });
    await run("git", ["--git-dir", dir, "fetch", "-q", work, "refs/tags/v0.1.0:refs/tags/v0.1.0"], { env });
    await run("git", ["--git-dir", dir, "update-server-info"], { env });
    const ws = workspace("orphan");
    const clone = await ws.partialClone(`${smart.url}/acme/orphan.git`);
    const since = await clone.commitsSince("v0.1.0");
    expect(since?.map((commit) => commit.files.join(","))).toEqual(["b.py", "a.py"]);
    await ws.dispose();
  });

  // FusionAuth/go-client tags releases on a commit after the default branch head, so every commit of the
  // branch is reachable from the tag. `fetch --shallow-exclude=<tag>` then fails with "error processing
  // shallow info", which was reported as a network error that "a second run may read".
  it("answers no commits since a tag that is ahead of the default branch", async () => {
    const ahead = makeBareRepo(serverRoot, "acme/tag-ahead", [{ files: { "go.mod": "module acme\n" } }, { files: { "version.go": "package acme\n" }, tag: "v1.71.0" }]);
    await run("git", ["--git-dir", ahead.dir, "update-ref", "refs/heads/main", ahead.shas[0]!]);
    await run("git", ["--git-dir", ahead.dir, "update-server-info"]);
    const ws = workspace("tag-ahead");
    const clone = await ws.partialClone(`${smart.url}${ahead.path}`);
    expect(clone.sha).toBe(ahead.shas[0]);
    expect(await clone.commitsSince("v1.71.0")).toEqual([]);
    // The ancestry check reads the tag's history in the walk repository: the shared clone stays one commit deep.
    const objects = await run("git", ["--git-dir", clone.gitDir, "cat-file", "--batch-all-objects", "--batch-check=%(objecttype) %(objectname)"]);
    expect(objects.stdout.split("\n").filter((line) => line.startsWith("commit ")).map((line) => line.slice(7))).toEqual([ahead.shas[0]]);
    await ws.dispose();
  });
});

describe("runtime workspace downloads and unpacking", () => {
  it("downloads from the one allowed host, unpacks by content, and caches both", async () => {
    const tgz = tarGz([{ name: "package/package.json", data: Buffer.from("{\"name\":\"x\"}") }, { name: "../evil", data: Buffer.from("no") }]);
    const wheel = zipBytes([{ name: "pkg/__init__.py", data: Buffer.from("x = 1\n") }]);
    files.load({
      steps: [
        { match: { path: "/x-1.0.0.tgz" }, respond: [{ status: 200, body: { base64: tgz.toString("base64") } }] },
        { match: { path: "/x-1.0.0-py3-none-any.whl" }, respond: [{ status: 200, body: { base64: wheel.toString("base64") } }] },
        { match: { path: "/big.tgz" }, respond: [{ status: 200, body: { base64: Buffer.alloc(2 * MiB).toString("base64") } }] },
      ],
    });
    const ws = workspace("download", { downloadCapBytes: MiB });
    const got = await ws.download(`${files.url}/x-1.0.0.tgz`, "127.0.0.1");
    expect(got.path).toBe(join(ws.root, "archives", got.sha256));
    expect(got.bytes).toBe(tgz.length);
    const unpacked = await ws.unpack(got.path);
    expect(readFileSync(join(unpacked.dir, "package/package.json"), "utf8")).toBe("{\"name\":\"x\"}");
    expect(unpacked.files).toBe(1);
    expect(existsSync(join(ws.root, "unpacked", "evil"))).toBe(false);
    expect(await ws.unpack(got.path)).toEqual(unpacked);
    const whl = await ws.download(`${files.url}/x-1.0.0-py3-none-any.whl`, "127.0.0.1");
    expect(readFileSync(join((await ws.unpack(whl.path)).dir, "pkg/__init__.py"), "utf8")).toBe("x = 1\n");
    await expect(ws.download(`${files.url}/big.tgz`, "127.0.0.1")).rejects.toMatchObject({ what: "download" });
    await expect(ws.download(`${files.url}/x-1.0.0.tgz`, "registry.npmjs.org")).rejects.toMatchObject({ code: "host" });
    await ws.dispose();
  });

  it("turns an archive over the unpack cap into QuotaExceeded and leaves nothing unpacked", async () => {
    const ws = workspace("bomb", { unpackCapBytes: MiB });
    const bombPath = join(root, "bomb.zip");
    writeFileSync(bombPath, zipBytes([{ name: "bomb.bin", compressed: await deflatedZeros(64 * MiB), declaredSize: 64 * MiB }]));
    await expect(ws.unpack(bombPath)).rejects.toMatchObject({ what: "unpack" });
    expect(readdirSync(join(ws.root, "unpacked"))).toEqual([]);
    const scratch = ws.scratch("probe");
    expect(existsSync(scratch)).toBe(true);
    await ws.dispose();
    expect(existsSync(scratch)).toBe(false);
  });
});
