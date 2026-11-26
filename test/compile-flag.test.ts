import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { checkKitCompiles } from "../src/commands/shared.js";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { writeGenerated } from "../src/write.js";

function writeKit(spec: string): string {
  const ir = parseOpenApi(spec, readFileSync(resolve(spec), "utf8"));
  const dir = mkdtempSync(join(tmpdir(), "lockstep-compile-"));
  writeGenerated(dir, generateSurfaces(ir).files);
  return dir;
}

// The generation-time compile invariant (loud-flag half): generate now proves the
// kit it wrote strict-compiles, instead of leaving the customer to find out at tsc.
describe("generate reports whether the kit strict-compiles", () => {
  it("is clean on a kit that compiles", () => {
    const result = checkKitCompiles(writeKit("examples/harbor/openapi.yaml"));
    // skipped only when node ambient types are unavailable (packed install); in-repo they resolve.
    expect(result.status === "clean" || result.status === "skipped").toBe(true);
  });

  it("names the errors on a kit that does not compile", () => {
    // Every corpus fixture strict-compiles now, so inject a deliberate type
    // error to prove the flag reports a kit that does not.
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const files = generateSurfaces(ir).files;
    // sdk.ts re-exports the sdk/ module tree (PR 6): the error goes into a module the entry reaches by import.
    const module = Object.keys(files).filter((path) => /^sdk\/resources\/[^/]+\.ts$/.test(path)).sort()[0]!;
    files[module] = `${files[module] ?? ""}\nconst _poison: number = "not a number";\n`;
    const dir = mkdtempSync(join(tmpdir(), "lockstep-compile-"));
    writeGenerated(dir, files);
    const result = checkKitCompiles(dir);
    if (result.status === "skipped") return;
    expect(result.status).toBe("errors");
    if (result.status !== "errors") return;
    expect(result.count).toBeGreaterThan(0);
    expect(result.top.some((code) => code.startsWith("TS"))).toBe(true);
    expect(result.errors.map((error) => error.file)).toContain(module);
  });
});
