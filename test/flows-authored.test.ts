import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { capturePath, parseAuthoredFlows, resolveOperation, toFlow } from "../src/flows/authored.js";

/**
 * The authored-flow reader: the scenario YAML of src/scenario.ts read against a contract.
 * Faults are lines in `problems`, never a throw.
 */
const contract = openContract("examples/harbor/openapi.yaml");
const SCENARIOS = "examples/harbor/scenarios";
const parse = (text: string) => parseAuthoredFlows(text, contract);
const one = (steps: string): string => `scenarios:\n  - name: probe\n    steps:\n${steps}`;

describe("parseAuthoredFlows on the Harbor scenarios", () => {
  const files = readdirSync(SCENARIOS).filter((name) => /\.(ya?ml|json)$/.test(name));

  it("finds scenario files to read", () => {
    expect(files).toContain("harbor.yaml");
  });

  it.each(files)("%s parses with 0 problems and every scenario becomes a flow", (file) => {
    const parsed = parse(readFileSync(join(SCENARIOS, file), "utf8"));
    expect(parsed.problems).toEqual([]);
    expect(parsed.flows.length).toBeGreaterThan(0);
    for (const authored of parsed.flows) {
      const flow = toFlow(authored, contract);
      expect(flow.kind).toBe("authored");
      expect(flow.id).toBe(authored.id ?? authored.name);
      expect(flow.steps.map((step) => step.operationKey)).toEqual(authored.steps.map((step) => resolveOperation(contract, step.operation)));
      expect(flow.teardown).toEqual([]);
    }
  });

  it("keeps the 13 scenarios of harbor.yaml in file order", () => {
    const parsed = parse(readFileSync(join(SCENARIOS, "harbor.yaml"), "utf8"));
    expect(parsed.flows.map((flow) => flow.id)).toEqual([
      "health", "unauthorized-list", "create-customer", "get-customer", "update-customer-phone", "create-order", "get-order",
      "list-orders-page-1", "list-orders-page-2", "add-line-item", "create-shipment", "filter-paid-orders", "missing-customer",
    ]);
  });

  it("turns captures, authored values, expectations and auth: false into steps", () => {
    const flows = new Map(parse(readFileSync(join(SCENARIOS, "harbor.yaml"), "utf8")).flows.map((flow) => [flow.id, toFlow(flow, contract)]));
    expect(flows.get("list-orders-page-2")).toEqual({
      id: "list-orders-page-2",
      kind: "authored",
      steps: [
        { operationKey: "GET /v1/orders", gen: "required", mode: "call", bind: {}, input: { query: { limit: 2 } }, expect: [] },
        { operationKey: "GET /v1/orders", gen: "required", mode: "call", bind: { "/query/cursor": { step: 0, value: { from: "body", path: ["next_cursor"] } } }, input: { query: { limit: 2, cursor: "$cursor" } }, expect: [] },
      ],
      writes: "none",
      teardown: [],
    });
    expect(flows.get("missing-customer")!.steps).toEqual([
      { operationKey: "GET /v1/customers/{id}", gen: "required", mode: "call", bind: {}, input: { path: { id: "cus_missing" } }, expect: [{ kind: "status", status: 404 }] },
    ]);
    expect(flows.get("update-customer-phone")).toMatchObject({ writes: "mutates", steps: [{ input: { path: { id: "cus_2" }, body: { phone: null } } }] });
    expect(flows.get("create-order")!.writes).toBe("creates");
    expect(flows.get("health")!.steps[0]!.auth).toBe(false);
    expect(flows.get("unauthorized-list")!.steps[0]!.auth).toBe(false);
    expect(flows.get("get-customer")!.steps[0]).not.toHaveProperty("auth");
  });
});

