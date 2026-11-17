// The fetch handler end to end: a signed delivery in, recorded-shape GitHub
// REST calls out. GitHub is the fake in github-fake.ts, which checks the JWT
// signature, token scope, and workflow inputs the way GitHub does.

import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseInstallationsConfig } from "../src/config.js";
import { DEFAULT_MAX_BODY_BYTES } from "../src/settings.js";
import { type DispatchEventV1 } from "../src/contract.js";
import {
  FIXTURE_TIME,
  TEST_SECRET,
  fixture,
  getPath,
  harness,
  runCompletedPayload,
  send,
  setPath,
  webhookRequest,
} from "./helpers.js";

function dispatchedEvent(inputs: Record<string, string>): DispatchEventV1 {
  return JSON.parse(inputs.lockstep_event as string) as DispatchEventV1;
}

describe("signature gate", () => {
  it("rejects a bad signature with 401 and makes no GitHub call", async () => {
    const h = harness();
    const result = await send(h, "push", fixture("push-spec"), { secret: "wrong-secret-wrong-secret-wrong" });
    expect(result).toEqual({ status: 401, body: { status: "rejected", reason: "bad_signature" } });
    expect(h.fake.requests).toEqual([]);
    expect(h.logger.lines.at(-1)).toMatchObject({ level: "warn", reason: "signature_mismatch", event: "push" });
  });

  it("rejects a delivery with no signature header", async () => {
    const h = harness();
    expect((await send(h, "push", fixture("push-spec"), { signature: null })).status).toBe(401);
    expect(h.fake.requests).toEqual([]);
  });

  it("rejects a body re-serialized after signing (the check is over raw bytes)", async () => {
    const h = harness();
    const payload = fixture("push-spec");
    const request = await webhookRequest("push", payload, { rawBody: JSON.stringify(payload, null, 2) });
    expect((await h.app.fetch(request)).status).toBe(401);
  });
});

