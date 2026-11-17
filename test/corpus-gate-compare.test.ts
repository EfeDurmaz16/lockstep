import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { checkFindings } from "../src/corpus-gate/classify.js";
import { compareTables, IncomparableError, latestGreen, uncomparedAllowance } from "../src/corpus-gate/compare.js";
import { loadManifest } from "../src/corpus-gate/manifest.js";
import { summarize } from "../src/corpus-gate/report.js";
import { STAGES, type GateTable, type SpecResult, type StageName, type StageResult } from "../src/corpus-gate/types.js";

const pass: StageResult = { status: "pass" };
const blocked: StageResult = { status: "skipped", class: "blocked" };

function spec(id: string, overrides: Partial<Record<StageName, StageResult>> = {}, metrics: SpecResult["metrics"] = {}, sha256 = "a".repeat(64)): SpecResult {
  const stages = Object.fromEntries(STAGES.map((stage) => [stage, overrides[stage] ?? pass])) as Record<StageName, StageResult>;
  const failed = STAGES.find((stage) => stages[stage].status !== "pass");
  return { id, sha256, band: "small", stages, metrics, ...(failed ? { failure: { stage: failed, class: stages[failed].class ?? "x" } } : {}), seconds: 1 };
}

function table(results: SpecResult[], extra: Partial<GateTable> = {}, mode: GateTable["selection"]["mode"] = "full"): GateTable {
  return {
    format: 1,
    kind: "lockstep.corpus-gate.table",
    date: "2026-11-17",
    corpus: { version: "test", manifestSha256: "b".repeat(64), size: results.length, ids: results.map((r) => r.id) },
    selection: { mode, ids: results.map((r) => r.id) },
    subject: { cli: "dist/src/cli.js", gitCommit: "c".repeat(40) },
    runner: { node: "v22", platform: "linux", arch: "x64", jobs: 1, budgetSeconds: 60, checkLimit: 5, timeoutScale: 1, ci: false, startedAt: "2026-11-17T00:00:00.000Z", wallSeconds: 1 },
    results,
    summary: summarize(results),
    ...extra,
  };
}

const ids = (n: number, prefix = "s") => Array.from({ length: n }, (_, index) => `${prefix}${index}`);
const failedInput = (id: string) => spec(id, { input: { status: "fail", class: "input-fetch", detail: "HTTP 404" }, parse: blocked, generate: blocked, typecheck: blocked, python: blocked, check: blocked });

