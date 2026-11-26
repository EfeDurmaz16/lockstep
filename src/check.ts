import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { kitIdentity } from "./client/identity.js";
import { graphOfView } from "./graph/legacy.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { typescript } from "./typescript-lazy.js";
import { operationRef, operationsOf, type ApiIR, type Operation, type Schema } from "./ir.js";
import { omissionLine } from "./adapter.js";
import { splitWaivedOmissions } from "./overlay.js";
import { fidelityLines, fidelitySummary, type FidelitySummary } from "./fidelity.js";
import { asyncClientClassName, clientClassName, surfacePlanFromFiles } from "./legacy-emit/plan.js";
import { kitCalls } from "./legacy-emit/docs.js";
import { validateValue } from "./legacy-emit/shared.js";
import { viewKitFiles } from "./kit/generate.js";
import { GRAPH_FILE } from "./graph/serialize.js";
import { cliProcessEnv } from "./cli-kit/model.js";
import { jsIdent } from "./ident.js";
import { writeGenerated } from "./write.js";
import { callTsBinding, compare, generatedTsBindings, isRequestCause, runHttp, runPython, runTs, tsBindingOf, tsBindingSource, type Mismatch, type Observation, type Step } from "./harness.js";
import type { TsBinding } from "./emit/ts/calls.js";
import { specWireFindings } from "./spec-wire.js";
import { coverageOf, operationProbes, proposeScenarios, scenarioInputGaps, type ProposedScenario } from "./propose.js";
import { seedId, startReferenceServer, type ServeHandle } from "./serve.js";
import { dispatchParams, scalarKind } from "./schema.js";
import { applyDispatchDefaults, executeScenario, resolveSteps, type ClientTarget, type GoClientTarget } from "./scenario.js";
import {
  buildCoverage,
  coverageLines,
  oracleLines,
  parseOmissionThreshold,
  routeKey,
  summaryLine,
  type CoverageSummary,
  type ModeledOutcome,
  type OperationCoverage,
  type OracleSummary,
} from "./check-coverage.js";
import { compileRawOracle, kitUserAgents, OracleRecorder, violationLine, type RecordedViolation } from "./raw-oracle.js";
import { disposeGoHarness, goPlanFor } from "./go/harness.js";
import { goToolchain } from "./go/gate.js";
import { runDocsExamples, type DocsRunReport } from "./docs-run.js";
import { redactString } from "./redact.js";
import { strictTypeErrors, type KitTypeError } from "./typecheck.js";
import { pythonEntryPath } from "./emit/python/layout.js";

export { strictTypeErrors, type KitTypeError } from "./typecheck.js";

export interface ClaimResult {
  id: "1" | "2" | "3" | "4";
  title: string;
  ok: boolean;
  detail: string;
}

export interface CheckReport {
  name: string;
  version: string;
  operations: number;
  resources: number;
  generated: string[];
  scenarios: number;
  findings: number;
  ok: boolean;
  claims: ClaimResult[];
  /** Omissions the overlay named in waiveOmissions. */
  waived?: string[];
  /** Constructs kept with reduced fidelity. A pass with these is a pass for what the kit carries, not for what the spec declares. */
  reducedFidelity?: FidelitySummary;
  /** Counts over every declared operation. They add up to `declared`. */
  coverage: CoverageSummary;
  /** One row per declared operation, modeled or omitted. */
  operationCoverage: OperationCoverage[];
  /** What the raw-spec oracle saw on the wire. */
  oracle: OracleSummary;
  /** What was proven, what was sampled, what was skipped and why. */
  summary: string;
  /** Whether claim 1 replayed the scenarios through the generated Go SDK, and if not, why. */
  go?: { ran: boolean; detail: string };
  lines: string[];
}

/** The stable shape `lockstep check --json` prints. Documented in docs/verification.md. */
export interface CheckJson {
  schema: "lockstep.check/v2";
  ok: boolean;
  result: "PASS" | "FAIL";
  summary: string;
  coverage: CoverageSummary;
  claims: ClaimResult[];
  oracle: OracleSummary;
  operations: OperationCoverage[];
  omissions: NonNullable<ApiIR["omitted"]>;
  waived?: string[];
  reducedFidelity?: FidelitySummary;
}

export function checkJson(ir: ApiIR, report: CheckReport): CheckJson {
  return {
    schema: "lockstep.check/v2",
    ok: report.ok,
    result: report.ok ? "PASS" : "FAIL",
    summary: report.summary,
    coverage: report.coverage,
    claims: report.claims,
    oracle: report.oracle,
    operations: report.operationCoverage,
    omissions: ir.omitted ?? [],
    ...(report.waived ? { waived: report.waived } : {}),
    ...(report.reducedFidelity ? { reducedFidelity: report.reducedFidelity } : {}),
  };
}

export interface CheckOptions {
  limit?: number;
  claims?: boolean;
  files?: Record<string, string>;
  waiveOmissions?: string[];
  /**
   * The parsed OpenAPI or Swagger document, before any IR. When present the
   * reference server validates every request against it, so a construct the
   * parser dropped fails the check instead of agreeing with itself.
   */
  rawSpec?: unknown;
  /** `10%` (default), `0`, `3`. Unwaived omissions above this fail the run. */
  maxOmitted?: string;
  /** Exercise every modeled operation no scenario reached. Default true. */
  sweep?: boolean;
  /** Fail when the raw-spec oracle cannot run (no OpenAPI or Swagger document). */
  requireOracle?: boolean;
}

