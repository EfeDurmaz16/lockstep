// buildJudgedReport is a function of its inputs (design PR 10 section 4.1): the same fleet judged in two processes,
// at two different clocks, gives the same digest and the same findings, plans and score. Each run is its own child
// process (test/fixtures/org-judged/core/judge-once.mjs over dist/src), so no module state is shared between them.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { JudgedReport } from "../src/org/report/model.js";
import { CORE } from "./fixtures/org-judged/core/harbor.js";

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
