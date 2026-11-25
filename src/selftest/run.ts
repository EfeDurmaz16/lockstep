/**
 * The self-test (DESIGN 4.11): how many planted lies would a green run have missed?
 *
 * The sample is the first list, get, create, update and delete of up to five resources, one case
 * each. Every subject makes each sampled call once with nothing planted. Then, for each lie of
 * the catalog that applies to the call, the same call is judged again with the lie in it:
 *
 *   request   the request the subject sent is rewritten as the target would have seen it
 *   response  the subject makes the call again and gets the rewritten answer
 *   result    what the host returned is rewritten before the judge sees it
 *
 * A lie is killed when the judged call has a finding that fails the run on that operation. The
 * rule that decides "fails the run" is not restated here: the rows go through `judgeRun`, the same
 * function a check run ends in, and its `Verdict.gating` is read.
 *
 * A lie is planted only on a call the subject made and the judge proved, and it counts as killed
 * only through a finding that comes from that subject's own call (see `Judged.codes`). A subject
 * that sends no request gets no lie and is reported as not measured.
 *
 * What this measures is the judges, on each subject's own traffic; for a lie in the answer also
 * the wiring to the subject. A lie in the request or the result does not pass through the
 * subject's code. It does not prove a subject is correct: a kit that is wrong in a way no lie of
 * the catalog resembles passes it.
 *
 * Never sent to a live target: the self-test always runs on its own stand-in, whatever the
 * check's target is.
 */
import { deriveCases } from "../cases/derive.js";
import type { BuiltMap, WireCase } from "../cases/types.js";
import type { Contract, ContractOperation } from "../contract/types.js";
import type { Finding } from "../findings/types.js";
import { callKey, normalizedRow, type RunData } from "../engine/evidence.js";
import { judgeRun } from "../engine/rejudge.js";
import { runStandIn, startRunSubjects } from "../engine/run.js";
import type { CallRow, CheckOptions, CheckPlan, JudgeFacts, RunManifest } from "../engine/types.js";
import { buildFlowGraph } from "../flows/graph.js";
import type { ControlResult } from "../judge/types.js";
import type { OperationKey } from "../match/key.js";
import type { RuntimeContext } from "../runtime/context.js";
import { hostOf } from "../subjects/kit.js";
import type { KitSubject, KitSubjectId, Subject, SubjectCall, SubjectSpec } from "../subjects/types.js";
import { closeLedger, openLedger } from "../targets/ledger.js";
import type { BudgetState, EvidenceRecord } from "../targets/types.js";
import type { Exchange, WireResponse } from "../wirekit/exchange.js";
import type { Outcome } from "../wirekit/protocol.js";
import type { Respond, Script } from "../wirekit/script.js";
import { LIES } from "./lies.js";
import type { Lie, LieClass, PlantContext, SelfTestReport, SentRequest } from "./types.js";

/** Resources whose operations are sampled. */
export const SAMPLE_RESOURCES = 5;
const ROLES = ["list", "get", "create", "update", "remove"] as const;
/** The case of an operation a lie is planted on: the one that sends the most. */
const SOURCE_ORDER = ["all-params", "required-only", "example"] as const;

const STAND_IN: JudgeFacts["target"] = { kind: "stand-in", deterministic: true, responseBlame: "standin" };
/**
 * A lie in the answer is the API lying. On the stand-in an answer that breaks the contract is the
 * stand-in's own fault and never fails a run, so those lies are judged the way a live run is: the
 * answer is the API's, and the control got the same one.
 */
const AS_LIVE: JudgeFacts["target"] = { kind: "live", deterministic: false, responseBlame: "api" };

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/* ------------------------------------------------------------------ sample */