/** Flags that shape the local coverage run and mean nothing to `--against` or `--emulate`. */
export const LOCAL_CHECK_FLAGS = ["--max-omitted", "--no-sweep", "--require-oracle"] as const;

/**
 * The error to print when a local-only flag is combined with `--against` or
 * `--emulate`. Those paths still refuse on any unwaived omission and never
 * sweep, so accepting the flag silently would promise what does not happen.
 */
export function localFlagConflict(argv: string[]): string | undefined {
  const remote = argv.includes("--against") ? "--against" : argv.includes("--emulate") ? "--emulate" : undefined;
  const given = LOCAL_CHECK_FLAGS.filter((flag) => argv.includes(flag));
  if (!remote || !given.length) return undefined;
  return `${given.join(", ")} ${given.length === 1 ? "applies" : "apply"} to the local check only; ${remote} still refuses on any unwaived omission and does not sweep`;
}

function materialize(value: unknown): unknown {
  if (typeof value === "string") {
    if (value === "TODO_email") return "user@example.com";
    if (value === "TODO_name") return "Example";
    if (value.startsWith("TODO_")) return `example-${value.slice(5)}`;
    return value;
  }
  if (Array.isArray(value)) return value.map(materialize);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = materialize(item);
    return out;
  }
  return value;
}

export function runnable(scenarios: ProposedScenario[]): ProposedScenario[] {
  return locallyRunnable(scenarios)
    .map((item) => materialize(item) as ProposedScenario);
}

function locallyRunnable(scenarios: ProposedScenario[]): ProposedScenario[] {
  return scenarios
    .filter((item) => item.reason !== "delete")
    .filter((item) => item.needsHuman.every((need) => need === "body"));
}

function asOptions(limitOrOptions: number | CheckOptions): CheckOptions {
  return typeof limitOrOptions === "number" ? { limit: limitOrOptions } : limitOrOptions;
}

function formatTypeErrors(errors: KitTypeError[]): string {
  return errors
    .slice(0, 3)
    .map((error) => `${error.file}:${error.line} ${error.message}`)
    .join("; ");
}