describe("spec push", () => {
  it("dispatches each SDK and docs workflow to its own repo with scoped tokens and opens one check", async () => {
    const h = harness();
    const result = await send(h, "push", fixture("push-spec"));
    expect(result.status).toBe(202);
    expect(result.body).toMatchObject({ status: "dispatched", dispatchId: "push-4242-8d4e2c0f5b1a", retryable: false });

    // Three runs, each in its own repository, each from the right workflow file and branch.
    const runs = [...h.fake.runs.values()].map((run) => [run.repo, run.workflow, run.ref]);
    expect(runs.sort()).toEqual([
      ["acme/docs", "lockstep-docs.yml", "main"],
      ["acme/sdk-python", "lockstep.yml", "main"],
      ["acme/sdk-typescript", "lockstep.yml", "trunk"],
    ]);
    const tsRun = h.fake.runFor("acme/sdk-typescript");
    expect(dispatchedEvent(tsRun.inputs)).toMatchObject({
      v: 1,
      trigger: "spec_push",
      spec: { repo: "acme/api", sha: "8d4e2c0f5b1a3c7d9e2f4a6b8c0d1e3f5a7b9c1d", ref: "main", paths: ["openapi.yaml"] },
      target: { repo: "acme/sdk-typescript", role: "sdk", workflow: "lockstep.yml" },
    });

    // Least privilege: every token names one repository and only the permission its call needs.
    const mints = h.fake.requestsTo("POST", /access_tokens$/).map((request) => request.body);
    expect(mints).toContainEqual({ repositories: ["api"], permissions: { checks: "write", metadata: "read" } });
    expect(mints).toContainEqual({ repositories: ["sdk-typescript"], permissions: { actions: "write", metadata: "read" } });
    for (const body of mints) expect((body?.repositories as string[]).length).toBe(1);
    expect(mints.some((body) => "contents" in (body?.permissions as object))).toBe(false);

    // One combined check on the spec commit, in progress until the runs finish.
    expect([...h.fake.checkRuns.values()]).toEqual([
      expect.objectContaining({
        repo: "acme/api",
        name: "Lockstep",
        head_sha: "8d4e2c0f5b1a3c7d9e2f4a6b8c0d1e3f5a7b9c1d",
        external_id: "push-4242-8d4e2c0f5b1a",
        status: "in_progress",
      }),
    ]);
    const check = [...h.fake.checkRuns.values()][0];
    expect(check?.output.summary).toContain("acme/sdk-python");
  });

  it("turns the check green when every dispatched run succeeds, and red when one fails", async () => {
    for (const [conclusions, expected] of [
      [["success", "success", "success"], "success"],
      [["success", "failure", "success"], "failure"],
    ] as const) {
      const h = harness();
      await send(h, "push", fixture("push-spec"));
      const runs = [...h.fake.runs.values()];
      const writes: unknown[] = [];
      for (const [index, run] of runs.entries()) {
        h.fake.completeRun(run.id, conclusions[index] as string);
        h.clock.now += 30;
        const at = new Date(h.clock.now * 1000).toISOString();
        const result = await send(h, "workflow_run", runCompletedPayload(run.repo, run.id, at));
        expect(result.status).toBe(202);
        writes.push(result.body.written);
      }
      // Only the last completion writes the final state; earlier ones leave the check alone.
      expect(writes).toEqual([false, false, true]);
      const check = [...h.fake.checkRuns.values()][0];
      expect(check).toMatchObject({ status: "completed", conclusion: expected });
      expect(check?.output.title).toBe(expected === "success" ? "3 of 3 Lockstep workflows passed" : "Lockstep: failure");
    }
  });

  it("reports a missing workflow on one repo without blocking the others", async () => {
    const h = harness();
    (h.fake.repos["acme/docs"] as { workflows: string[] }).workflows = [];
    const result = await send(h, "push", fixture("push-spec"));
    expect(result.status).toBe(202);
    expect(result.body.targets).toContainEqual(expect.objectContaining({ repo: "acme/docs", outcome: "error" }));
    expect(h.fake.runs.size).toBe(2);
    // A 404 will not fix itself, so it is not retryable. The delivery is still
    // released, so that once the workflow exists a redelivery can start it.
    expect(result.body).toMatchObject({ retryable: false, redeliverable: true });

    // Once the two runs that did start finish green, the check still fails and names the repo.
    for (const run of h.fake.runs.values()) {
      h.fake.completeRun(run.id, "success");
      await send(h, "workflow_run", runCompletedPayload(run.repo, run.id, new Date(h.clock.now * 1000).toISOString()));
    }
    const check = [...h.fake.checkRuns.values()][0];
    expect(check).toMatchObject({ status: "completed", conclusion: "failure" });
    expect(check?.output.summary).toContain("| acme/docs | lockstep-docs.yml | could not dispatch: 404 not found");
  });

  it("completes the check even when the only run finishes before the dispatch call returns", async () => {
    const h = harness();
    // The completion webhook arrives while the App is still inside its
    // dispatch call, so the run is not indexed yet and the event alone cannot
    // finish the check. The dispatcher's own settle step must.
    h.fake.onDispatch = async (run) => {
      h.fake.completeRun(run.id, "success");
      const early = await send(h, "workflow_run", runCompletedPayload(run.repo, run.id, new Date(h.clock.now * 1000).toISOString()));
      expect(early.body.status).toBe("not_ours");
    };
    const result = await send(h, "pull_request", fixture("pull-request-synchronize"));
    expect(result.body.combined).toMatchObject({ status: "completed", conclusion: "success" });
    expect([...h.fake.checkRuns.values()][0]).toMatchObject({ status: "completed", conclusion: "success" });
  });

  it("releases the delivery after a 5xx that outlasts the inline retries, so a redelivery dispatches only what is missing", async () => {
    const h = harness();
    const dispatches = "POST /repos/acme/sdk-python/actions/workflows/lockstep.yml/dispatches";
    h.fake.down.set(dispatches, 502);
    const payload = fixture("push-spec");
    const first = await send(h, "push", payload, { delivery: "aaaaaaaa-0000-4000-8000-000000000001" });
    expect(first.body).toMatchObject({ retryable: true, redeliverable: true });
    expect(h.fake.runs.size).toBe(2);
    expect(h.fake.requestsTo("POST", /sdk-python\/actions\/workflows\/lockstep\.yml\/dispatches$/)).toHaveLength(3);

    h.fake.down.delete(dispatches);
    const again = await send(h, "push", payload, { delivery: "aaaaaaaa-0000-4000-8000-000000000001" });
    expect(again.status).toBe(202);
    expect([...h.fake.runs.values()].map((run) => run.repo).sort()).toEqual(["acme/docs", "acme/sdk-python", "acme/sdk-typescript"]);
    expect(h.fake.checkRuns.size).toBe(1);
  });

  it("finishes the work in the background when given waitUntil", async () => {
    const h = harness();
    const pending: Promise<unknown>[] = [];
    const response = await h.app.fetch(await webhookRequest("push", fixture("push-spec")), { waitUntil: (promise) => pending.push(promise) });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      status: "accepted",
      dispatchId: "push-4242-8d4e2c0f5b1a",
      trigger: "spec_push",
      targets: ["acme/sdk-typescript:lockstep.yml", "acme/sdk-python:lockstep.yml", "acme/docs:lockstep-docs.yml"],
    });
    await Promise.all(pending);
    expect(h.fake.runs.size).toBe(3);
  });
});

