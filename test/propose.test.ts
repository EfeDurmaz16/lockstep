import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { proposeScenarios, proposedYaml } from "../src/propose.js";

describe("propose", () => {
  it("ranks Harbor CRUD, auth, and pagination, and marks path ids as human work", () => {
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const proposed = proposeScenarios(ir, 20);
    expect(proposed.some((item) => item.name === "unauthorized-list")).toBe(true);
    expect(proposed.some((item) => item.reason === "list")).toBe(true);
    expect(proposed.some((item) => item.reason === "pagination")).toBe(true);
    expect(proposed.some((item) => item.reason === "create")).toBe(true);
    expect(proposed.some((item) => item.reason === "retrieve")).toBe(true);
    expect(proposed.some((item) => item.needsHuman.includes("path.id") || item.needsHuman.includes("body"))).toBe(true);
    expect(proposed[0]?.rank ?? 99).toBeLessThan(proposed.at(-1)?.rank ?? 0);
    expect(proposedYaml(ir)).toContain("TODO_");
  });
});
