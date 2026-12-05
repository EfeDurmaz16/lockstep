/**
 * runVectors (design-pr6 5.13). Vectors are grouped by (spec, config, mint mode); each group gets one subject
 * per target, one recording server (two when a vector redirects to a second origin) and one worker, and its
 * vectors run one after another on that worker. Groups run `jobs` at a time. A kit is generated once per group
 * and written under the cache by content hash, so two mint modes whose kits are byte-identical share one folder
 * and one Go host build.
 */
import { canonicalJson } from "../corpus-registry.js";
import { loadContract, type RuntimeContract } from "../emit/contract.js";
import type { Spawner } from "../runtime/spawn.js";
import { startRecordingServer, startWorker, WirekitError, type CallControl, type CallResult, type Exchange, type LoadSpec, type RecordingServer, type Script, type WorkerClient } from "../wirekit/index.js";
import { compareVector, unsupportedFields } from "./compare.js";
import { loadVectors } from "./load.js";
import { clientOptionsFor, credentialsFor, descriptorsFor, vectorSubject, type VectorKitMemo, type VectorSubject } from "./subjects.js";
import { sdkTargetOf, VECTOR_TARGETS, type MintMode, type Vector, type VectorArea, type VectorResult, type VectorTarget } from "./types.js";

export interface RunVectorsOptions {
  subject: "kit" | "runtime";
  targets: readonly VectorTarget[];
  mint: readonly MintMode[];
  areas?: readonly VectorArea[];
  ids?: readonly string[];
  cacheDir: string;
  packageRootDir: string;
  jobs?: number;
  spawn: Spawner;
  /** Lines for the operator (a skipped target and why). Default: none. */
  log?: (line: string) => void;
}

export interface VectorRun {
  results: VectorResult[];
  totals: Record<VectorTarget, { pass: number; fail: number; skipped: number }>;
  wallMs: number;
  /** A host that failed to start (not a missing toolchain): its vectors are failed, and the command exits 2. */
  hostErrors: string[];
}

/** The default credential a vector without `client.credentials` gets, in neutral spelling. */
export const VECTOR_CREDENTIAL = Object.freeze({ apiKey: "vk_test" });
const SECOND = "{{second}}";
/**
 * A call may legitimately wait the contract's Retry-After cap before its retry lands (retry/retry-after-capped), so
 * the worker's call timeout is that cap plus this margin, never the cap itself.
 */
const CALL_TIMEOUT_MARGIN_MS = 60_000;
const START_TIMEOUT_MS = 240_000;

interface Unit { spec: string; config: Vector["config"]; mint: MintMode; target: VectorTarget; vectors: Vector[] }

/** The script with every "{{second}}" in a string replaced by the second server's URL. */
export function substituteSecond<T>(value: T, url: string): T {
  if (typeof value === "string") return value.split(SECOND).join(url) as T;
  if (Array.isArray(value)) return value.map((item) => substituteSecond(item, url)) as T;
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, substituteSecond(item, url)])) as T;
  }
  return value;
}

function unitsOf(vectors: readonly Vector[], options: RunVectorsOptions): Unit[] {
  const units = new Map<string, Unit>();
  for (const mint of options.mint) {
    for (const vector of vectors) {
      const targets = options.targets.filter((target) => !vector.targets || vector.targets.includes(target));
      for (const target of targets) {
        const key = canonicalJson({ spec: vector.spec, config: vector.config ?? null, mint, target });
        let unit = units.get(key);
        if (!unit) {
          unit = { spec: vector.spec, config: vector.config, mint, target, vectors: [] };
          units.set(key, unit);
        }
        unit.vectors.push(vector);
      }
    }
  }
  return [...units.values()];
}