describe("corpus gate: a corpus cannot pass by shrinking", () => {
  it("turns red when a full table lacks specs the baseline measured", () => {
    // Audit repro: dropping the green specs from the current table used to stay green with 0 not compared.
    const baseline = table(ids(10).map((id) => spec(id)));
    const shrunk = table(ids(10).slice(4).map((id) => spec(id)));
    shrunk.corpus.ids = ids(10);
    const verdict = compareTables(shrunk, baseline);
    expect(verdict.verdict).toBe("red");
    expect(verdict.regressions.map((row) => `${row.id} ${row.kind}`)).toEqual(["s0 removed", "s1 removed", "s2 removed", "s3 removed"]);
  });

  it("turns red when a smoke run's manifest no longer holds a spec the baseline measured", () => {
    // Audit repro: deleting the five specs d6b0082 breaks from the manifest made the smoke replay green.
    const baseline = table(["square", "deepgram", "stripe"].map((id) => spec(id)), {});
    baseline.corpus.smoke = ["square", "deepgram"];
    const current = table([spec("deepgram")], {}, "smoke");
    current.corpus.ids = ["deepgram", "stripe"];
    current.corpus.smoke = ["deepgram"];
    const verdict = compareTables(current, baseline);
    expect(verdict.verdict).toBe("red");
    expect(verdict.regressions).toEqual([expect.objectContaining({ id: "square", kind: "removed", detail: "in the baseline table, gone from the manifest" })]);
  });

  it("turns red when the smoke subset drops a spec that is still in the manifest", () => {
    const baseline = table(["square", "deepgram", "stripe"].map((id) => spec(id)));
    baseline.corpus.smoke = ["square", "deepgram"];
    const current = table([spec("deepgram")], {}, "smoke");
    current.corpus.ids = ["square", "deepgram", "stripe"];
    const verdict = compareTables(current, baseline);
    expect(verdict.regressions).toEqual([expect.objectContaining({ id: "square", kind: "removed", detail: "in the baseline's smoke subset, not selected now" })]);
    // A spec that was never in the smoke subset is not missing from a smoke run.
    expect(verdict.regressions.map((row) => row.id)).not.toContain("stripe");
  });

  it("refuses to compare an empty table instead of calling it green", () => {
    // Audit repro: empty current.results compared green.
    expect(() => compareTables(table([]), table([spec("a")]))).toThrow(IncomparableError);
    expect(() => compareTables(table([]), undefined)).toThrow(/measures nothing/);
  });

  it("turns red when every spec is re-pinned, not green with everything 'not compared'", () => {
    // Audit repro: all 100 sha256 changed and every stage failing compared green with 100 not compared.
    const baseline = table(ids(100).map((id) => spec(id)));
    const repinned = table(ids(100).map((id) => spec(id, { parse: { status: "fail", class: "parse-auth" } }, {}, "d".repeat(64))));
    const verdict = compareTables(repinned, baseline);
    expect(verdict.verdict).toBe("red");
    expect(verdict.uncompared).toEqual({ ids: ids(100), allowed: 5 });
  });

  it("scales the uncompared allowance to the selection: 5 unfetched smoke specs are red", () => {
    expect(uncomparedAllowance(100)).toBe(5);
    expect(uncomparedAllowance(15)).toBe(1);
    const baseline = table(ids(15).map((id) => spec(id)));
    const one = table(ids(15).map((id, index) => (index < 1 ? failedInput(id) : spec(id))), {}, "smoke");
    expect(compareTables(one, baseline).verdict).toBe("green");
    const five = table(ids(15).map((id, index) => (index < 5 ? failedInput(id) : spec(id))), {}, "smoke");
    expect(compareTables(five, baseline)).toMatchObject({ verdict: "red", uncompared: { ids: ids(5), allowed: 1 } });
  });

  it("does not charge a new spec against the allowance", () => {
    const baseline = table([spec("a")]);
    const grown = table([spec("a"), ...ids(10, "new").map((id) => spec(id))]);
    expect(compareTables(grown, baseline)).toMatchObject({ verdict: "green", uncompared: { ids: [] } });
  });
});

describe("corpus gate: a failing stage can still get worse", () => {
  it("turns red when a check that already failed now times out", () => {
    // Audit repro: 50 failing check stages set to timeout compared green.
    const then = spec("box", { check: { status: "fail", class: "check-refused-omissions" } });
    const now = spec("box", { check: { status: "timeout", class: "check-timeout", detail: "killed after 600 s" } });
    const verdict = compareTables(table([now]), table([then]));
    expect(verdict.verdict).toBe("red");
    expect(verdict.regressions).toEqual([expect.objectContaining({ id: "box", kind: "class", stage: "check", before: "fail (check-refused-omissions)", after: "timeout (check-timeout)" })]);
  });

  it("turns red when a refused parse now crashes, and counts the crash once", () => {
    // Audit repro: the 4 parse-auth failures set to parse-crash-oom compared green.
    const then = spec("square", { parse: { status: "fail", class: "parse-auth" }, generate: blocked, typecheck: blocked, python: blocked, check: blocked });
    const now = spec("square", { parse: { status: "fail", class: "parse-crash-oom" }, generate: blocked, typecheck: blocked, python: blocked, check: blocked });
    expect(compareTables(table([now]), table([then])).regressions).toEqual([expect.objectContaining({ kind: "class", stage: "parse" })]);
  });

  it("lists a different failure at the same severity without counting it", () => {
    // A fix that removes omissions lets check run and fail a claim: different, not worse.
    const then = spec("stripe", { check: { status: "fail", class: "check-refused-omissions" } });
    const now = spec("stripe", { check: { status: "fail", class: "check-claim-1", detail: "3 findings; x" } });
    const verdict = compareTables(table([now]), table([then]));
    expect(verdict.verdict).toBe("green");
    expect(verdict.changed).toEqual([expect.objectContaining({ id: "stripe", kind: "class", stage: "check" })]);
  });

  it("turns red when the same check claim fails with more findings, reading older tables from the detail", () => {
    const then = spec("braze", { check: { status: "fail", class: "check-claim-1", detail: "3 findings; list-campaigns / ..." } });
    const now = spec("braze", { check: { status: "fail", class: "check-claim-1", detail: "60 findings; list-campaigns / ..." } }, { checkFindings: 60 });
    const verdict = compareTables(table([now]), table([then]));
    expect(verdict.regressions).toEqual([expect.objectContaining({ kind: "findings", before: 3, after: 60 })]);
    expect(compareTables(table([then]), table([now])).improvements).toEqual([expect.objectContaining({ kind: "findings", before: 60, after: 3 })]);
  });

  it("reads the findings count from real check output", () => {
    const output = "✗ Claim 1 SDK equals HTTP\n  21 findings\n  post-lifecycle / generated TypeScript / create post: authorization: expected absent\n";
    expect(checkFindings(output)).toBe(21);
    expect(checkFindings("✓ Check 1 ok\nResult: PASS\n")).toBeUndefined();
  });
});

