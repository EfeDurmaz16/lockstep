/**
 * runCheck: one run of the engine (DESIGN 4.9).
 *
 *   static     the TypeScript kit is typechecked and its return types are read against the spec
 *   target     the stand-in, a live URL behind the admission policy, or a recording
 *   subjects   one proxy session and one worker per subject; the control sends first
 *   cases      every case, the control first (on a live target only cases that write nothing)
 *   flows      every subject runs every flow with the values its own calls returned
 *   faults     planted 429, 503 and timeout answers, on the stand-in only
 *   teardown   what the run created on a live target is removed from the ledger
 *
 * Everything a call returned is written to the run directory, and the verdict is made by
 * `judgeRun` from those rows, so judging the directory again gives the same findings.
 * No subject process holds the real credential: subjects are configured with a placeholder and
 * the proxy swaps it on requests it admits (DESIGN 4.7).
 */
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createValuePool, generateCall } from "../cases/values.js";
import { readPath } from "../cases/serialize.js";
import type { BuiltMap, CaseInput, FaultPlan, ValuePool, WireCase } from "../cases/types.js";
import type { Contract, ContractOperation } from "../contract/types.js";
import { needsCredential } from "../contract/security.js";
import { makeFinding } from "../findings/fingerprint.js";
import type { Finding } from "../findings/types.js";
import { buildFlowGraph } from "../flows/graph.js";
import { planFlows } from "../flows/plan.js";
import type { Flow, FlowStep, ValueRef } from "../flows/types.js";
import { attribute, codeInfo, judgeTsTypes, toFinding } from "../judge/index.js";
import type { ControlResult, JudgeContext, RawIssue } from "../judge/types.js";
import type { OperationKey } from "../match/key.js";
import type { RuntimeContext } from "../runtime/context.js";
import { isRecord } from "../source/json.js";
import { pointerGet, type JsonPointer } from "../source/pointers.js";
import { controlSubject, CONTROL_ID } from "../subjects/control.js";
import { hostOf, kitSubjects } from "../subjects/kit.js";
import { clip, DOCS_ID } from "../subjects/text.js";
import type { KitSubject, KitSubjectId, Subject, SubjectCall, SubjectDeps, SubjectSpec } from "../subjects/types.js";
import { bindingsFor, readSurfaceManifest } from "../surface/manifest.js";
import { loadBaseline, BASELINE_FILE, type Baseline } from "../suppress/baseline.js";
import { closeLedger, openLedger, teardown } from "../targets/ledger.js";
import { liveTarget } from "../targets/live.js";
import { READ_ONLY_POLICY, refusedReason } from "../targets/policy.js";
import { makePlaceholders, startProxy } from "../targets/proxy.js";
import { replayTarget } from "../targets/replay.js";
import { faultScript, standInTarget } from "../targets/standin.js";
import type { BudgetState, EvidenceRecord, Ledger, PlaceholderMap, ProxySession, SafetyPolicy, StandInTarget, Target, TeardownReport } from "../targets/types.js";
import { strictTypeErrors } from "../typecheck.js";
import { TEARDOWN_FILE } from "../verdict/report.js";
import type { Verdict } from "../verdict/types.js";
import type { Script } from "../wirekit/script.js";
import { callKey, normalizedRow, openRunDir, readRunDir, type RunWriter } from "./evidence.js";
import { plannedControlSpec, PAGES_PER_LIST, recordedTarget } from "./plan.js";
import { judgeRun } from "./rejudge.js";
import type { CallRow, CheckOptions, CheckPlan, JudgeFacts, RunManifest } from "./types.js";

/**
 * Resources whose list, get and create get the planted faults. One: a subject that retries waits
 * about a second per planted answer (Retry-After, its own backoff), so every further resource
 * adds about ten seconds per subject to a run and tests the same retry code again.
 */
export const FAULT_RESOURCES = 1;
/** The planted faults, one call each: a 429 that names a wait, a 503, and an answer that never comes. */
export const FAULT_PLANS: ReadonlyArray<{ name: string; plan: FaultPlan; roles: ReadonlyArray<"list" | "get" | "create"> }> = [
  { name: "429", plan: [{ kind: "status", status: 429, times: 1, retryAfterS: 1 }], roles: ["get", "list", "create"] },
  { name: "503", plan: [{ kind: "status", status: 503, times: 1 }], roles: ["create", "get", "list"] },
  { name: "timeout", plan: [{ kind: "timeout", ms: 150, times: 1 }], roles: ["list", "get", "create"] },
];

/**
 * The CLI host starts one process per call (about 60 ms each), so a large run is spent waiting on
 * it. On the stand-in, above SHARD_MIN_CALLS calls, the CLI's work is split over CLI_SHARDS hosts,
 * each with its own proxy session. A live target is never sharded: its rate and its one resource
 * per subject are counted per subject. A replay is not sharded either: it answers in recorded order.
 */
export const CLI_SHARDS = 4;
export const SHARD_MIN_CALLS = 300;

const EMPTY_BUILT: BuiltMap = { invented: [], fromExample: [], fromPool: [] };
const EMPTY_BASELINE: Baseline = { schema: "lockstep.baseline/v1", entries: [] };
/** Statuses that say nothing about whether the API accepts the request. */
const NOT_A_REJECTION: ReadonlySet<number> = new Set([401, 403, 404, 405, 408, 409, 429]);

function emptyInput(): CaseInput {
  return { path: {}, query: {}, headers: {}, cookies: {} };
}

/** The last exchange of a call that the target answered itself. */
function answered(records: readonly EvidenceRecord[]): EvidenceRecord | undefined {
  return [...records].reverse().find((record) => record.exchange.response !== undefined && refusedReason(record.exchange) === undefined);
}

function jsonBody(record: EvidenceRecord | undefined): unknown {
  const body = record?.exchange.response?.bodyBase64;
  if (!body) return undefined;
  try {
    return JSON.parse(Buffer.from(body, "base64").toString("utf8")) as unknown;
  } catch {
    return undefined;
  }
}

/** The value a later step takes from an earlier step's answer. Undefined when the answer does not hold it. */
export function resolveValue(ref: ValueRef, record: EvidenceRecord | undefined): unknown {
  if (!record?.exchange.response) return undefined;
  if (ref.from === "header") {
    const value = record.exchange.response.headers.find(([name]) => name.toLowerCase() === ref.name.toLowerCase())?.[1];
    if (value === undefined) return undefined;
    try {
      return decodeURIComponent(new URL(value, "http://lockstep.invalid").pathname.split("/").filter(Boolean).pop() ?? "");
    } catch {
      return undefined;
    }
  }
  const body = jsonBody(record);
  if (ref.from === "body") return readPath(body, ref.path);
  const rows = readPath(body, ref.itemsPath);
  return Array.isArray(rows) && rows.length > 0 ? readPath(rows[0], ref.field) : undefined;
}

