// A small run without an engine, for wiring tests. Test only.
//
// One stand-in for the whole run, a proxy session per sender, the control subject as the sender,
// judgeCall per call, then buildCoverage and buildVerdict. Two "subjects" share the control's
// sender: "control" is judged as the control (the wire alone), and "faithful" is the same request
// judged as an SDK that returns the body it received, so the decode judge runs on stand-in answers
// too. A client that follows the document must never fail a run against the stand-in.
import { createValuePool, generateCall } from "../../src/cases/values.js";
import type { Contract } from "../../src/contract/types.js";
import type { CheckPlan, RunManifest } from "../../src/engine/types.js";
import type { Finding } from "../../src/findings/types.js";
import { judgeCall } from "../../src/judge/index.js";
import type { JudgeContext, JudgedCall } from "../../src/judge/types.js";
import { controlSubject } from "../../src/subjects/control.js";
import type { SubjectCall, SubjectSpec } from "../../src/subjects/types.js";
import { closeLedger, openLedger } from "../../src/targets/ledger.js";
import { startProxy } from "../../src/targets/proxy.js";
import { standInTarget } from "../../src/targets/standin.js";
import type { StandInTarget } from "../../src/targets/types.js";
import { buildCoverage } from "../../src/verdict/coverage.js";
import { buildVerdict } from "../../src/verdict/verdict.js";
import type { CoverageCall, Verdict } from "../../src/verdict/types.js";
import { budget, tempDir, testRuntime } from "../fixtures/targets/harness.js";

export const TODAY = "2026-11-25";

export interface StandInRun {
  verdict: Verdict;
  /** Every finding the judge raised, before the verdict merged them. */
  findings: Finding[];
  calls: CoverageCall[];
  target: StandInTarget;
  /** Operations for which the generator made no contract-valid call. */
  refusedInputs: string[];
}

const FAITHFUL: SubjectSpec = {
  id: "faithful",
  target: "ts",
  source: "generated",
  root: "",
  findingSubject: "sdk:typescript",
  blame: "sdk",
  capabilities: { pager: "first-page", responseMap: "identity", bodyComplete: true, modes: ["call"] },
  idempotency: "never",
};

/**
 * One required-mode call per operation, collections first so later calls can address records the
 * stand-in holds (ids come from the value pool), sent by both senders.
 */
export async function standInRun(contract: Contract, options: { seed?: number } = {}): Promise<StandInRun> {
  const seed = options.seed ?? 1;
  const temp = tempDir("standin-run");
  const ledger = openLedger(temp.dir);
  const runtime = testRuntime(temp.dir);
  const target = standInTarget(contract, { seed });
  const shared = budget();
  const closers: Array<() => unknown> = [() => closeLedger(ledger), () => temp.remove()];
  const calls: CoverageCall[] = [];
  const findings: Finding[] = [];
  const refusedInputs: string[] = [];
  let subjects: SubjectSpec[] = [];
  try {
    const senders = [];
    for (const id of ["control", "faithful"]) {
      const session = await startProxy({ target, contract, subject: id, ledger, budget: shared, runtime });
      const sender = controlSubject({ contract, session, runtime, scratch: temp.dir, goCacheDir: temp.dir });
      closers.unshift(() => sender.close(), () => session.close());
      senders.push({ id, sender, spec: id === "control" ? sender.spec : FAITHFUL });
    }
    subjects = senders.map((one) => one.spec);
    const pool = createValuePool(contract);
    const keys = contract.keys();
    const order = [...keys.filter((key) => !key.includes("{")), ...keys.filter((key) => key.includes("{"))];
    for (const key of order) {
      const operation = contract.operation(key)!;
      const made = generateCall(operation, "required", seed, pool);
      if (!made.ok) {
        refusedInputs.push(key);
        continue;
      }
      for (const { id, sender, spec } of senders) {
        const call: SubjectCall = { callId: `${id}:${key}`, operationKey: key, input: made.value, mode: "call" };
        const result = await sender.invoke(call);
        if (result.kind !== "ran") {
          calls.push({ subject: id, call, result });
          continue;
        }
        if (id === "control") for (const record of result.records) pool.offer(key, record.exchange);
        const ctx: JudgeContext = {
          contract, tool: "check", subject: spec, call, built: made.built,
          target: { kind: "stand-in", deterministic: target.deterministic, responseBlame: target.responseBlame },
          redact: (text) => text,
        };
        const judged: JudgedCall = judgeCall(result.records, id === "control" ? undefined : result.outcome, ctx);
        findings.push(...judged.findings);
        calls.push({ subject: id, call, result, judged });
      }
    }
  } finally {
    for (const close of closers) await close();
  }
  const plan: CheckPlan = {
    contract, subjects, target: target.spec,
    cases: { schema: "lockstep.cases/v1", contract: contract.digest, cases: [], skipped: [] },
    flows: { flows: [], unplanned: [] },
    seed, runDir: temp.dir, requestsPlanned: { read: 0, write: 0 },
  };
  const manifest: RunManifest = {
    schema: "lockstep.run/v1", runId: "standin-run", lockstep: runtime.version, startedAt: `${TODAY}T00:00:00.000Z`, seed, contract: contract.digest,
    subjects: subjects.map((one) => ({ id: one.id, source: one.source, findingSubject: one.findingSubject })),
    target: { kind: "stand-in" },
    requests: { sent: shared.sent, refused: 0, byMethod: {} },
    files: {},
  };
  const coverage = buildCoverage(plan, calls);
  const verdict = buildVerdict({ plan, findings, coverage, manifest, baseline: { schema: "lockstep.baseline/v1", entries: [] }, today: TODAY, tool: "check" });
  return { verdict, findings, calls, target, refusedInputs };
}

/** One line per finding, for an assertion message. */
export const lines = (findings: readonly Finding[]): string[] => findings.map((finding) => `${finding.subject} ${finding.blame} ${finding.code} ${finding.operationKey ?? ""}: ${finding.claim}`);
