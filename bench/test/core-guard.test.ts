// The guard rules G1 to G8 on a scratch git repo created inside the test: a base commit, then a head
// commit that breaks exactly one rule (and a control head that breaks none).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { guardDiff } from "../core/guard.js";
import { genesisLine, parseLedger } from "../core/ledger.js";
import { sha256 } from "../core/paths.js";

let repo: string;
const git = (...args: string[]): string => {
  const result = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
};
const write = (path: string, content: string): void => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
};
const read = (path: string): string => readFileSync(join(repo, path), "utf8");
const commit = (message: string): string => {
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", message);
  return git("rev-parse", "HEAD");
};
const rubric = (owner = 6, rule = "do the thing") =>
  `${JSON.stringify({ schema: "bench.rubric/v1", area: "ts-sdk", rows: [{ id: "ts-sdk/A1", title: "a", rule, section: "s", buyerFirst: true, owner, mode: "machine", tags: [], requiredBy: 1, source: "t" }, { id: "ts-sdk/Z9", title: "z", rule: "z", section: "s", buyerFirst: false, owner: 5, mode: "machine", tags: [], requiredBy: "owner", source: "t" }] }, null, 2)}\n`;
const criterion = (version: number, id = "ts-sdk/A1") => `export const c = defineCriterion({ id: "${id}", version: ${version}, run() {} });\n`;
const appendEntry = (entry: Record<string, unknown>): void => {
  const text = read("bench/ledger/ledger.jsonl");
  const entries = parseLedger(text);
  const last = text.slice(0, -1).split("\n").at(-1)!;
  write("bench/ledger/ledger.jsonl", `${text}${JSON.stringify({ ...entry, seq: entries.length, prev: sha256(last) })}\n`);
};
const guard = (base: string, pr?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10) => guardDiff({ base, head: "HEAD", repoRoot: repo, ...(pr ? { pr } : {}) });

function setup(): string {
  repo = mkdtempSync(join(tmpdir(), "bench-guard-"));
  git("init", "-q");
  git("config", "user.email", "bench@example.com");
  git("config", "user.name", "bench");
  write("src/thing.ts", "export const thing = 1;\n");
  write("src/routes/fleet.ts", "export interface Finding { a: 1 }\n");
  write("bench/data/rubrics/ts-sdk.json", rubric());
  write("bench/criteria/ts-sdk/a1.ts", criterion(1));
  write("bench/data/policy.json", "{}\n");
  write("bench/data/kernel-debt.json", `${JSON.stringify({ schema: "bench.kernel-debt/v1", pr1Count: 1, entries: [{ symbol: "Finding", file: "src/routes/fleet.ts", ownerPr: 10, why: "t" }] })}\n`);
  write("bench/data/labels/wire/set.json", `${JSON.stringify({ cases: [{ id: "c1", expect: 1 }] })}\n`);
  write("bench/data/labels/surface/names.json", `${JSON.stringify({ cases: [{ id: "n1", name: "a" }] })}\n`);
  write("bench/ledger/ledger.jsonl", genesisLine("base", "2026-11-18T00:00:00Z", "test"));
  return commit("base");
}

afterEach(() => {
  if (repo) rmSync(repo, { recursive: true, force: true });
});

