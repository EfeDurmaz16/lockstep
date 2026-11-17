// Executes a dispatch plan against GitHub and keeps the combined check run
// current. The only external actions are: create or update one check run on
// the spec repository, and start workflow_dispatch runs in the configured
// repositories. The App never clones, reads, or writes repository content.
//
// Idempotency: a dispatch id is derived from the event (spec SHA, pull
// request number and head SHA, release id, or cron tick). Each target that
// was dispatched gets a write-once record keyed by dispatch id, repository,
// and workflow. A retry of the same dispatch skips targets that already ran,
// so a redelivery after a partial failure never starts a workflow twice.
//
// After a workflow has been started, a failure to write the bookkeeping is
// logged and swallowed. A lost index entry costs a stale check; re-raising
// would release the delivery claim and a redelivery would start the run again.

import { encodeDispatchInputs } from "./contract.js";
import { type GitHubApi, GitHubApiError, type TokenBroker } from "./github.js";
import type { Logger } from "./log.js";
import { type DispatchPlan, type PlannedTarget, eventForTarget } from "./route.js";
import { type Combined, type TargetState, combine, renderCheckOutput } from "./status.js";
import type { BotStore, DispatchRecord, TargetRecord } from "./store.js";

export type DispatcherDeps = {
  github: GitHubApi;
  tokens: TokenBroker;
  store: BotStore;
  logger: Logger;
  checkName: string;
  nowSeconds: () => number;
};

export type DispatchOutcome = {
  dispatchId: string;
  checkRunId: number | null;
  targets: TargetRecord[];
  combined: Combined | null;
  // True when at least one target failed in a way a redelivery could fix.
  retryable: boolean;
};

const DISPATCH_PERMISSIONS = { actions: "write", metadata: "read" } as const;
const READ_RUN_PERMISSIONS = { actions: "read", metadata: "read" } as const;
const CHECK_PERMISSIONS = { checks: "write", metadata: "read" } as const;

// A 5xx, a rate limit, or a network failure may pass on retry. A 4xx (no
// such workflow, App not installed, bad inputs) will not until a human fixes
// the setup, so retrying it only adds noise.
function isRetryable(error: unknown): boolean {
  if (!(error instanceof GitHubApiError)) return true;
  return error.status >= 500 || error.status === 429;
}

function errorMessage(error: unknown): string {
  if (error instanceof GitHubApiError) {
    if (error.status === 404) return `${error.status} not found: the App is not installed on this repository, or the workflow file does not exist`;
    if (error.status === 422) return `${error.status} ${error.githubMessage || "rejected"} (does the workflow declare on.workflow_dispatch with a lockstep_event input?)`;
    return `${error.status} ${error.githubMessage}`.trim();
  }
  return error instanceof Error ? error.name : "unknown error";
}

function recordToState(record: TargetRecord): TargetState {
  if (record.outcome === "error") return { repo: record.repo, workflow: record.workflow, state: "error", message: record.message };
  if (record.runId === null) return { repo: record.repo, workflow: record.workflow, state: "untracked", htmlUrl: record.htmlUrl };
  return { repo: record.repo, workflow: record.workflow, state: "run", runId: record.runId, status: "queued", conclusion: null, htmlUrl: record.htmlUrl };
}

async function ensureCheckRun(plan: DispatchPlan, deps: DispatcherDeps): Promise<number | null> {
  if (plan.check === null) return null;
  const existing = await deps.store.getCheckRunId(plan.dispatchId);
  if (existing !== null) return existing;
  try {
    const token = await deps.tokens.token({ installationId: plan.installationId, repositories: [plan.check.repo], permissions: CHECK_PERMISSIONS });
    const created = await deps.github.createCheckRun(token, plan.check.repo, {
      name: deps.checkName,
      headSha: plan.check.headSha,
      externalId: plan.dispatchId,
      status: "in_progress",
      output: { title: `Dispatching ${plan.targets.length} Lockstep workflow${plan.targets.length === 1 ? "" : "s"}`, summary: "Starting workflows in your repositories." },
    });
    try {
      await deps.store.putCheckRunId(plan.dispatchId, created.id);
    } catch {
      deps.logger.log("error", "check run created but its id was not stored", { dispatchId: plan.dispatchId, repo: plan.check.repo });
    }
    return created.id;
  } catch (error) {
    // Reporting is secondary to dispatching. Without a check the customer
    // still gets the runs; the log says why the check is missing.
    deps.logger.log("warn", "could not create check run", { dispatchId: plan.dispatchId, repo: plan.check.repo, detail: errorMessage(error) });
    return null;
  }
}

async function dispatchTarget(plan: DispatchPlan, target: PlannedTarget, deps: DispatcherDeps): Promise<TargetRecord> {
  const previous = await deps.store.getTargetDispatch(plan.dispatchId, target.repo, target.workflow);
  if (previous !== null && previous.outcome === "dispatched") {
    deps.logger.log("info", "target already dispatched for this event; skipping", { dispatchId: plan.dispatchId, repo: target.repo, workflow: target.workflow });
    return previous;
  }
  let result;
  try {
    const token = await deps.tokens.token({ installationId: plan.installationId, repositories: [target.repo], permissions: DISPATCH_PERMISSIONS });
    const ref = target.ref ?? (await deps.github.getDefaultBranch(token, target.repo));
    result = await deps.github.dispatchWorkflow(token, target.repo, target.workflow, ref, encodeDispatchInputs(eventForTarget(plan, target)));
  } catch (error) {
    const message = errorMessage(error);
    deps.logger.log("warn", "dispatch failed", { dispatchId: plan.dispatchId, repo: target.repo, workflow: target.workflow, detail: message });
    return { repo: target.repo, workflow: target.workflow, outcome: "error", message, retryable: isRetryable(error) };
  }

  const record: TargetRecord = { repo: target.repo, workflow: target.workflow, outcome: "dispatched", runId: result.runId, htmlUrl: result.htmlUrl };
  deps.logger.log("info", "workflow dispatched", {
    dispatchId: plan.dispatchId,
    repo: target.repo,
    workflow: target.workflow,
    ...(result.runId === null ? {} : { runId: result.runId }),
  });
  try {
    await deps.store.putTargetDispatch(plan.dispatchId, record);
    if (result.runId !== null) await deps.store.indexRun(target.repo, result.runId, plan.dispatchId);
  } catch {
    deps.logger.log("error", "workflow started but its bookkeeping was not stored; the check may stay stale", {
      dispatchId: plan.dispatchId,
      repo: target.repo,
      workflow: target.workflow,
    });
  }
  return record;
}

