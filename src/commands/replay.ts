// lockstep replay <caseId> [--subject <id>] [--run <run dir>] [spec]
//
// One case, one subject, run again. The case comes from --cases, from the run directory of --run,
// from lockstep.cases.json in the working directory, or from the spec itself (cases are derived
// from the spec and a seed, so the same id names the same case). The target is the stand-in with
// the case's own scripted answer, or the recording of --run. It prints the request the spec
// describes for the case's input, the request the subject sent, and the findings.
//
// Exit 0: nothing fails. Exit 1: a finding that fails a run. Exit 2: the case could not be run.
// This is the command a finding's `repro.command` names.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { deriveCases } from "../cases/derive.js";
import { CASES_FILE, type WireCase } from "../cases/types.js";
import { CASES_RUN_FILE, callKey, readRunDir } from "../engine/evidence.js";
import { planCheck } from "../engine/plan.js";
import { runCheck } from "../engine/run.js";
import type { CheckOptions } from "../engine/types.js";
import { formatCannotJudge } from "../exit-policy.js";
import type { Finding } from "../findings/types.js";
import { projectLoadOptions } from "../kit/inputs.js";
import { isSpecUrl } from "../spec-source.js";
import { CONTROL_ID } from "../subjects/control.js";
import { SURFACE_MANIFEST_V2_FILE } from "../surface/manifest.js";
import type { EvidenceRecord } from "../targets/types.js";
import { bodyText, header } from "../wirekit/exchange.js";
import { exitCodeOf } from "../verdict/verdict.js";
import { REPLAY_FLAGS } from "./index.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { projectOf, refuseStub, remoteRefOptions, sources, specRef } from "./shared.js";

const VALUE_NAMES = new Set(REPLAY_FLAGS.filter((flag) => flag.kind === "value").map((flag) => flag.name as string));
const BODY_MAX = 400;

function plainArgs(argv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i]!;
    if (VALUE_NAMES.has(value)) i += 1;
    else if (!value.startsWith("-")) out.push(value);
  }
  return out;
}

function cannot(reason: string): number {
  process.stderr.write(formatCannotJudge({ command: "replay", reason: reason.replace(/[.\s]+$/, ""), next: ["lockstep check --write-cases    write the cases of this spec to lockstep.cases.json", "lockstep help replay"] }));
  return 2;
}

const clip = (text: string): string => {
  const flat = text.replace(/\s+/g, " ");
  return flat.length > BODY_MAX ? `${flat.slice(0, BODY_MAX - 3)}...` : flat;
};

function expectedLines(wireCase: WireCase): string[] {
  const expect = wireCase.expect.request;
  const lines = [`  ${expect.method.toUpperCase()} ${expect.path}${expect.query.length ? `?${expect.query.map(([name, value]) => `${name}=${value}`).join("&")}` : ""}`];
  for (const [name, pattern] of Object.entries(expect.headers)) lines.push(`  header ${name} matches ${pattern}`);
  for (const name of expect.forbid) lines.push(`  absent: ${name}`);
  if (expect.body?.json !== undefined) lines.push(`  body ${clip(JSON.stringify(expect.body.json))}`);
  else if (expect.body?.form) lines.push(`  body ${clip(expect.body.form.map(([name, value]) => `${name}=${value}`).join("&"))}`);
  else if (expect.body) lines.push(`  body of type ${expect.body.mediaType}`);
  else lines.push("  no body");
  if (expect.maxAttempts > 1) lines.push(`  at most ${expect.maxAttempts} requests`);
  return lines;
}

function observedLines(records: readonly EvidenceRecord[], redact: (text: string) => string): string[] {
  if (records.length === 0) return ["  no request was sent"];
  const lines: string[] = [];
  for (const { exchange } of records) {
    const request = exchange.request;
    lines.push(`  ${request.method.toUpperCase()} ${request.path}${request.query ? `?${redact(request.query)}` : ""}${exchange.response ? `  -> HTTP ${exchange.response.status}` : exchange.fault ? `  -> ${exchange.fault}` : "  -> no answer"}`);
    const type = header(request, "content-type");
    if (type) lines.push(`  header content-type: ${type}`);
    lines.push(request.bodyBytes > 0 ? `  body ${clip(redact(bodyText(request)))}` : "  no body");
  }
  return lines;
}

function findingLines(finding: Finding, fails: boolean): string[] {
  const lines = [`  ${finding.code} [${fails ? "fails the run" : "advisory"}] blame ${finding.blame}, subject ${finding.subject}${finding.operationKey ? `, ${finding.operationKey}` : ""}`, `    ${finding.claim}`];
  for (const item of finding.evidence.slice(0, 3)) if (item.excerpt) lines.push(`    ${item.class}: ${item.excerpt}`);
  if (finding.fix?.summary) lines.push(`    fix: ${finding.fix.summary}`);
  return lines;
}

