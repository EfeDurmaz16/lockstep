// GitHub REST client over plain fetch. No SDK: the App calls seven endpoints.
//
//   POST  /app/installations/{id}/access_tokens          App JWT
//   GET   /repos/{owner}/{repo}                          installation token (metadata: read)
//   POST  /repos/{owner}/{repo}/actions/workflows/{wf}/dispatches   (actions: write)
//   GET   /repos/{owner}/{repo}/actions/runs/{run_id}    (actions: read)
//   POST  /repos/{owner}/{repo}/check-runs               (checks: write)
//   PATCH /repos/{owner}/{repo}/check-runs/{id}          (checks: write)
//   GET   /repos/{owner}/{repo}/commits/{sha}/check-runs (checks: read, covered by write)
//
// Every installation token is minted for the exact repositories and the exact
// permissions of one call site, so a token used to dispatch an SDK workflow
// cannot write a check run, and a token for the spec repo cannot reach an SDK
// repo. Tokens live in memory only, until five minutes before they expire.
// Errors carry the method, the path, the status, and GitHub's message; never
// a token or a request body.

import { repoName } from "./config.js";

export const API_VERSION = "2026-03-10";
const USER_AGENT = "lockstep-github-app";

export type Permission = "read" | "write";
export type TokenRequest = { installationId: number; repositories: string[]; permissions: Record<string, Permission> };
export type InstallationToken = { token: string; expiresAt: number };

export type DispatchResult = { runId: number | null; htmlUrl: string | null };

export type RunStatus = {
  status: string; // queued, in_progress, completed, waiting, requested, pending
  conclusion: string | null; // success, failure, cancelled, timed_out, ... when completed
  htmlUrl: string | null;
  runAttempt: number | null;
};

export type CheckRunOutput = { title: string; summary: string };
export type CheckRunConclusion = "success" | "failure" | "neutral" | "cancelled" | "timed_out" | "action_required";

export type CheckRunCreate = {
  name: string;
  headSha: string;
  externalId: string;
  status: "in_progress" | "completed";
  conclusion?: CheckRunConclusion;
  output: CheckRunOutput;
};

export type CheckRunUpdate = {
  status: "in_progress" | "completed";
  conclusion?: CheckRunConclusion;
  output: CheckRunOutput;
};

// The port the dispatcher depends on. The fetch implementation below talks to
// GitHub; the dev server swaps in a dry-run implementation.
export interface GitHubApi {
  createInstallationToken(request: TokenRequest): Promise<InstallationToken>;
  getDefaultBranch(token: string, repo: string): Promise<string>;
  dispatchWorkflow(token: string, repo: string, workflow: string, ref: string, inputs: Record<string, string>): Promise<DispatchResult>;
  getWorkflowRun(token: string, repo: string, runId: number): Promise<RunStatus>;
  createCheckRun(token: string, repo: string, body: CheckRunCreate): Promise<{ id: number }>;
  updateCheckRun(token: string, repo: string, checkRunId: number, body: CheckRunUpdate): Promise<void>;
  // The id of a check run on this commit with this name and external id, or
  // null. Used only to recover a check whose create response was lost, so the
  // App completes that check instead of opening a second one.
  findCheckRun(token: string, repo: string, headSha: string, name: string, externalId: string): Promise<number | null>;
}

export class GitHubApiError extends Error {
  override name = "GitHubApiError";
  constructor(
    readonly method: string,
    readonly path: string,
    readonly status: number,
    readonly githubMessage: string,
    // GitHub signals a rate limit with 429, or with 403 plus
    // x-ratelimit-remaining: 0 or a retry-after header. A rate-limited 403 is
    // worth retrying; a permissions 403 is not.
    readonly rateLimited = false,
  ) {
    super(`${method} ${path} returned ${status}${githubMessage ? `: ${githubMessage}` : ""}`);
  }
}

// Every GitHub call is bounded so background work on Workers (30 seconds of
// waitUntil after the response) fails, and releases its delivery claim,
// instead of being cut off mid-flight.
export const DEFAULT_CALL_TIMEOUT_MS = 8_000;

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

type Obj = Record<string, unknown>;

async function readJson(response: Response): Promise<Obj | null> {
  const text = await response.text();
  if (text.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Obj) : null;
  } catch {
    return null;
  }
}

function messageOf(body: Obj | null): string {
  const message = body?.message;
  return typeof message === "string" ? message.slice(0, 300) : "";
}

