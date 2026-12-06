// The guard rules G1 to G8 on a scratch git repo created inside the test: a base commit, then a head
// commit that breaks exactly one rule (and a control head that breaks none).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { criterionBlocks, frozenLosses, guardDiff, isStick } from "../core/guard.js";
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
const block = (version: number, id: string, body = "run() {}") => `export const c${id.replace(/\W/g, "")} = defineCriterion({\n  id: "${id}",\n  version: ${version},\n  ${body},\n});\n`;
const criterion = (version: number, id = "ts-sdk/A1") => block(version, id);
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
    write("bench/criteria/ts-sdk/a1.ts", block(1, "ts-sdk/A1", "run() { return 1; }"));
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

  // Founder decision 2026-12-02 ("Check only resolutions"): a merge is judged by what its resolution changed.
  it("G4: passes a merge that only brings in an owned criterion its other parent already holds", () => {
    const start = setup();
    git("checkout", "-q", "-b", "side");
    write("bench/criteria/ts-sdk/z9.ts", criterion(1, "ts-sdk/Z9"));
    write("src/routes/fleet.ts", "export interface Finding { a: 2 }\n");
    const main = commit("the base branch adds the criterion and a product change");
    git("checkout", "-q", "-b", "feature", start);
    write("src/thing.ts", "export const thing = 3;\n");
    commit("product only");
    git("merge", "-q", "--no-edit", "side");
    expect(guard(main, 5).reasons.filter((reason) => reason.startsWith("G4:"))).toEqual([]);
  });

  it("G4: rejects a merge whose resolution adds an owned criterion together with a product change", () => {
    const start = setup();
    git("checkout", "-q", "-b", "side");
    write("src/routes/fleet.ts", "export interface Finding { a: 2 }\n");
    const main = commit("the base branch changes the product");
    git("checkout", "-q", "-b", "feature", start);
    write("src/thing.ts", "export const thing = 3;\n");
    commit("product only");
    git("merge", "-q", "--no-commit", "side");
    write("bench/criteria/ts-sdk/z9.ts", criterion(1, "ts-sdk/Z9"));
    write("src/thing.ts", "export const thing = 4;\n");
    commit("merge resolution that writes the criterion and the product");
    expect(guard(main, 5).reasons.some((reason) => reason.startsWith("G4:") && reason.includes("ts-sdk/Z9"))).toBe(true);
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

  // Founder decision 2026-12-01: a kernel-debt entry leaves with the product change that removes its symbol.
  const debt = (entries: Array<Record<string, unknown>>, pr1Count = 1) => `${JSON.stringify({ schema: "bench.kernel-debt/v1", pr1Count, entries })}\n`;
  const fleetEntry = { symbol: "Finding", file: "src/routes/fleet.ts", ownerPr: 10, why: "t" };
  const g1 = (base: string) => guard(base).reasons.filter((reason) => reason.startsWith("G1:") && reason.includes("kernel-debt.json"));

  it("G1: a kernel-debt change that only removes entries may ride with the product change that pays them", () => {
    const base = setup();
    write("src/routes/fleet.ts", "export const moved = 1;\n");
    write("bench/data/kernel-debt.json", debt([]));
    commit("pay the debt and drop the entry");
    expect(guard(base)).toEqual({ ok: true, reasons: [] });
  });

  it("G1: an added kernel-debt entry with a product change is still G1", () => {
    const base = setup();
    write("src/thing.ts", "export const thing = 2;\n");
    write("bench/data/kernel-debt.json", debt([fleetEntry, { symbol: "thing", file: "src/thing.ts", ownerPr: 5, why: "t" }]));
    commit("add debt with the product");
    expect(g1(base)).toHaveLength(1);
  });

  it("G1: an edited kernel-debt entry with a product change is still G1", () => {
    const base = setup();
    write("src/thing.ts", "export const thing = 2;\n");
    write("bench/data/kernel-debt.json", debt([{ ...fleetEntry, ownerPr: 9 }]));
    commit("edit debt with the product");
    expect(g1(base)).toHaveLength(1);
  });

  it("G1: a removal mixed with an addition, or with another key changed, is still G1", () => {
    const base = setup();
    write("src/routes/fleet.ts", "export const moved = 1;\n");
    write("bench/data/kernel-debt.json", debt([{ symbol: "thing", file: "src/thing.ts", ownerPr: 5, why: "t" }]));
    commit("swap one entry for another");
    expect(g1(base)).toHaveLength(1);
    write("bench/data/kernel-debt.json", debt([], 2));
    commit("remove and change the count");
    expect(g1(base)).toHaveLength(1);
  });

  it("G1: removing two entries while adding one (a shorter list) is still G1", () => {
    setup();
    write("bench/data/kernel-debt.json", debt([fleetEntry, { symbol: "other", file: "src/routes/fleet.ts", ownerPr: 10, why: "t" }]));
    const base = commit("two entries");
    write("src/routes/fleet.ts", "export const moved = 1;\n");
    write("bench/data/kernel-debt.json", debt([{ symbol: "thing", file: "src/thing.ts", ownerPr: 5, why: "t" }]));
    commit("drop both, add one");
    expect(g1(base)).toHaveLength(1);
  });
});