describe("review findings (codex adversarial pass)", () => {
  it("treats a rate-limited 403 as retryable and releases the delivery", async () => {
    const h = harness();
    h.fake.failNext.set("POST /repos/acme/docs/actions/workflows/lockstep-docs.yml/dispatches", { status: 403, headers: { "x-ratelimit-remaining": "0" } });
    const delivery = "cccccccc-0000-4000-8000-000000000001";
    expect((await send(h, "push", fixture("push-spec"), { delivery })).body.retryable).toBe(true);
    expect((await send(h, "push", fixture("push-spec"), { delivery })).status).toBe(202);
    expect(h.fake.runs.size).toBe(3);
  });

  it("keeps the delivery claimed when a started workflow lost its record, so a retry cannot start it twice", async () => {
    const h = harness();
    const put = h.kv.put.bind(h.kv);
    h.kv.put = async (key, value, options) => {
      if (key.startsWith("target:push-4242-8d4e2c0f5b1a:acme/sdk-typescript:")) throw new Error("kv unavailable");
      return put(key, value, options);
    };
    h.fake.down.set("POST /repos/acme/sdk-python/actions/workflows/lockstep.yml/dispatches", 503);
    const delivery = "dddddddd-0000-4000-8000-000000000001";
    const first = await send(h, "push", fixture("push-spec"), { delivery });
    expect(first.body).toMatchObject({ retryable: false, redeliverable: false });
    expect((await send(h, "push", fixture("push-spec"), { delivery })).status).toBe(409);
    expect([...h.fake.runs.values()].filter((run) => run.repo === "acme/sdk-typescript")).toHaveLength(1);
  });

  it("times out a stalled GitHub call and offers a retry instead of hanging past the Workers budget", async () => {
    const h = harness({ timeoutMs: 50 });
    // The default branch read comes before the dispatch, so a timeout there
    // started nothing and is safe to retry.
    h.fake.hang.add("GET /repos/acme/sdk-typescript");
    const result = await send(h, "push", fixture("push-spec"));
    expect(result.body.retryable).toBe(true);
    expect(result.body.targets).toContainEqual(expect.objectContaining({ repo: "acme/sdk-typescript", outcome: "error", message: "TimeoutError" }));
  });

  it("refuses an oversized chunked body without buffering it, before the signature check", async () => {
    const h = harness({ settings: { maxBodyBytes: 1024 } });
    const chunk = new TextEncoder().encode(`{"padding":"${"x".repeat(4096)}"}`);
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 1000) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const headers = { "content-type": "application/json", "x-github-event": "push", "x-github-delivery": "eeeeeeee-0000-4000-8000-000000000001", "x-hub-signature-256": `sha256=${"0".repeat(64)}` };
    const request = new Request("https://bot.test/webhook", { method: "POST", headers, body: stream, duplex: "half" } as RequestInit);
    const response = await h.app.fetch(request);
    expect(response.status).toBe(413);
    expect(pulled).toBeLessThan(5);
    expect(h.logger.lines.at(-1)).toMatchObject({ reason: "too_large" });
  });

  it("keeps an early completion redeliverable when its run is not indexed yet", async () => {
    const h = harness();
    const delivery = "ffffffff-0000-4000-8000-000000000001";
    const payload = runCompletedPayload("acme/sdk-typescript", 9000001, new Date(h.clock.now * 1000).toISOString());
    expect((await send(h, "workflow_run", payload, { delivery })).body).toMatchObject({ status: "not_ours", retryable: true });
    expect((await send(h, "workflow_run", payload, { delivery })).status).toBe(202);
  });

  it("releases the last completion when the check write fails, so a redelivery can finish the check", async () => {
    const h = harness();
    await send(h, "pull_request", fixture("pull-request-synchronize"));
    const run = h.fake.runFor("acme/api");
    const check = [...h.fake.checkRuns.values()][0];
    h.fake.completeRun(run.id, "success");
    h.fake.failNext.set(`PATCH /repos/acme/api/check-runs/${check?.id}`, 503);
    const delivery = "abababab-0000-4000-8000-000000000001";
    const payload = runCompletedPayload("acme/api", run.id, new Date(h.clock.now * 1000).toISOString());
    expect((await send(h, "workflow_run", payload, { delivery })).body).toMatchObject({ written: false, retryable: true });
    expect(check?.status).toBe("in_progress");
    expect((await send(h, "workflow_run", payload, { delivery })).body).toMatchObject({ written: true, retryable: false });
    expect(check).toMatchObject({ status: "completed", conclusion: "success" });
  });

  it("does not write a result when the run moved to a new attempt while settling", async () => {
    const h = harness();
    await send(h, "pull_request", fixture("pull-request-synchronize"));
    const run = h.fake.runFor("acme/api");
    h.fake.completeRun(run.id, "success");
    // Right after the first read answers "success, attempt 1", someone re-runs it.
    h.fake.onGetRun = (seen) => {
      h.fake.onGetRun = null;
      seen.attempt = 2;
      seen.status = "in_progress";
      seen.conclusion = null;
    };
    const result = await send(h, "workflow_run", runCompletedPayload("acme/api", run.id, new Date(h.clock.now * 1000).toISOString()));
    expect(result.body.written).toBe(false);
    expect([...h.fake.checkRuns.values()][0]?.status).toBe("in_progress");
  });
});