/** Writes `value` at a CaseInput pointer ("/path/id", "/query/cursor", "/headers/x", "/body/customer_id"). */
export function bindInput(input: CaseInput, pointer: string, value: unknown): CaseInput {
  const parts = pointer.split("/").slice(1).map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
  const [where, ...rest] = parts;
  const out: CaseInput = { ...input, path: { ...input.path }, query: { ...input.query }, headers: { ...input.headers }, cookies: { ...input.cookies } };
  if (where === "path" && rest.length === 1) out.path[rest[0]!] = value;
  else if (where === "query" && rest.length === 1) out.query[rest[0]!] = value;
  else if (where === "headers" && rest.length === 1) out.headers[rest[0]!] = String(value);
  else if (where === "cookies" && rest.length === 1) out.cookies[rest[0]!] = value;
  else if (where === "body") {
    if (rest.length === 0) out.body = value;
    else {
      const root: Record<string, unknown> = isRecord(input.body) ? structuredClone(input.body) as Record<string, unknown> : {};
      let at: Record<string, unknown> = root;
      for (const key of rest.slice(0, -1)) {
        const next = at[key];
        at[key] = isRecord(next) ? next : {};
        at = at[key] as Record<string, unknown>;
      }
      at[rest.at(-1)!] = value;
      out.body = root;
    }
  }
  return out;
}

function overlay(input: CaseInput, authored: Partial<CaseInput> | undefined): CaseInput {
  if (!authored) return input;
  return {
    path: { ...input.path, ...authored.path },
    query: { ...input.query, ...authored.query },
    headers: { ...input.headers, ...authored.headers },
    cookies: { ...input.cookies, ...authored.cookies },
    ...(authored.body !== undefined ? { body: authored.body } : input.body !== undefined ? { body: input.body } : {}),
    ...(authored.mediaType ?? input.mediaType ? { mediaType: authored.mediaType ?? input.mediaType } : {}),
  };
}

function controlResultOf(row: CallRow, records: readonly EvidenceRecord[], redact: (text: string) => string): ControlResult {
  if (row.result.kind === "not-provable") return { kind: "not-sent", reason: row.result.reason };
  const last = answered(records);
  const status = last?.exchange.response?.status;
  if (status === undefined) return { kind: "not-sent", reason: "needs-value" };
  if (status < 400) return { kind: "accepted", status };
  const body = last?.exchange.response?.bodyBase64 ? Buffer.from(last.exchange.response.bodyBase64, "base64").toString("utf8") : "";
  return { kind: "rejected", status, excerpt: clip(redact(body), 240) };
}

interface Sender {
  subject: Subject;
  spec: SubjectSpec;
  session: ProxySession;
}

interface RunState {
  plan: CheckPlan;
  contract: Contract;
  writer: RunWriter;
  /** Held only when the directory does not keep values; else the rows are read back from the files. */
  memory?: { rows: CallRow[]; records: Map<string, EvidenceRecord[]> };
  judgedAs: JudgeFacts["target"];
  redact(text: string): string;
  /** What the control got per call, by the part of the call id all senders share. */
  controls: Map<string, ControlResult>;
  pool: ValuePool;
  seed: number;
  sent: { sent: number; refused: number; byMethod: Record<string, number> };
  /** The first reason a live target could not be reached at all. */
  unreachable?: string;
  answeredByTarget: number;
  unauthorized: number;
}

function count(state: RunState, records: readonly EvidenceRecord[]): void {
  for (const record of records) {
    const reason = refusedReason(record.exchange);
    if (!record.admitted) state.sent.refused += 1;
    else {
      state.sent.sent += 1;
      const method = record.exchange.request.method.toUpperCase();
      state.sent.byMethod[method] = (state.sent.byMethod[method] ?? 0) + 1;
    }
    if (reason === "network" && state.unreachable === undefined && state.answeredByTarget === 0) {
      const body = jsonBody(record);
      state.unreachable = isRecord(body) && typeof body.detail === "string" ? body.detail : "no answer";
    }
    if (reason === undefined && record.exchange.response) {
      state.answeredByTarget += 1;
      if (record.exchange.response.status === 401 || record.exchange.response.status === 403) state.unauthorized += 1;
    }
  }
}

/** The first request got no answer and nothing has answered since: nothing more is sent to a target that is not there. */
function dead(state: RunState): boolean {
  return state.unreachable !== undefined && state.answeredByTarget === 0;
}

interface CallMeta {
  phase: CallRow["phase"];
  /** The part of the call id every sender shares: the case id, or the flow and step. */
  shared: string;
  caseId?: string;
  flow?: { id: string; step: number };
  built: BuiltMap;
  script?: Script;
  withoutCredential?: boolean;
  expect?: Flow["steps"][number]["expect"];
}

/** One call of one sender: invoke, store the exchanges and the row. Returns the row and its records. */
async function send(state: RunState, sender: Sender, call: Omit<SubjectCall, "callId" | "script">, meta: CallMeta): Promise<{ row: CallRow; records: EvidenceRecord[] }> {
  const callId = `${meta.phase}:${meta.shared}`;
  const full: SubjectCall = { ...call, callId, ...(meta.script ? { script: meta.script } : {}) };
  let result;
  try {
    result = await sender.subject.invoke(full);
  } catch (error) {
    result = { kind: "not-provable" as const, reason: "load-failed" as const, detail: clip(error instanceof Error ? error.message : String(error), 400) };
  }
  const records = result.kind === "ran" ? result.records : [];
  const isControl = sender.spec.target === "control";
  const control = isControl ? undefined : state.controls.get(meta.shared);
  const row: CallRow = normalizedRow({
    kind: "call",
    subject: sender.spec.id,
    callId,
    phase: meta.phase,
    call: { ...call, callId },
    ...(meta.caseId !== undefined ? { caseId: meta.caseId } : {}),
    ...(meta.flow ? { flow: meta.flow } : {}),
    ...(meta.expect && meta.expect.length > 0 ? { expect: [...meta.expect] } : {}),
    built: meta.built,
    result: result.kind === "ran" ? { kind: "ran", outcome: result.outcome, ms: result.ms } : result,
    ...(control && !state.judgedAs.deterministic ? { control } : {}),
    ...(meta.withoutCredential ? { withoutCredential: true } : {}),
  });
  count(state, records);
  state.writer.exchanges(records);
  if (isControl) {
    // The control's own row is written by the caller, which may first ask again with a second seed.
    return { row, records };
  }
  state.writer.row(row);
  if (state.memory) {
    state.memory.rows.push(row);
    state.memory.records.set(callKey(row.subject, row.callId), JSON.parse(JSON.stringify(records)) as EvidenceRecord[]);
  }
  return { row, records };
}

