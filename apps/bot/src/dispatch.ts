// Executes a dispatch plan against GitHub and keeps the combined check run
// current. The only external actions are: create or complete one check run
// on the spec repository, and start workflow_dispatch runs in the configured
// repositories. The App never clones, reads, or writes repository content.
//
// Order matters, because a dispatched run can finish (and its workflow_run
// webhook arrive) before this function returns:
//
//   1. create the check run (in progress, listing the planned targets)
//   2. write the dispatch record (planned targets only) BEFORE dispatching,
//      so a completion event can always find it
//   3. dispatch each target and write its outcome record (run id or error)
//   4. settle: read every target's outcome record and its run state from
//      GitHub, and complete the check only when every target is done
//
// Settle runs at the end of this function and on every completed run, reads
// GitHub as the authority, and only ever writes a final state. Whichever of
// them sees the last run finish writes the result; the others write nothing,
// so an in-progress state can never overwrite a final one.
//
// If step 1 fails (GitHub 5xx, a timeout, a rate limit), the runs still start
// and the check is created by whichever settle writes the final state. It
// first looks for a check run with this dispatch's external id on the commit,
// so a create whose response was lost is completed, not duplicated. A missing
// check never becomes a silent drop: the commit gets its one result when the
// last run finishes, and the delivery is released so a redelivery can open
// the in-progress check sooner.
//
// Idempotency: the dispatch id is derived from the event (spec SHA, pull
// request number and head SHA, release id, or cron tick). A retry of the same
// dispatch skips targets whose outcome record says dispatched, so a
// redelivery after a partial failure never starts a workflow twice. After a
// workflow has started, a failure to write its bookkeeping is logged and
// swallowed: a lost record costs a stale check, while re-raising would let a
// redelivery start the run again.
//
// Retries: a GitHub 5xx on the calls that start a target (token, default
// branch, dispatch) is retried inline, twice at most, within the first few
// seconds, so one blip does not paint the commit red. A 5xx is GitHub saying
// it did not do the work. A dispatch request that got no answer at all (a
// timeout, a dropped connection) is different: the workflow may have
// started, so it is recorded as unknown and never sent again, inline or on a
// redelivery. A missed run can be started by hand; a doubled release or sync
// job may not be undoable.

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
  // Waits between inline retries. Tests pass one that records and returns.
  sleep: (ms: number) => Promise<void>;
};

export type DispatchOutcome = {
  dispatchId: string;
  checkRunId: number | null;
  targets: TargetRecord[];
  combined: Combined | null;
  // True when at least one target failed in a way that may pass on a plain
  // retry (a 5xx that outlasted the inline retries, a rate limit).
  retryable: boolean;
  // True when the caller should release the delivery claim: something did
  // not finish (a target that did not start for any reason, a check that
  // could not be written) and a redelivery cannot start anything twice,
  // because dispatched and possibly started targets are skipped. A target
  // that failed on its setup (a 404) needs a human fix first, then a
  // redelivery by the App owner or a new commit.
  redeliverable: boolean;
};

const DISPATCH_PERMISSIONS = { actions: "write", metadata: "read" } as const;
const READ_RUN_PERMISSIONS = { actions: "read", metadata: "read" } as const;
const CHECK_PERMISSIONS = { checks: "write", metadata: "read" } as const;

// A 5xx, a rate limit, or a network failure may pass on retry. A 4xx (no
// such workflow, App not installed, bad inputs) will not until a human fixes
// the setup, so retrying it only adds noise.
function isRetryable(error: unknown): boolean {
  if (!(error instanceof GitHubApiError)) return true;
  return error.status >= 500 || error.rateLimited;
}

function errorMessage(error: unknown): string {
  if (error instanceof GitHubApiError) {
    if (error.status === 404) return `${error.status} not found: the App is not installed on this repository, or the workflow file does not exist`;
    if (error.status === 422) return `${error.status} ${error.githubMessage || "rejected"} (does the workflow declare on.workflow_dispatch with a lockstep_event input?)`;
    return `${error.status} ${error.githubMessage}`.trim();
  }
  return error instanceof Error ? error.name : "unknown error";
}

