import {
  identityPathParam,
  operationForRef,
  operationRef,
  pathParamNames,
  type ApiIR,
  type Operation,
  type Resource,
  type Schema,
} from "./ir.js";
import type { Scenario, ScenarioDoc, ScenarioStep } from "./scenario.js";
import { asObject, carriesIdentity, createdIdPath, declaredArg, itemIdPath, listItemsPath, resolveSchema, schemaRisk } from "./schema.js";
import { requiredExampleValue } from "./serve.js";
import { graphOfView, legacyOperationKey } from "./graph/legacy.js";
import { isTypeRef } from "./graph/types.js";
import { specWireFindings } from "./spec-wire.js";
import { stringifyYaml } from "./source/yaml.js";

export interface ProposedScenario extends Scenario {
  rank: number;
  needsHuman: string[];
  reason: string;
  atoms: string[];
}

export interface ProposalCoverage {
  scenarios: number;
  resourcesCovered: number;
  resourcesTotal: number;
  operationsCovered: number;
  operationsTotal: number;
  kinds: Record<string, number>;
  features: Record<string, number>;
  needsHuman: number;
  destructive: number;
  runnable: number;
}

const SKIP_RESOURCE = /^(health|ready|live|openapi|well-known)$/i;
const CORE_RESOURCE = /^(customers?|users?|orders?|products?|payments?|subscriptions?|invoices?|checkouts?|organizations?|orgs?|accounts?)$/i;
const PAGE_QUERY = new Set(["cursor", "page", "offset", "starting_after", "limit", "per_page", "page_size", "pageSize"]);

function isProbe(op: Operation): boolean {
  return /health|ready|livez|readyz/i.test(`${op.id} ${op.path}`);
}

function opsByKind(resource: Resource, kind: Operation["kind"]): Operation[] {
  return resource.operations.filter((op) => op.kind === kind);
}

function lifecycleCreate(operations: Operation[], get: Operation | undefined): Operation | undefined {
  const creates = operations.filter((op) => op.kind === "create");
  if (!get) return creates[0];
  return creates.find((create) =>
    get.path.startsWith(`${create.path.replace(/\/$/, "")}/{`) &&
    pathParamNames(create).every((name) => pathParamNames(get).includes(name)),
  ) ?? creates[0];
}

function lifecycleUpdate(operations: Operation[], get: Operation | undefined): Operation | undefined {
  const updates = operations.filter((op) => op.kind === "update");
  return (get ? updates.find((update) => update.path === get.path) : undefined) ?? updates[0];
}

/** A synthetic path argument the schema actually accepts, or undefined when no
 * guess fits. Returning undefined is the point: the completion pass then writes a
 * TODO marker and flags the param as needing a human, instead of handing
 * scenarioInputGaps a value it will reject as invalid. */
function pathArg(
  param: Operation["pathParams"][number],
  schemas: Record<string, Schema>,
): string | number | boolean | undefined {
  for (const guess of [`${param.name}_1`, 1, true]) {
    const normalized = normalizedParamValue(param.schema, guess, schemas);
    if (normalized !== undefined) return normalized;
  }
  return undefined;
}

/** An id the reference server cannot have seeded, in whichever shape the path
 * param declares. Undefined when the schema admits no such value (an enum of
 * real ids, a boolean), in which case there is no honest 404 to propose. */
function missingIdArg(
  param: Operation["pathParams"][number],
  schemas: Record<string, Schema>,
): string | number | boolean | undefined {
  for (const guess of ["00000000-0000-4000-8000-000000000000", "lockstep-missing-id", 999999999]) {
    const normalized = normalizedParamValue(param.schema, guess, schemas);
    if (normalized !== undefined) return normalized;
  }
  return undefined;
}

function isTodoArg(value: unknown): boolean {
  return typeof value === "string" && value.startsWith("TODO_");
}

function inputRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function schemaNullable(schema: Schema, schemas: Record<string, Schema>): boolean {
  const resolved = resolveSchema(schema, schemas);
  return "nullable" in resolved && Boolean(resolved.nullable);
}

function bindingSchemaCompatible(
  source: Schema,
  target: Schema,
  schemas: Record<string, Schema>,
  mode: "wire" | "body" = "wire",
): boolean {
  const from = resolveSchema(source, schemas);
  const to = resolveSchema(target, schemas);
  if (schemaNullable(from, schemas) && !schemaNullable(to, schemas)) return false;
  if (to.kind === "any") return true;
  if (from.kind === "any") return false;
  if (from.kind === "union") {
    return from.variants.length > 0
      && from.variants.every((variant) => bindingSchemaCompatible(variant, to, schemas, mode));
  }
  if (to.kind === "union") {
    return to.variants.some((variant) => bindingSchemaCompatible(from, variant, schemas, mode));
  }
  if (from.kind === "ref" || to.kind === "ref") {
    return from.kind === "ref" && to.kind === "ref" && from.name === to.name;
  }
  if (to.kind === "string") {
    if (to.enum?.length) {
      return from.kind === "string"
        && Boolean(from.enum?.length)
        && from.enum!.every((value) => to.enum!.includes(value));
    }
    if (to.format) return from.kind === "string" && from.format === to.format;
    return from.kind === "string"
      || (mode === "wire" && (from.kind === "number" || from.kind === "integer" || from.kind === "boolean"));
  }
  if (to.kind === "number") return from.kind === "number" || from.kind === "integer";
  if (to.kind === "integer") return from.kind === "integer";
  if (to.kind === "boolean") return from.kind === "boolean";
  return false;
}

