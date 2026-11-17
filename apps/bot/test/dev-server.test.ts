// The local dev server answers a signed sample delivery over real HTTP, using
// the same handler the Worker runs and the dry-run GitHub client.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEV_WEBHOOK_SECRET, type DevServer, startDevServer } from "../src/dev-server.js";
import { DryRunGitHubApi } from "../src/dry-run.js";
import { MemoryLogger } from "../src/log.js";
import { refreshTimestamps, signDelivery } from "../src/sample.js";
import { DEFAULT_CHECK_NAME, DEFAULT_MAX_BODY_BYTES, DEFAULT_MAX_EVENT_AGE_SECONDS, parseSettings } from "../src/settings.js";
import { exampleConfig, fixture } from "./fixtures.js";

let dev: DevServer;
const github = new DryRunGitHubApi();

beforeAll(async () => {
  dev = await startDevServer({
    port: 0,
    github,
    logger: new MemoryLogger(),
    settings: {
      webhookSecrets: [DEV_WEBHOOK_SECRET],
      installations: exampleConfig(),
      maxEventAgeSeconds: DEFAULT_MAX_EVENT_AGE_SECONDS,
      maxBodyBytes: DEFAULT_MAX_BODY_BYTES,
      checkName: DEFAULT_CHECK_NAME,
    },
  });
});

afterAll(async () => {
  await dev.close();
});

async function post(event: string, name: string, secret = DEV_WEBHOOK_SECRET): Promise<Response> {
  const payload = refreshTimestamps(fixture(name), Math.floor(Date.now() / 1000));
  const delivery = await signDelivery(event, payload, secret, crypto.randomUUID());
  return fetch(`${dev.url}/webhook`, { method: "POST", headers: delivery.headers, body: delivery.body });
}

describe("dev server", () => {
  it("answers a signed spec push with the dispatch plan and makes only dry-run calls", async () => {
    const response = await post("push", "push-spec");
    expect(response.status).toBe(202);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ status: "dispatched", dispatchId: "push-4242-8d4e2c0f5b1a", trigger: "spec_push" });
    const dispatched = github.calls.filter((call) => call.call === "dispatchWorkflow").map((call) => (call.call === "dispatchWorkflow" ? `${call.repo}:${call.workflow}` : ""));
    expect(dispatched.sort()).toEqual(["acme/docs:lockstep-docs.yml", "acme/sdk-python:lockstep.yml", "acme/sdk-typescript:lockstep.yml"]);
  });

  it("rejects the same sample signed with another secret", async () => {
    const response = await post("push", "push-spec", "not-the-dev-secret-at-all-0000");
    expect(response.status).toBe(401);
  });

  it("answers health probes", async () => {
    const response = await fetch(`${dev.url}/healthz`);
    expect(response.status).toBe(200);
  });
});

describe("worker settings", () => {
  it("refuses to start without the App credentials and names the missing bindings, not their values", () => {
    const result = parseSettings({ GITHUB_WEBHOOK_SECRET: "short", LOCKSTEP_INSTALLATIONS: "{}" });
    expect(result.ok).toBe(false);
    const text = result.ok ? "" : result.errors.join("\n");
    expect(text).toContain("GITHUB_APP_CLIENT_ID: required");
    expect(text).toContain("GITHUB_APP_PRIVATE_KEY: required");
    expect(text).toContain("GITHUB_WEBHOOK_SECRET: must be at least 20 characters");
    expect(text).toContain("LOCKSTEP_INSTALLATIONS: config.version: must be 1");
    expect(text).not.toContain("short");
  });
});