export const RETRY_DELAYS_MS = [500, 1500] as const;
// No retry starts after this long since the target's first call, so retries
// cannot stretch a target far into the Workers 30 second waitUntil budget.
const RETRY_WINDOW_MS = 3_000;

// Runs `call`, retrying it after a GitHub 5xx answer while the window allows.
// Anything else (a 4xx, a rate limit, a timeout, a network error) is thrown
// at once: a 4xx will not pass on retry, a rate limit lasts longer than this
// window, and a call with no answer may have done its work.
async function withRetry<T>(deps: DispatcherDeps, startedAt: number, call: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await call();
    } catch (error) {
      const delay = RETRY_DELAYS_MS[attempt];
      const serverError = error instanceof GitHubApiError && error.status >= 500;
      if (!serverError || delay === undefined || Date.now() - startedAt + delay > RETRY_WINDOW_MS) throw error;
      await deps.sleep(delay);
    }
  }
}

function plannedState(planned: { repo: string; workflow: string }): TargetState {
  return { repo: planned.repo, workflow: planned.workflow, state: "dispatching" };
}

type CheckAttempt = { id: number | null; retryable: boolean };

function storeCheckRunId(deps: DispatcherDeps, dispatchId: string, repo: string, id: number): Promise<void> {
  return deps.store.putCheckRunId(dispatchId, id).catch(() => {
    // The next final write finds the check by its external id instead.
    deps.logger.log("error", "check run created but its id was not stored", { dispatchId, repo });
  });
}

async function ensureCheckRun(plan: DispatchPlan, deps: DispatcherDeps): Promise<CheckAttempt> {
  if (plan.check === null) return { id: null, retryable: false };
  const existing = await deps.store.getCheckRunId(plan.dispatchId);
  if (existing !== null) return { id: existing, retryable: false };
  try {
    const token = await deps.tokens.token({ installationId: plan.installationId, repositories: [plan.check.repo], permissions: CHECK_PERMISSIONS });
    const states = plan.targets.map(plannedState);
    const created = await deps.github.createCheckRun(token, plan.check.repo, {
      name: deps.checkName,
      headSha: plan.check.headSha,
      externalId: plan.dispatchId,
      status: "in_progress",
      output: renderCheckOutput(plan.trigger, states, combine(states)),
    });
    await storeCheckRunId(deps, plan.dispatchId, plan.check.repo, created.id);
    return { id: created.id, retryable: false };
  } catch (error) {
    // Dispatching goes ahead without it. The final settle creates the check
    // (see the header), and a retryable failure releases the delivery.
    deps.logger.log("warn", "could not create check run; it will be created with the final result", {
      dispatchId: plan.dispatchId,
      repo: plan.check.repo,
      detail: errorMessage(error),
    });
    return { id: null, retryable: isRetryable(error) };
  }
}

type TargetResult = { record: TargetRecord; bookkeepingLost: boolean };

