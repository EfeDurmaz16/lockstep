import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGitHubReader } from "../src/org/github.js";
import { localRepoView, partialRepoView, publicPageStatus, remoteRepoView, repoCommitsSince, repoPageStatus, repoResolves, repoTags, resolveRepo, cloneUrl } from "../src/org/repo-view.js";
import { factStoreFromSnapshot, memoryFactStore, OfflineMiss } from "../src/org/store.js";
import { createRunMeter, type RepoListing } from "../src/org/types.js";
import { detectGenerator } from "../src/read/dialects/fingerprint.js";
import { header, type RecordingServer } from "../src/wirekit/index.js";
import { loopbackContext, orgScript, serve } from "./fixtures/org/scripts.js";
import { makeBareRepo, startGitHttpServer, type BareRepo, type GitHttpServer } from "./helpers/runtime-git-http.js";

const NOW = new Date("2026-11-18T12:00:00Z");
// git runs through the runtime spawner, which sees only the environment it is given.
const GIT_ENV = { PATH: process.env.PATH };
const root = mkdtempSync(join(tmpdir(), "lockstep-org-partial-"));
let git: GitHttpServer;
let raw: RecordingServer;
let api: RecordingServer;
let repo: BareRepo;

const listing: RepoListing = { owner: "acme", name: "acme-node", description: "Acme Node.js SDK", language: "TypeScript", topics: [], archived: false, fork: false, disabled: false, sizeKb: 12, pushedAt: "2026-01-01T00:00:00Z", defaultBranch: "main", homepage: "", stars: 1 };

beforeAll(async () => {
  repo = makeBareRepo(join(root, "srv"), "acme/acme-node", [
    {
      files: {
        "package.json": '{ "name": "acme", "version": "1.0.0" }\n',
        "README.md": "# Acme\n",
        ".stats.yml": "configured_endpoints: 7\nopenapi_spec_hash: 0f1e2d3c\n",
        "src/client.ts": "// File generated from our OpenAPI spec by Stainless.\nexport class Client {}\n",
      },
      tag: "v1.0.0",
    },
    { files: { "src/client.ts": "// File generated from our OpenAPI spec by Stainless.\nexport class Client { forms() {} }\n" } },
    { files: { "README.md": "# Acme\n\nMore words.\n" } },
  ]);
  git = await startGitHttpServer(join(root, "srv"), { smart: true });
  // raw.githubusercontent.com is rate limited here: every raw read answers 429, so files come from the partial clone.
  raw = await serve({ steps: [], fallback: { status: 429, body: { text: "Too Many Requests" } } });
  api = await serve({ steps: [], fallback: { status: 500, body: { text: "the REST API must not be called without a token" } } });
});

afterAll(async () => {
  await git?.close();
  await raw?.close();
  await api?.close();
  rmSync(root, { recursive: true, force: true });
});