export async function run({ argv, runtime }: CommandContext): Promise<number> {
  const [caseId, named] = plainArgs(argv);
  if (caseId === undefined) {
    process.stderr.write("Usage: lockstep replay <caseId> [--subject <id>] [--run <run dir>] [spec]\nThe case id is the one a finding prints (\"POST /v1/orders#required-only\"); quote it.\n");
    return 2;
  }
  const project = projectOf(argv);
  refuseStub("replay", argv, project);
  const spec = named !== undefined ? specRef(named) : project?.spec;
  if (spec === undefined) return cannot("no spec: name an OpenAPI file, or set api.spec in lockstep.yaml");
  const cwd = process.cwd();
  const runDir = arg("--run", argv) !== undefined ? resolve(cwd, arg("--run", argv)!) : undefined;
  if (runDir !== undefined && !existsSync(runDir)) return cannot(`--run ${arg("--run", argv)}: no such run directory`);
  const seedRaw = arg("--seed", argv);
  const seed = seedRaw === undefined ? undefined : Number(seedRaw);
  if (seed !== undefined && (!Number.isInteger(seed) || seed <= 0)) return cannot(`--seed takes a positive whole number, got ${JSON.stringify(seedRaw)}`);

  // The kit: --kit, the working directory (planCheck looks there), else the project's generate.out when a kit is in it.
  const kitFlag = arg("--kit", argv);
  const generated = project?.generateOut !== undefined && existsSync(join(project.generateOut, SURFACE_MANIFEST_V2_FILE)) ? project.generateOut : undefined;
  const kit = kitFlag ?? (existsSync(join(cwd, SURFACE_MANIFEST_V2_FILE)) ? undefined : generated);
  const subject = arg("--subject", argv) ?? "ts";
  const casesFlag = arg("--cases", argv);
  const casesFile = casesFlag !== undefined ? resolve(cwd, casesFlag) : [runDir !== undefined ? join(runDir, CASES_RUN_FILE) : undefined, join(cwd, CASES_FILE)].find((path) => path !== undefined && existsSync(path));
  const remote = remoteRefOptions();
  const text = isSpecUrl(spec) && sources.has(spec) ? sources.read(spec) : undefined;
  const options: CheckOptions = {
    spec,
    cwd,
    load: { ...projectLoadOptions(project), ...(remote ?? {}), ...(text !== undefined ? { text } : {}) },
    ...(kit !== undefined ? { kit } : {}),
    subjects: [subject],
    ...(seed !== undefined ? { seed } : {}),
    ...(casesFile !== undefined ? { cases: casesFile } : {}),
    ...(runDir !== undefined ? { replay: runDir } : {}),
    tool: "check",
  };

  try {
    const plan = await planCheck(options, runtime);
    if ("cannotJudge" in plan) return cannot(plan.cannotJudge);
    // A forward-compat case is not in a plan unless the run asked for it; the id still names it.
    const wireCase = plan.cases.cases.find((one) => one.id === caseId) ?? deriveCases(plan.contract, { seed: plan.seed, evolve: true }).cases.find((one) => one.id === caseId);
    if (!wireCase) {
      const near = plan.cases.cases.filter((one) => one.operationKey === caseId.split("#")[0]).map((one) => one.id);
      return cannot(`no case ${JSON.stringify(caseId)}${casesFile !== undefined ? ` in ${casesFile}` : " among the cases this spec gives"}${near.length ? `; cases of that operation: ${near.join(", ")}` : ""}`);
    }
    if (wireCase.mode !== "call" && subject === CONTROL_ID) return cannot(`case ${caseId} walks pages, which the control does not do; name a subject with --subject`);
    const narrowed = { ...plan, cases: { ...plan.cases, cases: [wireCase] }, flows: { flows: [], unplanned: [] } };
    // `scenarios` set: the run sends this case and nothing the engine would add (no planted faults).
    const verdict = await runCheck(narrowed, { ...options, scenarios: options.scenarios ?? "replay" }, runtime);
    const data = readRunDir(narrowed.runDir);
    const row = data.rows.find((one) => one.kind === "call" && one.subject === subject && one.caseId === wireCase.id);
    const records = row && row.kind === "call" ? (data.records.get(callKey(subject, row.callId)) ?? []) : [];
    const gating = new Set(verdict.gating);
    const notRun = !row || (row.kind === "call" && row.result.kind === "not-provable");
    const code = verdict.result === "cannot-judge" || (notRun && gating.size === 0) ? 2 : exitCodeOf(verdict);
    const redact = (value: string): string => runtime.creds.redact(value);

    if (argv.includes("--json")) {
      process.stdout.write(
        `${JSON.stringify({ schema: "lockstep.replay/v1", case: wireCase.id, operation: wireCase.operationKey, subject, target: narrowed.target.kind, expected: wireCase.expect.request, observed: records.map((record) => record.exchange), outcome: row && row.kind === "call" ? row.result : undefined, findings: verdict.findings, gating: verdict.gating, result: code === 0 ? "pass" : code === 1 ? "fail" : "cannot-judge" }, null, 2)}\n`,
      );
      return code;
    }
    const lines: string[] = [];
    lines.push(`lockstep replay: case ${wireCase.id}`);
    lines.push(`operation  ${wireCase.operationKey}`);
    lines.push(`subject    ${subject}`);
    lines.push(`target     ${narrowed.target.kind === "replay" ? `the recording ${narrowed.target.from}` : "the stand-in, with the answer the case scripts"}`);
    lines.push("", "expected request (from the spec and the case's input)", ...expectedLines(wireCase));
    lines.push("", `observed request (from ${subject})`);
    if (row && row.kind === "call" && row.result.kind === "not-provable") lines.push(`  the call did not run: ${row.result.reason} (${row.result.detail})`);
    else lines.push(...observedLines(records, redact));
    const shown = verdict.findings;
    lines.push("", shown.length === 0 ? "findings: none" : `findings (${shown.length})`);
    for (const finding of shown) lines.push(...findingLines(finding, gating.has(finding.fingerprint)));
    for (const note of verdict.notes) lines.push(`note: ${note}`);
    lines.push("", code === 0 ? "lockstep replay: PASS" : code === 1 ? `lockstep replay: FAIL (${gating.size} finding${gating.size === 1 ? "" : "s"} that fail a run)` : "lockstep replay: the case could not be run");
    process.stdout.write(`${lines.join("\n")}\n`);
    return code;
  } catch (error) {
    return cannot(runtime.creds.redact(error instanceof Error ? error.message : String(error)));
  } finally {
    await runtime.workspace.dispose().catch(() => undefined);
  }
}
