/**
 * The flow planner (DESIGN 3.6, 4.8, cut C4): which calls to make in which order so that a later
 * call can use a value an earlier call returned.
 *
 * Pure and deterministic for a seed: no clock, no network, no random source besides the seed.
 * Nothing here invents an id. A value that an earlier step returns is a `bind` entry that points
 * at that step; every other value is left to the generator (`gen`).
 *
 * Four kinds of flow, in this order:
 * - authored: given by the caller, kept as given.
 * - read-walk: for each resource with a list: list, get by the first row's id, each
 *   sub-collection list, one page walk.
 * - lifecycle, only when writes are possible: create, get (round-trip), list (visible-in-list),
 *   update (round-trip), get; teardown: delete, get (gone-after-delete). Ordered by dependency
 *   layer, so a resource another one reads comes first.
 * - single: every operation nothing above reached, behind the steps that feed it.
 *
 * Under a SafetyPolicy every step is put to `admit` (src/targets/policy.ts) before it enters a
 * flow. A refused operation, and an operation whose only source of a needed value is refused, is
 * unplanned with "write-blocked". The proxy asks `admit` again at run time with the real path,
 * host and budget; the planner asks so that the plan never promises a call the policy will stop.
 */
import type { CaseWrites } from "../cases/types.js";
import type { Contract, ContractOperation } from "../contract/types.js";
import type { OperationKey } from "../match/key.js";
import { escapePointerPart } from "../source/pointers.js";
import { seededShuffle } from "../stats/sample.js";
import type { NotProvable } from "../subjects/types.js";
import { admit } from "../targets/policy.js";
import type { SafetyPolicy } from "../targets/types.js";
import { WRITE_RANK, writesOf } from "./authored.js";
import { bodyFields } from "./graph.js";
import type { DependencyEdge, Expectation, Flow, FlowGraph, FlowPlan, FlowStep, PlanBudget, ResourceDef } from "./types.js";

/** Cut C4: a flow has at most this many steps; teardown steps are not counted. */
export const MAX_FLOW_STEPS = 5;
/** The path value `admit` is asked with in place of an id the plan does not know yet. */
export const PROBE_SEGMENT = "lockstep-probe";

type Unplanned = FlowPlan["unplanned"][number];
interface Why { reason: NotProvable; detail: string }
type InputPlace = DependencyEdge["input"]["in"];

const INPUT_KEY: Readonly<Record<InputPlace, string>> = { path: "path", query: "query", header: "headers", body: "body" };

const isWhy = (value: unknown): value is Why => typeof value === "object" && value !== null && "reason" in value;

/** The CaseInput pointer of one input: "/path/id", "/body/customer_id". */
export function inputPointer(input: DependencyEdge["input"]): string {
  return `/${INPUT_KEY[input.in]}/${escapePointerPart(input.name)}`;
}

/** The names in the holes of a path template, in order. */
function pathNames(template: string): string[] {
  return [...template.matchAll(/\{([^{}]+)\}/g)].map((match) => match[1]!);
}

/** The path `admit` is asked with for an operation: its template with every hole filled by PROBE_SEGMENT, without a base path. */
export function probePath(operation: ContractOperation): string {
  return operation.node.route.path.replace(/\{[^{}]+\}/g, PROBE_SEGMENT);
}

/** How many requests a step sends when nothing is retried. */
export function stepRequests(step: FlowStep): number {
  return step.mode === "iterate" ? Math.max(1, step.pages ?? 1) : 1;
}

export function flowRequests(flow: Flow): number {
  return [...flow.steps, ...flow.teardown].reduce((count, step) => count + stepRequests(step), 0);
}