function keep(state: RunState, row: CallRow, records: readonly EvidenceRecord[]): void {
  state.writer.row(row);
  if (state.memory) {
    state.memory.rows.push(row);
    state.memory.records.set(callKey(row.subject, row.callId), JSON.parse(JSON.stringify(records)) as EvidenceRecord[]);
  }
}

/* ------------------------------------------------------------------- cases */

async function runCases(state: RunState, sender: Sender, cases: readonly WireCase[]): Promise<void> {
  const isControl = sender.spec.target === "control";
  const scripted = state.plan.target.kind === "stand-in";
  for (const one of cases) {
    if (dead(state)) return;
    // The control sends one request per call; a page walk is the subjects' to make.
    if (isControl && one.mode !== "call") continue;
    const meta: CallMeta = { phase: "case", shared: one.id, caseId: one.id, built: one.built, ...(scripted ? { script: one.respond } : {}) };
    const { row, records } = await send(state, sender, { operationKey: one.operationKey, input: one.input, mode: one.mode }, meta);
    if (isControl) {
      const result = controlResultOf(row, records, state.redact);
      state.controls.set(one.id, result);
      keep(state, state.judgedAs.deterministic ? row : { ...row, control: result }, records);
      for (const record of records) if (refusedReason(record.exchange) === undefined) state.pool.offer(one.operationKey, record.exchange);
    }
  }
}

/* ------------------------------------------------------------------- flows */


interface Built {
  input: CaseInput;
  built: BuiltMap;
}

/** The input of one step: generated, the authored values laid over it, then the values earlier steps returned. */
function stepInput(state: RunState, operation: ContractOperation, step: FlowStep, earlier: ReadonlyArray<EvidenceRecord | undefined>, seed: number): Built | { reason: "no-input" | "needs-value"; detail: string } {
  const made = generateCall(operation, step.gen, seed, state.pool);
  if (!made.ok && !step.input) return { reason: "no-input", detail: `no contract-valid input: ${made.pointer} (${made.reason})` };
  let input = overlay(made.ok ? made.value : emptyInput(), step.input);
  const bound: string[] = [];
  for (const [pointer, from] of Object.entries(step.bind)) {
    const value = resolveValue(from.value, earlier[from.step]);
    if (value === undefined || value === null) return { reason: "needs-value", detail: `step ${from.step + 1} of the flow returned no value for ${pointer}` };
    input = bindInput(input, pointer, value);
    bound.push(pointer);
  }
  const base = made.ok ? made.built : EMPTY_BUILT;
  const covered = (pointer: string): boolean => bound.some((one) => one === pointer || pointer.startsWith(`${one}/`));
  // A step that expects the record to be gone (the read after a delete, an authored 404) addresses an id the
  // target is known NOT to hold any more: its 404 is the right answer, not a missing route.
  const gone = step.expect.some((expectation) => expectation.kind === "gone-after-delete" || (expectation.kind === "status" && (expectation.status === 404 || expectation.status === 410)));
  const held = gone ? bound.filter((pointer) => !pointer.startsWith("/path/")) : bound;
  return {
    input,
    built: { invented: base.invented.filter((pointer) => !covered(pointer)), fromExample: base.fromExample.filter((pointer) => !covered(pointer)), fromPool: [...new Set([...base.fromPool.filter((pointer) => !gone || !pointer.startsWith("/path/")), ...held])] },
  };
}

async function runFlow(state: RunState, sender: Sender, flow: Flow): Promise<void> {
  if (dead(state)) return;
  const isControl = sender.spec.target === "control";
  const live = !state.judgedAs.deterministic;
  const steps = [...flow.steps.map((step, index) => ({ step, index, teardown: false })), ...flow.teardown.map((step, index) => ({ step, index: flow.steps.length + index, teardown: true }))];
  const earlier: Array<EvidenceRecord | undefined> = [];
  for (const { step, index, teardown: isTeardown } of steps) {
    const operation = state.contract.operation(step.operationKey as OperationKey);
    const shared = `${flow.id}#${index + 1}`;
    const tag = { id: flow.id, step: index };
    earlier[index] = undefined;
    if (!operation) continue;
    if (isControl && step.mode !== "call") continue;
    const phase: CallRow["phase"] = isTeardown ? "teardown" : "flow";
    const made = stepInput(state, operation, step, earlier, state.seed);
    if ("reason" in made) {
      const row: CallRow = normalizedRow({
        kind: "call", subject: sender.spec.id, callId: `${phase}:${shared}`, phase,
        call: { callId: `${phase}:${shared}`, operationKey: step.operationKey, input: emptyInput(), mode: step.mode },
        flow: tag, built: EMPTY_BUILT, result: { kind: "not-provable", reason: made.reason, detail: made.detail },
      });
      keep(state, row, []);
      if (isControl) state.controls.set(shared, { kind: "not-sent", reason: made.reason });
      continue;
    }
    // A step written with `auth: false` on an operation that asks for no credential is an ordinary call.
    const withoutCredential = step.auth === false && needsCredential(operation);
    const call: Omit<SubjectCall, "callId" | "script"> = { operationKey: step.operationKey, input: made.input, mode: step.mode, ...(withoutCredential ? { auth: false as const } : {}) };
    const meta: CallMeta = { phase, shared, flow: tag, built: made.built, expect: step.expect, ...(withoutCredential ? { withoutCredential: true } : {}) };
    const { row, records } = await send(state, sender, call, meta);
    earlier[index] = answered(records);
    if (!isControl) continue;

    let result = controlResultOf(row, records, state.redact);
    let again: { row: CallRow; records: EvidenceRecord[] } | undefined;
    // DESIGN 4.6: a contract-valid request that is rejected is sent once more with other values before the API is blamed.
    if (live && result.kind === "rejected" && !NOT_A_REJECTION.has(result.status) && !withoutCredential) {
      const second = stepInput(state, operation, step, earlier.map((record, at) => (at === index ? undefined : record)), state.seed + 1);
      if (!("reason" in second)) {
        again = await send(state, sender, { ...call, input: second.input }, { ...meta, shared: `${shared}:again`, built: second.built });
        const secondResult = controlResultOf(again.row, again.records, state.redact);
        if (secondResult.kind === "rejected") result = { ...result, repeated: true };
        else if (secondResult.kind === "accepted") {
          // The other values were accepted: the first rejection was about a value, not about the request's shape.
          earlier[index] = answered(again.records);
        }
      }
    }
    state.controls.set(shared, result);
    keep(state, live ? { ...row, control: result } : row, records);
    if (again) keep(state, live ? { ...again.row, control: result } : again.row, again.records);
    for (const record of [...records, ...(again?.records ?? [])]) if (refusedReason(record.exchange) === undefined) state.pool.offer(step.operationKey, record.exchange);
  }
}

