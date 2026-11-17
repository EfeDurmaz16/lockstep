// Pure routing: a verified, parsed webhook event plus the installation config
// in, one decision out. No I/O, so every rule here is unit tested directly.
//
// The mapping is fixed and small on purpose:
//
//   push to the spec branch that touches a spec path  -> every SDK and docs repo workflow, combined check on the spec commit
//   pull request against the spec branch              -> the spec repo pull request workflow, combined check on the head commit
//   release published in an SDK repo                  -> the spec repo fleet workflow
//   schedule (cron)                                   -> the spec repo fleet workflow
//   workflow_run completed for a dispatched run        -> recompute the combined check
//
// Deny by default: an event without an installation, from an installation
// that is not configured or was uninstalled, or from a repository the
// installation config does not name is denied. A known repository with no
// route for the event is ignored, which is not the same as denied.

import {
  type InstallationConfig,
  type InstallationsConfig,
  type RepoRole,
  findInstallation,
  isSafeBranch,
  roleOf,
  sameRepo,
} from "./config.js";
import type { DispatchEventV1, Trigger } from "./contract.js";
import type { PullRequestEvent, PushEvent, ReleaseEvent, WebhookEvent, WorkflowRunEvent } from "./events.js";

export type DenyReason =
  | "missing_installation"
  | "unknown_installation"
  | "uninstalled"
  | "unknown_repository"
  | "fork_pull_request"
  | "unsafe_value";

export type PlannedTarget = { repo: string; role: RepoRole; workflow: string; ref: string | null };

export type DispatchPlan = {
  dispatchId: string;
  installationId: number;
  trigger: Trigger;
  deliveryId: string | null;
  check: { repo: string; headSha: string } | null;
  targets: PlannedTarget[];
  shared: Omit<DispatchEventV1, "target" | "dispatch_id" | "delivery_id" | "trigger" | "v">;
};

export type Decision =
  | { kind: "deny"; reason: DenyReason; detail: string; installationId: number | null; repo: string | null }
  | { kind: "ignore"; reason: string }
  | { kind: "pong" }
  | { kind: "installation"; action: string; installationId: number; account: string }
  | { kind: "dispatch"; plan: DispatchPlan }
  | { kind: "run_completed"; installationId: number; repo: string; runId: number };

export type RouteContext = {
  config: InstallationsConfig;
  deliveryId: string | null;
  isUninstalled: (installationId: number) => boolean;
};

const PULL_REQUEST_ACTIONS = new Set(["opened", "synchronize", "reopened", "ready_for_review"]);
const SAFE_TAG = /^[A-Za-z0-9][A-Za-z0-9._/+-]{0,127}$/;

export function eventForTarget(plan: DispatchPlan, target: PlannedTarget): DispatchEventV1 {
  return {
    v: 1,
    trigger: plan.trigger,
    dispatch_id: plan.dispatchId,
    delivery_id: plan.deliveryId,
    ...plan.shared,
    target: { repo: target.repo, role: target.role, workflow: target.workflow },
  };
}

export function pathTouchesSpec(changed: string, specPath: string): boolean {
  if (specPath.endsWith("/")) return changed.startsWith(specPath);
  return changed === specPath || changed.startsWith(`${specPath}/`);
}

function deny(reason: DenyReason, detail: string, installationId: number | null, repo: string | null): Decision {
  return { kind: "deny", reason, detail, installationId, repo };
}

type Resolved = { ok: true; installation: InstallationConfig; role: RepoRole } | { ok: false; decision: Decision };

function resolve(
  event: PushEvent | PullRequestEvent | ReleaseEvent | WorkflowRunEvent,
  context: RouteContext,
): Resolved {
  const id = event.installationId;
  const repo = event.repo.fullName;
  if (id === null) {
    return { ok: false, decision: deny("missing_installation", "delivery carries no installation; only App webhooks are accepted", null, repo) };
  }
  if (context.isUninstalled(id)) {
    return { ok: false, decision: deny("uninstalled", "installation was removed by the account", id, repo) };
  }
  const installation = findInstallation(context.config, id);
  if (installation === null) {
    return { ok: false, decision: deny("unknown_installation", "installation is not in the operator config", id, repo) };
  }
  const role = roleOf(installation, repo);
  if (role === null) {
    return { ok: false, decision: deny("unknown_repository", "repository is not named in the installation config", id, repo) };
  }
  return { ok: true, installation, role: role.role };
}

