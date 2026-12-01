import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyApprovals, approve, BREAKING_OK_LABEL } from "../src/change/approvals.js";
import type { ChangeSet, WireCause } from "../src/change/model.js";
import { loadBaseline, type Baseline } from "../src/suppress/baseline.js";

const acme = (): ChangeSet => JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/change/changeset/acme.json"), "utf8")) as ChangeSet;

function cause(id: string, severity: WireCause["severity"], finding: string): WireCause {
  return { id, rule: "r", level: "error", direction: "request", severity, args: [], rows: [], operations: [], finding };
}

const high = cause("wc_high", "high", "lsf_00000000000000aa");
const info = cause("wc_info", "info", "lsf_00000000000000bb");
const baseline = (expires?: string): Baseline => ({
  schema: "lockstep.baseline/v1",
  entries: [{ fingerprint: high.finding, first_seen: "2026-11-01", last_seen: "2026-11-01", reason: "v2 clients are migrated", ...(expires ? { expires } : {}) }],
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("applyApprovals", () => {
  it("approves a cause whose finding fingerprint has an active baseline entry", () => {
    const [approved, other] = applyApprovals([high, info], baseline("2027-01-01"), undefined, "2026-12-01");
    expect(approved?.approval).toEqual({ by: "baseline", reason: "v2 clients are migrated", expires: "2027-01-01" });
    expect(other?.approval).toBeUndefined();
  });

  it("does not approve from an expired entry", () => {
    expect(applyApprovals([high], baseline("2026-12-01"), undefined, "2026-12-01")[0]?.approval).toBeUndefined();
  });

  it("approves breaking causes for this run from the label or the flag, and nothing else", () => {
    const label = applyApprovals([high, info], undefined, { label: true, flag: false }, "2026-12-01");
    expect(label[0]?.approval).toEqual({ by: "label", reason: `the pull request carries the label ${BREAKING_OK_LABEL}` });
    expect(label[1]?.approval).toBeUndefined();
    expect(applyApprovals([high], undefined, { label: false, flag: true }, "2026-12-01")[0]?.approval?.by).toBe("flag");
    expect(applyApprovals([high], undefined, { label: false, flag: false }, "2026-12-01")[0]?.approval).toBeUndefined();
  });

  it("prefers the stored baseline approval over the run-scoped ones", () => {
    expect(applyApprovals([high], baseline(), { label: true, flag: true }, "2026-12-01")[0]?.approval?.by).toBe("baseline");
  });

  it("drops a stale approval a cause already carried", () => {
    const stale = { ...high, approval: { by: "flag" as const, reason: "old run" } };
    expect(applyApprovals([stale], undefined, undefined, "2026-12-01")[0]?.approval).toBeUndefined();
  });
});

describe("approve", () => {
  it("adds one baseline entry for a finding of the change set", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-approve-"));
    dirs.push(dir);
    const path = join(dir, "lockstep-baseline.json");
    const set = acme();
    const finding = set.findings[0]!;
    approve(path, set, finding.fingerprint, { reason: "reports moved, clients told", ticket: "API-12", expires: "2027-03-01" }, "2026-12-01");
    expect(loadBaseline(path).entries).toEqual([{ fingerprint: finding.fingerprint, first_seen: "2026-12-01", last_seen: "2026-12-01", reason: "reports moved, clients told", ticket: "API-12", expires: "2027-03-01" }]);
    approve(path, set, finding.fingerprint, { reason: "again" }, "2026-12-02");
    expect(loadBaseline(path).entries).toHaveLength(1);
    expect(loadBaseline(path).entries[0]).toMatchObject({ reason: "reports moved, clients told", last_seen: "2026-12-02" });
    const approved = applyApprovals(set.causes, loadBaseline(path), undefined, "2026-12-02");
    expect(approved.filter((row) => row.approval).map((row) => row.finding)).toEqual([finding.fingerprint]);
  });

  it("refuses a fingerprint the change set does not hold, and an empty reason", () => {
    const path = join(mkdtempSync(join(tmpdir(), "lockstep-approve-")), "b.json");
    dirs.push(join(path, ".."));
    expect(() => approve(path, acme(), "lsf_ffffffffffffffff", { reason: "x" }, "2026-12-01")).toThrow(/no finding with fingerprint/);
    expect(() => approve(path, acme(), acme().findings[0]!.fingerprint, { reason: "  " }, "2026-12-01")).toThrow(/needs a reason/);
  });
});
