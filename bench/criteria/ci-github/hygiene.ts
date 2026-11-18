// ci-github/CG-07 (owner PR 2) and security/SEC-06 (owner PR 2): workflows pin every action to a full
// commit, carry a permissions block, and set persist-credentials: false on checkout. CG-07 judges what
// the build renders (kit workflow, audit-folder workflow, the committed API-repo example) and the
// repo's own .github/workflows; SEC-06 judges every template a customer copies (the rendered ones,
// the workflow snippets in docs, the App's example workflows).
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import type { EvidenceRef } from "../../core/types.js";
import { fakeTree } from "../architecture/support.js";
import { copiedTemplates, problemSummary, renderedWorkflows, repoWorkflows, workflowProblems, type Workflow } from "./workflows.js";

async function judge(ctx: RunContext, sets: Array<"rendered" | "repo" | "copied">) {
  const evidence: EvidenceRef[] = [];
  const workflows: Workflow[] = [];
  if (sets.includes("rendered")) {
    const rendered = await renderedWorkflows(ctx);
    workflows.push(...rendered.workflows);
    for (const note of rendered.notes) evidence.push({ kind: "text", summary: note });
  }
  if (sets.includes("repo")) workflows.push(...repoWorkflows(ctx.subject.root));
  if (sets.includes("copied")) workflows.push(...copiedTemplates(ctx.subject.root));
  const problems = workflows.flatMap((workflow) => workflowProblems(workflow));
  const byFile = new Map<string, number>();
  for (const problem of problems) byFile.set(problem.where, (byFile.get(problem.where) ?? 0) + 1);
  evidence.push({ kind: "file", summary: `${workflows.length} workflows read: ${workflows.map((workflow) => workflow.where).join(", ")}`.slice(0, 400) });
  if (problems.length) evidence.push({ kind: "file", summary: `problems: ${problemSummary(problems)}; by file ${[...byFile].map(([where, count]) => `${where} ${count}`).join(", ")}`.slice(0, 400), data: problems.slice(0, 60) });
  for (const problem of problems.slice(0, 6)) evidence.push({ kind: "text", summary: `${problem.where}: ${problem.rule}: ${problem.detail}` });
  return { workflows, problems, evidence, byFile };
}

const BAD_WORKFLOW = "on: pull_request\njobs:\n  check:\n    runs-on: ubuntu-latest\n    timeout-minutes: 10\n    steps:\n      - uses: actions/checkout@v4\n      - run: lockstep verify\n";

export const cg07 = defineCriterion({
  id: "ci-github/CG-07",
  area: "ci-github",
  version: 1,
  owner: 2,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["tool", "fixture"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const { workflows, problems, evidence, byFile } = await judge(ctx, ["rendered", "repo"]);
    if (workflows.length === 0) return ctx.unknown("no rendered workflow and no .github/workflows file was found", evidence);
    if (problems.length) return ctx.fail(`${problems.length} problems in ${byFile.size} of ${workflows.length} workflows: ${problemSummary(problems)}`, evidence);
    return ctx.pass(`all ${workflows.length} rendered and repo workflows pin by commit, set permissions and persist-credentials: false`, evidence);
  },
  redFixtures: [
    {
      id: "tag-pinned-checkout",
      describe: "a rendered workflow with a tag-pinned checkout, no permissions and persisted credentials",
      build: (fx) => fakeTree(fx, "tree", { "rendered/kit/ci/lockstep.yml": BAD_WORKFLOW }),
    },
  ],
});

export const sec06 = defineCriterion({
  id: "security/SEC-06",
  area: "security",
  version: 1,
  owner: 2,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["tool", "fixture"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const { workflows, problems, evidence, byFile } = await judge(ctx, ["rendered", "copied"]);
    if (workflows.length === 0) return ctx.unknown("no workflow template was found", evidence);
    if (problems.length) return ctx.fail(`${problems.length} problems in ${byFile.size} of ${workflows.length} templates: ${problemSummary(problems)}`, evidence);
    return ctx.pass(`all ${workflows.length} templates pin by commit, set permissions and persist-credentials: false`, evidence);
  },
  redFixtures: [
    {
      id: "docs-snippet-v4",
      describe: "a docs workflow snippet with a tag-pinned checkout that persists the token",
      build: (fx) => fakeTree(fx, "tree", { "docs/github.md": `# GitHub\n\n\`\`\`yaml\n${BAD_WORKFLOW}\`\`\`\n` }),
    },
  ],
});
