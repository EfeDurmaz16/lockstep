import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { kitGateCommands } from "../src/emit/gates.js";
import type { KitIdentity } from "../src/client/model.js";
import { strictTypeErrors } from "../src/typecheck.js";
import { writeGenerated } from "../src/write.js";
import { runAsync } from "./helpers/run-async.js";

const hasUv = spawnSync("uv", ["--version"]).status === 0;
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
  it("terminates and produces SDK output instead of recursing forever", async () => {
    const ir = parseOpenApi("self-ref", SELF_REF_SPEC);
    const result = generateSurfaces(ir);
    // The operation is on the surface contract in every language, and the TypeScript kit loads with it.
    const operations = (JSON.parse(result.files["surface-contract.json"] ?? "{}") as { operations?: Array<{ operationId: string; names: Record<string, { path: string[] }> }> }).operations ?? [];
    const create = operations.find((op) => op.operationId === "createNode");
    expect(create?.names.ts?.path).toEqual(["nodes", "create"]);
    expect(create?.names.python?.path).toEqual(["nodes", "create"]);
    const dir = mkdtempSync(join(tmpdir(), "lockstep-s4-"));
    writeGenerated(dir, result.files);
    const mod = (await import(pathToFileURL(join(dir, "sdk.ts")).href)) as Record<string, new (options: { baseUrl: string }) => { nodes: { create: unknown } }>;
    const Client = Object.entries(mod).find(([name]) => name.endsWith("Client"))?.[1];
    expect(typeof new Client!({ baseUrl: "http://127.0.0.1:9" }).nodes.create).toBe("function");
  });

  // Terminating is not enough: the recursive union must be a type each language accepts. Red until the
  // types emitter stops writing `type Node = Node | NodeComponent` (TS2456) and its Python twin.
  it("writes a recursive union that strict tsc and pyright accept", async () => {
    const result = generateSurfaces(parseOpenApi("self-ref", SELF_REF_SPEC));
    const dir = mkdtempSync(join(tmpdir(), "lockstep-s4-types-"));
    writeGenerated(dir, result.files);
    expect(strictTypeErrors(dir, ["sdk.ts"])).toEqual([]);
    if (!hasUv) return;
    const identity = (JSON.parse(result.files["surface-contract.json"] ?? "{}") as { identity: KitIdentity }).identity;
    const gates = kitGateCommands(dir, identity, "python", "full");
    if (typeof gates === "string") throw new Error(gates);
    const pyright = gates.find((gate) => gate.id === "pyright");
    expect(pyright, "pyright is a dependency of Lockstep").toBeDefined();
    const ran = await runAsync(pyright!.command, pyright!.args, { cwd: pyright!.cwd, timeoutMs: pyright!.timeoutMs });
    expect(ran.status, `${ran.stdout}\n${ran.stderr}`).toBe(0);
  }, 600_000);
});