export async function executePlan(plan: DispatchPlan, deps: DispatcherDeps): Promise<DispatchOutcome> {
  const checkRunId = await ensureCheckRun(plan, deps);
  const targets = await Promise.all(plan.targets.map((target) => dispatchTarget(plan, target, deps)));

  const record: DispatchRecord = {
    v: 1,
    dispatchId: plan.dispatchId,
    installationId: plan.installationId,
    trigger: plan.trigger,
    check: plan.check === null ? null : { ...plan.check, checkRunId },
    targets,
    createdAt: deps.nowSeconds(),
  };
  try {
    await deps.store.putDispatch(record);
  } catch {
    deps.logger.log("error", "dispatch record was not stored; completion events will not update the check", { dispatchId: plan.dispatchId });
  }

  let combined: Combined | null = null;
  if (plan.check !== null && checkRunId !== null) {
    const states = targets.map(recordToState);
    combined = combine(states);
    await writeCheck(deps, plan.installationId, plan.check.repo, checkRunId, plan.trigger, states, combined);
  }
  const failed = targets.filter((target) => target.outcome === "error").length;
  deps.logger.log(failed > 0 ? "warn" : "info", "dispatch finished", { dispatchId: plan.dispatchId, trigger: plan.trigger, count: targets.length - failed, ...(failed > 0 ? { detail: `${failed} failed` } : {}) });
  const retryable = targets.some((target) => target.outcome === "error" && target.retryable);
  return { dispatchId: plan.dispatchId, checkRunId, targets, combined, retryable };
}

async function writeCheck(
  deps: DispatcherDeps,
  installationId: number,
  repo: string,
  checkRunId: number,
  trigger: string,
  states: TargetState[],
  combined: Combined,
): Promise<boolean> {
  try {
    const token = await deps.tokens.token({ installationId, repositories: [repo], permissions: CHECK_PERMISSIONS });
    await deps.github.updateCheckRun(token, repo, checkRunId, {
      status: combined.status,
      ...(combined.status === "completed" ? { conclusion: combined.conclusion } : {}),
      output: renderCheckOutput(trigger, states, combined),
    });
    return true;
  } catch (error) {
    deps.logger.log("warn", "could not update check run", { repo, detail: errorMessage(error) });
    return false;
  }
}

async function readState(record: TargetRecord, installationId: number, deps: DispatcherDeps): Promise<TargetState> {
  const base = recordToState(record);
  if (base.state !== "run") return base;
  try {
    const token = await deps.tokens.token({ installationId, repositories: [record.repo], permissions: READ_RUN_PERMISSIONS });
    const run = await deps.github.getWorkflowRun(token, record.repo, base.runId);
    return { ...base, status: run.status, conclusion: run.conclusion, htmlUrl: run.htmlUrl ?? base.htmlUrl };
  } catch (error) {
    // Unknown is pending, never green. The next completion event reads again.
    deps.logger.log("warn", "could not read workflow run", { repo: record.repo, runId: base.runId, detail: errorMessage(error) });
    return { ...base, status: "unknown" };
  }
}

export type RefreshOutcome = { kind: "not_ours" } | { kind: "no_check"; dispatchId: string } | { kind: "refreshed"; dispatchId: string; combined: Combined; written: boolean };

// A dispatched run finished. Read every run of the dispatch from GitHub and
// write the combined check, but only once all of them are done. Writing an
// in-progress state from here could race a sibling event that already wrote
// the final state and move the check backwards; skipping it cannot.
export async function refreshForRun(installationId: number, repo: string, runId: number, deps: DispatcherDeps): Promise<RefreshOutcome> {
  const dispatchId = await deps.store.dispatchForRun(repo, runId);
  if (dispatchId === null) return { kind: "not_ours" };
  const record = await deps.store.getDispatch(dispatchId);
  if (record === null || record.installationId !== installationId) return { kind: "not_ours" };
  if (record.check === null) {
    deps.logger.log("info", "dispatched run finished; no check for this trigger", { dispatchId, repo, runId, trigger: record.trigger });
    return { kind: "no_check", dispatchId };
  }
  const checkRunId = record.check.checkRunId ?? (await deps.store.getCheckRunId(dispatchId));
  const states = await Promise.all(record.targets.map((target) => readState(target, installationId, deps)));
  const combined = combine(states);
  let written = false;
  if (combined.status === "completed" && checkRunId !== null) {
    written = await writeCheck(deps, installationId, record.check.repo, checkRunId, record.trigger, states, combined);
  }
  deps.logger.log("info", "combined status computed", { dispatchId, repo: record.check.repo, detail: combined.status === "completed" ? combined.conclusion : `${combined.done}/${combined.total}` });
  return { kind: "refreshed", dispatchId, combined, written };
}
