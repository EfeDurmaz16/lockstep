// The fetch handler. Order of checks, each one a hard stop:
//
//   1. method and path            POST /webhook only (GET /healthz for probes)
//   2. headers and size           event name, delivery id, JSON content type, body cap
//   3. signature                  HMAC SHA-256 over the raw bytes, constant time, before any parse
//   4. payload shape              the fields routing needs, typed
//   5. freshness                  the event's own signed timestamp must be inside the window
//   6. routing                    deny unknown installation and unknown repository, ignore the rest
//   7. replay                     delivery id and body hash claimed once
//   8. work                       dispatch or recompute the combined check
//
// Nothing from the payload is echoed in a response or written to a log except
// ids, repository names, and reason codes.

import { type InstallationsConfig } from "./config.js";
import { sha256Hex } from "./bytes.js";
import { type DispatchOutcome, type DispatcherDeps, executePlan, refreshForRun } from "./dispatch.js";
import { parseWebhook, type WebhookEvent } from "./events.js";
import { type GitHubApi, TokenBroker } from "./github.js";
import type { Logger } from "./log.js";
import { type Decision, planSchedule, route } from "./route.js";
import { verifySignature } from "./signature.js";
import type { BotStore } from "./store.js";

export type AppSettings = {
  webhookSecrets: string[];
  installations: InstallationsConfig;
  maxEventAgeSeconds: number;
  maxBodyBytes: number;
  checkName: string;
};

export type AppDeps = {
  settings: AppSettings;
  github: GitHubApi;
  store: BotStore;
  logger: Logger;
  nowSeconds: () => number;
  // Waits between inline retries of a GitHub 5xx. Defaults to a timer.
  sleep?: (ms: number) => Promise<void>;
};

// Cloudflare's ExecutionContext, reduced to the one method used. When present,
// the handler answers GitHub as soon as the delivery is verified and claimed
// and finishes the GitHub calls in the background (GitHub gives a webhook ten
// seconds). When absent (tests, dev server) the work runs inline and the
// response carries its outcome.
export type WaitUntil = { waitUntil(promise: Promise<unknown>): void };

export type BotApp = {
  fetch(request: Request, context?: WaitUntil): Promise<Response>;
  scheduled(scheduledTimeMs: number): Promise<DispatchOutcome[]>;
};