interface CaptureSource {
  schema: Schema;
  guaranteed: boolean;
}

function normalizedParamValue(
  schema: Schema,
  value: unknown,
  schemas: Record<string, Schema>,
  availableBindings?: ReadonlyMap<string, CaptureSource | undefined>,
): string | number | boolean | undefined {
  if (typeof value === "string" && value.startsWith("$") && !isTodoArg(value)) {
    const name = value.slice(1);
    const captured = availableBindings?.get(name);
    return captured?.guaranteed && bindingSchemaCompatible(captured.schema, schema, schemas) ? value : undefined;
  }
  const resolved = resolveSchema(schema, schemas);
  if (resolved.kind === "union") {
    for (const variant of resolved.variants) {
      const candidate = normalizedParamValue(variant, value, schemas, availableBindings);
      if (candidate !== undefined && specWireFindings(resolved, candidate, schemas).length === 0) return candidate;
    }
    return undefined;
  }
  let candidate: string | number | boolean | undefined;
  if (resolved.kind === "string" && (typeof value === "string" || typeof value === "number" || typeof value === "boolean")) {
    candidate = String(value);
  } else if (resolved.kind === "integer" && typeof value === "number" && Number.isFinite(value) && Number.isInteger(value)) {
    candidate = value;
  } else if (resolved.kind === "number" && typeof value === "number" && Number.isFinite(value)) {
    candidate = value;
  } else if ((resolved.kind === "integer" || resolved.kind === "number") && typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) candidate = parsed;
  } else if (resolved.kind === "boolean" && typeof value === "boolean") {
    candidate = value;
  } else if (resolved.kind === "boolean" && (value === "true" || value === "false")) {
    candidate = value === "true";
  } else if ((resolved.kind === "any" || resolved.kind === "ref") && (
    typeof value === "string" || typeof value === "number" || typeof value === "boolean"
  )) {
    candidate = value;
  }
  if (candidate === undefined || specWireFindings(resolved, candidate, schemas).length) return undefined;
  return candidate;
}

function normalizedDeclaredParam(
  param: Operation["queryParams"][number],
  schemas: Record<string, Schema>,
): string | number | boolean | undefined {
  const schema = param.schema as Schema & { enum?: unknown[] };
  const candidates = [declaredArg(param), param.example, schema.enum?.[0], param.default];
  for (const candidate of candidates) {
    const normalized = normalizedParamValue(param.schema, candidate, schemas);
    if (normalized !== undefined) return normalized;
  }
  return undefined;
}

interface CompletedBody {
  value: unknown;
  needs: string[];
}

interface DeclaredBody {
  complete: boolean;
  value: unknown;
}

function declaredBody(
  schema: Schema,
  current: unknown,
  schemas: Record<string, Schema>,
  depth = 0,
): DeclaredBody {
  if (depth > 8) return { complete: false, value: current };
  const resolved = resolveSchema(schema, schemas);
  if (current === null && "nullable" in resolved && resolved.nullable) return { complete: true, value: null };
  if (resolved.kind === "union") {
    if (current === undefined && resolved.nullable) return { complete: true, value: null };
    return resolved.variants
      .map((variant) => declaredBody(variant, current, schemas, depth + 1))
      .find((candidate) => candidate.complete)
      ?? { complete: false, value: current };
  }
  if (resolved.kind === "object") {
    const source = inputRecord(current) ? current : {};
    const value: Record<string, unknown> = { ...source };
    let complete = current === undefined || inputRecord(current);
    for (const key of resolved.required) {
      const field = resolved.properties[key];
      if (!field) {
        complete = false;
        continue;
      }
      const child = declaredBody(field, value[key], schemas, depth + 1);
      if (child.complete) value[key] = child.value;
      else complete = false;
    }
    for (const [key, child] of Object.entries(value)) {
      if (resolved.required.includes(key) || !resolved.properties[key]) continue;
      const completed = declaredBody(resolved.properties[key]!, child, schemas, depth + 1);
      if (completed.complete) value[key] = completed.value;
      else complete = false;
    }
    return { complete, value };
  }
  if (resolved.kind === "array") {
    if (!Array.isArray(current)) return { complete: false, value: current };
    const items = current.map((item) => declaredBody(resolved.items, item, schemas, depth + 1));
    return { complete: items.every((item) => item.complete), value: items.map((item) => item.value) };
  }
  if (current !== undefined && !isTodoArg(current)) {
    if (resolved.kind === "string" && (typeof current === "string" || typeof current === "number" || typeof current === "boolean")) {
      return { complete: true, value: String(current) };
    }
    if (resolved.kind === "integer" && typeof current === "number" && Number.isFinite(current) && Number.isInteger(current)) {
      return { complete: true, value: current };
    }
    if (resolved.kind === "number" && typeof current === "number" && Number.isFinite(current)) {
      return { complete: true, value: current };
    }
    if ((resolved.kind === "integer" || resolved.kind === "number") && typeof current === "string" && current.trim() !== "") {
      const parsed = Number(current);
      if (Number.isFinite(parsed) && (resolved.kind !== "integer" || Number.isInteger(parsed))) {
        return { complete: true, value: parsed };
      }
    }
    if (resolved.kind === "boolean" && typeof current === "boolean") return { complete: true, value: current };
    if (resolved.kind === "boolean" && (current === "true" || current === "false")) {
      return { complete: true, value: current === "true" };
    }
    if (resolved.kind === "any" || resolved.kind === "ref") return { complete: true, value: current };
  }
  if ("nullable" in resolved && resolved.nullable) return { complete: true, value: null };
  if (resolved.kind === "string" && resolved.enum?.length) return { complete: true, value: resolved.enum[0] };
  return { complete: false, value: current };
}

