// generate's default TypeScript gate (src/emit/ts-check.ts): checker processes started before the kit exists,
// given their job once it is written. Each program reports under its own settings, and what tsc reports for the
// same files. A planted type error in a generated SDK module, a test, the CLI module, an MCP module, and a vendored
// runtime file whose bytes no longer match Lockstep's runtime each fail it and are named; the clean kit passes.
// Through the real CLI and the real compiler.
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { KitIdentity } from "../src/client/model.js";
import { kitGateCommands } from "../src/emit/gates.js";
import { startTsChecks, SURFACE_FILES } from "../src/emit/ts-check.js";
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

  it("checks each program under its own settings", async () => {
    // sdk.ts is a root of both programs. Only tsc-strict's settings (exactOptionalPropertyTypes) make this line an
    // error, so only tsc-strict may report it.
    const sdkTs = join(kit, "sdk.ts");
    const clean = readFileSync(sdkTs, "utf8");
    writeFileSync(sdkTs, `${clean}\nexport const plantedExact: { a?: number } = { a: undefined };\n`);
    try {
      const [sdk, surfaces] = await check();
      expect(sdk!.output).toMatch(/^sdk\.ts\(\d+,\d+\): error TS2375: /m);
      expect([surfaces!.ok, surfaces!.output]).toEqual([true, ""]);
    } finally {
      writeFileSync(sdkTs, clean);
    }
  }, 300_000);

  it("names a planted error in an SDK module, a test, the CLI module, the MCP server module and an edited runtime file", async () => {
    appendFileSync(join(kit, "sdk/resources/orders.ts"), "\nexport const plantedSdk: number = \"not a number\";\n");
    appendFileSync(join(kit, "tests/ts/orders.test.ts"), "\nexport const plantedTest: number = \"not a number\";\n");
    appendFileSync(join(kit, "agent/cli.ts"), "\nexport const plantedCli: number = \"not a number\";\n");
    appendFileSync(join(kit, "agent/mcp-server.ts"), "\nexport const plantedMcp: number = \"not a number\";\n");
    appendFileSync(join(kit, "sdk/core/retry.ts"), "\nexport const plantedRuntime: number = \"not a number\";\n");
    const [sdk, surfaces] = await check();
    expect(sdk!.ok).toBe(false);
    expect(sdk!.output).toMatch(/^sdk\/resources\/orders\.ts\(\d+,\d+\): error TS2322: /m);
    expect(sdk!.output).toMatch(/^tests\/ts\/orders\.test\.ts\(\d+,\d+\): error TS2322: /m);
    expect(sdk!.output).toMatch(/^sdk\/core\/retry\.ts\(\d+,\d+\): error TS2322: /m);
    expect(surfaces!.ok).toBe(false);
    expect(surfaces!.output).toMatch(/^agent\/cli\.ts\(\d+,\d+\): error TS2322: /m);
    expect(surfaces!.output).toMatch(/^agent\/mcp-server\.ts\(\d+,\d+\): error TS2322: /m);
  }, 300_000);

  it("reports what tsc reports for the same files", async () => {
    // The spawned commands are the gate's own fallback (kitGateCommands): tsc -p tsconfig.sdk.json, and tsc over
    // the surfaces with the kit-surfaces flags.
    for (const file of ["sdk/resources/customers.ts", "tests/ts/customers.test.ts", "agent/mcp-server.ts"]) {
      appendFileSync(join(kit, file), "\nexport const plantedSame: number = \"not a number\";\n");
    }
    const commands = kitGateCommands(kit, {} as KitIdentity, "ts", "offline");
    if (typeof commands === "string") throw new Error(commands);
    const spawn = createRuntimeContext().spawn;
    const [sdk, surfaces] = await check();
    const located = (output: string, only?: readonly string[]) =>
      output.split("\n").map((line) => /^(.+?\(\d+,\d+\): error TS\d+):/.exec(line.trim())?.[1]).filter((line): line is string => line !== undefined && (!only || only.some((file) => line.startsWith(`${file}(`)))).sort();
    for (const [id, outcome, only] of [["tsc-strict", sdk!, undefined], ["kit-surfaces", surfaces!, SURFACE_FILES]] as const) {
      const gate = commands.find((entry) => entry.id === id)!;
      const result = await spawn.run(gate.command, gate.args, { cwd: gate.cwd, timeoutMs: gate.timeoutMs });
      const expected = located(result.stdout, only);
      expect(expected.length, `${id}: ${result.stdout}${result.stderr}`).toBeGreaterThan(0);
      expect(located(outcome.output), id).toEqual(expected);
    }
  }, 300_000);
});
