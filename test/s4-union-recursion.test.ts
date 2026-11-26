import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runAsync } from "./helpers/run-async.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";

// A schema that references itself through oneOf. Before the cycle guard in asObject,
// expanding this union recursed forever and generation died with a stack overflow.
const SELF_REF_SPEC = JSON.stringify({
  openapi: "3.0.0",
  info: { title: "self-ref", version: "1.0.0" },
  paths: {
    "/nodes": {
      post: {
        operationId: "createNode",
        requestBody: {
          content: { "application/json": { schema: { $ref: "#/components/schemas/Node" } } },
        },
        responses: {
          "200": {
            description: "ok",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Node" } } },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Node: {
        oneOf: [
          { $ref: "#/components/schemas/Node" },
          { type: "object", properties: { value: { type: "string" } } },
        ],
      },
    },
  },
});

describe("self-referential union generation (S4)", () => {
  it("terminates and produces SDK output instead of recursing forever", () => {
    const ir = parseOpenApi("self-ref", SELF_REF_SPEC);
    const result = generateSurfaces(ir);
    expect(result.files["sdk.ts"]?.length ?? 0).toBeGreaterThan(0);
  });
});

// The same shape, plus a cycle through two unions (A = B | x, B = A | y), through the three toolchains. A union
// member that is the union again adds nothing a value can hold: `type Node = Node | ...` is TS2456 and
// `NodeType = Union["NodeType", ...]` is an unknown type to pyright.
const CYCLES_SPEC = JSON.stringify({
  ...JSON.parse(SELF_REF_SPEC),
  paths: {
    ...JSON.parse(SELF_REF_SPEC).paths,
    "/pairs": {
      get: {
        operationId: "getPair",
        responses: { "200": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/A" } } } } },
      },
    },
  },
  components: {
    schemas: {
      ...JSON.parse(SELF_REF_SPEC).components.schemas,
      A: { oneOf: [{ $ref: "#/components/schemas/B" }, { type: "object", properties: { x: { type: "string" } } }] },
      B: { oneOf: [{ $ref: "#/components/schemas/A" }, { type: "object", properties: { y: { type: "integer" } } }] },
    },
  },
});

describe("self-referential unions through the toolchains", () => {
  it("generates a kit that strict tsc, pyright and go vet accept", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-s4-"));
    const spec = join(dir, "openapi.json");
    writeFileSync(spec, CYCLES_SPEC);
    const ran = await runAsync(process.execPath, [resolve("dist/src/cli.js"), "generate", spec, "--out", join(dir, "kit"), "--gate=full"], { cwd: dir, timeoutMs: 600_000 });
    const output = `${ran.stdout}\n${ran.stderr}`;
    expect(output).toMatch(/strict typecheck clean: tsc-strict/);
    expect(output).toMatch(/python gate clean: .*pyright/);
    expect(output).toMatch(/go gate (clean|skipped)/);
    expect(ran.status, output).toBe(0);
  }, 600_000);
});