/** The operations lies are planted on, with the case each is called through. */
export function sampleCases(contract: Contract, seed: number): WireCase[] {
  const keys: string[] = [];
  for (const resource of buildFlowGraph(contract).resources.slice(0, SAMPLE_RESOURCES)) {
    for (const role of ROLES) {
      const key = resource[role];
      if (key !== undefined && !keys.includes(key)) keys.push(key);
    }
  }
  if (keys.length === 0) return [];
  const derived = deriveCases(contract, { seed, operations: keys }).cases.filter((one) => one.mode === "call");
  const out: WireCase[] = [];
  for (const key of keys) {
    const mine = derived.filter((one) => one.operationKey === key);
    const picked = SOURCE_ORDER.map((source) => mine.find((one) => one.source === source)).find((one) => one !== undefined) ?? mine[0];
    if (picked) out.push(picked);
  }
  return out;
}

/* ---------------------------------------------------------------- planting */

function wireResponse(respond: Respond): WireResponse {
  const body = respond.body;
  const bytes = !body || "empty" in body ? Buffer.alloc(0) : "json" in body ? Buffer.from(JSON.stringify(body.json), "utf8") : "text" in body ? Buffer.from(body.text, "utf8") : "base64" in body ? Buffer.from(body.base64, "base64") : Buffer.alloc(0);
  const headers: Array<[string, string]> = [];
  for (const [name, value] of Object.entries(respond.headers ?? {})) for (const one of Array.isArray(value) ? value : [value]) headers.push([name.toLowerCase(), one]);
  if (body && "json" in body && !headers.some(([name]) => name === "content-type")) headers.push(["content-type", "application/json"]);
  return { status: respond.status, headers, bodyBase64: bytes.toString("base64"), bodyBytes: bytes.length };
}

/** The records of a call as they read after a request lie: the first request replaced by what the lie sends. */
export function plantRequest(records: readonly EvidenceRecord[], sent: readonly SentRequest[]): EvidenceRecord[] {
  const [first, ...rest] = records;
  if (!first) return [];
  const planted = sent.map((one, index): EvidenceRecord => {
    const exchange: Exchange = {
      ...first.exchange,
      seq: first.exchange.seq + index,
      attempt: first.exchange.attempt + index,
      startedMs: first.exchange.startedMs + index * (first.exchange.durationMs + 1),
      request: one.request,
      ...(one.answer ? { response: wireResponse(one.answer) } : {}),
    };
    return { ...first, exchange };
  });
  const shift = planted.length - 1;
  return [...planted, ...rest.map((record) => ({ ...record, exchange: { ...record.exchange, seq: record.exchange.seq + shift } }))];
}

/** The script with every answer rewritten. Undefined when the lie found nothing to plant on. */
export function plantResponse(script: Script, rewrite: (respond: Respond) => Respond | undefined): Script | undefined {
  let failed = false;
  const steps = script.steps.map((step) => ({
    ...step,
    respond: step.respond.map((respond) => {
      const next = rewrite(respond);
      if (next === undefined) failed = true;
      return next ?? respond;
    }),
  }));
  return failed ? undefined : { ...script, steps };
}

/* ----------------------------------------------------------------- judging */

interface Judged {
  /**
   * Codes of the findings that fail the run on the operation and come from this subject's own
   * call: a finding that names the subject, or (for a lie in the answer, which is blamed on the
   * API) a finding whose wire evidence holds an exchange of this subject. A finding the control's
   * exchange alone would have raised does not count.
   */
  codes: string[];
  /** The subject's pair is proven: a 2xx answer, every stage passing, the returned value judged. */
  proven: boolean;
}

interface Row {
  spec: SubjectSpec;
  callId: string;
  call: SubjectCall;
  outcome: Outcome;
  records: readonly EvidenceRecord[];
  built: BuiltMap;
  control?: ControlResult;
}

function controlResult(records: readonly EvidenceRecord[]): ControlResult {
  const status = [...records].reverse().find((record) => record.exchange.response !== undefined)?.exchange.response?.status;
  if (status === undefined) return { kind: "not-sent", reason: "needs-value" };
  return status < 400 ? { kind: "accepted", status } : { kind: "rejected", status, excerpt: "" };
}

