import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { parseLock } from "../src/lock/v2.js";

// Review F4: "established aliases never move" was an invariant the candidate
// reorder broke for regenerating kits. The lock pins the final spelling per
// operation and target, so a kit generated under the old ladder keeps its names.
/** The TypeScript method names of one resource, as the kit records them (surface-manifest.v2.json). */
function methodsOf(files: Record<string, string>, resource: string): string[] {
  const manifest = JSON.parse(files["surface-manifest.v2.json"] ?? "{}") as { operations: { ts?: { path: string[] } }[] };
  return manifest.operations.flatMap((row) => (row.ts && row.ts.path.length === 2 && row.ts.path[0] === resource ? [row.ts.path[1]!] : [])).sort();
}

describe("alias pinning through the lockfile", () => {
  it("keeps a locked alias across a regenerate that would rename it", () => {
    const ir = parseOpenApi("collision-widgets", readFileSync(resolve("test/fixtures/collision-widgets.yaml"), "utf8"));
    const first = generateSurfaces(ir, { sanitizeIds: true });
    const lock = parseLock(JSON.parse(first.files["lockstep.lock"] ?? "{}"));
    const patched = Object.values(lock.units).find((unit) => unit.key.includes("patchWidget"));
    // A fresh kit names the PATCH update (the PUT beside it is replace).
    expect(patched?.symbols.ts?.name).toBe("update");
    // Simulate a kit locked under the old ladder: the alias was the bare method.
    const ts = patched!.symbols.ts!;
    const py = patched!.symbols.python!;
    // A lock of that time pinned TypeScript and Python only; the planner spells the other targets from them.
    patched!.symbols = {
      ts: { name: "patch", path: [...ts.path.slice(0, -1), "patch"] },
      python: { name: "patch", path: [...py.path.slice(0, -1), "patch"] },
    };
    const again = generateSurfaces(ir, { sanitizeIds: true, lockfile: lock });
    const widgets = methodsOf(again.files, "widgets");
    expect(widgets).toContain("patch");
    expect(widgets).not.toContain("update");
    expect(widgets).not.toContain("patchWidget");
    const rewritten = parseLock(JSON.parse(again.files["lockstep.lock"] ?? "{}"));
    expect(Object.values(rewritten.units).find((unit) => unit.key.includes("patchWidget"))?.symbols.ts?.name).toBe("patch");
  });
});