describe("parseAuthoredFlows and toFlow on a chain", () => {
  const parsed = parse(readFileSync("test/fixtures/flows/harbor-chain.yaml", "utf8"));

  it("accepts an operationId and an OperationKey in any method case", () => {
    expect(parsed.problems).toEqual([]);
    expect(toFlow(parsed.flows[0]!, contract).steps.map((step) => step.operationKey)).toEqual(["POST /v1/customers", "POST /v1/orders", "GET /v1/orders/{id}"]);
  });

  it("binds each use of a capture to the step that made it, and keeps step order", () => {
    const flow = toFlow(parsed.flows[0]!, contract);
    expect(flow.writes).toBe("creates");
    expect(flow.steps[1]).toEqual({
      operationKey: "POST /v1/orders", gen: "required", mode: "call",
      bind: { "/body/customer_id": { step: 0, value: { from: "body", path: ["id"] } } },
      input: { body: { customer_id: "$customer_id", status: "paid" } },
      expect: [{ kind: "status", status: 201 }],
    });
    expect(flow.steps[2]!.bind).toEqual({ "/path/id": { step: 1, value: { from: "body", path: ["id"] } } });
  });

  it("reads a row field captured from a list as the first row, and walkPages as an iterate step", () => {
    const flow = toFlow(parsed.flows[1]!, contract);
    expect(flow.steps[2]).toEqual({
      operationKey: "GET /v1/orders/{id}/items", gen: "required", mode: "iterate",
      bind: { "/path/id": { step: 0, value: { from: "list-item", itemsPath: ["data"], field: ["id"] } } },
      input: { path: { id: "$first" } },
      expect: [],
      pages: 3,
    });
    expect(flow.steps[1]!.bind).toEqual({ "/query/cursor": { step: 0, value: { from: "body", path: ["next_cursor"] } } });
  });
});

describe("parseAuthoredFlows problems", () => {
  it("reports an unknown operation as a line and leaves that scenario out, without throwing", () => {
    const parsed = parse(`scenarios:
  - name: good
    steps:
      - operation: getHealth
  - name: bad
    steps:
      - id: nope
        operation: deleteEverything
`);
    expect(parsed.problems).toEqual(["scenario bad step nope: unknown operation deleteEverything"]);
    expect(parsed.flows.map((flow) => flow.name)).toEqual(["good"]);
  });

  it("reports a capture no earlier step made, and keeps the scenario with the text as written", () => {
    const parsed = parse(one(`      - operation: getCustomer
        args: { id: $customer_id }
      - operation: createOrder
        body: { customer_id: cus_1, notes: [{ ref: $order }], total: "$5.00" }
        capture: { customer_id: $.customer_id }
`));
    expect(parsed.problems).toEqual([
      "scenario probe step 1: unknown capture $customer_id at /path/id (no earlier step of this scenario captures it)",
      "scenario probe step 2: unknown capture $order at /body/notes/0/ref (no earlier step of this scenario captures it)",
    ]);
    const flow = toFlow(parsed.flows[0]!, contract);
    expect(flow.steps[0]).toMatchObject({ bind: {}, input: { path: { id: "$customer_id" } } });
  });

  it("reports an argument the operation does not declare and an unknown key", () => {
    const parsed = parse(one(`      - operation: getCustomer
        args: { id: cus_1, verbose: true }
        expects: { status: 200 }
`));
    expect(parsed.problems).toEqual([
      "scenario probe step 1: unknown key expects",
      "scenario probe step 1: GET /v1/customers/{id} declares no parameter named verbose",
    ]);
    expect(parsed.flows).toHaveLength(1);
  });

  it("reports a file that does not parse, a missing scenarios array, a missing name and duplicate ids", () => {
    expect(parse("scenarios: [").problems).toHaveLength(1);
    expect(parse("scenarios: [").problems[0]).toMatch(/^the scenario file does not parse: /);
    expect(parse("{ not json").problems[0]).toMatch(/^the scenario file does not parse: /);
    expect(parse("name: x\n")).toEqual({ flows: [], problems: ["the scenario file needs a scenarios array"] });
    expect(parse("").problems).toEqual(["the scenario file needs a scenarios array"]);
    const parsed = parse(`scenarios:
  - steps: []
  - { id: a, name: first, steps: [{ operation: getHealth }] }
  - { id: a, name: second, steps: [{ operation: getHealth }] }
  - { name: third, steps: [{ id: s, operation: getHealth }, { id: s, operation: getHealth }] }
  - { name: fourth }
  - { name: fifth, steps: [{ operation: getHealth, walkPages: 0 }, { args: [] }] }
`);
    expect(parsed.problems).toEqual([
      "scenario 1: every scenario needs a nonempty name",
      "scenario second: duplicate scenario id a",
      "scenario third: duplicate step id s",
      "scenario fourth: needs a steps array",
      "scenario fifth step 1: walkPages must be a whole number above 0",
      "scenario fifth step 2: needs an operation (an operationId or \"METHOD /path\")",
    ]);
    expect(parsed.flows.map((flow) => flow.name)).toEqual(["first"]);
  });

  it("reads the JSON form of the same file", () => {
    const parsed = parse(JSON.stringify({ scenarios: [{ name: "json", steps: [{ operation: "GET /v1/health" }] }] }));
    expect(parsed).toEqual({ flows: [{ name: "json", steps: [{ operation: "GET /v1/health" }] }], problems: [] });
  });
});