interface Ctx {
  contract: Contract;
  graph: FlowGraph;
  writes: boolean;
  /** Undefined when the operation may be sent. `owned`: the flow itself created what the request addresses. */
  gate(key: string, owned: boolean): Why | undefined;
  op(key: string): ContractOperation | undefined;
  /** Edges by consumer, then by input pointer, in the graph's order (strongest evidence first). */
  feeds: ReadonlyMap<string, ReadonlyMap<string, readonly DependencyEdge[]>>;
  unfed: ReadonlyMap<string, ReadonlySet<string>>;
  owner: ReadonlyMap<string, ResourceDef>;
}

/** True when the operation cannot be sent without this input. */
function inputRequired(ctx: Ctx, operation: ContractOperation, input: DependencyEdge["input"]): boolean {
  if (input.in === "path") return true;
  if (input.in !== "body") return operation.params.some((param) => param.decl.in === input.in && param.decl.wire === input.name && param.decl.required);
  const body = operation.node.body;
  if (!body?.required) return false;
  return bodyFields(operation, ctx.contract).some((field) => field.wire === input.name && field.required);
}

interface AddOptions {
  gen?: FlowStep["gen"];
  mode?: FlowStep["mode"];
  pages?: number;
  expect?: Expectation[];
  /** The producer to read a value from when it has an edge and is in the flow. */
  prefer?: string;
  /** The step index some bind entry must point at, else the step is not added. */
  mustBind?: number;
  owned?: boolean;
}

/** Builds one flow. Every failed attempt leaves the flow as it was. */
class FlowBuilder {
  readonly steps: FlowStep[] = [];
  /** OperationKey to the first step that calls it. */
  private readonly first = new Map<string, number>();
  /** Resources created by a step of this flow, in creation order. */
  readonly created: Array<{ resource: ResourceDef; step: number }> = [];

  constructor(private readonly ctx: Ctx, private readonly writes: boolean) {}

  stepOf(key: string): number | undefined {
    return this.first.get(key);
  }

  private snapshot(): { steps: number; first: Array<[string, number]>; created: number } {
    return { steps: this.steps.length, first: [...this.first], created: this.created.length };
  }

  private restore(mark: { steps: number; first: Array<[string, number]>; created: number }): void {
    this.steps.length = mark.steps;
    this.created.length = mark.created;
    this.first.clear();
    for (const [key, at] of mark.first) this.first.set(key, at);
  }

  private push(step: FlowStep): number | Why {
    if (this.steps.length >= MAX_FLOW_STEPS) return { reason: "needs-value", detail: `${step.operationKey} needs more than ${MAX_FLOW_STEPS} steps before it can be called` };
    this.steps.push(step);
    const at = this.steps.length - 1;
    if (!this.first.has(step.operationKey)) this.first.set(step.operationKey, at);
    const resource = this.ctx.owner.get(step.operationKey);
    if (resource?.create === step.operationKey) this.created.push({ resource, step: at });
    return at;
  }

