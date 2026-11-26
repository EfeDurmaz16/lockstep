import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { generateCall } from "../cases/values.js";
import type { Contract } from "../contract/types.js";
import { PAGES_PER_LIST } from "../engine/plan.js";
import { resolveOperation } from "../flows/authored.js";
import { buildFlowGraph } from "../flows/graph.js";
import { planFlows } from "../flows/plan.js";
import type { AuthoredFlow, AuthoredStep, Flow, FlowStep, ValueRef } from "../flows/types.js";
import type { OperationKey } from "../match/key.js";
import { contractOfApi } from "../serve.js";
import { isRecord } from "../source/json.js";
import { stringifyYaml } from "../source/yaml.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { loadProjectApi, userOut } from "./shared.js";

const KINDS: ReadonlyArray<Flow["kind"]> = ["read-walk", "lifecycle", "single"];

/** What `lockstep propose` writes: the scenarios, and what a person has to look at before running them. */
export interface Proposal {
  scenarios: AuthoredFlow[];
  /** One line per value the planner could not write. */
  needsHuman: string[];
  /** Scenario names that send a DELETE. */
  deletes: string[];
  /** Operations the planner could put in no flow, each with its reason. A person writes these scenarios by hand. */
  unplanned: string[];
  operations: { covered: number; total: number };
  kinds: Record<string, number>;
}

/** "$.data.0.id": where an earlier answer holds the value, as the scenario format writes a capture. Undefined for a header. */
function capturePathOf(ref: ValueRef): string | undefined {
  if (ref.from === "header") return undefined;
  const parts = ref.from === "body" ? ref.path : [...ref.itemsPath, 0, ...ref.field];
  return parts.length ? `$.${parts.join(".")}` : "$";
}

/** Writes `value` at a CaseInput pointer ("/path/id", "/body/customer_id") of an authored step. */
function writeAt(step: AuthoredStep, pointer: string, value: unknown): void {
  const [where, ...rest] = pointer.split("/").slice(1).map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
  if (where === "body") {
    if (rest.length === 0) {
      step.body = value;
      return;
    }
    const root: Record<string, unknown> = isRecord(step.body) ? step.body : {};
    let at = root;
    for (const key of rest.slice(0, -1)) {
      const next = at[key];
      at[key] = isRecord(next) ? next : {};
      at = at[key] as Record<string, unknown>;
    }
    at[rest.at(-1)!] = value;
    step.body = root;
    return;
  }
  const name = rest[0];
  if (name === undefined) return;
  if (where === "path") step.args = { ...step.args, [name]: value };
  else if (where === "query") step.query = { ...step.query, [name]: value };
  else if (where === "headers") step.headers = { ...step.headers, [name]: String(value) };
  else if (where === "cookies") step.cookies = { ...step.cookies, [name]: value };
}

function scenarioOf(flow: Flow, contract: Contract, seed: number, needsHuman: string[]): AuthoredFlow {
  // The planned teardown is the delete and a read that must find nothing. The delete is written; the
  // read is not, because the scenario format has no way to say "the record is gone" but a status.
  const planned: FlowStep[] = [...flow.steps, ...flow.teardown.filter((step) => contract.operation(step.operationKey as OperationKey)?.node.route.method.toUpperCase() === "DELETE")];
  const name = flow.id.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
  const steps: AuthoredStep[] = [];
  const captureNames = new Map<string, string>();
  const used = new Set<string>();
  planned.forEach((step, at) => {
    const operation = contract.operation(step.operationKey as OperationKey)!;
    const id = operation.node.operationId?.value;
    const out: AuthoredStep = { id: `step-${at + 1}`, operation: id !== undefined && resolveOperation(contract, id) === operation.key ? id : operation.key };
    const made = generateCall(operation, step.gen, seed);
    if (made.ok) {
      const { path, query, headers, cookies, body } = made.value;
      if (Object.keys(path).length) out.args = { ...path };
      if (Object.keys(query).length) out.query = { ...query };
      if (Object.keys(headers).length) out.headers = { ...headers };
      if (Object.keys(cookies).length) out.cookies = { ...cookies };
      if (body !== undefined) out.body = structuredClone(body);
    } else {
      needsHuman.push(`${name} ${out.id}: ${operation.key} has no input the spec accepts at ${made.pointer} (${made.reason}); write the values by hand`);
    }
    for (const [pointer, bind] of Object.entries(step.bind)) {
      const source = steps[bind.step];
      const from = capturePathOf(bind.value);
      if (!source || from === undefined) {
        needsHuman.push(`${name} ${out.id}: ${pointer} comes from ${bind.value.from === "header" ? `the ${bind.value.name} header` : "an answer"} of step ${bind.step + 1}, which a scenario cannot capture; write the value by hand`);
        continue;
      }
      const key = `${bind.step} ${from}`;
      let capture = captureNames.get(key);
      if (capture === undefined) {
        const base = (pointer.split("/").at(-1) ?? "value").replace(/\W+/g, "_").replace(/^(\d)/, "_$1") || "value";
        capture = base;
        for (let n = 2; used.has(capture); n += 1) capture = `${base}_${n}`;
        used.add(capture);
        captureNames.set(key, capture);
        source.capture = { ...source.capture, [capture]: from };
      }
      writeAt(out, pointer, `$${capture}`);
    }
    if (step.pages !== undefined) out.walkPages = step.pages;
    if (step.auth === false) out.auth = false;
    const status = step.expect.find((expectation) => expectation.kind === "status");
    if (status?.kind === "status") out.expect = { status: status.status };
    steps.push(out);
  });
  return { id: name, name, description: `${flow.kind}${flow.writes === "none" ? ", reads only" : `, ${flow.writes}`}.`, steps };
}