describe("toFlow and helpers", () => {
  it("throws for a hand-built flow that names an operation the contract does not have", () => {
    expect(() => toFlow({ name: "hand", steps: [{ operation: "nope" }] }, contract)).toThrow(/authored flow hand: step 1 names an operation the contract does not have: nope/);
  });

  it("marks a scenario-level auth: false on every step and ranks deletes above creates", () => {
    const location = openContract("test/fixtures/flows/location.yaml");
    const flow = toFlow({ name: "w", auth: false, steps: [{ operation: "createWidget" }, { operation: "deleteWidget", args: { widget_id: "w1" } }] }, location);
    expect(flow.writes).toBe("deletes");
    expect(flow.steps.map((step) => step.auth)).toEqual([false, false]);
  });

  it("reads capture paths as value paths", () => {
    expect(capturePath("$.id")).toEqual(["id"]);
    expect(capturePath("$.data.0.id")).toEqual(["data", 0, "id"]);
    expect(capturePath("$")).toEqual([]);
  });
});

describe("one reader of the scenario format, with and without a spec", () => {
  it("readScenarioFile reads the shape alone, keeps the file's name and token, and marks what left a scenario out as fatal", async () => {
    const { readScenarioFile } = await import("../src/flows/authored.js");
    const ok = readScenarioFile("name: demo\ntoken: tok_1\nscenarios:\n  - name: a\n    steps:\n      - operation: anythingAtAll\n");
    expect(ok).toMatchObject({ name: "demo", token: "tok_1", problems: [], fatal: [] });
    expect(ok.flows.map((flow) => flow.steps[0]!.operation)).toEqual(["anythingAtAll"]);
    const bad = readScenarioFile("scenarios:\n  - steps: []\n  - name: b\n    steps: nope\n  - name: c\n    id: x\n    steps: []\n  - name: d\n    id: x\n    steps: []\n");
    expect(bad.flows.map((flow) => flow.name)).toEqual(["c"]);
    expect(bad.fatal).toEqual(["scenario 1: every scenario needs a nonempty name", "scenario b: needs a steps array", "scenario d: duplicate scenario id x"]);
  });

  it("parseScenarioDoc (audit, diff) is the same reader and throws the first fatal problem", async () => {
    const { parseScenarioDoc } = await import("../src/scenario.js");
    expect(parseScenarioDoc("token: t\nscenarios:\n  - name: a\n    steps: []\n")).toEqual({ token: "t", scenarios: [{ name: "a", steps: [] }] });
    expect(() => parseScenarioDoc("scenarios:\n  - steps: []\n")).toThrow(/every scenario needs a nonempty name/);
    expect(() => parseScenarioDoc("scenarios:\n  - name: a\n    id: x\n    steps: []\n  - name: b\n    id: x\n    steps: []\n")).toThrow(/duplicate scenario id x/);
    expect(() => parseScenarioDoc("nothing: here\n")).toThrow(/scenarios array/);
  });
});
