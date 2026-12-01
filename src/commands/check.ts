import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { formatCaseFile } from "../cases/derive.js";
import { CASES_FILE } from "../cases/types.js";
import { planCheck } from "../engine/plan.js";
import { runCheck, teardownRun } from "../engine/run.js";
import type { CheckOptions, CheckPlan } from "../engine/types.js";
import { projectLoadOptions } from "../kit/inputs.js";
import type { RuntimeContext } from "../runtime/context.js";
import { BASELINE_FILE, loadBaseline, writeBaseline } from "../suppress/baseline.js";
import { exitCodeOf, formatVerdict, nextBaseline } from "../verdict/verdict.js";
import { readRunDir } from "../engine/evidence.js";
import { crossTable, formatCross } from "../verdict/cross.js";
import { formatSelfTest, runSelfTest } from "../selftest/run.js";
import { readExchanges, EXCHANGES_FILE } from "../targets/replay.js";
import { exportRun } from "../verdict/export.js";
import { buildAccessReport, renderAccessHtml } from "../verdict/report.js";
import type { ExportedTest, Verdict } from "../verdict/types.js";
import { CHECK_FLAGS } from "./index.js";
import { resolve } from "node:path";
import { formatCannotJudge } from "../exit-policy.js";
import { withEmulator } from "../emulator-driver.js";
import { isSpecUrl } from "../spec-source.js";
import { arg, argsAll } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { projectOf, refuseStub, remoteRefOptions, sources, specRef } from "./shared.js";
import { CONTROL_ID } from "../subjects/control.js";
import type { PublishedRef } from "../subjects/types.js";

/* ------------------------------------------------------------------------------------------------
 * lockstep check, on the evidence engine (src/engine).
 * ---------------------------------------------------------------------------------------------- */

const VALUE_NAMES = new Set(CHECK_FLAGS.filter((flag) => flag.kind === "value").map((flag) => flag.name as string));

/** The arguments that are not flags and not a flag's value, read with this command's own flag list. */
function plainArgs(argv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i]!;
    if (VALUE_NAMES.has(value)) i += 1;
    else if (!value.startsWith("-")) out.push(value);
  }
  return out;
}

function refuse(message: string): number {
  process.stderr.write(`${message}\n`);
  return 2;
}

/** The message every command prints when it cannot judge (docs/cli.md, exit codes): the reason, then what to run next. Exit 2. */
function cannotJudge(reason: string): number {
  process.stderr.write(formatCannotJudge({ command: "check", reason: reason.replace(/[.\s]+$/, ""), next: ["lockstep check --plan    what would be sent, without sending it", "lockstep help check"] }));
  return 2;
}

/** A flag the engine does not take: the message names what to use instead. Never ignored (DESIGN decision 7). */
function removedFlag(argv: readonly string[]): string | undefined {
  if (argv.includes("--ir")) return "check --ir was removed: a graph file holds no raw document to judge against. Pass the spec, and --kit <dir> for a kit that is already generated.";
  const gen = argv.indexOf("--gen");
  if (gen >= 0) {
    const next = argv[gen + 1];
    if (next !== undefined && !next.startsWith("-") && plainArgs(argv).length > 1) return "check --gen <dir> was removed: use --kit <dir> for a kit that is already generated; --gen alone generates one into scratch.";
  }
  if (argv.includes("--legacy")) return "check --legacy was removed: the engine before the evidence engine is deleted. Run lockstep check; its JSON is lockstep.check/v3.";
  if (argv.includes("--no-sweep")) return "check --no-sweep was removed: every operation gets its cases; use --limit <cases> to send fewer.";
  if (argv.includes("--require-oracle")) return "check --require-oracle was removed: requests and responses are always judged against the raw document.";
  if (argv.includes("--header")) return "check --header is not supported: a credential comes from --token-env <NAME> or the project's token env, and is placed where the spec declares it.";
  if (argv.includes("--mcp")) return "check --mcp is not supported: set the MCP mode in lockstep.yaml, or generate the kit and pass --kit <dir>.";
  return undefined;
}