describe("corpus gate: comparing like with like", () => {
  it("refuses to compare tables measured with different check limits", () => {
    // Audit repro: a --check-limit 1 table compared green against a --check-limit 5 baseline.
    const current = table([spec("a")]);
    current.runner.checkLimit = 1;
    expect(() => compareTables(current, table([spec("a")]))).toThrow(/--limit 1 cannot be compared with a baseline measured at --limit 5/);
  });

  it("records a regression named with --accept instead of counting it", () => {
    const baseline = table([spec("a"), spec("b")]);
    const current = table([spec("b")]);
    const verdict = compareTables(current, baseline, { accept: ["a"] });
    expect(verdict).toMatchObject({ verdict: "green", regressions: [], accepted: [expect.objectContaining({ id: "a", kind: "removed" })] });
  });
});

describe("corpus gate: which table is the bar", () => {
  function write(dir: string, name: string, t: GateTable, startedAt: string): void {
    t.runner.startedAt = startedAt;
    writeFileSync(join(dir, name), JSON.stringify(t));
  }

  it("does not trust a verdict edited by hand to green", () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-gate-bar-"));
    const first = table([spec("a")], { gate: { verdict: "baseline", regressions: [], improvements: [], notCompared: [] } });
    write(dir, "1.json", first, "2026-11-01T00:00:00Z");
    const broken = table([spec("a", { parse: { status: "fail", class: "parse-auth" } })], { gate: { verdict: "green", against: "1.json", regressions: [], improvements: [], notCompared: [] } });
    write(dir, "2.json", broken, "2026-11-02T00:00:00Z");
    expect(latestGreen(dir, dir)?.path).toBe("1.json");
  });

  it("does not let a newer table stamped 'baseline' replace an older bar", () => {
    // Audit repro: `compare T --baseline none --write` stamped 'baseline' on any table.
    const dir = mkdtempSync(join(tmpdir(), "corpus-gate-bar-"));
    write(dir, "1.json", table([spec("a")], { gate: { verdict: "baseline", regressions: [], improvements: [], notCompared: [] } }), "2026-11-01T00:00:00Z");
    const stamped = table([spec("a", { check: { status: "fail", class: "check-claim-1" } })], { gate: { verdict: "baseline", regressions: [], improvements: [], notCompared: [] } });
    write(dir, "2.json", stamped, "2026-11-02T00:00:00Z");
    expect(latestGreen(dir, dir)?.path).toBe("1.json");
  });

  it("accepts a green table that is still green against the table it names", () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-gate-bar-"));
    write(dir, "1.json", table([spec("a")], { gate: { verdict: "baseline", regressions: [], improvements: [], notCompared: [] } }), "2026-11-01T00:00:00Z");
    write(dir, "2.json", table([spec("a")], { gate: { verdict: "green", against: "1.json", regressions: [], improvements: [], notCompared: [] } }), "2026-11-02T00:00:00Z");
    expect(latestGreen(dir, dir)?.path).toBe("2.json");
  });
});

