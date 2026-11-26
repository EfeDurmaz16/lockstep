import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { startTsChecks } from "../src/emit/ts-check.js";
import { createRuntimeContext } from "../src/runtime/index.js";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { writeGenerated } from "../src/write.js";

function writeKit(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-compile-"));
  writeGenerated(dir, files);
  return dir;
}

function harborFiles(): Record<string, string> {
  const ir = parseOpenApi("examples/harbor/openapi.yaml", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
  return generateSurfaces(ir).files;
}

/** generate's default TypeScript gate (src/emit/ts-check.ts) on a written kit. */
async function typecheck(dir: string) {
  const checks = startTsChecks(createRuntimeContext().spawn);
  if (typeof checks === "string") throw new Error(checks);
  return checks.run(dir);
}

// The generation-time compile invariant (loud-flag half): generate proves the kit it wrote strict-compiles,
// instead of leaving the customer to find out at tsc. Through generate's own gate (design-pr6 6.8 class b).
describe("generate reports whether the kit strict-compiles", () => {
  it("is clean on a kit that compiles", async () => {
    const outcomes = await typecheck(writeKit(harborFiles()));
    expect(outcomes.map((outcome) => [outcome.id, outcome.ok, outcome.output])).toEqual([["tsc-strict", true, ""], ["kit-surfaces", true, ""]]);
  }, 120_000);

  it("names the errors on a kit that does not compile", async () => {
    // Every corpus fixture strict-compiles now, so inject a deliberate type error to prove the gate reports it.
    const files = harborFiles();
    files["sdk.ts"] = `${files["sdk.ts"] ?? ""}\nconst _poison: number = "not a number";\n`;
    const outcomes = await typecheck(writeKit(files));
    expect(outcomes.every((outcome) => !outcome.ok)).toBe(true);
    for (const outcome of outcomes) expect(outcome.output).toMatch(/^sdk\.ts\(\d+,\d+\): error TS2322: /m);
  }, 120_000);
});
