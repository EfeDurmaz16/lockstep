// The append-only ledger: the chain verifies, a tampered line breaks it, the ratchet catches a
// regression and lets an accepted one through.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendLedger, genesisLine, LedgerBroken, latestRun, ledgerPath, ratchet, readLedger, stageRegressions, type StickHashes } from "../core/ledger.js";

let dir: string;
let path: string;
const hashes: StickHashes = { rubrics: "r", criteria: "c", labels: "l", budgets: "b", policy: "p", corpus: "k" };
const run = (perRow: Record<string, "pass" | "partial" | "fail" | "unknown">) =>
  appendLedger({ kind: "run", at: "2026-11-18T00:00:00Z", commit: "c", tier: "merge", hashes, areas: [{ area: "ts-sdk", score: 0, buyerFirst: [0, 0], grade: "F", perRow }], tools: [], perf: [], wallMs: 1 }, path);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bench-ledger-"));
  path = join(dir, "ledger.jsonl");
  writeFileSync(path, genesisLine("c0", "2026-11-18T00:00:00Z", "genesis"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("ledger", () => {
  it("appends entries with seq and the previous line's hash, and verifies the chain", () => {
    run({ "ts-sdk/A1": "pass" });
    appendLedger({ kind: "accept", at: "x", commit: "c", row: "ts-sdk/A1", from: "pass", to: "partial", why: "w", by: "founder" }, path);
    const entries = readLedger(path);
    expect(entries.map((entry) => [entry.kind, entry.seq])).toEqual([["genesis", 0], ["run", 1], ["accept", 2]]);
  });

  it("a changed or removed line breaks the chain", () => {
    run({ "ts-sdk/A1": "pass" });
    run({ "ts-sdk/A1": "pass" });
    const lines = readFileSync(path, "utf8").split("\n");
    writeFileSync(path, [lines[0], lines[1]!.replace('"pass"', '"fail"'), lines[2], ""].join("\n"));
    expect(() => readLedger(path)).toThrow(LedgerBroken);
    writeFileSync(path, [lines[0], lines[2], ""].join("\n"));
    expect(() => readLedger(path)).toThrow(LedgerBroken);
  });

  it("a run recorded before F1 (no kit set) starts a new baseline instead of being compared", () => {
    run({ "ts-sdk/A1": "pass" });
    const entries = readLedger(path);
    const result = ratchet(latestRun(entries, "merge"), { hashes, areas: [{ area: "ts-sdk" as const, perRow: { "ts-sdk/A1": "fail" as const } }] }, entries);
    expect(result).toMatchObject({ ok: true, legacy: 1, regressions: [] });
  });

  it("the ratchet flags pass to partial and partial to fail, and an accept entry allows exactly that move", () => {
    appendLedger({ kind: "run", at: "2026-11-18T00:00:00Z", commit: "c", tier: "merge", hashes, areas: [{ area: "ts-sdk", score: 0, buyerFirst: [0, 0], grade: "F", perRow: { "ts-sdk/A1": "pass", "ts-sdk/B1": "partial", "ts-sdk/C1": "fail" } }], tools: [], perf: [], wallMs: 1, kitSet: [] }, path);
    const entries = readLedger(path);
    const previous = latestRun(entries, "merge");
    const current = { hashes, areas: [{ area: "ts-sdk" as const, perRow: { "ts-sdk/A1": "partial" as const, "ts-sdk/B1": "fail" as const, "ts-sdk/C1": "pass" as const } }] };
    const before = ratchet(previous, current, entries);
    expect(before.ok).toBe(false);
    expect(before.regressions.map((regression) => regression.row)).toEqual(["ts-sdk/A1", "ts-sdk/B1"]);
    expect(before.improvements).toBe(1);
    appendLedger({ kind: "accept", at: "x", commit: "c", row: "ts-sdk/A1", from: "pass", to: "partial", why: "intended", by: "founder" }, path);
    appendLedger({ kind: "accept", at: "x", commit: "c", row: "ts-sdk/B1", from: "partial", to: "fail", why: "intended", by: "founder" }, path);
    expect(ratchet(previous, current, readLedger(path)).ok).toBe(true);
  });

  // PR 6: an agent wrote seven accept entries whose by said "agent draft, awaits founder review", and
  // the ratchet counted them, so a draft accepted regressions before the founder did.
  it("only a founder accept accepts a regression; any other by is recorded and named as unaccepted", () => {
    appendLedger({ kind: "run", at: "x", commit: "c", tier: "merge", hashes, areas: [{ area: "ts-sdk", score: 0, buyerFirst: [0, 0], grade: "F", perRow: { "ts-sdk/A1": "pass", "ts-sdk/B1": "pass" } }], tools: [], perf: [], wallMs: 1, kitSet: ["ts-sdk:resend"] }, path);
    const previous = latestRun(readLedger(path), "merge");
    const current = { hashes, kitSet: ["ts-sdk:resend", "ts-sdk:harbor"], areas: [{ area: "ts-sdk" as const, perRow: { "ts-sdk/A1": "partial" as const, "ts-sdk/B1": "fail" as const } }] };
    const draft = "pr6-stick-relabel (agent draft of a design-pr6 9.2 written exception; awaits founder review, not a founder approval)";
    appendLedger({ kind: "accept", at: "x", commit: "c", row: "ts-sdk/A1", from: "pass", to: "partial", why: "draft", by: draft }, path);
    appendLedger({ kind: "accept", at: "x", commit: "c", row: "ts-sdk/B1", from: "pass", to: "fail", why: "draft", by: "C2 PR1c integrate stage (agent), on the founder decision of 2026-11-23" }, path);
    appendLedger({ kind: "accept", at: "x", commit: "c", row: "kit-set", from: "-", to: "-", why: "draft", by: draft }, path);
    const drafted = ratchet(previous, current, readLedger(path));
    expect(drafted.ok).toBe(false);
    expect(drafted.regressions.map((regression) => [regression.row, regression.accepted])).toEqual([["ts-sdk/A1", false], ["ts-sdk/B1", false]]);
    expect(drafted.regressions[0]!.unaccepted).toMatch(/accept entry 2 is by "pr6-stick-relabel \(agent draft.*not a founder accept/);
    expect(drafted.regressions[1]!.unaccepted).toMatch(/accept entry 3 is by "C2 PR1c integrate stage \(agent\).*not a founder accept/);
    expect(drafted.problems.join("\n")).toMatch(/kit set changed.*accept entry 4 is by "pr6-stick-relabel.*not a founder accept/);
    appendLedger({ kind: "accept", at: "x", commit: "c", row: "ts-sdk/A1", from: "pass", to: "partial", why: "intended", by: "founder-default" }, path);
    appendLedger({ kind: "accept", at: "x", commit: "c", row: "ts-sdk/B1", from: "pass", to: "fail", why: "intended", by: "founder-default-2026-11-23" }, path);
    appendLedger({ kind: "accept", at: "x", commit: "c", row: "kit-set", from: "-", to: "-", why: "intended", by: "founder" }, path);
    const founded = ratchet(previous, current, readLedger(path));
    expect(founded).toMatchObject({ ok: true, problems: [] });
    expect(founded.regressions.every((regression) => regression.accepted && regression.unaccepted === undefined)).toBe(true);
  });

  it("the repo ledger starts with a genesis entry and verifies", () => {
    const entries = readLedger(ledgerPath());
    expect(entries[0]?.kind).toBe("genesis");
  });

  // F1: the ratchet held only per-row status, so a red journey, a false fact, a slower anchor ratio, a
  // fallen truth score, one kit regressing while another kit failed the row, a changed kit set and a
  // changed instrument all passed it.
  it("holds cells, facts, journeys, perf, live truth, the kit set and the instrument hashes", () => {
    const full = { ...hashes, tiers: "t", instrument: "i" };
    appendLedger(
      {
        kind: "run",
        at: "x",
        commit: "c",
        tier: "merge",
        hashes: full,
        areas: [{ area: "ts-sdk", score: 0, buyerFirst: [0, 0], grade: "F", perRow: { "ts-sdk/A1": "fail" } }],
        tools: [{ tool: "diff", dataset: "d", mode: "live", recall: 0.6, recallInterval: { point: 0.6, lower: 0.45, upper: 0.73, n: 40 }, precisionDefect: { point: 0.5, lower: 0.3, upper: 0.7, n: 20 } }],
        perf: [{ budget: "generate-petstore", ok: true, headVsAnchor: { ratio: 2.8, low: 2.7, high: 2.9 } }],
        wallMs: 1,
        cells: { "ts-sdk/A1@resend": "pass", "ts-sdk/A1@pagerduty": "fail" },
        versions: { "ts-sdk/A1": 1 },
        kitSet: ["ts-sdk:resend", "ts-sdk:pagerduty"],
        facts: [{ key: "kit.compiles@resend", ok: true }],
        journeys: [{ journey: "J01", ok: true }],
      },
      path,
    );
    const entries = readLedger(path);
    const previous = latestRun(entries, "merge");
    const same = {
      hashes: full,
      areas: [{ area: "ts-sdk" as const, perRow: { "ts-sdk/A1": "fail" as const } }],
      cells: { "ts-sdk/A1@resend": "pass" as const, "ts-sdk/A1@pagerduty": "fail" as const },
      versions: { "ts-sdk/A1": 1 },
      kitSet: ["ts-sdk:resend", "ts-sdk:pagerduty"],
      facts: [{ key: "kit.compiles@resend", ok: true }],
      journeys: [{ journey: "J01", ok: true }],
      perf: [{ budget: "generate-petstore", ok: true, headVsAnchor: { ratio: 2.8, low: 2.75, high: 2.9 } }],
      tools: [{ tool: "diff", dataset: "d", mode: "live", recall: 0.6, precisionDefect: { point: 0.5, lower: 0.3, upper: 0.7, n: 20 } }],
    };
    expect(ratchet(previous, same, entries)).toMatchObject({ ok: true, regressions: [], problems: [] });
    const worse = {
      ...same,
      cells: { "ts-sdk/A1@resend": "partial" as const, "ts-sdk/A1@pagerduty": "fail" as const },
      facts: [{ key: "kit.compiles@resend", ok: false }],
      journeys: [{ journey: "J01", ok: false }],
      perf: [{ budget: "generate-petstore", ok: true, headVsAnchor: { ratio: 3.4, low: 3.2, high: 3.6 } }],
      tools: [{ tool: "diff", dataset: "d", mode: "live", recall: 0, precisionDefect: { point: 0.1, lower: 0.0, upper: 0.3, n: 20 } }],
    };
    const result = ratchet(previous, worse, entries);
    expect(result.ok).toBe(false);
    expect(result.regressions.map((regression) => regression.row).sort()).toEqual(
      ["fact:kit.compiles@resend", "journey:J01", "perf:generate-petstore:anchor", "tool:diff@d:precision", "tool:diff@d:recall", "ts-sdk/A1@resend"].sort(),
    );
    // A dropped kit and a changed instrument are problems, not silently comparable.
    const moved = ratchet(previous, { ...same, kitSet: ["ts-sdk:resend"], hashes: { ...full, instrument: "other" } }, entries);
    expect(moved.ok).toBe(false);
    expect(moved.problems.join("\n")).toMatch(/kit set changed/);
    expect(moved.problems.join("\n")).toMatch(/instrument changed/);
    // A changed criterion version needs a criterion-change entry, which then excuses its rows.
    const bumped = ratchet(previous, { ...same, versions: { "ts-sdk/A1": 2 }, cells: { ...same.cells, "ts-sdk/A1@resend": "fail" as const } }, entries);
    expect(bumped.problems.join("\n")).toMatch(/ts-sdk\/A1 changed from version 1 to 2/);
    appendLedger({ kind: "criterion-change", at: "x", commit: "c", row: "ts-sdk/A1", fromVersion: 1, toVersion: 2, why: "stricter", by: "founder" }, path);
    const excused = ratchet(previous, { ...same, versions: { "ts-sdk/A1": 2 }, cells: { ...same.cells, "ts-sdk/A1@resend": "fail" as const } }, readLedger(path));
    expect(excused.ok).toBe(true);
  });

  it("a stage run names the facts and journeys that were true in the last merge run and are false now", () => {
    appendLedger({ kind: "run", at: "x", commit: "c", tier: "merge", hashes, areas: [], tools: [], perf: [], wallMs: 1, kitSet: [], facts: [{ key: "credential.env@harbor", ok: false }, { key: "kit.compiles@harbor", ok: true }], journeys: [{ journey: "J01", ok: true }, { journey: "J03", ok: false }] }, path);
    const previous = latestRun(readLedger(path), "merge");
    expect(stageRegressions(previous, { facts: [{ key: "credential.env@harbor", ok: false }, { key: "kit.compiles@harbor", ok: false }], journeys: [{ journey: "J01", ok: false }] })).toEqual(["fact:kit.compiles@harbor", "journey:J01"]);
  });
});