/* ------------------------------------------------------------------ faults */

function faultOperations(contract: Contract): Array<{ key: string; role: string }> {
  const graph = buildFlowGraph(contract);
  const out: Array<{ key: string; role: string }> = [];
  for (const resource of graph.resources.filter((one) => one.list || one.get || one.create).slice(0, FAULT_RESOURCES)) {
    for (const role of ["list", "get", "create"] as const) {
      const key = resource[role];
      if (key !== undefined && !out.some((one) => one.key === key)) out.push({ key, role });
    }
  }
  return out;
}

async function runFaults(state: RunState, sender: Sender, operations: ReadonlyArray<{ key: string; role: string }>): Promise<void> {
  if (sender.spec.target === "control") return;
  // One call per planted fault, on the operation of its first role the resource has: a 429 that
  // names a wait on a read, a timeout on a list, a 503 on the create (a write, where a retry must
  // carry its idempotency key). A subject has one retry loop for all its operations, and each planted
  // answer costs a real wait (Retry-After, the SDK's own backoff): planting every fault on every
  // operation tripled the run on Harbor and tested the same loop again.
  for (const { name, plan, roles } of FAULT_PLANS) {
    const key = roles.map((role) => operations.find((one) => one.role === role)?.key).find((found) => found !== undefined);
    const operation = key === undefined ? undefined : state.contract.operation(key as OperationKey);
    if (!key || !operation) continue;
    const made = generateCall(operation, "required", state.seed, state.pool);
    if (!made.ok) continue;
    // A replay answers from the recording, planted answers included; only the stand-in gets the script.
    const meta: CallMeta = { phase: "fault", shared: `${key}#${name}`, built: made.built, ...(state.plan.target.kind === "stand-in" ? { script: faultScript(plan) } : {}) };
    await send(state, sender, { operationKey: key, input: made.value, mode: "call" }, meta);
  }
}

/* ------------------------------------------------------------------ static */

function staticFinding(contract: Contract, spec: SubjectSpec, tool: CheckOptions["tool"], claim: string, excerpt: string, anchor: string): Finding {
  const info = codeInfo("LS-KIT-COMPILE");
  const first = contract.keys()[0];
  return makeFinding({
    code: "LS-KIT-COMPILE",
    tool: tool ?? "check",
    kind: info?.kind ?? "kit-compile",
    claim,
    blame: spec.blame,
    subject: spec.findingSubject,
    // The kit as a whole does not load: the finding is filed under the first operation, since every operation is affected.
    ...(first !== undefined ? { operationKey: first } : {}),
    evidence: [{ class: "compiled", source: spec.findingSubject, excerpt: clip(excerpt, 240) }],
    severity: info?.severity ?? "critical",
    confidence: "certain",
    ...(info ? { fix: { summary: info.fix } } : {}),
    anchors: [anchor],
  });
}

/**
 * LS-KIT-CONSTRUCT-DROPPED: a request body whose schema asks for one of several groups of fields
 * (an anyOf or oneOf of `required` lists). The capability ledger of the client model says every
 * calling target carries that as plain optional fields ("type.constraint", degraded), so a caller
 * can build a request the API rejects with no error from the kit. Read from the graph fact the
 * ledger row is made from (`requiredOneOf` on the type), so the client is not planned a second time.
 * Advisory: it never fails a run.
 */
function droppedConstructs(plan: CheckPlan, specs: readonly SubjectSpec[], judgedAs: JudgeFacts["target"], tool: CheckOptions["tool"], redact: (text: string) => string): Finding[] {
  const contract = plan.contract;
  // Keyed by the raw schema node: a body names its type through a $ref, and `SchemaHandle.node()` is the node the reference ends at.
  const groups = new Map<unknown, { pointer: JsonPointer; groups: readonly (readonly string[])[] }>();
  for (const decl of contract.graph.types.values()) {
    if (decl.shape.kind !== "object" || !decl.shape.requiredOneOf?.length) continue;
    const node = pointerGet(contract.doc.root, decl.pointer);
    if (node !== undefined) groups.set(node, { pointer: decl.pointer, groups: decl.shape.requiredOneOf });
  }
  if (groups.size === 0) return [];
  const kits = specs.filter((spec) => spec.target !== "control" && spec.target !== "docs");
  const subjects = kits.filter((spec, index) => kits.findIndex((other) => other.findingSubject === spec.findingSubject) === index);
  const findings: Finding[] = [];
  for (const key of contract.keys()) {
    const found = contract.operation(key)?.body?.media.map((media) => (media.schema ? groups.get(media.schema.node()) : undefined)).find((entry) => entry !== undefined);
    if (!found) continue;
    const schema = { pointer: found.pointer };
    const alternatives = found.groups.map((group) => group.join(" and ")).join(", or ");
    for (const spec of subjects) {
      const ctx: JudgeContext = { contract, tool: tool ?? "check", subject: spec, call: { callId: "static", operationKey: key, input: emptyInput(), mode: "call" }, built: EMPTY_BUILT, target: judgedAs, redact };
      const issue: RawIssue = {
        code: "LS-KIT-CONSTRUCT-DROPPED", kind: codeInfo("LS-KIT-CONSTRUCT-DROPPED")?.kind ?? "construct-dropped", stage: "body", side: "request", operationKey: key,
        at: { in: "body" }, schemaPointer: schema.pointer, keyword: "anyOf", detail: `the body needs ${alternatives}, and the input type lists them as optional fields`,
      };
      findings.push(toFinding(issue, attribute(issue, ctx), ctx, [{ class: "declared", source: "spec", anchor: schema.pointer }]));
    }
  }
  return findings;
}

/**
 * The TypeScript sources of a kit, as its own tsconfig.json includes them: the .ts files at the
 * top of the kit (the SDK, the CLI, the MCP server, the adapter) and the entry of its module tree.
 * The manifest names the built entries (dist, bin), which a typecheck cannot read. A kit with no
 * tsconfig.json has no TypeScript surface to check.
 */
