// buildJudgedReport is a function of its inputs (design PR 10 section 4.1): the same fleet judged in two processes,
// at two different clocks, gives the same digest and the same findings, plans and score. Each run is its own child
// process (test/fixtures/org-judged/core/judge-once.mjs over dist/src), so no module state is shared between them.
// The digest also leaves out where the run writes: gate G10-13 runs each variant with its own --out, and the facts
// report's command line carries that folder.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runFleet } from "../src/commands/fleet.js";
import type { JudgedReport } from "../src/org/report/model.js";
import { createRuntimeContext } from "../src/runtime/index.js";
import { CORE, SDK, SPEC } from "./fixtures/org-judged/core/harbor.js";

const work = mkdtempSync(join(tmpdir(), "lockstep-judged-determinism-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
for (const folder of ["sdks", "spec", "docs"]) cpSync(join(CORE, folder), join(work, folder), { recursive: true });

function judgeOnce(clock: string): JudgedReport {
  const child = spawnSync(process.execPath, [join(CORE, "judge-once.mjs"), resolve("dist/src"), work, clock], { cwd: work, encoding: "utf8", env: { PATH: process.env.PATH }, timeout: 120_000 });
  expect(child.stderr).toBe("");
  expect(child.status).toBe(0);
  return JSON.parse(child.stdout) as JudgedReport;
}

describe("buildJudgedReport in two processes", () => {
  it("gives the same digest, findings, plans and score at two clocks", () => {
    const first = judgeOnce("2026-12-06T12:00:00Z");
    const second = judgeOnce("2027-03-01T08:30:00Z");
    expect(second.generatedAt).not.toBe(first.generatedAt);
    expect(second.digest).toBe(first.digest);
    // The digest covers these; they are compared one by one so a failure names the part that moved.
    expect(second.findings).toEqual(first.findings);
    expect(second.notJudged).toEqual(first.notJudged);
    expect(second.checks).toEqual(first.checks);
    expect(second.score).toEqual(first.score);
    // A run that shows nothing would prove little: this one shows findings and plans each of them.
    const shown = first.findings.filter((row) => row.disposition === "shown");
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.every((row) => row.fix !== undefined)).toBe(true);
  }, 300_000);
});

describe("fleet --out and the digest", () => {
  async function fleetTo(out: string): Promise<JudgedReport> {
    const runtime = createRuntimeContext({ processEnv: {}, cwd: work, cacheDir: join(work, "cache"), now: () => new Date("2026-12-06T12:00:00Z") });
    const argv = [`node=${SDK.node}`, `python=${SDK.python}`, "--spec", SPEC, "--no-registry", "--json", "--out", out];
    const code = await runFleet(argv, runtime, { out: () => undefined, err: () => undefined });
    const report = JSON.parse(readFileSync(join(out, "report.json"), "utf8")) as JudgedReport;
    // The shipped precision table holds every candidate back, so the run cannot say the surfaces agree (exit 2, review
    // S1); it judged both sources and wrote its report all the same.
    expect(code).toBe(2);
    expect(report.findings.some((row) => row.disposition === "hidden" && row.hiddenBecause === "kind-not-reliable")).toBe(true);
    expect(report.matrix.columns.filter((column) => column.kind === "sdk").every((column) => column.judged)).toBe(true);
    return report;
  }

  it("gives the same digest when only the --out folder differs", async () => {
    const first = await fleetTo(join(work, "out-a"));
    const second = await fleetTo(join(work, "out-b"));
    expect(second.findings).toEqual(first.findings);
    expect(second.digest).toBe(first.digest);
  }, 120_000);
});
