import { describe, expect, it } from "vitest";
import type { Contract } from "../src/contract/types.js";
import { buildCoverage, everyOperationProven } from "../src/verdict/coverage.js";
import { contract, ERROR_PATH, finding, KEYS, notProvable, plan, PROVEN, ran, SIX, stages } from "./fixtures/verdict/support.js";

const OP = "GET /orders";
const FAILED = { findings: [finding()], stages: stages("pass", { body: "fail" }), proven: false, errorPathOnly: false };
const QUARANTINED = { findings: [finding({ blame: "input", confidence: "certain", severity: "info" })], stages: stages("pass", { body: "fail" }), proven: false, errorPathOnly: false };

function cell(coverage: ReturnType<typeof buildCoverage>, subject: string, operation = OP) {
  const found = coverage.cells.find((row) => row.subject === subject && row.operationKey === operation);
  if (!found) throw new Error(`no cell ${subject} ${operation}`);
  return found;
}

describe("coverage cells", () => {
  it("has a state for every way a pair can end", () => {
    const coverage = buildCoverage(plan(["ts", "python", "go", "cli", "mcp", "docs", "control"]), [
      ran("ts", OP, PROVEN),
      ran("python", OP, ERROR_PATH),
      notProvable("go", OP, "toolchain-missing", "go not found"),
      notProvable("cli", OP, "no-binding", "no command"),
      ran("mcp", OP, FAILED),
      ran("control", OP, QUARANTINED),
    ]);
    expect(cell(coverage, "ts")).toMatchObject({ state: "proven", cases: 1, proven: 1, judged: true });
    expect(cell(coverage, "python")).toMatchObject({ state: "error-path-only", proven: 0, judged: true });
    expect(cell(coverage, "go")).toMatchObject({ state: "not-provable", reason: "toolchain-missing", detail: "go not found", judged: false });
    expect(cell(coverage, "cli")).toMatchObject({ state: "not-implemented", reason: "no-binding", judged: false });
    expect(cell(coverage, "mcp")).toMatchObject({ state: "failed", judged: true });
    expect(cell(coverage, "mcp").stages.body).toBe("fail");
    expect(cell(coverage, "docs")).toMatchObject({ state: "not-run", cases: 0, judged: false });
    // Judged, not proven, and only the engine's own input is blamed: unproven, never "failed".
    const control = cell(coverage, "control");
    expect(control.state).toBe("not-provable");
    expect(control.reason).toBeUndefined();
    expect(control.detail).toContain("stage body");
  });

  it("is proven with one proven call among others, and counts the proven calls", () => {
    const coverage = buildCoverage(plan(["ts"]), [ran("ts", OP, PROVEN), ran("ts", OP, ERROR_PATH), ran("ts", OP, PROVEN), ran("ts", OP, FAILED)]);
    expect(cell(coverage, "ts")).toMatchObject({ state: "proven", cases: 4, proven: 2 });
  });

  it("is error-path-only only when every judged call ended in a declared error", () => {
    const only = buildCoverage(plan(["ts"]), [ran("ts", OP, ERROR_PATH), ran("ts", OP, ERROR_PATH)]);
    expect(cell(only, "ts").state).toBe("error-path-only");
    const mixed = buildCoverage(plan(["ts"]), [ran("ts", OP, ERROR_PATH), ran("ts", OP, { ...PROVEN, proven: false })]);
    expect(cell(mixed, "ts").state).toBe("not-provable");
  });

  it("a call that ran and was not judged is not proven and not judged", () => {
    const coverage = buildCoverage(plan(["ts"]), [ran("ts", OP)]);
    expect(cell(coverage, "ts")).toMatchObject({ state: "not-provable", judged: false, cases: 1 });
  });

  it("takes the reason of an operation with no call from the plan", () => {
    const coverage = buildCoverage(
      plan(["ts"], {
        cases: { schema: "lockstep.cases/v1", contract: contract.digest, cases: [], skipped: [{ operationKey: "POST /orders", reason: "no contract-valid input: #/x (reason)" }] },
        flows: { flows: [], unplanned: [{ operationKey: "GET /orders/{id}", reason: "needs-value", detail: "/path/id" }] },
      }),
      [],
    );
    expect(cell(coverage, "ts", "POST /orders")).toMatchObject({ state: "not-provable", reason: "no-input" });
    expect(cell(coverage, "ts", "GET /orders/{id}")).toMatchObject({ state: "not-provable", reason: "needs-value", detail: "/path/id" });
    expect(cell(coverage, "ts", OP).state).toBe("not-run");
  });

  it("counts a docs fence for the operation its first request routes to", () => {
    const fence = ran("docs", "README.md:70", PROVEN);
    if (fence.result.kind !== "ran") throw new Error("unreachable");
    fence.result.records = [{ exchange: { request: { method: "GET", path: "/v1/orders/ord_1" } } } as never];
    const coverage = buildCoverage(plan(["docs"]), [fence, ran("docs", "README.md:90", PROVEN)]);
    expect(cell(coverage, "docs", "GET /orders/{id}").state).toBe("proven");
    expect(coverage.cells.filter((row) => row.state === "proven")).toHaveLength(1);
  });
});