/** One call of one subject (and the control's call, when the lie is in the answer) through `judgeRun`. */
function judge(contract: Contract, runtime: RuntimeContext, wireCase: WireCase, target: JudgeFacts["target"], rows: readonly Row[], counted: SubjectSpec): Judged {
  const facts: JudgeFacts = {
    tool: "check",
    subjects: rows.map((row) => row.spec),
    counted: [counted.id],
    target,
    unplanned: [],
    today: "1970-01-01",
    baseline: { schema: "lockstep.baseline/v1", entries: [] },
    valuesKept: true,
  };
  const manifest: RunManifest = {
    schema: "lockstep.run/v1",
    runId: "self-test",
    lockstep: runtime.version,
    startedAt: "1970-01-01T00:00:00.000Z",
    seed: wireCase.seed,
    contract: contract.digest,
    subjects: facts.subjects.map((spec) => ({ id: spec.id, source: spec.source, findingSubject: spec.findingSubject })),
    target: { kind: target.kind },
    requests: { sent: 0, refused: 0, byMethod: {} },
    files: {},
    judge: facts,
  };
  const records = new Map<string, EvidenceRecord[]>();
  const callRows: CallRow[] = rows.map((row) => {
    const { script: _script, ...call } = row.call;
    records.set(callKey(row.spec.id, row.callId), JSON.parse(JSON.stringify(row.records)) as EvidenceRecord[]);
    return normalizedRow({
      kind: "call",
      subject: row.spec.id,
      callId: row.callId,
      phase: "case",
      call: { ...call, callId: row.callId },
      caseId: wireCase.id,
      built: row.built,
      result: { kind: "ran", outcome: row.outcome, ms: 0 },
      ...(row.control && !target.deterministic ? { control: row.control } : {}),
    });
  });
  const data: RunData = { manifest, rows: callRows, records, cases: { schema: "lockstep.cases/v1", contract: contract.digest, cases: [wireCase], skipped: [] } };
  const { verdict } = judgeRun(data, contract, (text) => runtime.creds.redact(text));
  const gating = new Set(verdict.gating);
  const own = (finding: Finding): boolean => finding.subject === counted.findingSubject || finding.evidence.some((item) => item.class === "executed-wire" && item.source === counted.findingSubject);
  const codes = [...new Set(verdict.findings.filter((finding) => gating.has(finding.fingerprint) && finding.operationKey === wireCase.operationKey && own(finding)).map((finding) => finding.code))].sort();
  const proven = verdict.operations.find((row) => row.operation === wireCase.operationKey)?.subjects.find((cell) => cell.subject === counted.id)?.status === "proven";
  return { codes, proven };
}

/* --------------------------------------------------------------- the run */

/**
 * What the self-test needs from a run: the subjects, the control, and a way to close them. The
 * narrow interface the engine could hand over instead of the self-test starting its own
 * (`startHarness` below does what `runCheck` does for a stand-in run).
 */
export interface SelfTestHarness {
  control: Subject;
  subjects: readonly KitSubject[];
  close(): Promise<void>;
}

export async function startHarness(plan: CheckPlan, runtime: RuntimeContext): Promise<SelfTestHarness> {
  const contract = plan.contract;
  // The same stand-in, sessions, control and kit workers a check run starts (src/engine/run.ts).
  const target = runStandIn(contract, plan.seed);
  const ledger = openLedger(runtime.workspace.scratch("self-test-run"));
  const budget: BudgetState = { sent: 0, startedMs: runtime.now().getTime(), lastSentMs: 0 };
  const closers: Array<() => Promise<unknown> | unknown> = [() => closeLedger(ledger), () => target.close()];
  const close = async (): Promise<void> => {
    for (const one of closers) {
      try {
        await one();
      } catch {
        // closing is best effort
      }
    }
  };
  try {
    const kitIds = (plan.kit && plan.kit.dir !== "" ? (plan.subjectIds ?? []) : []) as KitSubjectId[];
    const started = await startRunSubjects({ contract, target, ledger, budget, runtime, placeholder: new Map(), closers, ...(plan.kit ? { kit: plan.kit } : {}), kitIds, scratch: "self-test-hosts" });
    return { control: started.control, subjects: started.kits, close };
  } catch (error) {
    await close();
    throw error;
  }
}

