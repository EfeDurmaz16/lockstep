/**
 * Judging a run from what it recorded. `judgeRun` is the only place a run's rows become a verdict:
 * `runCheck` calls it once the evidence is written, and `rejudge` calls it again on a run
 * directory. The judges are pure, so both give the same findings, byte for byte.
 */
import type { WireCase } from "../cases/types.js";
import type { Contract } from "../contract/types.js";
import type { Finding } from "../findings/types.js";
import { attribute, codeInfo, evidenceFor, judgeCall, judgeFlowStep, toFinding } from "../judge/index.js";
import { makeFinding } from "../findings/fingerprint.js";
import type { JudgeContext, JudgedCall } from "../judge/types.js";
import type { OperationKey } from "../match/key.js";
import type { SubjectSpec } from "../subjects/types.js";
import { buildCoverage } from "../verdict/coverage.js";
import type { ControlState, Coverage, CoverageCall, Verdict } from "../verdict/types.js";
import { buildVerdict, failingFingerprints } from "../verdict/verdict.js";
import { callKey, readRunDir, type RunData } from "./evidence.js";
import type { CheckPlan } from "./types.js";

export interface JudgedRun {
  verdict: Verdict;
  coverage: Coverage;
}

/** accepted beats rejected beats not-sent: one accepted control call is enough for a finding to stand. */
const CONTROL_RANK: Record<ControlState, number> = { accepted: 0, "not-needed": 1, rejected: 2, "not-sent": 3 };

/**
 * Every call through `judgeCall`, then coverage and the verdict. `redact` takes secrets out of
 * excerpts; evidence read back from a run directory holds none, so the identity is right there.
 */
