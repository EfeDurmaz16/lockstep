import {
  operationForRef,
  operationMatchesRef,
  operationRef,
  operationsOf,
  type ApiIR,
  type Omission,
  type Operation,
  type Resource,
  type Schema,
} from "./ir.js";
import { indexGraph } from "./graph/index.js";
import { legacyOperationKey, legacyOrigin } from "./graph/legacy.js";
import { componentTypeId } from "./graph/schema.js";
import { legacyGoSymbol, legacyNames, legacyRawId, type LegacyNames } from "./legacy-emit/adapter.js";
import type { AuthoredFlow as Scenario } from "./flows/types.js";
import { LOOPBACK_RPS } from "./engine/plan.js";
import { observeAgainst } from "./engine/run.js";
import type { Finding } from "./findings/types.js";
import { isLoopbackHost } from "./runtime/credentials.js";
import { contractOfApi, startReferenceServer } from "./serve.js";
import type { Verdict } from "./verdict/types.js";
import { omissionLine } from "./adapter.js";
import { omissionKey, splitWaivedOmissions } from "./overlay.js";
import { pathForNaming } from "./shape.js";

export type ImpactKind = "breaking" | "warning" | "safe";

export type ChangeCategory =
  | "removed-operation"
  | "added-operation"
  | "path-change"
  | "method-change"
  | "status-change"
  | "auth-change"
  | "deprecated"
  | "nullable"
  | "type-change"
  | "required-added"
  | "required-removed"
  | "enum-removed"
  | "enum-added"
  | "field-removed"
  | "field-added"
  | "error-status-removed"
  | "error-status-added"
  | "omitted-removed"
  | "omitted-changed";

export interface SurfaceHit {
  surface: "sdk.ts" | "sdk.py" | "go" | "cli" | "mcp" | "docs" | "skills" | "scenarios";
  name: string;
}

export interface Change {
  id: string;
  kind: ImpactKind;
  category: ChangeCategory;
  operationId?: string;
  path: string;
  before?: unknown;
  after?: unknown;
  surfaces: SurfaceHit[];
  observed?: boolean;
  specAhead?: boolean;
}

export interface ImpactReport {
  mode: "predicted" | "observed";
  from: { name: string; version: string; operations: number };
  to: { name: string; version: string; operations: number };
  breaking: number;
  warning: number;
  safe: number;
  observedFailures: number;
  observedGone: number;
  specAhead: number;
  observeTarget?: "reference" | "live";
  /** Omissions neither IR could model and the overlay did not waive. The comparison ran without them. */
  omitted?: string[];
  /** Omissions the overlay waived. Named so the reader knows what was accepted. */
  waived?: string[];
  changes: Change[];
}

export interface DiffOptions {
  waiveOmissions?: string[];
}

export interface ObserveOptions extends DiffOptions {
  baseUrl?: string;
  token?: string;
  headers?: Record<string, string>;
}

/**
 * diff is predicted and exits 0, so an omission never refuses it. Every
 * omission is named in the report: waived ones as accepted by the overlay,
 * the rest as operations this comparison could not read.
 */
function splitDiffOmissions(before: ApiIR, after: ApiIR, waive?: string[]): { omitted: string[]; waived: string[] } {
  const beforeSplit = splitWaivedOmissions(before.omitted, waive);
  const afterSplit = splitWaivedOmissions(after.omitted, waive);
  const name = (side: "before" | "after") => (row: Omission) => `${side}: ${omissionLine(row)}`;
  return {
    omitted: [...beforeSplit.refused.map(name("before")), ...afterSplit.refused.map(name("after"))],
    waived: [...beforeSplit.waived.map(name("before")), ...afterSplit.waived.map(name("after"))],
  };
}