describe("bench guard", () => {
  it("passes a product-only diff and a stick-only addition", () => {
    const base = setup();
    write("src/thing.ts", "export const thing = 2;\n");
    write("bench/criteria/ts-sdk/new.ts", criterion(1, "ts-sdk/Z9"));
    commit("product change plus a new criterion file");
    expect(guard(base)).toEqual({ ok: true, reasons: [] });
  });

  it("G1: rejects a product change together with an existing stick file", () => {
    const base = setup();
    write("src/thing.ts", "export const thing = 2;\n");
    write("bench/data/policy.json", '{ "loose": true }\n');
    commit("both");
    const result = guard(base);
    expect(result.ok).toBe(false);
    expect(result.reasons.some((reason) => reason.startsWith("G1:"))).toBe(true);
  });

  it("G2: rejects a rewritten ledger line, accepts an appended one", () => {
    const base = setup();
    appendEntry({ kind: "accept", at: "x", commit: "c", row: "ts-sdk/A1", from: "pass", to: "partial", why: "w", by: "founder" });
    commit("append");
    expect(guard(base).ok).toBe(true);
    write("bench/ledger/ledger.jsonl", genesisLine("other", "2026-11-18T00:00:00Z", "rewritten"));
    commit("rewrite");
    expect(guard(base).reasons.some((reason) => reason.startsWith("G2:"))).toBe(true);
  });

  it("G3: rejects a changed criterion whose version did not go up, or with no criterion-change entry", () => {
    const base = setup();
    write("bench/criteria/ts-sdk/a1.ts", criterion(1).replace("run() {}", "run() { return 1; }"));
    commit("edit in place");
    expect(guard(base).reasons.some((reason) => reason.startsWith("G3:") && reason.includes("did not go up"))).toBe(true);
    write("bench/criteria/ts-sdk/a1.ts", criterion(2));
    commit("bump without entry");
    expect(guard(base).reasons.some((reason) => reason.startsWith("G3:") && reason.includes("no criterion-change"))).toBe(true);
    appendEntry({ kind: "criterion-change", at: "x", commit: "c", row: "ts-sdk/A1", fromVersion: 1, toVersion: 2, why: "w", by: "founder" });
    commit("entry");
    expect(guard(base).ok).toBe(true);
  });

  it("G4: with --pr, rejects a commit that adds a criterion for an owned row together with a product change", () => {
    const base = setup();
    write("bench/criteria/ts-sdk/z9.ts", criterion(1, "ts-sdk/Z9"));
    write("src/thing.ts", "export const thing = 3;\n");
    commit("criterion for my own row and the product in one commit");
    expect(guard(base, 5).reasons.some((reason) => reason.startsWith("G4:"))).toBe(true);
    expect(guard(base, 6).reasons.some((reason) => reason.startsWith("G4:"))).toBe(false);
  });

  it("G5: rejects a dropped row without a row-drop entry and a changed rule", () => {
    const base = setup();
    write("bench/data/rubrics/ts-sdk.json", rubric(6, "do less"));
    commit("soften the rule");
    expect(guard(base).reasons.some((reason) => reason.startsWith("G5:") && reason.includes("rule"))).toBe(true);
    const dropped = JSON.parse(rubric()) as { rows: unknown[] };
    dropped.rows = dropped.rows.slice(0, 1);
    write("bench/data/rubrics/ts-sdk.json", `${JSON.stringify(dropped, null, 2)}\n`);
    commit("drop Z9");
    expect(guard(base).reasons.some((reason) => reason.startsWith("G5:") && reason.includes("ts-sdk/Z9"))).toBe(true);
    appendEntry({ kind: "row-drop", at: "x", commit: "c", row: "ts-sdk/Z9", why: "w", by: "founder" });
    commit("row-drop entry");
    expect(guard(base).reasons.filter((reason) => reason.startsWith("G5:"))).toEqual([]);
  });

  it("G5: an owner change is rejected once that PR started", () => {
    const base = setup();
    write("bench/data/rubrics/ts-sdk.json", rubric(7));
    commit("move A1 to PR 7");
    expect(guard(base, 7).reasons.some((reason) => reason.startsWith("G5:") && reason.includes("owner"))).toBe(true);
  });

  it("G6: rejects a changed wire case, allows a new one", () => {
    const base = setup();
    write("bench/data/labels/wire/set.json", `${JSON.stringify({ cases: [{ id: "c1", expect: 1 }, { id: "c2", expect: 2 }] })}\n`);
    commit("add a case");
    expect(guard(base).ok).toBe(true);
    write("bench/data/labels/wire/set.json", `${JSON.stringify({ cases: [{ id: "c1", expect: 0 }, { id: "c2", expect: 2 }] })}\n`);
    commit("relabel a frozen case");
    expect(guard(base).reasons.some((reason) => reason.startsWith("G6:") && reason.includes("c1"))).toBe(true);
  });

  it("G7: a surface label change needs a relabel entry with both hashes, and then G1 lets it ride with a product change", () => {
    const base = setup();
    const before = read("bench/data/labels/surface/names.json");
    const after = `${JSON.stringify({ cases: [{ id: "n1", name: "b" }] })}\n`;
    write("bench/data/labels/surface/names.json", after);
    write("src/thing.ts", "export const thing = 4;\n");
    commit("rename on purpose");
    expect(guard(base).reasons.some((reason) => reason.startsWith("G7:"))).toBe(true);
    appendEntry({ kind: "relabel", at: "x", commit: "c", files: [{ path: "bench/data/labels/surface/names.json", before: sha256(before), after: sha256(after) }], procedure: "surface-v1", by: "agent-2" });
    commit("relabel entry");
    expect(guard(base)).toEqual({ ok: true, reasons: [] });
  });

  it("G8: rejects a new kernel-debt entry and an entry whose symbol is gone", () => {
    const base = setup();
    const grown = JSON.parse(read("bench/data/kernel-debt.json")) as { entries: unknown[] };
    grown.entries.push({ symbol: "thing", file: "src/thing.ts", ownerPr: 5, why: "t" });
    write("bench/data/kernel-debt.json", `${JSON.stringify(grown)}\n`);
    commit("more debt");
    expect(guard(base).reasons.some((reason) => reason.startsWith("G8:") && reason.includes("new kernel-debt entry"))).toBe(true);
    write("bench/data/kernel-debt.json", `${JSON.stringify({ schema: "bench.kernel-debt/v1", pr1Count: 1, entries: [{ symbol: "Finding", file: "src/routes/fleet.ts", ownerPr: 10, why: "t" }] })}\n`);
    write("src/routes/fleet.ts", "export const moved = 1;\n");
    commit("pay the debt but keep the entry");
    expect(guard(base).reasons.some((reason) => reason.startsWith("G8:") && reason.includes("stale"))).toBe(true);
  });
});