function mergeBodySeed(seed: unknown, current: unknown): unknown {
  if (current === undefined || isTodoArg(current)) return seed;
  if (!inputRecord(seed) || !inputRecord(current)) return current;
  const out: Record<string, unknown> = { ...seed };
  for (const [key, value] of Object.entries(current)) out[key] = mergeBodySeed(out[key], value);
  return out;
}

/**
 * The body's "at least one of" groups (`anyOf: [{ required: [name] }, { required: [from_name] }]`), which the graph
 * keeps on the object shape (requiredOneOf) and the legacy IR drops: Resend's inbox updates.
 */
const GRAPHS = new WeakMap<ApiIR, ReturnType<typeof graphOfView>>();

function requiredGroupsOf(ir: ApiIR, op: Operation): readonly (readonly string[])[] | undefined {
  const key = legacyOperationKey(op);
  if (!key) return undefined;
  let graph = GRAPHS.get(ir);
  if (!graph) GRAPHS.set(ir, (graph = graphOfView(ir)));
  const body = graph.operations.get(key)?.body;
  const use = body?.chosen !== undefined ? body.media[body.chosen]?.type : undefined;
  let decl = use && isTypeRef(use) ? graph.types.get(use.id) : undefined;
  for (let hops = 0; decl?.shape.kind === "alias" && hops < 8; hops += 1) {
    const target = decl.shape.target;
    decl = isTypeRef(target) ? graph.types.get(target.id) : undefined;
  }
  return decl?.shape.kind === "object" ? decl.shape.requiredOneOf : undefined;
}

/**
 * A synthesized object body that satisfies none of its "at least one of" groups gets the first group the body can
 * spell, with example values: otherwise every surface sends a body the spec refuses, and the raw-spec oracle fails
 * the run over a request check built itself (cold start CS-01, Resend).
 */
function withRequiredGroup(ir: ApiIR, op: Operation, body: unknown): unknown {
  if (!inputRecord(body) || !op.body) return body;
  const groups = requiredGroupsOf(ir, op)?.filter((group) => group.length);
  if (!groups?.length || groups.some((group) => group.every((name) => body[name] !== undefined))) return body;
  const object = asObject(op.body, ir.schemas);
  const group = groups.find((names) => names.every((name) => object?.properties[name]));
  if (!group || !object) return body;
  const out: Record<string, unknown> = { ...body };
  for (const name of group) if (out[name] === undefined) out[name] = requiredExampleValue(object.properties[name]!, name, 1, ir.schemas);
  return out;
}

function completeBody(
  schema: Schema,
  current: unknown,
  schemas: Record<string, Schema>,
): CompletedBody {
  const declared = declaredBody(schema, current, schemas);
  if (declared.complete) return { value: declared.value, needs: [] };
  const seed = requiredExampleValue(schema, "body", 1, schemas);
  return { value: mergeBodySeed(seed, declared.value), needs: ["body"] };
}

function completeCandidate(ir: ApiIR, item: ProposedScenario): ProposedScenario {
  const generatedNeeds = new Set<string>();
  const availableBindings = new Map<string, CaptureSource | undefined>();
  const steps = item.steps.map((step) => {
    const op = operationForRef(ir, step.operation);
    const args = { ...step.args };
    for (const param of op.pathParams) {
      const raw = args[param.name];
      const existing = normalizedParamValue(param.schema, raw, ir.schemas, availableBindings);
      if (existing !== undefined) {
        args[param.name] = existing;
      } else if (typeof raw === "string" && raw.startsWith("$") && !isTodoArg(raw)) {
        args[param.name] = raw;
        generatedNeeds.add(`path.${param.name}`);
      } else {
        args[param.name] = normalizedDeclaredParam(param, ir.schemas)
          ?? pathArg(param, ir.schemas)
          ?? `TODO_${param.name}`;
        if (isTodoArg(args[param.name])) generatedNeeds.add(`path.${param.name}`);
      }
    }
    const next: ScenarioStep = { ...step, ...(Object.keys(args).length ? { args } : {}) };

    const completeParams = (
      params: Operation["queryParams"],
      location: "query" | "header" | "cookie",
      current: Record<string, unknown> | undefined,
    ): Record<string, unknown> | undefined => {
      const values = { ...current };
      for (const param of params) {
        const marker = `${location}.${param.name}`;
        const key = location === "header"
          ? Object.keys(values).find((candidate) => candidate.toLowerCase() === param.name.toLowerCase()) ?? param.name
          : param.name;
        const existing = values[key];
        if (!param.required && existing === undefined) continue;
        const normalizedExisting = normalizedParamValue(param.schema, existing, ir.schemas, availableBindings);
        if (normalizedExisting !== undefined) {
          values[key] = location === "header" ? String(normalizedExisting) : normalizedExisting;
          continue;
        }
        if (typeof existing === "string" && existing.startsWith("$") && !isTodoArg(existing)) {
          values[key] = existing;
          generatedNeeds.add(marker);
          continue;
        }
        const normalizedDeclared = normalizedDeclaredParam(param, ir.schemas);
        if (normalizedDeclared !== undefined) {
          values[key] = location === "header" ? String(normalizedDeclared) : normalizedDeclared;
          continue;
        }
        values[key] = existing ?? `TODO_${param.name}`;
        generatedNeeds.add(marker);
      }
      return Object.keys(values).length ? values : undefined;
    };

    next.query = completeParams(op.queryParams, "query", step.query) as ScenarioStep["query"];
    next.headers = completeParams(op.headerParams, "header", step.headers) as ScenarioStep["headers"];
    next.cookies = completeParams(op.cookieParams, "cookie", step.cookies) as ScenarioStep["cookies"];

    // bodyRequired answers "must the caller supply a body", not "should we send
    // one": a synthesized scenario exercises the body whenever the op models one.
    if (op.body) {
      const completed = completeBody(op.body, step.body, ir.schemas);
      next.body = withRequiredGroup(ir, op, completed.value);
      for (const need of completed.needs) generatedNeeds.add(need);
    }
    for (const [binding, path] of Object.entries(step.capture ?? {})) {
      availableBindings.set(binding, captureSourceAtPath(op.success, path, ir.schemas));
    }
    return next;
  });
  const needs = new Set(item.needsHuman);
  for (const need of generatedNeeds) needs.add(need);
  return { ...item, needsHuman: [...needs], steps };
}

