import { operationForRef } from "./ir.js";
import { parseYaml } from "./source/yaml.js";
import type { ApiIR, Operation } from "./ir.js";
import type { Observation, RunOptions, Step } from "./harness.js";
import { compare, runHttp, runPython, runTs, type ConformanceReport } from "./harness.js";
import { LIST_ITEM_KEYS, dispatchParams } from "./schema.js";
import { createAuditNormalizer } from "./audit-normalize.js";
import { runGo } from "./go/harness.js";
import type { GoKitPlan } from "./emit/go/harness-plan.js";

const UNAUTHORIZED_PROBE_CREDENTIAL = "lockstep-invalid-credential";

export interface ScenarioStep {
  id?: string;
  name?: string;
  operation: string;
  args?: Record<string, unknown>;
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  headers?: Record<string, string>;
  cookies?: Record<string, string | number | boolean | undefined>;
  capture?: Record<string, string>;
  auth?: boolean;
  expect?: { status?: number };
  walkPages?: number;
}

export interface Scenario {
  id?: string;
  name: string;
  description?: string;
  auth?: boolean;
  ignore?: string[];
  steps: ScenarioStep[];
}

export interface ScenarioDoc {
  name?: string;
  token?: string;
  scenarios: Scenario[];
}

export interface ClientTarget {
  id: string;
  label: string;
  language: "ts" | "py";
  path: string;
  className: string;
  kind: "generated" | "published";
  package?: string;
  version?: string;
  released?: string;
  callStyle?: "lockstep" | "kwargs";
  pythonRuntime?: string;
  provenance?:
    /** installedFrom: an exact registry release lockstep adapt installed into this folder. */
    | { ecosystem: "local"; artifact: string; installedFrom?: "pypi" | "npm" }
    | {
        ecosystem: "npm" | "pypi";
        lockfile: string;
        artifact: string;
        metadata: string;
        integrity: string;
      };
}

/** A generated Go module: `path` is the kit's go/ folder, `goPlan` its method plan. */
export interface GoClientTarget {
  id: string;
  label: string;
  language: "go";
  path: string;
  goPlan: GoKitPlan;
  kind: "generated";
}

export interface ScenarioRun {
  scenarioId?: string;
  scenario: string;
  steps: Step[];
  report: ConformanceReport;
}

export function parseScenarioDoc(text: string): ScenarioDoc {
  const raw = (text.trimStart().startsWith("{") ? JSON.parse(text) : parseYaml(text)) as ScenarioDoc;
  if (!raw || !Array.isArray(raw.scenarios)) throw new Error("scenario file needs a scenarios array");
  const scenarioIds = new Set<string>();
  for (const scenario of raw.scenarios) {
    if (!scenario || typeof scenario.name !== "string" || !scenario.name.trim()) {
      throw new Error("every scenario needs a nonempty name string");
    }
    if (!Array.isArray(scenario.steps)) throw new Error(`scenario ${scenario.name} needs a steps array`);
    if (scenario.id !== undefined) {
      if (typeof scenario.id !== "string" || !scenario.id.trim()) {
        throw new Error(`scenario ${scenario.name} id must be a nonempty string`);
      }
      if (scenarioIds.has(scenario.id)) throw new Error(`duplicate scenario id ${scenario.id}`);
      scenarioIds.add(scenario.id);
    }
    const stepIds = new Set<string>();
    for (const step of scenario.steps) {
      if (!step || step.id === undefined) continue;
      if (typeof step.id !== "string" || !step.id.trim()) {
        throw new Error(`scenario ${scenario.name} step id must be a nonempty string`);
      }
      if (stepIds.has(step.id)) throw new Error(`duplicate step id ${step.id} in scenario ${scenario.name}`);
      stepIds.add(step.id);
    }
  }
  return raw;
}

