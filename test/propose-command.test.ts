// `lockstep propose`: the planned flows (buildFlowGraph and planFlows) written as scenario YAML in the
// authored-flow format, read back by parseAuthoredFlows and run by check --scenarios (planCheck and
// runCheck in process, on the stand-in, real sockets).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { proposeFlows, proposedYaml, run } from "../src/commands/propose.js";
import { openContract } from "../src/contract/doc.js";
import { planCheck } from "../src/engine/plan.js";
import { runCheck } from "../src/engine/run.js";
import { parseAuthoredFlows, toFlow } from "../src/flows/authored.js";
import { buildFlowGraph } from "../src/flows/graph.js";
import { planFlows } from "../src/flows/plan.js";
import type { OperationKey } from "../src/match/key.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/context.js";
import { parseYaml } from "../src/source/yaml.js";
import { exitCodeOf } from "../src/verdict/verdict.js";
import { tempDir } from "./fixtures/targets/harness.js";

const HARBOR = join(process.cwd(), "examples/harbor/openapi.yaml");
const DEPOT = join(process.cwd(), "test/fixtures/standin/depot.yaml");
const harbor = openContract(HARBOR);
const depot = openContract(DEPOT);

describe("proposeFlows", () => {
  it("writes every planned Harbor flow as a scenario that parses with no problem", () => {
    const proposal = proposeFlows(harbor, 100);
    const planned = planFlows(harbor, buildFlowGraph(harbor), "stand-in", { maxRequests: Number.MAX_SAFE_INTEGER, maxFlows: Number.MAX_SAFE_INTEGER, pagesPerList: 3 }, 1);
    expect(proposal.scenarios).toHaveLength(planned.flows.length);
    expect(proposal.kinds).toEqual({ "read-walk": 2, lifecycle: 4, single: 1 });
    expect(proposal.operations).toEqual({ covered: 12, total: 12 });
    expect(proposal.needsHuman).toEqual([]);
    expect(proposal.deletes).toEqual([]);
    expect(proposal.unplanned).toEqual([]);

    const parsed = parseAuthoredFlows(proposedYaml("Harbor", proposal), harbor);
    expect(parsed.problems).toEqual([]);
    expect(parsed.flows.map((flow) => flow.name)).toEqual(proposal.scenarios.map((scenario) => scenario.name));
    expect(new Set(parsed.flows.map((flow) => flow.name)).size).toBe(parsed.flows.length);
  });

  it("keeps the order of the planned steps and binds what the plan binds, by a capture of the same value", () => {
    const planned = planFlows(harbor, buildFlowGraph(harbor), "stand-in", { maxRequests: Number.MAX_SAFE_INTEGER, maxFlows: Number.MAX_SAFE_INTEGER, pagesPerList: 3 }, 1);
    const parsed = parseAuthoredFlows(proposedYaml("Harbor", proposeFlows(harbor, 100)), harbor);
    const byName = new Map(parsed.flows.map((flow) => [flow.name, toFlow(flow, harbor)]));
    for (const flow of planned.flows) {
      const name = flow.id.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
      const back = byName.get(name)!;
      expect(back.steps.map((step) => step.operationKey), name).toEqual(flow.steps.map((step) => step.operationKey));
      back.steps.forEach((step, at) => {
        const want = flow.steps[at]!;
        expect(Object.keys(step.bind).sort(), `${name} step ${at + 1}`).toEqual(Object.keys(want.bind).sort());
        for (const [pointer, bind] of Object.entries(want.bind)) {
          expect(step.bind[pointer]!.step, `${name} step ${at + 1} ${pointer}`).toBe(bind.step);
          // A list-item reference is written with the row index, which reads the same value.
          const path = bind.value.from === "body" ? bind.value.path : bind.value.from === "list-item" ? [...bind.value.itemsPath, 0, ...bind.value.field] : undefined;
          expect(step.bind[pointer]!.value, `${name} step ${at + 1} ${pointer}`).toEqual({ from: "body", path });
        }
        expect(step.pages).toBe(want.pages);
      });
    }
    const order = byName.get("lifecycle-orders")!;
    expect(order.steps.map((step) => step.operationKey).slice(0, 2)).toEqual(["GET /v1/customers", "POST /v1/orders"]);
    expect(order.steps[1]!.bind["/body/customer_id"]).toEqual({ step: 0, value: { from: "body", path: [0, "id"] } });
  });

  it("writes concrete values a person can edit: the body the spec requires, with the captured id in its place", () => {
    const doc = parseYaml(proposedYaml("Harbor", proposeFlows(harbor, 100))) as { name: string; scenarios: Array<{ name: string; steps: Array<{ operation: string; body?: Record<string, unknown>; args?: Record<string, unknown>; capture?: Record<string, string> }> }> };
    expect(doc.name).toBe("Harbor");
    const order = doc.scenarios.find((scenario) => scenario.name === "lifecycle-orders")!;
    expect(order.steps[0]).toMatchObject({ operation: "listCustomers", capture: { customer_id: "$.0.id" } });
    expect(order.steps[1]!.operation).toBe("createOrder");
    expect(order.steps[1]!.body).toMatchObject({ customer_id: "$customer_id" });
    // NewOrder requires customer_id only; NewCustomer requires email and name, and both are written.
    expect(order.steps[1]!.body).toEqual({ customer_id: "$customer_id" });
    const customer = doc.scenarios.find((scenario) => scenario.name === "lifecycle-customers")!.steps.find((step) => step.operation === "createCustomer")!;
    expect(Object.keys(customer.body!).sort()).toEqual(["email", "name"]);
    expect(harbor.operation("POST /v1/customers" as OperationKey)!.body!.media[0]!.schema!.validate(customer.body, "request")).toEqual([]);
    const get = order.steps.find((step) => step.operation === "getOrder")!;
    expect(get.args).toEqual({ id: "$id" });
  });

  it("names the operations it could plan no scenario for, with the reason", () => {
    // Emails can be created and listed, but no answer of this spec is typed to hold an email id.
    const resend = openContract(join(process.cwd(), "test/fixtures/formats/resend-trimmed.yaml"));
    const proposal = proposeFlows(resend, 20);
    expect(proposal.operations).toEqual({ covered: 2, total: 4 });
    expect(proposal.unplanned).toEqual([
      "GET /emails/{email_id}: no call returns a value for /path/email_id and the document gives no example",
      "PATCH /emails/{email_id}: no call returns a value for /path/email_id and the document gives no example",
    ]);
    expect(parseAuthoredFlows(proposedYaml("Resend", proposal), resend).problems).toEqual([]);
  });

  it("takes scenarios in turn from read-walks, lifecycles and singles under a limit", () => {
    const proposal = proposeFlows(harbor, 3);
    expect(proposal.scenarios).toHaveLength(3);
    expect(proposal.kinds).toEqual({ "read-walk": 1, lifecycle: 1, single: 1 });
    expect(proposeFlows(harbor, 0).scenarios).toEqual([]);
    expect(proposedYaml("Harbor", proposeFlows(harbor, 3))).toBe(proposedYaml("Harbor", proposeFlows(harbor, 3)));
  });

  it("writes the planned delete as a step and names the scenarios that hold one", () => {
    const proposal = proposeFlows(depot, 100);
    expect(proposal.deletes.length).toBeGreaterThan(0);
    const parsed = parseAuthoredFlows(proposedYaml("Depot", proposal), depot);
    expect(parsed.problems).toEqual([]);
    for (const name of proposal.deletes) {
      const flow = toFlow(parsed.flows.find((entry) => entry.name === name)!, depot);
      expect(flow.steps.some((step) => step.operationKey.startsWith("DELETE ")), name).toBe(true);
      expect(flow.writes).toBe("deletes");
    }
  });
});