interface Tally {
  planted: number;
  killed: number;
}

function emptyReport(sample: readonly WireCase[]): SelfTestReport {
  const byClass = {} as Record<LieClass, Tally>;
  const byLie: SelfTestReport["byLie"] = {};
  for (const lie of LIES) {
    byClass[lie.class] ??= { planted: 0, killed: 0 };
    byLie[lie.id] = { planted: 0, killed: 0, class: lie.class, point: lie.point, codes: [] };
  }
  return { planted: 0, killed: 0, bySubject: {}, byClass, noops: [], byLie, sample: sample.map((one) => one.operationKey), skipped: [], unproven: [] };
}

async function ran(subject: Subject, call: SubjectCall): Promise<{ outcome: Outcome; records: EvidenceRecord[] } | string> {
  try {
    const result = await subject.invoke(call);
    return result.kind === "ran" ? { outcome: result.outcome, records: result.records } : `${result.reason}: ${result.detail}`;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Plants every applicable lie of `lies` on every sampled call of every subject of the harness.
 * Exported apart from `runSelfTest` so a test can hand in a catalog of its own (a lie that does
 * nothing, a lie nothing catches).
 */
export async function plantLies(contract: Contract, harness: SelfTestHarness, sample: readonly WireCase[], lies: readonly Lie[], runtime: RuntimeContext): Promise<SelfTestReport> {
  const report = emptyReport(sample);
  for (const lie of lies) {
    report.byClass[lie.class] ??= { planted: 0, killed: 0 };
    report.byLie[lie.id] ??= { planted: 0, killed: 0, class: lie.class, point: lie.point, codes: [] };
  }
  const controlSpec = harness.control.spec;

  /* The control's answer to a call whose answer lies, once per lie and case. Calls of the control are made one at a time. */
  const controlCalls = new Map<string, Promise<{ outcome: Outcome; records: EvidenceRecord[] } | string>>();
  let controlQueue: Promise<unknown> = Promise.resolve();
  const controlRun = (id: string, wireCase: WireCase, script: Script): Promise<{ outcome: Outcome; records: EvidenceRecord[] } | string> => {
    let held = controlCalls.get(id);
    if (!held) {
      held = controlQueue.then(() => ran(harness.control, { callId: `self-test:${id}`, operationKey: wireCase.operationKey, input: wireCase.input, mode: "call", script }));
      controlQueue = held.catch(() => undefined);
      controlCalls.set(id, held);
    }
    return held;
  };

  const one = async (subject: KitSubject): Promise<void> => {
    const spec = subject.spec;
    const tally = (report.bySubject[spec.id] ??= { planted: 0, killed: 0, missed: [] });
    const failure = subject.loadFailure();
    if (failure) {
      report.skipped.push(`${spec.id}: the subject did not start (${failure.reason}), so no lie was planted on it`);
      return;
    }
    let proved = 0;
    for (const wireCase of sample) {
      const operation: ContractOperation | undefined = contract.operation(wireCase.operationKey as OperationKey);
      if (!operation) continue;
      const where = `${wireCase.operationKey} (${spec.id})`;
      const unbound = subject.unbound().get(wireCase.operationKey);
      if (unbound) {
        report.skipped.push(`${where}: ${unbound.reason}`);
        continue;
      }
      const call: SubjectCall = { callId: `self-test:clean:${wireCase.id}`, operationKey: wireCase.operationKey, input: wireCase.input, mode: "call", script: wireCase.respond };
      const clean = await ran(subject, call);
      if (typeof clean === "string") {
        report.skipped.push(`${where}: the call with nothing planted did not run (${clean})`);
        continue;
      }
      const cleanRow: Row = { spec, callId: call.callId, call, outcome: clean.outcome, records: clean.records, built: wireCase.built };
      const before = judge(contract, runtime, wireCase, STAND_IN, [cleanRow], spec);
      if (before.codes.length > 0) {
        report.skipped.push(`${where}: the call already fails with nothing planted (${before.codes.join(", ")}), so a lie on it could not be told from that`);
        continue;
      }
      // A lie is planted only on a call this subject really made and the judge proved: a request
      // on the wire, a 2xx answer, a returned value. A subject that sends nothing gets no lie and no kill.
      if (!before.proven || clean.records.length === 0 || clean.outcome.kind !== "value") {
        report.skipped.push(`${where}: the call with nothing planted was not proven for this subject, so no lie was planted on it`);
        continue;
      }
      proved += 1;
      const ctx: PlantContext = { operation, wireCase };
      for (const lie of lies) {
        if (!lie.applies(operation, call)) continue;
        const name = `${lie.id}@${wireCase.operationKey}`;
        let judged: Judged | undefined;
        let noop = false;
        const plant = lie.plant;
        if (plant.point === "request") {
          const first = clean.records[0];
          const sent = first ? plant.rewrite({ request: first.exchange.request }, ctx) : undefined;
          if (sent && first) {
            noop = sent.length === 1 && sent[0]!.answer === undefined && same(sent[0]!.request, first.exchange.request);
            if (!noop) judged = judge(contract, runtime, wireCase, STAND_IN, [{ ...cleanRow, records: plantRequest(clean.records, sent) }], spec);
          }
        } else if (plant.point === "result") {
          const outcome = plant.rewrite(clean.outcome, ctx);
          if (outcome) {
            noop = same(outcome, clean.outcome);
            if (!noop) judged = judge(contract, runtime, wireCase, STAND_IN, [{ ...cleanRow, outcome }], spec);
          }
        } else {
          const script = plantResponse(wireCase.respond, (respond) => plant.rewrite(respond, ctx));
          if (script) {
            noop = same(script, wireCase.respond);
            if (!noop) {
              const callId = `self-test:${lie.id}:${wireCase.id}`;
              const [mine, theirs] = await Promise.all([ran(subject, { ...call, callId, script }), controlRun(`${lie.id}:${wireCase.id}`, wireCase, script)]);
              if (typeof mine === "string" || typeof theirs === "string") {
                report.skipped.push(`${name} (${spec.id}): the call with the lie did not run (${typeof mine === "string" ? mine : (theirs as string)})`);
                continue;
              }
              const control = controlResult(theirs.records);
              judged = judge(
                contract,
                runtime,
                wireCase,
                AS_LIVE,
                [
                  { spec: controlSpec, callId, call: { ...call, callId }, outcome: theirs.outcome, records: theirs.records, built: wireCase.built, control },
                  { spec, callId, call: { ...call, callId }, outcome: mine.outcome, records: mine.records, built: wireCase.built, control },
                ],
                spec,
              );
            }
          }
        }
        if (noop) {
          report.noops.push(`${name} (${spec.id})`);
          continue;
        }
        if (!judged) {
          report.skipped.push(`${name} (${spec.id}): the data of this call holds nothing the lie could change`);
          continue;
        }
        const killed = judged.codes.length > 0;
        const row = report.byLie[lie.id]!;
        for (const counter of [report, tally, report.byClass[lie.class]!, row]) {
          counter.planted += 1;
          if (killed) counter.killed += 1;
        }
        if (killed) row.codes = [...new Set([...row.codes, ...judged.codes])].sort();
        else tally.missed.push(name);
      }
    }
    if (proved === 0) report.unproven.push(spec.id);
  };

  /* Hosts side by side; the subjects of one host one after the other (the two Python subjects share a process). */
  const lanes = new Map<string, KitSubject[]>();
  for (const subject of harness.subjects) {
    const host = hostOf(subject.spec.id as KitSubjectId);
    lanes.set(host, [...(lanes.get(host) ?? []), subject]);
  }
  await Promise.all([...lanes.values()].map(async (lane) => {
    for (const subject of lane) await one(subject);
  }));
  // Lanes finish in any order; the report does not depend on it.
  report.noops.sort();
  report.skipped.sort();
  report.unproven.sort();
  report.bySubject = Object.fromEntries(Object.entries(report.bySubject).sort(([a], [b]) => a.localeCompare(b)));
  return report;
}

/** `check --self-test`: the catalog planted on the plan's subjects. The plan's own target is never touched. */
export async function runSelfTest(plan: CheckPlan, _options: CheckOptions, runtime: RuntimeContext): Promise<SelfTestReport> {
  const sample = sampleCases(plan.contract, plan.seed);
  if (!plan.kit || plan.kit.dir === "" || (plan.subjectIds ?? []).length === 0) {
    const report = emptyReport(sample);
    report.skipped.push("no subject but the control ran: the control is the engine's own sender, and a lie planted on it is never blamed on anything a buyer ships");
    return report;
  }
  if (sample.length === 0) {
    const report = emptyReport(sample);
    report.skipped.push("the spec has no resource with a list, get, create, update or delete to plant a lie on");
    return report;
  }
  const harness = await startHarness(plan, runtime);
  try {
    return await plantLies(plan.contract, harness, sample, LIES, runtime);
  } finally {
    await harness.close();
  }
}

/* ------------------------------------------------------------------- text */

const pct = (tally: Tally): string => (tally.planted === 0 ? "n/a" : `${Math.floor((100 * tally.killed) / tally.planted)}%`);

/** The self-test as text: the kill rate per subject and per class, every missed lie by name, and what it does not prove. */
export function formatSelfTest(report: SelfTestReport): string {
  const lines: string[] = [];
  lines.push(`self-test: ${report.killed} of ${report.planted} planted lies were caught (${pct(report)}), on ${report.sample.length} operation${report.sample.length === 1 ? "" : "s"}`);
  lines.push("  per subject");
  for (const [subject, tally] of Object.entries(report.bySubject)) {
    lines.push(`    ${subject.padEnd(13)} ${tally.killed} of ${tally.planted} (${pct(tally)})`);
    for (const missed of tally.missed) lines.push(`      missed: ${missed}`);
  }
  lines.push("  per class");
  for (const [name, tally] of Object.entries(report.byClass)) lines.push(`    ${name.padEnd(19)} ${tally.planted === 0 ? "not planted (no sampled call it applies to)" : `${tally.killed} of ${tally.planted} (${pct(tally)})`}`);
  if (report.noops.length > 0) {
    lines.push(`  ${report.noops.length} lie${report.noops.length === 1 ? "" : "s"} changed nothing (an error in the lie catalog; not counted as planted)`);
    for (const noop of report.noops) lines.push(`    no-op: ${noop}`);
  } else lines.push("  0 lies changed nothing");
  if (report.skipped.length > 0) {
    lines.push(`  not planted (${report.skipped.length})`);
    for (const skipped of report.skipped.slice(0, 20)) lines.push(`    ${skipped}`);
    if (report.skipped.length > 20) lines.push(`    and ${report.skipped.length - 20} more (all are in the JSON)`);
  }
  for (const subject of report.unproven) lines.push(`  ${subject}: NOT MEASURED. No sampled call of this subject was proven with nothing planted, so no lie was planted on it.`);
  lines.push("  How a lie is planted: a lie in the answer is sent to the subject, which makes the call again; a lie in the request or in the returned value is written into the recording of the subject's own proven call (the subject's code does not run again).");
  lines.push("  So this measures the judges on each subject's own traffic, and for answer lies the wiring to the subject. It does not prove a subject is correct.");
  return `${lines.join("\n")}\n`;
}