function typeScriptRoots(kitDir: string): string[] {
  if (!existsSync(join(kitDir, "tsconfig.json"))) return [];
  const top = readdirSync(kitDir).filter((name) => /\.ts$/.test(name) && !/\.d\.ts$/.test(name)).sort();
  const tree = ["sdk/index.ts"].filter((name) => existsSync(join(kitDir, name)));
  return [...top, ...tree];
}

/** The strict typecheck of the TypeScript surfaces and the read of the SDK's return types, before any request. */
function staticFindings(plan: CheckPlan, specs: readonly SubjectSpec[], judgedAs: JudgeFacts["target"], tool: CheckOptions["tool"], redact: (text: string) => string): { findings: Finding[]; typecheck: NonNullable<RunManifest["checks"]>["typecheck"] } {
  const kit = plan.kit;
  const ts = specs.find((spec) => spec.id === "ts");
  if (!kit || !ts) return { findings: [], typecheck: "not-applicable" };
  let manifest;
  try {
    manifest = readSurfaceManifest(kit.dir).manifest;
  } catch {
    return { findings: [], typecheck: "not-applicable" };
  }
  const findings: Finding[] = [];
  let typecheck: NonNullable<RunManifest["checks"]>["typecheck"] = "not-applicable";
  const entries = typeScriptRoots(kit.dir);
  if (entries.length > 0) {
    const errors = strictTypeErrors(kit.dir, entries);
    typecheck = errors === undefined ? "skipped" : errors.length > 0 ? "errors" : "clean";
    if (errors && errors.length > 0) {
      const top = errors[0]!;
      findings.push(staticFinding(plan.contract, ts, tool, `The TypeScript kit does not typecheck under strict: ${errors.length} error${errors.length === 1 ? "" : "s"}, first in ${top.file} line ${top.line}.`, `${top.file}:${top.line} ${top.message}`, "typecheck"));
    }
  }
  if (manifest.packages.ts) {
    const bindings = bindingsFor(manifest, "ts");
    for (const issue of judgeTsTypes(ts, bindings, plan.contract)) {
      const ctx: JudgeContext = {
        contract: plan.contract, tool: tool ?? "check", subject: ts,
        call: { callId: "static", operationKey: issue.operationKey, input: emptyInput(), mode: "call" },
        built: EMPTY_BUILT, target: judgedAs, redact,
      };
      findings.push(toFinding(issue, attribute(issue, ctx), ctx, [{ class: "static-resolved", source: ts.findingSubject, ...(issue.detail ? { excerpt: clip(issue.detail, 240) } : {}) }]));
    }
  }
  return { findings, typecheck };
}

/* --------------------------------------------------------------------- run */

function baselineOf(options: CheckOptions): Baseline {
  const path = options.baseline ?? join(options.cwd, BASELINE_FILE);
  if (!existsSync(path)) {
    if (options.baseline !== undefined) throw new Error(`--baseline ${options.baseline}: no such file`);
    return EMPTY_BASELINE;
  }
  return loadBaseline(path);
}

/** The run's placeholder and where the contract lets a credential travel (DESIGN 4.7). One secret, so one placeholder. */
function placeholdersOf(plan: CheckPlan): { map: PlaceholderMap; token?: string } {
  if (plan.target.kind !== "live" || plan.target.credentials.length === 0) return { map: new Map() };
  const made = makePlaceholders(plan.target.credentials, plan.contract);
  const token = `lsph_${randomBytes(16).toString("hex")}`;
  const placements = [...made.values()].flatMap((entry) => entry.placements);
  return { map: new Map([[token, { credential: plan.target.credentials[0]!.env, placements }]]), token };
}

/** The page size of the stand-in a run is judged on: with three seeded records a list walk has a second page. */
export const RUN_PAGE_SIZE = 2;

/** The stand-in of a run. `check`, the self-test and observe judge on this one configuration. */
export function runStandIn(contract: Contract, seed: number): StandInTarget {
  return standInTarget(contract, { seed, pageSize: RUN_PAGE_SIZE });
}

export interface RunSubjects {
  sessions: Map<string, ProxySession>;
  depsOf(id: string): SubjectDeps;
  control: Subject;
  kits: KitSubject[];
}

/**
 * The senders of a run: one proxy session per subject on one target, one ledger and one budget,
 * the control, and one worker per kit surface. `runCheck` and the self-test both start here, so
 * the self-test measures the wiring a check run uses. Everything started is pushed on `closers`.
 */
export async function startRunSubjects(input: {
  contract: Contract;
  target: Target;
  ledger: Ledger;
  budget: BudgetState;
  runtime: RuntimeContext;
  placeholder: PlaceholderMap;
  closers: Array<() => Promise<unknown> | unknown>;
  kit?: NonNullable<CheckPlan["kit"]>;
  kitIds: readonly KitSubjectId[];
  extraIds?: readonly string[];
  policy?: SafetyPolicy;
  scratch: string;
  credentialOf?: (id: string) => string | undefined;
}): Promise<RunSubjects> {
  const { contract, target, ledger, budget, runtime, placeholder, closers } = input;
  const sessions = new Map<string, ProxySession>();
  for (const id of [CONTROL_ID, ...input.kitIds, ...(input.extraIds ?? [])]) {
    const session = await startProxy({ target, contract, subject: id, ...(input.policy ? { policy: input.policy } : {}), ledger, budget, runtime, placeholder });
    sessions.set(id, session);
    closers.unshift(() => session.close());
  }
  const scratch = runtime.workspace.scratch(input.scratch);
  const goCacheDir = join(runtime.workspace.root, "go-hosts");
  const depsOf = (id: string): SubjectDeps => {
    const credential = input.credentialOf?.(id);
    return { contract, session: sessions.get(id)!, runtime, scratch, goCacheDir, ...(credential !== undefined ? { credential } : {}) };
  };
  const control = controlSubject(depsOf(CONTROL_ID));
  closers.unshift(() => control.close());
  const kits = input.kit && input.kit.dir !== "" && input.kitIds.length > 0 ? await kitSubjects(input.kit.dir, input.kit.source, [...input.kitIds], depsOf) : [];
  for (const subject of kits) closers.unshift(() => subject.close());
  return { sessions, depsOf, control, kits };
}