describe("review findings (second adversarial pass)", () => {
  const SPEC_SHA = "8d4e2c0f5b1a3c7d9e2f4a6b8c0d1e3f5a7b9c1d";

  async function completeAll(h: ReturnType<typeof harness>, conclusion: string): Promise<unknown[]> {
    const written: unknown[] = [];
    for (const run of [...h.fake.runs.values()]) {
      h.fake.completeRun(run.id, conclusion);
      h.clock.now += 30;
      const result = await send(h, "workflow_run", runCompletedPayload(run.repo, run.id, new Date(h.clock.now * 1000).toISOString()));
      written.push(result.body.written);
    }
    return written;
  }

  it("creates the check with the final result when GitHub refused it at dispatch time", async () => {
    const h = harness();
    h.fake.down.set("POST /repos/acme/api/check-runs", 502);
    const first = await send(h, "push", fixture("push-spec"));
    expect(first.status).toBe(202);
    // The runs still start, and the delivery is released so a redelivery can open the check sooner.
    expect(first.body).toMatchObject({ checkRunId: null, retryable: true });
    expect(h.fake.runs.size).toBe(3);
    expect(h.fake.checkRuns.size).toBe(0);

    h.fake.down.delete("POST /repos/acme/api/check-runs");
    expect(await completeAll(h, "failure")).toEqual([false, false, true]);
    expect([...h.fake.checkRuns.values()]).toEqual([
      expect.objectContaining({ repo: "acme/api", head_sha: SPEC_SHA, external_id: "push-4242-8d4e2c0f5b1a", status: "completed", conclusion: "failure" }),
    ]);

    // The id is stored: a later completion (a re-run) updates that check, never a second one.
    const run = h.fake.runFor("acme/docs");
    h.fake.completeRun(run.id, "success");
    h.clock.now += 30;
    expect((await send(h, "workflow_run", runCompletedPayload(run.repo, run.id, new Date(h.clock.now * 1000).toISOString()))).body.written).toBe(true);
    expect(h.fake.checkRuns.size).toBe(1);
  });

  it("completes the check GitHub created when the create response was lost, instead of opening a second", async () => {
    const h = harness();
    h.fake.loseResponse.add("POST /repos/acme/api/check-runs");
    const first = await send(h, "push", fixture("push-spec"));
    expect(first.body).toMatchObject({ checkRunId: null });
    const ghost = [...h.fake.checkRuns.values()][0];
    expect(ghost).toMatchObject({ status: "in_progress", external_id: "push-4242-8d4e2c0f5b1a" });

    expect(await completeAll(h, "success")).toEqual([false, false, true]);
    expect(h.fake.checkRuns.size).toBe(1);
    expect(ghost).toMatchObject({ status: "completed", conclusion: "success" });
  });
});

