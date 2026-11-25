import { readFileSync } from "node:fs";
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
import { deriveCases } from "../cases/derive.js";
import { readRunDir, RUN_FILE } from "../engine/evidence.js";
import { judgeRun } from "../engine/rejudge.js";
import type { RunManifest } from "../engine/types.js";
import { formatSelfTest, runSelfTest } from "../selftest/run.js";
import { readExchanges, EXCHANGES_FILE } from "../targets/replay.js";
import { exportRun } from "../verdict/export.js";
import { buildAccessReport, renderAccessHtml } from "../verdict/report.js";
import type { ExportedTest, Verdict } from "../verdict/types.js";
import { CHECK_FLAGS } from "./index.js";
import { resolve } from "node:path";
import { omissionLine } from "../adapter.js";
import { parseOmissionThreshold } from "../check-coverage.js";
import { checkJson, formatCheck, localFlagConflict, runLocalCheck } from "../check.js";
import type { EmulatorFixtureEvidence } from "../emulator-driver.js";
import { formatCannotJudge, judgeCheckScope, judgeOracleCheck } from "../exit-policy.js";
import { clientClassName } from "../legacy-emit/plan.js";
import { viewKitFiles } from "../kit/generate.js";
import { readGraph } from "../graph/serialize.js";
import { toLegacyIr } from "../graph/legacy.js";
import { compare, formatReport, runHttp, runPython, runTs, type Step } from "../harness.js";
import { formatOracleCheck, runOracleCheck, withEmulator as withLegacyEmulator } from "../oracle-check.js";
import { withEmulator } from "../emulator-driver.js";
import { splitWaivedOmissions } from "../overlay.js";
import { loadRawSpec } from "../raw-oracle.js";
import { isSpecUrl } from "../spec-source.js";
import { arg, argsAll, parseHeaders, positiveNumberFlag, usage } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { loadProjectApi, mcpModeOf, projectOf, refuseStub, remoteRefOptions, reportJudgment, sources, specRef } from "./shared.js";
import { specFrom } from "./shared.js";
import { exitAfterOutput } from "./exit.js";

/** `check --ir file --base-url url --gen dir`: the first check, kept for its callers. */
async function checkIr(argv: string[]): Promise<void> {
  const irPath = arg("--ir", argv);
  const baseUrl = arg("--base-url", argv);
  const gen = arg("--gen", argv);
  if (!irPath || !baseUrl || !gen) usage();
  // graph.ndjson, or an older kit's ir.json, which readGraph migrates.
  const ir = toLegacyIr(readGraph(readFileSync(resolve(irPath), "utf8")));
  if (ir.omitted?.length) {
    throw new Error([
      "check --ir refuses an incomplete IR:",
      ...ir.omitted.map((row) => `- ${omissionLine(row)}`),
    ].join("\n"));
  }
  const resource = ir.resources[0];
  const get = resource?.operations.find((op) => op.kind === "get");
  const list = resource?.operations.find((op) => op.kind === "list");
  const create = resource?.operations.find((op) => op.kind === "create");
  if (!get || !list || !create) throw new Error("need list/get/create on first resource");
  const created = await fetch(new URL(create.path, baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "ada@example.com", name: "Ada" }),
  }).then((r) => r.json()) as { id: string };
  const steps: Step[] = [
    { name: "list", operationId: list.id, args: {} },
    { name: "get", operationId: get.id, args: { id: created.id } },
  ];
  const http = await runHttp(ir, steps, baseUrl);
  const ts = await runTs(resolve(gen, "sdk.ts"), clientClassName(ir), ir, steps, baseUrl);
  const py = await runPython(resolve(gen, "sdk.py"), clientClassName(ir), ir, steps, baseUrl);
  const report = compare(http, [...ts, ...py], ir.schemas);
  process.stdout.write(formatReport(report));
  return exitAfterOutput(report.ok ? 0 : 1);
}

