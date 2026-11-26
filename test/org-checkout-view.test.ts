// checkoutRepoView is the hand-off PR 4 reads a full clone through (design-pr2.md section 6). It had no caller and
// no test (review of 2026-11-25). Here the readers lockstep org uses run over a real clone from a smart-HTTP git
// server, and give what they give over the folder itself.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { manifestsIn } from "../src/org/packages.js";
import { checkoutRepoView, localRepoView } from "../src/org/repo-view.js";
import { detectGenerator } from "../src/read/dialects/fingerprint.js";
import { readManifests } from "../src/read/manifests/index.js";
import { createRuntimeContext } from "../src/runtime/index.js";
import type { RepoRef } from "../src/org/types.js";
import { fixtureFiles, makeBareRepo, startGitHttpServer, type GitHttpServer } from "./helpers/runtime-git-http.js";

const FIXTURE = resolve("test/fixtures/org/monorepo-generators");
const root = mkdtempSync(join(tmpdir(), "lockstep-org-checkout-"));
let git: GitHttpServer;
let path = "";

beforeAll(async () => {
  path = makeBareRepo(join(root, "srv"), "initech/initech-js", [{ files: fixtureFiles(FIXTURE), tag: "v1.0.0" }]).path;
  git = await startGitHttpServer(join(root, "srv"), { smart: true });
});
afterAll(async () => {
  await git?.close();
  rmSync(root, { recursive: true, force: true });
});

describe("checkoutRepoView", () => {
  it("reads generators, package manifests and answer keys from a full clone as from the folder", async () => {
    const ctx = createRuntimeContext({ processEnv: { PATH: process.env.PATH }, cacheDir: join(root, "cache"), allowLoopbackRepos: true });
    const checkout = await ctx.workspace.clone(`${git.url}${path}`);
    const ref: RepoRef = { host: "github.com", owner: "initech", name: "initech-js", sha: checkout.sha, defaultBranch: "main" };
    const cloned = checkoutRepoView(checkout, ref);
    const folder = localRepoView(FIXTURE, ref);
    const generator = await detectGenerator(cloned);
    expect(generator).toEqual(await detectGenerator(folder));
    expect(generator.also.map((entry) => entry.generator)).toContain("openapi-generator");
    expect((await manifestsIn(cloned)).map((hit) => `${hit.path} ${hit.name}`).sort()).toEqual((await manifestsIn(folder)).map((hit) => `${hit.path} ${hit.name}`).sort());
    const read = await readManifests(cloned, generator);
    expect(read.manifests.length).toBeGreaterThan(0);
    expect(read).toEqual(await readManifests(folder, generator));
    await ctx.workspace.dispose();
  }, 60_000);
});