export function getPath(value: unknown, path: string): unknown {
  const parts = path.replace(/^\$\.?/, "").split(".").filter(Boolean);
  let current: unknown = value;
  for (const part of parts) {
    if (current == null) return undefined;
    if (Array.isArray(current) && /^\d+$/.test(part)) {
      current = current[Number(part)];
      continue;
    }
    if (typeof current === "object" && !Array.isArray(current) && part in (current as Record<string, unknown>)) {
      current = (current as Record<string, unknown>)[part];
      continue;
    }
    return undefined;
  }
  return current;
}

function firstItemRows(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  for (const key of LIST_ITEM_KEYS) {
    if (Array.isArray(record[key])) return record[key] as unknown[];
  }
  return [];
}

export function captureValue(value: unknown, path: string): unknown {
  const direct = getPath(value, path);
  if (direct !== undefined) return direct;
  const segments = path.split(".").filter((part) => part && part !== "$");
  if (segments.length > 1 && segments.at(-2) === "id") {
    const parent = getPath(value, `$.${segments.slice(0, -1).join(".")}`);
    if (typeof parent === "string" || typeof parent === "number" || typeof parent === "boolean") return parent;
  }
  const field = path.split(".").filter((part) => part && part !== "$").at(-1);
  const row = firstItemRows(value)[0];
  if (!row || typeof row !== "object" || row === null || !field) return undefined;
  const record = row as Record<string, unknown>;
  if (record[field] !== undefined) return record[field];
  if (record.id !== undefined) return record.id;
  if (typeof record.name === "string") return record.name;
  return undefined;
}

export function substitute<T>(value: T, bindings: Record<string, unknown>): T {
  if (typeof value === "string" && value.startsWith("$") && value.slice(1) in bindings) {
    return bindings[value.slice(1)] as T;
  }
  if (Array.isArray(value)) return value.map((item) => substitute(item, bindings)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = substitute(item, bindings);
    return out as T;
  }
  return value;
}

export function resolveSteps(scenario: Scenario, bindings: Record<string, unknown>): Step[] {
  return scenario.steps.map((step, index) => ({
    id: step.id,
    name: step.name ?? step.id ?? `${scenario.name}:${index + 1}`,
    operationId: step.operation,
    args: substitute(step.args ?? {}, bindings),
    body: step.body === undefined ? undefined : substitute(step.body, bindings),
    query: step.query === undefined ? undefined : substitute(step.query, bindings),
    headers: step.headers === undefined ? undefined : substitute(step.headers, bindings),
    cookies: step.cookies === undefined ? undefined : substitute(step.cookies, bindings),
    expectStatus: step.expect?.status,
    expectFailure: step.auth === false || scenario.auth === false,
    walkPages: step.walkPages,
  }));
}

/** Dispatch keys are part of the wire contract, not scenario input: every
 *  surface must send them or the server routes the call to a sibling op. */
export function applyDispatchDefaults(ir: ApiIR, step: Step): void {
  let op: Operation;
  try {
    op = operationForRef(ir, step.operationId);
  } catch {
    return;
  }
  if (op.graphql) return;
  const keys = dispatchParams(op);
  for (const [name, value] of Object.entries(keys.query)) {
    step.query = step.query ?? {};
    if (step.query[name] === undefined) step.query[name] = value;
  }
  for (const [name, value] of Object.entries(keys.headers)) {
    step.headers = step.headers ?? {};
    if (step.headers[name] === undefined) step.headers[name] = value;
  }
}

/** Turns on audit normalization for a live run. `check` leaves it off: it resets its
 *  reference server between surfaces, so every value must match exactly. */
export interface AuditNormalizeOption {
  /** Field names whose values are never printed in cause lines. */
  hiddenKeys?: string[];
}

