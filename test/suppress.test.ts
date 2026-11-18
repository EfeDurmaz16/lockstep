import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeFinding, type Finding } from "../src/findings/index.js";
import { applyBaseline, BASELINE_FILE, loadBaseline, updateBaseline, writeBaseline, type Baseline } from "../src/suppress/index.js";

function finding(kind: string, operationKey: string): Finding {
  return makeFinding({
    code: "LS-CHECK-MISMATCH",
    tool: "check",
    kind,
    claim: `${operationKey} disagrees with HTTP.`,
    blame: "sdk",
    subject: "sdk:ts",
    operationKey,
    evidence: [{ class: "executed-wire", source: "api" }],
    severity: "high",
    confidence: "certain",
  });
}

const a = finding("status", "GET /orders");
const b = finding("body", "GET /orders/{id}");
const c = finding("status", "POST /orders");

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lockstep-baseline-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("baseline", () => {
  it("a missing file is an empty baseline", () => {
    expect(loadBaseline(join(dir, BASELINE_FILE))).toEqual({ schema: "lockstep.baseline/v1", entries: [] });
  });

  it("suppresses by fingerprint, reports unused entries, and expires on the expires day", () => {
    const baseline: Baseline = {
      schema: "lockstep.baseline/v1",
      entries: [
        { fingerprint: a.fingerprint, first_seen: "2026-11-01", last_seen: "2026-11-10", reason: "vendor confirmed, fixed in 2.1" },
        { fingerprint: b.fingerprint, first_seen: "2026-11-01", last_seen: "2026-11-10", reason: "accepted", expires: "2026-11-18" },
        { fingerprint: "lsf_0000000000000000", first_seen: "2026-10-01", last_seen: "2026-10-01", reason: "old" },
      ],
    };
    const before = applyBaseline([a, b, c], baseline, "2026-11-17");
    expect(before.suppressed.map((row) => row.fingerprint)).toEqual([a.fingerprint, b.fingerprint]);
    expect(before.active).toEqual([c]);
    expect(before.expired).toEqual([]);
    expect(before.unused.map((row) => row.fingerprint)).toEqual(["lsf_0000000000000000"]);

    const on = applyBaseline([a, b, c], baseline, "2026-11-18");
    expect(on.suppressed).toEqual([a]);
    expect(on.active).toEqual([b, c]);
    expect(on.expired.map((row) => row.finding)).toEqual([b]);
  });

  it("round trips through the file, sorted, with a trailing newline", () => {
    const path = join(dir, BASELINE_FILE);
    let baseline = updateBaseline(loadBaseline(path), [c, a], "2026-11-18", { reason: "known", ticket: "LS-12", expires: "2027-01-01" });
    expect(baseline.entries).toHaveLength(2);
    writeBaseline(path, baseline);
    const text = readFileSync(path, "utf8");
    expect(text.endsWith("}\n")).toBe(true);
    const loaded = loadBaseline(path);
    expect(loaded.entries.map((row) => row.fingerprint)).toEqual([a.fingerprint, c.fingerprint].sort());
    expect(loaded.entries[0]).toMatchObject({ first_seen: "2026-11-18", last_seen: "2026-11-18", reason: "known", ticket: "LS-12", expires: "2027-01-01" });
    writeBaseline(path, loaded);
    expect(readFileSync(path, "utf8")).toBe(text);

    baseline = updateBaseline(loaded, [a, b], "2026-11-20");
    expect(baseline.entries).toHaveLength(2);
    const entryA = baseline.entries.find((row) => row.fingerprint === a.fingerprint)!;
    const entryC = baseline.entries.find((row) => row.fingerprint === c.fingerprint)!;
    expect(entryA.last_seen).toBe("2026-11-20");
    expect(entryA.first_seen).toBe("2026-11-18");
    expect(entryC.last_seen).toBe("2026-11-18");
  });

  it("refuses an entry without a reason, a bad date, a bad fingerprint, a duplicate and a wrong schema", () => {
    const path = join(dir, BASELINE_FILE);
    const entry = { fingerprint: a.fingerprint, first_seen: "2026-11-01", last_seen: "2026-11-01", reason: "ok" };
    const write = (doc: unknown) => writeFileSync(path, JSON.stringify(doc));
    write({ schema: "lockstep.baseline/v1", entries: [{ ...entry, reason: "" }] });
    expect(() => loadBaseline(path)).toThrow(/reason must not be empty/);
    write({ schema: "lockstep.baseline/v1", entries: [{ ...entry, first_seen: "11/01/2026" }] });
    expect(() => loadBaseline(path)).toThrow(/first_seen must be an ISO date/);
    write({ schema: "lockstep.baseline/v1", entries: [{ ...entry, fingerprint: "abc" }] });
    expect(() => loadBaseline(path)).toThrow(/fingerprint/);
    write({ schema: "lockstep.baseline/v1", entries: [entry, entry] });
    expect(() => loadBaseline(path)).toThrow(/appears twice/);
    write({ schema: "lockstep.baseline/v0", entries: [] });
    expect(() => loadBaseline(path)).toThrow(/schema/);
    writeFileSync(path, "{not json");
    expect(() => loadBaseline(path)).toThrow(/not JSON/);
    expect(() => updateBaseline({ schema: "lockstep.baseline/v1", entries: [] }, [a], "2026-11-18", { reason: " " })).toThrow(/reason/);
  });
});