describe("operation rows", () => {
  const allProven = (subjects: readonly string[], times = 1) => KEYS.flatMap((key) => subjects.flatMap((id) => Array.from({ length: times }, () => ran(id, key, PROVEN))));

  it("names every subject of the run on every row, with status and judged", () => {
    const coverage = buildCoverage(plan(), allProven(["ts"]));
    expect(coverage.operations).toHaveLength(KEYS.length);
    for (const row of coverage.operations) {
      expect(row.subjects.map((entry) => entry.subject)).toEqual([...SIX]);
      for (const entry of row.subjects) expect(entry).toMatchObject({ status: entry.subject === "ts" ? "proven" : "not-run", judged: entry.subject === "ts" });
    }
    expect(coverage.operations[0]).toMatchObject({ operation: "GET /orders", operationId: "listOrders" });
  });

  it("is proven only when every subject is proven", () => {
    const coverage = buildCoverage(plan(), allProven(SIX, 2));
    expect(coverage.operations.every((row) => row.status === "proven" && row.provability === 1)).toBe(true);
    expect(coverage.summary).toMatchObject({ operations: 6, proven: 6, partial: 0, failed: 0, notProvable: 0, omitted: 0, provabilityIndex: 1 });
    expect(everyOperationProven(coverage.operations)).toBe(true);
  });

  it("five subjects proven and Go absent: no operation says proven", () => {
    const five = SIX.filter((id) => id !== "go");
    const coverage = buildCoverage(plan(), [...allProven(five, 2), ...KEYS.map((key) => notProvable("go", key, "toolchain-missing", "go not found"))]);
    expect(coverage.operations.map((row) => row.status)).toEqual(KEYS.map(() => "partial"));
    expect(coverage.operations.every((row) => row.provability === 0)).toBe(true);
    expect(coverage.summary).toMatchObject({ proven: 0, partial: 6, provabilityIndex: 0 });
    expect(coverage.summary.bySubject.go).toEqual({ proven: 0, judged: 0, notProvable: 6 });
    expect(coverage.summary.bySubject.ts).toEqual({ proven: 6, judged: 6, notProvable: 0 });
    expect(everyOperationProven(coverage.operations)).toBe(false);
    for (const row of coverage.operations) expect(row.subjects.find((entry) => entry.subject === "go")).toMatchObject({ status: "not-provable", judged: false, reason: "toolchain-missing" });
  });

  it("provability follows the weakest subject: 1, 0.5, 0", () => {
    const coverage = buildCoverage(plan(["ts", "python"]), [
      ran("ts", KEYS[0]!, PROVEN), ran("ts", KEYS[0]!, PROVEN), ran("python", KEYS[0]!, PROVEN), ran("python", KEYS[0]!, PROVEN),
      ran("ts", KEYS[1]!, PROVEN), ran("ts", KEYS[1]!, PROVEN), ran("python", KEYS[1]!, PROVEN),
      ran("ts", KEYS[2]!, PROVEN), ran("ts", KEYS[2]!, PROVEN),
    ]);
    expect(coverage.operations.slice(0, 3).map((row) => [row.status, row.provability])).toEqual([["proven", 1], ["proven", 0.5], ["partial", 0]]);
    expect(coverage.summary.provabilityIndex).toBe(0.25);
  });

  it("failed wins over partial; error-path-only everywhere is not proven", () => {
    const coverage = buildCoverage(plan(["ts", "python"]), [ran("ts", KEYS[0]!, PROVEN), ran("python", KEYS[0]!, FAILED), ran("ts", KEYS[1]!, ERROR_PATH), ran("python", KEYS[1]!, ERROR_PATH)]);
    expect(coverage.operations[0]!.status).toBe("failed");
    expect(coverage.operations[1]!.status).toBe("not-provable");
    expect(coverage.summary).toMatchObject({ failed: 1, notProvable: 5 });
  });

  it("an operation the model omitted is a row, never proven", () => {
    const withOmitted: Contract = {
      ...contract,
      keys: () => contract.keys(),
      operation: (key) => contract.operation(key),
      route: (method, path) => contract.route(method, path),
      exampleIssues: (key) => contract.exampleIssues(key),
      stats: () => contract.stats(),
      digest: contract.digest,
      dialect: contract.dialect,
      doc: contract.doc,
      index: contract.index,
      basePaths: contract.basePaths,
      graph: { ...contract.graph, diagnostics: [...contract.graph.diagnostics, { code: "operation.unsupported", severity: "operation", message: "not modeled", pointer: "#/paths/~1trace", method: "trace", path: "/trace" }] } as Contract["graph"],
    };
    const calls = KEYS.flatMap((key) => [ran("ts", key, PROVEN), ran("ts", key, PROVEN)]);
    const coverage = buildCoverage(plan(["ts"], { contract: withOmitted }), calls);
    expect(coverage.operations.at(-1)).toMatchObject({ operation: "TRACE /trace", status: "omitted", provability: 0 });
    expect(coverage.summary).toMatchObject({ operations: 7, proven: 6, omitted: 1 });
    expect(everyOperationProven(coverage.operations)).toBe(false);
  });

  it("gives the same rows for the same input", () => {
    const calls = [ran("ts", OP, PROVEN), notProvable("go", OP, "budget")];
    expect(buildCoverage(plan(), calls)).toEqual(buildCoverage(plan(), calls));
  });
});