function containsTodo(value: unknown): boolean {
  if (isTodoArg(value)) return true;
  if (Array.isArray(value)) return value.some(containsTodo);
  return inputRecord(value) && Object.values(value).some(containsTodo);
}

/** Recheck proposal readiness independently from the completion pass. A future
 * candidate builder must not become runnable merely because it forgot to add a
 * needsHuman marker. */
export function scenarioInputGaps(ir: ApiIR, scenario: Scenario): string[] {
  const gaps: string[] = [];
  const availableBindings = new Map<string, CaptureSource | undefined>();
  for (const [index, step] of scenario.steps.entries()) {
    const op = operationForRef(ir, step.operation);
    const label = step.name ?? `${scenario.name}:${index + 1}`;
    const missing = (location: string, param: Operation["queryParams"][number], value: unknown): void => {
      if (value === undefined || isTodoArg(value)) {
        gaps.push(`${label}: missing required ${location}.${param.name}`);
        return;
      }
      if (normalizedParamValue(param.schema, value, ir.schemas, availableBindings) === undefined) {
        gaps.push(`${label}: invalid required ${location}.${param.name}`);
      }
    };
    for (const param of op.pathParams) missing("path", param, step.args?.[param.name]);
    for (const param of op.queryParams.filter((param) => param.required)) missing("query", param, step.query?.[param.name]);
    for (const param of op.cookieParams.filter((param) => param.required)) missing("cookie", param, step.cookies?.[param.name]);
    for (const param of op.headerParams.filter((param) => param.required)) {
      const key = Object.keys(step.headers ?? {}).find((candidate) => candidate.toLowerCase() === param.name.toLowerCase());
      missing("header", param, key ? step.headers?.[key] : undefined);
    }
    if (op.bodyRequired && step.body === undefined) gaps.push(`${label}: missing required body`);
    if (step.body !== undefined) {
      if (containsTodo(step.body)) gaps.push(`${label}: body contains unresolved TODO values`);
      if (op.body) {
        for (const finding of specWireFindings(op.body, step.body, ir.schemas, "body")) {
          gaps.push(`${label}: ${finding.path} ${finding.detail}`);
        }
      }
    }
    for (const [binding, path] of Object.entries(step.capture ?? {})) {
      availableBindings.set(binding, captureSourceAtPath(op.success, path, ir.schemas));
    }
  }
  return [...new Set(gaps)];
}

function retrieveArgs(op: Operation, idBinding: string): Record<string, unknown> {
  const idField = identityPathParam(op) ?? "id";
  return { [idField]: idBinding };
}

function schemaAtPath(schema: Schema, path: string, schemas: Record<string, Schema>): Schema | undefined {
  let current: Schema | undefined = schema;
  for (const segment of path.replace(/^\$\.?/, "").split(".").filter(Boolean)) {
    if (!current) return undefined;
    const resolved = resolveSchema(current, schemas);
    if (/^\d+$/.test(segment)) {
      current = resolved.kind === "array" ? resolved.items : undefined;
      continue;
    }
    const row = resolved.kind === "array" ? resolved.items : resolved;
    current = asObject(row, schemas)?.properties[segment];
  }
  return current;
}

function captureSourceAtPath(
  schema: Schema,
  path: string,
  schemas: Record<string, Schema>,
): CaptureSource | undefined {
  const segments = path.replace(/^\$\.?/, "").split(".").filter(Boolean);
  const descend = (current: Schema, remaining: string[]): CaptureSource | undefined => {
    const resolved = resolveSchema(current, schemas);
    if (!remaining.length) return { schema: resolved, guaranteed: true };
    if (resolved.kind === "union") {
      const sources = resolved.variants.map((variant) => descend(variant, remaining));
      if (sources.some((source) => !source)) return undefined;
      const present = sources as CaptureSource[];
      return {
        schema: present.length === 1
          ? present[0]!.schema
          : { kind: "union", variants: present.map((source) => source.schema), nullable: false },
        guaranteed: !resolved.nullable && present.every((source) => source.guaranteed),
      };
    }
    const [segment, ...rest] = remaining;
    if (resolved.kind === "array") {
      if (!/^\d+$/.test(segment!)) return undefined;
      const child = descend(resolved.items, rest);
      return child ? { ...child, guaranteed: !resolved.nullable && child.guaranteed } : undefined;
    }
    if (resolved.kind !== "object" || !segment) return undefined;
    const childSchema = resolved.properties[segment];
    if (!childSchema) return undefined;
    const child = descend(childSchema, rest);
    return child
      ? {
          ...child,
          guaranteed: !resolved.nullable && resolved.required.includes(segment) && child.guaranteed,
        }
      : undefined;
  };
  return descend(schema, segments);
}