export async function runCheck(plan: CheckPlan, options: CheckOptions, runtime: RuntimeContext): Promise<Verdict> {
  const contract = plan.contract;
  const tool = options.tool ?? "check";
  const startedAt = runtime.now().toISOString();
  const runId = plan.runId ?? `${startedAt.replace(/[-:.TZ]/g, "").slice(0, 14)}-${randomBytes(4).toString("hex")}`;
  const redact = (text: string): string => runtime.creds.redact(text);
  const baseline = baselineOf(options);

  /* ---- target */
  const live = plan.target.kind === "live" ? plan.target : undefined;
  const recorded = plan.target.kind === "replay" ? recordedTarget(plan.target.from) : undefined;
  let target: Target;
  let standIn: StandInTarget | undefined;
  if (plan.target.kind === "stand-in") target = standIn = runStandIn(contract, plan.seed);
  else if (plan.target.kind === "live") target = liveTarget(plan.target, runtime);
  else target = replayTarget(plan.target, contract);
  const judgedAs: JudgeFacts["target"] = recorded ?? { kind: plan.target.kind, deterministic: target.deterministic, responseBlame: target.responseBlame };
  const valuesKept = !live || live.policy.keepValues;

  const writer = openRunDir(plan.runDir, { guard: runtime.creds, keepValues: valuesKept, salt: randomBytes(16).toString("hex") });
  writer.cases(plan.cases);
  const ledger = openLedger(plan.runDir);
  const budget: BudgetState = { sent: 0, startedMs: runtime.now().getTime(), lastSentMs: 0 };
  const state: RunState = {
    plan, contract, writer, judgedAs, redact,
    ...(valuesKept ? {} : { memory: { rows: [], records: new Map() } }),
    controls: new Map(),
    pool: createValuePool(contract),
    seed: plan.seed,
    sent: { sent: 0, refused: 0, byMethod: {} },
    answeredByTarget: 0,
    unauthorized: 0,
  };

  const closers: Array<() => Promise<unknown> | unknown> = [() => closeLedger(ledger), () => target.close()];
  const notes: string[] = [...(plan.notes ?? [])];
  let cannotJudge: string | undefined;
  const specs: SubjectSpec[] = [];
  /** The caller's subjects that did not load: in the manifest, not among the subjects an operation must be proven on. */
  const unloaded = new Set<string>();
  /** The docs subject: judged and shown, never one of the subjects an operation must be proven on (a README calls a few operations). */
  const docsOnly = new Set<string>();
  let teardownReport: TeardownReport | undefined;
  let typecheck: NonNullable<RunManifest["checks"]>["typecheck"] = "not-applicable";
  try {
    const health = await target.health();
    if (!health.ok) cannotJudge = `the target cannot answer: ${health.detail}`;

    /* ---- subjects: one proxy session each, all on one target, one ledger and one budget */
    const { map: placeholder, token } = placeholdersOf(plan);
    const kitIds = (plan.subjectIds ?? []) as KitSubjectId[];
    const extraIds = plan.extra?.ids ?? [];
    const started = cannotJudge
      ? undefined
      : await startRunSubjects({
          contract, target, ledger, budget, runtime, placeholder, closers,
          ...(plan.kit ? { kit: plan.kit } : {}),
          kitIds,
          extraIds,
          ...(live ? { policy: live.policy } : {}),
          scratch: "check-hosts",
          // --trust-subjects hands the real credential to kit subjects only, for schemes a placeholder cannot serve (signing).
          credentialOf: (id) => (options.trustSubjects === true && (kitIds as readonly string[]).includes(id) && live !== undefined && live.credentials.length > 0 ? runtime.creds.authorize(live.credentials[0]!.env, live.baseUrl, "raw") : token),
        });
    const sessions = started?.sessions ?? new Map<string, ProxySession>();
    const depsOf = (id: string): SubjectDeps => started!.depsOf(id);

    const senders: Sender[] = [];
    let control: Sender | undefined;
    if (started) {
      const subject = started.control;
      control = { subject, spec: subject.spec, session: sessions.get(CONTROL_ID)! };
      specs.push(subject.spec);
      const kits = started.kits;
      for (const subject of kits) {
        senders.push({ subject, spec: subject.spec, session: sessions.get(subject.spec.id)! });
        specs.push(subject.spec);
      }

      /* ---- static first */
      const checked = staticFindings(plan, specs, judgedAs, tool, redact);
      typecheck = checked.typecheck;
      if (typecheck === "skipped") notes.push("the TypeScript kit was not typechecked: node's ambient types (@types/node) did not resolve from this install, so a kit that does not compile would not be seen here");
      const fixed: Finding[] = [...checked.findings, ...droppedConstructs(plan, specs, judgedAs, tool, redact)];
      for (const subject of kits) {
        const failure = subject.loadFailure();
        if (!failure) continue;
        if (failure.reason === "toolchain-missing") notes.push(`${subject.spec.id} did not run: ${failure.detail}`);
        else fixed.push(staticFinding(contract, subject.spec, tool, `The ${subject.spec.id} subject does not load: ${clip(failure.detail, 160)}`, failure.detail, `load:${subject.spec.id}`));
      }
      if (fixed.length > 0) writer.row({ kind: "static", findings: fixed });
      if (kits.length > 0 && kits.every((subject) => subject.loadFailure() !== undefined) && fixed.length === 0) cannotJudge = "no subject could be loaded";

      /* ---- the caller's own subjects: one that does not load is named, never a finding against it */
      if (plan.extra && extraIds.length > 0) {
        const extras = await plan.extra.start(depsOf);
        const failed: string[] = [];
        for (const subject of extras) {
          closers.unshift(() => subject.close());
          specs.push(subject.spec);
          const failure = subject.loadFailure();
          if (failure) {
            unloaded.add(subject.spec.id);
            failed.push(`${subject.spec.id}: ${clip(failure.detail.split("\n")[0] ?? "", 200)}`);
            notes.push(`${subject.spec.id} did not run: ${clip(failure.detail, 400)}`);
          } else senders.push({ subject, spec: subject.spec, session: sessions.get(subject.spec.id)! });
        }
        if (senders.length === 0 && failed.length > 0 && !cannotJudge) cannotJudge = `no configured client could be loaded (${failed.join("; ")})`;
      }
    } else {
      specs.push(plannedControlSpec(runtime.version));
    }

    if (control && !cannotJudge) {
      /* ---- the control sends everything first: it feeds the value pool and is what subjects are compared with */
      const scriptedFaults = judgedAs.kind === "stand-in";
      await runCases(state, control, plan.cases.cases);
      for (const flow of plan.flows.flows) await runFlow(state, control, flow);

      if (live && state.unreachable !== undefined && state.answeredByTarget === 0) {
        cannotJudge = `the target is unreachable: ${state.unreachable}`;
      } else if (live && state.answeredByTarget > 0 && state.unauthorized === state.answeredByTarget) {
        cannotJudge = `the target answered every request with 401 or 403: the credential is missing or wrong`;
      } else {
        /* ---- then the subjects: hosts side by side, the subjects of one host one after the other */
        const faults = scriptedFaults && !options.scenarios && options.faults !== false ? faultOperations(contract) : [];
        interface Work { sender: Sender; cases: readonly WireCase[]; flows: readonly Flow[]; faults: boolean }
        const lanes = new Map<string, Work[]>();
        for (const sender of senders) {
          // A kit surface shares its host process with the surfaces of the same language; a caller's subject has its own.
          const host = extraIds.includes(sender.spec.id) ? `extra:${sender.spec.id}` : hostOf(sender.spec.id as KitSubjectId);
          lanes.set(host, [...(lanes.get(host) ?? []), { sender, cases: plan.cases.cases, flows: plan.flows.flows, faults: true }]);
        }
        const cli = senders.find((sender) => sender.spec.id === "cli");
        const calls = plan.cases.cases.length + plan.flows.flows.reduce((sum, flow) => sum + flow.steps.length + flow.teardown.length, 0);
        if (cli && plan.kit && plan.target.kind === "stand-in" && calls > SHARD_MIN_CALLS && (cli.subject as KitSubject).loadFailure() === undefined) {
          const shards: Sender[] = [cli];
          for (let n = 1; n < CLI_SHARDS; n += 1) {
            const session = await startProxy({ target, contract, subject: "cli", ledger, budget, runtime, placeholder });
            closers.unshift(() => session.close());
            const [subject] = await kitSubjects(plan.kit.dir, plan.kit.source, ["cli"], () => ({ ...depsOf("cli"), session }));
            if (!subject) continue;
            closers.unshift(() => subject.close());
            if (subject.loadFailure() === undefined) shards.push({ subject, spec: cli.spec, session });
          }
          lanes.delete("cli");
          shards.forEach((sender, n) => {
            lanes.set(`cli#${n}`, [{ sender, cases: plan.cases.cases.filter((_one, at) => at % shards.length === n), flows: plan.flows.flows.filter((_one, at) => at % shards.length === n), faults: n === 0 }]);
          });
        }
        // The planted faults of the kit's surfaces run beside their cases, on a second host of the same
        // language with sessions of their own: each planted answer is a real wait (Retry-After, the
        // SDK's backoff), and in the same lane those waits came on top of the cases.
        if (faults.length > 0 && plan.kit && plan.target.kind === "stand-in") {
          for (const [host, lane] of [...lanes]) {
            const kitIds = lane.filter((work) => work.faults && !extraIds.includes(work.sender.spec.id)).map((work) => work.sender.spec.id as KitSubjectId);
            if (kitIds.length === 0) continue;
            const faultSessions = new Map<string, ProxySession>();
            for (const id of kitIds) {
              const session = await startProxy({ target, contract, subject: id, ledger, budget, runtime, placeholder });
              closers.unshift(() => session.close());
              faultSessions.set(id, session);
            }
            const second = await kitSubjects(plan.kit.dir, plan.kit.source, kitIds, (id) => ({ ...depsOf(id), session: faultSessions.get(id)! }));
            const moved: Work[] = [];
            for (const subject of second) {
              closers.unshift(() => subject.close());
              const work = lane.find((one) => one.sender.spec.id === subject.spec.id);
              if (!work || subject.loadFailure() !== undefined) continue;
              work.faults = false;
              moved.push({ sender: { subject, spec: work.sender.spec, session: faultSessions.get(subject.spec.id)! }, cases: [], flows: [], faults: true });
            }
            if (moved.length > 0) lanes.set(`${host}#faults`, moved);
          }
        }
        await Promise.all(
          [...lanes.values()].map(async (lane) => {
            for (const work of lane) {
              await runCases(state, work.sender, work.cases);
              for (const flow of work.flows) await runFlow(state, work.sender, flow);
              if (work.faults) await runFaults(state, work.sender, faults);
            }
          }),
        );

        /* ---- the kit's README examples, when asked for: each fence is one call, judged by the route its request takes */
        if (plan.docs && plan.kit && started) {
          const session = await startProxy({ target, contract, subject: DOCS_ID, ...(live ? { policy: live.policy } : {}), ledger, budget, runtime, placeholder });
          closers.unshift(() => session.close());
          sessions.set(DOCS_ID, session);
          // Loaded only for a run that asks for it: the fence runners bring the TypeScript compiler with them.
          const { docsSubject, fenceKey } = await import("../subjects/docs.js");
          const docs = docsSubject(plan.kit.dir, depsOf(DOCS_ID), plan.kit.source);
          closers.unshift(() => docs.close());
          specs.push(docs.spec);
          docsOnly.add(docs.spec.id);
          const fences = docs.fences();
          if (fences.length === 0) notes.push("--subject docs: the kit's README holds no runnable example");
          for (const fence of fences) {
            if (dead(state)) break;
            await send(state, { subject: docs, spec: docs.spec, session }, { operationKey: fenceKey(fence), input: emptyInput(), mode: "call" }, { phase: "case", shared: `docs:${fenceKey(fence)}`, built: EMPTY_BUILT });
          }
        }
      }

      /* ---- teardown: what the run created on a live target, newest first, through the control */
      if (live && ledger.pending().length > 0) {
        let n = 0;
        teardownReport = await teardown(ledger, async (operationKey, path) => {
          const input: CaseInput = { ...emptyInput(), path: { ...path } };
          const { row, records } = await send(state, control, { operationKey, input, mode: "call" }, { phase: "teardown", shared: `ledger#${++n}`, built: { invented: [], fromExample: [], fromPool: Object.keys(path).map((name) => `/path/${name}`) } });
          keep(state, row, records);
          return records[0]?.exchange;
        });
        writeFileSync(join(plan.runDir, TEARDOWN_FILE), `${JSON.stringify(teardownReport, null, 2)}\n`);
        if (teardownReport.failed.length > 0) notes.push(`${teardownReport.failed.length} created resource${teardownReport.failed.length === 1 ? "" : "s"} could not be removed; run check --teardown ${plan.runDir} --base-url <url> --allow-writes <host> to try again`);
        if (teardownReport.skipped > 0) notes.push(`${teardownReport.skipped} created resource${teardownReport.skipped === 1 ? " has" : "s have"} no delete operation in the spec and stay on the target`);
      }
    }
    if (standIn) {
      const stats = standIn.stats();
      if (stats.invalid > 0) notes.push(`engine health: ${stats.invalid} of ${stats.answers} stand-in answers failed their own response schema and were set aside`);
    }
    if (target.spec.kind === "replay") {
      const misses = (target as ReturnType<typeof replayTarget>).misses();
      if (misses.length > 0) notes.push(`${misses.length} request${misses.length === 1 ? "" : "s"} found no answer in the recording (first: ${misses[0]!.method} ${misses[0]!.path} from ${misses[0]!.subject})`);
    }
  } finally {
    for (const close of closers) {
      try {
        await close();
      } catch {
        // closing is best effort: the evidence is already written
      }
    }
  }

  /* ---- the manifest, then the verdict from what was written */
  const others = specs.filter((spec) => spec.target !== "control" && !unloaded.has(spec.id) && !docsOnly.has(spec.id)).map((spec) => spec.id);
  const counted = others.length > 0 ? others : specs.filter((spec) => spec.target === "control").map((spec) => spec.id);
  const facts: JudgeFacts = {
    tool, subjects: specs, counted, target: judgedAs, unplanned: plan.flows.unplanned,
    today: startedAt.slice(0, 10), baseline, valuesKept,
    ...(options.tiers ? { tiers: options.tiers } : {}),
    ...(cannotJudge !== undefined ? { cannotJudge } : {}),
  };
  let host: string | undefined;
  if (live) {
    try {
      host = new URL(live.baseUrl).host;
    } catch {
      host = undefined;
    }
  }
  const manifest: RunManifest = {
    schema: "lockstep.run/v1",
    runId,
    lockstep: runtime.version,
    startedAt,
    seed: plan.seed,
    contract: contract.digest,
    subjects: specs.map((spec) => ({ id: spec.id, source: spec.source, findingSubject: spec.findingSubject, ...(spec.version !== undefined ? { version: spec.version } : {}), ...(spec.latest ? { latest: spec.latest } : {}) })),
    target: { kind: plan.target.kind, ...(host !== undefined ? { host } : {}), ...(live ? { policy: live.policy } : {}) },
    requests: state.sent,
    files: writer.hashes(),
    checks: { typecheck },
    judge: facts,
  };
  writer.manifest(manifest);
  const data = state.memory
    ? { manifest: JSON.parse(JSON.stringify(manifest)) as RunManifest, rows: [...readRunDir(plan.runDir).rows.filter((row) => row.kind === "static"), ...state.memory.rows], records: state.memory.records, cases: plan.cases }
    : readRunDir(plan.runDir);
  const { verdict, coverage } = judgeRun(data, contract, redact);
  writer.results(verdict, coverage);
  return notes.length > 0 ? { ...verdict, notes: [...verdict.notes, ...notes] } : verdict;
}

