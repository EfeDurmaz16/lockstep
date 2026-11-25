// bind (design-pr3 4.16): each emitter's own account of what it wrote is compared with the model. A planned symbol
// that is missing or spelled differently, or an emitted symbol the model does not hold, fails with BindError naming
// the operation; a symbol the ledger omits for a target is expected absent. No HTTP.
import { describe, expect, it } from "vitest";
import { bind, BindError, type EmittedSymbols } from "../src/client/bind.js";
import type { ClientModel } from "../src/client/model.js";
import { planClient, type ClientConfig } from "../src/client/plan.js";
import { TARGETS, type TargetId } from "../src/client/targets/registry.js";
import { graphqlGraph, legacyGraph, LINEAR } from "./fixtures/graph-infra/graphs.js";

const BASE: ClientConfig = { identity: {}, mcpMode: "code" };

/** What a faithful emitter for `target` reports: every planned symbol and pager. */
function emittedFor(model: ClientModel, target: TargetId): EmittedSymbols {
  const operations = [...model.operations.values()].flatMap((contract) => {
    const symbol = contract.names[target];
    if (!symbol) return [];
    const pager = contract.page?.symbols[target];
    return [{ key: contract.key, path: symbol.path, ...(pager ? { pager: pager.path } : {}) }];
  });
  return { target, operations };
}

function bindError(run: () => void): BindError {
  try {
    run();
  } catch (error) {
    if (error instanceof BindError) return error;
    throw error;
  }
  throw new Error("bind did not throw");
}

describe("bind", () => {
  const model = planClient(legacyGraph("examples/harbor/openapi.yaml").graph, BASE);

  it("passes when every target emitted exactly what was planned", () => {
    expect(() => bind(model, TARGETS.map((target) => emittedFor(model, target)))).not.toThrow();
  });

  it("throws BindError naming the operation when a planned method was not emitted", () => {
    const ts = emittedFor(model, "ts");
    const dropped = ts.operations[2]!;
    const error = bindError(() => bind(model, [{ ...ts, operations: ts.operations.filter((row) => row !== dropped) }]));
    expect(error.problems).toEqual([{ target: "ts", key: dropped.key, planned: dropped.path.join(" "), kind: "missing" }]);
    expect(error.message).toContain(dropped.key);
  });

  it("throws when a method was emitted under another spelling", () => {
    const python = emittedFor(model, "python");
    const changed = python.operations.map((row, index) => (index === 0 ? { ...row, path: [...row.path.slice(0, -1), "renamed"] } : row));
    const error = bindError(() => bind(model, [{ ...python, operations: changed }]));
    expect(error.problems.map((problem) => [problem.kind, problem.key, problem.emitted])).toEqual([["differs", python.operations[0]!.key, [...python.operations[0]!.path.slice(0, -1), "renamed"].join(" ")]]);
  });

  it("throws when an emitter produced a symbol the model does not hold", () => {
    const go = emittedFor(model, "go");
    const error = bindError(() => bind(model, [{ ...go, operations: [...go.operations, { key: "GET /v1/unplanned" as never, path: ["Unplanned", "Get"] }] }]));
    expect(error.problems).toEqual([{ target: "go", key: "GET /v1/unplanned", planned: "", emitted: "Unplanned Get", kind: "unplanned" }]);
  });

  it("checks pagers: a planned pager left out is missing", () => {
    const paged = [...model.operations.values()].find((contract) => contract.page?.symbols.ts);
    expect(paged).toBeDefined();
    const ts = emittedFor(model, "ts");
    const withoutPager = ts.operations.map((row) => (row.key === paged!.key ? { key: row.key, path: row.path } : row));
    const error = bindError(() => bind(model, [{ ...ts, operations: withoutPager }]));
    expect(error.problems.map((problem) => [problem.kind, problem.key])).toEqual([["missing", paged!.key]]);
  });

  it("expects a symbol the ledger omits to be absent", () => {
    // Go emits no method for a GraphQL operation; the ledger omits them and the model holds no Go name.
    const graphql = planClient(graphqlGraph(LINEAR).graph, BASE);
    const first = [...graphql.operations.values()][0]!;
    expect(first.names.go).toBeUndefined();
    expect(graphql.ledger.some((row) => row.construct === "operation" && row.target === "go" && row.status === "omitted" && row.subject === first.key)).toBe(true);
    expect(() => bind(graphql, [{ target: "go", operations: [] }, emittedFor(graphql, "ts")])).not.toThrow();
    const error = bindError(() => bind(graphql, [{ target: "go", operations: [{ key: first.key, path: ["Issues", "Get"] }] }]));
    expect(error.problems.map((problem) => problem.kind)).toEqual(["unplanned"]);
  });

  it("checks type names when an emitter reports them", () => {
    const [id, symbol] = [...model.types.entries()].find(([, entry]) => entry.names.ts)!;
    expect(() => bind(model, [{ target: "ts", operations: emittedFor(model, "ts").operations, types: [...model.types.values()].filter((entry) => entry.names.ts).map((entry) => ({ id: entry.id, name: entry.names.ts!.name })) }])).not.toThrow();
    const error = bindError(() => bind(model, [{ target: "ts", operations: emittedFor(model, "ts").operations, types: [{ id, name: `${symbol.names.ts!.name}X` }] }]));
    expect(error.problems.some((problem) => problem.kind === "differs" && problem.type === id)).toBe(true);
  });
});