function repoPath(repo: string): string {
  const [owner, name] = repo.split("/") as [string, string];
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

export type GitHubClientOptions = {
  apiUrl: string;
  fetch: FetchLike;
  appJwt: () => Promise<string>;
  timeoutMs?: number;
};

export class FetchGitHubApi implements GitHubApi {
  readonly #apiUrl: string;
  readonly #fetch: FetchLike;
  readonly #appJwt: () => Promise<string>;
  readonly #timeoutMs: number;

  constructor(options: GitHubClientOptions) {
    this.#apiUrl = options.apiUrl.replace(/\/+$/, "");
    this.#fetch = options.fetch;
    this.#appJwt = options.appJwt;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
  }

  async #call(method: string, path: string, bearer: string, body?: unknown): Promise<{ status: number; json: Obj | null }> {
    const headers: Record<string, string> = {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${bearer}`,
      "user-agent": USER_AGENT,
      "x-github-api-version": API_VERSION,
    };
    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(this.#timeoutMs) };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const response = await this.#fetch(`${this.#apiUrl}${path}`, init);
    const json = await readJson(response);
    if (response.status < 200 || response.status >= 300) {
      const rateLimited =
        response.status === 429 ||
        (response.status === 403 && (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after")));
      throw new GitHubApiError(method, path, response.status, messageOf(json), rateLimited);
    }
    return { status: response.status, json };
  }

  async createInstallationToken(request: TokenRequest): Promise<InstallationToken> {
    const path = `/app/installations/${request.installationId}/access_tokens`;
    const { json } = await this.#call("POST", path, await this.#appJwt(), {
      repositories: request.repositories.map(repoName),
      permissions: request.permissions,
    });
    const token = json?.token;
    const expiresAt = typeof json?.expires_at === "string" ? Date.parse(json.expires_at) : Number.NaN;
    if (typeof token !== "string" || token.length === 0 || !Number.isFinite(expiresAt)) {
      throw new GitHubApiError("POST", path, 201, "response has no token or expires_at");
    }
    return { token, expiresAt: Math.floor(expiresAt / 1000) };
  }

  async getDefaultBranch(token: string, repo: string): Promise<string> {
    const { json } = await this.#call("GET", repoPath(repo), token);
    const branch = json?.default_branch;
    if (typeof branch !== "string" || branch.length === 0) {
      throw new GitHubApiError("GET", repoPath(repo), 200, "response has no default_branch");
    }
    return branch;
  }

  async dispatchWorkflow(token: string, repo: string, workflow: string, ref: string, inputs: Record<string, string>): Promise<DispatchResult> {
    const path = `${repoPath(repo)}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`;
    // API version 2026-03-10 always answers 200 with the run id. An older
    // server answers 204 with no body; the dispatch still happened, the run is
    // just not tracked.
    const { json } = await this.#call("POST", path, token, { ref, inputs });
    const runId = json?.workflow_run_id;
    const htmlUrl = json?.html_url;
    return {
      runId: typeof runId === "number" && Number.isSafeInteger(runId) ? runId : null,
      htmlUrl: typeof htmlUrl === "string" ? htmlUrl : null,
    };
  }

  async getWorkflowRun(token: string, repo: string, runId: number): Promise<RunStatus> {
    const path = `${repoPath(repo)}/actions/runs/${runId}`;
    const { json } = await this.#call("GET", path, token);
    const status = json?.status;
    if (typeof status !== "string") throw new GitHubApiError("GET", path, 200, "response has no status");
    const conclusion = json?.conclusion;
    const htmlUrl = json?.html_url;
    const attempt = json?.run_attempt;
    return {
      status,
      conclusion: typeof conclusion === "string" ? conclusion : null,
      htmlUrl: typeof htmlUrl === "string" ? htmlUrl : null,
      runAttempt: typeof attempt === "number" ? attempt : null,
    };
  }

  async createCheckRun(token: string, repo: string, body: CheckRunCreate): Promise<{ id: number }> {
    const path = `${repoPath(repo)}/check-runs`;
    const { json } = await this.#call("POST", path, token, {
      name: body.name,
      head_sha: body.headSha,
      external_id: body.externalId,
      status: body.status,
      ...(body.conclusion === undefined ? {} : { conclusion: body.conclusion }),
      output: body.output,
    });
    const id = json?.id;
    if (typeof id !== "number" || !Number.isSafeInteger(id)) throw new GitHubApiError("POST", path, 201, "response has no id");
    return { id };
  }

  async updateCheckRun(token: string, repo: string, checkRunId: number, body: CheckRunUpdate): Promise<void> {
    await this.#call("PATCH", `${repoPath(repo)}/check-runs/${checkRunId}`, token, {
      status: body.status,
      ...(body.conclusion === undefined ? {} : { conclusion: body.conclusion }),
      output: body.output,
    });
  }

  async findCheckRun(token: string, repo: string, headSha: string, name: string, externalId: string): Promise<number | null> {
    const query = new URLSearchParams({ check_name: name, filter: "all", per_page: "100" });
    const path = `${repoPath(repo)}/commits/${encodeURIComponent(headSha)}/check-runs`;
    const { json } = await this.#call("GET", `${path}?${query.toString()}`, token);
    const runs = json?.check_runs;
    if (!Array.isArray(runs)) throw new GitHubApiError("GET", path, 200, "response has no check_runs");
    for (const run of runs as unknown[]) {
      if (typeof run !== "object" || run === null) continue;
      const { id, external_id: external } = run as Record<string, unknown>;
      if (external === externalId && typeof id === "number" && Number.isSafeInteger(id)) return id;
    }
    return null;
  }
}

// Mints and caches scoped installation tokens. Cache key is the installation,
// the sorted repository list, and the sorted permission map, so two call sites
// never share a token with more reach than either needs.
export class TokenBroker {
  readonly #cache = new Map<string, InstallationToken>();

  constructor(
    private readonly api: GitHubApi,
    private readonly nowSeconds: () => number,
  ) {}

  async token(request: TokenRequest): Promise<string> {
    const byLower = new Map<string, string>();
    for (const repo of request.repositories) byLower.set(repo.toLowerCase(), repo);
    const lowered = [...byLower.keys()].sort();
    const repositories = lowered.map((repo) => byLower.get(repo) as string);
    const permissions = Object.fromEntries(Object.entries(request.permissions).sort(([a], [b]) => a.localeCompare(b)));
    const key = JSON.stringify([request.installationId, lowered, permissions]);
    const cached = this.#cache.get(key);
    if (cached !== undefined && cached.expiresAt - 300 > this.nowSeconds()) return cached.token;
    const minted = await this.api.createInstallationToken({ installationId: request.installationId, repositories, permissions });
    this.#cache.set(key, minted);
    return minted.token;
  }
}