  /**
   * The bind entries of one call. `frozen`: only steps already in the flow may feed it (teardown).
   * A path input with edges and no usable producer fails; any other input is then left to the generator.
   */
  binds(key: string, prefer: string | undefined, trail: ReadonlySet<string>, frozen = false): FlowStep["bind"] | Why {
    const operation = this.ctx.op(key);
    if (!operation) return { reason: "needs-value", detail: `${key} is not an operation of the contract` };
    const bind: FlowStep["bind"] = {};
    const groups = this.ctx.feeds.get(key);
    const unfed = this.ctx.unfed.get(key);
    for (const name of pathNames(operation.node.route.path)) {
      const pointer = inputPointer({ in: "path", name });
      if (!groups?.has(pointer) && unfed?.has(pointer)) return { reason: "needs-value", detail: `${key}: no call returns a value for ${pointer} and the document gives no example` };
    }
    for (const [pointer, edges] of groups ?? []) {
      const input = edges[0]!.input;
      const required = inputRequired(this.ctx, operation, input);
      if (!required) continue;
      const held = (prefer !== undefined ? edges.find((edge) => edge.from === prefer && this.first.has(edge.from)) : undefined) ?? edges.find((edge) => this.first.has(edge.from));
      if (held) {
        bind[pointer] = { step: this.first.get(held.from)!, value: held.value };
        continue;
      }
      let failure: Why | undefined;
      let made: { step: number; edge: DependencyEdge } | undefined;
      if (!frozen) {
        // A read first: it leaves nothing behind. A create only when this flow may write.
        const safe = edges.filter((edge) => this.ctx.op(edge.from)?.safety === "safe");
        const creates = edges.filter((edge) => !safe.includes(edge) && this.ctx.op(edge.from)?.node.kind.value === "create");
        for (const edge of [...safe, ...creates]) {
          const result = this.produce(edge.from, trail);
          if (!isWhy(result)) {
            made = { step: result, edge };
            break;
          }
          if (!failure || (failure.reason !== "write-blocked" && result.reason === "write-blocked")) failure = result;
        }
      }
      if (made) {
        bind[pointer] = { step: made.step, value: made.edge.value };
        continue;
      }
      if (input.in !== "path") continue;
      return failure?.reason === "write-blocked"
        ? { reason: "write-blocked", detail: `${key}: the value for ${pointer} comes only from a call the policy refuses (${failure.detail})` }
        : { reason: "needs-value", detail: `${key}: no step can supply ${pointer}${failure ? ` (${failure.detail})` : ""}` };
    }
    return bind;
  }

  /** A step whose answer feeds a later step: added once, behind the steps that feed it. */
  private produce(key: string, trail: ReadonlySet<string>): number | Why {
    const known = this.first.get(key);
    if (known !== undefined) return known;
    if (trail.has(key)) return { reason: "needs-value", detail: `${key} needs a value that only a call after it returns` };
    const operation = this.ctx.op(key);
    if (!operation) return { reason: "needs-value", detail: `${key} is not an operation of the contract` };
    if (operation.safety !== "safe" && !this.writes) return { reason: "write-blocked", detail: `${key} is a write and this flow only reads` };
    const refused = this.ctx.gate(key, false);
    if (refused) return refused;
    const mark = this.snapshot();
    const bind = this.binds(key, undefined, new Set([...trail, key]));
    if (isWhy(bind)) {
      this.restore(mark);
      return bind;
    }
    const at = this.push({ operationKey: key, gen: "required", mode: "call", bind, expect: [] });
    if (isWhy(at)) this.restore(mark);
    return at;
  }

  /** Adds the call itself, with the steps that feed it in front. */
  add(key: string, options: AddOptions = {}): number | Why {
    const refused = this.ctx.gate(key, options.owned ?? false);
    if (refused) return refused;
    const mark = this.snapshot();
    const bind = this.binds(key, options.prefer, new Set([key]));
    if (isWhy(bind)) {
      this.restore(mark);
      return bind;
    }
    if (options.mustBind !== undefined && !Object.values(bind).some((entry) => entry.step === options.mustBind)) {
      this.restore(mark);
      return { reason: "needs-value", detail: `${key} takes no value from step ${options.mustBind + 1}` };
    }
    const at = this.push({
      operationKey: key,
      gen: options.gen ?? "required",
      mode: options.mode ?? "call",
      bind,
      expect: options.expect ?? [],
      ...(options.pages !== undefined ? { pages: options.pages } : {}),
    });
    if (isWhy(at)) this.restore(mark);
    return at;
  }

  /** A teardown step fed only by steps the flow already has; undefined when it cannot be bound to `from` or is refused. */
  closing(key: string, from: { key: string; step: number }, expect: Expectation[] = [], owned = true): FlowStep | undefined {
    if (this.ctx.gate(key, owned)) return undefined;
    const bind = this.binds(key, from.key, new Set([key]), true);
    if (isWhy(bind) || !Object.values(bind).some((entry) => entry.step === from.step)) return undefined;
    return { operationKey: key, gen: "required", mode: "call", bind, expect };
  }