describe("retries and recovery (review finding 5)", () => {
  const PYTHON_DISPATCH = "POST /repos/acme/sdk-python/actions/workflows/lockstep.yml/dispatches";
  const pythonDispatches = (h: ReturnType<typeof harness>) => h.fake.requestsTo("POST", /sdk-python\/actions\/workflows\/lockstep\.yml\/dispatches$/);

  it("retries a 5xx on a dispatch inline, so one blip does not paint the commit red", async () => {
    const h = harness();
    h.fake.failNext.set(PYTHON_DISPATCH, 502);
    const result = await send(h, "push", fixture("push-spec"));
    expect(result.body).toMatchObject({ retryable: false, redeliverable: false });
    expect(result.body.targets).not.toContainEqual(expect.objectContaining({ outcome: "error" }));
    expect(h.fake.runs.size).toBe(3);
    expect(pythonDispatches(h)).toHaveLength(2);
    expect(h.sleeps).toEqual([500]);
  });

  it("releases a delivery that hit a setup error, so a redelivery starts the target once the workflow exists", async () => {
    const h = harness();
    const docs = h.fake.repos["acme/docs"] as { workflows: string[] };
    docs.workflows = [];
    const delivery = "bcbcbcbc-0000-4000-8000-000000000001";
    expect((await send(h, "push", fixture("push-spec"), { delivery })).body).toMatchObject({ retryable: false, redeliverable: true });
    docs.workflows = ["lockstep-docs.yml"];
    const again = await send(h, "push", fixture("push-spec"), { delivery });
    expect(again.status).toBe(202);
    expect([...h.fake.runs.values()].map((run) => run.repo).sort()).toEqual(["acme/docs", "acme/sdk-python", "acme/sdk-typescript"]);
    for (const run of h.fake.runs.values()) {
      h.fake.completeRun(run.id, "success");
      await send(h, "workflow_run", runCompletedPayload(run.repo, run.id, new Date(h.clock.now * 1000).toISOString()));
    }
    expect([...h.fake.checkRuns.values()]).toEqual([expect.objectContaining({ status: "completed", conclusion: "success" })]);
  });

  it("never sends a dispatch again when the first request may have started the workflow", async () => {
    const h = harness({ timeoutMs: 50 });
    // The request went out and no answer came back: GitHub may have started
    // the run. A second dispatch could double a release or sync job.
    h.fake.hang.add(PYTHON_DISPATCH);
    const docs = h.fake.repos["acme/docs"] as { workflows: string[] };
    docs.workflows = [];
    const delivery = "bdbdbdbd-0000-4000-8000-000000000001";
    const first = await send(h, "push", fixture("push-spec"), { delivery });
    expect(first.body.targets).toContainEqual(expect.objectContaining({ repo: "acme/sdk-python", outcome: "unknown" }));
    expect(pythonDispatches(h)).toHaveLength(1);
    // The docs setup error released the delivery; its redelivery starts docs
    // and leaves the possibly started python run alone.
    h.fake.hang.delete(PYTHON_DISPATCH);
    docs.workflows = ["lockstep-docs.yml"];
    expect((await send(h, "push", fixture("push-spec"), { delivery })).status).toBe(202);
    expect(pythonDispatches(h)).toHaveLength(1);
    expect([...h.fake.runs.values()].map((run) => run.repo).sort()).toEqual(["acme/docs", "acme/sdk-typescript"]);
    // Both runs pass, but nobody saw whether python started: a person must look.
    for (const run of h.fake.runs.values()) {
      h.fake.completeRun(run.id, "success");
      await send(h, "workflow_run", runCompletedPayload(run.repo, run.id, new Date(h.clock.now * 1000).toISOString()));
    }
    const check = [...h.fake.checkRuns.values()][0];
    expect(check).toMatchObject({ status: "completed", conclusion: "action_required" });
    expect(check?.output.summary).toContain("| acme/sdk-python | lockstep.yml | dispatch sent but not answered (TimeoutError), so it may have started.");
  });

  it("releases the delivery when the final check write fails at dispatch time, so a redelivery can finish the check", async () => {
    const h = harness();
    // The only run finishes before its dispatch call returns, so this
    // delivery is the one that must write the result, and no completion
    // event will come after it.
    h.fake.onDispatch = async (run) => {
      h.fake.completeRun(run.id, "success");
    };
    h.fake.down.set("PATCH /repos/acme/api/check-runs/7000001", 502);
    const delivery = "bebebebe-0000-4000-8000-000000000001";
    expect((await send(h, "pull_request", fixture("pull-request-synchronize"), { delivery })).body).toMatchObject({ redeliverable: true });
    expect([...h.fake.checkRuns.values()]).toEqual([expect.objectContaining({ id: 7000001, status: "in_progress" })]);

    h.fake.down.delete("PATCH /repos/acme/api/check-runs/7000001");
    h.fake.onDispatch = null;
    expect((await send(h, "pull_request", fixture("pull-request-synchronize"), { delivery })).status).toBe(202);
    expect([...h.fake.checkRuns.values()]).toEqual([expect.objectContaining({ id: 7000001, status: "completed", conclusion: "success" })]);
    expect(h.fake.runs.size).toBe(1);
  });
});

