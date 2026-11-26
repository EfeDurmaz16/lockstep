// lockstep replay: one case through one subject, on the stand-in or on a recorded run.
// Toolchain test: a generated Harbor kit, the built wirekit hosts (dist), real sockets.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as check from "../src/commands/check.js";
import { COMMANDS } from "../src/commands/index.js";
import * as replay from "../src/commands/replay.js";
import type { Finding } from "../src/findings/types.js";
import { shellWords } from "../src/subjects/docs.js";
import type { Verdict } from "../src/verdict/types.js";
import { PLANTED_OPERATION, PLANTED_PATH, fix, makeProjects, runCommand, type Projects } from "./fixtures/selftest/command.js";

const CASE = `${PLANTED_OPERATION}#required-only`;
let projects: Projects;
let planted: Finding;

beforeAll(async () => {
  projects = await makeProjects("replay");
  // The finding a check of the lying kit prints: its replay command is what this file runs.
  const found = await runCommand("check", check, ["--kit", "kit", "--subject", "ts", "--record", "run", "--json"], projects.lying, projects.cache);
  expect(found.code).toBe(1);
  const verdict = found.json<Verdict>();
  planted = verdict.findings.find((finding) => finding.operationKey === PLANTED_OPERATION && verdict.gating.includes(finding.fingerprint) && /^lockstep replay /.test(finding.repro?.command ?? ""))!;
  expect(planted, "a failing finding on the planted path with a replay command").toBeDefined();
}, 300_000);

afterAll(() => projects?.remove());

describe("lockstep replay", () => {
  it("is a command of the table", () => {
    expect(COMMANDS.find((row) => row.name === "replay")).toBeDefined();
  });

  it("the finding's own replay command reproduces it: exit 1, the expected and the observed request, the finding", async () => {
    const words = shellWords(planted.repro!.command!, {});
    expect(words.slice(0, 2)).toEqual(["lockstep", "replay"]);
    expect(words[2]).toBe(CASE);
    const got = await runCommand("replay", replay, words.slice(2), projects.lying, projects.cache);
    expect(got.code, got.stderr).toBe(1);
    expect(got.stdout).toContain(PLANTED_PATH);
    expect(got.stdout).toMatch(/expected request[^\n]*\n  GET \/v1\/orders\/[^/\s]+\/items\n/);
    expect(got.stdout).toMatch(/observed request \(from ts\)\n  GET \/v1\/orders\/[^/\s]+\/line-items/);
    expect(got.stdout).toContain("LS-REQ-ROUTE [fails the run]");
    expect(got.stdout).toContain("lockstep replay: FAIL");
  }, 120_000);

  it("--json carries the case, the observed exchange and the same finding", async () => {
    const got = await runCommand("replay", replay, [CASE, "--subject", "ts", "--json"], projects.lying, projects.cache);
    expect(got.code).toBe(1);
    const doc = got.json<{ schema: string; case: string; operation: string; expected: { path: string }; observed: Array<{ request: { path: string } }>; findings: Finding[]; gating: string[]; result: string }>();
    expect(doc.schema).toBe("lockstep.replay/v1");
    expect(doc.case).toBe(CASE);
    expect(doc.operation).toBe(PLANTED_OPERATION);
    expect(doc.observed.map((exchange) => exchange.request.path)).toEqual([doc.expected.path.replace(/items$/, "line-items")]);
    expect(doc.findings.filter((finding) => doc.gating.includes(finding.fingerprint)).map((finding) => finding.code)).toEqual(["LS-REQ-ROUTE"]);
    expect(doc.result).toBe("fail");
  }, 120_000);

  it("--run replays the recorded run: the same finding from the recording, with no stand-in", async () => {
    expect(existsSync(join(projects.lying, "run", "run.json"))).toBe(true);
    const got = await runCommand("replay", replay, [CASE, "--subject", "ts", "--run", "run"], projects.lying, projects.cache);
    expect(got.code, got.stderr + got.stdout).toBe(1);
    expect(got.stdout).toContain("target     the recording");
    expect(got.stdout).toContain("LS-REQ-ROUTE [fails the run]");
  }, 120_000);

  it("a case of another operation passes on the same kit: exit 0", async () => {
    const got = await runCommand("replay", replay, ["GET /v1/customers#required-only", "--subject", "ts"], projects.lying, projects.cache);
    expect(got.code, got.stdout + got.stderr).toBe(0);
    expect(got.stdout).toContain("findings: none");
    expect(got.stdout).toContain("lockstep replay: PASS");
  }, 120_000);

  it("an id no case has exits 2 and names the cases of that operation", async () => {
    const got = await runCommand("replay", replay, [`${PLANTED_OPERATION}#no-such`, "--subject", "ts"], projects.lying, projects.cache);
    expect(got.code).toBe(2);
    expect(got.stdout).toBe("");
    expect(got.stderr).toContain("cannot judge");
    expect(got.stderr).toContain(CASE);
  }, 120_000);

  it("no case id, an unknown subject and a missing run directory each exit 2", async () => {
    expect((await runCommand("replay", replay, [], projects.lying, projects.cache)).code).toBe(2);
    const subject = await runCommand("replay", replay, [CASE, "--subject", "ruby"], projects.lying, projects.cache);
    expect(subject.code).toBe(2);
    expect(subject.stderr).toContain("ruby");
    const run = await runCommand("replay", replay, [CASE, "--run", "nowhere"], projects.lying, projects.cache);
    expect(run.code).toBe(2);
    expect(run.stderr).toContain("no such run directory");
  }, 120_000);

  it("after the kit is fixed the same command exits 0", async () => {
    fix(projects);
    const got = await runCommand("replay", replay, shellWords(planted.repro!.command!, {}).slice(2), projects.lying, projects.cache);
    expect(got.code, got.stdout + got.stderr).toBe(0);
    expect(got.stdout).toMatch(/observed request \(from ts\)\n  GET \/v1\/orders\/[^/\s]+\/items /);
    expect(got.stdout).toContain("lockstep replay: PASS");
  }, 120_000);
});
