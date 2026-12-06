// lockstep fix: a judged report in, the fix report out (design PR 10 section 4.14). One folder per plan (the failing
// test file, PROMPT.md, repro.sh), fix-report.json and fix-report.html. With --repo the plans go to GitHub as pull
// requests and issues, and only with --write is anything sent. --rescore prints the score again from the stored
// checks and changes nothing. Exit 0, or 2 when the file is not a lockstep.org-report/v2 report or a write was refused.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { escapeHtml } from "../html-escape.js";
import { parseRepo, type GitHubClient, type RepoRef } from "../github/client.js";
import type { ApplyAction } from "../org/fix/apply.js";
import type { FixPlan } from "../org/fix/plan.js";
import { repoPathProblem } from "../org/fix/paths.js";
import type { JudgedFinding } from "../org/judged/types.js";
import type { JudgedReport } from "../org/report/model.js";
import type { RuntimeContext } from "../runtime/index.js";
import { parseArgs, UsageError, type CommandIo, type ParsedArgs } from "./fleet.js";
import { FIX_FLAGS } from "./index.js";
import type { CommandContext } from "./registry.js";

const USAGE = "usage: lockstep fix <report.json> [--finding <fingerprint>]... [--out dir] [--prove] [--repo owner/name] [--write] [--rescore]";
export const REPORT_SCHEMA = "lockstep.org-report/v2";
export const FIX_REPORT_SCHEMA = "lockstep.fix-report/v1";

/** A fingerprint as makeFinding writes it (lsf_ and hex), or any plain name a test fixture uses: never a path. */
const FINGERPRINT = /^[A-Za-z0-9_-]+$/;