function lifecycleIdPath(resource: Resource, create: Operation, get: Operation, ir: ApiIR): string {
  const base = createdIdPath(create.success, ir.schemas);
  const idObject = schemaAtPath(create.success, base, ir.schemas);
  const properties = idObject ? asObject(idObject, ir.schemas)?.properties : undefined;
  if (!properties) return base;
  const pathName = identityPathParam(get);
  const candidates = [
    pathName,
    pathName ? `${pathName}_id` : undefined,
    `${resource.singular}_id`,
  ].filter((name): name is string => Boolean(name));
  const nested = candidates.find((name) => properties[name]);
  return nested ? `${base}.${nested}` : base;
}

function listItemsPathOf(list: Operation, ir: ApiIR): string {
  return list.pagination?.itemsPath ?? listItemsPath(list.success, ir.schemas);
}

/** The response of a param-free GET whose success schema is the record itself is one
 *  record, not a page of them. The reference server answers it that way, so the capture
 *  that reads an id back out of it addresses the record, not row zero. */
function servesOneRecord(list: Operation, ir: ApiIR): boolean {
  return listItemsPathOf(list, ir) === "$" && carriesIdentity(list.success, ir.schemas);
}

function listItemProperties(list: Operation, ir: ApiIR): Record<string, Schema> | undefined {
  const itemsPath = listItemsPathOf(list, ir);
  const resolved = resolveSchema(list.success, ir.schemas);
  if (itemsPath === "$") {
    if (servesOneRecord(list, ir)) return asObject(resolved, ir.schemas)?.properties;
    if (resolved.kind !== "array") return undefined;
    return asObject(resolved.items, ir.schemas)?.properties;
  }
  const object = asObject(resolved, ir.schemas);
  const key = itemsPath.replace(/^\$\./, "").split(".")[0];
  if (!object || !key) return undefined;
  const field = object.properties[key];
  if (!field) return undefined;
  const arr = resolveSchema(field, ir.schemas);
  return arr.kind === "array" ? asObject(arr.items, ir.schemas)?.properties : undefined;
}

function captureIdField(list: Operation, idField: string, ir: ApiIR): string {
  const props = listItemProperties(list, ir);
  if (!props) return idField;
  if (props[idField]) return idField;
  if (props.id) return "id";
  if (props.name) return "name";
  return idField;
}

function capturePath(list: Operation, field: string, ir: ApiIR): string {
  return servesOneRecord(list, ir) ? `$.${field}` : itemIdPath(listItemsPathOf(list, ir), field);
}

function fromListCapturePath(list: Operation, idField: string, ir: ApiIR): string {
  return capturePath(list, captureIdField(list, idField, ir), ir);
}

function schemaAtoms(op: Operation, ir: ApiIR): string[] {
  const risk = schemaRisk(op.success, ir.schemas) + (op.body ? schemaRisk(op.body, ir.schemas) : 0);
  const atoms = [`op:${operationRef(ir, op)}`, `kind:${op.kind}`];
  if (risk >= 3) atoms.push("schema:complex");
  if (op.deprecated) atoms.push("deprecated");
  return atoms;
}

function candidate(
  partial: Omit<ProposedScenario, "atoms"> & { atoms?: string[] },
): ProposedScenario {
  return { atoms: [], ...partial };
}