  /** Deletes for what feeder steps created, newest first, leaving out `except`. */
  feederTeardown(except?: ResourceDef): FlowStep[] {
    const out: FlowStep[] = [];
    for (const made of [...this.created].reverse()) {
      if (made.resource === except || !made.resource.remove || !made.resource.create) continue;
      const step = this.closing(made.resource.remove, { key: made.resource.create, step: made.step });
      if (step) out.push(step);
    }
    return out;
  }

  flow(id: string, kind: Flow["kind"], teardown: FlowStep[]): Flow {
    let writes: CaseWrites = "none";
    for (const step of [...this.steps, ...teardown]) {
      const operation = this.ctx.op(step.operationKey);
      const mine = operation ? writesOf(operation) : "none";
      if (WRITE_RANK.indexOf(mine) > WRITE_RANK.indexOf(writes)) writes = mine;
    }
    return { id, kind, steps: [...this.steps], writes, teardown };
  }
}

function readWalk(ctx: Ctx, resource: ResourceDef, budget: PlanBudget): Flow | undefined {
  // A walk only reads: a GET with a side effect is left to the singles.
  const reads = (key: string | undefined): key is string => key !== undefined && ctx.op(key)?.safety === "safe";
  if (!reads(resource.list)) return undefined;
  const builder = new FlowBuilder(ctx, false);
  const listed = builder.add(resource.list);
  if (isWhy(listed)) return undefined;
  if (reads(resource.get)) builder.add(resource.get, { prefer: resource.list, mustBind: listed });
  const pageable = ctx.op(resource.list)?.node.pagination !== undefined && budget.pagesPerList >= 2;
  for (const child of ctx.graph.resources) {
    if (child.parent !== resource.name || !reads(child.list)) continue;
    // One step is kept for the page walk.
    if (builder.steps.length >= MAX_FLOW_STEPS - (pageable ? 1 : 0)) break;
    builder.add(child.list, { prefer: resource.list, mustBind: listed });
  }
  if (pageable && builder.steps.length < MAX_FLOW_STEPS) {
    const first = builder.steps[listed]!;
    builder.steps.push({ ...first, bind: { ...first.bind }, mode: "iterate", pages: budget.pagesPerList, expect: [] });
  }
  return builder.flow(`read-walk:${resource.name}`, "read-walk", []);
}

function lifecycle(ctx: Ctx, resource: ResourceDef): Flow | undefined {
  if (!resource.create) return undefined;
  const builder = new FlowBuilder(ctx, true);
  const created = builder.add(resource.create);
  if (isWhy(created)) return undefined;
  const from = { key: resource.create, step: created };
  if (resource.get) builder.add(resource.get, { prefer: from.key, mustBind: created, expect: [{ kind: "round-trip" }] });
  if (resource.list) builder.add(resource.list, { expect: [{ kind: "visible-in-list", list: resource.list }] });
  if (resource.update) {
    const updated = builder.add(resource.update, { prefer: from.key, mustBind: created, gen: "full", expect: [{ kind: "round-trip" }] });
    if (!isWhy(updated) && resource.get) builder.add(resource.get, { prefer: from.key, mustBind: created });
  }
  const teardown: FlowStep[] = [];
  if (resource.remove) {
    const remove = builder.closing(resource.remove, from);
    if (remove) {
      teardown.push(remove);
      const gone = resource.get ? builder.closing(resource.get, from, [{ kind: "gone-after-delete" }], false) : undefined;
      if (gone) teardown.push(gone);
    }
  }
  teardown.push(...builder.feederTeardown(resource));
  return builder.flow(`lifecycle:${resource.name}`, "lifecycle", teardown);
}

function single(ctx: Ctx, key: string): Flow | Why {
  const builder = new FlowBuilder(ctx, ctx.writes);
  const added = builder.add(key);
  if (isWhy(added)) return added;
  return builder.flow(`single:${key}`, "single", builder.feederTeardown());
}

