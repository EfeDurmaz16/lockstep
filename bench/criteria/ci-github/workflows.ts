// GitHub Actions workflow readers for the ci-github and security criteria: collect the workflows a
// build renders (into a kit, into an audit folder, the committed API-repo example), the repo's own
// workflows, and the workflow snippets in docs; then check pins, permissions, checkout credentials and
// job timeouts on the parsed YAML.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import type { RunContext } from "../../core/criterion.js";
import { filesUnder } from "../security/support.js";

export interface Workflow {
  /** Where it came from: "kit:ci/lockstep.yml", ".github/workflows/ci.yml", "docs/github.md#2". */
  where: string;
  text: string;
}

export interface WorkflowProblem {
  where: string;
  rule: "pin" | "permissions" | "persist-credentials" | "timeout" | "parse";
  detail: string;
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const FULL_SHA = /^[^@\s]+@[0-9a-f]{40}$/;

function parsed(workflow: Workflow): { doc?: Json; problem?: WorkflowProblem } {
  try {
    const doc = parse(workflow.text) as unknown;
    if (!isRecord(doc) || !isRecord(doc.jobs)) return { problem: { where: workflow.where, rule: "parse", detail: "no jobs map" } };
    return { doc };
  } catch (error) {
    return { problem: { where: workflow.where, rule: "parse", detail: error instanceof Error ? error.message.split("\n")[0]! : String(error) } };
  }
}

/** Pins by full commit, a permissions block, persist-credentials false on checkout; and, with timeouts, timeout-minutes on every job. */
export function workflowProblems(workflow: Workflow, rules: { timeouts?: boolean; hygiene?: boolean } = { hygiene: true }): WorkflowProblem[] {
  const { doc, problem } = parsed(workflow);
  if (!doc) return [problem!];
  const out: WorkflowProblem[] = [];
  const jobs = doc.jobs as Json;
  const topPermissions = "permissions" in doc;
  for (const [name, job] of Object.entries(jobs)) {
    if (!isRecord(job)) continue;
    if (rules.hygiene !== false) {
      if (!topPermissions && !("permissions" in job)) out.push({ where: workflow.where, rule: "permissions", detail: `job ${name} has no permissions block and the workflow sets none` });
      const uses: string[] = [];
      if (typeof job.uses === "string") uses.push(job.uses);
      const steps = Array.isArray(job.steps) ? job.steps.filter(isRecord) : [];
      for (const step of steps) {
        if (typeof step.uses !== "string") continue;
        uses.push(step.uses);
        if (/^actions\/checkout@/.test(step.uses)) {
          const persist = isRecord(step.with) ? step.with["persist-credentials"] : undefined;
          if (!(persist === false || persist === "false")) out.push({ where: workflow.where, rule: "persist-credentials", detail: `job ${name}: ${step.uses.split("@")[0]} without persist-credentials: false` });
        }
      }
      for (const value of uses) {
        const ref = value.trim();
        if (ref.startsWith("./") || ref.startsWith("docker://")) continue;
        if (!FULL_SHA.test(ref)) out.push({ where: workflow.where, rule: "pin", detail: `job ${name}: ${ref} is not pinned to a full commit` });
      }
    }
    if (rules.timeouts && !("timeout-minutes" in job) && typeof job.uses !== "string") out.push({ where: workflow.where, rule: "timeout", detail: `job ${name} has no timeout-minutes` });
  }
  return out;
}

/** YAML blocks in Markdown that are workflows (they hold a top-level jobs key). */
export function markdownWorkflows(file: string, text: string): Workflow[] {
  const out: Workflow[] = [];
  let index = 0;
  for (const match of text.matchAll(/^```(?:ya?ml)[^\n]*\n([\s\S]*?)^```/gm)) {
    const body = match[1] ?? "";
    if (!/^jobs:\s*$/m.test(body)) continue;
    index += 1;
    out.push({ where: `${file}#${index}`, text: body });
  }
  return out;
}

function yamlFiles(root: string, dir: string, label = dir): Workflow[] {
  const base = join(root, dir);
  if (!existsSync(base)) return [];
  return readdirSync(base)
    .filter((name) => /\.ya?ml$/.test(name))
    .sort()
    .map((name) => ({ where: `${label}/${name}`, text: readFileSync(join(base, name), "utf8") }));
}

/** The repository's own workflows (.github/workflows). */
export function repoWorkflows(root: string): Workflow[] {
  return yamlFiles(root, ".github/workflows");
}

/** Workflow snippets in docs/*.md and the App's example workflows: what a customer copies. */
export function copiedTemplates(root: string): Workflow[] {
  const docs = join(root, "docs");
  const fromDocs = existsSync(docs)
    ? readdirSync(docs)
        .filter((name) => name.endsWith(".md"))
        .sort()
        .flatMap((name) => markdownWorkflows(`docs/${name}`, readFileSync(join(docs, name), "utf8")))
    : [];
  return [...fromDocs, ...yamlFiles(root, "apps/bot/examples/workflows")];
}

/**
 * The workflows the build renders: the kit workflow of a fresh Harbor kit, the workflow an audit
 * folder carries (from `audit --demo`), and the committed API-repo example. For a fixture the tree
 * holds them under rendered/.
 */
export async function renderedWorkflows(ctx: RunContext): Promise<{ workflows: Workflow[]; notes: string[] }> {
  const notes: string[] = [];
  if (ctx.subject.kind === "fixture") {
    const dir = join(ctx.subject.root, "rendered");
    return { workflows: existsSync(dir) ? filesUnder(dir).filter((file) => /\.ya?ml$/.test(file)).map((file) => ({ where: `rendered/${file}`, text: readFileSync(join(dir, file), "utf8") })) : [], notes };
  }
  const workflows: Workflow[] = [];
  try {
    const kit = await ctx.kit("harbor");
    for (const file of filesUnder(kit.root).filter((path) => /^(ci|\.github\/workflows)\/[^/]+\.ya?ml$/.test(path))) workflows.push({ where: `kit:${file}`, text: readFileSync(join(kit.root, file), "utf8") });
  } catch (error) {
    notes.push(`no Harbor kit: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
  }
  const demo = await ctx.tool.run("audit", ["--demo"], { cwd: ctx.scratch, timeoutMs: 120_000 });
  const auditDir = join(ctx.scratch, "lockstep-audit");
  const auditFiles = existsSync(auditDir) ? filesUnder(auditDir).filter((file) => /(^|\/)ci\/[^/]+\.ya?ml$/.test(file) && !file.includes("artifacts/")) : [];
  if (auditFiles.length === 0) notes.push(`audit --demo rendered no workflow (exit ${demo.exit})`);
  // The before and after folders render the same template; one is enough.
  for (const file of auditFiles.slice(0, 1)) workflows.push({ where: `audit-folder:${file}`, text: readFileSync(join(auditDir, file), "utf8") });
  workflows.push(...yamlFiles(ctx.subject.root, "examples/github"));
  return { workflows, notes };
}

export function problemSummary(problems: readonly WorkflowProblem[]): string {
  const byRule = new Map<string, number>();
  for (const problem of problems) byRule.set(problem.rule, (byRule.get(problem.rule) ?? 0) + 1);
  return [...byRule].map(([rule, count]) => `${count} ${rule}`).join(", ");
}
