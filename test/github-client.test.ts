import { afterEach, describe, expect, it } from "vitest";
import { GitHubApiError, GitHubClient, parseRepo } from "../src/github/client.js";
import type { FakeGitHub } from "./helpers/github-fake.js";
import { clientFor, startFake, TOKEN } from "./helpers/github-fixture.js";

let fake: FakeGitHub | undefined;
afterEach(async () => {
  await fake?.stop();
  fake = undefined;
});

describe("GitHub client", () => {
  it("sends no write on a dry run and records what it would have sent", async () => {
    fake = await startFake();
    fake.seedRepo("acme/api");
    const client = clientFor(fake, false);
    const result = await client.mutate("POST", "/repos/acme/api/issues", { title: "x" }, "create an issue");
    expect(result).toBeUndefined();
    expect(fake.writes()).toEqual([]);
    expect(client.planned).toEqual([{ method: "POST", path: "/repos/acme/api/issues", summary: "create an issue", body: { title: "x" } }]);
  });

  it("refuses a live write without a token before any request is made", async () => {
    fake = await startFake();
    fake.seedRepo("acme/api");
    const client = clientFor(fake, true, null);
    await expect(client.mutate("POST", "/repos/acme/api/issues", { title: "x" }, "create an issue")).rejects.toThrow(/needs a token/);
    expect(fake.requests).toEqual([]);
  });

  it("keeps the token out of errors even when the server echoes it back", async () => {
    fake = await startFake({ echoAuthorization: true });
    const lines: string[] = [];
    const client = new GitHubClient({ apiUrl: fake.url, token: TOKEN, write: true, log: (line) => lines.push(line), sleep: async () => {} });
    const error = await client.get("/repos/acme/missing").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitHubApiError);
    const message = (error as GitHubApiError).message;
    // The fake did receive the token, and put it back bare, with no "Bearer" in front for a generic pattern to catch.
    expect(fake.requests[0]?.authorization).toBe(`Bearer ${TOKEN}`);
    expect(message).toContain("bad credentials [REDACTED]");
    expect(message).not.toMatch(/Bearer/i);
    expect(message).not.toContain(TOKEN);
    expect(lines.join("\n")).not.toContain(TOKEN);
    expect(JSON.stringify(error)).not.toContain(TOKEN);
  });

  it("retries a failed GET but never a failed write", async () => {
    let gets = 0;
    let posts = 0;
    const flaky: typeof fetch = async (_url, init) => {
      if (init?.method === "GET") {
        gets += 1;
        return gets < 3 ? new Response("{}", { status: 502 }) : new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      posts += 1;
      return new Response(JSON.stringify({ message: "boom" }), { status: 502 });
    };
    const client = new GitHubClient({ token: TOKEN, write: true, fetch: flaky, sleep: async () => {} });
    await expect(client.get("/x")).resolves.toEqual({ ok: true });
    expect(gets).toBe(3);
    await expect(client.mutate("POST", "/x", {}, "write")).rejects.toThrow(/502/);
    expect(posts).toBe(1);
  });

  it("walks every page and reports when the page cap cut the list", async () => {
    fake = await startFake({ maxPerPage: 2 });
    fake.seedRepo("acme/api");
    for (let i = 0; i < 5; i += 1) fake.seedComment("acme/api", 1, `c${i}`);
    const client = clientFor(fake, false);
    const all = await client.list<{ body: string }>("/repos/acme/api/issues/1/comments");
    expect(all.items.map((row) => row.body)).toEqual(["c0", "c1", "c2", "c3", "c4"]);
    expect(all.truncated).toBe(false);
    const capped = await client.list("/repos/acme/api/issues/1/comments", {}, 2);
    expect(capped.items).toHaveLength(4);
    expect(capped.truncated).toBe(true);
  });

  it("refuses a repository name that could change the request path", () => {
    expect(parseRepo("acme/api")).toEqual({ owner: "acme", repo: "api" });
    for (const bad of ["acme", "acme/api/extra", "acme/../x", "acme/a b", "/api"]) {
      expect(() => parseRepo(bad), bad).toThrow(/owner\/name/);
    }
  });
});