function numberFlag(name: string, argv: string[], options: { integer?: boolean } = {}): number | undefined | { bad: string } {
  const raw = arg(name, argv);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || (options.integer !== false && !Number.isInteger(value))) return { bad: `${name} takes a positive ${options.integer === false ? "number" : "whole number"}, got ${JSON.stringify(raw)}` };
  return value;
}

/** The name the store holds the target's credential under: the name given to --token-env, the project's own, else LOCKSTEP_TOKEN. */
function credentialName(argv: string[], runtime: RuntimeContext, projectName: string | undefined): string | undefined {
  const injected = arg("--token", argv);
  if (injected !== undefined) {
    if (runtime.creds.get("stdin")) return "stdin";
    const named = runtime.env.names().find((name) => runtime.env.get(name) === injected && runtime.creds.get(name) !== undefined);
    if (named !== undefined) return named;
  }
  for (const name of [projectName, "LOCKSTEP_TOKEN"]) if (name !== undefined && runtime.creds.get(name) !== undefined) return name;
  return undefined;
}

/** The code a forward-compat case raises when the subject throws on it, and the flag that makes it fail a run. */
const FORWARD_COMPAT = "LS-DEC-FORWARD-COMPAT";
const EVOLVE_GATE = "--evolve=gate";

/** `--record`: a test per failing finding under <run dir>/exports, in the language of the subject it names. */
function exportsOf(plan: CheckPlan, verdict: Verdict): Record<string, ExportedTest[]> {
  if (verdict.gating.length === 0) return {};
  try {
    const data = readRunDir(plan.runDir);
    const calls = data.rows.flatMap((row) => (row.kind === "call" ? [{ subject: row.subject, callId: row.callId, ...(row.caseId !== undefined ? { caseId: row.caseId } : {}) }] : []));
    return exportRun(plan.runDir, { verdict, subjects: data.manifest.judge?.subjects ?? [], cases: plan.cases.cases, records: readExchanges(join(plan.runDir, EXCHANGES_FILE)), calls, contract: plan.contract });
  } catch {
    // An export is a convenience on top of the verdict: a run that cannot be read back still has its verdict.
    return {};
  }
}

function planText(plan: CheckPlan, options: CheckOptions): string {
  const lines: string[] = [];
  const target = plan.target;
  lines.push(`lockstep check, the plan (nothing was sent)`);
  lines.push(`spec       ${options.spec ?? ""} (${plan.contract.keys().length} operations)`);
  lines.push(`subjects   ${[...(plan.subjectIds ?? []), "control"].join(", ")}${plan.kit ? ` (${plan.kit.source} kit${plan.kit.dir ? ` in ${plan.kit.dir}` : ""})` : ""}`);
  if (target.kind === "live") {
    const policy = target.policy;
    lines.push(`target     ${target.baseUrl}, ${policy.mode === "read-only" ? "read-only: only GET and HEAD are sent" : `writes allowed to ${policy.hostAllow.join(", ")}; deletes only of what this run creates`}`);
    lines.push(`budget     at most ${policy.budget.maxRequests} requests, ${policy.budget.maxRps} per second${policy.tagRequests ? `, tagged ${policy.runTag}` : ", not tagged"}`);
    lines.push(`evidence   ${policy.keepValues ? "response values are kept" : "shapes and salted hashes of bodies, not values"}`);
  } else if (target.kind === "replay") lines.push(`target     the recording ${target.from}`);
  else lines.push("target     the stand-in (a local server that answers from the spec)");
  lines.push(`cases      ${plan.cases.cases.length} (${plan.cases.skipped.length} operations have none)`);
  const kinds = new Map<string, number>();
  for (const flow of plan.flows.flows) kinds.set(flow.kind, (kinds.get(flow.kind) ?? 0) + 1);
  lines.push(`flows      ${plan.flows.flows.length}${kinds.size ? ` (${[...kinds].map(([kind, n]) => `${n} ${kind}`).join(", ")})` : ""}; ${plan.flows.unplanned.length} operations are in no flow`);
  lines.push(`requests   about ${plan.requestsPlanned.read} reads and ${plan.requestsPlanned.write} writes over all subjects`);
  const reasons = new Map<string, number>();
  for (const row of plan.flows.unplanned) reasons.set(row.reason, (reasons.get(row.reason) ?? 0) + 1);
  for (const [reason, n] of reasons) lines.push(`  not planned (${reason}): ${n}`);
  for (const note of plan.notes ?? []) lines.push(`  note: ${note}`);
  return `${lines.join("\n")}\n`;
}