const DELIVERY_ID = /^[A-Za-z0-9-]{8,64}$/;
const EVENT_NAME = /^[a-z_]{1,64}$/;
const FUTURE_SKEW_SECONDS = 300;
const REPLAY_TTL_MARGIN_SECONDS = 3600;

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function readCapped(request: Request, limit: number): Promise<Uint8Array | null> {
  if (request.body === null) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function eventAction(event: WebhookEvent): string | undefined {
  return "action" in event ? event.action : undefined;
}

function eventRepo(event: WebhookEvent): string | undefined {
  return "repo" in event ? event.repo.fullName : undefined;
}

function eventInstallation(event: WebhookEvent): number | null {
  return "installationId" in event ? event.installationId : null;
}

function occurredAt(event: WebhookEvent): number | null | "not_applicable" {
  switch (event.kind) {
    case "push":
    case "pull_request":
    case "release":
    case "workflow_run":
      return event.occurredAt;
    default:
      return "not_applicable";
  }
}

export function createApp(deps: AppDeps): BotApp {
  const { settings, store, logger } = deps;
  const tokens = new TokenBroker(deps.github, deps.nowSeconds);
  const dispatcher: DispatcherDeps = {
    github: deps.github,
    tokens,
    store,
    logger,
    checkName: settings.checkName,
    nowSeconds: deps.nowSeconds,
    sleep: deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
  };
  const replayTtl = settings.maxEventAgeSeconds + REPLAY_TTL_MARGIN_SECONDS;

  // Single flight per dispatch id within this isolate: two different
  // deliveries that map to the same dispatch (a spec push and the cron tick
  // never do, but a redelivery racing its original can) share one execution
  // instead of both reading "not dispatched yet" for every target.
  const inflight = new Map<string, Promise<DispatchOutcome>>();
  function execute(plan: Parameters<typeof executePlan>[0]): Promise<DispatchOutcome> {
    const running = inflight.get(plan.dispatchId);
    if (running !== undefined) return running;
    const started = executePlan(plan, dispatcher).finally(() => inflight.delete(plan.dispatchId));
    inflight.set(plan.dispatchId, started);
    return started;
  }

  async function handleInstallation(decision: Extract<Decision, { kind: "installation" }>, delivery: string): Promise<Response> {
    const known = settings.installations.installations.some((item) => item.installationId === decision.installationId);
    if (decision.action === "deleted") {
      await store.markUninstalled(decision.installationId);
      logger.log("warn", "installation deleted; it is now denied even if the config still lists it", {
        delivery,
        installation: decision.installationId,
        action: decision.action,
      });
      return json(200, { status: "recorded", action: decision.action });
    }
    logger.log(known ? "info" : "warn", known ? "installation event for a configured installation" : "installation is not configured yet; its events are denied until the operator adds it", {
      delivery,
      installation: decision.installationId,
      action: decision.action,
      detail: `account ${decision.account}`,
    });
    return json(200, { status: known ? "recorded" : "pending_onboarding", action: decision.action });
  }

  async function runWork(
    decision: Extract<Decision, { kind: "dispatch" | "run_completed" }>,
    release: () => Promise<void>,
  ): Promise<Record<string, unknown>> {
    if (decision.kind === "dispatch") {
      const outcome = await execute(decision.plan);
      if (outcome.redeliverable) {
        await release();
        logger.log(
          "warn",
          outcome.retryable
            ? "a target failed with a retryable error; redeliver to retry it (dispatched targets are skipped)"
            : "not every target started or the check was not written; fix the setup if a target failed, then redeliver or push a new commit (dispatched targets are skipped)",
          { dispatchId: outcome.dispatchId },
        );
      }
      return {
        retryable: outcome.retryable,
        redeliverable: outcome.redeliverable,
        status: "dispatched",
        dispatchId: outcome.dispatchId,
        checkRunId: outcome.checkRunId,
        targets: outcome.targets.map((target) =>
          target.outcome === "dispatched"
            ? { repo: target.repo, workflow: target.workflow, outcome: target.outcome, runId: target.runId }
            : { repo: target.repo, workflow: target.workflow, outcome: target.outcome, message: target.message },
        ),
        combined: outcome.combined,
      };
    }
    const outcome = await refreshForRun(decision.installationId, decision.repo, decision.runId, dispatcher);
    // A completion that found no run index may be ours and early (KV can
    // answer a fresh key with a stale miss), and a failed GitHub read or check
    // write leaves the check unsettled. Either way, keep the delivery
    // redeliverable: settling twice is harmless, never settling is not.
    const retry = outcome.kind === "not_ours" || (outcome.kind === "refreshed" && outcome.retryable);
    if (retry) await release();
    return {
      status: outcome.kind,
      retryable: retry,
      ...(outcome.kind === "refreshed" ? { dispatchId: outcome.dispatchId, combined: outcome.combined, written: outcome.written } : {}),
    };
  }

  async function handleWebhook(request: Request, context: WaitUntil | undefined): Promise<Response> {
    const eventName = request.headers.get("x-github-event") ?? "";
    const rawDelivery = request.headers.get("x-github-delivery") ?? "";
    if (!EVENT_NAME.test(eventName) || !DELIVERY_ID.test(rawDelivery)) {
      logger.log("warn", "rejected: missing or malformed GitHub headers", { reason: "bad_headers" });
      return json(400, { status: "rejected", reason: "bad_headers" });
    }
    const delivery = rawDelivery;
    const contentType = (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
    if (contentType !== "application/json") {
      logger.log("warn", "rejected: content type is not JSON", { delivery, event: eventName, reason: "unsupported_media_type" });
      return json(415, { status: "rejected", reason: "unsupported_media_type" });
    }
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > settings.maxBodyBytes) {
      logger.log("warn", "rejected: body too large", { delivery, event: eventName, reason: "too_large" });
      return json(413, { status: "rejected", reason: "too_large" });
    }
    // Read at most the cap, whatever Content-Length said or whether it was
    // sent at all: an unsigned chunked body must not be buffered whole before
    // the signature check can refuse it.
    const body = await readCapped(request, settings.maxBodyBytes);
    if (body === null) {
      logger.log("warn", "rejected: body too large", { delivery, event: eventName, reason: "too_large" });
      return json(413, { status: "rejected", reason: "too_large" });
    }

    const signature = await verifySignature(settings.webhookSecrets, body, request.headers.get("x-hub-signature-256"));
    if (!signature.ok) {
      logger.log("warn", "rejected: webhook signature check failed", { delivery, event: eventName, reason: signature.reason });
      return json(401, { status: "rejected", reason: "bad_signature" });
    }

    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    } catch {
      logger.log("warn", "rejected: body is not UTF-8 JSON", { delivery, event: eventName, reason: "bad_json" });
      return json(400, { status: "rejected", reason: "bad_json" });
    }
    const parsed = parseWebhook(eventName, payload);
    if (!parsed.ok) {
      logger.log("warn", "rejected: payload is missing a field routing needs", { delivery, event: eventName, reason: "bad_payload", detail: parsed.reason });
      return json(400, { status: "rejected", reason: "bad_payload" });
    }
    const event = parsed.event;
    const fields = { delivery, event: eventName, action: eventAction(event), repo: eventRepo(event) };

    const at = occurredAt(event);
    if (at !== "not_applicable") {
      const now = deps.nowSeconds();
      if (at === null) {
        logger.log("warn", "rejected: event carries no timestamp, its age cannot be checked", { ...fields, reason: "unknown_age" });
        return json(400, { status: "rejected", reason: "unknown_age" });
      }
      if (now - at > settings.maxEventAgeSeconds || at - now > FUTURE_SKEW_SECONDS) {
        logger.log("warn", "rejected: event timestamp is outside the freshness window", { ...fields, reason: "stale_event" });
        return json(409, { status: "rejected", reason: "stale_event" });
      }
    }

    const installationId = eventInstallation(event);
    const uninstalled = installationId !== null && (await store.isUninstalled(installationId));
    const decision = route(event, { config: settings.installations, deliveryId: delivery, isUninstalled: () => uninstalled });

    switch (decision.kind) {
      case "pong":
        logger.log("info", "ping", fields);
        return json(200, { status: "pong" });
      case "ignore":
        logger.log("info", "ignored", { ...fields, ...(installationId === null ? {} : { installation: installationId }), reason: decision.reason });
        return json(200, { status: "ignored", reason: decision.reason });
      case "deny":
        logger.log("warn", "denied", {
          ...fields,
          ...(decision.installationId === null ? {} : { installation: decision.installationId }),
          reason: decision.reason,
          detail: decision.detail,
        });
        return json(403, { status: "denied", reason: decision.reason });
      case "installation":
        return handleInstallation(decision, delivery);
      case "dispatch":
      case "run_completed":
        break;
    }

    const bodyHash = await sha256Hex(body);
    const claim = await store.claimDelivery(delivery, bodyHash, replayTtl);
    if (claim === "duplicate") {
      logger.log("warn", "rejected: delivery or identical body already processed", { ...fields, reason: "replay" });
      return json(409, { status: "rejected", reason: "replay" });
    }

    const release = async (): Promise<void> => {
      await store.releaseDelivery(delivery, bodyHash).catch(() => undefined);
    };
    const work = async (): Promise<Record<string, unknown>> => {
      try {
        return await runWork(decision, release);
      } catch (error) {
        // Release the claim so an operator redelivery can retry. Targets that
        // were already dispatched are skipped on the retry.
        await release();
        logger.log("error", "processing failed; delivery released for retry", { ...fields, detail: error instanceof Error ? error.message : "unknown" });
        throw error;
      }
    };

    const accepted = decision.kind === "dispatch"
      ? { dispatchId: decision.plan.dispatchId, trigger: decision.plan.trigger, targets: decision.plan.targets.map((target) => `${target.repo}:${target.workflow}`) }
      : { runId: decision.runId };
    if (context !== undefined) {
      context.waitUntil(work().catch(() => undefined));
      logger.log("info", "accepted", { ...fields, installation: installationId ?? undefined });
      return json(202, { status: "accepted", ...accepted });
    }
    try {
      const result = await work();
      return json(202, { ...accepted, ...result });
    } catch {
      return json(502, { status: "error", reason: "processing_failed" });
    }
  }

  return {
    async fetch(request: Request, context?: WaitUntil): Promise<Response> {
      const url = new URL(request.url);
      if (url.pathname === "/healthz") {
        return request.method === "GET" ? json(200, { ok: true }) : json(405, { status: "method_not_allowed" });
      }
      if (url.pathname !== "/webhook") return json(404, { status: "not_found" });
      if (request.method !== "POST") return json(405, { status: "method_not_allowed" });
      return handleWebhook(request, context);
    },

    async scheduled(scheduledTimeMs: number): Promise<DispatchOutcome[]> {
      const uninstalled = new Set<number>();
      for (const installation of settings.installations.installations) {
        if (await store.isUninstalled(installation.installationId)) uninstalled.add(installation.installationId);
      }
      const plans = planSchedule(settings.installations, Math.floor(scheduledTimeMs / 1000), (id) => uninstalled.has(id));
      const outcomes: DispatchOutcome[] = [];
      for (const plan of plans) {
        try {
          outcomes.push(await execute(plan));
        } catch (error) {
          logger.log("error", "scheduled dispatch failed", { dispatchId: plan.dispatchId, installation: plan.installationId, detail: error instanceof Error ? error.message : "unknown" });
        }
      }
      logger.log("info", "schedule tick finished", { count: outcomes.length });
      return outcomes;
    },
  };
}
