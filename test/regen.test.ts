import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { diffGenerated } from "../src/regen.js";
import { formatInspect } from "../src/adapter.js";

describe("regenerate after a spec change", () => {
  it("names listShipments as a new generated method", () => {
    const before = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const after = parseOpenApi("harbor-v2", readFileSync(resolve("examples/harbor/openapi-v2.yaml"), "utf8"));
    const report = diffGenerated(before, after);
    const sdk = report.files.find((file) => file.file === "sdk.ts");
    expect(sdk?.status).toBe("changed");
    expect(sdk?.added).toContain("listShipments");
    expect(sdk?.added).toContain("listAllShipments");
  });

  it("does not call health a list", () => {
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const health = ir.resources.find((resource) => resource.name === "health")?.operations[0];
    expect(health?.kind).toBe("action");
    expect(formatInspect(ir)).toContain("| health | getHealth | action |");
  });
});
