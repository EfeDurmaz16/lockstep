// The Worker entry as Cloudflare calls it: fetch(request, env, ctx). Only
// deliveries that never reach GitHub are sent here; the dispatch path is
// covered by app.test.ts against the recorded fake.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MemoryStore } from "../src/store.js";
import worker from "../src/worker.js";
import { fixture } from "./fixtures.js";
import { TEST_SECRET, webhookRequest } from "./helpers.js";
import { appKeys } from "./keys.js";

const installations = readFileSync(new URL("../examples/installations.example.json", import.meta.url), "utf8");
const ctx = { waitUntil: (_promise: Promise<unknown>) => undefined };

function env(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    GITHUB_APP_CLIENT_ID: "Iv23liWorkerTest",
    GITHUB_APP_PRIVATE_KEY: appKeys().privateKey,
    GITHUB_WEBHOOK_SECRET: TEST_SECRET,
    LOCKSTEP_INSTALLATIONS: installations,
    LOCKSTEP_KV: new MemoryStore(),
    ...overrides,
  };
}

describe("worker entry", () => {
  it("refuses every request while a required binding is missing", async () => {
    for (const missing of ["GITHUB_APP_PRIVATE_KEY", "GITHUB_WEBHOOK_SECRET", "LOCKSTEP_INSTALLATIONS", "LOCKSTEP_KV"]) {
      const response = await worker.fetch(await webhookRequest("ping", fixture("ping")), env({ [missing]: undefined }), ctx);
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ status: "error", reason: "misconfigured" });
    }
  });

  it("answers a signed ping and rejects an unsigned one once configured", async () => {
    const bindings = env();
    const ok = await worker.fetch(await webhookRequest("ping", fixture("ping")), bindings, ctx);
    expect(ok.status).toBe(200);
    const unsigned = await worker.fetch(await webhookRequest("ping", fixture("ping"), { signature: null }), bindings, ctx);
    expect(unsigned.status).toBe(401);
  });
});
