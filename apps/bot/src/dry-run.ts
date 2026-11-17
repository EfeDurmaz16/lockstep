// A GitHubApi that calls nothing. The local dev server uses it by default so a
// signed sample delivery exercises the whole pipeline (signature, routing,
// replay, dispatch plan, check output) without credentials and without
// touching any repository. Every call is recorded for inspection.

import type {
  CheckRunCreate,
  CheckRunUpdate,
  DispatchResult,
  GitHubApi,
  InstallationToken,
  RunStatus,
  TokenRequest,
} from "./github.js";

export type DryRunCall =
  | { call: "createInstallationToken"; installationId: number; repositories: string[]; permissions: Record<string, string> }
  | { call: "getDefaultBranch"; repo: string }
  | { call: "dispatchWorkflow"; repo: string; workflow: string; ref: string; inputs: Record<string, string> }
  | { call: "getWorkflowRun"; repo: string; runId: number }
  | { call: "createCheckRun"; repo: string; body: CheckRunCreate }
  | { call: "updateCheckRun"; repo: string; checkRunId: number; body: CheckRunUpdate }
  | { call: "findCheckRun"; repo: string; headSha: string; name: string; externalId: string };

export class DryRunGitHubApi implements GitHubApi {
  readonly calls: DryRunCall[] = [];
  #nextRun = 9_000_001;
  #nextCheck = 7_000_001;

  constructor(private readonly nowSeconds: () => number = () => Math.floor(Date.now() / 1000)) {}

  async createInstallationToken(request: TokenRequest): Promise<InstallationToken> {
    this.calls.push({ call: "createInstallationToken", installationId: request.installationId, repositories: request.repositories, permissions: request.permissions });
    return { token: "dry-run-token", expiresAt: this.nowSeconds() + 3600 };
  }

  async getDefaultBranch(_token: string, repo: string): Promise<string> {
    this.calls.push({ call: "getDefaultBranch", repo });
    return "main";
  }

  async dispatchWorkflow(_token: string, repo: string, workflow: string, ref: string, inputs: Record<string, string>): Promise<DispatchResult> {
    this.calls.push({ call: "dispatchWorkflow", repo, workflow, ref, inputs });
    const runId = this.#nextRun++;
    return { runId, htmlUrl: `https://github.com/${repo}/actions/runs/${runId}` };
  }

  async getWorkflowRun(_token: string, repo: string, runId: number): Promise<RunStatus> {
    this.calls.push({ call: "getWorkflowRun", repo, runId });
    return { status: "queued", conclusion: null, htmlUrl: `https://github.com/${repo}/actions/runs/${runId}`, runAttempt: 1 };
  }

  async createCheckRun(_token: string, repo: string, body: CheckRunCreate): Promise<{ id: number }> {
    this.calls.push({ call: "createCheckRun", repo, body });
    return { id: this.#nextCheck++ };
  }

  async updateCheckRun(_token: string, repo: string, checkRunId: number, body: CheckRunUpdate): Promise<void> {
    this.calls.push({ call: "updateCheckRun", repo, checkRunId, body });
  }

  async findCheckRun(_token: string, repo: string, headSha: string, name: string, externalId: string): Promise<number | null> {
    this.calls.push({ call: "findCheckRun", repo, headSha, name, externalId });
    return null;
  }
}