/** The judged report at `path`, or a UsageError naming why it is not one. */
export function readJudgedReport(path: string, cwd: string): JudgedReport {
  const file = resolve(cwd, path);
  if (!existsSync(file)) throw new UsageError(`${path} does not exist`);
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new UsageError(`${path} is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const schema = doc && typeof doc === "object" ? (doc as { schema?: unknown }).schema : undefined;
  if (schema !== REPORT_SCHEMA) throw new UsageError(`${path} is not a ${REPORT_SCHEMA} report (schema ${typeof schema === "string" ? schema : "missing"}); make one with lockstep fleet --out or lockstep org --depth judged --out`);
  const report = doc as JudgedReport;
  // A fingerprint names a folder (fix/<fingerprint>/): one that is not a plain name could write outside --out.
  if (!Array.isArray(report.findings)) throw new UsageError(`${path} has no findings list`);
  const bad = report.findings.find((row) => typeof row?.finding?.fingerprint !== "string" || !FINGERPRINT.test(row.finding.fingerprint));
  if (bad) throw new UsageError(`${path} holds a finding whose fingerprint ${JSON.stringify(bad?.finding?.fingerprint)} is not a fingerprint`);
  for (const row of report.findings) {
    const problem = row.fix === undefined ? undefined : planProblem(row.fix as unknown, row.surface);
    if (problem) throw new UsageError(`${path}: the fix plan of ${row.finding.fingerprint} ${problem}`);
  }
  return report;
}

const PLAN_KINDS = new Set(["regeneratePr", "failingTest", "wireRepro", "edit", "none"]);
const FIX_LANGUAGES = new Set(["ts", "python", "go"]);

/** Why a fix plan read from report.json is not one fix and dashboard may act on, or undefined. Checked once, on read. */
function planProblem(plan: unknown, surface: string): string | undefined {
  if (!plan || typeof plan !== "object") return "is not an object";
  const row = plan as Record<string, unknown>;
  if (typeof row.kind !== "string" || !PLAN_KINDS.has(row.kind)) return `has an unknown kind ${JSON.stringify(row.kind)}`;
  const text = (key: string): boolean => typeof row[key] === "string";
  if (row.kind === "failingTest" || row.kind === "edit") {
    if (!text("file") || !text("text") || !text("prompt")) return "needs a file, a text and a prompt";
    const dir = surface.includes("#") ? surface.slice(surface.indexOf("#") + 1) : "";
    const refused = repoPathProblem([dir, row.file as string].filter(Boolean).join("/"));
    if (refused) return `names a file that may not be written: ${refused}`;
  }
  if (row.kind === "failingTest") {
    if (typeof row.language !== "string" || !FIX_LANGUAGES.has(row.language)) return `has an unknown language ${JSON.stringify(row.language)}`;
    const proof = row.proof as Record<string, unknown> | undefined;
    if (!proof || typeof proof !== "object" || typeof proof.state !== "string") return "has no proof state";
    const expectation = row.expectation as Record<string, unknown> | undefined;
    if (!expectation || typeof expectation.method !== "string" || typeof expectation.pathTemplate !== "string") return "has no expectation";
  }
  if (row.kind === "edit") {
    const { start, end } = row as { start?: unknown; end?: unknown };
    if (!Number.isInteger(start) || !Number.isInteger(end) || (start as number) < 0 || (start as number) > (end as number)) return "has an edit range that is not 0 <= start <= end";
  }
  if (row.kind === "wireRepro") {
    const expectation = row.expectation as Record<string, unknown> | undefined;
    if (!text("check") || !text("prompt") || !expectation || typeof expectation.method !== "string" || typeof expectation.pathTemplate !== "string") return "needs a check, a prompt and an expectation";
  }
  if (row.kind === "regeneratePr" && (!text("target") || !text("command"))) return "needs a target and a command";
  if (row.kind === "none" && !text("why")) return "needs a why";
  return undefined;
}

/** owner/name as GitHub writes it, by the GitHub client's own parser; a UsageError naming --repo otherwise. */
export function parseRepoFlag(value: string): RepoRef {
  try {
    return parseRepo(value);
  } catch {
    throw new UsageError(`--repo ${value} is not owner/name`);
  }
}

/**
 * The GitHub client of a fix or dashboard run: the API root from the runtime's endpoints, the token by name from the
 * runtime's credential store (--token-env, else the first of LOCKSTEP_GITHUB_TOKEN, GITHUB_TOKEN, GH_TOKEN), every
 * request through runtime.http. `write` false is a dry run: the client refuses to send any write.
 */
export async function githubFor(runtime: RuntimeContext, options: { write: boolean; tokenEnv?: string }): Promise<GitHubClient> {
  const [{ GitHubClient }, { GITHUB_TOKEN_NAMES }] = await Promise.all([import("../github/client.js"), import("../runtime/index.js")]);
  if (options.tokenEnv !== undefined && !runtime.creds.get(options.tokenEnv)) {
    throw new UsageError(`--token-env ${options.tokenEnv}: no token by that name reached Lockstep (it is unset, or not allowed; pass --pass-env ${options.tokenEnv})`);
  }
  const credential = options.tokenEnv ?? GITHUB_TOKEN_NAMES.find((name) => runtime.creds.get(name) !== undefined);
  return new GitHubClient({ apiUrl: runtime.endpoints.githubApi.replace(/\/+$/, ""), write: options.write, http: runtime.http, ...(credential ? { credential } : {}), redact: (text) => runtime.creds.redact(text) });
}

interface FixItem {
  fingerprint: string;
  kind: JudgedFinding["kind"];
  surface: string;
  severity: string;
  sentence: string;
  plan: FixPlan;
  folder: string;
  files: string[];
  applied?: ApplyAction;
}

/** The files of one plan's folder: the test file, the prompt, the repro script, the edit, and the plan itself. */
function planFiles(plan: FixPlan): Array<{ name: string; text: string; mode?: number }> {
  const files: Array<{ name: string; text: string; mode?: number }> = [{ name: "plan.json", text: `${JSON.stringify(plan, null, 2)}\n` }];
  if (plan.kind === "failingTest") files.push({ name: basename(plan.file), text: plan.text });
  if (plan.kind === "wireRepro") files.push({ name: "repro.sh", text: `#!/bin/sh\n# The request the reference expects, then a check that exits 1 while the finding stands.\n${plan.curl}\n${plan.check}\n`, mode: 0o755 });
  if (plan.kind === "edit") files.push({ name: "edit.json", text: `${JSON.stringify({ file: plan.file, start: plan.start, end: plan.end, text: plan.text }, null, 2)}\n` });
  if (plan.kind !== "none" && plan.kind !== "regeneratePr" && plan.prompt) files.push({ name: "PROMPT.md", text: plan.prompt.endsWith("\n") ? plan.prompt : `${plan.prompt}\n` });
  return files;
}

/** fix/<fingerprint>/ under `dir` for each plan: the files of planFiles. Returns the folders written. */
export function writePlanFolders(dir: string, plans: ReadonlyArray<{ fingerprint: string; plan: FixPlan }>): string[] {
  const out: string[] = [];
  for (const { fingerprint, plan } of plans) {
    const folder = join(dir, "fix", fingerprint);
    mkdirSync(folder, { recursive: true });
    for (const file of planFiles(plan)) writeFileSync(join(folder, file.name), file.text, file.mode !== undefined ? { mode: file.mode } : {});
    out.push(folder);
  }
  return out;
}

/** The fix report's first section (4.14): a static run sent no request to the API; a sandbox run names its scope. */
function scopeLine(report: JudgedReport): string {
  const sandbox = report.findings.some((row) => row.finding.evidence.some((item) => item.class === "executed-wire" && item.source !== "api"));
  return sandbox ? "a sandbox run: requests went only to the sandbox base URL given with --sandbox-base-url" : "static run, no request was sent to the API";
}

function fixReportHtml(doc: { org: string; digest: string; scope: string; items: FixItem[] }, lines: (plan: FixPlan) => string[]): string {
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="referrer" content="no-referrer">',
    '<meta name="robots" content="noindex,nofollow">',
    `<title>${escapeHtml(`Fix report: ${doc.org}`)}</title>`,
    "<style>__CSS__</style>",
    "</head>",
    "<body>",
    "<main>",
    `<p class="private">Private: made for ${escapeHtml(doc.org)}, not for publication.</p>`,
    `<h1>${escapeHtml(`Fix report: ${doc.org}`)}</h1>`,
    `<p>${escapeHtml(`Scope: ${doc.scope}.`)}</p>`,
    `<p>${escapeHtml(`${doc.items.length} shown finding(s) with a plan. Report digest ${doc.digest.slice(0, 12)}.`)}</p>`,
    ...doc.items.map((item) =>
      [
        `<section><h2>${escapeHtml(item.sentence)}</h2>`,
        `<p>${escapeHtml(`${item.severity}, ${item.surface}, fingerprint ${item.fingerprint}`)}</p>`,
        `<pre>${escapeHtml(lines(item.plan).join("\n"))}</pre>`,
        item.files.length ? `<p>${escapeHtml(`Files: ${item.files.map((file) => `${item.folder}/${file}`).join(", ")}`)}</p>` : "",
        item.applied ? `<p>${escapeHtml(`GitHub: ${appliedLine(item.applied)}`)}</p>` : "",
        "</section>",
      ].join(""),
    ),
    "</main>",
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

function appliedLine(action: ApplyAction): string {
  switch (action.action) {
    case "planned":
      return `dry run, ${action.writes} write(s) planned`;
    case "skipped":
      return `skipped: ${action.why}`;
    default:
      return `${action.action} on ${action.repo}${action.number !== undefined ? ` #${action.number}` : ""}`;
  }
}

/** A write GitHub refused, as opposed to a plan with nothing to send. */
function refused(action: ApplyAction): boolean {
  return action.action === "skipped" && /^the token may not /.test(action.why);
}

/** The library entry. Returns the exit code. */
export async function runFix(argv: readonly string[], runtime: RuntimeContext, io: CommandIo): Promise<number> {
  let parsed: ParsedArgs;
  let report: JudgedReport;
  let repo: RepoRef | undefined;
  const last = (name: string): string | undefined => parsed.values.get(name)?.at(-1);
  try {
    parsed = parseArgs(argv, FIX_FLAGS, "fix");
    if (parsed.positionals.length !== 1) throw new UsageError("lockstep fix takes one report.json");
    report = readJudgedReport(parsed.positionals[0]!, runtime.cwd);
    if (last("--repo") !== undefined) repo = parseRepoFlag(last("--repo")!);
    if (parsed.booleans.has("--write") && !repo) throw new UsageError("--write sends pull requests and issues to --repo; give --repo owner/name");
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.err(`${error.message}\n${USAGE}\n`);
    return 2;
  }

  if (parsed.booleans.has("--rescore")) {
    const [{ score }, { canonicalJson }] = await Promise.all([import("../org/judged/score.js"), import("../corpus-registry.js")]);
    io.out(`${canonicalJson(score(report.checks, report.tool.scoreAlgorithm))}\n`);
    return 0;
  }

  const wanted = parsed.values.get("--finding") ?? [];
  const shown = report.findings.filter((row) => row.disposition === "shown" && row.fix);
  const unknown = wanted.filter((print) => !shown.some((row) => row.finding.fingerprint === print));
  if (unknown.length) {
    io.err(`lockstep fix: no shown finding with a plan has fingerprint ${unknown.join(", ")}\n`);
    return 2;
  }
  const scope = wanted.length ? shown.filter((row) => wanted.includes(row.finding.fingerprint)) : shown;
  let plans = new Map(scope.map((row) => [row.finding.fingerprint, row.fix!] as const));
  if (parsed.booleans.has("--prove")) {
    const { proveTests, DEFAULT_PROVE_IMAGE } = await import("../org/fix/prove.js");
    // Only in a container with no network (decision D4): no flag runs published code on this machine.
    plans = await proveTests(plans, runtime, { where: "container", image: DEFAULT_PROVE_IMAGE, timeoutMs: 120_000, maxProofs: 40 });
  }

  const [{ findingSentence, fixLines }, { CSS }] = await Promise.all([import("../org/report/judged-wording.js"), import("../org/report/html.js")]);
  const dir = resolve(runtime.cwd, last("--out") ?? "lockstep-fix");
  const items: FixItem[] = scope.map((row) => {
    const plan = plans.get(row.finding.fingerprint)!;
    const folder = `fix/${row.finding.fingerprint}`;
    return { fingerprint: row.finding.fingerprint, kind: row.kind, surface: row.surface, severity: row.shownSeverity ?? row.finding.severity, sentence: findingSentence(row), plan, folder, files: planFiles(plan).map((file) => file.name) };
  });

  let exit = 0;
  if (repo) {
    const [{ applyFix }, { sameRepo, surfaceRepoOf }] = await Promise.all([import("../org/fix/apply.js"), import("../org/fix/repo.js")]);
    let github: GitHubClient;
    try {
      github = await githubFor(runtime, { write: parsed.booleans.has("--write"), ...(last("--token-env") !== undefined ? { tokenEnv: last("--token-env")! } : {}) });
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      io.err(`${error.message}\n`);
      return 2;
    }
    for (const item of items) {
      const finding = scope.find((row) => row.finding.fingerprint === item.fingerprint)!;
      // A finding on a surface of another repository never goes to --repo (review R4): it is skipped and named, as
      // the dashboard sends it to its own repository. A folder typed in the fleet door has no repository: --repo is it.
      const own = surfaceRepoOf([report.facts.inventory], finding.surface);
      if (own && !sameRepo(own, repo)) {
        item.applied = { action: "skipped", why: `${finding.surface} is in ${own.owner}/${own.repo}, not in --repo ${repo.owner}/${repo.repo}; run lockstep fix with --repo ${own.owner}/${own.repo} for it` };
        continue;
      }
      try {
        item.applied = await applyFix(finding, item.plan, github, repo, { write: parsed.booleans.has("--write") });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // 401 and 403 are GitHub saying no to this token; anything else (a timeout, a 5xx) is a write that did not happen.
        const denied = error instanceof Error && "status" in error && (error.status === 401 || error.status === 403);
        item.applied = { action: "skipped", why: denied ? `the token may not write to ${repo.owner}/${repo.repo}: ${message}` : `could not write to ${repo.owner}/${repo.repo}: ${message}` };
        exit = 2;
      }
      if (refused(item.applied)) exit = 2;
    }
  }

  writePlanFolders(dir, items.map((item) => ({ fingerprint: item.fingerprint, plan: item.plan })));
  const doc = {
    schema: FIX_REPORT_SCHEMA,
    org: report.facts.inventory.org,
    report: { digest: report.digest, generatedAt: report.generatedAt },
    scope: scopeLine(report),
    ...(repo ? { github: { repo: `${repo.owner}/${repo.repo}`, write: parsed.booleans.has("--write") } } : {}),
    items: items.map(({ plan, ...rest }) => ({ ...rest, plan: { kind: plan.kind, ...(plan.kind === "failingTest" ? { file: plan.file, runsWith: plan.runsWith, proof: plan.proof } : {}), ...(plan.kind === "wireRepro" ? { check: plan.check } : {}), ...(plan.kind === "regeneratePr" ? { command: plan.command } : {}), ...(plan.kind === "none" ? { why: plan.why } : {}) } })),
  };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "fix-report.json"), `${JSON.stringify(doc, null, 2)}\n`);
  writeFileSync(join(dir, "fix-report.html"), fixReportHtml({ org: doc.org, digest: report.digest, scope: doc.scope, items }, fixLines).replace("__CSS__", CSS));
  io.err(`wrote ${join(dir, "fix-report.json")}, fix-report.html and ${items.length} plan folder(s)\n`);
  const lines = [`${items.length} shown finding(s) with a plan. Scope: ${doc.scope}.`];
  for (const item of items) {
    lines.push(`- ${item.sentence} [${item.severity}] ${item.fingerprint}`);
    for (const line of fixLines(item.plan)) lines.push(`    ${line}`);
    if (item.applied) lines.push(`    GitHub: ${appliedLine(item.applied)}`);
  }
  io.out(`${lines.join("\n")}\n`);
  return exit;
}

export async function run({ argv, runtime, stdout, stderr }: CommandContext): Promise<number> {
  return runFix(argv, runtime, { out: (text) => void stdout.write(text), err: (text) => void stderr.write(text) });
}
