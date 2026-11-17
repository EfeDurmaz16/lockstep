// One test per guard that a review found no test would notice removing. Each
// was checked by mutation: with its guard deleted or weakened, its test fails.

import { describe, expect, it } from "vitest";
import { parseInstallationsConfig } from "../src/config.js";
import { type GitHubApi, type TokenRequest, TokenBroker } from "../src/github.js";
import { route } from "../src/route.js";
import { parseWebhook } from "../src/events.js";
import { FIXTURE_TIME, exampleConfig, fixture, harness, runCompletedPayload, send, setPath } from "./helpers.js";

const MAX_AGE = 3 * 24 * 60 * 60;

describe("freshness", () => {
  it("rejects an event stamped too far in the future, which would outlive its replay claim", async () => {
    const h = harness();
    const payload = setPath(fixture("push-spec"), "repository.pushed_at", h.clock.now + 600);
    expect(await send(h, "push", payload)).toEqual({ status: 409, body: { status: "rejected", reason: "stale_event" } });
    expect(h.fake.requests).toEqual([]);
  });

  it("rejects an event that carries no timestamp instead of treating its age as known", async () => {
    const h = harness();
    const payload = fixture("push-spec");
    delete (payload.repository as Record<string, unknown>).pushed_at;
    setPath(payload, "head_commit", null);
    expect(await send(h, "push", payload)).toEqual({ status: 400, body: { status: "rejected", reason: "unknown_age" } });
    expect(h.fake.requests).toEqual([]);
  });
});

describe("replay claim lifetime", () => {
  it("still refuses a captured body under a new delivery id at the far edge of the freshness window", async () => {
    const h = harness();
    const payload = fixture("push-spec");
    expect((await send(h, "push", payload)).status).toBe(202);
    // The event is now one minute short of too old: the signed timestamp
    // still passes, so only the body-hash claim can stop the replay.
    h.clock.now = FIXTURE_TIME + MAX_AGE - 60;
    expect(await send(h, "push", payload)).toEqual({ status: 409, body: { status: "rejected", reason: "replay" } });
  });
});

describe("installation boundaries", () => {
  // The same account listed under two installation ids happens after an
  // uninstall and reinstall, when the operator adds the new id and has not
  // yet removed the old one.
  function twoInstallations() {
    const base = { account: "acme", spec: { repo: "acme/api", branch: "main", paths: ["openapi.yaml"] }, sdks: [{ repo: "acme/sdk-typescript", workflow: "lockstep.yml" }] };
    const parsed = parseInstallationsConfig({ version: 1, installations: [{ installationId: 4242, ...base }, { installationId: 5151, ...base }] });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    return parsed.config;
  }

  it("does not let a run completion from one installation settle another installation's dispatch", async () => {
    const h = harness({ config: twoInstallations() });
    await send(h, "push", fixture("push-spec"));
    const run = h.fake.runFor("acme/sdk-typescript");
    h.fake.completeRun(run.id, "success");
    const foreign = setPath(runCompletedPayload(run.repo, run.id, new Date(h.clock.now * 1000).toISOString()), "installation.id", 5151);
    expect((await send(h, "workflow_run", foreign)).body).toMatchObject({ status: "not_ours" });
    expect([...h.fake.checkRuns.values()][0]?.status).toBe("in_progress");
  });

  it("never hands one installation a token cached for another, even for the same repository name", async () => {
    const minted: TokenRequest[] = [];
    const api = {
      createInstallationToken: async (request: TokenRequest) => {
        minted.push(request);
        return { token: `token-for-${request.installationId}`, expiresAt: FIXTURE_TIME + 3600 };
      },
    } as unknown as GitHubApi;
    const broker = new TokenBroker(api, () => FIXTURE_TIME);
    const request = { repositories: ["acme/sdk-typescript"], permissions: { actions: "write" as const } };
    expect(await broker.token({ installationId: 4242, ...request })).toBe("token-for-4242");
    expect(await broker.token({ installationId: 5151, ...request })).toBe("token-for-5151");
    expect(minted.map((item) => item.installationId)).toEqual([4242, 5151]);
  });

  it("dispatches nothing on a cron tick for an installation the account removed", async () => {
    const h = harness();
    expect((await send(h, "installation", fixture("installation-deleted"))).body).toMatchObject({ status: "recorded", action: "deleted" });
    expect(await h.app.scheduled(Date.parse("2026-11-17T06:00:00Z"))).toEqual([]);
    expect(h.fake.runs.size).toBe(0);
  });
});

describe("release tags", () => {
  it("denies a tag with a parent-directory segment, which the character pattern alone allows", () => {
    const payload = setPath(fixture("release-published"), "release.tag_name", "v1..2");
    const parsed = parseWebhook("release", payload);
    if (!parsed.ok) throw new Error(parsed.reason);
    expect(route(parsed.event, { config: exampleConfig(), deliveryId: "guard-0001", isUninstalled: () => false })).toMatchObject({
      kind: "deny",
      reason: "unsafe_value",
    });
  });
});
