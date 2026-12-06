// Sends one fix plan (design PR 10 section 3.9): regeneratePr hands the target to PR 8's rolling pull request; a
// failing test becomes a pull request on lockstep/test-<fingerprint> adding the one test file; an edit becomes a pull
// request with the one text edit; a wire repro becomes an issue. A second run with the same plan sends 0 writes.
// Writes go through PR 8's rolling-pull-request calls (branches under lockstep/ only) and the issue upsert; a dry run
// records the writes it would send and sends none.
import { repoName, repoPath, type GitHubClient, type RepoRef } from "../../github/client.js";
import { fitBody, marker, sameText, upsertIssue } from "../../github/upsert.js";
import { branchState, defaultBranch, pushCommit, snapshotAt, TRAILER, upsertPull, type PullRow } from "../../train/rolling-pr.js";
import type { JudgedFinding } from "../judged/types.js";
import type { FixLanguage, FixPlan } from "./plan.js";
import { repoPathProblem } from "./paths.js";

export type ApplyAction =
  | { action: "pr-opened" | "pr-updated" | "pr-unchanged"; repo: string; branch: string; number?: number }
  | { action: "issue-opened" | "issue-updated" | "issue-unchanged"; repo: string; number?: number }
  /** Dry run. */
  | { action: "planned"; writes: number }
  | { action: "skipped"; why: string };

/** Where a failing test goes inside the surface's folder: the language's usual test folder; Go gets its own package. */
export const TEST_FOLDER: Readonly<Record<FixLanguage, string>> = { ts: "test", python: "tests", go: "lockstep" };

/** "lsf_0b0d73f2" -> "lsf-0b0d73f2": a branch and a target id take no underscore-free guarantee from the fingerprint. */
function idOf(kind: "test" | "edit", fingerprint: string): string {
  return `${kind}-${fingerprint.replace(/[^A-Za-z0-9.-]/g, "-")}`;
}

/** The folder of a surface inside its repository: "<owner>/<repo>#<dir>" names it, the root otherwise. */
function surfaceDir(surface: string): string {
  const at = surface.indexOf("#");
  return at < 0 ? "" : surface.slice(at + 1).replace(/^\/+|\/+$/g, "");
}

function joinPath(...parts: string[]): string {
  return parts.filter(Boolean).join("/").replace(/\/{2,}/g, "/");
}

interface FileChange {
  id: string;
  /** The hidden marker the pull request body carries. */
  mark: string;
  path: string;
  /** The new file text from the base file text (undefined when the base has no such file). Undefined result: refuse. */
  content: (current: string | undefined) => string | undefined;
  title: string;
  body: string;
  message: string;
}

/** One file on one lockstep/ branch, one pull request. Sends nothing when the branch and the pull request already say it. */
async function filePull(client: GitHubClient, repo: RepoRef, change: FileChange): Promise<ApplyAction> {
  const name = repoName(repo);
  const branch = `lockstep/${change.id}`;
  const base = await defaultBranch(client, repo);
  const state = await branchState(client, repo, change.id, branch, base);
  if (!state.ours && state.baseMoved) return { action: "skipped", why: `${branch} holds a commit Lockstep did not write (${state.human ?? "unknown"}) and ${base} moved since: merge ${base} into it first` };
  const onBase = await snapshotAt(client, repo, state.baseSha);
  const wanted = change.content(await onBase.read(change.path));
  if (wanted === undefined) return { action: "skipped", why: `${change.path} is not in ${name}@${base}, or the edit does not fit it` };
  // A branch of ours on the current base is planned against the base tip; a human commit on it is kept and built on.
  const parent = state.tip && (!state.ours || !state.baseMoved) ? state.tip : state.baseSha;
  const atParent = parent === state.baseSha ? onBase : await snapshotAt(client, repo, parent);
  const current = await atParent.read(change.path);
  if (!state.tip && current !== undefined && sameText(current, wanted)) return { action: "skipped", why: `${change.path} on ${base} already holds this text` };

  if (!state.open && state.tip) {
    // A person closed the pull request without merging it: that is an answer, not a reason to open it again.
    const closed = (await client.list<PullRow>(`${repoPath(repo)}/pulls`, { state: "closed", head: `${repo.owner}:${branch}`, base }, 1)).items;
    const declined = closed.find((pull) => !pull.merged_at && (pull.body ?? "").includes(change.mark));
    if (declined) return { action: "skipped", why: `${name}#${declined.number} for ${branch} was closed without a merge; delete the branch to have Lockstep open it again` };
  }

  let pushed = false;
  const fresh = !state.tip || (state.ours && state.baseMoved);
  if (fresh || current === undefined || !sameText(current, wanted)) {
    await pushCommit(client, { repo, branch, parent, parentTree: atParent.tree, changes: [{ path: change.path, content: wanted }], message: `${change.message}\n\n${TRAILER}: ${change.id}`, expectedTip: state.tip });
    pushed = true;
  }
  const body = fitBody(change.body);
  const open = state.open;
  if (open && sameText(open.body, body) && open.title === change.title) {
    return { action: pushed ? "pr-updated" : "pr-unchanged", repo: name, branch, number: open.number };
  }
  const pull = await upsertPull(client, repo, { branch, base, title: change.title, body, ...(open ? { open } : {}) });
  const number = pull?.number ?? open?.number;
  return { action: open ? "pr-updated" : "pr-opened", repo: name, branch, ...(number !== undefined ? { number } : {}) };
}

