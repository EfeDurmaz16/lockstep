import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { COMPARE_FAMILIES } from "../../lab/compare-spec.js";
import {
  COMPARE_B_FAMILY_OPPONENTS,
  COMPARE_B_K10_SPECS,
  COMPARE_B_SPECS,
  POLAR_B_WALKER_FIRST,
  VENDOR_NOT_COMPARABLE,
  compareBIssues,
  formatCompareB,
  harnessGuard,
  loadK10Slice,
  methodsFromAdapt,
  opponentsForSpec,
  runCompareB,
  sliceOpCount,
  walkSurface,
} from "../../lab/compare-b.js";

import { packageRoot } from "../../../src/project.js";
import { emitCompareRaw, rawFunctionName } from "../../lab/compare-raw.js";
import { COMPARE_TASK_KINDS, deriveCompareTasks } from "../../lab/compare-tasks.js";
import { generateSurfaces } from "../../../src/generate.js";
import { parseOpenApi } from "../../../src/parse.js";

const hasPrivateBenchmarkSpecs = existsSync(resolve("experiments/benchmark/specs/stripe.spec"));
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

describe("B adapt driver", () => {
  it("fails a vendor cell when B binds materially fewer methods than adapt mapped", () => {
    expect(harnessGuard(10, 0)).toMatch(/harness defect/);
    expect(harnessGuard(10, 2)).toMatch(/harness defect/);
    expect(harnessGuard(10, 10)).toBeUndefined();
    expect(harnessGuard(10, 8)).toBeUndefined();
  });

  it("binds mapped targets on the live client the way adapt names them", () => {
    const client = {
      customers: {
        get: async (req: { id: string }) => ({ id: req.id }),
        list: async () => ({ result: { items: [] } }),
      },
    };
    const methods = methodsFromAdapt(client, [
      { operationId: "customers:get", method: "GET", path: "/v1/customers/{id}", target: "customers.get", confidence: "high" },
      { operationId: "customers:list", method: "GET", path: "/v1/customers/", target: "customers.list", confidence: "high" },
      { operationId: "ghost:get", method: "GET", path: "/v1/ghost/{id}", target: "ghost.get", confidence: "medium" },
    ]);
    expect(methods.map((row) => row.name)).toEqual(["customers.get", "customers.list"]);
    expect(harnessGuard(3, methods.length)).toMatch(/harness defect/);
    expect(harnessGuard(2, methods.length)).toBeUndefined();
  });

  it("keeps trying request shapes after a positional call returns HTTP error", async () => {
    const task = deriveCompareTasks(polar).find((row) => row.kind === "read");
    if (!task) throw new Error("missing read");
    const polarLike = async (req?: unknown) => {
      if (typeof req === "string") {
        throw Object.assign(new Error("Unprocessable Entity"), { status: 422 });
      }
      if (req && typeof req === "object" && "id" in req) return { id: (req as { id: unknown }).id };
      throw new Error("no");
    };
    const result = await walkSurface([{ name: "customers.get", fn: polarLike, operationId: "customers:get" }], task);
    expect(result.ok).toBe(true);
    expect(result.wrongGuesses).toBe(0);
    expect(result.guesses).toEqual(["customers.get"]);
  });

  it("reads Polar list envelopes under result.items", async () => {
    const task = deriveCompareTasks(polar).find((row) => row.kind === "list-filter");
    if (!task || !task.filter) throw new Error("missing list-filter");
    const filter = task.filter;
    const result = await walkSurface(
      [
        {
          name: "customers.list",
          operationId: "customers:list",
          fn: async () => ({ result: { items: [{ id: "customer_1", [filter.name]: filter.value }] } }),
        },
      ],
      task,
    );
    expect(result.ok).toBe(true);
  });

  it("tries the adapt-mapped operation before alias cousins", async () => {
    const task = deriveCompareTasks(polar).find((row) => row.kind === "read");
    if (!task) throw new Error("missing read");
    const result = await walkSurface(
      [
        { name: "customers.getExternal", operationId: "customers:getExternal", fn: async () => ({ id: "nope" }) },
        {
          name: "customers.get",
          operationId: "customers:get",
          fn: async (req: unknown) => ({ id: req && typeof req === "object" && "id" in req ? (req as { id: string }).id : "" }),
        },
      ],
      task,
    );
    expect(result.ok).toBe(true);
    expect(result.guesses[0]).toBe("customers.get");
    expect(result.wrongGuesses).toBe(0);
  });

  it("keeps the first Polar walker score on the report", () => {
    expect(POLAR_B_WALKER_FIRST).toEqual({
      spec: "polar-slice",
      opponent: "polar",
      completed: 2,
      attempted: 5,
      wrongGuesses: 24,
      reason: POLAR_B_WALKER_FIRST.reason,
    });
    const text = formatCompareB({ date: "2026-08-22", rule: "test", cells: [] });
    expect(text).toContain("2/5");
    expect(text).toContain("24 wrong guesses");
    expect(text).toContain("0 wrong guesses");
    expect(text).toContain("NOT COMPARABLE");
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

  it("does not score pagination when the first page has no cursor", async () => {
    const task = deriveCompareTasks(harbor).find((row) => row.kind === "cursor");
    if (!task) throw new Error("missing cursor task");
    const result = await walkSurface(
      [{ name: "orders.list", operationId: task.operationId, fn: async () => ({ data: [{ id: "one" }] }) }],
      task,
    );
    expect(result.ok).toBe(false);
    expect(result.detail).toBe("cursor failed");
  });

  it("does not score pagination when page two replays page one", async () => {
    const task = deriveCompareTasks(harbor).find((row) => row.kind === "cursor");
    if (!task) throw new Error("missing cursor task");
    const result = await walkSurface(
      [{
        name: "orders.list",
        operationId: task.operationId,
        fn: async () => ({ data: [{ id: "one" }], nextCursor: "tok" }),
      }],
      task,
    );
    expect(result.ok).toBe(false);
    expect(result.detail).toBe("cursor failed");
  });

  it("scores pagination only when a real cursor returns a different page", async () => {
    const task = deriveCompareTasks(harbor).find((row) => row.kind === "cursor");
    if (!task) throw new Error("missing cursor task");
    const result = await walkSurface(
      [{
        name: "orders.list",
        operationId: task.operationId,
        fn: async (query?: unknown) => {
          const cursor = query && typeof query === "object"
            ? (query as Record<string, unknown>)[task.cursorParam ?? "cursor"]
            : undefined;
          return cursor === "tok"
            ? { data: [{ id: "two" }], nextCursor: null }
            : { data: [{ id: "one" }], nextCursor: "tok" };
        },
      }],
      task,
    );
    expect(result.ok).toBe(true);
  });
});

describe("compare B runner", () => {
  it("freezes the three docs-run specs and one opponent per family", () => {
    expect(COMPARE_B_SPECS.map((row) => row.id)).toEqual(["harbor", "polar-slice", "pokeapi-slice"]);
    expect(Object.keys(COMPARE_B_FAMILY_OPPONENTS)).toEqual([...COMPARE_FAMILIES]);
    expect(COMPARE_B_FAMILY_OPPONENTS["free-generator"]).toBe("openapi-generator-ts");
    expect(COMPARE_B_FAMILY_OPPONENTS["handwritten-mature"]).toBe("stripe");
  });

  it.skipIf(!hasPrivateBenchmarkSpecs)("freezes the five K10 slices and picks the matching vendor opponent", () => {
    const root = packageRoot();
    expect(COMPARE_B_K10_SPECS.map((row) => row.id)).toEqual(["stripe", "polar", "cloudflare", "square", "adyen"]);
    expect([...COMPARE_B_SPECS, ...COMPARE_B_K10_SPECS].map((row) => row.id)).toHaveLength(8);
    for (const row of COMPARE_B_K10_SPECS) {
      expect(sliceOpCount(loadK10Slice(root, row.id))).toBe(row.ops);
    }
    expect(opponentsForSpec("cloudflare")).toContain("cloudflare");
    expect(opponentsForSpec("adyen")).toContain("adyen");
    expect(opponentsForSpec("square")).not.toContain("square");
    expect(opponentsForSpec("harbor")).toEqual(Object.values(COMPARE_B_FAMILY_OPPONENTS));
    const stripeSdk = generateSurfaces(loadK10Slice(root, "stripe"), { sanitizeIds: true }).files["sdk.ts"] ?? "";
    expect(stripeSdk).not.toContain("{ /* body */ }");
  }, 60_000);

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
    const scored = report.cells.filter((cell) => cell.comparable !== false && !cell.skip);
    expect(scored.every((cell) => cell.rows.length > 0)).toBe(true);
    expect(report.cells.some((cell) => cell.comparable === false)).toBe(true);
    expect(formatCompareB(report)).toContain("NOT COMPARABLE");
  }, 60_000);

  it("marks a vendor cell on a spec-derived server NOT COMPARABLE", async () => {
    const report = await runCompareB({
      specs: ["harbor"],
      opponents: ["stripe"],
      docker: false,
    });
    const stripe = report.cells.find((cell) => cell.opponent === "stripe");
    expect(stripe?.comparable).toBe(false);
    expect(stripe?.skip).toBeUndefined();
    expect(stripe?.note).toBe(VENDOR_NOT_COMPARABLE);
    expect(formatCompareB(report)).toContain("NOT COMPARABLE");
    expect(formatCompareB(report)).not.toMatch(/\| harbor \| stripe \| handwritten-mature \| 0 \| 0 \|/);
  });

  it("marks Polar on the reference server NOT COMPARABLE and keeps both historical 2/5 notes", async () => {
    const report = await runCompareB({
      specs: ["polar-slice"],
      opponents: ["polar"],
      docker: false,
    });
    const cell = report.cells.find((row) => row.opponent === "polar");
    if (!cell) throw new Error("missing Polar cell");
    expect(cell.comparable).toBe(false);
    expect(cell.skip).toBeUndefined();
    expect(cell.note).toBe(VENDOR_NOT_COMPARABLE);
    expect(cell.rows).toEqual([]);
    const text = formatCompareB(report);
    expect(text).toContain("NOT COMPARABLE");
    expect(text).toContain("2/5");
    expect(text).toContain("24 wrong guesses");
    expect(text).toContain("0 wrong guesses");
    expect(text).not.toMatch(/\| polar-slice \| polar \| commercial-generator \| 2 \| 5 \|/);
  }, 30_000);

  it("reports lockstep losses against raw-fetch as prominently as wins", () => {
    const cell = (
      spec: string,
      opponent: "lockstep" | "raw-fetch",
      completed: number,
      attempted: number,
    ) => ({
      spec,
      opponent,
      family: opponent === "lockstep" ? ("lockstep" as const) : ("no-sdk" as const),
      completed,
      attempted,
      wrongGuesses: 0,
      sourceReads: 0,
      rows: [],
    });
    const text = formatCompareB({
      date: "2026-08-22",
      rule: "test",
      cells: [
        cell("polar", "lockstep", 2, 5),
        cell("polar", "raw-fetch", 3, 5),
        cell("square", "lockstep", 2, 6),
        cell("square", "raw-fetch", 3, 6),
        cell("stripe", "lockstep", 6, 7),
        cell("stripe", "raw-fetch", 2, 7),
      ],
    });
    const lossesAt = text.indexOf("Losses (lockstep finishes fewer tasks than raw-fetch)");
    const winsAt = text.indexOf("Wins:");
    expect(lossesAt).toBeGreaterThan(0);
    expect(winsAt).toBeGreaterThan(lossesAt);
    expect(text).toContain("polar 2/5 vs 3/5");
    expect(text).toContain("square 2/6 vs 3/6");
    expect(text).toContain("stripe 6/7 vs 2/7");
  });
});
