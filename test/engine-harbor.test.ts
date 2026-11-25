// The check command on Harbor, as a person runs it: the built CLI in a child process, real
// workers for six subjects, the stand-in on a real socket.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { rejudge } from "../src/engine/rejudge.js";
import { isFinding } from "../src/findings/index.js";
import type { Finding } from "../src/findings/types.js";
import type { Verdict } from "../src/verdict/types.js";
import { HARBOR, REPO, leftovers, lockstep, sandbox, type CliResult, type Sandbox } from "./fixtures/engine/cli.js";

const ANYOF = join(REPO, "bench", "criteria", "check-engine", "data", "anyof-required.yaml");
const SIX = ["ts", "python", "python-async", "go", "cli", "mcp"];
const has = (tool: string): boolean => spawnSync(tool, ["--version"], { stdio: "ignore" }).status === 0 || spawnSync(tool, ["version"], { stdio: "ignore" }).status === 0;
const prints = (verdict: Verdict): string[] => verdict.findings.map((finding) => finding.fingerprint).sort();

describe("lockstep check on Harbor", () => {
  let box: Sandbox;
  let recorded: CliResult;
  let verdict: Verdict;
  let runDir: string;

  beforeAll(async () => {
    box = sandbox("harbor");
    runDir = join(box.dir, "run");
    recorded = await lockstep(box, ["check", HARBOR, "--record", runDir, "--json"]);
    verdict = recorded.json<Verdict>();
  }, 300_000);
  afterAll(() => box.remove());

  it("exits 0 and proves every operation on every subject that can run here", () => {
    expect(recorded.stderr).toBe("");
    expect(recorded.status).toBe(0);
    expect(verdict.schema).toBe("lockstep.check/v3");
    expect(verdict.result).toBe("pass");
    expect(verdict.gating).toEqual([]);
    expect(verdict.operations).toHaveLength(12);
    for (const row of verdict.operations) expect(row.subjects.map((cell) => cell.subject)).toEqual(SIX);
    const missing = [...(has("go") ? [] : ["go"]), ...(has("uv") ? [] : ["python", "python-async"])];
    if (missing.length === 0) {
      expect(verdict.operations.filter((row) => row.status !== "proven").map((row) => row.operation)).toEqual([]);
      expect(verdict.coverage.proven).toBe(12);
    } else {
      // One absent toolchain leaves every operation short of proven: the report does not round up.
      expect(verdict.operations.filter((row) => row.status === "proven")).toEqual([]);
      for (const row of verdict.operations) for (const cell of row.subjects) expect(cell.status === "proven").toBe(!missing.includes(cell.subject));
    }
  });

  it("prints only kernel findings, each with an operation", () => {
    for (const finding of [...verdict.findings, ...verdict.quarantined]) {
      expect(isFinding(finding)).toBe(true);
      expect(finding.operationKey).toBeTruthy();
    }
  });

  it("leaves no temp directory and no scratch directory behind", () => {
    expect(leftovers(recorded)).toEqual([]);
  });

  it("writes a run directory that holds the whole run", () => {
    expect(readdirSync(runDir).sort()).toEqual(["cases.json", "coverage.json", "exchanges.ndjson", "findings.json", "ledger.ndjson", "outcomes.ndjson", "run.json"]);
    const manifest = JSON.parse(readFileSync(join(runDir, "run.json"), "utf8")) as Verdict["run"];
    expect(manifest.schema).toBe("lockstep.run/v1");
    expect(manifest.subjects.map((subject) => subject.id)).toEqual(["control", ...SIX]);
    expect(manifest.requests.sent).toBeGreaterThan(100);
    expect(Object.keys(manifest.files).sort()).toEqual(["cases.json", "exchanges.ndjson", "ledger.ndjson", "outcomes.ndjson"]);
  });

  it("judges the run directory again to the same findings, byte for byte", () => {
    const again = rejudge(runDir, openContract(HARBOR));
    const written = JSON.parse(readFileSync(join(runDir, "findings.json"), "utf8")) as { findings: Finding[] };
    expect(JSON.stringify(again.findings)).toBe(JSON.stringify(written.findings));
    expect(JSON.stringify(again.findings)).toBe(JSON.stringify(verdict.findings));
    expect(JSON.stringify(again.operations)).toBe(JSON.stringify(verdict.operations));
  });

  it("refuses to judge a run directory against another spec", () => {
    expect(() => rejudge(runDir, openContract(ANYOF))).toThrow(/another spec/);
  });

  it("gives the same findings and the same exit code when the recording is replayed", async () => {
    const replayed = await lockstep(box, ["check", HARBOR, "--replay", runDir, "--json"]);
    const second = replayed.json<Verdict>();
    expect(replayed.status).toBe(recorded.status);
    expect(prints(second)).toEqual(prints(verdict));
    expect(second.run.target.kind).toBe("replay");
    expect(second.operations.map((row) => [row.operation, row.status])).toEqual(verdict.operations.map((row) => [row.operation, row.status]));
    expect(second.notes.filter((note) => /found no answer in the recording/.test(note))).toEqual([]);
    expect(leftovers(replayed)).toEqual([]);
  }, 300_000);

  it("says verified in the text only because every operation is proven on every subject", async () => {
    const text = await lockstep(box, ["check", HARBOR]);
    expect(text.status).toBe(0);
    const whole = verdict.operations.every((row) => row.status === "proven");
    expect(/\bverified\b|\b100\s?%/.test(text.stdout)).toBe(whole);
    expect(text.stdout).toMatch(/^lockstep check: PASS/);
    expect(text.stdout).toMatch(/12 of 12 operations proven on every subject|0 of 12 operations proven on every subject/);
  }, 300_000);
});

describe("lockstep check on the anyOf trap", () => {
  it("exits 0, or carries only an advisory LS-KIT-CONSTRUCT-DROPPED", async () => {
    const box = sandbox("anyof");
    try {
      const result = await lockstep(box, ["check", ANYOF, "--json"]);
      const verdict = result.json<Verdict>();
      expect(result.status).toBe(0);
      expect(verdict.gating).toEqual([]);
      expect(verdict.findings.filter((finding) => finding.code !== "LS-KIT-CONSTRUCT-DROPPED")).toEqual([]);
      // One per kit surface: the body needs domain or domains, and no generated input type says so.
      expect(verdict.findings.map((finding) => [finding.subject, finding.operationKey]).sort()).toEqual(
        [["kit:cli", "POST /v1/connections"], ["kit:mcp-server", "POST /v1/connections"], ["sdk:go", "POST /v1/connections"], ["sdk:python", "POST /v1/connections"], ["sdk:typescript", "POST /v1/connections"]],
      );
      expect(verdict.operations.every((row) => row.status === "proven")).toBe(true);
      expect(existsSync(join(box.dir, "lockstep.cases.json"))).toBe(false);
      expect(leftovers(result)).toEqual([]);
    } finally {
      box.remove();
    }
  }, 300_000);
});
