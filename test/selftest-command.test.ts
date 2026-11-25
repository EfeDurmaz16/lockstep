// check --self-test: the report is printed and is in Verdict.selfTest, in the shape bench row
// CE-16 reads. Toolchain test: a generated Harbor kit and the built wirekit hosts (dist).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as check from "../src/commands/check.js";
import { CHECK_FLAGS } from "../src/commands/index.js";
import type { SelfTestReport } from "../src/selftest/types.js";
import type { Verdict } from "../src/verdict/types.js";
import { makeProjects, runCommand, type Projects, type Ran } from "./fixtures/selftest/command.js";

let projects: Projects;
let json: Ran;
let text: Ran;
let plain: Ran;

beforeAll(async () => {
  projects = await makeProjects("selftest-command");
  const args = ["--kit", "kit", "--subject", "ts", "--subject", "cli"];
  plain = await runCommand("check", check, [...args, "--json"], projects.truth, projects.cache);
  json = await runCommand("check", check, [...args, "--self-test", "--json"], projects.truth, projects.cache);
  text = await runCommand("check", check, [...args, "--self-test"], projects.truth, projects.cache);
}, 300_000);

afterAll(() => projects?.remove());

describe("check --self-test", () => {
  it("is a flag of check", () => {
    expect(CHECK_FLAGS.find((flag) => flag.name === "--self-test")).toMatchObject({ kind: "boolean" });
  });

  it("puts the report in Verdict.selfTest: planted, killed, per subject with every miss named, per class, and the no-op list", () => {
    expect(json.code, json.stderr).toBe(0);
    const report = json.json<Verdict>().selfTest as SelfTestReport;
    expect(report).toBeDefined();
    expect(Object.keys(report.bySubject).sort()).toEqual(["cli", "ts"]);
    expect(report.planted).toBeGreaterThanOrEqual(10);
    expect(Object.values(report.byClass).filter((tally) => tally.planted > 0).length).toBeGreaterThanOrEqual(5);
    for (const tally of Object.values(report.bySubject)) {
      expect(tally.planted).toBeGreaterThan(0);
      expect(tally.killed / tally.planted).toBeGreaterThanOrEqual(0.9);
      expect(tally.missed.length).toBe(tally.planted - tally.killed);
    }
    expect(report.noops).toEqual([]);
  });

  it("does not change the verdict of the run: same result, same findings, same exit code", () => {
    const withTest = json.json<Verdict>();
    const without = plain.json<Verdict>();
    expect(json.code).toBe(plain.code);
    expect(withTest.result).toBe(without.result);
    expect(withTest.findings.map((finding) => finding.fingerprint)).toEqual(without.findings.map((finding) => finding.fingerprint));
    expect(without.selfTest).toBeUndefined();
  });

  it("the text prints the kill rate per subject and per class, the misses, and what the number does not prove", () => {
    expect(text.code).toBe(0);
    expect(text.stdout).toMatch(/self-test: \d+ of \d+ planted lies were caught/);
    expect(text.stdout).toMatch(/\n    ts +\d+ of \d+ \(\d+%\)/);
    expect(text.stdout).toMatch(/\n    cli +\d+ of \d+ \(\d+%\)/);
    expect(text.stdout).toMatch(/\n    double-send +\d+ of \d+/);
    expect(text.stdout).toContain("missed: request-wrong-id@");
    expect(text.stdout).toContain("0 lies changed nothing");
    expect(text.stdout).toContain("It does not prove a subject is correct.");
  });

  it.each([[["--plan"]]])("--self-test with %j exits 2", async (extra) => {
    const refused = await runCommand("check", check, ["--kit", "kit", "--self-test", ...extra], projects.truth, projects.cache);
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain("--self-test plants lies on a run");
  });
});