describe("eventual consistency", () => {
  it("releases a completion that could not see a target's outcome yet, so a redelivery can finish the check", async () => {
    const h = harness();
    await send(h, "push", fixture("push-spec"));
    const runs = [...h.fake.runs.values()];
    for (const run of runs) h.fake.completeRun(run.id, "success");
    for (const run of runs.slice(0, -1)) await send(h, "workflow_run", runCompletedPayload(run.repo, run.id, new Date(h.clock.now * 1000).toISOString()));
    // KV answers a fresh key with a stale miss: the docs outcome is not visible.
    const get = h.kv.get.bind(h.kv);
    h.kv.get = async (key) => (key.startsWith("target:push-4242-8d4e2c0f5b1a:acme/docs:") ? null : get(key));
    const last = runs.at(-1);
    if (last === undefined) throw new Error("no run");
    const delivery = "cdcdcdcd-0000-4000-8000-000000000001";
    const payload = runCompletedPayload(last.repo, last.id, new Date(h.clock.now * 1000).toISOString());
    expect((await send(h, "workflow_run", payload, { delivery })).body).toMatchObject({ written: false, retryable: true });
    h.kv.get = get;
    expect((await send(h, "workflow_run", payload, { delivery })).body).toMatchObject({ written: true });
    expect([...h.fake.checkRuns.values()][0]).toMatchObject({ status: "completed", conclusion: "success" });
  });
});

