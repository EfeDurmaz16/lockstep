import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces } from "../src/generate.js";
import { parseLockfile } from "../src/lockfile.js";

// Review F4: "established aliases never move" was an invariant the candidate
// reorder broke for regenerating kits. The lock now pins the final alias per
// op, so a kit generated under the old ladder keeps its names.
describe("alias pinning through the lockfile", () => {
  it("keeps a locked alias across a regenerate that would rename it", () => {
    const ir = parseOpenApi("collision-widgets", readFileSync(resolve("test/fixtures/collision-widgets.yaml"), "utf8"));
    const first = generateSurfaces(ir, { sanitizeIds: true });
    const lock = parseLockfile(JSON.parse(first.files["lockstep.lock"] ?? "{}"));
    const patched = Object.values(lock.units).find((unit) => unit.key.includes("patchWidget"));
    // A fresh kit names the PATCH update (the PUT beside it is replace).
    expect(patched?.alias?.js).toBe("update");
    // Simulate a kit locked under the old ladder: the alias was the bare method.
    patched!.alias = { js: "patch", py: "patch" };
    const again = generateSurfaces(ir, { sanitizeIds: true, lockfile: lock });
    const block = again.files["sdk.ts"]?.match(/^export class WidgetsResource \{[\s\S]*?\n\}\n/m)?.[0] ?? "";
    expect(block).toMatch(/^  patch\(/m);
    expect(block).not.toMatch(/^  update\(/m);
    expect(block).not.toMatch(/^  patchWidget\(/m);
    const rewritten = parseLockfile(JSON.parse(again.files["lockstep.lock"] ?? "{}"));
    expect(Object.values(rewritten.units).find((unit) => unit.key.includes("patchWidget"))?.alias?.js).toBe("patch");
  });
});