/** An omitted operation still names a spec promise. Its removal or change must not vanish from the diff. */
function diffOmitted(before: ApiIR, after: ApiIR, changes: Change[]): void {
  const afterOmitted = new Map((after.omitted ?? []).map((row) => [omissionKey(row), row] as const));
  const afterOpKeys = new Set(ops(after).map((op) => `${op.method.toUpperCase()} ${op.path}`));
  const afterOpPaths = new Set(ops(after).map((op) => op.path));
  // Omissions keep the spec's raw path; modeled ops route on the wire path (no # or ?).
  const wirePath = (path: string) => pathForNaming(path) || "/";
  for (const row of before.omitted ?? []) {
    const key = omissionKey(row);
    const match = afterOmitted.get(key);
    if (match) {
      if (match.reason !== row.reason) {
        push(changes, {
          kind: "warning",
          category: "omitted-changed",
          path: key,
          before: row.reason,
          after: match.reason,
          surfaces: [],
        });
      }
      continue;
    }
    const modeled = row.method
      ? afterOpKeys.has(`${row.method.toUpperCase()} ${wirePath(row.path)}`)
      : afterOpPaths.has(wirePath(row.path));
    if (modeled) continue;
    // The spec promised the operation even though the compiler could not model it. Dropping it breaks callers.
    push(changes, {
      kind: "breaking",
      category: "omitted-removed",
      path: key,
      before: row.reason,
      surfaces: [],
    });
  }
}

function resolve(schema: Schema, schemas: Record<string, Schema>, seen = new Set<string>()): Schema {
  if (schema.kind !== "ref") return schema;
  if (seen.has(schema.name)) return { kind: "any" };
  const target = schemas[schema.name];
  if (!target) return schema;
  seen.add(schema.name);
  return resolve(target, schemas, seen);
}

function ops(api: ApiIR): Operation[] {
  return operationsOf(api);
}

function findResource(api: ApiIR, op: Operation): Resource | undefined {
  return api.resources.find((resource) => resource.operations.includes(op));
}

function pairOps(before: ApiIR, after: ApiIR): { left?: Operation; right?: Operation }[] {
  const lefts = ops(before);
  const rights = ops(after);
  const leftIdCounts = new Map<string, number>();
  const rightIdCounts = new Map<string, number>();
  for (const op of lefts) leftIdCounts.set(op.id, (leftIdCounts.get(op.id) ?? 0) + 1);
  for (const op of rights) rightIdCounts.set(op.id, (rightIdCounts.get(op.id) ?? 0) + 1);
  const used = new Set<Operation>();
  const pairs: { left?: Operation; right?: Operation }[] = [];
  for (const left of lefts) {
    const uniqueId =
      leftIdCounts.get(left.id) === 1 && rightIdCounts.get(left.id) === 1
        ? rights.find((item) => !used.has(item) && item.id === left.id)
        : undefined;
    const byPath = rights.find((item) => !used.has(item) && item.method === left.method && item.path === left.path);
    const idMatches = rights.filter((item) => !used.has(item) && item.id === left.id);
    const right = uniqueId ?? byPath ?? (idMatches.length === 1 ? idMatches[0] : undefined);
    if (right) used.add(right);
    pairs.push({ left, right });
  }
  for (const right of rights) {
    if (!used.has(right)) pairs.push({ right });
  }
  return pairs;
}

function hitsFor(api: ApiIR, op: Operation, scenarios: Scenario[], planned: LegacyNames): SurfaceHit[] {
  const resource = findResource(api, op);
  // The kit's raw client methods, as the planner named them (a repeat steps to _2 there, not here).
  const js = legacyRawId(planned, op, "ts");
  const py = legacyRawId(planned, op, "python");
  const go = legacyGoSymbol(planned, op);
  const hits: SurfaceHit[] = [
    { surface: "sdk.ts", name: js },
    { surface: "sdk.py", name: py },
    ...(go ? [{ surface: "go" as const, name: go }] : []),
    { surface: "cli", name: `${resource?.name ?? "api"} ${op.kind}` },
    { surface: "mcp", name: js },
    { surface: "docs", name: `${op.method.toUpperCase()} ${op.path}` },
  ];
  if (resource) hits.push({ surface: "skills", name: resource.name });
  for (const scenario of scenarios) {
    if (scenario.steps.some((step) => operationMatchesRef(api, op, step.operation))) {
      hits.push({ surface: "scenarios", name: scenario.name });
    }
  }
  return hits;
}

/**
 * The operations a component schema reaches, through the graph's reverse edges (design-pr3 G4.10): every
 * operation whose request or response closure holds the decl, its parameters and error bodies included.
 * An IR with no graph behind it (a hand-built IR, or parseGraphql's IR read directly) keeps the old text
 * search; the views the commands, verify and pr-check read have one for both dialects.
 */