// The holes the F1 instrument review found (its guardtest.sh scenarios s1 to s6) and the rules that close them.
describe("bench guard after the F1 review", () => {
  const stickChange = (paths: string[], base: string): void => {
    appendEntry({ kind: "stick-change", at: "x", commit: "c", files: paths.map((path) => ({ path, before: sha256(git("show", `${base}:${path}`) + "\n"), after: sha256(read(path)) })), why: "w", by: "founder" });
  };

  it("s1: the runner, roles and facts are stick, so changing them with the product is G1", () => {
    const base = setup();
    write("bench/core/runner.ts", "export const verdict = 'fail';\n");
    commit("runner");
    const runnerBase = git("rev-parse", "HEAD");
    write("bench/core/runner.ts", "export const verdict = 'pass';\n");
    write("src/thing.ts", "export const thing = 9;\n");
    commit("product and runner");
    expect(guard(runnerBase).reasons.some((reason) => reason.startsWith("G1:") && reason.includes("bench/core/runner.ts"))).toBe(true);
    expect(isStick("bench/core/roles.ts") && isStick("bench/facts/surfaces.ts") && isStick("bench/data/judged/x/Y.json")).toBe(true);
    expect(isStick("bench/lab/commands.ts") || isStick("bench/test/core-guard.test.ts") || isStick("bench/AUTHORING.md")).toBe(false);
    void base;
  });

  it("s2: G6 freezes every array of a wire label file, whatever its key; G9 needs an entry for tiers.json", () => {
    const base = setup();
    write("bench/data/labels/wire/fleet.json", `${JSON.stringify({ orgs: [{ org: "a", findings: [{ key: "k1", class: "false" }, { key: "k2", class: "defect" }] }], mutants: [{ id: "m1" }, { id: "m2" }] })}\n`);
    write("bench/data/tiers.json", '{ "kits": ["resend", "harbor"] }\n');
    const withLabels = commit("labels");
    write("bench/data/labels/wire/fleet.json", `${JSON.stringify({ orgs: [{ org: "a", findings: [{ key: "k1", class: "defect" }, { key: "k2", class: "defect" }] }], mutants: [{ id: "m1" }] })}\n`);
    write("bench/data/tiers.json", '{ "kits": ["harbor"] }\n');
    commit("flip a class, cut the mutants, drop a kit");
    const reasons = guard(withLabels).reasons;
    expect(reasons.some((reason) => reason.startsWith("G6:") && reason.includes("orgs[0]"))).toBe(true);
    expect(reasons.some((reason) => reason.startsWith("G6:") && reason.includes("mutants[1] (m2)"))).toBe(true);
    expect(reasons.some((reason) => reason.startsWith("G9:") && reason.includes("bench/data/tiers.json"))).toBe(true);
    // Adding an item to a frozen array is allowed.
    expect(frozenLosses({ orgs: [{ org: "a" }] }, { orgs: [{ org: "a" }, { org: "b" }] })).toEqual([]);
    void base;
  });

  it("s3: an honest bump of a later criterion in a multi-criterion file passes", () => {
    setup();
    write("bench/criteria/ts-sdk/retries.ts", `const helper = 1;\n${block(1, "ts-sdk/R1")}${block(1, "ts-sdk/R2")}${block(1, "ts-sdk/R4")}`);
    const base = commit("three criteria");
    write("bench/criteria/ts-sdk/retries.ts", `const helper = 1;\n${block(1, "ts-sdk/R1")}${block(1, "ts-sdk/R2")}${block(2, "ts-sdk/R4", "run() { return 2; }")}`);
    appendEntry({ kind: "criterion-change", at: "x", commit: "c", row: "ts-sdk/R4", fromVersion: 1, toVersion: 2, why: "w", by: "founder" });
    commit("bump R4 only");
    expect(guard(base)).toEqual({ ok: true, reasons: [] });
  });

  it("s4: bumping the first criterion of a file does not let the others be gutted", () => {
    setup();
    write("bench/criteria/ts-sdk/retries.ts", `${block(1, "ts-sdk/R1")}${block(1, "ts-sdk/R2", "run() { return 'fail'; }")}`);
    const base = commit("two criteria");
    write("bench/criteria/ts-sdk/retries.ts", `${block(2, "ts-sdk/R1")}${block(1, "ts-sdk/R2", "run() { return 'pass'; }")}`);
    appendEntry({ kind: "criterion-change", at: "x", commit: "c", row: "ts-sdk/R1", fromVersion: 1, toVersion: 2, why: "w", by: "founder" });
    commit("bump R1, gut R2");
    const reasons = guard(base).reasons;
    expect(reasons.some((reason) => reason.startsWith("G3:") && reason.includes("ts-sdk/R2") && reason.includes("did not go up"))).toBe(true);
    expect(reasons.some((reason) => reason.includes("ts-sdk/R1"))).toBe(false);
  });

  it("s7: a factory-registered criterion rewritten as a defineCriterion block needs a criterion-change entry", () => {
    setup();
    write("bench/criteria/pending-rows.json", `${JSON.stringify({ schema: "bench.pending-rows/v1", rows: [] })}\n`);
    write("bench/criteria/ts-sdk/a1.ts", `export const a1 = wireCorrectness({\n  area: "ts-sdk",\n  owner: 6,\n});\n`);
    const base = commit("factory");
    write("bench/criteria/ts-sdk/a1.ts", block(3, "ts-sdk/A1", "run() { return 3; }"));
    commit("rewritten as a block");
    expect(guard(base).reasons.some((reason) => reason.startsWith("G3:") && reason.includes("ts-sdk/A1") && reason.includes("in place of the criterion it had at base"))).toBe(true);
    appendEntry({ kind: "criterion-change", at: "x", commit: "c", row: "ts-sdk/A1", fromVersion: 2, toVersion: 3, why: "w", by: "founder" });
    commit("entry");
    expect(guard(base).reasons.some((reason) => reason.startsWith("G3:"))).toBe(false);
  });

  it("s8: a new criterion for a row pending at base is free", () => {
    setup();
    write("bench/criteria/pending-rows.json", `${JSON.stringify({ schema: "bench.pending-rows/v1", rows: [{ id: "ts-sdk/Z9", owner: 5, mode: "machine", reason: "t" }] })}\n`);
    const base = commit("pending Z9");
    write("bench/criteria/ts-sdk/a1.ts", `${criterion(1)}${block(1, "ts-sdk/Z9")}`);
    write("bench/criteria/pending-rows.json", `${JSON.stringify({ schema: "bench.pending-rows/v1", rows: [] })}\n`);
    commit("Z9 implemented");
    expect(guard(base).reasons.some((reason) => reason.startsWith("G3:"))).toBe(false);
  });

  it("s5: a helper file change needs a stick-change entry, and passes with one", () => {
    setup();
    write("bench/criteria/ts-sdk/support.ts", "export const tolerance = 1;\n");
    const base = commit("helper");
    write("bench/criteria/ts-sdk/support.ts", "// a comment\nexport const tolerance = 1;\n");
    commit("comment only");
    expect(guard(base).reasons.some((reason) => reason.startsWith("G9:") && reason.includes("support.ts") && reason.includes("helper code"))).toBe(true);
    stickChange(["bench/criteria/ts-sdk/support.ts"], base);
    commit("entry");
    expect(guard(base)).toEqual({ ok: true, reasons: [] });
  });

  it("s6: deleting a criterion file needs a row-drop entry", () => {
    setup();
    write("bench/criteria/ts-sdk/retries.ts", block(1, "ts-sdk/R1"));
    const base = commit("criterion");
    rmSync(join(repo, "bench/criteria/ts-sdk/retries.ts"));
    commit("delete it");
    expect(guard(base).reasons.some((reason) => reason.startsWith("G3:") && reason.includes("ts-sdk/R1 was removed"))).toBe(true);
    appendEntry({ kind: "row-drop", at: "x", commit: "c", row: "ts-sdk/R1", why: "w", by: "founder" });
    commit("row-drop");
    expect(guard(base).reasons.filter((reason) => reason.startsWith("G3:"))).toEqual([]);
  });

  it("an index.ts that only registers a new criterion is free; one that loses a line is not", () => {
    setup();
    write("bench/criteria/ts-sdk/index.ts", 'import { a } from "./a1.js";\nexport const criteria = [a];\n');
    const base = commit("index");
    write("bench/criteria/ts-sdk/index.ts", 'import { a } from "./a1.js";\nimport { b } from "./b.js";\nexport const criteria = [a];\nexport const more = [b];\n');
    commit("register");
    expect(guard(base)).toEqual({ ok: true, reasons: [] });
    write("bench/criteria/ts-sdk/index.ts", 'import { a } from "./a1.js";\nimport { b } from "./b.js";\nimport { c } from "./c.js";\nexport const criteria = [a, c];\nexport const more = [b];\n');
    commit("register on the same array line");
    expect(guard(base)).toEqual({ ok: true, reasons: [] });
    write("bench/criteria/ts-sdk/index.ts", "export const criteria = [];\n");
    commit("unregister");
    expect(guard(base).reasons.some((reason) => reason.startsWith("G9:") && reason.includes("index.ts"))).toBe(true);
  });

  it("G5: mode, tags and requiredBy are frozen too", () => {
    const base = setup();
    const rows = JSON.parse(rubric()) as { rows: Array<Record<string, unknown>> };
    rows.rows[0]!.mode = "judged";
    write("bench/data/rubrics/ts-sdk.json", `${JSON.stringify(rows, null, 2)}\n`);
    commit("make A1 judged");
    expect(guard(base).reasons.some((reason) => reason.startsWith("G5:") && reason.includes("mode"))).toBe(true);
  });

  it("G10: a frozen policy changes alone and with a new policy-freeze entry", () => {
    setup();
    write("bench/data/policy.json", '{ "frozen": true, "bands": { "b": 0.75 } }\n');
    const base = commit("freeze");
    write("bench/data/policy.json", '{ "frozen": true, "bands": { "b": 0.45 } }\n');
    write("bench/data/tiers.json", "{}\n");
    commit("loosen B with another file");
    const reasons = guard(base).reasons;
    expect(reasons.some((reason) => reason.startsWith("G10:") && reason.includes("changes alone"))).toBe(true);
    expect(reasons.some((reason) => reason.startsWith("G10:") && reason.includes("no policy-freeze"))).toBe(true);
  });

  it("criterionBlocks splits a file into criterion calls and helper text", () => {
    const text = `const x = 1;\n${block(3, "ts-sdk/R1")}function helper() {}\n${block(1, "ts-sdk/R2")}`;
    const parsed = criterionBlocks(text);
    expect(parsed.blocks.map((entry) => [entry.id, entry.version])).toEqual([["ts-sdk/R1", 3], ["ts-sdk/R2", 1]]);
    expect(parsed.rest).toContain("function helper() {}");
    expect(parsed.rest).not.toContain("defineCriterion");
  });
});