function candidatesFrom(ir: ApiIR): ProposedScenario[] {
  const out: ProposedScenario[] = [];

  if (ir.auth !== "none") {
    const list = ir.resources
      .flatMap((resource) => opsByKind(resource, "list"))
      .find((op) => !isProbe(op) && !op.pathParams.length);
    if (list) {
      out.push(candidate({
        name: "unauthorized-list",
        description: "Missing bearer should fail on HTTP and on every published client.",
        auth: false,
        rank: 10,
        needsHuman: [],
        reason: "authentication",
        atoms: ["feature:auth", `resource:${resourceOf(ir, list)}`, "kind:list"],
        steps: [{ operation: operationRef(ir, list), name: "list without token", auth: false }],
      }));
    }
  }

  for (const resource of ir.resources) {
    if (SKIP_RESOURCE.test(resource.name)) continue;
    const list = opsByKind(resource, "list").find((op) => !op.pathParams.length);
    const get = opsByKind(resource, "get")[0];
    const create = lifecycleCreate(resource.operations, get);
    const update = lifecycleUpdate(resource.operations, get);
    const del = opsByKind(resource, "delete")[0];
    const action = opsByKind(resource, "action")[0];
    const core = CORE_RESOURCE.test(resource.name) ? 1 : 0;

    if (list) {
      out.push(candidate({
        name: `list-${resource.name}`,
        rank: 20 - core,
        needsHuman: [],
        reason: "list",
        ignore: ["id", "created_at"],
        atoms: [`resource:${resource.name}`, ...schemaAtoms(list, ir), "feature:list"],
        steps: [{ operation: operationRef(ir, list), name: `list ${resource.name}` }],
      }));

      if (list.pagination) {
        out.push(paginationScenario(ir, resource, list, core, operationRef(ir, list)));
      }

      const filter = list.queryParams.find((param) => !PAGE_QUERY.has(param.name));
      if (filter) {
        out.push(candidate({
          name: `filter-${resource.name}`,
          rank: 22,
          needsHuman: [`query.${filter.name}`],
          reason: "filtering",
          atoms: [`resource:${resource.name}`, "feature:filter", `kind:list`],
          steps: [
            {
              operation: operationRef(ir, list),
              name: `filter ${resource.name} by ${filter.name}`,
              query: { [filter.name]: `TODO_${filter.name}` },
            },
          ],
        }));
      }

      if (get && get.pathParams.length) {
        const idField = identityPathParam(get) ?? "id";
        const props = listItemProperties(list, ir) ?? {};
        const extras = get.pathParams.filter((param) => param.name !== idField);
        const extrasMissing = extras.filter((param) => !props[param.name]);
        if (!extrasMissing.length) {
          const capture: Record<string, string> = {
            [`${resource.singular}_id`]: fromListCapturePath(list, idField, ir),
          };
          const args: Record<string, unknown> = { [idField]: `$${resource.singular}_id` };
          for (const param of extras) {
            const binding = `${resource.singular}_${param.name}`;
            capture[binding] = capturePath(list, param.name, ir);
            args[param.name] = `$${binding}`;
          }
          out.push(candidate({
            name: `get-${resource.singular}-from-list`,
            rank: 28 - core,
            needsHuman: [],
            reason: "retrieve",
            atoms: [`resource:${resource.name}`, "kind:list", "kind:get", "feature:from-list", ...schemaAtoms(get, ir)],
            steps: [
              {
                operation: operationRef(ir, list),
                name: `list ${resource.name} for id`,
                capture,
              },
              {
                operation: operationRef(ir, get),
                name: `get ${resource.singular} from list`,
                args,
              },
            ],
          }));
        }
      }
    }

    const missingIdParam = get && get.errorStatuses.includes(404) && get.pathParams.length === 1
      ? get.pathParams[0]
      : undefined;
    // The sentinel has to typecheck against the param schema, or the completion pass
    // normalizes it away and the 404 gate silently addresses a record that exists.
    const missingId = missingIdParam ? missingIdArg(missingIdParam, ir.schemas) : undefined;
    if (get && missingIdParam && missingId !== undefined) {
      out.push(candidate({
        name: `missing-${resource.singular}`,
        rank: 24,
        needsHuman: [],
        reason: "error",
        atoms: [`resource:${resource.name}`, "kind:get", "feature:error", "status:404"],
        steps: [
          {
            operation: operationRef(ir, get),
            name: `missing ${resource.singular}`,
            args: { [missingIdParam.name]: missingId },
            expect: { status: 404 },
          },
        ],
      }));
    }

    if (create && get) {
      const capture = lifecycleIdPath(resource, create, get, ir);
      const steps: ScenarioStep[] = [
        {
          operation: operationRef(ir, create),
          name: `create ${resource.singular}`,
          capture: { [`${resource.singular}_id`]: capture },
        },
        {
          operation: operationRef(ir, get),
          name: `get created ${resource.singular}`,
          args: retrieveArgs(get, `$${resource.singular}_id`),
        },
      ];
      const atoms = [
        `resource:${resource.name}`,
        "feature:lifecycle",
        ...schemaAtoms(create, ir),
        ...schemaAtoms(get, ir),
      ];
      if (update) {
        steps.push({
          operation: operationRef(ir, update),
          name: `update ${resource.singular}`,
          args: retrieveArgs(update, `$${resource.singular}_id`),
        });
        steps.push({
          operation: operationRef(ir, get),
          name: `get updated ${resource.singular}`,
          args: retrieveArgs(get, `$${resource.singular}_id`),
        });
        atoms.push(...schemaAtoms(update, ir));
      }
      out.push(candidate({
        name: `${resource.singular}-lifecycle`,
        rank: 25 - core,
        needsHuman: [],
        reason: "lifecycle",
        ignore: ["id", "created_at", "tracking"],
        atoms,
        steps,
      }));
    } else if (create) {
      out.push(candidate({
        name: `create-${resource.singular}`,
        rank: 30,
        needsHuman: [],
        reason: "create",
        ignore: ["id", "created_at", "tracking"],
        atoms: [`resource:${resource.name}`, ...schemaAtoms(create, ir)],
        steps: [
          {
            operation: operationRef(ir, create),
            name: `create ${resource.singular}`,
            capture: { [`${resource.singular}_id`]: createdIdPath(create.success, ir.schemas) },
          },
        ],
      }));
    } else if (get) {
      out.push(candidate({
        name: `get-${resource.singular}`,
        rank: 31,
        needsHuman: [],
        reason: "retrieve",
        atoms: [`resource:${resource.name}`, ...schemaAtoms(get, ir)],
        steps: [
          {
            operation: operationRef(ir, get),
            name: `get ${resource.singular}`,
          },
        ],
      }));
    }

    if (update && !create) {
      out.push(candidate({
        name: `update-${resource.singular}`,
        rank: 32,
        needsHuman: [],
        reason: "update",
        ignore: ["id", "created_at"],
        atoms: [`resource:${resource.name}`, ...schemaAtoms(update, ir)],
        steps: [
          {
            operation: operationRef(ir, update),
            name: `update ${resource.singular}`,
          },
        ],
      }));
    }

    if (action && !isProbe(action)) {
      out.push(candidate({
        name: `action-${resource.name}-${action.id.replace(/[^a-z0-9]+/gi, "-").slice(0, 40)}`,
        rank: 40,
        needsHuman: [],
        reason: "action",
        atoms: [`resource:${resource.name}`, ...schemaAtoms(action, ir), "feature:action"],
        steps: [
          {
            operation: operationRef(ir, action),
            name: action.summary ?? action.name,
          },
        ],
      }));
    }

    if (del) {
      out.push(candidate({
        name: `delete-${resource.singular}`,
        rank: 90,
        needsHuman: ["destructive"],
        reason: "delete",
        atoms: [`resource:${resource.name}`, ...schemaAtoms(del, ir), "feature:destructive"],
        steps: [
          {
            operation: operationRef(ir, del),
            name: `delete ${resource.singular}`,
          },
        ],
      }));
    }
  }

  return out;
}

