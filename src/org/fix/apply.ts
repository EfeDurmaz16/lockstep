// Sends one fix plan (design PR 10 section 3.9): regeneratePr hands the target to PR 8's rolling pull request; a
// failing test becomes a pull request on lockstep/test-<fingerprint> adding the one test file; an edit becomes a pull
// request with the one text edit; a wire repro becomes an issue. A second run with the same plan sends 0 writes.
import type { GitHubClient, RepoRef } from "../../github/client.js";
import type { JudgedFinding } from "../judged/types.js";
import type { FixPlan } from "./plan.js";

export type ApplyAction =
  | { action: "pr-opened" | "pr-updated" | "pr-unchanged"; repo: string; branch: string; number?: number }
  | { action: "issue-opened" | "issue-updated" | "issue-unchanged"; repo: string; number?: number }
  /** Dry run. */
  | { action: "planned"; writes: number }
  | { action: "skipped"; why: string };

export async function applyFix(finding: JudgedFinding, plan: FixPlan, github: GitHubClient, repo: RepoRef, options: { write: boolean }): Promise<ApplyAction> {
  void finding;
  void plan;
  void github;
  void repo;
  void options;
  throw new Error("PR 10 stage F not built: applyFix");
}