async function dispatchTarget(plan: DispatchPlan, target: PlannedTarget, deps: DispatcherDeps): Promise<TargetResult> {
  const previous = await deps.store.getTargetDispatch(plan.dispatchId, target.repo, target.workflow);
  if (previous !== null && previous.outcome !== "error") {
    deps.logger.log("info", previous.outcome === "dispatched" ? "target already dispatched for this event; skipping" : "target may already have started for this event; not sending it again", {
      dispatchId: plan.dispatchId,
      repo: target.repo,
      workflow: target.workflow,
    });
    return { record: previous, bookkeepingLost: false };
  }
  let record: TargetRecord;
  const startedAt = Date.now();
  let sent = false;
  try {
    const token = await withRetry(deps, startedAt, () =>
      deps.tokens.token({ installationId: plan.installationId, repositories: [target.repo], permissions: DISPATCH_PERMISSIONS }),
    );
    const ref = target.ref ?? (await withRetry(deps, startedAt, () => deps.github.getDefaultBranch(token, target.repo)));
    const inputs = encodeDispatchInputs(eventForTarget(plan, target));
    const result = await withRetry(deps, startedAt, () => {
      sent = true;
      return deps.github.dispatchWorkflow(token, target.repo, target.workflow, ref, inputs);
    });
    record = { repo: target.repo, workflow: target.workflow, outcome: "dispatched", runId: result.runId, htmlUrl: result.htmlUrl };
    deps.logger.log("info", "workflow dispatched", {
      dispatchId: plan.dispatchId,
      repo: target.repo,
      workflow: target.workflow,
      ...(result.runId === null ? {} : { runId: result.runId }),
    });
  } catch (error) {
    const message = errorMessage(error);
    // GitHub answered: it did not start the run. No answer to the dispatch
    // request itself: it may have.
    const unanswered = sent && !(error instanceof GitHubApiError);
    deps.logger.log(unanswered ? "error" : "warn", unanswered ? "dispatch request got no answer; the workflow may have started, so it will not be sent again" : "dispatch failed", {
      dispatchId: plan.dispatchId,
      repo: target.repo,
      workflow: target.workflow,
      detail: message,
    });
    record = unanswered
      ? { repo: target.repo, workflow: target.workflow, outcome: "unknown", message }
      : { repo: target.repo, workflow: target.workflow, outcome: "error", message, retryable: isRetryable(error) };
  }

  // Error and unknown outcomes are stored too, so settle can tell "failed"
  // from "still starting". A retry overwrites an error record; it never
  // overwrites a dispatched or unknown one (checked above).
  try {
    await deps.store.putTargetDispatch(plan.dispatchId, record);
    if (record.outcome === "dispatched" && record.runId !== null) await deps.store.indexRun(target.repo, record.runId, plan.dispatchId);
  } catch {
    deps.logger.log("error", "target outcome was not stored; the check may stay in progress", {
      dispatchId: plan.dispatchId,
      repo: target.repo,
      workflow: target.workflow,
    });
    // A started (or possibly started) workflow whose record is lost would be
    // started again by a retry. Report it so the caller keeps the delivery
    // claimed.
    return { record, bookkeepingLost: record.outcome !== "error" };
  }
  return { record, bookkeepingLost: false };
}

export async function executePlan(plan: DispatchPlan, deps: DispatcherDeps): Promise<DispatchOutcome> {
  const check = await ensureCheckRun(plan, deps);
  let checkRunId = check.id;
  const record: DispatchRecord = {
    v: 1,
    dispatchId: plan.dispatchId,
    installationId: plan.installationId,
    trigger: plan.trigger,
    check: plan.check === null ? null : { ...plan.check, checkRunId },
    targets: plan.targets.map((target) => ({ repo: target.repo, workflow: target.workflow })),
    createdAt: deps.nowSeconds(),
  };
  try {
    await deps.store.putDispatch(record);
  } catch {
    deps.logger.log("error", "dispatch record was not stored; completion events will not update the check", { dispatchId: plan.dispatchId });
  }

  const results = await Promise.all(plan.targets.map((target) => dispatchTarget(plan, target, deps)));
  const targets = results.map((result) => result.record);
  const bookkeepingLost = results.some((result) => result.bookkeepingLost);

  let combined: Combined | null = null;
  let checkMissing = false;
  let settleFailed = false;
  if (record.check !== null) {
    const settled = await settle(record, checkRunId, deps, { targets, permissions: DISPATCH_PERMISSIONS });
    combined = settled.combined;
    checkRunId = settled.checkRunId;
    checkMissing = checkRunId === null;
    // A failed run read or final check write. If every run has finished, no
    // completion event will come to settle again, so only a redelivery can.
    settleFailed = settled.retryable;
  }
  const failed = targets.filter((target) => target.outcome !== "dispatched").length;
  deps.logger.log(failed > 0 ? "warn" : "info", "dispatch finished", {
    dispatchId: plan.dispatchId,
    trigger: plan.trigger,
    count: targets.length - failed,
    ...(failed > 0 ? { detail: `${failed} failed` } : {}),
  });
  // Retry only when it cannot start anything twice: a lost record for a
  // started workflow outranks every failure elsewhere. A missed run is
  // recoverable by hand; a double run of a release or sync job may not be.
  const retryable = !bookkeepingLost && (targets.some((target) => target.outcome === "error" && target.retryable) || (checkMissing && check.retryable));
  const redeliverable = !bookkeepingLost && (retryable || targets.some((target) => target.outcome === "error") || settleFailed);
  if (bookkeepingLost) deps.logger.log("error", "not offering a retry: a started workflow has no stored record", { dispatchId: plan.dispatchId });
  return { dispatchId: plan.dispatchId, checkRunId, targets, combined, retryable, redeliverable };
}