function compileJs(dir: string, names: string[]): void {
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ type: "module" })}\n`);
  for (const name of names) {
    const js = typescript().transpileModule(readFileSync(join(dir, name), "utf8"), {
      compilerOptions: { module: typescript().ModuleKind.ESNext, target: typescript().ScriptTarget.ES2022 },
      fileName: name,
    }).outputText;
    writeFileSync(join(dir, name.replace(".ts", ".js")), js);
  }
}

function runProcess(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { env });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error(`${command} timed out`));
    }, 15_000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      done({ status, stdout, stderr });
    });
  });
}

type SdkClient = Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>>;

/** The values of a kit call as the harness binds them: path values by name, the body; check sends no query. */
function boundValues(call: ReturnType<typeof kitCalls>[number]) {
  return { args: Object.fromEntries(call.pathArgs.map((value, index) => [call.pathNames[index]!, value])), ...(call.body ? { body: call.body } : {}), query: {} };
}

async function sdkValue(client: SdkClient, call: ReturnType<typeof kitCalls>[number], bindings?: ReadonlyMap<string, TsBinding>): Promise<unknown> {
  // A native kit is called through the binding its surface manifest records (path values, then one params object).
  const binding = tsBindingOf(bindings, call.op);
  if (binding) return callTsBinding(client as unknown as Record<string, unknown>, binding, boundValues(call));
  const ns = client[call.resource] ?? client[jsIdent(call.resource)];
  const fn = ns?.[call.verb];
  if (!fn) throw new Error(`SDK missing ${call.resource}.${call.verb}`);
  return fn(...call.pathArgs.map(String), ...call.tail);
}

export function formatCheck(report: CheckReport): string {
  return `${report.lines.join("\n")}\n`;
}

function formatSampledCheck(claim: ClaimResult): string {
  return `${claim.ok ? "✓" : "✗"} Check ${claim.id} ${claim.title}\n  ${claim.detail}`;
}

const SCENARIO_LANGUAGES = ["typescript", "python", "python-async"];
const SWEEP_IGNORE = ["id", "created_at"];

interface SweepOutcome {
  swept: Set<string>;
  findings: Map<string, string[]>;
  skipped: Map<string, string>;
}

/**
 * Whether claims 2 and 3 can call this operation the way the spec accepts.
 * They pass path arguments only, so a required query or header input the
 * caller must choose would go unsent and the raw-spec oracle would rightly
 * reject a request that check itself built. Dispatch constants are fine: the
 * transport sends them unprompted.
 */
export function pickerCanCall(op: Operation): boolean {
  const dispatch = dispatchParams(op);
  return op.queryParams.every((param) => !param.required || param.name in dispatch.query)
    && op.headerParams.every((param) => !param.required || param.name in dispatch.headers);
}

/**
 * True when an oracle `parameter` violation names an input the IR models as
 * required on that route, so the generated SDK takes it and a real caller can
 * send it. A parameter the IR does not know stays a finding: the kit lost it.
 */
function irExposesParameter(ir: ApiIR, row: RecordedViolation): boolean {
  if (row.kind !== "parameter" || !row.parameter) return false;
  const [method = "", ...rest] = row.operation.split(" ");
  const key = routeKey(method, rest.join(" "));
  const wanted = row.parameter;
  const same = (name: string) => (wanted.in === "query" ? name === wanted.name : name.toLowerCase() === wanted.name.toLowerCase());
  return ir.resources.some((resource) => resource.operations.some((op) => {
    if (routeKey(op.method, op.path) !== key) return false;
    const params = wanted.in === "query" ? op.queryParams : wanted.in === "header" ? op.headerParams : [];
    return params.some((param) => param.required && same(param.name));
  }));
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export type SweepVerdict = { kind: "finding" } | { kind: "skip"; cause: string };

const UNPROVEN_ANSWER = "the reference server's answer did not satisfy the declared response schema, so the call proves nothing";

/**
 * What the reference server's answer got wrong by the response schema, or
 * undefined when it is a valid answer. Two validators: the one the harness runs
 * on the client's value (so equal values get equal verdicts), and the stricter
 * spec-wire reader that resolves named schemas, the way the SDK's own validator does.
 */
function serverAnswerProblem(http: Observation, schemas: Record<string, Schema>): string | undefined {
  if (!http.ok || http.value === undefined || !http.schema || http.stream) return undefined;
  try {
    validateValue(http.schema, http.value);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  const strict = specWireFindings(http.schema, http.value, schemas).find((finding) => finding.kind !== "extra_field");
  return strict ? `${strict.path}: ${strict.detail}` : undefined;
}

/**
 * Whether one sweep mismatch is a finding about the kit or a statement about
 * the stand-in server. Decided from the HTTP side only. The client's error text
 * cannot tell an SDK that mangled a good answer from a server that sent a bad
 * one ("missing required" reads the same in both), and reading it let a broken
 * decode pass as skipped with the server blamed.
 */
export function sweepVerdict(mismatch: Mismatch, http: Observation | undefined, schemas: Record<string, Schema>): SweepVerdict {
  if (mismatch.surface === "http") {
    if (mismatch.class === "harness" && mismatch.cause.startsWith("reference server never routed")) {
      // A limit of the stand-in server. The raw-spec oracle saw the same
      // request and fails the operation by itself if the route is wrong.
      return { kind: "skip", cause: "the reference server could not route this path, so the call proves nothing; the raw-spec oracle still judged the request" };
    }
    if (mismatch.class === "spec") return { kind: "skip", cause: `${UNPROVEN_ANSWER} (${mismatch.cause.replace(/^spec: /, "")})` };
    return { kind: "finding" };
  }
  // A request built differently is about the client whatever came back.
  if (isRequestCause(mismatch.cause)) return { kind: "finding" };
  const problem = http ? serverAnswerProblem(http, schemas) : undefined;
  return problem ? { kind: "skip", cause: `${UNPROVEN_ANSWER} (${problem})` } : { kind: "finding" };
}

/**
 * One synthesized call per modeled operation that no scenario reached, through
 * raw HTTP and through the generated TypeScript SDK, in the same order from the
 * same seeded store. Cheap enough to run on a thousand operations: both sides
 * are in-process and each makes one request per operation.
 */
async function runSweep(
  ir: ApiIR,
  reached: Set<string>,
  server: ServeHandle,
  sdkPath: string,
  surfacePlan: ReturnType<typeof surfacePlanFromFiles>,
): Promise<SweepOutcome> {
  const outcome: SweepOutcome = { swept: new Set(), findings: new Map(), skipped: new Map() };
  const steps: Step[] = [];
  const refOfStep = new Map<string, string>();
  const deletes = new Set<string>();
  for (const probe of operationProbes(ir)) {
    const ref = operationRef(ir, probe.operation);
    if (reached.has(ref)) continue;
    if (probe.operation.stream) {
      outcome.skipped.set(ref, "streaming operation, not swept");
      continue;
    }
    if (probe.operation.graphql) {
      // One endpoint, variables instead of slots: a synthesized call says little,
      // and the raw-spec oracle does not read SDL.
      outcome.skipped.set(ref, "GraphQL operation, not swept; the sweep covers REST operations");
      continue;
    }
    const needs = probe.scenario.needsHuman.filter((need) => need !== "body");
    if (needs.length) {
      outcome.skipped.set(ref, `needs input the proposer could not synthesize: ${needs.join(", ")}`);
      continue;
    }
    const ready = materialize(probe.scenario) as ProposedScenario;
    const gaps = scenarioInputGaps(ir, ready);
    if (gaps.length) {
      outcome.skipped.set(ref, `synthesized input is not valid for the spec: ${gaps[0]}`);
      continue;
    }
    const step = resolveSteps(ready, {})[0];
    if (!step) continue;
    // The proposer invents an id; the reference store holds seeded ones. Point
    // every path slot at the first seeded record, the way the kit's own
    // examples do, so a read or a delete lands on something that exists.
    const resource = ir.resources.find((candidate) => candidate.name === probe.resource);
    for (const param of probe.operation.pathParams) {
      if ((param.schema as { enum?: unknown[] }).enum?.length || !resource) continue;
      const seeded = seedId(resource, 1, ir.schemas);
      const kind = scalarKind(param.schema, ir.schemas);
      step.args[param.name] = kind === "integer" || kind === "number"
        ? (typeof seeded === "number" ? seeded : 1)
        : kind === "boolean"
          ? (typeof seeded === "boolean" ? seeded : true)
          : String(seeded);
    }
    applyDispatchDefaults(ir, step);
    steps.push(step);
    refOfStep.set(step.name, ref);
    if (probe.operation.method.toUpperCase() === "DELETE") deletes.add(step.name);
  }
  if (!steps.length) return outcome;
  // Deletes go last: both sides replay the same order against the same store,
  // and a delete in the middle would turn every later read of that record into a 404.
  const destructive = (step: Step) => (deletes.has(step.name) ? 1 : 0);
  steps.sort((left, right) => destructive(left) - destructive(right));
  const target = { baseUrl: server.url, token: server.token, surfacePlan };
  try {
    await server.reset();
    const http = await runHttp(ir, steps, target);
    await server.reset();
    const observed = await runTs(sdkPath, clientClassName(ir), ir, steps, { ...target, target: "generated-semantic" });
    const report = compare(http, observed.map((row) => ({ ...row, label: "generated TypeScript" })), ir.schemas, SWEEP_IGNORE);
    const httpOfStep = new Map(http.map((row) => [row.step, row]));
    const skip = (ref: string, cause: string) => {
      if (!outcome.skipped.has(ref)) outcome.skipped.set(ref, redactString(cause));
    };
    for (const mismatch of report.mismatches) {
      const ref = refOfStep.get(mismatch.step);
      if (!ref) continue;
      const verdict = sweepVerdict(mismatch, httpOfStep.get(mismatch.step), ir.schemas);
      if (verdict.kind === "skip") {
        skip(ref, verdict.cause);
        continue;
      }
      outcome.findings.set(ref, [...(outcome.findings.get(ref) ?? []), redactString(`generated TypeScript: ${mismatch.cause}`)]);
    }
    for (const row of http) {
      const ref = refOfStep.get(row.step);
      if (!ref || outcome.findings.has(ref) || outcome.skipped.has(ref)) continue;
      // Two clients agreeing on an error proves they agree, not that the call works.
      if (!row.ok || (row.status ?? 200) >= 400) {
        outcome.skipped.set(ref, `the reference server answered ${row.status ?? "an error"} to the synthesized call, so agreement proves nothing`);
      } else {
        outcome.swept.add(ref);
      }
    }
  } catch (error) {
    // An unrunnable gate is an unknown, never a pass.
    const cause = `sweep did not run: ${error instanceof Error ? error.message : String(error)}`;
    for (const ref of refOfStep.values()) outcome.skipped.set(ref, redactString(cause));
    outcome.swept.clear();
    outcome.findings.clear();
  } finally {
    await server.reset();
  }
  return outcome;
}

export async function runLocalCheck(ir: ApiIR, limitOrOptions: number | CheckOptions = 20): Promise<CheckReport> {
  const options = asOptions(limitOrOptions);
  const limit = options.limit ?? 20;
  const withClaims = options.claims !== false;
  const { waived, refused } = splitWaivedOmissions(ir.omitted, options.waiveOmissions);
  const threshold = parseOmissionThreshold(options.maxOmitted);
  const sweepEnabled = options.sweep !== false;
  const generated = options.files ?? viewKitFiles(ir);
  const surfacePlan = surfacePlanFromFiles(ir, generated);
  const dir = mkdtempSync(join(tmpdir(), "lockstep-check-"));
  writeGenerated(dir, generated);
  const proposed = proposeScenarios(ir, limit);
  const coverage = coverageOf(ir, proposed);
  const scenarios = locallyRunnable(proposed);
  const readiness = scenarios.map((scenario) => ({ scenario, gaps: scenarioInputGaps(ir, scenario) }));
  const readyScenarios = runnable(readiness.filter((entry) => entry.gaps.length === 0).map((entry) => entry.scenario));
  const operationCount = ir.resources.reduce((total, resource) => total + resource.operations.length, 0);
  const omittedCount = ir.omitted?.length ?? 0;
  const declaredOperationCount = operationCount + omittedCount;
  const omittedDetail = `${omittedCount} declared operation${omittedCount === 1 ? " was" : "s were"} omitted`;
  // The kit's clients send their own product's user agent; the oracle names them by it.
  const recorder = options.rawSpec !== undefined ? new OracleRecorder(compileRawOracle(options.rawSpec), kitUserAgents(generated)) : undefined;
  const server = await startReferenceServer(ir, 0, recorder ? { observe: recorder.observe } : undefined);
  const setPhase = (phase: string) => {
    if (recorder) recorder.phase = phase;
  };
  /** Per modeled operation: reached how, and what went wrong. Keyed by operation ref. */
  const reachedByScenario = new Set<string>();
  /** Touched by a scenario, but no step on it got a matched 2xx. Value: the status it got. */
  const errorPathOnly = new Map<string, string>();
  const findingsByRef = new Map<string, string[]>();
  let sweep: SweepOutcome = { swept: new Set(), findings: new Map(), skipped: new Map() };
  let selectedCalls: ReturnType<typeof kitCalls> = [];
  const goPlan = generated["go/go.mod"] ? goPlanFor(ir, generated) : undefined;
  const goSkip = !goPlan
    ? "no Go module was generated"
    : goPlan.unsupported
      // The capability ledger omits GraphQL operations on Go (src/client/ledger.ts): a kit whose every operation is one
      // has no Go method to run, which is a skipped language, not a failing one.
      ?? (goPlan.operations.length === 0 && operationsOf(ir).length > 0 && operationsOf(ir).every((op) => op.graphql) ? "the Go SDK omits GraphQL operations (capability ledger)" : undefined)
      ?? (goToolchain() ? undefined : "no go toolchain on PATH");
  const goTargets: GoClientTarget[] = goPlan && !goSkip
    ? [{ id: "generated-go", label: "generated Go", language: "go", path: join(dir, "go"), goPlan, kind: "generated" }]
    : [];
  const clients: Array<ClientTarget | GoClientTarget> = [
    {
      id: "generated-ts",
      label: "generated TypeScript",
      language: "ts",
      path: join(dir, "sdk.ts"),
      className: clientClassName(ir),
      kind: "generated",
    },
    {
      id: "generated-py",
      label: "generated Python",
      language: "py",
      path: pythonEntryPath(dir, generated),
      className: clientClassName(ir),
      kind: "generated",
    },
    {
      id: "generated-py-async",
      label: "generated Python async",
      language: "py",
      path: pythonEntryPath(dir, generated),
      className: asyncClientClassName(ir),
      kind: "generated",
    },
    ...goTargets,
  ];

  let findings = readiness.reduce((total, entry) => total + entry.gaps.length, 0);
  const causes: string[] = readiness.flatMap((entry) => entry.gaps.map((gap) => `${entry.scenario.name} / harness: ${gap}`));
  const claims: ClaimResult[] = [];
  try {
    setPhase("scenarios");
    for (const scenario of readyScenarios) {
      const run = await executeScenario(
        ir,
        scenario,
        // The kit is fixed for the whole check: its Python modules compile once into the check's own folder
        // (Stripe's sdk.py is 19 MB, about 3 s to compile on each of the two Python runs per scenario).
        { baseUrl: server.url, token: server.token, reset: server.reset, surfacePlan, pythonCacheDir: join(dir, ".pycache") },
        clients,
      );
      findings += run.report.mismatches.length;
      for (const mismatch of run.report.mismatches) {
        const cause = redactString(`${scenario.name} / ${mismatch.label ?? mismatch.surface} / ${mismatch.step}: ${mismatch.cause}`);
        causes.push(cause);
        if (mismatch.operationId) findingsByRef.set(mismatch.operationId, [...(findingsByRef.get(mismatch.operationId) ?? []), cause]);
      }
      // Reached means a success ran and matched. Two clients agreeing on a 404
      // prove they agree, not that the success decode works, so an operation
      // a scenario touched only on an error path stays eligible for the sweep.
      const stepKey = (row: { step: string; stepId?: string }) => `${row.stepId ?? ""}\u0000${row.step}`;
      const mismatched = new Set(run.report.mismatches.map(stepKey));
      for (const row of run.report.observations) {
        if (row.surface !== "http" || !row.operationId) continue;
        const status = row.status ?? 0;
        if (row.ok && status >= 200 && status < 300 && !mismatched.has(stepKey(row))) reachedByScenario.add(row.operationId);
        else if (!errorPathOnly.has(row.operationId)) errorPathOnly.set(row.operationId, row.status ? String(row.status) : "an error");
      }
    }
    for (const ref of reachedByScenario) errorPathOnly.delete(ref);
    if (sweepEnabled) {
      setPhase("sweep");
      sweep = await runSweep(ir, reachedByScenario, server, join(dir, "sdk.ts"), surfacePlan);
      for (const [ref, rows] of sweep.findings) {
        findings += rows.length;
        for (const row of rows) causes.push(`sweep ${ref} / ${row}`);
      }
    }
    // The oracle speaks first: it is the one voice that does not share the kit's blind spots.
    const wireViolations = recorder ? [...recorder.violations("scenarios"), ...recorder.violations("sweep")] : [];
    findings += wireViolations.length;
    causes.unshift(...wireViolations.map((row) => `raw-spec oracle / ${violationLine(row)}`));
    claims.push({
      id: "1",
      title: "generated SDKs match HTTP on proposed runnable scenarios",
      ok: scenarios.length > 0 ? findings === 0 : declaredOperationCount === 0,
      detail: findings
        ? `${findings} findings\n  ${causes.slice(0, 8).join("\n  ")}`
          : scenarios.length
          ? `${scenarios.length} scenarios, TypeScript, Python, async Python${goTargets.length ? ", and Go" : ""} matched HTTP${goSkip ? `; Go not run: ${goSkip}` : ""}`
          : declaredOperationCount === 0
            ? "the spec declares no operations"
            : `0 runnable scenarios from ${proposed.length} proposed; the SDK-vs-HTTP sample was not exercised${omittedCount ? `; ${omittedDetail}` : ""}`,
    });

    if (withClaims) {
      // Prefer calls the spec accepts as check sends them. Some specs give no
      // such call (every read needs a query value: Xero, Amadeus,
      // funtranslations); then the old pick runs and the oracle's complaint
      // about an input the kit does expose is check's, not the kit's.
      selectedCalls = kitCalls(ir, surfacePlan, pickerCanCall);
      const unfilledPick = !selectedCalls.length;
      if (unfilledPick) selectedCalls = kitCalls(ir, surfacePlan);
      const calls = selectedCalls;
      const surfaces = ["sdk.ts", "cli.ts", "mcp.ts"];
      const typeErrors = strictTypeErrors(dir, surfaces);

      const classicMcp = !(generated["mcp.ts"] ?? "").includes("export async function execute(");
      const mcpTitle = classicMcp
        ? "selected direct mcp.ts tool calls match the SDK"
        : "selected direct mcp.ts execute calls match the SDK";
      if (!typeErrors) {
        // An unrunnable gate is an unknown, never a pass. See docs/limitations.md.
        const detail = "strict typecheck unavailable: node ambient types did not resolve, so the generated TypeScript was not verified. Install @types/node beside lockstep.";
        claims.push({ id: "2", title: "selected CLI JSON calls match the SDK", ok: false, detail });
        claims.push({ id: "3", title: mcpTitle, ok: false, detail });
      } else if (typeErrors.length) {
        const detail = `generated TypeScript does not typecheck: ${formatTypeErrors(typeErrors)}`;
        claims.push({ id: "2", title: "selected CLI JSON calls match the SDK", ok: false, detail });
        claims.push({ id: "3", title: mcpTitle, ok: false, detail });
      } else if (!calls.length) {
        // A webhooks-only document declares no operations at all: there is no
        // surface to disagree, which is a vacuous pass (claim 1 already treats
        // zero scenarios this way), not an unknown.
        const emptyDetail = declaredOperationCount === 0
          ? "the spec declares no operations"
          : `no comparable call${omittedCount ? `; ${omittedDetail}` : ""}`;
        claims.push({ id: "2", title: "selected CLI JSON calls match the SDK", ok: declaredOperationCount === 0, detail: emptyDetail });
        claims.push({ id: "3", title: mcpTitle, ok: declaredOperationCount === 0, detail: emptyDetail });
      } else {
        compileJs(dir, surfaces);
        const sdkMod = await import(pathToFileURL(join(dir, "sdk.js")).href);
        const Client = sdkMod[clientClassName(ir)] as new (opts: { baseUrl: string; token?: string; apiKey?: string; username?: string; password?: string }) => SdkClient;
        // token is an earlier kit's option, apiKey the native runtime's (runtime/ts ClientOptions). A basic scheme
        // takes the reference token as its user name, as the HTTP side builds its Basic header from it.
        const hasBasic = Object.values(ir.authSchemes ?? {}).some((scheme) => scheme.kind === "basic");
        const client = new Client({ baseUrl: server.url, token: server.token, apiKey: server.token, ...(hasBasic ? { username: server.token, password: "" } : {}) });
        const bindings = generatedTsBindings(join(dir, "sdk.ts"));
        // The kit CLI reads its own product-named variables, never the generator's, and the
        // README examples read the API's own names: a key or base URL the user exported for
        // the real API must not leak into a reference-server run.
        const brand = kitIdentity(graphOfView(ir));
        const env = { ...process.env, ...cliProcessEnv(generated, server.url, server.token), [brand.baseUrlEnv]: server.url, [brand.credentialEnv]: server.token };
        const cliFails: string[] = [];
        const mcpFails: string[] = [];
        let cliRefusedByPick = 0;
        // mcp.ts reads the kit's own names, the ones every surface reads.
        const previousUrl = process.env[brand.baseUrlEnv];
        const previousToken = process.env[brand.credentialEnv];
        process.env[brand.baseUrlEnv] = server.url;
        process.env[brand.credentialEnv] = server.token;
        setPhase("cli and mcp");
        try {
          const mcpMod = (await import(pathToFileURL(join(dir, "mcp.js")).href)) as {
            execute?: (code: string) => Promise<unknown>;
            callTool?: (name: string, args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>;
          };
          for (const call of calls) {
            // A comparable call can still blow up at runtime (the client builds a
            // path the reference server never routes). That is a red claim with a
            // cause, never a crash that eats the whole report.
            let got: unknown;
            try {
              if (call.body) await server.reset?.();
              got = await sdkValue(client, call, bindings);
            } catch (error) {
              const cause = `${call.resource} ${call.verb} threw ${error instanceof Error ? error.message : String(error)}`;
              cliFails.push(cause);
              mcpFails.push(cause);
              continue;
            }
            if (call.body) await server.reset?.();
            const cli = await runProcess(process.execPath, [join(dir, "cli.js"), ...call.cliArgs], env);
            // The #93 CLI checks required flags before it sends. On the fallback pick, which
            // passes path arguments only, its refusal of a missing input is the pick's gap.
            if (cli.status === 2 && unfilledPick && /"reason":"missing_argument"/.test(cli.stderr)) cliRefusedByPick += 1;
            else if (cli.status !== 0) cliFails.push(`${call.resource} ${call.verb} exited ${cli.status}: ${cli.stderr.trim()}`);
            // A call with no body resolves to undefined; the #93 CLI prints null for it in JSON mode.
            else if (got === undefined ? cli.stdout !== "null\n" && cli.stdout !== "" : cli.stdout !== `${JSON.stringify(got)}\n`) cliFails.push(`${call.resource} ${call.verb} JSON did not match the SDK`);
            try {
              if (call.body) await server.reset?.();
              if (classicMcp) {
                const result = await mcpMod.callTool?.(call.toolName, call.toolArgs);
                const text = result?.isError ? undefined : result?.content[0]?.text;
                if (text !== JSON.stringify(got ?? null)) mcpFails.push(`${call.toolName} tool JSON did not match the SDK`);
              } else {
                const binding = tsBindingOf(bindings, call.op);
                const exec = await mcpMod.execute?.(`async () => ${binding ? tsBindingSource(binding, boundValues(call)) : call.tsExpr}`);
                if (JSON.stringify(exec) !== JSON.stringify(got)) mcpFails.push(`${call.resource} ${call.verb} execute JSON did not match the SDK`);
              }
            } catch (error) {
              mcpFails.push(`${call.resource} ${call.verb} threw ${error instanceof Error ? error.message : String(error)}`);
            }
          }
        } finally {
          if (previousUrl === undefined) delete process.env[brand.baseUrlEnv];
          else process.env[brand.baseUrlEnv] = previousUrl;
          if (previousToken === undefined) delete process.env[brand.credentialEnv];
          else process.env[brand.credentialEnv] = previousToken;
        }
        // The SDK, CLI and MCP calls interleave on one operation, so a request
        // the spec would reject reds both claims that rest on it.
        for (const row of recorder?.violations("cli and mcp") ?? []) {
          if (unfilledPick && irExposesParameter(ir, row)) {
            recorder?.excuse(row, "check's call picker passes path arguments only; the generated SDK takes this input");
            continue;
          }
          cliFails.push(`raw-spec oracle / ${violationLine(row)}`);
          mcpFails.push(`raw-spec oracle / ${violationLine(row)}`);
        }
        claims.push({
          id: "2",
          title: "selected CLI JSON calls match the SDK",
          ok: cliFails.length === 0,
          detail: cliFails.length
            ? cliFails.join("; ")
            : `${calls.length - cliRefusedByPick} CLI --json call${calls.length - cliRefusedByPick === 1 ? "" : "s"} matched JSON.stringify of the SDK, strict typecheck clean${cliRefusedByPick ? `; ${cliRefusedByPick} refused before sending for an input the fallback pick leaves out, not counted` : ""}`,
        });
        claims.push({
          id: "3",
          title: mcpTitle,
          ok: mcpFails.length === 0,
          detail: mcpFails.length
            ? mcpFails.join("; ")
            : `${calls.length} ${classicMcp ? "tool" : "execute"} call${calls.length === 1 ? "" : "s"} matched the SDK, strict typecheck clean`,
        });
      }

      // The documented JSON describes the seeded store; the claims above may have
      // grown it (a walked GraphQL connection extends the collection), so reset first.
      await server.reset?.();
      if (operationCount === 0) {
        claims.push({
          id: "4",
          title: "generated README examples match documented JSON",
          ok: declaredOperationCount === 0,
          detail: declaredOperationCount === 0
            ? "the spec declares no operations to document"
            : `${omittedDetail}; no generated example exists`,
        });
      } else {
      setPhase("docs");
      const docs: DocsRunReport = await runDocsExamples({
        ir,
        spec: ir.name,
        readme: generated["README.md"] ?? "",
        files: generated,
        baseUrl: server.url,
        token: server.token,
        reset: server.reset,
      });
      const docViolations = (recorder?.violations("docs") ?? []).map((row) => `raw-spec oracle / ${violationLine(row)}`);
      claims.push({
        id: "4",
        title: "generated README examples match documented JSON",
        ok: docs.ok && docViolations.length === 0,
        detail: docViolations.length
          ? docViolations.join("; ")
          : docs.ok
          ? `${docs.runnable} examples matched documented JSON`
          : docs.examples
              .filter((row) => row.status === "fail")
              .map((row) => `${row.lang}: ${row.detail}`)
              .join("; ")
            // Zero failures and zero passes means the gate never ran. Name the counts;
            // the old fallback said only that examples did not run, which is the input.
            || `0 runnable, ${docs.unrunnable} unrunnable examples`,
      });
      }
    }
  } finally {
    await server.close();
    for (const target of goTargets) await disposeGoHarness(target.path);
  }

  const skipReason = (ref: string): string => {
    const errorStatus = errorPathOnly.get(ref);
    const sweepCause = sweep.skipped.get(ref);
    if (errorStatus) {
      const head = `only an error path ran: a sampled scenario reached it and got ${errorStatus}`;
      return sweepCause ? `${head}; the sweep: ${sweepCause}` : `${head}${sweepEnabled ? "" : ", and the sweep is disabled"}`;
    }
    return sweepCause ?? (sweepEnabled ? "no runnable scenario reached it" : "no sampled scenario reached it and the sweep is disabled");
  };
  const modeled: ModeledOutcome[] = ir.resources.flatMap((resource) =>
    resource.operations.map((op) => {
      const ref = operationRef(ir, op);
      const viaScenario = reachedByScenario.has(ref);
      const viaSweep = sweep.swept.has(ref) || sweep.findings.has(ref);
      return {
        method: op.method,
        path: op.path,
        operationId: op.id,
        resource: resource.name,
        ...(viaScenario ? { reached: "scenario" as const } : viaSweep ? { reached: "sweep" as const } : {}),
        languages: viaScenario ? SCENARIO_LANGUAGES : ["typescript"],
        findings: [...(findingsByRef.get(ref) ?? []), ...(sweep.findings.get(ref) ?? [])],
        skipReason: skipReason(ref),
      };
    }));
  const violations = recorder?.violations() ?? [];
  const oracleLog = recorder?.operationLog() ?? new Map();
  const { operations: operationRows, summary: coverageSummary } = buildCoverage({
    modeled,
    refused,
    waived,
    oracleAvailable: Boolean(recorder),
    oracleLog,
    violations,
    threshold,
  });
  const oracle: OracleSummary = recorder
    ? {
        status: violations.length ? "fail" : "pass",
        dialect: recorder.oracle.dialect,
        requests: recorder.requests,
        operationsObserved: oracleLog.size,
        violations,
        ...(recorder.excused().length ? { excused: recorder.excused() } : {}),
      }
    : {
        status: "unavailable",
        requests: 0,
        operationsObserved: 0,
        violations: [],
        reason: ir.resources.some((resource) => resource.operations.some((op) => op.graphql))
          ? "the source is GraphQL; the oracle reads OpenAPI and Swagger documents"
          : "no raw OpenAPI or Swagger document was given to check",
        ...(options.requireOracle ? { required: true } : {}),
      };
  const claim = (id: ClaimResult["id"]) => claims.find((row) => row.id === id);
  const sampled = [
    ...(claim("2")?.ok ? [`CLI and MCP on ${plural(selectedCalls.length, "selected call")}`] : []),
    ...(claim("4")?.ok ? ["README examples"] : []),
  ];
  const summary = summaryLine({ summary: coverageSummary, oracle, scenarios: readyScenarios.length, proposed: proposed.length, sampled });
  const oracleRan = Boolean(recorder) || !options.requireOracle;
  const ok = claims.every((claim) => claim.ok) && violations.length === 0 && coverageSummary.withinThreshold && oracleRan;
  const written = Object.keys(generated).filter((name) => !name.startsWith("skills/") && name !== GRAPH_FILE);
  const lines = [
    "LOCKSTEP CHECK",
    "",
    "API",
    `${refused.length ? "-" : "✓"} ${ir.name} ${ir.version}, ${refused.length ? `${operationCount} modeled of ${declaredOperationCount} declared` : ir.source.operationCount} operations, ${ir.resources.length} resources`,
    ...(refused.length
      ? [`  ${refused.length} declared operation${refused.length === 1 ? " was" : "s were"} omitted and ${refused.length === 1 ? "is" : "are"} not verified; see Coverage`]
      : []),
    ...(waived.length
      ? [
        `  ${waived.length} spec operation${waived.length === 1 ? "" : "s"} omitted, waived by overlay waiveOmissions`,
        ...waived.map((row) => `  - waived ${omissionLine(row)}`),
      ]
      : []),
    ...fidelityLines(ir).map((line, index) => (index === 0 ? `! ${line}` : line)),
    "",
    "Generation",
    `✓ ${written.join(", ")}`,
    "",
    "Proposal",
    `✓ ${coverage.scenarios} proposed scenarios, ${readyScenarios.length} runnable, ${coverage.resourcesCovered}/${coverage.resourcesTotal} resources`,
    "",
    "Sampled checks",
    ...claims.flatMap((claim) => formatSampledCheck(claim).split("\n")),
    "",
    "Coverage",
    ...coverageLines(operationRows, coverageSummary, sweepEnabled),
    "",
    "Raw-spec oracle",
    ...oracleLines(oracle),
    "",
    summary,
    "",
    `Result: ${ok ? "PASS" : "FAIL"}`,
    "",
    "That is not a published-client audit. Use audit for that.",
  ];

  const reducedFidelity = fidelitySummary(ir);
  return {
    name: ir.name,
    version: ir.version,
    operations: ir.source.operationCount,
    resources: ir.resources.length,
    generated: written,
    scenarios: readyScenarios.length,
    findings,
    ok,
    claims,
    ...(waived.length ? { waived: waived.map(omissionLine) } : {}),
    ...(reducedFidelity ? { reducedFidelity } : {}),
    coverage: coverageSummary,
    operationCoverage: operationRows,
    oracle,
    summary,
    go: goTargets.length
      ? { ran: readyScenarios.length > 0, detail: `${readyScenarios.length} scenarios replayed through the generated Go SDK` }
      : { ran: false, detail: goSkip ?? "not run" },
    lines,
  };
}

export async function smokeGenerated(ir: ApiIR, baseUrl: string, token?: string): Promise<number> {
  const files = { files: viewKitFiles(ir) };
  const dir = mkdtempSync(join(tmpdir(), "lockstep-smoke-"));
  writeGenerated(dir, files.files);
  const list = ir.resources.flatMap((resource) => resource.operations).find((op) => op.kind === "list" && !op.pathParams.length);
  if (!list) return 0;
  const steps = [{ name: "list", operationId: operationRef(ir, list), args: {} }];
  const http = await runHttp(ir, steps, { baseUrl, token });
  const surfacePlan = surfacePlanFromFiles(ir, files.files);
  const target = { baseUrl, token, target: "generated-semantic" as const, surfacePlan };
  const ts = await runTs(join(dir, "sdk.ts"), clientClassName(ir), ir, steps, target);
  const py = await runPython(pythonEntryPath(dir, files.files), clientClassName(ir), ir, steps, target);
  const pyAsync = await runPython(pythonEntryPath(dir, files.files), asyncClientClassName(ir), ir, steps, target);
  return compare(http, [...ts, ...py, ...pyAsync], ir.schemas).mismatches.length;
}