function paginationScenario(
  ir: ApiIR,
  resource: Resource,
  list: Operation,
  core: number,
  operation: string,
): ProposedScenario {
  // The pager supplies its own page/cursor/limit values, so a required paging query
  // param is never a human input. Whatever else the list operation requires is still
  // flagged by the completion pass, so needsHuman stays empty here.
  const paging = list.pagination!;
  // Never invent an undeclared `limit` query parameter. The raw compatibility
  // client used to forward it, while the semantic SDK correctly exposes only
  // modeled inputs, which made generated-vs-HTTP checks disagree by construction.
  const limitQuery = paging.limitParam ? { [paging.limitParam]: 2 } : {};
  const pageInput = (
    values: Record<string, string | number | boolean | undefined>,
  ): Pick<ScenarioStep, "body" | "query"> => {
    if (paging.location !== "body") return { query: values };
    return { body: { ...values } };
  };
  if (paging.style === "page") {
    return candidate({
      name: `list-${resource.name}-page-2`,
      rank: 21 - core,
      needsHuman: [],
      reason: "pagination",
      ignore: ["id", "created_at"],
      atoms: [`resource:${resource.name}`, "feature:pagination", "kind:list", `pagination:${paging.style}`],
      steps: [
        {
          operation,
          name: `list ${resource.name} page 1`,
          ...pageInput({ ...limitQuery, [paging.param]: 1 }),
          walkPages: 3,
        },
        {
          operation,
          name: `list ${resource.name} page 2`,
          ...pageInput({ ...limitQuery, [paging.param]: 2 }),
        },
      ],
    });
  }
  if (paging.style === "offset") {
    // Page two of an offset API is plain arithmetic, so the scenario never needs a
    // human: the walk step is the pager gate, the second step pins the offset math.
    return candidate({
      name: `list-${resource.name}-page-2`,
      rank: 21 - core,
      needsHuman: [],
      reason: "pagination",
      ignore: ["id", "created_at"],
      atoms: [`resource:${resource.name}`, "feature:pagination", "kind:list", `pagination:${paging.style}`],
      steps: [
        {
          operation,
          name: `list ${resource.name} page 1`,
          ...pageInput(limitQuery),
          walkPages: 3,
        },
        {
          operation,
          name: `list ${resource.name} page 2`,
          ...pageInput({ ...limitQuery, [paging.param]: 2 }),
        },
      ],
    });
  }
  const cursorParam = paging.location === "body"
    ? undefined
    : list.queryParams.find((param) => param.name === paging.param);
  const cursorBody = paging.location === "body" && list.body
    ? schemaAtPath(list.body, `$.${paging.param}`, ir.schemas)
    : undefined;
  const cursorSource = paging.cursorPath
    ? captureSourceAtPath(list.success, paging.cursorPath, ir.schemas)
    : undefined;
  const canBindCursor = paging.location === "body"
    ? Boolean(
        cursorBody
        && cursorSource?.guaranteed
        && bindingSchemaCompatible(cursorSource.schema, cursorBody, ir.schemas, "body")
      )
    : Boolean(
        cursorParam
        && cursorSource?.guaranteed
        && bindingSchemaCompatible(cursorSource.schema, cursorParam.schema, ir.schemas)
      );
  if (!paging.cursorPath || !canBindCursor) {
    // A missing or type-incompatible cursor cannot safely address page two, but the
    // page walk itself reads the cursor off the wire. Keep that first step runnable
    // so check still exercises every pager.
    return candidate({
      name: `list-${resource.name}-page-2`,
      rank: 21 - core,
      needsHuman: [],
      reason: "pagination",
      ignore: ["id", "created_at"],
      atoms: [`resource:${resource.name}`, "feature:pagination", "kind:list", `pagination:${paging.style}`],
      steps: [
        {
          operation,
          name: `list ${resource.name} page 1`,
          ...pageInput(limitQuery),
          walkPages: 3,
        },
      ],
    });
  }
  return candidate({
    name: `list-${resource.name}-page-2`,
    rank: 21 - core,
    needsHuman: [],
    reason: "pagination",
    ignore: ["id", "created_at"],
    atoms: [`resource:${resource.name}`, "feature:pagination", "kind:list", `pagination:${paging.style}`],
    steps: [
      {
        operation,
        name: `list ${resource.name} page 1`,
        ...pageInput(limitQuery),
        capture: { cursor: paging.cursorPath },
        walkPages: 3,
      },
      {
        operation,
        name: `list ${resource.name} page 2`,
        ...pageInput({ ...limitQuery, [paging.param]: "$cursor" }),
      },
    ],
  });
}

function resourceOf(ir: ApiIR, op: Operation): string {
  return ir.resources.find((resource) => resource.operations.includes(op))?.name ?? "api";
}