/** Lifecycles by dependency layer (Kahn): a resource whose operations another lifecycle calls comes first. Ties and cycles keep the document order. */
function layered(ctx: Ctx, flows: ReadonlyArray<{ resource: ResourceDef; flow: Flow }>): Flow[] {
  const names = new Set(flows.map((entry) => entry.resource.name));
  const needs = new Map<string, Set<string>>();
  for (const { resource, flow } of flows) {
    const mine = new Set<string>();
    for (const step of flow.steps) {
      const owner = ctx.owner.get(step.operationKey)?.name;
      if (owner !== undefined && owner !== resource.name && names.has(owner)) mine.add(owner);
    }
    needs.set(resource.name, mine);
  }
  const out: Flow[] = [];
  const done = new Set<string>();
  let left = [...flows];
  while (left.length) {
    let layer = left.filter((entry) => [...needs.get(entry.resource.name)!].every((name) => done.has(name)));
    // A cycle: what is left goes out in document order.
    if (!layer.length) layer = left;
    for (const entry of layer) out.push(entry.flow);
    for (const entry of layer) done.add(entry.resource.name);
    left = left.filter((entry) => !done.has(entry.resource.name));
  }
  return out;
}

/** The refusal of `admit` as an unplanned reason. Every refusal is the policy's; only the budget has its own word. */
function gateOf(contract: Contract, policy: SafetyPolicy | "stand-in", op: (key: string) => ContractOperation | undefined): Ctx["gate"] {
  if (policy === "stand-in") return () => undefined;
  const memo = new Map<string, Why | undefined>();
  const host = policy.hostAllow[0] ?? "";
  return (key, owned) => {
    const id = `${owned ? "own" : "any"} ${key}`;
    if (memo.has(id)) return memo.get(id);
    const operation = op(key);
    let why: Why | undefined;
    if (!operation) why = { reason: "needs-value", detail: `${key} is not an operation of the contract` };
    else {
      const admission = admit(policy, contract, { method: operation.node.route.method, path: probePath(operation), host }, { owns: () => owned }, { sent: 0, startedMs: 0, lastSentMs: 0 }, 0);
      if (!admission.allow) why = { reason: admission.reason === "budget" ? "budget" : "write-blocked", detail: `${admission.reason}: ${admission.detail}` };
    }
    memo.set(id, why);
    return why;
  };
}

/**
 * Pure and deterministic for a seed. Under a policy every step of every returned flow, teardown
 * included, was admitted by `admit`.
 *
 * `authored` is added to DESIGN 3.6: flows of kind "authored" (`toFlow`) are put first and kept
 * as given. Under a policy an authored flow with a refused step is left out whole, since cutting
 * steps out of it would no longer be the flow its author wrote.
 *
 * `budget.maxRequests` counts the requests of one subject. When the whole plan does not fit, the
 * read-walks and the singles are put in an order drawn from the seed before the cut, so that
 * different seeds reach different operations; a plan that fits is in document order for every seed.
 */
