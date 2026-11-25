import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_DISCOVERY_BUDGET, discoverRepos, discoveryBudget, runLimits, scoreListing } from "../src/org/discover.js";
import { createGitHubReader, RateLimited, type GitHubReader } from "../src/org/github.js";
import { memoryFactStore } from "../src/org/store.js";
import { BudgetSpent, createRunMeter } from "../src/org/types.js";
import type { RuntimeContext } from "../src/runtime/index.js";
import { header, type RecordingServer, type Script } from "../src/wirekit/index.js";
import { loopbackContext, mergeScripts, orgScript, serve } from "./fixtures/org/scripts.js";

const NOW = new Date("2026-11-18T09:00:00Z");
const RESET = "2026-11-18T09:27:45.000Z";
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0)) await step();
});

async function github(script: (api: string) => Script, options: { token?: string; now?: () => Date } = {}): Promise<{ server: RecordingServer; ctx: RuntimeContext }> {
  const server = await serve({ steps: [] });
  server.load(script(server.url));
  const ctx = loopbackContext({ githubApi: server.url }, { now: options.now ?? (() => NOW) });
  if (options.token) ctx.creds.add("GITHUB_TOKEN", options.token, { origins: [server.url], from: "env" });
  cleanup.push(async () => {
    await server.close();
    rmSync(ctx.workspace.root, { recursive: true, force: true });
  });
  return { server, ctx };
}

const jotform = (api: string): Script => orgScript("github/jotform-listing.json", { api });