describe("corpus gate: command line guards", () => {
  const built = resolve("dist/src/corpus-gate/main.js");

  async function runMain(argv: string[]): Promise<{ code: number; stderr: string }> {
    const { main } = await import("../src/corpus-gate/commands.js");
    const writes: string[] = [];
    const err = vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
      writes.push(String(chunk));
      return true;
    });
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      return { code: await main(argv), stderr: writes.join("") };
    } finally {
      err.mockRestore();
      out.mockRestore();
    }
  }

  it("refuses an empty selection with exit 2", async () => {
    // Audit repro: `run --only ,` ran zero specs and printed GREEN, exit 0.
    expect(await runMain(["run", "--only", ",", "--cli", "/nonexistent/cli.js"])).toEqual({ code: 2, stderr: expect.stringContaining("names no corpus ids") });
  });

  it("exits 2 under --require-baseline when no committed green table exists", () => {
    // Audit repro: in a directory with no corpus/gate/results, compare exited 0 for a table that was red against its parent.
    expect(existsSync(built), "run pnpm build first").toBe(true);
    const dir = mkdtempSync(join(tmpdir(), "corpus-gate-nobar-"));
    writeFileSync(join(dir, "t.json"), JSON.stringify(table([spec("a")])));
    const plain = spawnSync(process.execPath, [built, "compare", "t.json"], { cwd: dir, encoding: "utf8" });
    expect(plain.stdout).toContain("BASELINE");
    const required = spawnSync(process.execPath, [built, "compare", "t.json", "--require-baseline"], { cwd: dir, encoding: "utf8" });
    expect(required.status).toBe(2);
    expect(required.stderr).toContain("no committed green full table");
  });

  it("makes CI require a committed bar for the smoke run and the nightly merge", () => {
    const workflow = readFileSync(".github/workflows/corpus-gate.yml", "utf8");
    const gateCommands = workflow.split("\n").filter((line) => /main\.js (run --smoke|merge)/.test(line));
    expect(gateCommands).toHaveLength(2);
    for (const line of gateCommands) expect(line).toContain("--require-baseline");
  });

  it("never overwrites a green table with a red one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-gate-overwrite-"));
    const entry = (id: string) => ({ id, name: id, url: `https://example.invalid/${id}.json`, pin: "content", sha256: "a".repeat(64), bytes: 10, band: "small", format: "json", openapi: "3.0.0", category: "test", license: "test" });
    const manifestPath = join(dir, "manifest.json");
    writeFileSync(manifestPath, JSON.stringify({ format: 1, version: "t", pinnedAt: "t", specs: [entry("a")] }));
    const { sha256 } = loadManifest(manifestPath);
    const green = table([spec("a")], { gate: { verdict: "baseline", regressions: [], improvements: [], notCompared: [] } });
    green.corpus.manifestSha256 = sha256;
    writeFileSync(join(dir, "bar.json"), JSON.stringify(green));
    const shard = table([spec("a", { parse: { status: "fail", class: "parse-auth" } })]);
    shard.corpus.manifestSha256 = sha256;
    writeFileSync(join(dir, "shard.json"), JSON.stringify(shard));
    const result = await runMain(["merge", join(dir, "shard.json"), "--manifest", manifestPath, "--baseline", join(dir, "bar.json"), "--out", join(dir, "bar")]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("not overwriting it with a red one");
    expect(JSON.parse(readFileSync(join(dir, "bar.json"), "utf8")).gate.verdict).toBe("baseline");
    expect(JSON.parse(readFileSync(join(dir, "bar-red.json"), "utf8")).gate.verdict).toBe("red");
  });
});
