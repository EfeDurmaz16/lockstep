import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { diffGenerated } from "../src/regen.js";
import { formatInspect } from "../src/adapter.js";

describe("regenerate after a spec change", () => {
  it("reports non-async APIPromise methods without constructor or resource-property noise", () => {
    const base = (paths: Record<string, unknown>) => JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Symbols", version: "1" },
      paths,
    });
    const before = parseOpenApi("before.json", base({}));
    const after = parseOpenApi("after.json", base({
      "/widgets": {
        get: {
          operationId: "listWidgets",
          tags: ["widgets"],
          responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "array", items: { type: "object" } } } } } },
        },
      },
    }));
    // sdk.ts is a re-export file now (design-pr6 decision 13): the operation is named by the surface contract, and the
    // native method (not async, it returns an APIPromise) by its resource module.
    const files = diffGenerated(before, after).files;
    const contract = files.find((file) => file.file === "surface-contract.json");
    expect(contract?.added).toContain("listWidgets");
    expect(contract?.added).not.toContain("constructor");
    expect(contract?.added).not.toContain("widgets");
    expect(files.find((file) => file.file === "sdk/resources/widgets.ts")?.added).toEqual(["list"]);
  });

  it("names listShipments as a new generated method", () => {
    const before = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const after = parseOpenApi("harbor-v2", readFileSync(resolve("examples/harbor/openapi-v2.yaml"), "utf8"));
    const report = diffGenerated(before, after);
    const sdk = report.files.find((file) => file.file === "surface-contract.json");
    expect(sdk?.status).toBe("changed");
    expect(sdk?.added).toContain("listShipments");
    expect(sdk?.added).not.toContain("paginateShipments");
    expect(sdk?.added).not.toContain("listAllShipments");
    // The TypeScript and Python resources name the new method in their own spelling.
    expect(report.files.find((file) => file.file === "sdk/resources/shipments.ts")?.added).toEqual(["list"]);
    expect(report.files.find((file) => file.file === "src/harbor/resources/shipments.py")?.added).toEqual(["list"]);
  });

  it("changes generated TypeScript when a deep response field is renamed", () => {
    const fields = Array.from({ length: 20 }, (_, i) => `      f${i}: { type: string }`).join("\n");
    const before = parseOpenApi("deep-before", `openapi: 3.0.3
info: { title: Deep, version: "1" }
paths:
  /chain/{id}:
    get:
      operationId: getChain
      parameters:
        - { name: id, in: path, required: true, schema: { type: string } }
      responses:
        "200":
          content:
            application/json:
              schema:
                type: object
                properties:
                  chain:
                    type: object
                    properties:
                      details:
                        type: object
                        properties:
                          region_id: { type: integer }
${fields}
`);
    const after = parseOpenApi("deep-after", `openapi: 3.0.3
info: { title: Deep, version: "2" }
paths:
  /chain/{id}:
    get:
      operationId: getChain
      parameters:
        - { name: id, in: path, required: true, schema: { type: string } }
      responses:
        "200":
          content:
            application/json:
              schema:
                type: object
                properties:
                  chain:
                    type: object
                    properties:
                      details:
                        type: object
                        properties:
                          region: { type: integer }
${fields}
`);
    const report = diffGenerated(before, after);
    // sdk.ts re-exports the module tree; the models module is what changes.
    expect(report.files.filter((file) => file.file.startsWith("sdk/models/")).map((file) => file.status)).toContain("changed");
    const models = (ir: typeof before): string => Object.entries(generateSurfaces(ir).files).filter(([path]) => path.startsWith("sdk/models/")).map(([, text]) => text).join("\n");
    const beforeTs = models(before);
    const afterTs = models(after);
    expect(beforeTs).toContain("region_id");
    expect(afterTs).toContain("region");
    expect(afterTs).not.toContain("region_id");
  });

  it("does not call health a list", () => {
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const health = ir.resources.find((resource) => resource.name === "health")?.operations[0];
    expect(health?.kind).toBe("action");
    expect(formatInspect(ir)).toContain("| health | getHealth | action |");
  });
});
