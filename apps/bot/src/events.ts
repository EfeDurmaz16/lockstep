// Narrow webhook payloads to the few fields the App routes on. A payload that
// is missing one of them, or carries a wrong type, is a 400: the App does not
// guess. Everything here runs after the signature check, so the values come
// from GitHub, but some of them (branch names, tag names, file paths) are
// chosen by people with write access to the repository and end up as
// workflow inputs. Those are checked against conservative patterns in
// route.ts before anything is dispatched.

import { isRepoFullName } from "./config.js";

export type RepoRef = {
  id: number;
  fullName: string;
  defaultBranch: string;
  ownerLogin: string;
};

type Installed = { installationId: number | null };

export type PushEvent = Installed & {
  kind: "push";
  repo: RepoRef;
  ref: string;
  before: string;
  after: string;
  deleted: boolean;
  // Paths touched by the pushed commits, or null when the payload cannot tell:
  // GitHub lists at most 2048 commits per push, and the commits of a force
  // push, a new branch, or an empty list do not show what the ref change did
  // to the tree (a rewind can roll the spec back while listing nothing).
  changedPaths: string[] | null;
  occurredAt: number | null;
};

export type PullRequestEvent = Installed & {
  kind: "pull_request";
  repo: RepoRef;
  action: string;
  number: number;
  headSha: string;
  headRepo: string | null; // null when the fork was deleted
  baseRef: string;
  baseSha: string;
  occurredAt: number | null;
};

export type ReleaseEvent = Installed & {
  kind: "release";
  repo: RepoRef;
  action: string;
  releaseId: number;
  tag: string;
  draft: boolean;
  prerelease: boolean;
  occurredAt: number | null;
};

export type WorkflowRunEvent = Installed & {
  kind: "workflow_run";
  repo: RepoRef;
  action: string;
  runId: number;
  triggeredBy: string; // workflow_run.event, e.g. "workflow_dispatch"
  occurredAt: number | null;
};

export type InstallationEvent = {
  kind: "installation";
  action: string;
  installationId: number;
  account: string;
};

export type PingEvent = { kind: "ping" };

export type UnsupportedEvent = { kind: "unsupported"; name: string };

export type WebhookEvent =
  | PushEvent
  | PullRequestEvent
  | ReleaseEvent
  | WorkflowRunEvent
  | InstallationEvent
  | PingEvent
  | UnsupportedEvent;

export type ParseResult = { ok: true; event: WebhookEvent } | { ok: false; reason: string };

export const MAX_LISTED_COMMITS = 2048;

const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

export function isSha(value: string): boolean {
  return SHA.test(value);
}

type Obj = Record<string, unknown>;

class PayloadError extends Error {}

function obj(value: unknown, where: string): Obj {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new PayloadError(`${where} is not an object`);
  return value as Obj;
}

function str(value: unknown, where: string): string {
  if (typeof value !== "string") throw new PayloadError(`${where} is not a string`);
  return value;
}

function int(value: unknown, where: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new PayloadError(`${where} is not an integer`);
  return value;
}

function bool(value: unknown, where: string): boolean {
  if (typeof value !== "boolean") throw new PayloadError(`${where} is not a boolean`);
  return value;
}

function sha(value: unknown, where: string): string {
  const text = str(value, where);
  if (!isSha(text)) throw new PayloadError(`${where} is not a commit SHA`);
  return text;
}

// ISO 8601 string or epoch seconds (push payloads use epoch seconds for
// repository.pushed_at). Returns null when absent so the caller decides.
export function timestamp(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.floor(value);
  if (typeof value === "string") {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return Math.floor(ms / 1000);
  }
  return null;
}

function repoRef(value: unknown): RepoRef {
  const repo = obj(value, "repository");
  const fullName = str(repo.full_name, "repository.full_name");
  if (!isRepoFullName(fullName)) throw new PayloadError("repository.full_name is not owner/name");
  const owner = obj(repo.owner, "repository.owner");
  return {
    id: int(repo.id, "repository.id"),
    fullName,
    defaultBranch: str(repo.default_branch, "repository.default_branch"),
    ownerLogin: str(owner.login, "repository.owner.login"),
  };
}

function installationId(payload: Obj): number | null {
  if (payload.installation === undefined || payload.installation === null) return null;
  return int(obj(payload.installation, "installation").id, "installation.id");
}