describe("org discovery over the recorded GitHub listings", () => {
  it("follows Link rel=next through the Jotform listing in 16 pages of 2", async () => {
    const { server, ctx } = await github(jotform);
    const reader = createGitHubReader(ctx, memoryFactStore(() => NOW), { maxCalls: 100 });
    const repos = await reader.listRepos("jotform");
    expect(repos).toHaveLength(32);
    expect(server.exchanges()).toHaveLength(16);
    expect(server.exchanges()[0]!.request.path).toBe("/orgs/jotform/repos");
    expect(server.exchanges().map((exchange) => new URLSearchParams(exchange.request.query).get("page") ?? "1")).toEqual(Array.from({ length: 16 }, (_, index) => String(index + 1)));
    expect(reader.limits()).toMatchObject({ calls: 16, remaining: 44, resetAt: RESET });
    expect(repos!.find((repo) => repo.name === "jotform-api-python")).toEqual({
      owner: "jotform",
      name: "jotform-api-python",
      description: "JotForm API - Python Client",
      language: "Python",
      topics: [],
      archived: false,
      fork: false,
      disabled: false,
      sizeKb: 51,
      pushedAt: "2024-02-23T14:34:02Z",
      defaultBranch: "master",
      homepage: "",
      stars: expect.any(Number),
      license: "GPL-2.0",
    });
  });

  it("ranks the Jotform repositories from the listing and gives every left-out repository its reason", async () => {
    const { ctx } = await github(jotform);
    const reader = createGitHubReader(ctx, memoryFactStore(() => NOW), { maxCalls: 100 });
    const found = await discoverRepos(["jotform"], reader, { ...DEFAULT_DISCOVERY_BUDGET, maxCandidates: 12 }, { now: NOW });
    expect(found.stoppedBy).toBeUndefined();
    const names = found.candidates.map((candidate) => candidate.listing.name);
    for (const sdk of ["jotform-api-nodejs", "jotform-api-python", "jotform-api-php", "jotform-api-java", "jotform-api-go", "jotform-api-ruby", "jotform-api-csharp", "mcp-server"]) expect(names).toContain(sdk);
    expect(found.candidates.map((candidate) => candidate.score)).toEqual([...found.candidates.map((candidate) => candidate.score)].sort((a, b) => b - a));
    expect(found.candidates[0]!.hints.map((hint) => hint.rule)).toContain("listing:name-token");
    const reason = (repo: string): string | undefined => found.skipped.find((entry) => entry.repo === `jotform/${repo}`)?.reason;
    expect(reason("react-bootstrap")).toBe("fork");
    expect(reason("react-native-webview")).toBe("fork");
    expect(reason("jotform-api-swagger")).toBe("empty-repo");
    expect(reason("wordpress-embed-plugin")).toBe("not-a-surface");
    expect(found.skipped.find((entry) => entry.repo === "jotform/wordpress-embed-plugin")?.detail).toMatch(/^listing score -?\d+ \(.*not-a-surface-word/);
    // Every listed repository is a candidate or skipped, never both.
    expect(found.candidates.length + found.skipped.length).toBe(32);
    const budgetSkips = found.skipped.filter((entry) => entry.reason === "budget");
    expect(budgetSkips.every((entry) => /past the 12 candidates/.test(entry.detail ?? ""))).toBe(true);
    // An archived repository is kept: "archived and still installable" is a fact.
    const archived = scoreListing({ owner: "acme", name: "acme-node", description: "Deprecated", language: "TypeScript", topics: [], archived: true, fork: false, disabled: false, sizeKb: 10, pushedAt: "2020-01-01T00:00:00Z", defaultBranch: "main", homepage: "", stars: 0 }, NOW);
    expect(archived.score).toBe(4);
  });

  it("scores the listing words of SDKs the first rules missed, and only with the company named where a word is common", () => {
    const repo = (name: string, description: string) => ({ owner: "acme", name, description, language: null, topics: [], archived: false, fork: false, disabled: false, sizeKb: 10, pushedAt: "2020-01-01T00:00:00Z", defaultBranch: "main", homepage: "", stars: 0 });
    const score = (name: string, description: string, options = {}) => scoreListing(repo(name, description), NOW, options).score;
    const company = { orgTokens: ["acme"] };
    // A plural role word and a platform word are name tokens: livekit/node-sdks, GetResponse/Android-Developer-Kit.
    expect(score("server-clients", "")).toBe(3);
    expect(score("Android-Developer-Kit", "Android Developer kit for Acme API v3")).toBe(5);
    expect(score("rivet-javascript", "")).toBe(3);
    // "iOS" in camel case still names the platform.
    expect(score("iOS-Developer-Kit", "")).toBe(3);
    // "wrapper for the PagerDuty API", and "The Datadog Python library" or "A CLI for managing Grafana" with the company named.
    expect(score("pdjs", "JavaScript wrapper for the Acme API")).toBe(2);
    expect(score("acmepy", "The Acme Python library", company)).toBe(2);
    expect(score("gcx", "A CLI for managing Acme resources", company)).toBe(2);
    expect(score("parser", "A Python library for parsing SSH certificates", company)).toBe(0);
    expect(score("ember-deploy", "Deploy with ember-cli to Acme", company)).toBe(0);
    // "website" in a description is what a crawler reads (firecrawl-py), not what the repository is; in the name it counts.
    expect(score("acme-py", "Crawl and convert any website into markdown")).toBe(3);
    expect(score("acme-website", "")).toBe(-3);
    // The company's own name with language and role words only ranks first under a budget.
    expect(score("acme-cli", "", { companyName: (name: string) => name === "acme-cli" })).toBe(5);
  });

  it("lists a large org across two pages, following GitHub's /organizations/<id> next link", async () => {
    const { server, ctx } = await github((api) => orgScript("github/stripe-listing.json", { api }));
    const reader = createGitHubReader(ctx, memoryFactStore(() => NOW));
    const found = await discoverRepos(["stripe"], reader, { ...DEFAULT_DISCOVERY_BUDGET, maxCandidates: 30 }, { now: NOW });
    expect(server.exchanges().map((exchange) => exchange.request.path)).toEqual(["/orgs/stripe/repos", "/organizations/856813/repos"]);
    expect(found.candidates).toHaveLength(30);
    expect(found.candidates.length + found.skipped.length).toBe(103);
    const names = found.candidates.map((candidate) => candidate.listing.name);
    for (const sdk of ["stripe-node", "stripe-python", "stripe-go", "stripe-java", "stripe-ruby", "stripe-php", "stripe-dotnet"]) expect(names).toContain(sdk);
    expect(found.skipped.filter((entry) => entry.reason === "budget").length).toBeGreaterThan(0);
  });

  it("asks a stale listing again with If-None-Match; a 304 with a token costs no budget, without one it counts", async () => {
    let now = NOW;
    const { server, ctx } = await github(jotform, { token: "loopback-test-token-1", now: () => now });
    const store = memoryFactStore(() => now);
    const reader = createGitHubReader(ctx, store, { credential: "GITHUB_TOKEN" });
    expect(reader.authenticated).toBe(true);
    const first = await reader.listRepos("jotform");
    expect(reader.limits().calls).toBe(16);
    expect(header(server.exchanges()[0]!.request, "authorization")).toBe("Bearer loopback-test-token-1");
    // Fresh: served from the store, nothing sent.
    await reader.listRepos("jotform");
    expect(server.exchanges()).toHaveLength(16);
    now = new Date(NOW.getTime() + 25 * 3_600_000);
    const again = await reader.listRepos("jotform");
    expect(again).toEqual(first);
    expect(server.exchanges()).toHaveLength(32);
    expect(server.exchanges().slice(16).every((exchange) => exchange.response?.status === 304)).toBe(true);
    expect(header(server.exchanges()[16]!.request, "if-none-match")).toBe('W/"7fd720d5de49bf3b1a45321c941a8344ed1e6e689c7bfc77e0f343726a13c68b"');
    expect(reader.limits().calls).toBe(16);
    // Without a token GitHub counts a 304 against the limit, so the reader does too.
    const anonymous = createGitHubReader(ctx, store);
    now = new Date(NOW.getTime() + 50 * 3_600_000);
    await anonymous.listRepos("jotform");
    expect(anonymous.limits().calls).toBe(16);
    expect(header(server.exchanges()[32]!.request, "authorization")).toBeUndefined();
  });

  it("raises RateLimited with the reset time on the 61st call without a token, and the run ends incomplete", async () => {
    const limited: Script = {
      steps: [
        { id: "profiles", match: { pathPattern: "^/users/" }, times: 59, respond: [{ status: 200, headers: { "x-ratelimit-limit": "60", "x-ratelimit-remaining": "1", "x-ratelimit-reset": "1794994065" }, body: { json: { login: "someone", type: "User" } } }] },
        {
          id: "the 61st call",
          match: { path: "/orgs/jotform/repos", query: { page: "^2$" } },
          respond: [{ status: 403, headers: { "x-ratelimit-limit": "60", "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1794994065" }, body: { json: { message: "API rate limit exceeded for 127.0.0.1." } } }],
        },
      ],
    };
    const { server, ctx } = await github((api) => mergeScripts(limited, jotform(api)));
    const reader = createGitHubReader(ctx, memoryFactStore(() => NOW), { maxCalls: 100 });
    for (let index = 0; index < 59; index += 1) await reader.profile(`user${index}`);
    const meter = createRunMeter();
    const found = await discoverRepos(["jotform"], reader, discoveryBudget(false), { now: NOW });
    expect(server.exchanges()).toHaveLength(61);
    expect(found).toMatchObject({ stoppedBy: "rate-limit", resetAt: RESET, candidates: [] });
    expect(found.detail).toMatch(/GitHub answered 403 .*API rate limit exceeded.*resets at 2026-11-18T09:27:45.000Z/);
    const limits = runLimits({ github: reader, meter, offline: false, wallMs: 5, stoppedBy: found.stoppedBy });
    expect(limits).toMatchObject({ complete: false, stoppedBy: "rate-limit", restCalls: 61, restRemaining: 0, restResetAt: RESET });
    // Spent: the next call is not sent at all.
    await expect(reader.profile("one-more")).rejects.toBeInstanceOf(RateLimited);
    await expect(reader.profile("one-more")).rejects.toMatchObject({ resetAt: RESET });
    expect(server.exchanges()).toHaveLength(61);
  });

  // Review of 2026-11-25: discovery read every error as stoppedBy "network", a reader bug included. Stops are now
  // classified once (src/org/stops.ts), and a fault in the code is thrown.
  it("reads a failed listing as a network stop, and throws a fault in the code", async () => {
    const failing = (error: Error): GitHubReader => ({
      authenticated: false,
      listRepos: () => Promise.reject(error),
      repo: () => Promise.reject(new Error("not used")),
      tree: () => Promise.reject(new Error("not used")),
      compare: () => Promise.resolve(undefined),
      profile: () => Promise.resolve(undefined),
      limits: () => ({ calls: 0 }),
      budgetLeft: () => 1,
    });
    const network = await discoverRepos(["acme"], failing(new Error("GitHub answered 502 to /orgs/acme/repos")), discoveryBudget(false), { now: NOW });
    expect(network).toMatchObject({ stoppedBy: "network", detail: "GitHub answered 502 to /orgs/acme/repos" });
    await expect(discoverRepos(["acme"], failing(new TypeError("cannot read properties of undefined")), discoveryBudget(false), { now: NOW })).rejects.toBeInstanceOf(TypeError);
  });

  it("stops at its own REST budget before GitHub's, and says so", async () => {
    const { server, ctx } = await github(jotform);
    const reader = createGitHubReader(ctx, memoryFactStore(() => NOW), { maxCalls: 5 });
    const found = await discoverRepos(["jotform"], reader, discoveryBudget(false), { now: NOW });
    expect(server.exchanges()).toHaveLength(5);
    expect(found.stoppedBy).toBe("budget");
    expect(found.detail).toMatch(/REST budget of 5 calls is spent/);
    await expect(reader.profile("x")).rejects.toBeInstanceOf(BudgetSpent);
    expect(discoveryBudget(true).maxRestCalls).toBe(600);
    expect(discoveryBudget(false).maxRestCalls).toBe(55);
    expect(runLimits({ github: reader, meter: createRunMeter(), offline: false, wallMs: 1 }).complete).toBe(true);
  });
});