describe("org repo view over a partial clone", () => {
  it("reads the tree with git, not REST, falls back from raw to the clone, and replays everything offline", async () => {
    const ctx = loopbackContext({ githubWeb: git.url, githubRaw: raw.url, githubApi: api.url }, { now: () => NOW, allowLoopbackRepos: true, cacheDir: join(root, "cache"), processEnv: GIT_ENV });
    const store = memoryFactStore(() => NOW);
    const meter = createRunMeter();
    const ref = await resolveRepo(listing, ctx, store, meter);
    expect(ref).toEqual({ host: "github.com", owner: "acme", name: "acme-node", sha: repo.shas[2], defaultBranch: "main" });
    expect(cloneUrl(ctx, ref!)).toBe(`${git.url}/acme/acme-node.git`);
    const github = createGitHubReader(ctx, store);
    const view = await remoteRepoView(ref!, github, ctx, store, { meter });
    expect(view.mode).toBe("remote");
    const tree = await view.list();
    expect(tree).toContainEqual({ path: "src/client.ts", type: "blob" });
    expect(await view.read("package.json")).toBe('{ "name": "acme", "version": "1.0.0" }\n');
    // A path the tree does not list is not at this commit: it is answered without a raw read.
    expect(await view.read("no-such-file")).toBeUndefined();
    expect(view.link("src/client.ts", 2)).toBe(`https://github.com/acme/acme-node/blob/${repo.shas[2]}/src/client.ts#L2`);
    const fingerprint = await detectGenerator(view);
    expect(fingerprint).toMatchObject({ generator: "stainless", confidence: "certain" });
    expect(api.exchanges()).toHaveLength(0);
    expect(github.limits().calls).toBe(0);
    expect(raw.exchanges().map((exchange) => exchange.response?.status)).toEqual([429, 429]);
    expect(raw.exchanges().some((exchange) => exchange.request.path.endsWith("/no-such-file"))).toBe(false);
    expect(meter.rawFetches).toBe(2);
    expect(meter.clones).toBe(1);
    expect(await repoTags(ref!, ctx, store, meter)).toEqual([{ name: "v1.0.0", sha: repo.shas[0] }]);
    const since = await repoCommitsSince(ref!, "v1.0.0", ctx, store, meter);
    expect(since?.truncated).toBe(false);
    expect(since?.commits.map((commit) => [commit.sha, commit.files])).toEqual([
      [repo.shas[2], ["README.md"]],
      [repo.shas[1], ["src/client.ts"]],
    ]);
    expect(await repoCommitsSince(ref!, "no-such-tag", ctx, store, meter)).toBeUndefined();

    // Offline: the snapshot alone, with git and raw gone.
    const snapshot = JSON.parse(JSON.stringify(store.snapshot())) as unknown;
    const offline = factStoreFromSnapshot(snapshot, () => NOW);
    const dead = loopbackContext({ githubWeb: "http://127.0.0.1:9", githubRaw: "http://127.0.0.1:9", githubApi: "http://127.0.0.1:9" }, { now: () => NOW, allowLoopbackRepos: true, processEnv: GIT_ENV });
    try {
      const again = await resolveRepo(listing, dead, offline);
      expect(again).toEqual(ref);
      const replay = await remoteRepoView(again!, createGitHubReader(dead, offline), dead, offline);
      expect(await replay.list()).toEqual(tree);
      expect(await replay.read("package.json")).toBe('{ "name": "acme", "version": "1.0.0" }\n');
      expect(await replay.read("no-such-file")).toBeUndefined();
      expect(await detectGenerator(replay)).toEqual(fingerprint);
      expect(await repoTags(again!, dead, offline)).toEqual([{ name: "v1.0.0", sha: repo.shas[0] }]);
      expect((await repoCommitsSince(again!, "v1.0.0", dead, offline))?.commits.length).toBe(2);
      expect(await repoCommitsSince(again!, "no-such-tag", dead, offline)).toBeUndefined();
      // A file the tree lists and the run never read is not in the snapshot; a path the tree does not list needs no answer.
      await expect(replay.read("README.md")).rejects.toBeInstanceOf(OfflineMiss);
      expect(await replay.read("src/never-read.ts")).toBeUndefined();
    } finally {
      rmSync(dead.workspace.root, { recursive: true, force: true });
    }
  });

  it("reads the tree over REST when a token is set (the recorded jotform-api-nodejs tree) and files from raw", async () => {
    const recordedApi = await serve(orgScript("github/jotform-api-nodejs.json"));
    const recordedRaw = await serve(orgScript("raw/jotform-api-nodejs.json"));
    const ctx = loopbackContext({ githubApi: recordedApi.url, githubRaw: recordedRaw.url, githubWeb: git.url }, { now: () => NOW, allowLoopbackRepos: true, processEnv: GIT_ENV });
    try {
      ctx.creds.add("GITHUB_TOKEN", "loopback-test-token-2", { origins: [recordedApi.url], from: "env" });
      const store = memoryFactStore(() => NOW);
      const github = createGitHubReader(ctx, store, { credential: "GITHUB_TOKEN" });
      const sha = "2d5f235414a16815a08e5c640abd1fc752dc4747";
      const view = await remoteRepoView({ host: "github.com", owner: "jotform", name: "jotform-api-nodejs", sha, defaultBranch: "master" }, github, ctx, store);
      expect(await view.list()).toHaveLength(42);
      expect(view.truncated).toBe(false);
      expect(JSON.parse((await view.read("package.json"))!)).toMatchObject({ name: "jotform", version: "1.0.1" });
      // A path the tree does not list is not at this commit: it is answered without a raw read.
    expect(await view.read("no-such-file")).toBeUndefined();
      expect(await detectGenerator(view)).toMatchObject({ generator: "none", confidence: "none" });
      expect(github.limits().calls).toBe(1);
      // The token goes to the API only, never to raw.
      expect(header(recordedApi.exchanges()[0]!.request, "authorization")).toBe("Bearer loopback-test-token-2");
      expect(recordedRaw.exchanges().every((exchange) => header(exchange.request, "authorization") === undefined)).toBe(true);
    } finally {
      await recordedApi.close();
      await recordedRaw.close();
      rmSync(ctx.workspace.root, { recursive: true, force: true });
    }
  });

  it("lists with git when GitHub truncates the REST tree", async () => {
    const truncatedApi = await serve({ steps: [{ match: { pathPattern: "^/repos/acme/acme-node/git/trees/" }, respond: [{ status: 200, body: { json: { sha: "x", truncated: true, tree: [{ path: "README.md", type: "blob" }] } } }] }] });
    const ctx = loopbackContext({ githubApi: truncatedApi.url, githubRaw: raw.url, githubWeb: git.url }, { now: () => NOW, allowLoopbackRepos: true, cacheDir: join(root, "cache"), processEnv: GIT_ENV });
    try {
      ctx.creds.add("GITHUB_TOKEN", "loopback-test-token-3", { origins: [truncatedApi.url], from: "env" });
      const store = memoryFactStore(() => NOW);
      const view = await remoteRepoView({ host: "github.com", owner: "acme", name: "acme-node", sha: repo.shas[2]!, defaultBranch: "main" }, createGitHubReader(ctx, store, { credential: "GITHUB_TOKEN" }), ctx, store);
      expect(view.truncated).toBe(false);
      expect((await view.list()).map((entry) => entry.path)).toContain("src/client.ts");
      expect(truncatedApi.exchanges()).toHaveLength(1);
    } finally {
      await truncatedApi.close();
    }
  });

  it("stores what a partialRepoView reads under the commit's sha", async () => {
    const ctx = loopbackContext({ githubWeb: git.url }, { now: () => NOW, allowLoopbackRepos: true, cacheDir: join(root, "cache"), processEnv: GIT_ENV });
    const clone = await ctx.workspace.partialClone(`${git.url}${repo.path}`, repo.shas[0]);
    const ref = { host: "github.com" as const, owner: "acme", name: "acme-node", sha: repo.shas[0]!, defaultBranch: "main" };
    const store = memoryFactStore(() => NOW);
    const view = partialRepoView(clone, ref, store);
    expect(view.mode).toBe("partial");
    expect((await view.list()).map((entry) => entry.path)).toContain(".stats.yml");
    expect(await view.read("src/client.ts")).toBe("// File generated from our OpenAPI spec by Stainless.\nexport class Client {}\n");
    await expect(view.read("README.md", { maxBytes: 2 })).rejects.toThrow(/larger than the 2 byte read cap/);
    const kinds = store.snapshot().entries.map((entry) => `${entry.key.kind} ${"path" in entry.key ? entry.key.path : ""}`.trim());
    expect(kinds).toEqual(["file README.md", "file src/client.ts", "tree"]);
  });

  it("asks a page's status with HEAD and no credential, and keeps it", async () => {
    const pages = await serve({ steps: [{ match: { method: "HEAD", path: "/replicate/replicate-typescript-stainless" }, respond: [{ status: 404 }] }] });
    const ctx = loopbackContext({}, { now: () => NOW });
    try {
      const store = memoryFactStore(() => NOW);
      expect(await publicPageStatus(`${pages.url}/replicate/replicate-typescript-stainless`, ctx, store)).toBe(404);
      expect(await publicPageStatus(`${pages.url}/replicate/replicate-typescript-stainless`, ctx, store)).toBe(404);
      expect(pages.exchanges()).toHaveLength(1);
      expect(pages.exchanges()[0]!.request.method).toBe("HEAD");
      expect(header(pages.exchanges()[0]!.request, "authorization")).toBeUndefined();
    } finally {
      await pages.close();
      rmSync(ctx.workspace.root, { recursive: true, force: true });
    }
  });

  // github.com answers HEAD with content-encoding: gzip and no body. Decoding that empty body threw, so the
  // dead-package-pointer input never stored a status and every replay missed it.
  it("keeps a HEAD status whose answer says gzip and has no body, and replays it offline", async () => {
    const pages = await serve({ steps: [{ match: { method: "HEAD", path: "/acme/old-sdk" }, respond: [{ status: 404, headers: { "content-encoding": "gzip", "content-type": "text/html; charset=utf-8" } }] }] });
    const ctx = loopbackContext({}, { now: () => NOW });
    try {
      const store = memoryFactStore(() => NOW);
      expect(await publicPageStatus(`${pages.url}/acme/old-sdk`, ctx, store)).toBe(404);
      expect(store.snapshot().entries.map((entry) => entry.key)).toEqual([{ kind: "http", url: `HEAD ${pages.url}/acme/old-sdk` }]);
      const replay = factStoreFromSnapshot(JSON.parse(JSON.stringify(store.snapshot())), () => NOW);
      expect(await publicPageStatus(`${pages.url}/acme/old-sdk`, ctx, replay)).toBe(404);
      expect(pages.exchanges()).toHaveLength(1);
    } finally {
      await pages.close();
      rmSync(ctx.workspace.root, { recursive: true, force: true });
    }
  });

  // The key named the web endpoint, so a snapshot recorded under one endpoint missed under another (5 of 19
  // snapshots missed when replayed with a loopback githubWeb).
  it("keeps a repository page status under its github.com address, so a replay under other endpoints finds it", async () => {
    const pages = await serve({ steps: [{ match: { method: "HEAD", path: "/acme/old-sdk" }, respond: [{ status: 404 }] }] });
    const ctx = loopbackContext({ githubWeb: `${pages.url}/` }, { now: () => NOW });
    const dead = loopbackContext({ githubWeb: "http://127.0.0.1:9" }, { now: () => NOW });
    try {
      const store = memoryFactStore(() => NOW);
      expect(await repoPageStatus({ owner: "acme", name: "old-sdk" }, ctx, store)).toBe(404);
      expect(store.snapshot().entries.map((entry) => entry.key)).toEqual([{ kind: "http", url: "HEAD https://github.com/acme/old-sdk" }]);
      const replay = factStoreFromSnapshot(JSON.parse(JSON.stringify(store.snapshot())), () => NOW);
      expect(await repoPageStatus({ owner: "acme", name: "old-sdk" }, dead, replay)).toBe(404);
      expect(pages.exchanges().map((exchange) => `${exchange.request.method} ${exchange.request.path}`)).toEqual(["HEAD /acme/old-sdk"]);
    } finally {
      await pages.close();
      rmSync(ctx.workspace.root, { recursive: true, force: true });
      rmSync(dead.workspace.root, { recursive: true, force: true });
    }
  });

  // A read a reader went on from (a manifest file that answered 500, a page or repository with no answer) left
  // nothing in the snapshot, so the replay of a complete run met "not in the snapshot" there.
  it("replays a failed file read, a page with no answer and a repository git cannot reach, with no request", async () => {
    const broken = await serve({ steps: [], fallback: { status: 500, body: { text: "internal error" } } });
    const ctx = loopbackContext({ githubWeb: git.url, githubRaw: broken.url, githubApi: api.url }, { now: () => NOW, allowLoopbackRepos: true, cacheDir: join(root, "cache-failures"), processEnv: GIT_ENV });
    const store = memoryFactStore(() => NOW);
    try {
      const ref = await resolveRepo(listing, ctx, store);
      const view = await remoteRepoView(ref!, createGitHubReader(ctx, store), ctx, store);
      await expect(view.read("package.json")).rejects.toThrow(/answered 500$/);
      // Live, the failure is not read back: the next read asks again.
      await expect(view.read("package.json")).rejects.toThrow(/answered 500$/);
      expect(broken.exchanges()).toHaveLength(2);
      expect(await publicPageStatus("http://127.0.0.1:9/acme/gone", ctx, store)).toBe(0);
      expect(await repoResolves({ owner: "acme", name: "no-such-repo" }, ctx, store)).toBe(false);
      const dead = loopbackContext({ githubWeb: "http://127.0.0.1:9", githubRaw: "http://127.0.0.1:9", githubApi: "http://127.0.0.1:9" }, { now: () => NOW, allowLoopbackRepos: true, processEnv: GIT_ENV });
      try {
        const offline = factStoreFromSnapshot(JSON.parse(JSON.stringify(store.snapshot())), () => NOW);
        const replay = await remoteRepoView((await resolveRepo(listing, dead, offline))!, createGitHubReader(dead, offline), dead, offline);
        await expect(replay.read("package.json")).rejects.toThrow(/answered 500$/);
        expect(await publicPageStatus("http://127.0.0.1:9/acme/gone", dead, offline)).toBe(0);
        expect(await repoResolves({ owner: "acme", name: "no-such-repo" }, dead, offline)).toBe(false);
        expect(await repoResolves({ owner: "acme", name: "never-asked" }, dead, offline).catch((error: unknown) => error)).toBeInstanceOf(OfflineMiss);
      } finally {
        rmSync(dead.workspace.root, { recursive: true, force: true });
      }
    } finally {
      await broken.close();
      rmSync(ctx.workspace.root, { recursive: true, force: true });
    }
  });

  it("reads a plain folder as a checkout view, and never leaves it", async () => {
    const view = localRepoView(join(root, "srv"));
    expect(view.mode).toBe("checkout");
    expect(await view.read("../outside")).toBeUndefined();
    expect(await view.read("/etc/hosts")).toBeUndefined();
    expect(view.link("a.ts", 3)).toBe("a.ts#L3");
  });
});