function changedPaths(payload: Obj, before: string, after: string): string[] | null {
  if (!Array.isArray(payload.commits)) return null;
  if (payload.commits.length >= MAX_LISTED_COMMITS) return null;
  if (payload.forced === true || payload.created === true) return null;
  if (payload.commits.length === 0 && before !== after) return null;
  const paths = new Set<string>();
  for (const [index, raw] of payload.commits.entries()) {
    const commit = obj(raw, `commits[${index}]`);
    for (const key of ["added", "modified", "removed"] as const) {
      const list = commit[key];
      if (list === undefined) continue;
      if (!Array.isArray(list)) throw new PayloadError(`commits[${index}].${key} is not a list`);
      for (const path of list) paths.add(str(path, `commits[${index}].${key}[]`));
    }
  }
  return [...paths].sort();
}

function parsePush(payload: Obj): PushEvent {
  const repository = obj(payload.repository, "repository");
  const headCommit = payload.head_commit === null || payload.head_commit === undefined ? null : obj(payload.head_commit, "head_commit");
  const before = sha(payload.before, "before");
  const after = sha(payload.after, "after");
  return {
    kind: "push",
    installationId: installationId(payload),
    repo: repoRef(payload.repository),
    ref: str(payload.ref, "ref"),
    before,
    after,
    deleted: bool(payload.deleted, "deleted"),
    changedPaths: changedPaths(payload, before, after),
    occurredAt: timestamp(repository.pushed_at) ?? timestamp(headCommit?.timestamp),
  };
}

function parsePullRequest(payload: Obj): PullRequestEvent {
  const pr = obj(payload.pull_request, "pull_request");
  const head = obj(pr.head, "pull_request.head");
  const base = obj(pr.base, "pull_request.base");
  const headRepo = head.repo === null || head.repo === undefined ? null : str(obj(head.repo, "pull_request.head.repo").full_name, "pull_request.head.repo.full_name");
  return {
    kind: "pull_request",
    installationId: installationId(payload),
    repo: repoRef(payload.repository),
    action: str(payload.action, "action"),
    number: int(pr.number, "pull_request.number"),
    headSha: sha(head.sha, "pull_request.head.sha"),
    headRepo,
    baseRef: str(base.ref, "pull_request.base.ref"),
    baseSha: sha(base.sha, "pull_request.base.sha"),
    occurredAt: timestamp(pr.updated_at),
  };
}

function parseRelease(payload: Obj): ReleaseEvent {
  const release = obj(payload.release, "release");
  return {
    kind: "release",
    installationId: installationId(payload),
    repo: repoRef(payload.repository),
    action: str(payload.action, "action"),
    releaseId: int(release.id, "release.id"),
    tag: str(release.tag_name, "release.tag_name"),
    draft: bool(release.draft, "release.draft"),
    prerelease: bool(release.prerelease, "release.prerelease"),
    occurredAt: timestamp(release.published_at) ?? timestamp(release.created_at),
  };
}

function parseWorkflowRun(payload: Obj): WorkflowRunEvent {
  const run = obj(payload.workflow_run, "workflow_run");
  return {
    kind: "workflow_run",
    installationId: installationId(payload),
    repo: repoRef(payload.repository),
    action: str(payload.action, "action"),
    runId: int(run.id, "workflow_run.id"),
    triggeredBy: str(run.event, "workflow_run.event"),
    occurredAt: timestamp(run.updated_at),
  };
}

function parseInstallation(payload: Obj): InstallationEvent {
  const installation = obj(payload.installation, "installation");
  return {
    kind: "installation",
    action: str(payload.action, "action"),
    installationId: int(installation.id, "installation.id"),
    account: str(obj(installation.account, "installation.account").login, "installation.account.login"),
  };
}

export function parseWebhook(eventName: string, payload: unknown): ParseResult {
  try {
    const body = obj(payload, "payload");
    switch (eventName) {
      case "ping":
        return { ok: true, event: { kind: "ping" } };
      case "push":
        return { ok: true, event: parsePush(body) };
      case "pull_request":
        return { ok: true, event: parsePullRequest(body) };
      case "release":
        return { ok: true, event: parseRelease(body) };
      case "workflow_run":
        return { ok: true, event: parseWorkflowRun(body) };
      case "installation":
        return { ok: true, event: parseInstallation(body) };
      default:
        return { ok: true, event: { kind: "unsupported", name: eventName } };
    }
  } catch (error) {
    if (error instanceof PayloadError) return { ok: false, reason: error.message };
    throw error;
  }
}