/* -------------------------------------------------------------- teardown */

/**
 * `check --teardown <run dir>`: removes what a run that did not finish left on the target, from
 * its ledger file, through the control and the same admission policy.
 */
export async function teardownRun(runDir: string, plan: CheckPlan, runtime: RuntimeContext): Promise<TeardownReport> {
  if (plan.target.kind !== "live") throw new Error("--teardown removes resources from a live target: name it with --base-url and allow writes to its host with --allow-writes");
  const ledger = openLedger(runDir);
  const target = liveTarget(plan.target, runtime);
  const budget: BudgetState = { sent: 0, startedMs: runtime.now().getTime(), lastSentMs: 0 };
  const { map: placeholder, token } = placeholdersOf(plan);
  const session = await startProxy({ target, contract: plan.contract, subject: CONTROL_ID, policy: plan.target.policy, ledger, budget, runtime, placeholder });
  const control = controlSubject({ contract: plan.contract, session, runtime, scratch: runtime.workspace.scratch("check-teardown"), goCacheDir: "", ...(token !== undefined ? { credential: token } : {}) });
  try {
    let n = 0;
    const report = await teardown(ledger, async (operationKey, path) => {
      const result = await control.invoke({ callId: `teardown:ledger#${++n}`, operationKey, input: { ...emptyInput(), path: { ...path } }, mode: "call" });
      return result.kind === "ran" ? result.records[0]?.exchange : undefined;
    });
    writeFileSync(join(runDir, TEARDOWN_FILE), `${JSON.stringify(report, null, 2)}\n`);
    return report;
  } finally {
    await control.close();
    await session.close();
    await target.close();
    closeLedger(ledger);
  }
}

