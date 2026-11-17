import { existsSync, readFileSync } from "node:fs";
import { DEFAULT_API_URL, parseRepo, type RepoRef } from "./client.js";

/**
 * What a GitHub Actions run tells us about itself. Every field is optional:
 * the same commands run on a laptop, where none of this is set.
 */
export interface ActionsContext {
  /** True when GITHUB_ACTIONS is "true". Annotations and the job summary are only written then. */
  inActions: boolean;
  repo?: RepoRef;
  /** Head commit of the run. For pull_request events this is the PR head, not the merge commit. */
  sha?: string;
  /** Pull request number, when the event is a pull request. */
  pullNumber?: number;
  /** Base branch of the pull request. */
  baseRef?: string;
  /** Base commit of the pull request. */
  baseSha?: string;
  /**
   * On a push event, the commit the branch pointed at before the push. Sync
   * compares the spec against it, so a push lists what it changed. Unset for
   * a new branch, where GitHub sends all zeros.
   */
  beforeSha?: string;
  /** Labels on the pull request at event time. */
  labels: string[];
  /** True when the pull request comes from a fork. The default token is then read-only. */
  fromFork: boolean;
  eventName?: string;
  serverUrl: string;
  apiUrl: string;
  token?: string;
  summaryPath?: string;
  runUrl?: string;
}

interface PullRequestEvent {
  number?: unknown;
  /** Push events only. */
  before?: unknown;
  pull_request?: {
    number?: unknown;
    labels?: unknown;
    head?: { sha?: unknown; repo?: { full_name?: unknown } | null };
    base?: { ref?: unknown; sha?: unknown; repo?: { full_name?: unknown } | null };
  };
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length ? value : undefined;
}

function readEvent(path?: string): PullRequestEvent | undefined {
  if (!path || !existsSync(path)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as PullRequestEvent) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * LOCKSTEP_GITHUB_TOKEN wins over GITHUB_TOKEN. Sync pull requests need a
 * token that can write to other repositories and that triggers workflows,
 * which the default GITHUB_TOKEN cannot do, so the two are kept apart.
 */
export function tokenFrom(env: NodeJS.ProcessEnv): string | undefined {
  return text(env.LOCKSTEP_GITHUB_TOKEN?.trim()) ?? text(env.GITHUB_TOKEN?.trim());
}

/** A push event's `before`, unless it is the all-zero sha GitHub sends for a new branch. */
function pushedFrom(value: unknown): string | undefined {
  const sha = text(value);
  return sha && /^[0-9a-f]{7,64}$/i.test(sha) && !/^0+$/.test(sha) ? sha : undefined;
}

export function readActionsContext(env: NodeJS.ProcessEnv = process.env): ActionsContext {
  const event = readEvent(env.GITHUB_EVENT_PATH);
  const pull = event?.pull_request;
  let repo: RepoRef | undefined;
  try {
    repo = env.GITHUB_REPOSITORY ? parseRepo(env.GITHUB_REPOSITORY) : undefined;
  } catch {
    repo = undefined;
  }
  const number = typeof pull?.number === "number" ? pull.number : typeof event?.number === "number" && pull ? event.number : undefined;
  const labels = Array.isArray(pull?.labels)
    ? pull.labels.map((label) => text((label as { name?: unknown })?.name)).filter((name): name is string => !!name)
    : [];
  const headRepo = text(pull?.head?.repo?.full_name);
  const baseRepo = text(pull?.base?.repo?.full_name);
  const serverUrl = (text(env.GITHUB_SERVER_URL) ?? "https://github.com").replace(/\/+$/, "");
  const runUrl = repo && env.GITHUB_RUN_ID
    ? `${serverUrl}/${repo.owner}/${repo.repo}/actions/runs/${env.GITHUB_RUN_ID}`
    : undefined;
  return {
    inActions: env.GITHUB_ACTIONS === "true",
    repo,
    sha: text(pull?.head?.sha) ?? text(env.GITHUB_SHA),
    pullNumber: number,
    baseRef: text(pull?.base?.ref) ?? text(env.GITHUB_BASE_REF),
    baseSha: text(pull?.base?.sha),
    ...(!pull && pushedFrom(event?.before) ? { beforeSha: pushedFrom(event?.before) } : {}),
    labels,
    fromFork: !!headRepo && !!baseRepo && headRepo !== baseRepo,
    eventName: text(env.GITHUB_EVENT_NAME),
    serverUrl,
    apiUrl: (text(env.GITHUB_API_URL) ?? DEFAULT_API_URL).replace(/\/+$/, ""),
    token: tokenFrom(env),
    summaryPath: text(env.GITHUB_STEP_SUMMARY),
    runUrl,
  };
}
