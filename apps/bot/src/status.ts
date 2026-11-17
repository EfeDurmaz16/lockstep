// Combined status: one check run on the spec commit that summarizes every
// workflow the App dispatched for it. Pure functions; the dispatcher feeds
// them run states read from GitHub, which is the authority. Storage only
// remembers which runs belong to which dispatch.

import type { CheckRunConclusion, CheckRunOutput } from "./github.js";

export type TargetState =
  | { repo: string; workflow: string; state: "dispatching" }
  | { repo: string; workflow: string; state: "error"; message: string }
  | { repo: string; workflow: string; state: "untracked"; htmlUrl: string | null }
  | { repo: string; workflow: string; state: "unknown"; message: string }
  | { repo: string; workflow: string; state: "run"; runId: number; status: string; conclusion: string | null; htmlUrl: string | null };

export type Combined =
  | { status: "in_progress"; done: number; total: number }
  | { status: "completed"; conclusion: CheckRunConclusion; done: number; total: number };

// Run conclusions, worst first. A failure anywhere fails the check. A run the
// App cannot see (dispatched without a run id) ends the set at
// action_required: GitHub branch protection passes success, skipped, and
// neutral, so neutral would let a run nobody observed satisfy a required
// check. action_required blocks it and tells a person to look.
//
// A run that itself concluded skipped or neutral maps to neutral, which does
// pass a required check: that was the customer workflow's own decision.
const RANK: Record<CheckRunConclusion, number> = {
  failure: 0,
  timed_out: 1,
  action_required: 2,
  cancelled: 3,
  neutral: 4,
  success: 5,
};

export function runConclusionToCheck(conclusion: string | null): CheckRunConclusion {
  switch (conclusion) {
    case "success":
      return "success";
    case "skipped":
    case "neutral":
    case "stale":
      return "neutral";
    case "cancelled":
      return "cancelled";
    case "timed_out":
      return "timed_out";
    case "action_required":
      return "action_required";
    default:
      // failure, startup_failure, null on a completed run, or a value GitHub
      // adds later: fail closed.
      return "failure";
  }
}

function targetConclusion(target: TargetState): CheckRunConclusion | "pending" {
  if (target.state === "dispatching") return "pending";
  if (target.state === "error") return "failure";
  if (target.state === "untracked" || target.state === "unknown") return "action_required";
  if (target.status !== "completed") return "pending";
  return runConclusionToCheck(target.conclusion);
}

export function combine(targets: readonly TargetState[]): Combined {
  const total = targets.length;
  if (total === 0) return { status: "completed", conclusion: "neutral", done: 0, total };
  let worst: CheckRunConclusion = "success";
  let done = 0;
  let pending = false;
  for (const target of targets) {
    const conclusion = targetConclusion(target);
    if (conclusion === "pending") {
      pending = true;
      continue;
    }
    done += 1;
    if (RANK[conclusion] < RANK[worst]) worst = conclusion;
  }
  // A failure is final even while other runs are still going, but the check
  // stays in progress so a re-run can still turn it green. GitHub shows
  // in-progress checks as pending, which blocks a required check either way.
  if (pending) return { status: "in_progress", done, total };
  return { status: "completed", conclusion: worst, done, total };
}

function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ").slice(0, 300);
}

function describe(target: TargetState): string {
  if (target.state === "dispatching") return "starting";
  if (target.state === "error") return `could not dispatch: ${target.message}`;
  if (target.state === "untracked") return "dispatched; GitHub returned no run id, so the App cannot see the result. Check the run in that repository";
  if (target.state === "unknown") return `dispatch sent but not answered (${target.message}), so it may have started. The App will not send it again; check this repository's Actions runs`;
  if (target.status !== "completed") return target.status.replace(/_/g, " ");
  return target.conclusion ?? "completed";
}

function link(target: TargetState): string {
  const url = target.state === "run" || target.state === "untracked" ? target.htmlUrl : null;
  return url !== null && /^https:\/\/[^\s)]+$/.test(url) ? `[run](${url})` : "";
}

export function renderCheckOutput(trigger: string, targets: readonly TargetState[], combined: Combined): CheckRunOutput {
  const verdict =
    combined.status === "in_progress"
      ? `${combined.done} of ${combined.total} Lockstep workflows finished`
      : combined.conclusion === "success"
        ? `${combined.total} of ${combined.total} Lockstep workflows passed`
        : `Lockstep: ${combined.conclusion.replace(/_/g, " ")}`;
  const rows = targets.map((target) => `| ${cell(target.repo)} | ${cell(target.workflow)} | ${cell(describe(target))} | ${link(target)} |`);
  const summary = [
    `Trigger: \`${trigger}\`. The Lockstep App dispatched these workflows in your repositories. They run on your own Actions runners with your own secrets; the App only starts them and reads their result.`,
    "",
    "| Repository | Workflow | Result | Run |",
    "| --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
  return { title: verdict, summary };
}