/* --------------------------------------------------------- observeAgainst */

/**
 * For diff --observe and docs-check (DESIGN 4.13): a read-only pass of the control over one
 * contract and one target. Read-walk flows only; nothing but GET and HEAD is sent, by `admit`.
 * Only response-side findings are returned: what the target answered, judged against the contract.
 */
export async function observeAgainst(contract: Contract, target: { kind: "stand-in" } | { kind: "live"; baseUrl: string; credential?: string; maxRequests?: number; rps?: number }, runtime: RuntimeContext): Promise<Verdict> {
  const runId = `${runtime.now().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${randomBytes(4).toString("hex")}`;
  const policy = { ...READ_ONLY_POLICY, runTag: `lockstep-${runId}`, budget: { ...READ_ONLY_POLICY.budget, ...(target.kind === "live" && target.maxRequests !== undefined ? { maxRequests: target.maxRequests } : {}), ...(target.kind === "live" && target.rps !== undefined ? { maxRps: target.rps } : {}) } };
  const graph = buildFlowGraph(contract);
  const planned = planFlows(contract, graph, policy, { maxRequests: policy.budget.maxRequests, maxFlows: Number.MAX_SAFE_INTEGER, pagesPerList: PAGES_PER_LIST }, 1);
  const flows = { flows: planned.flows.filter((flow) => flow.kind === "read-walk"), unplanned: planned.unplanned };
  const plan: CheckPlan = {
    contract,
    subjects: [plannedControlSpec(runtime.version)],
    target: target.kind === "stand-in" ? { kind: "stand-in" } : { kind: "live", baseUrl: target.baseUrl, policy, credentials: target.credential !== undefined ? [...contract.graph.auth.schemes.keys()].map((scheme) => ({ scheme, env: target.credential! })) : [] },
    cases: { schema: "lockstep.cases/v1", contract: contract.digest, cases: [], skipped: [] },
    flows,
    seed: 1,
    runDir: runtime.workspace.scratch("observe-run"),
    requestsPlanned: { read: 0, write: 0 },
    subjectIds: [],
    runId,
  };
  const verdict = await runCheck(plan, { cwd: runtime.cwd, tool: "check" }, runtime);
  const responseSide = (finding: Finding): boolean => finding.code.startsWith("LS-RES-") || finding.code.startsWith("LS-API-");
  const findings = verdict.findings.filter(responseSide);
  const gating = verdict.gating.filter((fingerprint) => findings.some((finding) => finding.fingerprint === fingerprint));
  const result: Verdict["result"] = verdict.result === "cannot-judge" ? "cannot-judge" : gating.length > 0 ? "fail" : "pass";
  return { ...verdict, findings, gating, result, ok: result === "pass" };
}