export async function executeScenario(
  ir: ApiIR,
  scenario: Scenario,
  options: RunOptions & { reset?: () => void | Promise<void>; normalize?: AuditNormalizeOption },
  clients: Array<ClientTarget | GoClientTarget>,
): Promise<ScenarioRun> {
  const bindings: Record<string, unknown> = {};
  const resolved: Step[] = [];
  const http: Observation[] = [];

  await options.reset?.();
  // Write timestamps from HTTP and a client can be at most this run apart.
  const startedAt = Date.now();
  const runSpanMs: Record<string, number> = {};
  // A path the scenario captures from a step is the id of the resource that step made.
  const capturePaths: Record<string, string[]> = {};
  for (const step of scenario.steps) {
    const token = step.auth === false || scenario.auth === false ? UNAUTHORIZED_PROBE_CREDENTIAL : options.token;
    const concrete = resolveSteps({ ...scenario, steps: [step] }, bindings)[0];
    if (!concrete) continue;
    applyDispatchDefaults(ir, concrete);
    resolved.push(concrete);
    if (step.capture) capturePaths[concrete.id ?? concrete.name] = Object.values(step.capture);
    const observed = await runHttp(ir, [concrete], { ...options, token });
    http.push(...observed);
    const value = observed[0]?.value;
    if (step.capture && value !== undefined) {
      for (const [name, path] of Object.entries(step.capture)) {
        const captured = captureValue(value, path);
        if (captured !== undefined) bindings[name] = captured;
      }
    }
  }

  const others: Observation[] = [];
  for (const client of clients) {
    await options.reset?.();
    if (client.language === "go") {
      const token = scenario.auth === false ? UNAUTHORIZED_PROBE_CREDENTIAL : options.token;
      for (const row of await runGo(client.path, client.goPlan, ir, resolved, { ...options, token })) {
        others.push({ ...row, label: client.label, clientId: client.id });
      }
      continue;
    }
    // A generated SDK intentionally rejects missing required auth before touching the
    // network. Unauthorized conformance scenarios instead send the same deterministic
    // invalid credential from every surface, so they still compare the oracle's 401 wire
    // behavior. Ordinary SDK calls keep the zero-network fail-fast contract.
    const clientToken = scenario.auth === false ? UNAUTHORIZED_PROBE_CREDENTIAL : options.token;
    const runOpts = {
      ...options,
      token: clientToken,
      callStyle: client.callStyle,
      pythonRuntime: client.pythonRuntime,
      pythonPath: client.language === "py"
        ? client.provenance?.ecosystem === "pypi"
          ? client.provenance.artifact
          : client.provenance?.ecosystem === "local"
            ? client.provenance.artifact
            : undefined
        : undefined,
      pythonIsolated: client.kind === "published",
      target: client.kind === "generated" ? "generated-semantic" as const : "adapter" as const,
    };
    const hasPythonProvenance = client.provenance?.ecosystem === "local" || client.provenance?.ecosystem === "pypi";
    const observed = client.language === "ts"
      ? await runTs(client.path, client.className, ir, resolved, runOpts)
      : client.kind === "published" && !hasPythonProvenance
        ? resolved.map((step) => ({
            surface: "py" as const,
            step: step.name,
            stepId: step.id,
            operationId: step.operationId,
            ok: false,
            error: `published Python client ${client.id} did not execute: explicit dependency provenance required`,
          }))
        : await runPython(client.path, client.className, ir, resolved, runOpts);
    runSpanMs[client.id] = Date.now() - startedAt;
    for (const row of observed) {
      others.push({ ...row, label: client.label, clientId: client.id });
    }
  }
  const normalizer = options.normalize
    ? createAuditNormalizer({
        ignore: scenario.ignore ?? [],
        hiddenKeys: options.normalize.hiddenKeys ?? [],
        secrets: [options.token, ...Object.values(options.credentials ?? {})],
        runSpanMs,
        capturePaths,
      })
    : undefined;
  return {
    scenarioId: scenario.id,
    scenario: scenario.name,
    steps: resolved,
    report: compare(http, others, ir.schemas, scenario.ignore ?? [], undefined, normalizer),
  };
}
