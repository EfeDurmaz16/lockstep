import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { COMPARE_FAMILIES } from "../src/compare-spec.js";
import {
  COMPARE_B_FAMILY_OPPONENTS,
  COMPARE_B_SPECS,
  compareBIssues,
  formatCompareB,
  runCompareB,
  walkSurface,
} from "../src/compare-b.js";
import { emitCompareRaw, rawFunctionName } from "../src/compare-raw.js";
import { COMPARE_TASK_KINDS, deriveCompareTasks } from "../src/compare-tasks.js";
import { parseOpenApi } from "../src/parse.js";

const harbor = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
const polar = parseOpenApi("polar-slice", readFileSync(resolve("test/fixtures/polar-slice.yaml"), "utf8"));
const poke = parseOpenApi("pokeapi-slice", readFileSync(resolve("test/fixtures/pokeapi-slice.yaml"), "utf8"));

describe("compare task derivation", () => {
  it("picks Harbor tasks from the IR in frozen kind order", () => {
    const tasks = deriveCompareTasks(harbor);
    expect(tasks.map((task) => task.kind)).toEqual([...COMPARE_TASK_KINDS]);
    expect(tasks.find((task) => task.kind === "read")?.operationId).toBe("getCustomer");
    expect(tasks.find((task) => task.kind === "list-filter")?.operationId).toBe("listOrders");
    expect(tasks.find((task) => task.kind === "cursor")?.operationId).toBe("listOrders");
    expect(tasks.find((task) => task.kind === "nested")?.operationId).toBe("listOrderItems");
    expect(tasks.find((task) => task.kind === "create-read")?.operationId).toBe("createCustomer");
    expect(tasks.find((task) => task.kind === "missing")?.operationId).toBe("getCustomer");
    expect(tasks.find((task) => task.kind === "rate-limit")?.operationId).toBe("getCustomer");
    expect(deriveCompareTasks(harbor).map((task) => task.operationId)).toEqual(tasks.map((task) => task.operationId));
  });

  it("skips kinds the IR cannot support", () => {
    const polarKinds = deriveCompareTasks(polar).map((task) => task.kind);
    expect(polarKinds).toContain("read");
    expect(polarKinds).toContain("list-filter");
    expect(polarKinds).toContain("create-read");
    expect(polarKinds).not.toContain("cursor");
    expect(polarKinds).not.toContain("nested");
    const pokeKinds = deriveCompareTasks(poke).map((task) => task.kind);
    expect(pokeKinds).toEqual(["read", "missing", "rate-limit"]);
  });
});

describe("compare-raw emitter", () => {
  it("names one function per operation from method plus path", () => {
    expect(rawFunctionName("get", "/v1/customers/{id}", "ts")).toBe("getV1CustomersId");
    expect(rawFunctionName("get", "/v1/customers/{id}", "py")).toBe("get_v1_customers_id");
    const ts = emitCompareRaw(harbor, "ts");
    expect(ts).toContain("export async function getV1CustomersId");
    expect(ts).not.toContain("class ");
    expect(ts).not.toContain("RateLimitError");
    const py = emitCompareRaw(harbor, "py");
    expect(py).toContain("def get_v1_customers_id");
    expect(py).toContain("import requests");
  });
});

describe("surface walker", () => {
  it("counts a wrong method name before the first success", async () => {
    const task = deriveCompareTasks(harbor).find((row) => row.kind === "read");
    if (!task) throw new Error("missing read");
    const result = await walkSurface(
      [
        { name: "customers.get", fn: async () => ({ id: "nope" }) },
        { name: "customers.retrieve", fn: async () => ({ id: task.id }) },
      ],
      task,
    );
    expect(result.ok).toBe(true);
    expect(result.wrongGuesses).toBe(1);
    expect(result.guesses[0]).toBe("customers.get");
    expect(result.sourceReads).toBe(0);
  });
});

describe("compare B runner", () => {
  it("freezes the three docs-run specs and one opponent per family", () => {
    expect(COMPARE_B_SPECS.map((row) => row.id)).toEqual(["harbor", "polar-slice", "pokeapi-slice"]);
    expect(Object.keys(COMPARE_B_FAMILY_OPPONENTS)).toEqual([...COMPARE_FAMILIES]);
    expect(COMPARE_B_FAMILY_OPPONENTS["free-generator"]).toBe("openapi-generator-ts");
    expect(COMPARE_B_FAMILY_OPPONENTS["handwritten-mature"]).toBe("stripe");
  });

  it("runs Harbor lockstep and raw-fetch with per-task guess counts", async () => {
    const report = await runCompareB({
      specs: ["harbor"],
      opponents: ["lockstep", "raw-fetch"],
      docker: false,
    });
    expect(compareBIssues(report)).toEqual([]);
    const lockstep = report.cells.find((cell) => cell.opponent === "lockstep");
    const raw = report.cells.find((cell) => cell.opponent === "raw-fetch");
    if (!lockstep || !raw) throw new Error("missing Harbor cells");
    expect(lockstep.attempted).toBe(COMPARE_TASK_KINDS.length);
    expect(lockstep.completed).toBeGreaterThanOrEqual(6);
    expect(lockstep.rows.every((row) => typeof row.wrongGuesses === "number")).toBe(true);
    expect(raw.completed).toBeGreaterThanOrEqual(5);
    expect(formatCompareB(report)).toContain("wrong guesses");
    expect(formatCompareB(report)).toContain("B-walker");
    expect(formatCompareB(report)).toContain("| Kind |");
  }, 60_000);

  it("covers every family on the three docs-run specs", async () => {
    const report = await runCompareB({ docker: false });
    const keys = report.cells.map((cell) => `${cell.spec}:${cell.family}`);
    for (const spec of COMPARE_B_SPECS) {
      for (const family of COMPARE_FAMILIES) {
        expect(keys).toContain(`${spec.id}:${family}`);
      }
    }
    expect(report.cells.filter((cell) => !cell.skip).every((cell) => cell.rows.length > 0)).toBe(true);
    expect(report.cells.some((cell) => cell.skip)).toBe(true);
  }, 60_000);

  it("records a skip, not a zero, when a published client does not target the spec", async () => {
    const report = await runCompareB({
      specs: ["harbor"],
      opponents: ["stripe"],
      docker: false,
    });
    const stripe = report.cells.find((cell) => cell.opponent === "stripe");
    expect(stripe?.skip).toMatch(/same-shaped spec/i);
    expect(stripe?.attempted).toBe(0);
    expect(stripe?.completed).toBe(0);
  });
});