function specBranch(installation: InstallationConfig, defaultBranch: string): string {
  return installation.spec.branch ?? defaultBranch;
}

function fanOutTargets(installation: InstallationConfig): PlannedTarget[] {
  return [
    ...installation.sdks.map((target) => ({ repo: target.repo, role: "sdk" as const, workflow: target.workflow, ref: target.ref })),
    ...installation.docs.map((target) => ({ repo: target.repo, role: "docs" as const, workflow: target.workflow, ref: target.ref })),
  ];
}

function routePush(event: PushEvent, context: RouteContext): Decision {
  const resolved = resolve(event, context);
  if (!resolved.ok) return resolved.decision;
  const { installation, role } = resolved;
  if (role !== "spec") return { kind: "ignore", reason: `push to a ${role} repository is not routed` };
  const branch = specBranch(installation, event.repo.defaultBranch);
  if (event.ref !== `refs/heads/${branch}`) return { kind: "ignore", reason: "push is not to the spec branch" };
  if (event.deleted) return { kind: "ignore", reason: "branch deletion" };
  if (!isSafeBranch(branch)) return deny("unsafe_value", "spec branch name fails the safe pattern", installation.installationId, event.repo.fullName);
  const paths = installation.spec.paths;
  if (paths.length > 0 && event.changedPaths !== null) {
    const touched = event.changedPaths.some((changed) => paths.some((path) => pathTouchesSpec(changed, path)));
    if (!touched) return { kind: "ignore", reason: "push does not touch a spec path" };
  }
  const targets = fanOutTargets(installation);
  if (targets.length === 0) return { kind: "ignore", reason: "no sdk or docs repositories configured" };
  return {
    kind: "dispatch",
    plan: {
      dispatchId: `push-${installation.installationId}-${event.after.slice(0, 12)}`,
      installationId: installation.installationId,
      trigger: "spec_push",
      deliveryId: context.deliveryId,
      check: { repo: event.repo.fullName, headSha: event.after },
      targets,
      shared: {
        spec: { repo: event.repo.fullName, sha: event.after, ref: branch, paths },
        pull_request: null,
        release: null,
      },
    },
  };
}

function routePullRequest(event: PullRequestEvent, context: RouteContext): Decision {
  const resolved = resolve(event, context);
  if (!resolved.ok) return resolved.decision;
  const { installation, role } = resolved;
  if (role !== "spec") return { kind: "ignore", reason: `pull request in a ${role} repository is not routed` };
  if (!PULL_REQUEST_ACTIONS.has(event.action)) return { kind: "ignore", reason: `pull_request.${event.action} is not routed` };
  const branch = specBranch(installation, event.repo.defaultBranch);
  if (event.baseRef !== branch) return { kind: "ignore", reason: "pull request does not target the spec branch" };
  if (!isSafeBranch(branch)) return deny("unsafe_value", "spec branch name fails the safe pattern", installation.installationId, event.repo.fullName);
  const fromFork = event.headRepo === null || !sameRepo(event.headRepo, event.repo.fullName);
  if (fromFork && installation.forkPullRequests === "deny") {
    return deny(
      "fork_pull_request",
      "pull request comes from a fork; set forkPullRequests to allow only if the workflow never runs fork code with secrets",
      installation.installationId,
      event.repo.fullName,
    );
  }
  const workflow = installation.workflows.pullRequest;
  if (workflow === null) return { kind: "ignore", reason: "no pull request workflow configured" };
  return {
    kind: "dispatch",
    plan: {
      // The base SHA is part of the id: reopening an unchanged head after the
      // base branch moved is a new comparison and must run again.
      dispatchId: `pr-${installation.installationId}-${event.number}-${event.headSha.slice(0, 12)}-${event.baseSha.slice(0, 12)}`,
      installationId: installation.installationId,
      trigger: "spec_pull_request",
      deliveryId: context.deliveryId,
      check: { repo: event.repo.fullName, headSha: event.headSha },
      // The workflow runs from the spec branch, not from the pull request head:
      // the workflow file a pull request edits is not the one that runs.
      targets: [{ repo: event.repo.fullName, role: "spec", workflow, ref: branch }],
      shared: {
        spec: { repo: event.repo.fullName, sha: event.headSha, ref: branch, paths: installation.spec.paths },
        pull_request: { number: event.number, head_sha: event.headSha, base_sha: event.baseSha, base_ref: event.baseRef, from_fork: fromFork },
        release: null,
      },
    },
  };
}