function pullBody(finding: JudgedFinding, prompt: string, lead: string): string {
  return [marker("fix", finding.finding.fingerprint), "", lead, "", "```text", prompt.replace(/```/g, "'''").trimEnd(), "```", ""].join("\n");
}

async function send(finding: JudgedFinding, plan: FixPlan, client: GitHubClient, repo: RepoRef): Promise<ApplyAction> {
  const fingerprint = finding.finding.fingerprint;
  const name = repoName(repo);
  switch (plan.kind) {
    case "none":
      return { action: "skipped", why: plan.why };
    case "regeneratePr":
      return { action: "skipped", why: `the release train owns ${plan.target}: run ${plan.command} --write` };
    case "failingTest": {
      const path = joinPath(surfaceDir(finding.surface), TEST_FOLDER[plan.language], plan.file);
      const refused = repoPathProblem(path);
      if (refused) return { action: "skipped", why: refused };
      const what = `${plan.expectation.method} ${plan.expectation.pathTemplate}`;
      return filePull(client, repo, {
        id: idOf("test", fingerprint),
        mark: marker("fix", fingerprint),
        path,
        content: () => plan.text,
        title: `Lockstep: failing test for ${what}`,
        body: pullBody(finding, plan.prompt, `Adds \`${path}\`, a test that fails while ${finding.finding.claim.replace(/\.$/, "")}. Run it with \`${plan.runsWith}\`; it passes once the SDK sends ${what}. Proof on the published package: ${plan.proof.state}.`),
        message: `test: add the Lockstep failing test for ${what}`,
      });
    }
    case "edit": {
      const path = joinPath(surfaceDir(finding.surface), plan.file);
      const refused = repoPathProblem(path);
      if (refused) return { action: "skipped", why: refused };
      return filePull(client, repo, {
        id: idOf("edit", fingerprint),
        mark: marker("fix", fingerprint),
        path,
        content: (current) => (current !== undefined && plan.start >= 0 && plan.start <= plan.end && plan.end <= current.length ? `${current.slice(0, plan.start)}${plan.text}${current.slice(plan.end)}` : undefined),
        title: `Lockstep: correct ${plan.file}`,
        body: pullBody(finding, plan.prompt, `Corrects one passage of \`${path}\`: ${finding.finding.claim}`),
        message: `docs: correct ${plan.file} (${fingerprint})`,
      });
    }
    case "wireRepro": {
      const mark = marker("fix", fingerprint);
      const what = `${plan.expectation.method} ${plan.expectation.pathTemplate}`;
      const body = fitBody([mark, "", finding.finding.claim, "", "```text", plan.prompt.replace(/```/g, "'''").trimEnd(), "```", ""].join("\n"));
      const result = await upsertIssue(client, repo, { mark, title: `Lockstep: ${what} (${finding.kind})`, body, labels: ["lockstep"] });
      const number = result.id !== undefined ? { number: result.id } : {};
      switch (result.action) {
        case "created":
        case "would-create":
        case "would-write":
          return { action: "issue-opened", repo: name, ...number };
        case "updated":
        case "would-update":
          return { action: "issue-updated", repo: name, ...number };
        case "unchanged":
          return { action: "issue-unchanged", repo: name, ...number };
        case "forbidden":
          return { action: "skipped", why: `the token may not open an issue on ${name}: ${result.note ?? "forbidden"}` };
      }
    }
  }
}

/**
 * One pull request or issue per plan. With `write` false nothing is sent: the result is the count of writes the plan
 * would send (0 when GitHub already holds it). A client built to write is refused for a dry run, so a dry run can
 * never send by mistake.
 */
export async function applyFix(finding: JudgedFinding, plan: FixPlan, github: GitHubClient, repo: RepoRef, options: { write: boolean }): Promise<ApplyAction> {
  if (!options.write && github.write) throw new Error("applyFix: a dry run needs a GitHub client built with write: false");
  if (options.write && !github.write) throw new Error("applyFix: --write needs a GitHub client built with write: true");
  const before = github.planned.length;
  const action = await send(finding, plan, github, repo);
  if (!options.write && action.action !== "skipped") return { action: "planned", writes: github.planned.length - before };
  return action;
}