function novelScore(candidate: ProposedScenario, covered: Set<string>): number {
  const novel = candidate.atoms.filter((atom) => !covered.has(atom)).length;
  const cost = 1 + (candidate.reason === "delete" ? 1.4 : 0) + candidate.needsHuman.length * 0.08;
  const core = candidate.atoms.some((atom) => CORE_RESOURCE.test(atom.replace(/^resource:/, ""))) ? 0.4 : 0;
  const lifecycle = candidate.reason === "lifecycle" ? 0.6 : 0;
  const auth = !covered.has("feature:auth") && candidate.atoms.includes("feature:auth") ? 8 : 0;
  const paging = !covered.has("feature:pagination") && candidate.atoms.includes("feature:pagination") ? 3 : 0;
  const error = !covered.has("feature:error") && candidate.atoms.includes("feature:error") ? 3 : 0;
  return novel / cost + core + lifecycle + auth + paging + error;
}

/**
 * One single-step scenario per modeled operation, completed the way a proposal
 * is. Check's coverage sweep runs these on the operations no sampled scenario
 * reached, so "modeled" and "exercised" stop being different sets.
 */
export function operationProbes(ir: ApiIR): Array<{ resource: string; operation: Operation; scenario: ProposedScenario }> {
  return ir.resources.flatMap((resource) =>
    resource.operations.map((operation) => {
      const ref = operationRef(ir, operation);
      return {
        resource: resource.name,
        operation,
        scenario: completeCandidate(ir, candidate({
          name: `sweep ${operation.method.toUpperCase()} ${operation.path}`,
          rank: 99,
          needsHuman: [],
          reason: "sweep",
          steps: [{ operation: ref, name: `sweep ${ref}` }],
        })),
      };
    }));
}

export function proposeScenarios(ir: ApiIR, limit = 20): ProposedScenario[] {
  const remaining = candidatesFrom(ir).map((item) => completeCandidate(ir, item));
  const picked: ProposedScenario[] = [];
  const covered = new Set<string>();

  while (picked.length < limit && remaining.length) {
    let best = 0;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < remaining.length; i += 1) {
      const item = remaining[i];
      if (!item) continue;
      const score = novelScore(item, covered);
      const rankBias = (100 - item.rank) / 200;
      const total = score + rankBias;
      if (total > bestScore) {
        bestScore = total;
        best = i;
      }
    }
    const chosen = remaining.splice(best, 1)[0];
    if (!chosen) break;
    const novel = chosen.atoms.filter((atom) => !covered.has(atom));
    if (novel.length === 0 && picked.length > 0 && chosen.reason === "list") continue;
    picked.push(chosen);
    for (const atom of chosen.atoms) covered.add(atom);
  }

  // A page-walk proposal is a gate, not a suggestion. Every pageable resource keeps
  // its pagination scenario whatever the greedy budget chose: a pager that cannot
  // walk pages must not hide behind scenario selection (PR #36 review F1 found eight
  // broken pager sites that no gate ever exercised).
  for (const item of remaining) {
    if (item.reason === "pagination") picked.push(item);
  }

  return picked;
}

export function coverageOf(ir: ApiIR, scenarios: ProposedScenario[]): ProposalCoverage {
  const kinds: Record<string, number> = {};
  const features: Record<string, number> = {};
  const resources = new Set<string>();
  const operations = new Set<string>();
  let needsHuman = 0;
  let destructive = 0;
  let runnable = 0;
  for (const scenario of scenarios) {
    if (scenario.needsHuman.length) needsHuman += 1;
    else runnable += 1;
    if (scenario.reason === "delete") destructive += 1;
    kinds[scenario.reason] = (kinds[scenario.reason] ?? 0) + 1;
    for (const atom of scenario.atoms) {
      if (atom.startsWith("resource:")) resources.add(atom.slice(9));
      if (atom.startsWith("op:")) operations.add(atom.slice(3));
      if (atom.startsWith("feature:")) {
        features[atom.slice(8)] = (features[atom.slice(8)] ?? 0) + 1;
      }
    }
  }
  const realResources = ir.resources.filter((resource) => !SKIP_RESOURCE.test(resource.name)).length;
  return {
    scenarios: scenarios.length,
    resourcesCovered: resources.size,
    resourcesTotal: realResources,
    operationsCovered: operations.size,
    operationsTotal: ir.source.operationCount,
    kinds,
    features,
    needsHuman,
    destructive,
    runnable,
  };
}

export function formatCoverage(coverage: ProposalCoverage): string {
  const kinds = Object.entries(coverage.kinds)
    .map(([name, count]) => `${name} ${count}`)
    .join(", ");
  return [
    `proposed ${coverage.scenarios} scenarios`,
    `resources ${coverage.resourcesCovered}/${coverage.resourcesTotal}`,
    `operations ${coverage.operationsCovered}/${coverage.operationsTotal}`,
    kinds,
    `runnable ${coverage.runnable}, needs human ${coverage.needsHuman}, destructive ${coverage.destructive}`,
  ].join("\n");
}

export function proposedYaml(ir: ApiIR, limit = 20): string {
  const scenarios = proposeScenarios(ir, limit);
  const coverage = coverageOf(ir, scenarios);
  const doc: ScenarioDoc & { note?: string } = {
    name: ir.name,
    note: `Proposed from the IR. ${coverage.resourcesCovered}/${coverage.resourcesTotal} resources.${coverage.needsHuman ? " Replace placeholder values." : ""} Review destructive steps.`,
    scenarios: scenarios.map((item) => ({
      name: item.name,
      description: `${item.reason}. ${item.needsHuman.length ? `Needs human: ${item.needsHuman.join(", ")}` : "Runnable if captured ids resolve."}`,
      auth: item.auth,
      ignore: item.ignore,
      steps: item.steps,
    })),
  };
  return stringifyYaml(doc);
}