/** The engine this command ran on before the evidence engine. Reachable as `check --legacy` until the delete stage. */
async function legacyRun({ argv }: CommandContext): Promise<void> {
  if (arg("--ir", argv)) return checkIr(argv);
  const project = projectOf(argv);
  const stub = refuseStub("check", argv, project);
  const ir = loadProjectApi(argv);
  const scope = judgeCheckScope(ir);
  if (scope) {
    process.exitCode = reportJudgment(scope);
    return;
  }
  const limitRaw = arg("--limit", argv);
  const limit = positiveNumberFlag("--limit", limitRaw, true) ?? 20;
  const against = arg("--against", argv);
  const emulate = arg("--emulate", argv);
  // The corpus harness reads this verdict off a pipe, so every exit below sets
  // the status and returns: process.exit() would drop the tail of a verdict
  // larger than the 64 KiB pipe buffer and read back as a missing verdict.
  const waiveOmissions = project?.overlay?.waiveOmissions;
  const refused = splitWaivedOmissions(ir.omitted, waiveOmissions).refused.length > 0;
  const files = refused
    ? undefined
    : viewKitFiles(ir, { project: project ?? null, mcpMode: mcpModeOf(argv, project) });
  const conflict = localFlagConflict(argv);
  if (conflict) {
    process.stderr.write(`${conflict}\n`);
    process.exitCode = 2;
    return;
  }
  if (against || emulate) {
    const opts = { limit, files, token: arg("--token", argv), headers: parseHeaders(argv), waiveOmissions };
    const runAgainst = (url: string, evidence?: EmulatorFixtureEvidence) => runOracleCheck(ir, url, {
      ...opts,
      source: evidence
        ? { kind: "emulator-fixture" as const, service: evidence.service, evidence }
        : emulate
          ? { kind: "emulator-fixture" as const, service: emulate }
          : { kind: "independent-http" as const },
    });
    // A refused IR never contacts the oracle, so do not stand an emulator up for it.
    const report = emulate && !refused ? await withLegacyEmulator(emulate, runAgainst) : await runAgainst(against ?? `emulator:${emulate}`);
    process.stdout.write(formatOracleCheck(report));
    if (stub.stub) process.stdout.write("Checked the init placeholder (--allow-stub). This result says nothing about your API.\n");
    process.exitCode = reportJudgment(judgeOracleCheck(report, refused));
    return;
  }
  try {
    parseOmissionThreshold(arg("--max-omitted", argv));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
    return;
  }
  // The oracle reads the document itself, never the IR: see src/raw-oracle.ts.
  const rawSpecPath = specFrom(argv, project);
  const report = await runLocalCheck(ir, {
    limit,
    files: files ?? viewKitFiles(ir, { project: project ?? null, mcpMode: mcpModeOf(argv, project) }),
    waiveOmissions,
    rawSpec: loadRawSpec(
      rawSpecPath,
      project?.overlay,
      remoteRefOptions(),
      isSpecUrl(rawSpecPath) && sources.has(rawSpecPath) ? sources.read(rawSpecPath) : undefined,
    ),
    maxOmitted: arg("--max-omitted", argv),
    sweep: !argv.includes("--no-sweep"),
    requireOracle: argv.includes("--require-oracle"),
  });
  if (argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(checkJson(ir, report), null, 2)}\n`);
  } else {
    process.stdout.write(formatCheck(report));
    if (stub.stub) process.stdout.write("Checked the init placeholder (--allow-stub). This result says nothing about your API.\n");
  }
  process.exitCode = report.ok ? 0 : 1;
}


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
  if (argv.includes("--no-sweep")) return "check --no-sweep was removed: every operation gets its cases; use --limit <cases> to send fewer.";
  if (argv.includes("--require-oracle")) return "check --require-oracle was removed: requests and responses are always judged against the raw document.";
  if (argv.includes("--header")) return "check --header is not supported: a credential comes from --token-env <NAME> or the project's token env, and is placed where the spec declares it.";
  if (argv.includes("--mcp")) return "check --mcp is not supported: set the MCP mode in lockstep.yaml, or generate the kit and pass --kit <dir>.";
  for (const flag of ["--published"]) if (argv.includes(flag)) return `check ${flag} is not available in this build.`;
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

/**
 * `--evolve`: the plan with the forward-compat cases added (an unknown field, a new enum value, a
 * dropped optional field, an unknown union variant, an int64 above 2^53). They are answers only a
 * script can give, so they exist on the stand-in alone. Only operations the plan already has a case
 * for get them (so --limit and --scenarios keep their meaning), and a case the plan already holds
 * (a case file written with --evolve) is not added twice.
 */
function withEvolveCases(plan: CheckPlan): CheckPlan {
  const held = new Set(plan.cases.cases.map((one) => one.id));
  const operations = new Set(plan.cases.cases.map((one) => one.operationKey));
  const extra = deriveCases(plan.contract, { seed: plan.seed, sources: ["forward-compat"] }).cases.filter((one) => !held.has(one.id) && operations.has(one.operationKey));
  return extra.length === 0 ? plan : { ...plan, cases: { ...plan.cases, cases: [...plan.cases.cases, ...extra] } };
}

/**
 * `--evolve=gate`: the run judged again from its own directory with LS-DEC-FORWARD-COMPAT as a
 * code that fails a run. The tier goes into run.json, so judging the directory later (`rejudge`,
 * `check --replay`) reads the same rule. `runCheck` has no option for a tier yet; when it has one
 * this function goes away.
 */
function gateForwardCompat(plan: CheckPlan, verdict: Verdict): Verdict {
  const data = readRunDir(plan.runDir);
  if (!data.manifest.judge) return verdict;
  const manifest: RunManifest = { ...data.manifest, judge: { ...data.manifest.judge, tiers: { ...data.manifest.judge.tiers, [FORWARD_COMPAT]: "gating" } } };
  writeFileSync(join(plan.runDir, RUN_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  const judged = judgeRun({ ...data, manifest }, plan.contract).verdict;
  // What the run itself noted (subjects that did not start, engine health) is not in the rows.
  const notes = [...judged.notes, ...verdict.notes.filter((note) => !judged.notes.includes(note))];
  return { ...judged, notes };
}

/** `--record`: a test per failing finding under <run dir>/exports, in the language of the subject it names. */
function exportsOf(plan: CheckPlan, verdict: Verdict): Record<string, ExportedTest[]> {
  if (verdict.gating.length === 0) return {};
  try {
    const data = readRunDir(plan.runDir);
    const calls = data.rows.flatMap((row) => (row.kind === "call" ? [{ subject: row.subject, callId: row.callId, ...(row.caseId !== undefined ? { caseId: row.caseId } : {}) }] : []));
    return exportRun(plan.runDir, { verdict, subjects: data.manifest.judge?.subjects ?? [], cases: plan.cases.cases, records: readExchanges(join(plan.runDir, EXCHANGES_FILE)), calls });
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
  if (argv.includes("--legacy")) return legacyRun({ ...ctx, argv: argv.filter((value) => value !== "--legacy") });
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

  /* ---- the project and the spec */
  const project = projectOf(argv);
  refuseStub("check", argv, project);
  const named = plainArgs(argv)[0];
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
    ...(subjects.length ? { subjects } : {}),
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
    ...(reportPath !== undefined ? { report: resolve(cwd, reportPath) } : {}),
    ...(emulate !== undefined ? { emulate } : {}),
    ...(credentialName(argv, runtime, project?.tokenEnv) !== undefined ? { credential: credentialName(argv, runtime, project?.tokenEnv)! } : {}),
    tool: "check",
  });

  const once = async (url: string | undefined): Promise<number> => {
    const options = build(url);
    const planned = await planCheck(options, runtime);
    if ("cannotJudge" in planned) return cannotJudge(planned.cannotJudge);
    const plan = options.evolve ? withEvolveCases(planned) : planned;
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
    if (evolveGate) verdict = gateForwardCompat(plan, verdict);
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