export function planFlows(contract: Contract, graph: FlowGraph, policy: SafetyPolicy | "stand-in", budget: PlanBudget, seed: number, authored: readonly Flow[] = []): FlowPlan {
  const keys = contract.keys();
  const ops = new Map<string, ContractOperation | undefined>();
  const op = (key: string): ContractOperation | undefined => {
    if (!ops.has(key)) ops.set(key, contract.operation(key as OperationKey));
    return ops.get(key);
  };
  const feeds = new Map<string, Map<string, DependencyEdge[]>>();
  for (const edge of graph.edges) {
    const mine = feeds.get(edge.to) ?? new Map<string, DependencyEdge[]>();
    feeds.set(edge.to, mine);
    const pointer = inputPointer(edge.input);
    mine.set(pointer, [...(mine.get(pointer) ?? []), edge]);
  }
  const owner = new Map<string, ResourceDef>();
  for (const resource of graph.resources) {
    for (const key of [resource.list, resource.create, resource.get, resource.update, resource.remove]) if (key !== undefined && !owner.has(key)) owner.set(key, resource);
  }
  const writes = policy === "stand-in" || policy.mode === "sandbox-writes";
  const ctx: Ctx = {
    contract,
    graph,
    writes,
    gate: gateOf(contract, policy, op),
    op,
    feeds,
    unfed: new Map(graph.unfed.map((entry) => [entry.operationKey, new Set(entry.inputs)])),
    owner,
  };
  const why = new Map<string, Why>();

  /* -------------------------------------------------------------- authored */

  const given: Flow[] = [];
  for (const flow of authored) {
    let refused = false;
    let creates = false;
    for (const step of [...flow.steps, ...flow.teardown]) {
      const no = ctx.gate(step.operationKey, creates);
      if (no) {
        refused = true;
        if (!why.has(step.operationKey)) why.set(step.operationKey, { reason: no.reason, detail: `authored flow ${flow.id}: ${no.detail}` });
      }
      if (op(step.operationKey)?.node.kind.value === "create") creates = true;
    }
    if (!refused) given.push(flow);
  }

  /* ----------------------------------------------- read-walks and lifecycles */

  const reachedModes = new Set<string>();
  const reached = new Set<string>();
  const note = (flow: Flow): void => {
    for (const step of [...flow.steps, ...flow.teardown]) {
      reached.add(step.operationKey);
      reachedModes.add(`${step.mode} ${step.operationKey}`);
    }
  };
  for (const flow of given) note(flow);

  const walks: Flow[] = [];
  for (const resource of graph.resources) {
    const flow = readWalk(ctx, resource, budget);
    // A walk that calls nothing new (a sub-collection its parent's walk already listed) is left out.
    if (!flow || flow.steps.every((step) => reachedModes.has(`${step.mode} ${step.operationKey}`))) continue;
    walks.push(flow);
    note(flow);
  }

  const cycles: Array<{ resource: ResourceDef; flow: Flow }> = [];
  if (writes) {
    for (const resource of graph.resources) {
      const flow = lifecycle(ctx, resource);
      if (flow) cycles.push({ resource, flow });
    }
  }
  const lifecycles = layered(ctx, cycles);
  for (const flow of lifecycles) note(flow);

  /* --------------------------------------------------------------- singles */

  const singles: Flow[] = [];
  for (const key of keys) {
    if (reached.has(key)) continue;
    const flow = single(ctx, key);
    if (isWhy(flow)) why.set(key, flow);
    else singles.push(flow);
  }

  /* ---------------------------------------------------------------- budget */

  const all = [...given, ...walks, ...lifecycles, ...singles];
  const fits = all.length <= budget.maxFlows && all.reduce((count, flow) => count + flowRequests(flow), 0) <= budget.maxRequests;
  const ordered = fits ? all : [...given, ...seededShuffle(walks, `${seed}:read-walk`), ...lifecycles, ...seededShuffle(singles, `${seed}:single`)];
  const flows: Flow[] = [];
  let requests = 0;
  for (const flow of ordered) {
    const cost = flowRequests(flow);
    if (flows.length >= budget.maxFlows || requests + cost > budget.maxRequests) break;
    flows.push(flow);
    requests += cost;
  }

  const planned = new Set<string>();
  for (const flow of flows) for (const step of [...flow.steps, ...flow.teardown]) planned.add(step.operationKey);
  for (const flow of singles) note(flow);
  const unplanned: Unplanned[] = [];
  for (const key of keys) {
    if (planned.has(key)) continue;
    // In a flow that was built and then cut by the budget.
    const cut = reached.has(key);
    const reason: Why = cut
      ? { reason: "budget", detail: `the plan ends at ${budget.maxRequests} requests and ${budget.maxFlows} flows before ${key}` }
      : (why.get(key) ?? { reason: "needs-value", detail: `${key}: no flow reaches it` });
    unplanned.push({ operationKey: key, reason: reason.reason, detail: reason.detail });
  }
  return { flows, unplanned };
}