function result(vector: Vector, unit: Unit, subject: "kit" | "runtime", status: VectorResult["status"], diffs: readonly string[], ms: number, why?: string): VectorResult {
  return { id: vector.id, target: unit.target, subject, mint: unit.mint, status, ...(why !== undefined ? { why } : {}), diffs, ms };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function loadFor(subject: VectorSubject, vector: Vector): LoadSpec {
  const options = { ...(subject.load.client?.options ?? {}), ...clientOptionsFor(subject.target, subject.kind, vector.client?.options ?? {}) };
  const derive = proposedClient(vector).derive;
  const client = {
    ...subject.load.client,
    options,
    ...(derive ? { derive: clientOptionsFor(subject.target, subject.kind, derive) } : {}),
  };
  return {
    ...subject.load,
    credentials: credentialsFor(subject.target, vector.client?.credentials ?? VECTOR_CREDENTIAL),
    ...(vector.client?.env ? { env: vector.client.env } : {}),
    ...(Object.keys(options).length || subject.load.client || derive ? { client } : {}),
  };
}

/**
 * Proposed vector fields (design-pr6 v-a) that src/vectors/types.ts does not list yet, so runtime/vectors/schema.json
 * stays as frozen: `client.derive`, `call.via`, `call.abortAfterMs`, `call.concurrent`, `call.options.query` and a
 * null header. compare.unsupportedFields names any other unknown field, so none is ignored.
 */
interface ProposedCall {
  via?: CallControl["via"];
  abortAfterMs?: number;
  concurrent?: number;
}

function proposedClient(vector: Vector): { derive?: Record<string, unknown> } {
  const derive = (vector.client as { derive?: unknown } | undefined)?.derive;
  return isRecord(derive) ? { derive } : {};
}

function controlOf(call: ProposedCall, alias: string[] | undefined): CallControl {
  return {
    ...(call.via !== undefined ? { via: call.via } : {}),
    ...(call.via === "alias" && alias ? { alias } : {}),
    ...(call.abortAfterMs !== undefined ? { abortAfterMs: call.abortAfterMs } : {}),
    ...(call.concurrent !== undefined ? { concurrent: call.concurrent } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The proposed `call.then` follow-ups (design-pr6 v-a): one call each, in order, on the same client. */
export interface FollowUpCall {
  readonly args?: Vector["call"]["args"];
  readonly mode?: Vector["call"]["mode"];
  readonly options?: Vector["call"]["options"];
  readonly via?: CallControl["via"];
}

function followUps(vector: Vector): readonly FollowUpCall[] {
  const then = (vector.call as { then?: unknown }).then;
  return Array.isArray(then) ? (then as FollowUpCall[]) : [];
}

async function runOne(vector: Vector, unit: Unit, subject: VectorSubject, worker: WorkerClient, servers: { primary: RecordingServer; second?: RecordingServer }, contract: RuntimeContract, packageRootDir: string): Promise<VectorResult> {
  const started = performance.now();
  const elapsed = (): number => Math.round(performance.now() - started);
  const expect = unit.mint === "when-declared" && vector.expectWhenMinting ? vector.expectWhenMinting : vector.expect;
  const unsupported = unsupportedFields(vector, expect);
  if (unsupported.length) return result(vector, unit, subject.kind, "fail", [`the runner does not support ${unsupported.join(", ")} yet`], elapsed());
  try {
    const loaded = await worker.load(loadFor(subject, vector));
    if (loaded.missing.includes(vector.opKey)) return result(vector, unit, subject.kind, "fail", [`the ${subject.kind} has no resolved binding for ${vector.opKey}`], elapsed());
    if (!subject.load.bindings[vector.opKey]) return result(vector, unit, subject.kind, "fail", [`the ${subject.kind} has no binding for ${vector.opKey}`], elapsed());
    let script: Script = vector.script;
    let secondFrom = 0;
    if (vector.secondScript) {
      const second = servers.second!;
      second.load(vector.secondScript);
      secondFrom = second.exchanges().length;
      script = substituteSecond(vector.script, second.url);
    }
    const first = vector.call as ProposedCall;
    const steps = [first, ...followUps(vector)];
    let alias: string[] | undefined;
    if (steps.some((step) => step.via === "alias") && subject.kind === "kit") {
      alias = aliasPathOf(packageRootDir, unit, vector);
      if (!alias) return result(vector, unit, subject.kind, "fail", [`the ${unit.target} kit has no deprecated alias for ${vector.opKey} (the descriptor lists no renamedFrom)`], elapsed());
    }
    let call: CallResult = await worker.call(vector.opKey, vector.call.args ?? {}, vector.call.mode ?? "call", {
      script,
      ...(vector.call.limit !== undefined ? { limit: vector.call.limit } : {}),
      ...(vector.call.options ? { options: vector.call.options } : {}),
      ...controlOf(first, alias),
    });
    // call.then: serial follow-up calls on the same client and script. The window is every call's wire; the
    // result and error are the last call's; the warnings are every call's.
    const wire: Exchange[] = [...call.wire];
    const warnings: string[] = [...(call.outcome.warnings ?? [])];
    let ms = call.ms;
    for (const next of followUps(vector)) {
      const after = await worker.call(vector.opKey, next.args ?? vector.call.args ?? {}, next.mode ?? vector.call.mode ?? "call", {
        ...(vector.call.limit !== undefined ? { limit: vector.call.limit } : {}),
        ...(next.options ? { options: next.options } : {}),
        ...controlOf(next, alias),
      });
      wire.push(...after.wire);
      warnings.push(...(after.outcome.warnings ?? []));
      ms += after.ms;
      call = after;
    }
    call = { ...call, outcome: { ...call.outcome, warnings }, wire, ms };
    const secondOrigin: Exchange[] = servers.second && vector.secondScript ? servers.second.exchanges().slice(secondFrom) : [];
    const diffs = compareVector(vector, expect, call, { target: unit.target, contract, secondOrigin });
    return result(vector, unit, subject.kind, diffs.length ? "fail" : "pass", diffs, elapsed());
  } catch (error) {
    const code = error instanceof WirekitError ? `${error.code}: ` : "";
    return result(vector, unit, subject.kind, "fail", [`host: ${code}${message(error)}`], elapsed());
  }
}

/** The deprecated old name of the vector's operation on a kit, as an accessor path (descriptor renamedFrom). */
function aliasPathOf(packageRootDir: string, unit: Unit, vector: Vector): string[] | undefined {
  const sdk = sdkTargetOf(unit.target);
  const descriptors = descriptorsFor(packageRootDir, unit.spec, [sdk], unit.mint, unit.config);
  const old = descriptors[sdk]?.operations[vector.opKey]?.renamedFrom?.[0];
  return old ? old.split(".") : undefined;
}

/** The worker's per-call timeout: the contract's Retry-After cap plus a margin. */
export function callTimeoutMs(contract: RuntimeContract): number {
  return contract.retry.retryAfterCapMs + CALL_TIMEOUT_MARGIN_MS;
}

async function runUnit(unit: Unit, options: RunVectorsOptions, contract: RuntimeContract, memo: VectorKitMemo, hostErrors: string[]): Promise<VectorResult[]> {
  const label = `${unit.spec} ${unit.target} mint=${unit.mint}`;
  let subject: VectorSubject;
  try {
    subject = await vectorSubject({ kind: options.subject, target: unit.target, spec: unit.spec, mint: unit.mint, config: unit.config, packageRootDir: options.packageRootDir, cacheDir: options.cacheDir, spawn: options.spawn }, memo);
  } catch (error) {
    // The subject is the product under test: a kit that does not generate fails its vectors (red), it is not a runner error.
    options.log?.(`vectors: ${label}: the subject did not build: ${message(error)}`);
    return unit.vectors.map((vector) => result(vector, unit, options.subject, "fail", [`subject did not build: ${message(error)}`], 0));
  }
  if (subject.skip) {
    options.log?.(`vectors: ${label}: ${subject.skip}`);
    return unit.vectors.map((vector) => result(vector, unit, options.subject, "skipped", [], 0, subject.skip));
  }
  const primary = await startRecordingServer();
  const second = unit.vectors.some((vector) => vector.secondScript) ? await startRecordingServer() : undefined;
  let worker: WorkerClient | undefined;
  try {
    try {
      worker = await startWorker(primary, loadFor(subject, unit.vectors[0]!), { ...subject.worker, callTimeoutMs: callTimeoutMs(contract), startTimeoutMs: START_TIMEOUT_MS });
    } catch (error) {
      if (error instanceof WirekitError && error.code === "toolchain-missing") {
        options.log?.(`vectors: ${label}: ${error.message}`);
        return unit.vectors.map((vector) => result(vector, unit, subject.kind, "skipped", [], 0, error.message));
      }
      hostErrors.push(`${label}: ${message(error)}`);
      return unit.vectors.map((vector) => result(vector, unit, subject.kind, "fail", [`host did not start: ${message(error)}`], 0));
    }
    const out: VectorResult[] = [];
    for (const vector of unit.vectors) out.push(await runOne(vector, unit, subject, worker, { primary, ...(second ? { second } : {}) }, contract, options.packageRootDir));
    return out;
  } finally {
    await worker?.close().catch(() => undefined);
    await primary.close();
    await second?.close();
    await subject.dispose();
  }
}

function emptyTotals(): VectorRun["totals"] {
  return Object.fromEntries(VECTOR_TARGETS.map((target) => [target, { pass: 0, fail: 0, skipped: 0 }])) as VectorRun["totals"];
}

export function totalsOf(results: readonly VectorResult[]): VectorRun["totals"] {
  const totals = emptyTotals();
  for (const row of results) {
    const bucket = totals[row.target];
    if (row.status === "pass") bucket.pass += 1;
    else if (row.status === "fail") bucket.fail += 1;
    else bucket.skipped += 1;
  }
  return totals;
}

function order(a: VectorResult, b: VectorResult): number {
  const keys = (row: VectorResult): string[] => [row.id, String(VECTOR_TARGETS.indexOf(row.target)), row.mint];
  const left = keys(a);
  const right = keys(b);
  for (let i = 0; i < left.length; i += 1) if (left[i] !== right[i]) return left[i]! < right[i]! ? -1 : 1;
  return 0;
}

/** Throws a VectorLoadError when the catalog cannot be read; a host that fails is recorded in hostErrors. */
export async function runVectors(options: RunVectorsOptions): Promise<VectorRun> {
  const started = performance.now();
  const contract = loadContract(options.packageRootDir);
  const vectors = loadVectors(options.packageRootDir, { ...(options.areas ? { areas: options.areas } : {}), ...(options.ids ? { ids: options.ids } : {}) });
  const units = unitsOf(vectors, options);
  const memo: VectorKitMemo = new Map();
  const hostErrors: string[] = [];
  const results: VectorResult[] = [];
  const jobs = Math.max(1, Math.min(options.jobs ?? 2, units.length || 1));
  let next = 0;
  const lanes = Array.from({ length: jobs }, async () => {
    while (next < units.length) {
      const unit = units[next++]!;
      results.push(...(await runUnit(unit, options, contract, memo, hostErrors)));
    }
  });
  await Promise.all(lanes);
  results.sort(order);
  return { results, totals: totalsOf(results), wallMs: Math.round(performance.now() - started), hostErrors };
}