describe("lockstep propose, then check --scenarios", () => {
  let temp: ReturnType<typeof tempDir>;
  let runtime: RuntimeContext;
  let out = "";
  beforeEach(() => {
    temp = tempDir("propose");
    runtime = createRuntimeContext({ cwd: temp.dir, processEnv: {}, cacheDir: join(temp.dir, "cache") });
    out = "";
    vi.spyOn(process, "cwd").mockReturnValue(temp.dir);
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
      out += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      return true;
    }) as typeof process.stdout.write);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await runtime.workspace.dispose();
    temp.remove();
  });

  it("writes the file, says what it holds, and the file runs: every scenario of Harbor passes on the stand-in", async () => {
    await run({ command: "propose", argv: [HARBOR, "--out", "scenarios/proposed.yaml"], stdout: process.stdout, stderr: process.stderr, runtime });
    const file = join(temp.dir, "scenarios/proposed.yaml");
    expect(existsSync(file)).toBe(true);
    expect(out).toContain("proposed 7 scenarios\n");
    expect(out).toContain("operations 12/12\n");
    expect(out).toContain("read-walk 2, lifecycle 4, single 1\n");
    expect(out).toContain(`wrote ${file}\n`);
    expect(out).toContain("Review delete steps.");
    expect(parseAuthoredFlows(readFileSync(file, "utf8"), harbor).problems).toEqual([]);

    const options = { spec: HARBOR, cwd: temp.dir, scenarios: file, subjects: ["control"], tool: "check" as const };
    const plan = await planCheck(options, runtime);
    if ("cannotJudge" in plan) throw new Error(plan.cannotJudge);
    expect(plan.flows.flows.map((flow) => flow.kind)).toEqual(Array.from({ length: 7 }, () => "authored"));
    const verdict = await runCheck(plan, options, runtime);
    expect(verdict.result, JSON.stringify(verdict.findings.map((finding) => finding.claim))).toBe("pass");
    expect(exitCodeOf(verdict)).toBe(0);
    expect(verdict.gating).toEqual([]);
    expect(verdict.operations.filter((row) => row.status === "proven").map((row) => row.operation).sort()).toEqual([...harbor.keys()].sort());
  }, 120_000);

  it("--limit caps the scenarios, and a person's edit of the file is what runs", async () => {
    await run({ command: "propose", argv: [HARBOR, "--out", "few.yaml", "--limit", "2"], stdout: process.stdout, stderr: process.stderr, runtime });
    const file = join(temp.dir, "few.yaml");
    const parsed = parseAuthoredFlows(readFileSync(file, "utf8"), harbor);
    expect(parsed.problems).toEqual([]);
    expect(parsed.flows).toHaveLength(2);
    expect(out).toContain("proposed 2 scenarios\n");
    writeFileSync(file, readFileSync(file, "utf8").replace(/operation: createCustomer/, "operation: deleteEverything"));
    expect(parseAuthoredFlows(readFileSync(file, "utf8"), harbor).problems.join("\n")).toMatch(/unknown operation deleteEverything/);
  });
});
