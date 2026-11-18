// The append-only ledger: the chain verifies, a tampered line breaks it, the ratchet catches a
// regression and lets an accepted one through.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendLedger, genesisLine, LedgerBroken, latestRun, ledgerPath, ratchet, readLedger, type StickHashes } from "../core/ledger.js";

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

  it("the ratchet flags pass to partial and partial to fail, and an accept entry allows exactly that move", () => {
    run({ "ts-sdk/A1": "pass", "ts-sdk/B1": "partial", "ts-sdk/C1": "fail" });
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

  it("the repo ledger starts with a genesis entry and verifies", () => {
    const entries = readLedger(ledgerPath());
    expect(entries[0]?.kind).toBe("genesis");
  });
});
