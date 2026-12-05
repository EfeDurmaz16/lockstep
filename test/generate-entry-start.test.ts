// generate's checker processes (src/emit/ts-check.ts) start at the CLI entry, before the runtime, the command and
// the generation modules load. They used to start in generate's run(), about 35 ms after main() on petstore, after
// the runtime's bootstrap, the flag table and the command had loaded; their compiler load and library parse end
// that much later, and the strict typecheck is what ends a small kit's generate. The real CLI runs here with a
// preload that records, in order, every module it loads and every process it starts.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const CLI = resolve("dist/src/cli.js");
const SPEC = resolve("examples/widget/openapi.yaml");
const dir = mkdtempSync(join(tmpdir(), "lockstep-entry-start-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const PROBE = `
import { registerHooks, syncBuiltinESMExports } from "node:module";
import childProcess from "node:child_process";
import { writeFileSync } from "node:fs";
const events = [];
registerHooks({ load(url, context, next) { if (url.includes("/dist/src/")) events.push("load " + url.slice(url.indexOf("/dist/src/") + 10)); return next(url, context); } });
const spawn = childProcess.spawn;
childProcess.spawn = function (command, args, ...rest) {
  if ((args ?? []).some((arg) => String(arg).includes("ts-check-child"))) events.push("spawn checker");
  return spawn.call(this, command, args, ...rest);
};
syncBuiltinESMExports();
process.on("exit", () => writeFileSync(process.env.LOCKSTEP_TEST_PROBE_OUT, events.join("\\n")));
`;

function generate(name: string, args: readonly string[]): { status: number | null; output: string; events: string[] } {
  const probe = join(dir, "probe.mjs");
  writeFileSync(probe, PROBE);
  const cwd = join(dir, name);
  mkdirSync(cwd, { recursive: true });
  const out = join(dir, `${name}.events`);
  const result = spawnSync(process.execPath, ["--import", probe, CLI, "generate", SPEC, "--out", join(cwd, "kit"), ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, LOCKSTEP_TEST_PROBE_OUT: out },
    timeout: 120_000,
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}`, events: readFileSync(out, "utf8").split("\n") };
}

describe("generate's checker processes", () => {
  it("start before the CLI loads the runtime, the command or the generation modules, and still check the kit", () => {
    const run = generate("default", ["--skip-gates=python,go"]);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toMatch(/strict typecheck clean: tsc-strict, kit-surfaces/);
    const first = run.events.indexOf("spawn checker");
    expect(first).toBeGreaterThan(-1);
    // Three shares, each started once: the entry's processes are the ones that check the kit.
    expect(run.events.filter((event) => event === "spawn checker")).toHaveLength(3);
    for (const module of ["runtime/bootstrap.js", "commands/flags.js", "commands/generate.js", "commands/generate-kit.js", "kit/generate.js"]) {
      const loaded = run.events.indexOf(`load ${module}`);
      expect([module, loaded]).not.toEqual([module, -1]);
      expect([module, first < loaded]).toEqual([module, true]);
    }
  });

  it("are not started for help or when the TypeScript gate is skipped", () => {
    expect(generate("skipped", ["--skip-gates=ts,python,go"]).events).not.toContain("spawn checker");
    expect(generate("help", ["--help"]).events).not.toContain("spawn checker");
  });
});