/**
 * The planned flows of a contract (buildFlowGraph and planFlows, as `check` plans them on the
 * stand-in) as scenarios in the authored format. `limit` scenarios at most, taken in turn from
 * read-walks, lifecycles and single calls so a large API does not get `limit` list reads.
 */
export function proposeFlows(contract: Contract, limit = 20, seed = 1): Proposal {
  const plan = planFlows(contract, buildFlowGraph(contract), "stand-in", { maxRequests: Number.MAX_SAFE_INTEGER, maxFlows: Number.MAX_SAFE_INTEGER, pagesPerList: PAGES_PER_LIST }, seed);
  const queues = KINDS.map((kind) => plan.flows.filter((flow) => flow.kind === kind));
  const picked: Flow[] = [];
  while (picked.length < limit && queues.some((queue) => queue.length > 0)) {
    for (const queue of queues) {
      const next = queue.shift();
      if (next && picked.length < limit) picked.push(next);
    }
  }
  const needsHuman: string[] = [];
  const scenarios = picked.map((flow) => scenarioOf(flow, contract, seed, needsHuman));
  const covered = new Set(picked.flatMap((flow) => [...flow.steps, ...flow.teardown].map((step) => step.operationKey)));
  const kinds: Record<string, number> = {};
  for (const flow of picked) kinds[flow.kind] = (kinds[flow.kind] ?? 0) + 1;
  return {
    scenarios,
    needsHuman,
    deletes: picked.filter((flow) => flow.writes === "deletes").map((flow) => scenarios[picked.indexOf(flow)]!.name),
    unplanned: plan.unplanned.map((row) => row.detail),
    operations: { covered: covered.size, total: contract.keys().length },
    kinds,
  };
}

/** The file `lockstep propose` writes. `check --scenarios` and `audit` read it back (parseAuthoredFlows). */
export function proposedYaml(name: string, proposal: Proposal): string {
  return stringifyYaml({ name, scenarios: proposal.scenarios });
}

export async function run({ argv }: CommandContext): Promise<void> {
  const ir = loadProjectApi(argv);
  const limitRaw = arg("--limit", argv);
  const limit = limitRaw ? Number(limitRaw) : 20;
  const out = userOut(arg("--out", argv) ?? "scenarios/proposed.yaml");
  const proposal = proposeFlows(contractOfApi(ir), limit);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, proposedYaml(ir.name, proposal));
  process.stdout.write(`proposed ${proposal.scenarios.length} scenarios\n`);
  process.stdout.write(`operations ${proposal.operations.covered}/${proposal.operations.total}\n`);
  process.stdout.write(`${Object.entries(proposal.kinds).map(([kind, count]) => `${kind} ${count}`).join(", ")}\n`);
  process.stdout.write(`needs human ${proposal.needsHuman.length}, with a delete ${proposal.deletes.length}\n`);
  for (const line of proposal.needsHuman) process.stdout.write(`- ${line}\n`);
  if (proposal.unplanned.length) process.stdout.write(`not proposed ${proposal.unplanned.length}: no scenario could be planned for these operations; write one by hand\n`);
  for (const line of proposal.unplanned) process.stdout.write(`- ${line}\n`);
  process.stdout.write(`wrote ${out}\n`);
  if (proposal.needsHuman.length) process.stdout.write("Write the values named above before running those scenarios.\n");
  process.stdout.write("Review delete steps. Do not run them on a shared sandbox without a human.\n");
}
