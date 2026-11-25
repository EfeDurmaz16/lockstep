// runTs imports the kit's TypeScript SDK to call it. A module cannot be unloaded, so one import per call kept
// every copy for the life of the process: check on Stripe runs about 600 calls against a 4 MB module, and the
// copies were 750 MB of its peak. One unchanged source is one module. The server is real HTTP, as everywhere.
import { appendFileSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as harness from "./helpers/legacy/harness.js";
import { operationsOf } from "../src/ir.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { startReferenceServer } from "../src/serve.js";
import { writeGenerated } from "../src/write.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";

describe("runTs loads a TypeScript SDK", () => {
  it("once while its source is unchanged, and again when it changes", async () => {
    const ir = parseOpenApi("examples/widget/openapi.yaml", readFileSync("examples/widget/openapi.yaml", "utf8"));
    const dir = mkdtempSync(join(tmpdir(), "lockstep-sdk-module-"));
    writeGenerated(dir, generateSurfaces(ir, { sanitizeIds: true }).files);
    const sdk = join(dir, "sdk.ts");
    const list = operationsOf(ir).find((op) => op.method === "get" && op.pathParams.length === 0)!;
    const steps: harness.Step[] = [{ name: "list", operationId: list.id, args: {} }];
    const server = await startReferenceServer(ir);
    try {
      const before = harness.sdkModuleLoads;
      const first = await harness.runTs(sdk, clientClassName(ir), ir, steps, { baseUrl: server.url, token: server.token });
      expect(first[0]?.error).toBeUndefined();
      for (let call = 0; call < 5; call += 1) {
        const again = await harness.runTs(sdk, clientClassName(ir), ir, steps, { baseUrl: server.url, token: server.token });
        expect(again[0]?.value).toEqual(first[0]?.value);
      }
      expect(harness.sdkModuleLoads).toBe(before + 1);
      // The temporary module file is removed once it is loaded.
      expect(readdirSync(dir).filter((name) => name.startsWith(".lockstep-sdk-"))).toEqual([]);

      appendFileSync(sdk, "\nexport const marker = 1;\n");
      const changed = await harness.runTs(sdk, clientClassName(ir), ir, steps, { baseUrl: server.url, token: server.token });
      expect(changed[0]?.value).toEqual(first[0]?.value);
      expect(harness.sdkModuleLoads).toBe(before + 2);
    } finally {
      await server.close();
    }
  });
});
