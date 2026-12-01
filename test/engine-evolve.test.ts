// check --evolve and --evolve=gate: forward-compatibility cases (DESIGN 4.11, decision D13).
// A TypeScript SDK that throws on a field it does not know is correct today and breaks on the
// first field the API adds. By default that is an advisory finding; with --evolve=gate it fails
// the run. Toolchain test: a generated Harbor kit and the built wirekit hosts (dist).
import { cpSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as check from "../src/commands/check.js";
import { CHECK_FLAGS } from "../src/commands/index.js";
import { readRunDir } from "../src/engine/evidence.js";
import { judgeRun, rejudge } from "../src/engine/rejudge.js";
import { openContract } from "../src/contract/doc.js";
import type { Verdict } from "../src/verdict/types.js";
import { makeProjects, plantStrict, runCommand, type Projects, type Ran } from "./fixtures/selftest/command.js";

const FORWARD = "LS-DEC-FORWARD-COMPAT";
const GET_CUSTOMER = "GET /v1/customers/{id}";
let projects: Projects;
let strict: string;
let plain: Ran;
let evolve: Ran;
let gate: Ran;

const forward = (verdict: Verdict) => verdict.findings.filter((finding) => finding.code === FORWARD);

beforeAll(async () => {
  projects = await makeProjects("evolve");
  strict = join(projects.root, "strict");
  cpSync(projects.truth, strict, { recursive: true });
  plantStrict(join(strict, "kit"));
  const args = ["--kit", "kit", "--subject", "ts", "--json"];
  plain = await runCommand("check", check, args, strict, projects.cache);
  evolve = await runCommand("check", check, [...args, "--evolve"], strict, projects.cache);
  gate = await runCommand("check", check, [...args, "--evolve=gate", "--record", "run"], strict, projects.cache);
}, 300_000);

afterAll(() => projects?.remove());

describe("check --evolve", () => {
  it("both spellings are flags of check", () => {
    expect(CHECK_FLAGS.map((flag) => flag.name)).toEqual(expect.arrayContaining(["--evolve", "--evolve=gate"]));
  });

  it("without --evolve the strict SDK passes: against today's spec it is right", () => {
    expect(plain.code, plain.stderr).toBe(0);
    expect(forward(plain.json<Verdict>())).toEqual([]);
  });

  it("--evolve raises LS-DEC-FORWARD-COMPAT on the operation whose SDK method throws, as advisory: the exit code does not change", () => {
    const verdict = evolve.json<Verdict>();
    expect(evolve.code).toBe(0);
    expect(verdict.result).toBe("pass");
    const found = forward(verdict);
    expect(found.map((finding) => finding.operationKey)).toEqual([GET_CUSTOMER]);
    expect(found[0]!.blame).toBe("sdk");
    expect(found[0]!.subject).toBe("sdk:typescript");
    expect(verdict.gating).toEqual([]);
    expect(found[0]!.repro?.command).toContain("forward-compat:unknown-field");
  });

  it("--evolve=gate makes the same finding fail the run", () => {
    const verdict = gate.json<Verdict>();
    expect(gate.code).toBe(1);
    expect(verdict.result).toBe("fail");
    const found = forward(verdict);
    expect(found.map((finding) => finding.operationKey)).toEqual([GET_CUSTOMER]);
    expect(verdict.gating).toEqual([found[0]!.fingerprint]);
    expect(found[0]!.fingerprint).toBe(forward(evolve.json<Verdict>())[0]!.fingerprint);
  });

  it("the gate is written to the run directory, so judging the directory again fails it the same way", () => {
    const contract = openContract(join(strict, "openapi.yaml"));
    const data = readRunDir(join(strict, "run"));
    expect(data.manifest.judge?.tiers).toEqual({ [FORWARD]: "gating" });
    const again = judgeRun(data, contract).verdict;
    expect(again.result).toBe("fail");
    expect(again.gating).toEqual(gate.json<Verdict>().gating);
    expect(JSON.stringify(rejudge(join(strict, "run"), contract).findings)).toBe(JSON.stringify(gate.json<Verdict>().findings));
  });

  it("an SDK that reads unknown fields gets no forward-compat finding under the gate", async () => {
    const tolerant = await runCommand("check", check, ["--kit", "kit", "--subject", "ts", "--json", "--evolve=gate"], projects.truth, projects.cache);
    expect(tolerant.code, tolerant.stderr).toBe(0);
    expect(forward(tolerant.json<Verdict>())).toEqual([]);
  }, 120_000);

  it("--evolve sends more cases than a plain run, all on the stand-in", () => {
    expect(evolve.json<Verdict>().run.requests.sent).toBeGreaterThan(plain.json<Verdict>().run.requests.sent);
    expect(evolve.json<Verdict>().run.target.kind).toBe("stand-in");
  });

  it.each([[["--base-url", "http://127.0.0.1:9"]], [["--replay", "run"]]])("--evolve with %j exits 2: only the stand-in can give an answer the spec does not have yet", async (target) => {
    const refused = await runCommand("check", check, ["--kit", "kit", "--evolve", ...target], strict, projects.cache);
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain("--evolve adds answers only the stand-in can give");
    expect(refused.stdout).toBe("");
  });
});