function routeRelease(event: ReleaseEvent, context: RouteContext): Decision {
  const resolved = resolve(event, context);
  if (!resolved.ok) return resolved.decision;
  const { installation, role } = resolved;
  if (role !== "sdk") return { kind: "ignore", reason: `release in a ${role} repository is not routed` };
  if (event.action !== "published" || event.draft) return { kind: "ignore", reason: `release.${event.action} is not routed` };
  if (!SAFE_TAG.test(event.tag) || event.tag.includes("..")) {
    return deny("unsafe_value", "release tag fails the safe pattern", installation.installationId, event.repo.fullName);
  }
  const workflow = installation.workflows.fleet;
  if (workflow === null) return { kind: "ignore", reason: "no fleet workflow configured" };
  return {
    kind: "dispatch",
    plan: {
      dispatchId: `release-${installation.installationId}-${event.releaseId}`,
      installationId: installation.installationId,
      trigger: "sdk_release",
      deliveryId: context.deliveryId,
      check: null,
      targets: [{ repo: installation.spec.repo, role: "spec", workflow, ref: installation.spec.branch }],
      shared: {
        spec: { repo: installation.spec.repo, sha: null, ref: installation.spec.branch, paths: installation.spec.paths },
        pull_request: null,
        release: { repo: event.repo.fullName, tag: event.tag, id: event.releaseId, prerelease: event.prerelease },
      },
    },
  };
}

function routeWorkflowRun(event: WorkflowRunEvent, context: RouteContext): Decision {
  // Cheap filters first: most workflow_run deliveries are the customer's
  // ordinary CI and never touch storage.
  if (event.action !== "completed") return { kind: "ignore", reason: `workflow_run.${event.action} is not routed` };
  if (event.triggeredBy !== "workflow_dispatch") return { kind: "ignore", reason: "run was not started by workflow_dispatch" };
  const resolved = resolve(event, context);
  if (!resolved.ok) return resolved.decision;
  return { kind: "run_completed", installationId: resolved.installation.installationId, repo: event.repo.fullName, runId: event.runId };
}

export function route(event: WebhookEvent, context: RouteContext): Decision {
  switch (event.kind) {
    case "ping":
      return { kind: "pong" };
    case "installation":
      return { kind: "installation", action: event.action, installationId: event.installationId, account: event.account };
    case "push":
      return routePush(event, context);
    case "pull_request":
      return routePullRequest(event, context);
    case "release":
      return routeRelease(event, context);
    case "workflow_run":
      return routeWorkflowRun(event, context);
    case "unsupported":
      return { kind: "ignore", reason: `event ${event.name} is not routed` };
  }
}

function scheduleStamp(scheduledSeconds: number): string {
  const iso = new Date(scheduledSeconds * 1000).toISOString();
  return iso.slice(0, 16).replace(/[-:T]/g, "");
}

// One fleet run per installation per cron tick. The dispatch id carries the
// tick time to the minute, so a cron retry for the same tick is a no-op.
export function planSchedule(config: InstallationsConfig, scheduledSeconds: number, isUninstalled: (id: number) => boolean): DispatchPlan[] {
  const plans: DispatchPlan[] = [];
  for (const installation of config.installations) {
    if (!installation.schedule || installation.workflows.fleet === null) continue;
    if (isUninstalled(installation.installationId)) continue;
    plans.push({
      dispatchId: `schedule-${installation.installationId}-${scheduleStamp(scheduledSeconds)}`,
      installationId: installation.installationId,
      trigger: "schedule",
      deliveryId: null,
      check: null,
      targets: [{ repo: installation.spec.repo, role: "spec", workflow: installation.workflows.fleet, ref: installation.spec.branch }],
      shared: {
        spec: { repo: installation.spec.repo, sha: null, ref: installation.spec.branch, paths: installation.spec.paths },
        pull_request: null,
        release: null,
      },
    });
  }
  return plans;
}