type FinalCheck = {
  installationId: number;
  dispatchId: string;
  check: { repo: string; headSha: string };
  trigger: string;
  states: TargetState[];
  combined: Extract<Combined, { status: "completed" }>;
};

// Writes the final state. With no known check run id (the create failed or its
// id was not stored), it adopts the check run that carries this dispatch's
// external id on the commit, if there is one, or creates it already completed.
// Returns the check run id written, or null when the write failed.
async function writeFinalCheck(deps: DispatcherDeps, checkRunId: number | null, final: FinalCheck): Promise<number | null> {
  const { repo, headSha } = final.check;
  const output = renderCheckOutput(final.trigger, final.states, final.combined);
  try {
    const token = await deps.tokens.token({ installationId: final.installationId, repositories: [repo], permissions: CHECK_PERMISSIONS });
    const id = checkRunId ?? (await deps.github.findCheckRun(token, repo, headSha, deps.checkName, final.dispatchId));
    if (id !== null) {
      await deps.github.updateCheckRun(token, repo, id, { status: "completed", conclusion: final.combined.conclusion, output });
      if (checkRunId === null) await storeCheckRunId(deps, final.dispatchId, repo, id);
      return id;
    }
    const created = await deps.github.createCheckRun(token, repo, {
      name: deps.checkName,
      headSha,
      externalId: final.dispatchId,
      status: "completed",
      conclusion: final.combined.conclusion,
      output,
    });
    deps.logger.log("info", "check run created with the final result", { dispatchId: final.dispatchId, repo });
    await storeCheckRunId(deps, final.dispatchId, repo, created.id);
    return created.id;
  } catch (error) {
    deps.logger.log("warn", checkRunId === null ? "could not create check run" : "could not update check run", { dispatchId: final.dispatchId, repo, detail: errorMessage(error) });
    return null;
  }
}

type ReadResult = { state: TargetState; attempt: number | null; failed: boolean };

function fingerprint(results: ReadResult[]): string {
  return JSON.stringify(results.map(({ state, attempt }) => [state.state, "status" in state ? state.status : null, "conclusion" in state ? state.conclusion : null, attempt]));
}

type Permissions = typeof DISPATCH_PERMISSIONS | typeof READ_RUN_PERMISSIONS;

// `permissions` is the token to read with. Right after dispatching it is the
// dispatch token, which is already cached and covers the read, so the read
// costs no extra mint (every call counts against the Workers subrequest
// budget). On a completion event it is a read-only token.
async function readState(record: TargetRecord, installationId: number, deps: DispatcherDeps, permissions: Permissions): Promise<ReadResult> {
  if (record.outcome === "error") return { state: { repo: record.repo, workflow: record.workflow, state: "error", message: record.message }, attempt: null, failed: false };
  if (record.outcome === "unknown") return { state: { repo: record.repo, workflow: record.workflow, state: "unknown", message: record.message }, attempt: null, failed: false };
  if (record.runId === null) return { state: { repo: record.repo, workflow: record.workflow, state: "untracked", htmlUrl: record.htmlUrl }, attempt: null, failed: false };
  const base = { repo: record.repo, workflow: record.workflow, state: "run" as const, runId: record.runId, htmlUrl: record.htmlUrl };
  try {
    const token = await deps.tokens.token({ installationId, repositories: [record.repo], permissions });
    const run = await deps.github.getWorkflowRun(token, record.repo, record.runId);
    return { state: { ...base, status: run.status, conclusion: run.conclusion, htmlUrl: run.htmlUrl ?? base.htmlUrl }, attempt: run.runAttempt, failed: false };
  } catch (error) {
    // Unknown is pending, never green. The caller offers a retry.
    deps.logger.log("warn", "could not read workflow run", { repo: record.repo, runId: record.runId, detail: errorMessage(error) });
    return { state: { ...base, status: "unknown", conclusion: null }, attempt: null, failed: true };
  }
}