describe("subrequest budget", () => {
  const N = 12;

  function wideConfig() {
    const sdks = Array.from({ length: N }, (_, index) => ({ repo: `acme/sdk-${index}`, workflow: "lockstep.yml" }));
    const parsed = parseInstallationsConfig({
      version: 1,
      installations: [{ installationId: 4242, account: "acme", spec: { repo: "acme/api", branch: "main", paths: ["openapi.yaml"] }, sdks }],
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    return { sdks, config: parsed.config };
  }

  function countKv(h: ReturnType<typeof harness>): { count: number } {
    const ops = { count: 0 };
    for (const method of ["get", "put", "delete"] as const) {
      const original = h.kv[method].bind(h.kv) as (...args: never[]) => Promise<unknown>;
      (h.kv as unknown as Record<string, unknown>)[method] = (...args: never[]) => {
        ops.count += 1;
        return original(...args);
      };
    }
    return ops;
  }

  function wideHarness() {
    const { sdks, config } = wideConfig();
    const h = harness({ config });
    sdks.forEach((sdk, index) => {
      h.fake.repos[sdk.repo] = { id: 6000 + index, defaultBranch: "main", workflows: ["lockstep.yml"], installationId: 4242 };
    });
    return h;
  }

  // Workers counts every fetch and every KV call as a subrequest: 50 per
  // invocation on the Free plan, 10,000 on Paid. README section 9 states
  // these budgets; this test keeps them true.
  it("dispatches N targets in at most 4N+2 GitHub calls and 3N+8 KV calls, reusing the dispatch token to read each run", async () => {
    const h = wideHarness();
    const kv = countKv(h);
    const result = await send(h, "push", fixture("push-spec"));
    expect(result.body).toMatchObject({ status: "dispatched", retryable: false });
    expect(h.fake.runs.size).toBe(N);
    const mints = h.fake.requestsTo("POST", /access_tokens$/).map((request) => request.body?.permissions);
    expect(mints).not.toContainEqual({ actions: "read", metadata: "read" });
    expect(h.fake.requests.length).toBeLessThanOrEqual(4 * N + 2);
    expect(kv.count).toBeLessThanOrEqual(3 * N + 8);
  });

  it("settles the last of N completions in a cold isolate in at most 3N+2 GitHub calls and N+7 KV calls", async () => {
    const warm = wideHarness();
    await send(warm, "push", fixture("push-spec"));
    for (const run of warm.fake.runs.values()) warm.fake.completeRun(run.id, "success");
    const cold = harness({ config: wideConfig().config, isolate: warm });
    const kv = countKv(cold);
    const last = [...warm.fake.runs.values()].at(-1);
    if (last === undefined) throw new Error("no run");
    const before = warm.fake.requests.length;
    const result = await send(cold, "workflow_run", runCompletedPayload(last.repo, last.id, new Date(warm.clock.now * 1000).toISOString()));
    expect(result.body).toMatchObject({ written: true });
    expect(warm.fake.requests.length - before).toBeLessThanOrEqual(3 * N + 2);
    expect(kv.count).toBeLessThanOrEqual(N + 7);
  });
});

describe("replay protection", () => {
  it("rejects the same delivery twice", async () => {
    const h = harness();
    const request = () => webhookRequest("push", fixture("push-spec"), { delivery: "bbbbbbbb-0000-4000-8000-000000000001" });
    expect((await h.app.fetch(await request())).status).toBe(202);
    const replay = await h.app.fetch(await request());
    expect(replay.status).toBe(409);
    expect(await replay.json()).toEqual({ status: "rejected", reason: "replay" });
    expect(h.fake.runs.size).toBe(3);
  });

  it("rejects a captured body replayed under a fresh delivery id", async () => {
    const h = harness();
    expect((await send(h, "push", fixture("push-spec"))).status).toBe(202);
    const replay = await send(h, "push", fixture("push-spec"));
    expect(replay).toEqual({ status: 409, body: { status: "rejected", reason: "replay" } });
    expect(h.fake.runs.size).toBe(3);
  });

  it("lets exactly one of ten concurrent copies of a delivery through, even when store reads interleave", async () => {
    const h = harness();
    // Hold every replay-key and target-record read until all ten requests
    // have issued theirs, so each one sees the store as it was before any of
    // them wrote. A get-then-put claim lets all ten through here.
    const read = h.kv.get.bind(h.kv);
    const gates = new Map<string, { waiting: number; open: Promise<void>; release: () => void }>();
    h.kv.get = async (key: string) => {
      const value = await read(key);
      if (key.startsWith("body:") || key.startsWith("target:")) {
        let gate = gates.get(key);
        if (gate === undefined) {
          let release = () => undefined as void;
          const open = new Promise<void>((resolve) => {
            release = resolve;
          });
          gate = { waiting: 0, open, release };
          gates.set(key, gate);
        }
        gate.waiting += 1;
        if (gate.waiting === 10) gate.release();
        await Promise.race([gate.open, new Promise((resolve) => setTimeout(resolve, 200))]);
      }
      return value;
    };
    const requests = await Promise.all(Array.from({ length: 10 }, () => webhookRequest("push", fixture("push-spec"))));
    const statuses = (await Promise.all(requests.map((request) => h.app.fetch(request)))).map((response) => response.status);
    expect(statuses.filter((status) => status === 202)).toHaveLength(1);
    expect(statuses.filter((status) => status === 409)).toHaveLength(9);
    expect(h.fake.runs.size).toBe(3);
    expect(h.fake.checkRuns.size).toBe(1);
  });

  it("rejects a valid delivery whose signed timestamp is older than the window", async () => {
    const h = harness();
    h.clock.now = FIXTURE_TIME + 3 * 24 * 60 * 60 + 1;
    expect(await send(h, "push", fixture("push-spec"))).toEqual({ status: 409, body: { status: "rejected", reason: "stale_event" } });
    expect(h.fake.requests).toEqual([]);
  });
});

describe("deny by default", () => {
  it("denies a push from a repository the config does not name and makes no GitHub call", async () => {
    const h = harness();
    expect(await send(h, "push", fixture("push-unlisted-repo"))).toEqual({ status: 403, body: { status: "denied", reason: "unknown_repository" } });
    expect(h.fake.requests).toEqual([]);
    expect(h.logger.lines.at(-1)).toMatchObject({ level: "warn", msg: "denied", reason: "unknown_repository", repo: "acme/internal-tools", installation: 4242 });
  });

  it("denies an installation that is not configured", async () => {
    const h = harness();
    const payload = setPath(fixture("push-spec"), "installation.id", 777);
    expect(await send(h, "push", payload)).toEqual({ status: 403, body: { status: "denied", reason: "unknown_installation" } });
    expect(h.fake.requests).toEqual([]);
  });

  it("denies a fork pull request", async () => {
    const h = harness();
    expect((await send(h, "pull_request", fixture("pull-request-fork"))).body).toEqual({ status: "denied", reason: "fork_pull_request" });
    expect(h.fake.requests).toEqual([]);
  });

  it("denies everything from an installation after the account uninstalls the App", async () => {
    const h = harness();
    expect((await send(h, "installation", fixture("installation-deleted"))).body).toEqual({ status: "recorded", action: "deleted" });
    expect((await send(h, "push", fixture("push-spec"))).body).toEqual({ status: "denied", reason: "uninstalled" });
    expect(h.fake.requests).toEqual([]);
  });

  it("refuses to dispatch when GitHub rejects the App JWT", async () => {
    const other = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs1", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    const h = harness({ privateKey: other.privateKey });
    const result = await send(h, "push", fixture("push-spec"));
    expect(h.fake.runs.size).toBe(0);
    expect(result.body.targets).toEqual(expect.arrayContaining([expect.objectContaining({ outcome: "error", message: expect.stringContaining("401") })]));
  });
});

describe("other events", () => {
  it("dispatches the pull request workflow from the spec branch and checks the PR head", async () => {
    const h = harness();
    const result = await send(h, "pull_request", fixture("pull-request-synchronize"));
    expect(result.status).toBe(202);
    const run = h.fake.runFor("acme/api");
    expect([run.workflow, run.ref]).toEqual(["lockstep-pr.yml", "main"]);
    expect(dispatchedEvent(run.inputs).pull_request).toMatchObject({ number: 12, head_sha: "c0ffee0000000000000000000000000000000012" });
    expect([...h.fake.checkRuns.values()][0]).toMatchObject({ repo: "acme/api", head_sha: "c0ffee0000000000000000000000000000000012" });
  });

  it("runs the fleet workflow for an SDK release without opening a check", async () => {
    const h = harness();
    expect((await send(h, "release", fixture("release-published"))).status).toBe(202);
    const run = h.fake.runFor("acme/api");
    expect(run.workflow).toBe("lockstep-fleet.yml");
    expect(dispatchedEvent(run.inputs).release).toEqual({ repo: "acme/sdk-python", tag: "v2.4.0", id: 99001, prerelease: false });
    expect(h.fake.checkRuns.size).toBe(0);
  });

  it("dispatches the fleet workflow once per cron tick", async () => {
    const h = harness();
    const tick = Date.parse("2026-11-17T06:00:00Z");
    expect((await h.app.scheduled(tick)).map((outcome) => outcome.dispatchId)).toEqual(["schedule-4242-202611170600"]);
    await h.app.scheduled(tick);
    expect(h.fake.runs.size).toBe(1);
    expect(dispatchedEvent(h.fake.runFor("acme/api").inputs)).toMatchObject({ trigger: "schedule", delivery_id: null });
  });

  it("answers the registration ping and ignores unrelated workflow runs", async () => {
    const h = harness();
    expect(await send(h, "ping", fixture("ping"))).toEqual({ status: 200, body: { status: "pong" } });
    const unrelated = await send(h, "workflow_run", setPath(fixture("workflow-run-completed"), "workflow_run.event", "push"));
    expect(unrelated.status).toBe(200);
    const notOurs = await send(h, "workflow_run", fixture("workflow-run-completed"));
    expect(notOurs.body).toMatchObject({ status: "not_ours" });
  });

  it("refuses wrong paths, methods, media types, and oversized bodies", async () => {
    const h = harness({ settings: { maxBodyBytes: 2048 } });
    expect((await h.app.fetch(new Request("https://bot.test/other", { method: "POST" }))).status).toBe(404);
    expect((await h.app.fetch(new Request("https://bot.test/webhook"))).status).toBe(405);
    expect((await h.app.fetch(new Request("https://bot.test/healthz"))).status).toBe(200);
    const form = await webhookRequest("push", fixture("push-spec"));
    const headers = new Headers(form.headers);
    headers.set("content-type", "application/x-www-form-urlencoded");
    expect((await h.app.fetch(new Request(form.url, { method: "POST", headers, body: await form.text() }))).status).toBe(415);
    expect((await send(h, "push", fixture("push-spec"))).status).toBe(413);
  });
});

describe("body cap", () => {
  it("accepts a signed push larger than 5 MiB with the default cap, since GitHub delivers payloads up to 25 MB", async () => {
    const h = harness({ settings: { maxBodyBytes: DEFAULT_MAX_BODY_BYTES } });
    const payload = setPath(fixture("push-spec"), "head_commit.message", "x".repeat(6 * 1024 * 1024));
    const result = await send(h, "push", payload);
    expect(result.status).toBe(202);
    expect(result.body).toMatchObject({ status: "dispatched" });
  });
});

describe("logs", () => {
  it("never contain the webhook secret, a signature, a token, the private key, or payload content", async () => {
    const h = harness();
    await send(h, "push", fixture("push-spec"), { secret: "wrong-secret-wrong-secret-wrong" });
    await send(h, "push", fixture("push-spec"));
    for (const run of h.fake.runs.values()) {
      h.fake.completeRun(run.id, "success");
      h.clock.now += 10;
      await send(h, "workflow_run", runCompletedPayload(run.repo, run.id, new Date(h.clock.now * 1000).toISOString()));
    }
    await send(h, "push", fixture("push-unlisted-repo"));
    const text = h.logger.text();
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toContain(TEST_SECRET);
    expect(text).not.toContain("sha256=");
    expect(text).not.toContain("ghs_fake");
    expect(text).not.toContain("PRIVATE KEY");
    expect(text).not.toContain(getPath(fixture("push-spec"), "head_commit.message") as string);
    expect(text).not.toContain("dev@acme.example");
  });
});
