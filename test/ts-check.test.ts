// generate's default TypeScript gate (src/emit/ts-check.ts): checker processes started before the kit exists,
// given their job once it is written. A planted type error in a generated SDK module, in the CLI module, and in a
// vendored runtime file whose bytes no longer match Lockstep's runtime each fail it and are named; the clean kit
// passes. Through the real CLI and the real compiler.
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { startTsChecks } from "../src/emit/ts-check.js";
import { createRuntimeContext } from "../src/runtime/index.js";
import { runAsync } from "./helpers/run-async.js";

const CLI = resolve("dist/src/cli.js");
const HARBOR = resolve("examples/harbor/openapi.yaml");
const root = mkdtempSync(join(tmpdir(), "lockstep-ts-check-"));
const kit = join(root, "harbor");
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function check() {
  const checks = startTsChecks(createRuntimeContext().spawn);
  if (typeof checks === "string") throw new Error(checks);
  return checks.run(kit);
}

describe("the default TypeScript gate", () => {
  it("passes the clean Harbor kit with both programs", async () => {
    const generated = await runAsync(process.execPath, [CLI, "generate", HARBOR, "--out", kit, "--skip-gates"], { cwd: root, timeoutMs: 300_000 });
    expect(generated.status, generated.stderr).toBe(0);
    const outcomes = await check();
    expect(outcomes.map((outcome) => [outcome.id, outcome.ok, outcome.output])).toEqual([["tsc-strict", true, ""], ["kit-surfaces", true, ""]]);
  }, 300_000);

  it("loads the compiler while the caller's thread is busy generating", async () => {
    // generate renders and writes the kit synchronously after it starts the checker processes: their warm-up has to
    // run in that time, so it must not wait on the parent's event loop (a stdin that only ends when the loop runs).
    const checks = startTsChecks(createRuntimeContext().spawn);
    if (typeof checks === "string") throw new Error(checks);
    const busyUntil = Date.now() + 4_000;
    while (Date.now() < busyUntil) {
      // The synchronous generation stands in here.
    }
    const outcomes = await checks.run(kit);
    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, true]);
    for (const outcome of outcomes) expect(outcome.readyAt, outcome.id).toBeLessThan(busyUntil);
  }, 300_000);

  it("names a planted error in an SDK module, the CLI module and an edited runtime file", async () => {
    appendFileSync(join(kit, "sdk/resources/orders.ts"), "\nexport const plantedSdk: number = \"not a number\";\n");
    appendFileSync(join(kit, "cli.ts"), "\nexport const plantedCli: number = \"not a number\";\n");
    appendFileSync(join(kit, "sdk/core/retry.ts"), "\nexport const plantedRuntime: number = \"not a number\";\n");
    const [sdk, surfaces] = await check();
    expect(sdk!.ok).toBe(false);
    expect(sdk!.output).toMatch(/^sdk\/resources\/orders\.ts\(\d+,\d+\): error TS2322: /m);
    expect(sdk!.output).toMatch(/^sdk\/core\/retry\.ts\(\d+,\d+\): error TS2322: /m);
    expect(surfaces!.ok).toBe(false);
    expect(surfaces!.output).toMatch(/^cli\.ts\(\d+,\d+\): error TS2322: /m);
  }, 300_000);
});