function schemaUsers(api: ApiIR): (name: string) => Operation[] {
  const origin = legacyOrigin(api);
  if (!origin) return (name) => ops(api).filter((op) => JSON.stringify(op.success).includes(name) || JSON.stringify(op.body ?? {}).includes(name));
  const index = indexGraph(origin.graph);
  return (name) => {
    const id = componentTypeId(name);
    const keys = new Set(origin.graph.types.has(id) ? index.operationsUsing(id) : []);
    return ops(api).filter((op) => {
      const key = legacyOperationKey(op);
      return key !== undefined && keys.has(key);
    });
  };
}

function schemaHits(name: string, api: ApiIR, scenarios: Scenario[], users: (name: string) => Operation[], planned: LegacyNames): SurfaceHit[] {
  const related = users(name);
  const hits = related.flatMap((op) => hitsFor(api, op, scenarios, planned));
  const seen = new Set<string>();
  return hits.filter((hit) => {
    const key = `${hit.surface}:${hit.name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function nextId(changes: Change[]): string {
  return `C${String(changes.length + 1).padStart(2, "0")}`;
}

function push(
  changes: Change[],
  partial: Omit<Change, "id">,
): void {
  changes.push({ id: nextId(changes), ...partial });
}

function compareSchemas(
  path: string,
  left: Schema,
  right: Schema,
  leftSchemas: Record<string, Schema>,
  rightSchemas: Record<string, Schema>,
  surfaces: SurfaceHit[],
  operationId: string | undefined,
  changes: Change[],
): void {
  const a = resolve(left, leftSchemas);
  const b = resolve(right, rightSchemas);
  if (a.kind === "any" || b.kind === "any") return;
  if (a.kind !== b.kind) {
    push(changes, {
      kind: "breaking",
      category: "type-change",
      operationId,
      path,
      before: a.kind,
      after: b.kind,
      surfaces,
    });
    return;
  }
  if ("nullable" in a && "nullable" in b && a.nullable !== b.nullable) {
    push(changes, {
      kind: a.nullable === false && b.nullable === true ? "breaking" : "warning",
      category: "nullable",
      operationId,
      path,
      before: a.nullable,
      after: b.nullable,
      surfaces,
    });
  }
  if (a.kind === "string" && b.kind === "string") {
    const beforeEnum = a.enum ?? [];
    const afterEnum = b.enum ?? [];
    for (const value of beforeEnum) {
      if (!afterEnum.includes(value)) {
        push(changes, {
          kind: "breaking",
          category: "enum-removed",
          operationId,
          path,
          before: value,
          surfaces,
        });
      }
    }
    for (const value of afterEnum) {
      if (!beforeEnum.includes(value) && beforeEnum.length) {
        push(changes, {
          kind: "safe",
          category: "enum-added",
          operationId,
          path,
          after: value,
          surfaces,
        });
      }
    }
  }
  if (a.kind === "array" && b.kind === "array") {
    compareSchemas(`${path}[]`, a.items, b.items, leftSchemas, rightSchemas, surfaces, operationId, changes);
  }
  if (a.kind === "object" && b.kind === "object") {
    for (const key of Object.keys(a.properties)) {
      if (!(key in b.properties)) {
        push(changes, {
          kind: "breaking",
          category: "field-removed",
          operationId,
          path: `${path}.${key}`,
          before: key,
          surfaces,
        });
        continue;
      }
      const child = b.properties[key];
      const prior = a.properties[key];
      if (child && prior) {
        compareSchemas(`${path}.${key}`, prior, child, leftSchemas, rightSchemas, surfaces, operationId, changes);
      }
    }
    for (const key of Object.keys(b.properties)) {
      if (!(key in a.properties) && !b.required.includes(key)) {
        push(changes, {
          kind: "safe",
          category: "field-added",
          operationId,
          path: `${path}.${key}`,
          after: key,
          surfaces,
        });
      }
    }
    for (const key of a.required) {
      if (!b.required.includes(key)) {
        push(changes, {
          kind: "warning",
          category: "required-removed",
          operationId,
          path: `${path}.${key}`,
          before: key,
          surfaces,
        });
      }
    }
    for (const key of b.required) {
      if (!a.required.includes(key)) {
        push(changes, {
          kind: "breaking",
          category: "required-added",
          operationId,
          path: `${path}.${key}`,
          after: key,
          surfaces,
        });
      }
    }
  }
}

export function diffIr(
  before: ApiIR,
  after: ApiIR,
  scenarios: Scenario[] = [],
  options: DiffOptions = {},
): ImpactReport {
  const { omitted, waived } = splitDiffOmissions(before, after, options.waiveOmissions);
  // The Go names each side's kit carries, from its client model (design-pr3 cut C14).
  const namesBefore = legacyNames(before);
  const namesAfter = legacyNames(after);
  const changes: Change[] = [];
  diffOmitted(before, after, changes);
  if (before.auth !== after.auth) {
    push(changes, {
      kind: before.auth === "none" || after.auth !== "none" ? "breaking" : "warning",
      category: "auth-change",
      path: "auth",
      before: before.auth,
      after: after.auth,
      surfaces: ops(after).flatMap((op) => hitsFor(after, op, scenarios, namesAfter)).slice(0, 12),
    });
  }

  const usersAfter = schemaUsers(after);
  const usersBefore = schemaUsers(before);
  for (const [name, schema] of Object.entries(before.schemas)) {
    const next = after.schemas[name];
    if (!next) continue;
    const hitsAfter = schemaHits(name, after, scenarios, usersAfter, namesAfter);
    compareSchemas(
      `schema.${name}`,
      schema,
      next,
      before.schemas,
      after.schemas,
      hitsAfter.length ? hitsAfter : schemaHits(name, before, scenarios, usersBefore, namesBefore),
      undefined,
      changes,
    );
  }

  for (const { left, right } of pairOps(before, after)) {
    if (left && !right) {
      push(changes, {
        kind: "breaking",
        category: "removed-operation",
        operationId: operationRef(before, left),
        path: `${left.method.toUpperCase()} ${left.path}`,
        before: left.id,
        surfaces: hitsFor(before, left, scenarios, namesBefore),
      });
      continue;
    }
    if (!left && right) {
      push(changes, {
        kind: "safe",
        category: "added-operation",
        operationId: operationRef(after, right),
        path: `${right.method.toUpperCase()} ${right.path}`,
        after: right.id,
        surfaces: hitsFor(after, right, scenarios, namesAfter),
      });
      continue;
    }
    if (!left || !right) continue;
    const surfaces = hitsFor(after, right, scenarios, namesAfter);
    const ref = operationRef(after, right);
    if (left.path !== right.path) {
      push(changes, {
        kind: "breaking",
        category: "path-change",
        operationId: ref,
        path: left.id,
        before: left.path,
        after: right.path,
        surfaces,
      });
    }
    if (left.method !== right.method) {
      push(changes, {
        kind: "breaking",
        category: "method-change",
        operationId: ref,
        path: left.id,
        before: left.method,
        after: right.method,
        surfaces,
      });
    }
    if (left.successStatus !== right.successStatus) {
      push(changes, {
        kind: "warning",
        category: "status-change",
        operationId: ref,
        path: left.id,
        before: left.successStatus,
        after: right.successStatus,
        surfaces,
      });
    }
    if (!left.deprecated && right.deprecated) {
      push(changes, {
        kind: "warning",
        category: "deprecated",
        operationId: ref,
        path: left.id,
        after: true,
        surfaces,
      });
    }
    for (const status of left.errorStatuses) {
      if (!right.errorStatuses.includes(status)) {
        push(changes, {
          kind: "warning",
          category: "error-status-removed",
          operationId: ref,
          path: left.id,
          before: status,
          surfaces,
        });
      }
    }
    for (const status of right.errorStatuses) {
      if (!left.errorStatuses.includes(status)) {
        push(changes, {
          kind: "safe",
          category: "error-status-added",
          operationId: ref,
          path: left.id,
          after: status,
          surfaces,
        });
      }
    }
    if (left.body && right.body) {
      compareSchemas(`op.${left.id}.body`, left.body, right.body, before.schemas, after.schemas, surfaces, ref, changes);
    }
    compareSchemas(`op.${left.id}.success`, left.success, right.success, before.schemas, after.schemas, surfaces, ref, changes);
  }

  const unique: Change[] = [];
  const seen = new Map<string, Change>();
  for (const change of changes) {
    // Omitted changes are keyed by "METHOD /path"; a dotted path like /a.json must not collapse into /b.json.
    const pathKey = change.category.startsWith("omitted-") ? change.path : change.path.split(".").at(-1);
    const key = `${change.kind}:${change.category}:${pathKey}:${JSON.stringify(change.before)}:${JSON.stringify(change.after)}`;
    const existing = seen.get(key);
    if (existing) {
      existing.operationId = preferOperationId(after, change.category, existing.operationId, change.operationId);
      for (const hit of change.surfaces) {
        if (!existing.surfaces.some((item) => item.surface === hit.surface && item.name === hit.name)) {
          existing.surfaces.push(hit);
        }
      }
      continue;
    }
    seen.set(key, change);
    unique.push(change);
  }
  const rank: Record<ImpactKind, number> = { breaking: 0, warning: 1, safe: 2 };
  unique.sort((a, b) => rank[a.kind] - rank[b.kind] || a.path.localeCompare(b.path));
  return {
    mode: "predicted",
    from: { name: before.name, version: before.version, operations: before.source.operationCount },
    to: { name: after.name, version: after.version, operations: after.source.operationCount },
    breaking: unique.filter((item) => item.kind === "breaking").length,
    warning: unique.filter((item) => item.kind === "warning").length,
    safe: unique.filter((item) => item.kind === "safe").length,
    observedFailures: 0,
    observedGone: 0,
    specAhead: 0,
    ...(omitted.length ? { omitted } : {}),
    ...(waived.length ? { waived } : {}),
    changes: unique,
  };
}

function probeScore(api: ApiIR, category: ChangeCategory, id: string | undefined): number {
  const op = findOp(api, id);
  if (!op) return 0;
  const request = category === "required-added" || category === "enum-removed";
  if (request) {
    if (op.kind === "create" || op.kind === "update") return 3;
    if (op.body) return 2;
    return 0;
  }
  if (op.kind === "get") return 3;
  if (op.kind === "list") return 1;
  return 0;
}

function preferOperationId(
  api: ApiIR,
  category: ChangeCategory,
  current: string | undefined,
  next: string | undefined,
): string | undefined {
  if (!current) return next;
  if (!next) return current;
  return probeScore(api, category, next) > probeScore(api, category, current) ? next : current;
}

function findOp(api: ApiIR, id: string | undefined): Operation | undefined {
  if (!id) return undefined;
  try {
    return operationForRef(api, id);
  } catch {
    return undefined;
  }
}

export function fieldPathFromChange(path: string): string[] {
  const afterSuccess = path.split(".success.")[1];
  const afterSchema = path.match(/^schema\.[^.]+\.(.+)$/)?.[1];
  const raw = afterSuccess ?? afterSchema ?? path.split(".").at(-1) ?? "";
  return raw.split(".").map((part) => part.replace(/\[\]$/, "")).filter(Boolean);
}

export function valueHasPath(value: unknown, parts: string[]): boolean {
  if (parts.length === 0) return false;
  if (Array.isArray(value)) return value.some((item) => valueHasPath(item, parts));
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  const [head, ...tail] = parts;
  if (!head || !(head in record)) return false;
  if (tail.length === 0) return true;
  return valueHasPath(record[head], tail);
}

export function valueHasField(value: unknown, field: string): boolean {
  if (field === "") return false;
  if (Array.isArray(value)) return value.some((item) => valueHasField(item, field));
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (field in record) return true;
  for (const child of Object.values(record)) {
    if (Array.isArray(child) && child.some((item) => typeof item === "object" && item !== null && field in (item as object))) {
      return true;
    }
    if (typeof child === "object" && child !== null && !Array.isArray(child) && field in (child as object)) {
      return true;
    }
  }
  return false;
}

/** One read a change can be probed with: the operation and the values a scenario gives it. */
export interface Step {
  name: string;
  operationId: string;
  args: Record<string, unknown>;
  query?: Record<string, unknown>;
}

export function removedGetProbe(before: ApiIR, change: Change, scenarios: Scenario[] = []): Step | undefined {
  if (change.category !== "removed-operation") return undefined;
  const op = findOp(before, change.operationId);
  if (!op || op.method !== "get") return undefined;
  const fromScenario = scenarios
    .flatMap((scenario) => scenario.steps)
    .find((step) => operationMatchesRef(before, op, step.operation));
  const args = { ...(fromScenario?.args ?? {}) };
  if (op.pathParams.some((param) => param.required && args[param.name] === undefined)) return undefined;
  return {
    name: `probe-removed ${change.id}`,
    operationId: operationRef(before, op),
    args,
    query: fromScenario?.query,
  };
}

export function responseProbeFor(after: ApiIR, change: Change, scenarios: Scenario[] = []): Step | undefined {
  if (change.category !== "field-removed") return undefined;
  const op = findOp(after, change.operationId);
  if (!op || op.method !== "get") return undefined;
  const fromScenario = scenarios
    .flatMap((scenario) => scenario.steps)
    .find((step) => operationMatchesRef(after, op, step.operation));
  const args = { ...(fromScenario?.args ?? {}) };
  if (op.pathParams.some((param) => param.required && args[param.name] === undefined)) return undefined;
  return {
    name: `probe-field ${change.id}`,
    operationId: operationRef(after, op),
    args,
    query: fromScenario?.query,
  };
}

const OBSERVE_CREDENTIAL = "LOCKSTEP_OBSERVE_TOKEN";

/**
 * One read-only pass of the control over one side of the diff (observeAgainst, src/engine/run.ts):
 * read-walk flows, judged against that side's contract. Nothing but GET and HEAD is sent.
 * Undefined when that side has no contract to read by (no OpenAPI document behind it, or no operation).
 */
async function observePass(api: ApiIR, baseUrl: string, token: string | undefined): Promise<Verdict | undefined> {
  let contract;
  try {
    contract = contractOfApi(api);
  } catch {
    return undefined;
  }
  // Loaded here, not at the top: the bootstrap reads project files with the yaml package, and this module is on the
  // start path of generate and check (test/startup-imports.test.ts).
  const { defaultRuntime } = await import("./runtime/bootstrap.js");
  const runtime = defaultRuntime();
  try {
    if (token !== undefined) runtime.creds.add(OBSERVE_CREDENTIAL, token, { from: "env" });
    return await observeAgainst(contract, {
      kind: "live",
      baseUrl,
      ...(token !== undefined ? { credential: OBSERVE_CREDENTIAL } : {}),
      ...(isLoopbackHost(new URL(baseUrl).hostname) ? { rps: LOOPBACK_RPS } : {}),
    }, runtime);
  } finally {
    await runtime.workspace.dispose().catch(() => undefined);
  }
}

function keyOf(api: ApiIR, operationId: string | undefined): string | undefined {
  const op = findOp(api, operationId);
  return op ? legacyOperationKey(op) : undefined;
}

/**
 * True when a finding is about the field a change names. A finding that was merged over several
 * fields of one object names the first of them only, so a second field of that object is missed.
 */
function namesChange(finding: Finding, key: string | undefined, change: Change): boolean {
  const field = fieldPathFromChange(change.path).at(-1);
  if (field === undefined) return false;
  const pointer = (finding.anchors ?? []).find((anchor) => anchor.startsWith("schema:")) ?? "";
  if (!pointer.includes(`/properties/${field}/`) && !finding.claim.includes(`(body ${field})`)) return false;
  // A change in a named schema shows wherever that schema is returned; one in an operation's own schema, on that operation.
  return change.path.startsWith("schema.") || finding.operationKey === key || /seen on \d+ operations$/.test(finding.claim);
}

/** A breaking change the pass saw break: a finding that fails the pass and names the change. */
function brokenFor(verdict: Verdict, api: ApiIR, change: Change): boolean {
  const key = keyOf(api, change.operationId);
  const failing = verdict.findings.filter((finding) => verdict.gating.includes(finding.fingerprint));
  if (change.category === "removed-operation") return key !== undefined && failing.some((finding) => finding.code === "LS-API-ROUTE-MISSING" && finding.operationKey === key);
  return failing.some((finding) => finding.code === "LS-RES-SCHEMA" && namesChange(finding, key, change));
}

export async function observeDiff(
  before: ApiIR,
  after: ApiIR,
  scenarios: Scenario[] = [],
  options: ObserveOptions = {},
): Promise<ImpactReport> {
  const predicted = diffIr(before, after, scenarios, { waiveOmissions: options.waiveOmissions });
  if (options.baseUrl) return observeLive(predicted, before, after, options);
  // The v2 stand-in, read by a client that follows the v1 spec. Read-only: a change that only a
  // write would show (a new required request field, a removed request enum value) is not observed.
  let server;
  try {
    server = await startReferenceServer(after);
  } catch {
    return observeImpact(predicted, [], { target: "reference" });
  }
  try {
    const verdict = await observePass(before, server.url, server.token);
    const failed = verdict ? predicted.changes.filter((change) => change.kind === "breaking" && brokenFor(verdict, before, change)).map((change) => change.id) : [];
    return observeImpact(predicted, failed, { target: "reference" });
  } finally {
    await server.close();
  }
}

async function observeLive(
  predicted: ImpactReport,
  before: ApiIR,
  after: ApiIR,
  options: ObserveOptions,
): Promise<ImpactReport> {
  const gone = new Set<string>();
  const present = new Set<string>();
  const breaking = predicted.changes.filter((change) => change.kind === "breaking");
  const fields = breaking.filter((change) => change.category === "field-removed");
  const reads = breaking.filter((change) => change.category === "removed-operation" && findOp(before, change.operationId)?.method === "get");
  if (fields.length || reads.length) {
    // What a reader of the v1 spec finds missing: a removed read that answers 404, a removed field v1 requires.
    const old = await observePass(before, options.baseUrl!, options.token);
    if (old) {
      for (const change of [...fields, ...reads]) if (brokenFor(old, before, change)) gone.add(change.id);
      for (const change of reads) {
        const key = keyOf(before, change.operationId);
        if (!gone.has(change.id) && old.operations.some((row) => row.operation === key && row.status === "proven")) present.add(change.id);
      }
    }
  }
  if (fields.some((change) => !gone.has(change.id))) {
    // What the v2 spec no longer names and the API still returns.
    const now = await observePass(after, options.baseUrl!, options.token);
    for (const change of fields) {
      if (!now || gone.has(change.id)) continue;
      const key = keyOf(after, change.operationId);
      if (now.findings.some((finding) => (finding.code === "LS-RES-FIELD-UNDECLARED" || finding.code === "LS-RES-SCHEMA") && namesChange(finding, key, change))) present.add(change.id);
    }
  }
  return observeImpact(predicted, [], { gone: [...gone], present: [...present], target: "live" });
}

export function observeImpact(
  report: ImpactReport,
  failedOperations: string[],
  extra: { gone?: string[]; present?: string[]; target?: "reference" | "live" } = {},
): ImpactReport {
  const failed = new Set(failedOperations);
  const gone = new Set(extra.gone ?? []);
  const present = new Set(extra.present ?? []);
  const requestFailed = (change: Change) =>
    failed.has(change.id) || Boolean(change.operationId && failed.has(change.operationId));
  const changes = report.changes.map((change) => {
    const hit = requestFailed(change) || gone.has(change.id);
    return {
      ...change,
      observed: hit,
      specAhead: !hit && present.has(change.id),
    };
  });
  return {
    ...report,
    mode: "observed",
    observeTarget: extra.target ?? "reference",
    observedFailures: changes.filter((change) => requestFailed(change)).length,
    observedGone: changes.filter((change) => gone.has(change.id)).length,
    specAhead: changes.filter((change) => change.specAhead).length,
    changes,
  };
}

export function impactExitCode(report: ImpactReport, options: { failOnPredicted?: boolean } = {}): number {
  if (report.mode === "predicted") {
    return options.failOnPredicted && report.breaking > 0 ? 1 : 0;
  }
  if (report.observeTarget === "live") {
    return report.observedGone > 0 ? 1 : 0;
  }
  return report.observedFailures > 0 ? 1 : 0;
}

export function formatImpact(report: ImpactReport): string {
  const heading = report.mode === "observed"
    ? `# Observed API change impact`
    : `# Predicted API change impact`;
  const unprobed = report.mode === "observed"
    ? report.changes.filter((change) => change.kind === "breaking" && !change.observed && !change.specAhead).length
    : report.breaking;
  const disclaimer = report.mode === "observed"
    ? report.observeTarget === "live"
      ? `These rows ran against the live base URL. ${report.observedGone} predicted removals were gone. ${report.specAhead} were still present (spec ahead). ${unprobed} breaking rows were not probed.`
      : `These rows ran against the v2 reference API. ${report.observedFailures} predicted changes also failed at runtime.`
    : `Predicted from the spec diff. Not executed. A high breaking count is not evidence the live API already broke.`;
  const confidence = report.mode === "predicted"
    ? `Confidence: predicted only. Run lockstep diff --observe before treating this as a release break.`
    : report.observeTarget === "live"
      ? report.observedGone > 0
        ? `Confidence: observed. ${report.observedGone} predicted removals were gone on the live host.`
        : report.specAhead > 0
          ? `Confidence: spec is ahead of the live API. ${report.specAhead} predicted removals were still present. Do not treat predicted breaking as a live break.`
          : `Confidence: observed. No predicted field removals were confirmed gone or present.`
      : report.observedFailures > 0
        ? `Confidence: observed on the v2 reference API. ${report.observedFailures} predicted changes failed at runtime.`
        : `Confidence: observed on the v2 reference API. Predicted breaking changes did not fail the probes.`;
  const lines = [
    heading,
    ``,
    disclaimer,
    ``,
    confidence,
    ``,
    `${report.from.name} ${report.from.version} (${report.from.operations} ops) → ${report.to.name} ${report.to.version} (${report.to.operations} ops)`,
    ``,
    `| Evidence | Count |`,
    `| --- | --- |`,
    `| predicted breaking | ${report.breaking} |`,
  ];
  if (report.mode === "observed" && report.observeTarget === "live") {
    lines.push(`| observed gone | ${report.observedGone} |`);
    lines.push(`| spec-ahead | ${report.specAhead} |`);
    lines.push(`| unprobed breaking | ${unprobed} |`);
  } else if (report.mode === "observed") {
    lines.push(`| observed request failures | ${report.observedFailures} |`);
  }
  lines.push(`| warning | ${report.warning} |`);
  lines.push(`| safe | ${report.safe} |`);
  if (report.omitted?.length) lines.push(`| omitted operations | ${report.omitted.length} |`);
  if (report.waived?.length) lines.push(`| waived omissions | ${report.waived.length} |`);
  lines.push(``);
  if (report.omitted?.length) {
    lines.push(`Omitted operations the compiler could not model. The comparison ran without them; name them in overlay waiveOmissions to accept that:`);
    for (const row of report.omitted) lines.push(`- ${row}`);
    lines.push(``);
  }
  if (report.waived?.length) {
    lines.push(`Waived omissions, named by overlay waiveOmissions. The comparison ran without them:`);
    for (const row of report.waived) lines.push(`- ${row}`);
    lines.push(``);
  }
  for (const change of report.changes) {
    const surfaces = [...new Set(change.surfaces.map((hit) => hit.surface))].join(", ");
    const mark = change.observed
      ? " · observed"
      : change.specAhead
        ? " · spec-ahead"
        : report.mode === "predicted"
          ? " · predicted"
          : "";
    lines.push(`## ${change.id} ${change.kind} ${change.category}${mark}`);
    lines.push(``);
    lines.push(`${change.path}${change.operationId ? ` · ${change.operationId}` : ""}`);
    if (change.before !== undefined) lines.push(`before: ${JSON.stringify(change.before)}`);
    if (change.after !== undefined) lines.push(`after: ${JSON.stringify(change.after)}`);
    lines.push(`surfaces: ${surfaces || "none"}`);
    const named = change.surfaces.filter((hit) => hit.surface === "scenarios" || hit.surface === "cli").map((hit) => hit.name);
    if (named.length) lines.push(`hits: ${named.join(", ")}`);
    lines.push(``);
  }
  return `${lines.join("\n")}\n`;
}