export function judgeRun(data: RunData, contract: Contract, redact: (text: string) => string = (text) => text): JudgedRun {
  const facts = data.manifest.judge;
  if (!facts) throw new Error("the run manifest holds no judge facts (run.json was not written by this build's check)");
  const specs = new Map<string, SubjectSpec>(facts.subjects.map((spec) => [spec.id, spec]));
  const cases = new Map<string, WireCase>(data.cases.cases.map((one) => [one.id, one]));
  const counted = new Set(facts.counted);
  const findings: Finding[] = [];
  const calls: CoverageCall[] = [];
  const controls: Record<string, ControlState> = {};

  for (const row of data.rows) {
    if (row.kind === "static") {
      findings.push(...row.findings);
      continue;
    }
    const spec = specs.get(row.subject);
    if (!spec) throw new Error(`outcome row of subject ${row.subject}, which the manifest does not name`);
    const records = data.records.get(callKey(row.subject, row.callId)) ?? [];
    if (row.result.kind === "not-provable") {
      if (counted.has(row.subject)) calls.push({ subject: row.subject, call: row.call, result: row.result });
      continue;
    }
    const wireCase = row.caseId !== undefined ? cases.get(row.caseId) : undefined;
    const ctx: JudgeContext = {
      contract,
      tool: facts.tool,
      subject: spec,
      call: row.call,
      ...(wireCase ? { case: wireCase } : {}),
      built: row.built,
      target: facts.target,
      ...(row.control ? { control: row.control } : {}),
      ...(row.withoutCredential ? { withoutCredential: true } : {}),
      redact,
    };
    let judged: JudgedCall = judgeCall(records, spec.target === "control" ? undefined : row.result.outcome, ctx);
    if (row.expect && row.expect.length > 0) {
      // What the flow step expects of its answer: an authored status, a 404 after the flow's own delete.
      const exchanges = records.map((record) => record.exchange);
      const issues = judgeFlowStep(row.expect, exchanges, ctx);
      if (issues.length > 0) {
        const more = issues.map((issue) => toFinding(issue, attribute(issue, ctx), ctx, evidenceFor(issue, exchanges, ctx)));
        judged = { ...judged, findings: [...judged.findings, ...more], stages: { ...judged.stages, flow: "fail" }, proven: false };
      } else judged = { ...judged, stages: { ...judged.stages, flow: "pass" } };
    }
    findings.push(...judged.findings);
    if (!facts.target.deterministic && spec.target !== "control") {
      const state: ControlState = row.control === undefined ? "not-sent" : row.control.kind;
      for (const finding of judged.findings) {
        const held = controls[finding.fingerprint];
        if (held === undefined || CONTROL_RANK[state] < CONTROL_RANK[held]) controls[finding.fingerprint] = state;
      }
    }
    if (counted.has(row.subject)) calls.push({ subject: row.subject, call: row.call, result: { kind: "ran", outcome: row.result.outcome, records, ms: row.result.ms }, judged });
  }

  // Keywords the validators did not assert in the schemas this run used. Each is a finding against
  // the engine itself (set aside, never failing a run), and the run says so in its notes.
  const unasserted = contract.notJudged();
  const info = codeInfo("LS-SPEC-KEYWORD-NOT-JUDGED");
  for (const item of unasserted) {
    findings.push(makeFinding({
      code: "LS-SPEC-KEYWORD-NOT-JUDGED",
      tool: facts.tool,
      kind: info?.kind ?? "keyword-not-judged",
      claim: `The keyword ${item.keyword} at ${item.pointer} is not asserted${item.detail ? ` (${item.detail.slice(0, 160)})` : ""}: values under this schema were judged without it.`,
      blame: "lockstep",
      subject: "lockstep",
      evidence: [{ class: "declared", source: "spec", file: contract.doc.input, anchor: item.pointer }],
      severity: "info",
      confidence: "certain",
      anchors: [`schema:${item.pointer}`, `keyword:${item.keyword}`],
    }));
  }
  // Declared examples that fail their own schema, on the operations this run called: one count, not one finding each.
  const called = [...new Set(data.rows.flatMap((row) => (row.kind === "call" ? [row.call.operationKey] : [])))].filter((key) => contract.operation(key as OperationKey) !== undefined);
  const badExamples = called.reduce((sum, key) => sum + contract.exampleIssues(key as OperationKey).length, 0);

  const plan: CheckPlan = {
    contract,
    subjects: facts.subjects.filter((spec) => counted.has(spec.id)),
    target: { kind: "stand-in" },
    cases: data.cases,
    flows: { flows: [], unplanned: facts.unplanned },
    seed: data.manifest.seed,
    runDir: "",
    requestsPlanned: { read: 0, write: 0 },
  };
  // The control's exchanges are how an API finding becomes certain, counted or not.
  const judgedPlan: CheckPlan = { ...plan, subjects: facts.subjects };
  const failing = failingFingerprints({ plan: judgedPlan, findings, baseline: facts.baseline, today: facts.today, controls, ...(facts.tiers ? { tiers: facts.tiers } : {}) });
  const coverage = buildCoverage(plan, calls, failing);
  const verdict = buildVerdict({
    plan: judgedPlan,
    findings,
    coverage,
    manifest: data.manifest,
    baseline: facts.baseline,
    today: facts.today,
    tool: facts.tool,
    controls,
    ...(facts.tiers ? { tiers: facts.tiers } : {}),
    ...(facts.cannotJudge !== undefined ? { cannotJudge: facts.cannotJudge } : {}),
  });
  const notes = [...verdict.notes];
  if (unasserted.length > 0) {
    const refused = unasserted.filter((item) => item.keyword === "compile").length;
    notes.push(`${unasserted.length} schema keyword${unasserted.length === 1 ? "" : "s"} used by this run ${unasserted.length === 1 ? "is" : "are"} not asserted (${[...new Set(unasserted.map((item) => item.keyword))].sort().join(", ")})${refused > 0 ? `, ${refused} of them a schema the validator refused whole` : ""}: a value under one of them was judged without it, so no finding there is not a proof (lockstep explain LS-SPEC-KEYWORD-NOT-JUDGED)`);
  }
  if (badExamples > 0) notes.push(`${badExamples} declared example${badExamples === 1 ? "" : "s"} of the operations this run called fail${badExamples === 1 ? "s" : ""} the schema beside ${badExamples === 1 ? "it" : "them"} and ${badExamples === 1 ? "was" : "were"} not used as input (lockstep explain LS-SPEC-EXAMPLE-INVALID)`);
  return { verdict: notes.length === verdict.notes.length ? verdict : { ...verdict, notes }, coverage };
}

/**
 * Reads run.json, exchanges.ndjson, outcomes.ndjson and cases.json, and runs the judges again.
 * The same findings as the run wrote. Throws when the directory did not keep the values the
 * judges read (a live run without --keep-values).
 */
export function rejudge(runDir: string, contract: Contract): Pick<Verdict, "findings" | "operations"> {
  const data = readRunDir(runDir);
  if (data.manifest.contract !== contract.digest) throw new Error(`${runDir} was recorded against another spec (contract ${data.manifest.contract}, this one is ${contract.digest})`);
  if (data.manifest.judge && !data.manifest.judge.valuesKept) throw new Error(`${runDir} holds shapes and hashes, not values (the run did not keep them), so it cannot be judged again; record with --keep-values`);
  const { verdict } = judgeRun(data, contract);
  return { findings: verdict.findings, operations: verdict.operations };
}