// Reads every target's outcome and run state and completes the check if, and
// only if, every target is done. `known` passes the outcomes and the token
// permissions executePlan already holds, so it re-reads nothing it just wrote
// and mints no read token. Returns the check run id, which is new when this
// call had to create the check.
async function settle(
  record: DispatchRecord,
  checkRunId: number | null,
  deps: DispatcherDeps,
  known?: { targets: TargetRecord[]; permissions: Permissions },
): Promise<{ combined: Combined; written: boolean; retryable: boolean; checkRunId: number | null }> {
  const permissions = known?.permissions ?? READ_RUN_PERMISSIONS;
  const outcomes = await Promise.all(
    record.targets.map(async (planned, index) => known?.targets[index] ?? (await deps.store.getTargetDispatch(record.dispatchId, planned.repo, planned.workflow))),
  );
  const readAll = () =>
    Promise.all(
      outcomes.map((outcome, index) =>
        outcome === null
          ? Promise.resolve({ state: plannedState(record.targets[index] as { repo: string; workflow: string }), attempt: null, failed: false })
          : readState(outcome, record.installationId, deps, permissions),
      ),
    );
  const first = await readAll();
  const states = first.map((result) => result.state);
  const combined = combine(states);
  // On a completion, a missing outcome record is either a target still being
  // dispatched or a stale KV miss. If it is a miss on the last completion, no
  // later event would settle the check, so offer a retry: settling twice is
  // harmless, never settling is not.
  let failed = first.some((result) => result.failed) || (known === undefined && outcomes.some((outcome) => outcome === null));
  let written = false;
  let id = checkRunId;
  if (combined.status === "completed" && record.check !== null) {
    // Read once more right before writing. If any run moved (a re-run
    // started, a new attempt finished) between the two reads, a newer event
    // owns the result and this one writes nothing. This narrows, but cannot
    // close, the window in which an older result lands after a newer one:
    // GitHub has no conditional update for check runs.
    const second = await readAll();
    failed ||= second.some((result) => result.failed);
    if (fingerprint(first) === fingerprint(second)) {
      const check = { repo: record.check.repo, headSha: record.check.headSha };
      const wrote = await writeFinalCheck(deps, id, { installationId: record.installationId, dispatchId: record.dispatchId, check, trigger: record.trigger, states, combined });
      written = wrote !== null;
      id = wrote ?? id;
      failed ||= !written;
    } else {
      deps.logger.log("info", "runs changed while settling; leaving the check to the newer event", { dispatchId: record.dispatchId });
    }
  }
  return { combined, written, retryable: failed, checkRunId: id };
}

export type RefreshOutcome =
  | { kind: "not_ours" }
  | { kind: "no_check"; dispatchId: string }
  // retryable: a GitHub read or the check write failed, so the caller should
  // release the delivery claim and let a redelivery settle again.
  | { kind: "refreshed"; dispatchId: string; combined: Combined; written: boolean; retryable: boolean };

// A dispatched run finished: settle its dispatch.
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
  const { combined, written, retryable } = await settle(record, checkRunId, deps);
  deps.logger.log("info", "combined status computed", {
    dispatchId,
    repo: record.check.repo,
    detail: combined.status === "completed" ? combined.conclusion : `${combined.done}/${combined.total}`,
  });
  return { kind: "refreshed", dispatchId, combined, written, retryable };
}