export async function run(ctx: CommandContext): Promise<number | void> {
  const { argv, runtime } = ctx;
  const removed = removedFlag(argv);
  if (removed) return refuse(removed);

  /* ---- flags that only mean something together */
  const baseUrl = arg("--base-url", argv);
  const against = arg("--against", argv);
  const emulate = arg("--emulate", argv);
  const replay = arg("--replay", argv);
  const teardownDir = arg("--teardown", argv);
  const allowWrites = argsAll("--allow-writes", argv);
  if (baseUrl !== undefined && against !== undefined && baseUrl !== against) return refuse("--base-url and --against name the same thing; pass one of them.");
  const liveUrl = baseUrl ?? against;
  if ([liveUrl, emulate, replay].filter((value) => value !== undefined).length > 1) return refuse("--base-url (or --against), --emulate and --replay each name the target; pass one of them.");
  const isLive = liveUrl !== undefined || emulate !== undefined;
  for (const flag of ["--allow-writes", "--max-requests", "--rps", "--keep-values", "--trust-subjects", "--no-tag", "--teardown"]) {
    if (argv.includes(flag) && !isLive) return refuse(`${flag} is about a live target: it needs --base-url <url>.`);
  }
  const evolveGate = argv.includes(EVOLVE_GATE);
  const evolve = evolveGate || argv.includes("--evolve");
  if (evolve && (isLive || replay !== undefined)) return refuse("--evolve adds answers only the stand-in can give (a field the spec does not have yet): it cannot be used with --base-url, --emulate or --replay.");
  const reportPath = arg("--report", argv);
  if (argv.includes("--self-test") && (argv.includes("--plan") || teardownDir !== undefined)) return refuse("--self-test plants lies on a run: it cannot be used with --plan or --teardown.");
  if (argv.includes("--kit") && argv.includes("--gen")) return refuse("--kit names a kit that exists and --gen generates one; pass one of them.");
  const updating = argv.includes("--update-baseline");
  const reason = arg("--reason", argv);
  if (updating && !reason?.trim()) return refuse("--update-baseline needs --reason <text>: a baseline entry says why the finding is accepted.");
  for (const flag of ["--reason", "--ticket", "--expires"]) if (argv.includes(flag) && !updating) return refuse(`${flag} belongs to --update-baseline.`);
  const expires = arg("--expires", argv);
  if (expires !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(expires)) return refuse(`--expires takes a date (YYYY-MM-DD), got ${JSON.stringify(expires)}`);
  if (teardownDir !== undefined && allowWrites.length === 0) return refuse("--teardown removes resources, which is a write: name the host with --allow-writes <host>.");

  const numbers: Record<string, number | undefined> = {};
  for (const [name, integer] of [["--seed", true], ["--limit", true], ["--max-requests", true], ["--rps", false]] as const) {
    const read = numberFlag(name, argv, { integer });
    if (read !== undefined && typeof read !== "number") return refuse(read.bad);
    numbers[name] = read;
  }
  const subjects = argsAll("--subject", argv);
  const publishedRefs: PublishedRef[] = [];
  // Loaded only for a run that names a package: it brings the reader with it.
  const published = argsAll("--published", argv).length > 0 ? await import("../subjects/published.js") : undefined;
  for (const text of argsAll("--published", argv)) {
    const ref = published!.parsePublishedRef(text, process.cwd());
    if ("bad" in ref) return refuse(ref.bad);
    publishedRefs.push(ref);
  }
  if (publishedRefs.length > 0) {
    // A published package is compared with the spec and with the other packages of the run, not with a kit.
    for (const flag of ["--kit", "--gen", "--self-test"]) if (argv.includes(flag)) return refuse(`${flag} is about a Lockstep kit; --published compares published packages. Run them in separate checks.`);
    if (subjects.some((id) => id !== CONTROL_ID)) return refuse("--subject names kit surfaces; with --published the subjects are the packages (and the control).");
  }

  /* ---- the project and the spec */
  const project = projectOf(argv);
  refuseStub("check", argv, project);
  // --spec <file> is the first argument by name; both given must name one spec.
  const positional = plainArgs(argv)[0];
  const flagged = arg("--spec", argv);
  if (positional !== undefined && flagged !== undefined && specRef(positional) !== specRef(flagged)) return refuse(`--spec ${flagged} and the spec argument ${positional} name two specs; pass one of them.`);
  const named = flagged ?? positional;
  const spec = named !== undefined ? specRef(named) : project?.spec;
  if (spec === undefined) return refuse("Need an OpenAPI file, or api.spec in lockstep.yaml. Run lockstep help check.");
  const remote = remoteRefOptions();
  const text = isSpecUrl(spec) && sources.has(spec) ? sources.read(spec) : undefined;
  const cwd = process.cwd();

  const build = (url: string | undefined): CheckOptions => ({
    spec,
    cwd,
    load: { ...projectLoadOptions(project), ...(remote ?? {}), ...(text !== undefined ? { text } : {}) },
    ...(arg("--kit", argv) !== undefined ? { kit: arg("--kit", argv)! } : {}),
    ...(argv.includes("--gen") ? { gen: true } : {}),
    ...(publishedRefs.length > 0 ? { subjects: [CONTROL_ID], published: publishedRefs, extra: published!.publishedExtra(publishedRefs) } : subjects.length ? { subjects } : {}),
    ...(url !== undefined ? { baseUrl: url } : {}),
    ...(allowWrites.length ? { allowWrites } : {}),
    ...(replay !== undefined ? { replay } : {}),
    ...(arg("--record", argv) !== undefined ? { record: arg("--record", argv)! } : {}),
    ...(arg("--scenarios", argv) !== undefined ? { scenarios: arg("--scenarios", argv)! } : {}),
    ...(arg("--cases", argv) !== undefined ? { cases: arg("--cases", argv)! } : {}),
    ...(argv.includes("--write-cases") ? { writeCases: true } : {}),
    ...(numbers["--seed"] !== undefined ? { seed: numbers["--seed"] } : {}),
    ...(numbers["--limit"] !== undefined ? { limit: numbers["--limit"] } : {}),
    ...(numbers["--max-requests"] !== undefined ? { maxRequests: numbers["--max-requests"] } : {}),
    ...(numbers["--rps"] !== undefined ? { rps: numbers["--rps"] } : {}),
    ...(arg("--baseline", argv) !== undefined ? { baseline: resolve(cwd, arg("--baseline", argv)!) } : {}),
    ...(updating ? { updateBaseline: { reason: reason!, ...(arg("--ticket", argv) !== undefined ? { ticket: arg("--ticket", argv)! } : {}), ...(expires !== undefined ? { expires } : {}) } } : {}),
    ...(argv.includes("--plan") ? { planOnly: true } : {}),
    ...(teardownDir !== undefined ? { teardown: teardownDir } : {}),
    ...(arg("--max-omitted", argv) !== undefined ? { maxOmitted: arg("--max-omitted", argv)! } : {}),
    ...(argv.includes("--json") ? { json: true } : {}),
    ...(argv.includes("--keep-values") ? { keepValues: true } : {}),
    ...(argv.includes("--trust-subjects") ? { trustSubjects: true } : {}),
    ...(argv.includes("--no-tag") ? { noTag: true } : {}),
    ...(argv.includes("--self-test") ? { selfTest: true } : {}),
    ...(evolve ? { evolve: true } : {}),
    ...(evolveGate ? { tiers: { [FORWARD_COMPAT]: "gating" as const } } : {}),
    ...(project?.generateOut !== undefined ? { kitOut: project.generateOut } : {}),
    ...(reportPath !== undefined ? { report: resolve(cwd, reportPath) } : {}),
    ...(emulate !== undefined ? { emulate } : {}),
    ...(credentialName(argv, runtime, project?.tokenEnv) !== undefined ? { credential: credentialName(argv, runtime, project?.tokenEnv)! } : {}),
    tool: "check",
  });

  const once = async (url: string | undefined): Promise<number> => {
    const options = build(url);
    const plan = await planCheck(options, runtime);
    if ("cannotJudge" in plan) return cannotJudge(plan.cannotJudge);
    if (options.planOnly) {
      process.stdout.write(options.json ? `${JSON.stringify({ schema: "lockstep.check-plan/v1", subjects: [...(plan.subjectIds ?? []), "control"], target: plan.target, cases: plan.cases.cases.length, skipped: plan.cases.skipped, flows: plan.flows.flows.map((flow) => ({ id: flow.id, kind: flow.kind, writes: flow.writes, steps: flow.steps.map((step) => step.operationKey), teardown: flow.teardown.map((step) => step.operationKey) })), unplanned: plan.flows.unplanned, requestsPlanned: plan.requestsPlanned, notes: plan.notes ?? [] }, null, 2)}\n` : planText(plan, options));
      return 0;
    }
    if (options.teardown !== undefined) {
      const report = await teardownRun(resolve(cwd, options.teardown), plan, runtime);
      process.stdout.write(options.json ? `${JSON.stringify(report, null, 2)}\n` : `teardown: ${report.removed} removed, ${report.failed.length} failed, ${report.skipped} have no delete operation\n`);
      return report.failed.length > 0 ? 1 : 0;
    }
    if (options.writeCases) writeFileSync(join(cwd, CASES_FILE), formatCaseFile(plan.cases));
    let verdict = await runCheck(plan, options, runtime);
    // Two or more published packages: the cross-SDK table, from what the run wrote.
    const compared = (options.extra?.ids ?? []).filter((id) => verdict.run.judge?.counted.includes(id));
    if (options.published && compared.length >= 2 && verdict.run.judge?.valuesKept !== false) {
      try {
        verdict = { ...verdict, cross: crossTable(readRunDir(plan.runDir), [...verdict.findings, ...verdict.quarantined], compared, plan.contract) };
      } catch (error) {
        verdict = { ...verdict, notes: [...verdict.notes, `the cross-SDK table could not be built: ${error instanceof Error ? error.message : String(error)}`] };
      }
    } else if (options.published && compared.length >= 2) {
      verdict = { ...verdict, notes: [...verdict.notes, "the cross-SDK table needs response values: on a live target pass --keep-values"] };
    }
    const selfTest = options.selfTest ? await runSelfTest(plan, options, runtime) : undefined;
    if (selfTest) verdict = { ...verdict, selfTest };
    const exported = options.record !== undefined ? exportsOf(plan, verdict) : {};
    if (options.report !== undefined) {
      mkdirSync(dirname(options.report), { recursive: true });
      writeFileSync(options.report, renderAccessHtml(buildAccessReport(verdict, plan.runDir, { spec, exported })));
    }
    if (options.updateBaseline) {
      const path = options.baseline ?? join(cwd, BASELINE_FILE);
      const before = existsSync(path) ? loadBaseline(path) : { schema: "lockstep.baseline/v1" as const, entries: [] };
      writeBaseline(path, nextBaseline(verdict, before, verdict.run.startedAt.slice(0, 10), options.updateBaseline));
    }
    const tests = Object.values(exported).flat();
    const listed = tests.filter((test, index) => tests.findIndex((other) => other.path === test.path) === index).map(({ kind, path, runWith }) => ({ kind, path, runWith }));
    if (options.json) process.stdout.write(`${JSON.stringify(listed.length > 0 ? { ...verdict, exported: listed } : verdict, null, 2)}\n`);
    else {
      process.stdout.write(formatVerdict(verdict));
      if (verdict.cross) process.stdout.write(`\n${formatCross(verdict.cross)}`);
      if (selfTest) process.stdout.write(`\n${formatSelfTest(selfTest)}`);
      if (listed.length > 0) process.stdout.write(`\nexported tests (each fails until the finding is fixed)\n${listed.map((test) => `  ${test.kind}  ${test.path}\n    run: ${test.runWith}\n`).join("")}`);
      if (options.report !== undefined) process.stdout.write(`\nreport written to ${options.report}\n`);
    }
    return exitCodeOf(verdict);
  };

  try {
    if (emulate !== undefined) return await withEmulator(emulate, (url) => once(url));
    return await once(liveUrl);
  } catch (error) {
    return cannotJudge(runtime.creds.redact(error instanceof Error ? error.message : String(error)));
  } finally {
    await runtime.workspace.dispose().catch(() => undefined);
  }
}
